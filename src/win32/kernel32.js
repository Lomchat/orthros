// kernel32.dll: process, threads, synchronization, memory, modules, time, misc.
// File/directory/environment/string APIs live in kernel32-file.js.
import { cpuModel } from '../cpu/state.js';
import { snapKnown } from '../core/snapshot.js';
import { SIGNATURES } from './signatures.js';
import { E } from './errors.js';
import { TS, PEB_ADDR, TEB_TLS_SLOTS } from './process.js';
import { INFINITE, WAIT_OBJECT_0, WAIT_ABANDONED, WAIT_IO_COMPLETION, WAIT_TIMEOUT, WAIT_FAILED, PARK } from '../core/sched.js';
import { MEM_COMMIT, MEM_RESERVE, MEM_DECOMMIT, MEM_RELEASE, PAGE_READWRITE, PAGE_NOACCESS, MEM_TOP_DOWN } from './vmem.js';
import { findResource } from '../loader/pe.js';
import { registerKernel32File } from './kernel32-file.js';
import { registerKernel32Sync } from './kernel32-sync.js';
import { apiSetHost } from './apiset.js';
import { ApiRegistry } from './api.js';
import { hostWaiter, paceEnded, pacePredict } from '../core/host-wait.js';
import { MUTEX_STATES, MUTEX_STATE_SIZE, MUTEX_STATE_COUNT, MUTEX_HANDLES, MUTEX_HANDLE_END } from '../cpu/memory.js';
import { TICK_BASE } from '../cpu/jit/runtime.js';
import { utcZone, timeZoneInfo, tziOffsetAt, localToUtc, hostZone, hostZoneNames } from './timezone.js';

export const STILL_ACTIVE = 0x103;
const INVALID_HANDLE = 0xffffffff;

/** Mutex state flags (Mutex; the JIT's fast paths read them) */
export const MX_ABANDONED = 1, MX_WAITERS = 2;
/**
 * A mutex whose state — owner thread id, recursion count, flags — lives in guest memory (memory.js MUTEX_STATES), so
 * that the JIT's fast paths (runtime.js fastApi, translate.js emitInlineApi: WaitForSingleObject, ReleaseMutex) take and
 * release it without JavaScript. They leave to JavaScript whenever it is owned by another thread, abandoned, or has a
 * parked waiter (MX_WAITERS: set by a wait about to park, recomputed by a release in JavaScript — which hands the mutex
 * over at once, as Windows does). Without a free state slot, the state is a JavaScript array (no fast path).
 */
export class Mutex {
  constructor(states, owner) {
    this.type = 'mutex'; this.states = states;
    this.stateAddr = states.alloc();
    this.w = this.stateAddr ? states.mem.i32 : new Int32Array(4); this.i = this.stateAddr >>> 2;
    this.w[this.i] = owner; this.w[this.i + 1] = owner ? 1 : 0; this.w[this.i + 2] = 0;
  }
  get owner() { return this.w[this.i]; } set owner(v) { this.w[this.i] = v; }
  get count() { return this.w[this.i + 1]; } set count(v) { this.w[this.i + 1] = v; }
  get abandoned() { return (this.w[this.i + 2] & MX_ABANDONED) !== 0; } set abandoned(v) { this.flag(MX_ABANDONED, v); }
  get waiters() { return (this.w[this.i + 2] & MX_WAITERS) !== 0; } set waiters(v) { this.flag(MX_WAITERS, v); }
  flag(bit, v) { if (v) this.w[this.i + 2] |= bit; else this.w[this.i + 2] &= ~bit; }
  /** last handle closed: the state slot back to the pool (the object keeps its state: a named mutex may be reopened) */
  close() { if (!this.stateAddr) return; const w = this.w.slice(this.i, this.i + 4); this.states.release(this.stateAddr); this.stateAddr = 0; this.w = w; this.i = 0; }
}

/**
 * A waitable timer (CreateWaitableTimer(Ex), SetWaitableTimer(Ex)). Set, it expires at `due` (VM clock ms): the first
 * clock interrupt at or after its due time (core/timer-res.js, as the kernel checks its timers; exactly at it for a
 * high-resolution timer, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION), at once for a due time already past (KeSetTimer). The
 * expiry is evaluated where it can be observed — a wait or a poll of the timer (isSignaled), every scheduling pass
 * (Scheduler.expireTimers: a thread parked on it, or in an alertable wait for its completion routine) — so that the
 * guest sees it as if it happened at its time. Then the timer is signaled (a manual-reset one until it is set again, a
 * synchronization one until a wait takes it), its completion routine is queued as an APC to the thread that set it (one
 * at a time: Windows' timer holds a single APC object; it runs when that thread waits alertably, with the time of the
 * expiry as a FILETIME), and a periodic one is armed again `period` ms after its previous due time — the periods missed
 * while nothing could observe it make one expiry, as on a busy single processor. Armed, it is in its process's `timers`
 * (`kind` 'waitable': the scheduler's next wake-up). Before 2026-11-18 SetWaitableTimer recorded the due time and
 * nothing ever signaled the timer: a wait on one never ended (or timed out).
 */
export class WaitableTimer {
  /** @param {boolean} manual @param {boolean} hires */
  constructor(manual, hires) {
    this.type = 'timer'; this.kind = 'waitable';
    this.manual = manual; this.hires = hires; this.signaled = false;
    this.due = Infinity; this.next = 0; this.period = 0; // (the expiry on the VM clock; the nominal due time; ms)
    this.apc = 0; this.apcArg = 0; this.apcThread = null; this.apcQueued = false; // (the completion routine and its thread)
    this.armedIn = null; // (the process whose `timers` hold it while it is set)
    this.refs = 0; this.name = undefined; this.handle = undefined;
  }
  /** expire it if due at VM clock time `now` (see above) */
  expire(vm, now) {
    if (!(this.due <= now)) return;
    const t = this.apcThread;
    if (this.apc && t?.state === TS.DONE) { this.cancel(); return; } // (the thread that set it has ended: Windows cancels such a timer)
    this.signaled = true;
    if (this.apc && t && !this.apcQueued) {
      this.apcQueued = true;
      const ft = msToFiletime(vm.clock.wall() - vm.clock.now() + this.due);
      t.apcQueue.push({ fn: this.apc, args: [this.apcArg, Number(ft & 0xffffffffn), Number(ft >> 32n)], timer: this });
    }
    if (this.period > 0) {
      this.next += this.period * (Math.floor((now - this.next) / this.period) + 1);
      this.due = this.hires || !vm.timerRes ? this.next : vm.timerRes.tickAt(this.next);
    } else this.disarm();
  }
  /** set: due at VM clock time `at` (nominal), every `period` ms; `apc` queued to `thread` at each expiry */
  arm(vm, proc, at, period, apc, apcArg, thread) {
    this.cancel();
    const now = vm.clock.now();
    this.signaled = false; this.next = at; this.period = period;
    this.due = at <= now ? now : this.hires || !vm.timerRes ? at : vm.timerRes.tickAt(at);
    this.apc = apc; this.apcArg = apcArg; this.apcThread = apc ? thread : null;
    this.armedIn = proc; proc.timers.push(this); proc.waitableArmed++;
  }
  /** stopped (CancelWaitableTimer, set again, its last handle closed): its signaled state kept, its queued APC withdrawn */
  cancel() {
    this.disarm();
    if (this.apcQueued) { const q = this.apcThread?.apcQueue ?? [], i = q.findIndex((a) => a.timer === this); if (i >= 0) q.splice(i, 1); this.apcQueued = false; }
  }
  disarm() {
    this.due = Infinity;
    const p = this.armedIn; if (!p) return;
    this.armedIn = null; p.waitableArmed--;
    const i = p.timers.indexOf(this); if (i >= 0) p.timers.splice(i, 1);
  }
  /** its last handle closed: the timer object is deleted (Windows cancels it) */
  close() { this.cancel(); }
}

/**
 * An alertable wait ended for the user APCs queued to `thread` (QueueUserAPC, a waitable timer's completion routine):
 * they run, in order, on that thread (the wait returns WAIT_IO_COMPLETION). A timer's APC object is free again once its
 * routine is called.
 */
export function runUserApcs(vm, thread) {
  while (thread.apcQueue.length) { const a = thread.apcQueue.shift(); if (a.timer) a.timer.apcQueued = false; vm.callGuest(thread, a.fn, a.args); }
}
/** `t` has user APCs queued, the waitable timers due by now having queued theirs: an alertable wait's first test */
export function userApcsDue(vm, t) { vm.sched.expireTimers(vm.clock.now()); return t.apcQueue.length > 0; }

/** Object signaled state for waits. */
export function isSignaled(obj, thread) {
  switch (obj.type) {
    case 'event': return obj.signaled;
    case 'mutex': return obj.owner === 0 || obj.owner === thread.id;
    case 'semaphore': return obj.count > 0;
    case 'thread': return obj.state === TS.DONE;
    case 'process': return obj.exited;
    case 'timer': if (obj.due !== Infinity) obj.expire(thread.vm, thread.vm.clock.now()); return obj.signaled; // (an expiry not yet seen: WaitableTimer)
    case 'file': return true;
    default: return true;
  }
}
export function consumeSignal(obj, thread) {
  switch (obj.type) {
    case 'event': if (!obj.manual) obj.signaled = false; return WAIT_OBJECT_0;
    case 'mutex': {
      const ab = obj.abandoned ? WAIT_ABANDONED : WAIT_OBJECT_0;
      if (obj.owner !== 0 && obj.owner !== thread.id) thread.proc.syncTrace(`mutex 0x${obj.handle.toString(16)} TAKEN by t${thread.id} while owned by t${obj.owner} (count ${obj.count})`);
      else if (ab) thread.proc.syncTrace(`mutex 0x${obj.handle.toString(16)} acquired abandoned by t${thread.id}`);
      obj.abandoned = false; obj.owner = thread.id; obj.count++; return ab;
    }
    case 'semaphore': obj.count--; return WAIT_OBJECT_0;
    case 'timer': if (!obj.manual) obj.signaled = false; return WAIT_OBJECT_0;
    default: return WAIT_OBJECT_0;
  }
}

/**
 * A thread is parked in a wait on mutex `o` (MX_WAITERS is recomputed from it at a release): its single-object wait's
 * reason, or the objects of its multiple wait (thread.waitObjs). Parked on other objects does not count: it used to —
 * any WaitForMultipleObjects in the process kept every mutex it met off the JIT's fast paths for good.
 */
export function mutexParked(threads, o) {
  return threads.some((t) => t.state === TS.BLOCKED
    && (t.blockReason === 'waitmany' || t.blockReason === 'MsgWait' ? !!t.waitObjs?.includes(o) : o.waitReason !== undefined && t.blockReason === o.waitReason));
}

/** Resolve a handle for waiting (pseudo handles included). */
export function waitObject(ctx, h) {
  h >>>= 0;
  if (h === 0xffffffff) return ctx.proc;
  if (h === 0xfffffffe) return ctx.thread;
  return ctx.proc.handles.get(h) ?? null;
}

const FILETIME_EPOCH = 11644473600000; // ms between 1601 and 1970

export function msToFiletime(ms) { return BigInt(Math.floor((ms + FILETIME_EPOCH) * 10000)); }
export function filetimeToMs(ft) { return Number(ft) / 10000 - FILETIME_EPOCH; }

export function writeSystemTime(mem, addr, ms) {
  const d = new Date(ms);
  mem.write16(addr, d.getUTCFullYear()); mem.write16(addr + 2, d.getUTCMonth() + 1); mem.write16(addr + 4, d.getUTCDay());
  mem.write16(addr + 6, d.getUTCDate()); mem.write16(addr + 8, d.getUTCHours()); mem.write16(addr + 10, d.getUTCMinutes());
  mem.write16(addr + 12, d.getUTCSeconds()); mem.write16(addr + 14, d.getUTCMilliseconds());
}
export function readSystemTime(mem, addr) {
  return Date.UTC(mem.read16(addr), mem.read16(addr + 2) - 1, mem.read16(addr + 6), mem.read16(addr + 8), mem.read16(addr + 10), mem.read16(addr + 12), mem.read16(addr + 14));
}

/**
 * @param {import('./api.js').ApiRegistry} api
 * @param {import('../core/vm.js').Vm} vm
 */
export function registerKernel32(api, vm) {
  for (const [k, v] of Object.entries(SIGNATURES)) api.signatures.set(k, v);
  const mem = vm.mem;
  const K = {};
  // named kernel objects (a child process's machine: its group's, every process's namespace — core/procs.js)
  const named = snapKnown(vm, 'kernel32.named', vm.group ? vm.group.named : new Map());
  vm.kernelNamed = named;
  const mutexStates = snapKnown(vm, 'kernel32.mutexStates', { mem, next: 0, free: [], // (Mutex state slots)
    alloc() { return this.free.length ? this.free.pop() : this.next < MUTEX_STATE_COUNT ? MUTEX_STATES + MUTEX_STATE_SIZE * this.next++ : 0; },
    release(a) { this.free.push(a); } });

  // (sa: the SECURITY_ATTRIBUTES argument — its bInheritHandle makes the handle inheritable by child processes)
  const createNamed = (ctx, nameArg, make, sa = 0) => {
    const name = nameArg;
    if (name) vm.log('sync', `named object "${name}" ${named.has(name) ? 'opened (exists)' : 'created'} [t${ctx.thread.id}]`);
    if (name && named.has(name)) { ctx.setLastError(E.ALREADY_EXISTS); const o = named.get(name); o.refs++; return inheritable(ctx, ctx.proc.handles.create(shared(o)), sa); }
    const o = make();
    o.refs = 1;
    if (name) { o.name = name; named.set(name, o); }
    ctx.setLastError(0);
    return inheritable(ctx, ctx.proc.handles.create(o), sa);
  };
  const inheritable = (ctx, h, sa) => { if (sa && mem.read32(sa + 8)) ctx.proc.handles.setInherit(h, true); return h; };
  /** a named object opened by its name (Open*(access, bInheritHandle, name)): one handle more on it */
  const openNamed = (c, name, type) => {
    const o = name ? named.get(name) : null; if (!o || o.type !== type) return c.fail(E.FILE_NOT_FOUND);
    o.refs++; const h = c.proc.handles.create(shared(o)); if (c.arg(1)) c.proc.handles.setInherit(h, true); return h;
  };
  /**
   * An object reached from another process (by name, inherited: core/procs.js): a mutex's state leaves the creator's
   * guest memory — where the JIT's fast paths of that process read it — for a JavaScript array every process sees,
   * its fast-path entries cleared (its waits and releases go through JavaScript from then on).
   */
  const shared = (o) => {
    if (!vm.group || o.type !== 'mutex' || !o.stateAddr) return o;
    for (const v of vm.group.vms) for (const [h, x] of v.proc?.handles.map ?? []) if (x === o && h < MUTEX_HANDLE_END) v.mem.u32[(MUTEX_HANDLES + h) >>> 2] = 0;
    o.close();
    return o;
  };
  const signalAll = () => { if (vm.group) vm.group.signal(); else vm.sched.signal(); }; // (waiters of other processes too)

  // ---------------------------------------------------------------- process / errors
  K.GetLastError = [0, (c) => c.thread.lastError];
  K.SetLastError = [1, (c) => { c.thread.lastError = c.arg(0); }];
  K.ExitProcess = [1, (c) => vm.exitProcess(c.arg(0)), { noreturn: true }];
  /** the process a handle names (the pseudo handle: this one) */
  const procOf = (c, h) => ((h >>> 0) === 0xffffffff ? c.proc : c.proc.handles.getAs(h, 'process'));
  K.TerminateProcess = [2, (c) => {
    const p = procOf(c, c.arg(0)); if (!p) return c.fail(E.INVALID_HANDLE);
    if (p === c.proc) vm.exitProcess(c.arg(1));
    if (!p.exited) vm.group?.exited(p.vm, c.arg(1)); // (a child process: ended where it stands)
    return 1;
  }];
  K.GetCurrentProcess = [0, () => 0xffffffff];
  K.GetCurrentProcessId = [0, (c) => c.proc.pid];
  K.GetCurrentThread = [0, () => 0xfffffffe];
  K.GetCurrentThreadId = [0, (c) => c.thread.id];
  K.GetExitCodeProcess = [2, (c) => { const p = procOf(c, c.arg(0)); if (!p) return c.fail(E.INVALID_HANDLE); c.out32(1, p.exited ? p.exitCode : STILL_ACTIVE); return 1; }];
  K.GetProcessId = [1, (c) => { const p = procOf(c, c.arg(0)); return p ? p.pid : c.fail(E.INVALID_HANDLE); }];
  K.OpenProcess = [3, (c) => { const p = c.arg(2) === c.proc.pid ? c.proc : vm.group?.byPid(c.arg(2))?.proc; return p ? c.proc.handles.create(p) : c.fail(E.INVALID_PARAMETER); }];
  K.GetProcessVersion = [1, () => 0x00050001];
  K.GetPriorityClass = [1, (c) => c.proc.priorityClass];
  K.SetPriorityClass = [2, (c) => { c.proc.priorityClass = c.arg(1); return 1; }];
  K.GetProcessAffinityMask = [3, (c) => { c.out32(1, 1); c.out32(2, 1); return 1; }];
  K.SetProcessAffinityMask = [2, () => 1];
  K.SetProcessWorkingSetSize = [3, () => 1];
  K.GetProcessWorkingSetSize = [3, (c) => { c.out32(1, 0x100000); c.out32(2, 0x8000000); return 1; }];
  K.GetProcessTimes = [5, (c) => { const z = 0n; c.out64(1, msToFiletime(vm.clock.wall() - vm.clock.now())); c.out64(2, z); c.out64(3, z); c.out64(4, BigInt(Math.floor(vm.clock.now() * 10000))); return 1; }];
  K.SetErrorMode = [1, (c) => { const o = c.proc.errorMode; c.proc.errorMode = c.arg(0); return o; }];
  K.GetErrorMode = [0, (c) => c.proc.errorMode];
  K.IsDebuggerPresent = [0, () => 0];
  K.CheckRemoteDebuggerPresent = [2, (c) => { c.out32(1, 0); return 1; }];
  K.DebugBreak = [0, (c) => { vm.warn('DebugBreak called'); }];
  K.OutputDebugStringA = [1, (c) => { vm.log('debug', c.str(0) ?? ''); vm.log('debugctx', `${c.str(0) ?? ''} — previous API calls of t${c.thread.id}:\n  ${vm.recentApiCalls(40, c.thread.id).join('\n  ')}`); }];
  K.OutputDebugStringW = [1, (c) => { vm.log('debug', c.wstr(0) ?? ''); }];
  K.SetUnhandledExceptionFilter = [1, (c) => { const o = c.proc.unhandledFilter ?? 0; c.proc.unhandledFilter = c.arg(0); return o; }];
  K.UnhandledExceptionFilter = [1, () => 1];
  K.IsBadReadPtr = [2, (c) => (c.arg(1) === 0 ? 0 : c.proc.vmem.isAccessible(c.arg(0), c.arg(1), false) ? 0 : 1)];
  K.IsBadWritePtr = [2, (c) => (c.arg(1) === 0 ? 0 : c.proc.vmem.isAccessible(c.arg(0), c.arg(1), true) ? 0 : 1)];
  K.IsBadCodePtr = [1, (c) => (c.proc.vmem.isAccessible(c.arg(0), 1, false) ? 0 : 1)];
  // IsBadStringPtr: readable up to the terminating NUL or `max` characters (probed page by page, as Windows reads them)
  const badString = (c, unit) => {
    const vmem = c.proc.vmem, mem = c.mem; let p = c.arg(0) >>> 0; const max = c.arg(1) >>> 0;
    if (max === 0) return 0;
    for (let n = 0; n < max; n++, p += unit) {
      if ((n === 0 || (p & 0xfff) < unit) && !vmem.isAccessible(p, unit, false)) return 1;
      if ((unit === 1 ? mem.u8[p] : mem.read16(p)) === 0) return 0;
    }
    return 0;
  };
  K.IsBadStringPtrA = [2, (c) => badString(c, 1)];
  K.IsBadStringPtrW = [2, (c) => badString(c, 2)];
  K.IsBadHugeReadPtr = K.IsBadReadPtr; K.IsBadHugeWritePtr = K.IsBadWritePtr;
  K.RaiseException = [4, (c) => { vm.raiseException(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3)); }, { noreturn: true }];
  K.RtlUnwind = [4, (c) => vm.seh.rtlUnwind(c)];
  K.FatalAppExitA = [2, (c) => { vm.warn(`FatalAppExit: ${c.str(1)}`); vm.exitProcess(1); }, { noreturn: true }];
  K.FatalExit = [1, (c) => vm.exitProcess(c.arg(0)), { noreturn: true }];
  K.GetVersion = [0, () => 0x0a280105];
  K.GetVersionExA = [1, (c) => {
    const p = c.arg(0); const size = mem.read32(p);
    mem.write32(p + 4, 5); mem.write32(p + 8, 1); mem.write32(p + 12, 2600); mem.write32(p + 16, 2);
    mem.writeCString(p + 20, 'Service Pack 3', 128);
    if (size >= 156) { mem.write16(p + 148, 3); mem.write16(p + 150, 0); mem.write16(p + 152, 0x100); mem.write8(p + 154, 1); }
    return 1;
  }];
  K.GetVersionExW = [1, (c) => {
    const p = c.arg(0); const size = mem.read32(p);
    mem.write32(p + 4, 5); mem.write32(p + 8, 1); mem.write32(p + 12, 2600); mem.write32(p + 16, 2);
    mem.writeWString(p + 20, 'Service Pack 3', 128);
    if (size >= 284) { mem.write16(p + 276, 3); mem.write16(p + 278, 0); mem.write16(p + 280, 0x100); mem.write8(p + 282, 1); }
    return 1;
  }];
  K.VerifyVersionInfoA = [4, () => 1];
  K.VerifyVersionInfoW = [4, () => 1];
  K.VerSetConditionMask = [4, (c) => { c.cpu.edx = c.arg(1); return c.arg(0); }]; // 64-bit return in edx:eax (approx)
  K.GetSystemInfo = [1, (c) => {
    const p = c.arg(0);
    mem.write16(p, 0); mem.write16(p + 2, 0); mem.write32(p + 4, 0x1000); mem.write32(p + 8, 0x10000); mem.write32(p + 12, 0x7ffeffff);
    mem.write32(p + 16, 1); mem.write32(p + 20, 1); mem.write32(p + 24, 586); mem.write32(p + 28, 0x10000); mem.write16(p + 32, cpuModel().family); mem.write16(p + 34, cpuModel().revision);
  }];
  K.GetNativeSystemInfo = K.GetSystemInfo;
  K.IsProcessorFeaturePresent = [1, (c) => ([2, 3, 6, 8, 10].includes(c.arg(0)) ? 1 : 0)];
  K.GetStartupInfoA = [1, (c) => {
    const p = c.arg(0); mem.fill(p, 68, 0); mem.write32(p, 68); mem.write32(p + 44, 0x1);
    mem.write16(p + 48, 1); mem.write32(p + 56, c.proc.stdHandles[0]); mem.write32(p + 60, c.proc.stdHandles[1]); mem.write32(p + 64, c.proc.stdHandles[2]);
  }];
  K.GetStartupInfoW = K.GetStartupInfoA;
  K.GetCommandLineA = [0, (c) => c.proc.cmdlineA ??= allocString(c, c.proc.cmdline)];
  K.GetCommandLineW = [0, (c) => c.proc.cmdlineW ??= allocWString(c, c.proc.cmdline)];
  K.SetHandleCount = [1, (c) => c.arg(0)];
  K.GetProcessHeap = [0, (c) => c.proc.processHeap.handle];
  K.GetProcessHeaps = [2, (c) => { const n = c.arg(0), p = c.arg(1); c.proc.heaps.forEach((h, i) => { if (i < n) mem.write32(p + 4 * i, h.handle); }); return c.proc.heaps.length; }];
  K.MulDiv = [3, (c) => { const a = c.sarg(0), b = c.sarg(1), d = c.sarg(2); if (d === 0) return -1; const r = (a * b) / d; return (Math.round(r) | 0) >>> 0; }];
  K.Beep = [2, () => 1];
  K.GetConsoleMode = [2, (c) => c.fail(E.INVALID_HANDLE)];
  K.SetConsoleCtrlHandler = [2, () => 1];
  K.GetConsoleCP = [0, () => 437];
  K.GetConsoleOutputCP = [0, () => 437];
  K.SetConsoleMode = [2, () => 0];
  K.AllocConsole = [0, () => 1];
  K.FreeConsole = [0, () => 1];
  K.GetConsoleScreenBufferInfo = [2, () => 0];
  K.SetConsoleTextAttribute = [2, () => 1];
  K.GetConsoleTitleA = [2, () => 0];
  K.SetConsoleTitleA = [1, () => 1];

  // ---------------------------------------------------------------- handles
  K.CloseHandle = [1, (c) => {
    const h = c.arg(0) >>> 0;
    if (h === 0xffffffff || h === 0xfffffffe) return 1;
    const o = c.proc.handles.get(h);
    if (!o) return c.fail(E.INVALID_HANDLE);
    if (o.type === 'thread' || o.type === 'process' || o.type === 'heap') { c.proc.handles.map.delete(h); return 1; }
    c.proc.handles.close(h);
    return 1;
  }];
  /**
   * DuplicateHandle(hSourceProcess, hSource, hTargetProcess, lpTarget, access, bInheritHandle, options): the object
   * behind the source process's handle under a new handle of the target process (another process's: core/procs.js —
   * a launcher handing an event to its game); DUPLICATE_CLOSE_SOURCE (1) closes the source handle.
   */
  K.DuplicateHandle = [7, (c) => {
    const sp = procOf(c, c.arg(0)), tp = procOf(c, c.arg(2));
    if (!sp?.handles || (!tp?.handles && c.arg(3))) return c.fail(E.INVALID_HANDLE); // (an exited process: no table)
    const h = c.arg(1) >>> 0;
    let o;
    if (h === 0xffffffff) o = sp;
    else if (h === 0xfffffffe && sp === c.proc) o = c.thread;
    else { o = sp.handles.get(h); if (!o) return c.fail(E.INVALID_HANDLE); }
    let nh = 0;
    if (c.arg(3)) {
      if (sp !== tp) shared(o); // (a mutex reached from another process: its state where every process sees it)
      if (o.refs !== undefined) o.refs++;
      nh = tp.handles.create(o);
      if (c.arg(5)) tp.handles.setInherit(nh, true);
      c.out32(3, nh);
    }
    if ((c.arg(6) & 1) && h !== 0xffffffff && h !== 0xfffffffe) { // DUPLICATE_CLOSE_SOURCE (as CloseHandle does)
      if (o.type === 'thread' || o.type === 'process' || o.type === 'heap') { sp.handles.map.delete(h); sp.handles.inherit?.delete(h); } else sp.handles.close(h);
    }
    return 1;
  }];
  // (HANDLE_FLAG_INHERIT: inherited by the child processes created with bInheritHandles)
  K.GetHandleInformation = [2, (c) => { if (!c.proc.handles.get(c.arg(0))) return c.fail(E.INVALID_HANDLE); c.out32(1, c.proc.handles.inherit?.has(c.arg(0) >>> 0) ? 1 : 0); return 1; }];
  K.SetHandleInformation = [3, (c) => { if (!c.proc.handles.get(c.arg(0))) return c.fail(E.INVALID_HANDLE); if (c.arg(1) & 1) c.proc.handles.setInherit(c.arg(0), (c.arg(2) & 1) !== 0); return 1; }];

  // ---------------------------------------------------------------- threads
  K.CreateThread = [6, (c) => {
    const t = c.proc.createThread({ start: c.arg(2), param: c.arg(3), stackSize: c.arg(1), suspended: (c.arg(4) & 4) !== 0 });
    c.out32(5, t.id);
    vm.log('thread', `CreateThread -> tid ${t.id} start ${c.proc.symbolize(c.arg(2))} stack ${(c.arg(1) >>> 0).toString(16)} flags ${(c.arg(4) >>> 0).toString(16)} -> ${t.stackLimit.toString(16)}-${t.stackBase.toString(16)}`);
    return t.handle;
  }];
  K.ExitThread = [1, (c) => vm.exitThread(c.thread, c.arg(0)), { noreturn: true }];
  K.TerminateThread = [2, (c) => {
    const t = c.arg(0) >>> 0 === 0xfffffffe ? c.thread : c.proc.handles.getAs(c.arg(0), 'thread');
    if (!t) return c.fail(E.INVALID_HANDLE);
    vm.log('thread', `TerminateThread t${t.id} (${['ready', 'running', 'blocked', 'suspended', 'done'][t.state] ?? t.state}, at ${c.proc.symbolize(t.cpu.eip)}) by t${c.thread.id} from ${c.proc.symbolize(c.retAddr)}`);
    if (t === c.thread) vm.exitThread(t, c.arg(1));
    t.exitCode = c.arg(1); t.pendingExit = true;
    if (t.onStack === 0) c.proc.removeThread(t);
    return 1;
  }];
  K.GetExitCodeThread = [2, (c) => {
    const t = c.arg(0) >>> 0 === 0xfffffffe ? c.thread : c.proc.handles.getAs(c.arg(0), 'thread');
    if (!t) return c.fail(E.INVALID_HANDLE);
    c.out32(1, t.state === TS.DONE ? t.exitCode : STILL_ACTIVE);
    return 1;
  }];
  K.SuspendThread = [1, (c) => {
    const t = c.arg(0) >>> 0 === 0xfffffffe ? c.thread : c.proc.handles.getAs(c.arg(0), 'thread');
    if (!t) return c.fail(E.INVALID_HANDLE);
    const prev = c.thread.resuming ? t.suspendCount : t.suspendCount++;
    if (t === c.thread) { vm.sched.block(t, () => t.suspendCount === 0, INFINITE, 'suspended'); }
    else if (t.state === TS.READY) t.state = TS.SUSPENDED;
    return prev;
  }];
  K.ResumeThread = [1, (c) => {
    const t = c.arg(0) >>> 0 === 0xfffffffe ? c.thread : c.proc.handles.getAs(c.arg(0), 'thread');
    if (!t) return c.fail(E.INVALID_HANDLE);
    const prev = t.suspendCount;
    if (t.suspendCount > 0 && --t.suspendCount === 0 && t.state === TS.SUSPENDED) t.vm.sched.markReady(t); // (a child process's main thread: its machine's)
    return prev;
  }];
  K.GetThreadPriority = [1, (c) => { const t = c.arg(0) >>> 0 === 0xfffffffe ? c.thread : c.proc.handles.getAs(c.arg(0), 'thread'); return t ? t.priority : 0x7fffffff; }];
  K.SetThreadPriority = [2, (c) => { const t = c.arg(0) >>> 0 === 0xfffffffe ? c.thread : c.proc.handles.getAs(c.arg(0), 'thread'); if (!t) return c.fail(E.INVALID_HANDLE);
    // the scheduler orders threads by this value (sched.js pickRunnable): only the relative levels are taken (-15..15);
    // THREAD_MODE_BACKGROUND_BEGIN / END (0x10000 / 0x20000, the calling thread only) are accepted without a priority
    // change; anything else fails as on Windows (stored, 0x10000 would have outranked every thread)
    const p = c.sarg(1);
    if (p === 0x10000 || p === 0x20000) return t === c.thread ? 1 : c.fail(E.INVALID_PARAMETER);
    if (p < -15 || p > 15) return c.fail(E.INVALID_PARAMETER);
    t.priority = p; return 1; }];
  K.SetThreadPriorityBoost = [2, () => 1];
  K.SetThreadAffinityMask = [2, () => 1];
  K.SetThreadIdealProcessor = [2, () => 0];
  K.GetThreadTimes = [5, (c) => { c.out64(1, msToFiletime(vm.clock.wall())); c.out64(2, 0n); c.out64(3, 0n); c.out64(4, BigInt(Math.floor(vm.clock.now() * 10000))); return 1; }];
  K.GetThreadContext = [2, (c) => { vm.warn('GetThreadContext: unsupported'); return 0; }];
  K.SetThreadContext = [2, () => 0];
  K.OpenThread = [3, (c) => { const t = c.proc.thread(c.arg(2)); return t ? c.proc.handles.create(t) : c.fail(E.INVALID_PARAMETER); }];
  K.SwitchToThread = [0, (c) => (vm.sched.yieldFrom(c.thread, true) ? 1 : 0)];
  // Sleep(0) storms: a thread spinning on Sleep(0) (frame limiter, flag polling) with nothing else to run would
  // burn the whole worker; after 32 back-to-back yields within 50 µs of each other it sleeps for 1 ms instead —
  // the granularity a Windows timer gives Sleep anyway. One other API call between two Sleep(0)s is part of the
  // pattern (the frame limiter reads timeGetTime each turn: Sleep(0) + timeGetTime = 2 calls); any more resets it.
  // The throttled sleep is part of the streak: its re-executed call (the thread woken after the 1 ms) completes it and
  // the streak goes on from the wake-up — a spin that was throttled keeps being throttled at each Sleep(0) until real
  // work or other calls come between. Measured at the end of each park instead, the 1 ms always broke the streak and
  // every throttle was followed by 32 more unthrottled turns (tools/bench/sleepspin-bench.mjs: ~480 Sleep(0) and ~1000
  // scheduling decisions per 16 ms frame). ?dbg=ORTHROS_SLEEP0_KEEP_STREAK=0: the former behaviour (measurement).
  // A streak counts only Sleep(0)s with at most SLEEP0_SPIN_INSNS guest instructions since the previous one (a spin runs
  // a few dozen between two calls: a clock read, a compare); a loop doing real work between its yields is not slowed
  // down (docs/api-layer.md "Sleep(0) between units of work is not a spin"). ?dbg=ORTHROS_SLEEP0_SPIN_INSNS=<n>, 0: no such limit.
  const SLEEP0_SPIN_INSNS = 128;
  const sleep0SpinInsns = () => { const v = globalThis.ORTHROS_SLEEP0_SPIN_INSNS; return v === undefined || v === '' ? SLEEP0_SPIN_INSNS : Number(v); };
  const sleep = (c, ms) => {
    const keepStreak = globalThis.ORTHROS_SLEEP0_KEEP_STREAK === undefined || !!Number(globalThis.ORTHROS_SLEEP0_KEEP_STREAK); // (read each time: in-session A/B)
    const t = c.thread, st = t.sleepStats ??= { zero: 0, short: 0, long: 0, streak: 0, last: 0, throttled: 0, parked: false, paceN: 0, paceLast: 0, paceApi: 0, paceEnds: null };
    if (ms === 0) {
      if (st.parked) { // (the throttled sleep's re-executed call, after its wake-up: done)
        st.parked = false;
        if (t.resuming && keepStreak) { vm.sched.park(t, NEVER, 1, 'sleep'); st.last = vm.clock.now(); st.lastApi = vm.apiCalls; st.insns = vm.guestInsns; paceWoke(t, st); return; }
      }
      st.zero++;
      if (vm.sleepSites) { const k = `t${t.id} ${c.proc.symbolize(c.retAddr)}`; vm.sleepSites.set(k, (vm.sleepSites.get(k) ?? 0) + 1); } // (diagnostics, startbench --sleeps: the call sites)
      const now = vm.clock.now(); // (the guest's clock: the host's time on a real clock, kept in a snapshot)
      paceStep(t, st, now);
      const gapOk = now - st.last < 0.05, apiOk = vm.apiCalls - st.lastApi <= 2, insns = vm.guestInsns - (st.insns ?? 0);
      // (work, not a spin: more than sleep0SpinInsns() guest instructions since the previous Sleep(0) — see above; the
      // count is the machine's, so after a yield that ran another thread it holds that thread's work too: not counted)
      const spinMax = sleep0SpinInsns(), workOk = !spinMax || insns <= spinMax || st.yielded;
      if (globalThis.ORTHROS_SLEEP0_INSNS_HIST && apiOk && gapOk) { const h = (st.insnsHist ??= new Array(33).fill(0)); h[32 - Math.clz32(insns)]++; } // (diagnostics: startbench --sleeps)
      if (gapOk && apiOk && workOk) st.streak++; else { st.streak = 0; if (!gapOk) st.brokeGap = (st.brokeGap ?? 0) + 1; else if (!apiOk) st.brokeApi = (st.brokeApi ?? 0) + 1; else st.brokeWork = (st.brokeWork ?? 0) + 1; } // (diagnostics: why streaks end)
      st.last = now; st.lastApi = vm.apiCalls; st.insns = vm.guestInsns; st.yielded = false;
      // (no thread this yield would run: none ready of a priority at least this thread's — a lower one waits for the
      // processor, as on Windows, and runs during the throttle's 1 ms instead. ?dbg=ORTHROS_SLEEP0_ANY_READY=1: any
      // ready thread prevents the throttle, the behaviour before 2026-10-22, for measurement)
      if (st.streak >= 32 && !(globalThis.ORTHROS_SLEEP0_ANY_READY ? vm.sched.hasRunnable(t) : vm.sched.hasYieldTarget(t))) {
        st.throttled++;
        if (vm.sched.park(t, NEVER, 1, 'sleep') === PARK) { st.parked = true; return PARK; }
        if (keepStreak) { st.last = vm.clock.now(); st.lastApi = vm.apiCalls; st.insns = vm.guestInsns; } // (a nested wait: the 1 ms has passed here)
        paceWoke(t, st);
        return;
      }
      if (vm.sched.yieldFrom(t)) { st.yields = (st.yields ?? 0) + 1; st.yielded = true; } // (diagnostics: a ready thread ran)
      else if (vm.sched.hasRunnable(t)) st.lowerReady = (st.lowerReady ?? 0) + 1; // (diagnostics: only lower priorities ready)
      paceWoke(t, st);
      return;
    }
    if (ms <= 2) {
      if (t.resuming) { const r = vm.sched.park(t, NEVER, ms, 'sleep', undefined, true); paceWoke(t, st); return r === PARK ? PARK : undefined; } // (its re-executed call: done)
      st.short++;
      paceStep(t, st, vm.clock.now());
    } else st.long++;
    const r = vm.sched.park(t, NEVER, ms === INFINITE ? INFINITE : ms, 'sleep', undefined, true);
    if (r === PARK) return PARK;
    if (ms <= 2) paceWoke(t, st); // (a nested wait: over here)
    return undefined;
  };
  // Pacing loops (core/host-wait.js, docs/thread-scheduling.md "Host wake-up overshoot"): a thread polling the clock
  // with short sleeps — Sleep(0), Sleep(1), Sleep(2) with at most PACE_CALLS of its own other API calls between the
  // end of one and the next (timeGetTime, QueryPerformanceCounter: often on the JIT's fast paths, not counted at all) —
  // is a frame limiter; the loop ends where the thread does more (its frame's work). Its ends give its period; the
  // predicted end of the current loop goes to the host's waits, which then wake precisely for its last waits.
  const PACE_CALLS = 2;
  /** a new short sleep of `t` at guest time `now` (not a re-executed call) */
  const paceStep = (t, st, now) => {
    if (t.apiCalls - st.paceApi > PACE_CALLS + 1) { // (+1: this Sleep, counted at its dispatch)
      if (st.paceN >= 2) {
        if (globalThis.ORTHROS_PACE_LOG) { const e = pacePredict(st, st.paceLast); vm.logFn('timer', `pace: t${t.id} loop of ${st.paceN + 1} sleeps ended at ${st.paceLast.toFixed(2)} ms, predicted ${e < 0 ? 'none' : `${e.toFixed(2)} (${(st.paceLast - e).toFixed(2)} ms later)`}`); }
        paceEnded(st, st.paceLast);
      }
      st.paceN = 0;
    } else st.paceN++;
    if (st.paceN >= 2) {
      const end = pacePredict(st, now);
      if (end >= 0 && vm.clock.real) hostWaiter.pace(performance.now() + vm.clock.real(end - now));
    }
  };
  /** a short sleep of `t` returned (its wake-up: the loop's end if the thread goes on with other work) */
  const paceWoke = (t, st) => { st.paceLast = vm.clock.now(); st.paceApi = t.apiCalls; };
  function NEVER() { return false; } // (a sleep's wake condition: the timeout alone)
  K.Sleep = [1, (c) => sleep(c, c.arg(0))]; // (undefined, or PARK: the thread parks)
  // SleepEx(ms, bAlertable): alertable, the thread's queued APCs (QueueUserAPC, a waitable timer's completion routine)
  // end the sleep — those queued before it at once — and run in it: WAIT_IO_COMPLETION. (Before 2026-11-18 it was Sleep:
  // no APC ever ran in it.)
  K.SleepEx = [2, (c) => {
    const t = c.thread, ms = c.arg(0);
    if (!c.arg(1)) return sleep(c, ms) === PARK ? PARK : 0;
    if (t.wakeResult === undefined && apcsDue(t)) { runApcs(c); return WAIT_IO_COMPLETION; }
    if (ms === 0) return sleep(c, 0) === PARK ? PARK : 0; // (a yield, as Sleep(0); its re-executed call comes here too)
    const r = vm.sched.park(t, () => t.apcQueue.length > 0, ms === INFINITE ? INFINITE : ms, 'sleep', undefined, true);
    if (r === PARK) return PARK;
    if (r && t.apcQueue.length) { runApcs(c); return WAIT_IO_COMPLETION; }
    return 0;
  }];
  K.QueueUserAPC = [3, (c) => { const t = (c.arg(1) >>> 0) === 0xfffffffe ? c.thread : c.proc.handles.getAs(c.arg(1), 'thread'); if (!t) return c.fail(E.INVALID_HANDLE); t.apcQueue.push({ fn: c.arg(0), args: [c.arg(2)], timer: null }); return 1; }]; // (GetCurrentThread's pseudo handle too)

  // TLS
  K.TlsAlloc = [0, (c) => {
    const s = c.proc.tlsSlots;
    for (let i = 0; i < s.length; i++) if (!s[i]) { s[i] = 1; for (const t of c.proc.threads) tlsSet(c, t, i, 0); return i; }
    return c.fail(E.NOT_ENOUGH_MEMORY) | 0xffffffff;
  }];
  K.TlsFree = [1, (c) => { const i = c.arg(0); if (i >= c.proc.tlsSlots.length) return c.fail(E.INVALID_PARAMETER); c.proc.tlsSlots[i] = 0; return 1; }];
  K.TlsGetValue = [1, (c) => { const i = c.arg(0); if (i >= 1088) return c.fail(E.INVALID_PARAMETER); c.thread.lastError = 0; return tlsGet(c, c.thread, i); }];
  K.TlsSetValue = [2, (c) => { const i = c.arg(0); if (i >= 1088) return c.fail(E.INVALID_PARAMETER); tlsSet(c, c.thread, i, c.arg(1)); return 1; }];
  function tlsExpansion(c, t) {
    let p = mem.read32(t.teb + 0xf94);
    if (!p) { p = c.proc.processHeap.alloc(1024 * 4, true); mem.write32(t.teb + 0xf94, p); }
    return p;
  }
  function tlsGet(c, t, i) { return i < 64 ? mem.read32(t.teb + TEB_TLS_SLOTS + 4 * i) : mem.read32(tlsExpansion(c, t) + 4 * (i - 64)); }
  function tlsSet(c, t, i, v) { if (i < 64) mem.write32(t.teb + TEB_TLS_SLOTS + 4 * i, v); else mem.write32(tlsExpansion(c, t) + 4 * (i - 64), v); }

  // Critical sections (guest-memory layout: +4 LockCount, +8 RecursionCount, +12 OwningThread)
  K.InitializeCriticalSection = [1, (c) => { const p = c.arg(0); mem.write32(p, 0); mem.write32(p + 4, 0xffffffff); mem.write32(p + 8, 0); mem.write32(p + 12, 0); mem.write32(p + 16, 0); mem.write32(p + 20, 0); }];
  K.InitializeCriticalSectionAndSpinCount = [2, (c) => { K.InitializeCriticalSection[1](c); mem.write32(c.arg(0) + 20, c.arg(1)); return 1; }];
  K.SetCriticalSectionSpinCount = [2, (c) => { const p = c.arg(0); const o = mem.read32(p + 20); mem.write32(p + 20, c.arg(1)); return o; }];
  K.DeleteCriticalSection = [1, (c) => { const p = c.arg(0); mem.write32(p + 4, 0xffffffff); mem.write32(p + 8, 0); mem.write32(p + 12, 0); }];
  K.EnterCriticalSection = [1, (c) => enterCS(c, c.arg(0))];
  /** EnterCriticalSection of `p` (also the reacquisition of SleepConditionVariableCS, kernel32-sync.js) */
  function enterCS(c, p) {
    const tid = c.thread.id, proc = c.proc, ret = c.retAddr; // (the claim runs at wake-up, outside this call context)
    // a re-executed call was given the section at wake-up (claim below): the owner check would look recursive
    if (!c.thread.resuming && mem.read32(p + 12) === tid) { mem.write32(p + 8, mem.read32(p + 8) + 1); mem.write32(p + 4, mem.read32(p + 4) + 1); return; }
    if (c.thread.resuming) c.proc.syncTrace(`critsec 0x${p.toString(16)} re-executed by t${tid} (wakeResult=${c.thread.wakeResult}) lock=${mem.readS32(p + 4)} owner=t${mem.read32(p + 12)}`, 'cs');
    const detail = () => `critsec 0x${p.toString(16)} lock=${mem.readS32(p + 4)} rec=${mem.read32(p + 8)} owner=t${mem.read32(p + 12)}`;
    vm.sched.block(c.thread, () => mem.readS32(p + 4) === -1, INFINITE, detail, (atWake) => {
      if (atWake) proc.syncTrace(`critsec 0x${p.toString(16)} handed to t${tid} (parked from ${proc.symbolize(ret)})`, 'cs');
      mem.write32(p + 4, 0); mem.write32(p + 8, 1); mem.write32(p + 12, tid);
    });
  }
  K.TryEnterCriticalSection = [1, (c) => {
    const p = c.arg(0), tid = c.thread.id;
    if (mem.read32(p + 12) === tid) { mem.write32(p + 8, mem.read32(p + 8) + 1); mem.write32(p + 4, mem.read32(p + 4) + 1); return 1; }
    if (mem.readS32(p + 4) !== -1) return 0;
    mem.write32(p + 4, 0); mem.write32(p + 8, 1); mem.write32(p + 12, tid);
    return 1;
  }];
  K.LeaveCriticalSection = [1, (c) => leaveCS(c, c.arg(0))];
  function leaveCS(c, p) {
    const rec = mem.read32(p + 8) - 1;
    mem.write32(p + 8, rec);
    mem.write32(p + 4, mem.read32(p + 4) - 1);
    if (rec <= 0) { if (mem.read32(p + 12) !== c.thread.id) c.proc.syncTrace(`critsec 0x${p.toString(16)} left by t${c.thread.id} but owned by t${mem.read32(p + 12)}`, 'cs'); mem.write32(p + 12, 0); mem.write32(p + 4, 0xffffffff); mem.write32(p + 8, 0); vm.sched.signal(); }
  }

  // Interlocked (single JS thread: plain memory ops)
  K.InterlockedIncrement = [1, (c) => { const p = c.arg(0); const v = (mem.read32(p) + 1) >>> 0; mem.write32(p, v); return v; }];
  K.InterlockedDecrement = [1, (c) => { const p = c.arg(0); const v = (mem.read32(p) - 1) >>> 0; mem.write32(p, v); return v; }];
  K.InterlockedExchange = [2, (c) => { const p = c.arg(0); const o = mem.read32(p); mem.write32(p, c.arg(1)); return o; }];
  K.InterlockedExchangeAdd = [2, (c) => { const p = c.arg(0); const o = mem.read32(p); mem.write32(p, (o + c.arg(1)) >>> 0); return o; }];
  K.InterlockedCompareExchange = [3, (c) => { const p = c.arg(0); const o = mem.read32(p); if (o === c.arg(2)) mem.write32(p, c.arg(1)); return o; }];
  K.InterlockedExchangePointer = K.InterlockedExchange;
  K.InterlockedCompareExchangePointer = K.InterlockedCompareExchange;

  // ---------------------------------------------------------------- synchronization objects
  K.CreateEventA = [4, (c) => createNamed(c, c.str(3), () => ({ type: 'event', manual: c.arg(1) !== 0, signaled: c.arg(2) !== 0 }), c.arg(0))];
  K.CreateEventW = [4, (c) => createNamed(c, c.wstr(3), () => ({ type: 'event', manual: c.arg(1) !== 0, signaled: c.arg(2) !== 0 }), c.arg(0))];
  K.OpenEventA = [3, (c) => openNamed(c, c.str(2), 'event')];
  K.OpenEventW = [3, (c) => openNamed(c, c.wstr(2), 'event')];
  K.SetEvent = [1, (c) => { const o = c.proc.handles.getAs(c.arg(0), 'event'); if (!o) return c.fail(E.INVALID_HANDLE); o.signaled = true; signalAll(); return 1; }];
  K.ResetEvent = [1, (c) => { const o = c.proc.handles.getAs(c.arg(0), 'event'); if (!o) return c.fail(E.INVALID_HANDLE); o.signaled = false; return 1; }];
  // (the waiters woken while it is signaled — of every process: an auto-reset one is taken by the first, on wake)
  K.PulseEvent = [1, (c) => { const o = c.proc.handles.getAs(c.arg(0), 'event'); if (!o) return c.fail(E.INVALID_HANDLE); o.signaled = true; if (vm.group) { for (const v of vm.group.vms) if (v.proc && !v.proc.exited) v.sched.wakeBlocked(); } else vm.sched.wakeBlocked(); o.signaled = false; return 1; }];
  K.CreateMutexA = [3, (c) => createNamed(c, c.str(2), () => new Mutex(mutexStates, c.arg(1) ? c.thread.id : 0), c.arg(0))];
  K.CreateMutexW = [3, (c) => createNamed(c, c.wstr(2), () => new Mutex(mutexStates, c.arg(1) ? c.thread.id : 0), c.arg(0))];
  K.OpenMutexA = [3, (c) => openNamed(c, c.str(2), 'mutex')];
  K.OpenMutexW = [3, (c) => openNamed(c, c.wstr(2), 'mutex')];
  K.ReleaseMutex = [1, (c) => {
    const o = c.proc.handles.getAs(c.arg(0), 'mutex'); if (!o) return c.fail(E.INVALID_HANDLE);
    if (o.handle === globalThis.ORTHROS_TRACE_HANDLE && (c.thread !== c.proc.threads[0] || o.owner !== c.thread.id)) vm.log('sync', `release 0x${c.arg(0).toString(16)} by t${c.thread.id} from ${c.proc.symbolize(c.retAddr)} owner=t${o.owner} count=${o.count}`);
    if (o.owner !== c.thread.id) { c.proc.syncTrace(`mutex 0x${o.handle.toString(16)} release by t${c.thread.id} REFUSED (owner t${o.owner})`); return c.fail(288); }
    if (--o.count === 0) { o.owner = 0; signalAll(); if (o.waiters) o.waiters = mutexParked(vm.sched.threads, o); }
    return 1;
  }];
  K.CreateSemaphoreA = [4, (c) => createNamed(c, c.str(3), () => ({ type: 'semaphore', count: c.sarg(1), max: c.sarg(2) }), c.arg(0))];
  K.CreateSemaphoreW = [4, (c) => createNamed(c, c.wstr(3), () => ({ type: 'semaphore', count: c.sarg(1), max: c.sarg(2) }), c.arg(0))];
  K.OpenSemaphoreA = [3, (c) => openNamed(c, c.str(2), 'semaphore')];
  K.OpenSemaphoreW = [3, (c) => openNamed(c, c.wstr(2), 'semaphore')];
  K.ReleaseSemaphore = [3, (c) => { const o = c.proc.handles.getAs(c.arg(0), 'semaphore'); if (!o) return c.fail(E.INVALID_HANDLE); c.out32(2, o.count); if (o.count + c.sarg(1) > o.max) return c.fail(298); o.count += c.sarg(1); signalAll(); return 1; }];
  // Waitable timers (WaitableTimer above). CreateWaitableTimer(sa, bManualReset, name); the Ex form's flags:
  // CREATE_WAITABLE_TIMER_MANUAL_RESET 1, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION 2.
  K.CreateWaitableTimerA = [3, (c) => createNamed(c, c.str(2), () => new WaitableTimer(c.arg(1) !== 0, false), c.arg(0))];
  K.CreateWaitableTimerW = [3, (c) => createNamed(c, c.wstr(2), () => new WaitableTimer(c.arg(1) !== 0, false), c.arg(0))];
  K.CreateWaitableTimerExA = [4, (c) => createNamed(c, c.str(1), () => new WaitableTimer((c.arg(2) & 1) !== 0, (c.arg(2) & 2) !== 0), c.arg(0))];
  K.CreateWaitableTimerExW = [4, (c) => createNamed(c, c.wstr(1), () => new WaitableTimer((c.arg(2) & 1) !== 0, (c.arg(2) & 2) !== 0), c.arg(0))];
  K.OpenWaitableTimerA = [3, (c) => openNamed(c, c.str(2), 'timer')];
  K.OpenWaitableTimerW = [3, (c) => openNamed(c, c.wstr(2), 'timer')];
  /**
   * SetWaitableTimer(h, pDueTime, lPeriod, pfnCompletionRoutine, lpArg, fResume) (Ex: WakeContext, TolerableDelay instead
   * of fResume): a due time below zero is relative, in 100 ns units; zero or above, an absolute UTC FILETIME (the system
   * time GetSystemTimeAsFileTime reads). The timer is stopped first and left non-signaled, its queued APC withdrawn.
   */
  const setTimer = (c) => {
    const o = c.proc.handles.getAs(c.arg(0), 'timer'); if (!o) return c.fail(E.INVALID_HANDLE);
    const period = c.sarg(2);
    if (!c.arg(1) || period < 0) return c.fail(E.INVALID_PARAMETER);
    const due = mem.dv.getBigInt64(c.arg(1), true), now = vm.clock.now();
    o.arm(vm, c.proc, due < 0n ? now + Number(-due) / 10000 : filetimeToMs(due) - vm.clock.wall() + now, period, c.arg(3), c.arg(4), c.thread);
    c.setLastError(0);
    return 1;
  };
  K.SetWaitableTimer = [6, setTimer];
  K.SetWaitableTimerEx = [7, setTimer];
  K.CancelWaitableTimer = [1, (c) => { const o = c.proc.handles.getAs(c.arg(0), 'timer'); if (!o) return c.fail(E.INVALID_HANDLE); o.cancel(); return 1; }];

  // Waits claim their object at wake-up time (sched.block `claim`): a released mutex goes to the parked waiter
  // before the releasing thread can take it back, and never to a second thread in between.
  const waitOne = (c, h, ms, alertable) => {
    const o = waitObject(c, h);
    if (o && o.handle === globalThis.ORTHROS_TRACE_HANDLE) { const r = waitOneImpl(c, o, h, ms, alertable); if (c.thread !== c.proc.threads[0] || r !== 0) vm.log('sync', `wait 0x${(h >>> 0).toString(16)} by t${c.thread.id} (${ms}) from ${c.proc.symbolize(c.retAddr)} -> ${r} owner=t${o.owner} count=${o.count}`); return r; } // (debugging: --dbg ORTHROS_TRACE_HANDLE=<first handle>)
    return waitOneImpl(c, o, h, ms, alertable);
  };
  const waitOneImpl = (c, o, h, ms, alertable) => {
    if (!o) { c.setLastError(E.INVALID_HANDLE); return WAIT_FAILED; }
    if (o === c.thread) { c.setLastError(E.INVALID_HANDLE); return WAIT_FAILED; }
    const t = c.thread;
    // the common case, an object already available (an uncontended mutex): taken at once, no wait record (block's
    // own first test, without the closures it needs to park the thread)
    // (a poll, timeout 0, of an object not signaled: WAIT_TIMEOUT at once, likewise)
    if (t.wakeResult === undefined && !(alertable && apcsDue(t))) { if (isSignaled(o, t)) return consumeSignal(o, t); if (ms === 0) return WAIT_TIMEOUT; }
    const to = ms === INFINITE ? INFINITE : ms;
    if (o.type === 'mutex' && t.wakeResult === undefined) o.waiters = true; // (about to park: releases go through JavaScript)
    const ok = vm.sched.park(t, () => isSignaled(o, t) || (alertable && t.apcQueue.length > 0), to, o.waitReason ??= `wait:${o.type} 0x${(o.handle ?? 0).toString(16)}`,
      () => (isSignaled(o, t) ? consumeSignal(o, t) : WAIT_IO_COMPLETION), true);
    if (ok === PARK) return PARK; // (the thread parks: the handlers return it to the dispatcher)
    if (!ok) return WAIT_TIMEOUT;
    if (t.wakeValue === WAIT_IO_COMPLETION) runApcs(c);
    return t.wakeValue;
  };
  // (the APCs run when the wait ends for them; an object signaled as well wins — Windows tests the objects first —
  // and the APCs stay queued for the next alertable wait)
  const runApcs = (c) => runUserApcs(vm, c.thread);
  const apcsDue = (t) => userApcsDue(vm, t);
  K.WaitForSingleObject = [2, (c) => waitOne(c, c.arg(0), c.arg(1), false)];
  K.WaitForSingleObjectEx = [3, (c) => waitOne(c, c.arg(0), c.arg(1), c.arg(2) !== 0)];
  const waitMany = (c, n, ph, all, ms, alertable) => {
    const objs = [];
    for (let i = 0; i < n; i++) { const o = waitObject(c, mem.read32(ph + 4 * i)); if (!o) { c.setLastError(E.INVALID_HANDLE); return WAIT_FAILED; } objs.push(o); }
    const t = c.thread;
    if (t.wakeResult === undefined) for (const o of objs) if (o.type === 'mutex') o.waiters = true;
    // (plain loops: the condition is evaluated at every scheduling pass while the thread is parked)
    const ready = () => { if (all) { for (let i = 0; i < objs.length; i++) if (!isSignaled(objs[i], t)) return false; return true; } for (let i = 0; i < objs.length; i++) if (isSignaled(objs[i], t)) return true; return false; };
    const claim = () => {
      if (!ready()) return WAIT_IO_COMPLETION; // alertable wake-up for APCs
      if (all) { let r = WAIT_OBJECT_0; for (const o of objs) { const rr = consumeSignal(o, t); if (rr === WAIT_ABANDONED) r = WAIT_ABANDONED; } return r; }
      let i = 0; while (!isSignaled(objs[i], t)) i++;
      return consumeSignal(objs[i], t) + i;
    };
    if (alertable && t.wakeResult === undefined) apcsDue(t); // (the waitable timers due by now: their APCs queued)
    t.waitObjs = objs;
    const ok = vm.sched.block(t, () => ready() || (alertable && t.apcQueue.length > 0), ms === INFINITE ? INFINITE : ms, 'waitmany', claim, true);
    t.waitObjs = null; // (nothing kept alive by a wait that is over: an exited child's process object)
    if (!ok) return WAIT_TIMEOUT;
    if (t.wakeValue === WAIT_IO_COMPLETION) runApcs(c);
    return t.wakeValue;
  };
  K.WaitForMultipleObjects = [4, (c) => waitMany(c, c.arg(0), c.arg(1), c.arg(2) !== 0, c.arg(3), false)];
  K.WaitForMultipleObjectsEx = [5, (c) => waitMany(c, c.arg(0), c.arg(1), c.arg(2) !== 0, c.arg(3), c.arg(4) !== 0)];
  K.SignalObjectAndWait = [4, (c) => {
    const s = waitObject(c, c.arg(0));
    if (!c.thread.resuming) { if (s?.type === 'event') s.signaled = true; else if (s?.type === 'mutex') { if (--s.count === 0) s.owner = 0; } else if (s?.type === 'semaphore') s.count++; signalAll(); }
    return waitOne(c, c.arg(1), c.arg(2), c.arg(3) !== 0);
  }];

  // ---------------------------------------------------------------- memory
  // failed allocations are legitimate (callers must handle them) but often the cause of a degraded behaviour: the first
  // ones are reported with the reserved address space
  // snapshot: diagnostics
  let allocFailures = 0;
  const allocFailed = (c, what) => { if (++allocFailures <= 8) vm.warn(`${what} failed: out of address space (${(c.proc.vmem.reservedBytes?.() / 2 ** 20 | 0) || '?'} MiB reserved) from ${c.proc.symbolize(c.retAddr)}`); };
  K.VirtualAlloc = [4, (c) => {
    const addr = c.arg(0), size = c.arg(1), type = c.arg(2), prot = c.arg(3);
    const vmem = c.proc.vmem;
    if (size === 0) return c.fail(E.INVALID_PARAMETER);
    if (type & MEM_RESERVE || (type & MEM_COMMIT && (!addr || vmem.query(addr).state === 0x10000))) {
      const base = vmem.reserve(size, addr, 'valloc', { topDown: (type & MEM_TOP_DOWN) !== 0 });
      if (!base) { allocFailed(c, `VirtualAlloc(0x${addr.toString(16)}, ${size}, 0x${type.toString(16)})`); return c.fail(E.NOT_ENOUGH_MEMORY); }
      if (type & MEM_COMMIT) { vmem.commit(base, base === (addr & ~0xffff) && addr ? addr + size - base : size, prot); mem.fill(base, alignPage(size), 0); }
      return base;
    }
    if (type & MEM_COMMIT) {
      const b = vmem.commit(addr, size, prot);
      if (!b) return c.fail(E.INVALID_ADDRESS);
      return b;
    }
    return c.fail(E.INVALID_PARAMETER);
  }];
  K.VirtualFree = [3, (c) => {
    const addr = c.arg(0), size = c.arg(1), type = c.arg(2);
    const vmem = c.proc.vmem;
    if (type & MEM_RELEASE) { const q = vmem.query(addr); if (!vmem.release(addr)) return c.fail(E.INVALID_ADDRESS); vm.invalidateCode(addr, q.size || 0x1000); return 1; }
    if (type & MEM_DECOMMIT) { vmem.decommit(addr, size); vm.invalidateCode(addr, size || 0x1000); return 1; }
    return c.fail(E.INVALID_PARAMETER);
  }];
  K.VirtualProtect = [4, (c) => { const o = c.proc.vmem.protect(c.arg(0), c.arg(1), c.arg(2)); if (o < 0) return c.fail(E.INVALID_ADDRESS); c.out32(3, o); if (c.arg(2) & 0xf0) vm.invalidateCode(c.arg(0), c.arg(1)); return 1; }];
  K.VirtualQuery = [3, (c) => {
    const a = c.arg(0), w = api.windowAt(a), p = c.arg(1);
    // (a builtin DLL's image: committed image pages; its section alignment is below a page, so Windows maps it as one
    // PAGE_EXECUTE_WRITECOPY region)
    const page = a & ~0xfff;
    const q = w ? { base: page, allocBase: w.base, allocProtect: 0x80, size: w.end - page, state: 0x1000, protect: 0x80, type: 0x1000000 } : c.proc.vmem.query(a);
    mem.write32(p, q.base); mem.write32(p + 4, q.allocBase); mem.write32(p + 8, q.allocProtect ?? 0); mem.write32(p + 12, q.size);
    mem.write32(p + 16, q.state); mem.write32(p + 20, q.protect); mem.write32(p + 24, q.type);
    return 28;
  }];
  K.VirtualLock = [2, () => 1];
  K.VirtualUnlock = [2, () => 1];
  K.FlushInstructionCache = [3, (c) => { vm.invalidateCode(c.arg(1), c.arg(2) || 0x1000); return 1; }];
  K.ReadProcessMemory = [5, (c) => { mem.copy(c.arg(2), c.arg(1), c.arg(3)); c.out32(4, c.arg(3)); return 1; }];
  K.WriteProcessMemory = [5, (c) => { mem.copy(c.arg(1), c.arg(2), c.arg(3)); c.out32(4, c.arg(3)); return 1; }];
  K.GlobalMemoryStatus = [1, (c) => {
    const p = c.arg(0);
    mem.write32(p, 32); mem.write32(p + 4, 30); mem.write32(p + 8, 0x7fff0000); mem.write32(p + 12, 0x60000000);
    mem.write32(p + 16, 0xffffffff); mem.write32(p + 20, 0xc0000000); mem.write32(p + 24, 0x7ffe0000); mem.write32(p + 28, 0x70000000);
  }];
  K.GlobalMemoryStatusEx = [1, (c) => {
    const p = c.arg(0);
    mem.write32(p + 4, 30);
    mem.write64(p + 8, 0x7fff0000n); mem.write64(p + 16, 0x60000000n); mem.write64(p + 24, 0xffffffffn); mem.write64(p + 32, 0xc0000000n);
    mem.write64(p + 40, 0x7ffe0000n); mem.write64(p + 48, 0x70000000n); mem.write64(p + 56, 0n);
    return 1;
  }];

  // Heaps
  const heapOf = (c, h) => c.proc.handles.getAs(h, 'heap');
  K.HeapCreate = [3, (c) => c.proc.createHeap({ initial: c.arg(1), max: c.arg(2), tag: 'user' }).handle];
  K.HeapDestroy = [1, (c) => { const h = heapOf(c, c.arg(0)); if (!h || h === c.proc.processHeap) return c.fail(E.INVALID_HANDLE); h.destroy(); c.proc.heaps = c.proc.heaps.filter((x) => x !== h); c.proc.handles.map.delete(c.arg(0)); return 1; }];
  K.HeapAlloc = [3, (c) => { const h = heapOf(c, c.arg(0)); if (!h) return c.fail(E.INVALID_HANDLE); const p = h.alloc(c.arg(2), (c.arg(1) & 8) !== 0); if (vm.heapProv) vm.heapProv(c, 'alloc', p, c.arg(2)); if (!p) { allocFailed(c, `HeapAlloc(0x${c.arg(0).toString(16)}, ${c.arg(2)})`); c.setLastError(E.NOT_ENOUGH_MEMORY); } return p; }];
  K.HeapFree = [3, (c) => { const h = heapOf(c, c.arg(0)); if (!h) return c.fail(E.INVALID_HANDLE); if (!c.arg(2)) return 1; if (vm.heapProv) vm.heapProv(c, 'free', c.arg(2), 0); if (!h.free_(c.arg(2))) { vm.warn(`HeapFree: bad pointer ${c.arg(2).toString(16)} from ${c.proc.symbolize(c.retAddr)}` + ((vm.badFrees = (vm.badFrees ?? 0) + 1) <= 2 ? '\n' + vm.crashReport(c.thread, 'HeapFree of a pointer that is no heap block') : '')); return c.fail(E.INVALID_PARAMETER); } return 1; }];
  K.HeapReAlloc = [4, (c) => { const h = heapOf(c, c.arg(0)); if (!h) return c.fail(E.INVALID_HANDLE); const p = h.realloc(c.arg(2), c.arg(3), (c.arg(1) & 8) !== 0, (c.arg(1) & 0x10) !== 0); if (vm.heapProv) { vm.heapProv(c, 'realloc-from', c.arg(2), 0); vm.heapProv(c, 'realloc', p, c.arg(3)); } if (!p) c.setLastError(E.NOT_ENOUGH_MEMORY); return p; }];
  K.HeapSize = [3, (c) => { const h = heapOf(c, c.arg(0)); if (!h) return 0xffffffff; const s = h.size(c.arg(2)); return s < 0 ? 0xffffffff : s; }];
  K.HeapValidate = [3, (c) => { const h = heapOf(c, c.arg(0)); return h && h.validate(c.arg(2)) ? 1 : 0; }];
  K.HeapCompact = [2, () => 0x10000];
  K.HeapLock = [1, () => 1];
  K.HeapUnlock = [1, () => 1];
  K.HeapWalk = [2, (c) => c.fail(E.NO_MORE_ITEMS)];
  K.HeapSetInformation = [4, () => 1];
  K.HeapQueryInformation = [5, () => 0];

  // Global/Local (fixed-pointer semantics on the process heap)
  const galloc = (c, flags, size) => { const p = c.proc.processHeap.alloc(size, (flags & 0x40) !== 0); if (vm.heapProv) vm.heapProv(c, 'galloc', p, size); if (!p) c.setLastError(E.NOT_ENOUGH_MEMORY); return p; };
  K.GlobalAlloc = [2, (c) => galloc(c, c.arg(0), c.arg(1))];
  K.LocalAlloc = [2, (c) => galloc(c, c.arg(0), c.arg(1))];
  K.GlobalFree = [1, (c) => (c.arg(0) === 0 || (vm.heapProv && vm.heapProv(c, 'gfree', c.arg(0), 0), false) || c.proc.processHeap.free_(c.arg(0)) ? 0 : c.arg(0))];
  K.LocalFree = K.GlobalFree;
  K.GlobalLock = [1, (c) => c.arg(0)];
  K.LocalLock = K.GlobalLock;
  K.GlobalUnlock = [1, () => 1];
  K.LocalUnlock = K.GlobalUnlock;
  K.GlobalHandle = [1, (c) => c.arg(0)];
  K.LocalHandle = K.GlobalHandle;
  K.GlobalSize = [1, (c) => Math.max(c.proc.processHeap.size(c.arg(0)), 0)];
  K.LocalSize = K.GlobalSize;
  K.GlobalFlags = [1, () => 0];
  K.LocalFlags = K.GlobalFlags;
  K.GlobalReAlloc = [3, (c) => c.proc.processHeap.realloc(c.arg(0), c.arg(1), (c.arg(2) & 0x40) !== 0)];
  K.LocalReAlloc = K.GlobalReAlloc;
  K.GlobalCompact = [1, () => 0x100000];

  // ---------------------------------------------------------------- modules
  const modHandle = (m) => (m.builtin ? m.base || api.moduleBase(m.name) : m.base);
  /** a loaded module by name (an API set name: its host's, win32/apiset.js) */
  const moduleNamed = (c, n) => { const k = ApiRegistry.norm(n); return c.proc.modules.get(k) ?? c.proc.modules.get(apiSetHost(k)); };
  // (the module containing an address: a mapped image, or a builtin DLL's image in the thunk area)
  const moduleAt = (c, a) => { const m = c.proc.moduleByAddr(a); if (m) return m; const w = api.windowAt(a); return w ? c.proc.modules.get(w.dll) ?? { name: w.dll, builtin: true, base: w.base } : null; };
  K.GetModuleHandleA = [1, (c) => { const n = c.str(0); if (!n) return c.proc.exe.base; const m = moduleNamed(c, n); return m ? modHandle(m) : c.fail(E.MOD_NOT_FOUND); }];
  K.GetModuleHandleW = [1, (c) => { const n = c.wstr(0); if (!n) return c.proc.exe.base; const m = moduleNamed(c, n); return m ? modHandle(m) : c.fail(E.MOD_NOT_FOUND); }];
  K.GetModuleHandleExA = [3, (c) => {
    let m;
    if (c.arg(0) & 4) m = moduleAt(c, c.arg(1));
    else { const n = c.str(1); m = n ? moduleNamed(c, n) : c.proc.exe; }
    if (!m) return c.fail(E.MOD_NOT_FOUND);
    c.out32(2, modHandle(m)); return 1;
  }];
  K.GetModuleHandleExW = [3, (c) => {
    let m;
    if (c.arg(0) & 4) m = moduleAt(c, c.arg(1));
    else { const n = c.wstr(1); m = n ? moduleNamed(c, n) : c.proc.exe; }
    if (!m) return c.fail(E.MOD_NOT_FOUND);
    c.out32(2, modHandle(m)); return 1;
  }];
  const loadLib = (c, name) => {
    if (!name) return c.fail(E.INVALID_PARAMETER);
    const before = c.proc.moduleList.length;
    const m = c.proc.loadModule(name);
    if (!m) { vm.warn(`LoadLibrary(${name}) failed`); return c.fail(E.MOD_NOT_FOUND); }
    // attach newly loaded native modules (dependencies first)
    for (let i = before; i < c.proc.moduleList.length; i++) { const nm = c.proc.moduleList[i]; if (!nm.attached) vm.attachModule(c.thread, nm); }
    return modHandle(m);
  };
  K.LoadLibraryA = [1, (c) => loadLib(c, c.str(0))];
  K.LoadLibraryW = [1, (c) => loadLib(c, c.wstr(0))];
  K.LoadLibraryExA = [3, (c) => loadLib(c, c.str(0))];
  K.LoadLibraryExW = [3, (c) => loadLib(c, c.wstr(0))];
  K.FreeLibrary = [1, (c) => 1];
  K.FreeLibraryAndExitThread = [2, (c) => vm.exitThread(c.thread, c.arg(1)), { noreturn: true }];
  K.DisableThreadLibraryCalls = [1, () => 1];
  K.GetProcAddress = [2, (c) => {
    const m = c.proc.moduleByHandle(c.arg(0));
    if (!m) return c.fail(E.MOD_NOT_FOUND);
    const a = c.arg(1);
    const byOrd = a < 0x10000;
    const name = byOrd ? null : mem.readCString(a);
    if (m.builtin) {
      if (byOrd) { const d = api.dlls.get(m.name); const n = d?.ordinals.get(a); if (!n) { vm.warn(`GetProcAddress(${m.name}, #${a}) unknown`); return c.fail(E.PROC_NOT_FOUND); } return api.thunkFor(m.name, n); }
      if (!api.lookup(m.name, name)) { vm.warn(`GetProcAddress(${m.name}, ${name}) -> NULL (not implemented)`); return c.fail(E.PROC_NOT_FOUND); }
      return api.thunkFor(m.name, name);
    }
    const addr = c.proc.resolveExport(m, name, byOrd ? a : null, c.proc.exe);
    return addr || c.fail(E.PROC_NOT_FOUND);
  }];
  const modFileName = (c, wide) => {
    const m = c.proc.moduleByHandle(c.arg(0));
    if (!m) return c.fail(E.MOD_NOT_FOUND);
    const s = c.proc.moduleFileName(m);
    const buf = c.arg(1), size = c.arg(2);
    if (!size) return 0;
    const n = Math.min(s.length, size - 1);
    if (wide) mem.writeWString(buf, s.slice(0, n), size); else mem.writeCString(buf, s.slice(0, n), size);
    if (n < s.length) c.setLastError(E.INSUFFICIENT_BUFFER); else c.setLastError(0);
    return n;
  };
  K.GetModuleFileNameA = [3, (c) => modFileName(c, false)];
  K.GetModuleFileNameW = [3, (c) => modFileName(c, true)];

  // Resources
  const findRes = (c, type, name, lang) => {
    const m = c.proc.moduleByHandle(c.arg(0));
    if (!m || m.builtin) return c.fail(E.RESOURCE_TYPE_NOT_FOUND);
    const r = findResource(m, mem, type, name, lang);
    if (!r) return c.fail(E.RESOURCE_NAME_NOT_FOUND);
    return c.proc.handles.create({ type: 'resource', addr: r.addr, size: r.size });
  };
  const resId = (v, wide) => (v < 0x10000 ? v : wide ? mem.readWString(v) : mem.readCString(v));
  K.FindResourceA = [3, (c) => findRes(c, resId(c.arg(2), false), resId(c.arg(1), false), -1)];
  K.FindResourceW = [3, (c) => findRes(c, resId(c.arg(2), true), resId(c.arg(1), true), -1)];
  K.FindResourceExA = [4, (c) => findRes(c, resId(c.arg(1), false), resId(c.arg(2), false), -1)];
  K.FindResourceExW = [4, (c) => findRes(c, resId(c.arg(1), true), resId(c.arg(2), true), -1)];
  K.LoadResource = [2, (c) => { const r = c.proc.handles.getAs(c.arg(1), 'resource'); return r ? c.arg(1) : c.fail(E.INVALID_HANDLE); }];
  K.LockResource = [1, (c) => { const r = c.proc.handles.getAs(c.arg(0), 'resource'); return r ? r.addr : 0; }];
  K.SizeofResource = [2, (c) => { const r = c.proc.handles.getAs(c.arg(1), 'resource'); return r ? r.size : 0; }];
  K.FreeResource = [1, () => 0];

  // ---------------------------------------------------------------- time
  // (TICK_BASE: a fake uptime so GetTickCount does not start at 0; the JIT's fast path computes the same value)
  // (the tick count steps by the 15.625 ms clock tick, as Windows': core/timer-res.js)
  K.GetTickCount = [0, () => (TICK_BASE + vm.timerRes.tickCount(vm.clock.now())) >>> 0];
  K.GetTickCount64 = [0, (c) => { const t = BigInt(TICK_BASE + vm.timerRes.tickCount(vm.clock.now())); c.cpu.edx = Number(t >> 32n); return Number(t & 0xffffffffn); }];
  K.QueryPerformanceFrequency = [1, (c) => { c.out64(0, 10000000n); return 1; }];
  K.QueryPerformanceCounter = [1, (c) => { c.out64(0, BigInt(Math.floor(vm.clock.now() * 10000))); return 1; }];
  K.GetSystemTimeAsFileTime = [1, (c) => { c.out64(0, msToFiletime(vm.clock.wall())); }];
  K.GetSystemTime = [1, (c) => writeSystemTime(mem, c.arg(0), vm.clock.wall())];
  // local time: the host's time zone (vm.clock.zone)
  const zone = () => vm.clock.zone ?? utcZone;
  const localNow = () => { const w = vm.clock.wall(); return w + zone()(w) * 60000; };
  K.GetLocalTime = [1, (c) => writeSystemTime(mem, c.arg(0), localNow())];
  K.SetLocalTime = [1, () => 1];
  K.SystemTimeToFileTime = [2, (c) => { c.out64(1, msToFiletime(readSystemTime(mem, c.arg(0)))); return 1; }];
  K.FileTimeToSystemTime = [2, (c) => { writeSystemTime(mem, c.arg(1), filetimeToMs(mem.read64(c.arg(0)))); return 1; }];
  // (as Windows: the current bias, daylight saving included, whatever the date converted)
  const currentBiasMs = () => zone()(vm.clock.wall()) * 60000;
  K.FileTimeToLocalFileTime = [2, (c) => { c.out64(1, mem.read64(c.arg(0)) + BigInt(currentBiasMs()) * 10000n); return 1; }];
  K.LocalFileTimeToFileTime = [2, (c) => { c.out64(1, mem.read64(c.arg(0)) - BigInt(currentBiasMs()) * 10000n); return 1; }];
  K.SystemTimeToTzSpecificLocalTime = [3, (c) => {
    const utc = readSystemTime(mem, c.arg(1));
    const off = c.arg(0) ? tziOffsetAt(readTzi(c.arg(0)), utc) : zone()(utc);
    writeSystemTime(mem, c.arg(2), utc + off * 60000); return 1;
  }];
  K.TzSpecificLocalTimeToSystemTime = [3, (c) => {
    const local = readSystemTime(mem, c.arg(1));
    const z = c.arg(0) ? ((tzi) => (ms) => tziOffsetAt(tzi, ms))(readTzi(c.arg(0))) : zone();
    writeSystemTime(mem, c.arg(2), localToUtc(z, local)); return 1;
  }];
  K.CompareFileTime = [2, (c) => { const a = mem.read64(c.arg(0)), b = mem.read64(c.arg(1)); return a < b ? 0xffffffff : a > b ? 1 : 0; }];
  K.FileTimeToDosDateTime = [3, (c) => {
    const d = new Date(filetimeToMs(mem.read64(c.arg(0))));
    c.out16(1, ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate());
    c.out16(2, (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1));
    return 1;
  }];
  K.DosDateTimeToFileTime = [3, (c) => {
    const dd = c.arg(0) & 0xffff, tt = c.arg(1) & 0xffff;
    const ms = Date.UTC(1980 + (dd >> 9), ((dd >> 5) & 15) - 1, dd & 31, tt >> 11, (tt >> 5) & 63, (tt & 31) * 2);
    c.out64(2, msToFiletime(ms)); return 1;
  }];
  // TIME_ZONE_INFORMATION: Bias, StandardName[32], StandardDate, StandardBias, DaylightName[32], DaylightDate, DaylightBias
  // snapshot: cache (time zone answers)
  const tziCache = new Map();
  const currentTzi = () => {
    const w = vm.clock.wall(), year = new Date(w).getUTCFullYear();
    let t = tziCache.get(year);
    if (!t) tziCache.set(year, (t = timeZoneInfo(zone(), year, zone() === hostZone ? hostZoneNames(year) : {})));
    return t;
  };
  const writeRule = (p, r) => { mem.fill(p, 16, 0); if (!r) return; mem.write16(p, r.year); mem.write16(p + 2, r.month); mem.write16(p + 4, r.dayOfWeek); mem.write16(p + 6, r.day); mem.write16(p + 8, r.hour); mem.write16(p + 10, r.minute); };
  const readRule = (p) => ({ year: mem.read16(p), month: mem.read16(p + 2), dayOfWeek: mem.read16(p + 4), day: mem.read16(p + 6), hour: mem.read16(p + 8), minute: mem.read16(p + 10) });
  function readTzi(p) { return { bias: mem.readS32(p), standardDate: readRule(p + 68), standardBias: mem.readS32(p + 84), daylightDate: readRule(p + 152), daylightBias: mem.readS32(p + 168) }; }
  K.GetTimeZoneInformation = [1, (c) => {
    const p = c.arg(0), t = currentTzi();
    mem.fill(p, 172, 0);
    mem.write32(p, t.bias >>> 0); mem.writeWString(p + 4, t.standardName.slice(0, 31), 32); writeRule(p + 68, t.standardDate); mem.write32(p + 84, t.standardBias >>> 0);
    mem.writeWString(p + 88, t.daylightName.slice(0, 31), 32); writeRule(p + 152, t.daylightDate); mem.write32(p + 168, t.daylightBias >>> 0);
    if (!t.daylightDate) return 0; // TIME_ZONE_ID_UNKNOWN
    return zone()(vm.clock.wall()) === -t.bias ? 1 : 2; // TIME_ZONE_ID_STANDARD / DAYLIGHT
  }];
  K.GetSystemTimes = [3, (c) => { c.out64(0, 0n); c.out64(1, 0n); c.out64(2, BigInt(Math.floor(vm.clock.now() * 10000))); return 1; }];

  // ---------------------------------------------------------------- toolhelp32 snapshots
  K.CreateToolhelp32Snapshot = [2, (c) => {
    const flags = c.arg(0);
    const snap = { type: 'snapshot', modules: [], i: 0, pi: 0, ti: 0 };
    if (flags & 0x18) snap.modules = c.proc.moduleList.slice();
    return c.proc.handles.create(snap);
  }];
  const modEntry = (c, p, m, wide) => {
    mem.write32(p, wide ? 1064 : 548); mem.write32(p + 4, 1); mem.write32(p + 8, c.proc.pid); mem.write32(p + 12, 1); mem.write32(p + 16, 1);
    mem.write32(p + 20, m.base); mem.write32(p + 24, m.size); mem.write32(p + 28, m.base);
    if (wide) { mem.writeWString(p + 32, m.name, 256); mem.writeWString(p + 544, c.proc.moduleFileName(m), 260); } else { mem.writeCString(p + 32, m.name, 256); mem.writeCString(p + 288, c.proc.moduleFileName(m), 260); }
  };
  K.Module32First = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s || !s.modules.length) return c.fail(E.NO_MORE_FILES); s.i = 1; modEntry(c, c.arg(1), s.modules[0], false); return 1; }];
  K.Module32Next = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s || s.i >= s.modules.length) return c.fail(E.NO_MORE_FILES); modEntry(c, c.arg(1), s.modules[s.i++], false); return 1; }];
  K.Module32FirstW = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s || !s.modules.length) return c.fail(E.NO_MORE_FILES); s.i = 1; modEntry(c, c.arg(1), s.modules[0], true); return 1; }];
  K.Module32NextW = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s || s.i >= s.modules.length) return c.fail(E.NO_MORE_FILES); modEntry(c, c.arg(1), s.modules[s.i++], true); return 1; }];
  const procEntry = (c, p) => { mem.write32(p, 296); mem.write32(p + 4, 1); mem.write32(p + 8, c.proc.pid); mem.write32(p + 12, 0); mem.write32(p + 16, 0); mem.write32(p + 20, c.proc.threads.length); mem.write32(p + 24, 4); mem.write32(p + 28, 8); mem.write32(p + 32, 0); mem.writeCString(p + 36, c.proc.exe.name, 260); };
  K.Process32First = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s) return c.fail(E.INVALID_HANDLE); s.pi = 1; procEntry(c, c.arg(1)); return 1; }];
  K.Process32Next = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s || s.pi >= 1) return c.fail(E.NO_MORE_FILES); s.pi = 1; procEntry(c, c.arg(1)); return 1; }];
  const threadEntry = (c, p, t) => { mem.write32(p, 28); mem.write32(p + 4, 1); mem.write32(p + 8, t.id); mem.write32(p + 12, c.proc.pid); mem.write32(p + 16, t.priority + 8); mem.write32(p + 20, 0); mem.write32(p + 24, 0); };
  K.Thread32First = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s) return c.fail(E.INVALID_HANDLE); s.ti = 1; threadEntry(c, c.arg(1), c.proc.threads[0]); return 1; }];
  K.Thread32Next = [2, (c) => { const s = c.proc.handles.getAs(c.arg(0), 'snapshot'); if (!s || s.ti >= c.proc.threads.length) return c.fail(E.NO_MORE_FILES); threadEntry(c, c.arg(1), c.proc.threads[s.ti++]); return 1; }];
  K.Heap32ListFirst = [2, (c) => c.fail(E.NO_MORE_FILES)];
  K.Heap32ListNext = [2, (c) => c.fail(E.NO_MORE_FILES)];
  K.Toolhelp32ReadProcessMemory = [5, (c) => { mem.copy(c.arg(2), c.arg(1), c.arg(3)); c.out32(4, c.arg(3)); return 1; }];

  // Fiber-local storage (Vista+; the CRT probes for it): implemented on top of TLS slots
  K.FlsAlloc = [1, (c) => K.TlsAlloc[1](c)];
  K.FlsFree = [1, (c) => K.TlsFree[1](c)];
  K.FlsGetValue = [1, (c) => K.TlsGetValue[1](c)];
  K.FlsSetValue = [2, (c) => K.TlsSetValue[1](c)];

  // Undecorated aliases, W variants, comm/console stubs
  K.lstrcpy = [2, (c) => { mem.writeCString(c.arg(0), mem.readCString(c.arg(1))); return c.arg(0); }];
  K.lstrcpyn = [3, (c) => { mem.writeCString(c.arg(0), mem.readCString(c.arg(1)), c.arg(2)); return c.arg(0); }];
  K.lstrcat = [2, (c) => { const d = mem.readCString(c.arg(0)); mem.writeCString(c.arg(0), d + mem.readCString(c.arg(1))); return c.arg(0); }];
  K.lstrcmp = [2, (c) => { const a = mem.readCString(c.arg(0)), b = mem.readCString(c.arg(1)); return (a < b ? -1 : a > b ? 1 : 0) >>> 0; }];
  K.lstrcmpi = [2, (c) => { const a = mem.readCString(c.arg(0)).toLowerCase(), b = mem.readCString(c.arg(1)).toLowerCase(); return (a < b ? -1 : a > b ? 1 : 0) >>> 0; }];
  K.lstrlen = [1, (c) => (c.arg(0) ? mem.readCString(c.arg(0)).length : 0)];
  K.GetStringTypeExW = [5, (c) => { const s = c.sarg(3) < 0 ? mem.readWString(c.arg(2)) : mem.readWStringN(c.arg(2), c.arg(3)); for (let i = 0; i < s.length; i++) mem.write16(c.arg(4) + 2 * i, 0); return 1; }];
  for (const n of ['SetCommState', 'GetCommState', 'SetupComm', 'PurgeComm', 'SetCommTimeouts', 'GetCommTimeouts', 'SetCommMask', 'GetCommMask', 'WaitCommEvent', 'GetCommConfig', 'SetCommConfig', 'ClearCommError', 'EscapeCommFunction', 'TransmitCommChar', 'GetCommModemStatus', 'SetNamedPipeHandleState', 'ReadConsoleInputA', 'PeekConsoleInputA', 'SetConsoleCursorInfo', 'GetConsoleCursorInfo', 'SetConsoleScreenBufferSize', 'SetConsoleWindowInfo', 'WriteConsoleOutputA', 'ReadConsoleOutputA', 'FillConsoleOutputCharacterA', 'FillConsoleOutputAttribute', 'SetConsoleCursorPosition', 'WriteConsoleOutputCharacterA', 'ScrollConsoleScreenBufferA']) K[n] = [api.signatures.get(n), (c) => c.fail(E.INVALID_HANDLE)];
  K.GetNumberOfConsoleInputEvents = [2, (c) => { c.out32(1, 0); return 1; }];
  K.GetLargestConsoleWindowSize = [1, () => (25 << 16) | 80];
  K.CreateProcessA = [10, (c) => createProcess(c, c.str(0), c.str(1), c.str(7), false)];
  K.CreateProcessW = [10, (c) => createProcess(c, c.wstr(0), c.wstr(1), c.wstr(7), true)];
  /**
   * CreateProcess (docs/processes.md): the image found as Windows finds it — the application name, else the command
   * line's first token (quoted, or the shortest run of its words naming a file, `.exe` added to a name without an
   * extension) in the creator's folder, the current directory, then the system folders — runs in a machine of its own
   * (core/procs.js), with the creator's environment (or the block given), current directory, DLL overrides and, with
   * bInheritHandles, its inheritable handles. CREATE_SUSPENDED (4) leaves the main thread suspended.
   */
  function createProcess(c, app, cmd, cwd, wide) {
    const proc = c.proc, flags = c.arg(5) >>> 0;
    const image = findImage(proc, app, cmd);
    const what = `CreateProcess(app=${app ?? '-'}, cmd=${cmd ?? '-'}, cwd=${cwd ?? proc.cwd}, inherit=${c.arg(4) ? 1 : 0}, flags=0x${flags.toString(16)}) from ${proc.symbolize(c.retAddr)}`;
    vm.log('procctx', `${what} — previous API calls of t${c.thread.id}:\n  ${vm.recentApiCalls(80, c.thread.id).join('\n  ')}`); // (what led to it)
    if (!image) { vm.warn(`${what} failed: image not found`); return c.fail(E.FILE_NOT_FOUND); }
    const bytes = vm.vfs.readFile(image);
    if (!bytes || bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) { vm.warn(`${what} failed: ${image} is not a Windows program`); return c.fail(193); } // ERROR_BAD_EXE_FORMAT
    const env = c.arg(6) ? readEnvBlock(c.arg(6), wide || (flags & 0x400) !== 0) : Object.fromEntries(proc.env);
    const inherit = c.arg(4) !== 0;
    let child;
    try {
      child = vm.spawnProcess({ exePath: image, exeBytes: bytes, cmdline: cmd ?? `"${image}"`, cwd: cwd ? proc.path(cwd) : proc.cwd, env,
        dllOverrides: Object.fromEntries(proc.dllOverrides), patches: proc.patches }); // (its handles — windows too — from blocks of its own: core/procs.js)
    } catch (e) { vm.warn(`${what} failed: ${e.message}`); return c.fail(e.processLimit || e instanceof RangeError ? E.NOT_ENOUGH_MEMORY : 193); } // (too many processes, no address space for its memory; else its image did not load)
    const cp = child.proc, main = cp.threads[0];
    if (inherit) for (const o of proc.handles.inheritInto(cp.handles)) shared(o);
    if (flags & 4) { main.state = TS.SUSPENDED; main.suspendCount = 1; }
    const pi = c.arg(9);
    if (pi) { mem.write32(pi, proc.handles.create(cp)); mem.write32(pi + 4, proc.handles.create(main)); mem.write32(pi + 8, cp.pid); mem.write32(pi + 12, main.id); }
    vm.warn(`${what}: process ${cp.pid} (${image}, main thread ${main.id})${inherit ? `, ${cp.handles.inherit?.size ?? 0} handle(s) inherited` : ''}`);
    return 1;
  }
  /** the image CreateProcess runs (null: none) */
  function findImage(proc, app, cmd) {
    const exists = (p) => { const st = vm.vfs.stat(p); return st && !st.isDir ? p : null; };
    const dirs = [proc.exeDir, proc.cwd, 'C:\\Windows\\System32', 'C:\\Windows'];
    const absolute = (n) => /^[a-z]:|^\\/i.test(n);
    const look = (name, explicit) => {
      for (const n of /\.[^\\.]*$/.test(name) ? [name] : [name + '.exe', name]) {
        if (absolute(n) || explicit) { const p = exists(proc.path(n)); if (p) return p; if (absolute(n)) continue; } // (an application name: relative to the current directory)
        for (const d of dirs) { const p = exists(proc.path(d + '\\' + n)); if (p) return p; }
      }
      return null;
    };
    if (app) return look(app, true);
    const s = (cmd ?? '').trim();
    if (s.startsWith('"')) { const e = s.indexOf('"', 1); return look(e < 0 ? s.slice(1) : s.slice(1, e), false); }
    const words = s.split(/[ \t]+/);
    for (let i = 1; i <= words.length; i++) { const p = look(words.slice(0, i).join(' '), false); if (p) return p; }
    return null;
  }
  /** an environment block (k=v\0 ... \0) as an object */
  function readEnvBlock(p, wide) {
    const out = {};
    for (let n = 0; n < 4096; n++) {
      const s = wide ? mem.readWString(p) : mem.readCString(p);
      if (!s) break;
      p += (s.length + 1) * (wide ? 2 : 1);
      const i = s.indexOf('=', 1); if (i > 0) out[s.slice(0, i)] = s.slice(i + 1);
    }
    return out;
  }
  K.WinExec = [2, (c) => { vm.warn(`WinExec(${c.str(0)}) refused`); return 2; }];
  K.GetLogicalProcessorInformation = [2, (c) => c.fail(E.INSUFFICIENT_BUFFER)];

  // ---------------------------------------------------------------- Vista+ (docs/compat-scan.md "kernel32 Vista+")
  // the creation functions with flags instead of BOOLs (CREATE_EVENT_MANUAL_RESET 1, CREATE_EVENT_INITIAL_SET 2,
  // CREATE_MUTEX_INITIAL_OWNER 1); the access mask is not checked
  const eventEx = (c, name) => createNamed(c, name, () => ({ type: 'event', manual: (c.arg(2) & 1) !== 0, signaled: (c.arg(2) & 2) !== 0 }), c.arg(0));
  K.CreateEventExA = [4, (c) => eventEx(c, c.str(1))];
  K.CreateEventExW = [4, (c) => eventEx(c, c.wstr(1))];
  K.CreateMutexExA = [4, (c) => createNamed(c, c.str(1), () => new Mutex(mutexStates, c.arg(2) & 1 ? c.thread.id : 0), c.arg(0))];
  K.CreateMutexExW = [4, (c) => createNamed(c, c.wstr(1), () => new Mutex(mutexStates, c.arg(2) & 1 ? c.thread.id : 0), c.arg(0))];
  K.CreateSemaphoreExA = [6, (c) => createNamed(c, c.str(3), () => ({ type: 'semaphore', count: c.sarg(1), max: c.sarg(2) }), c.arg(0))];
  K.CreateSemaphoreExW = [6, (c) => createNamed(c, c.wstr(3), () => ({ type: 'semaphore', count: c.sarg(1), max: c.sarg(2) }), c.arg(0))];
  K.InitializeCriticalSectionEx = [3, (c) => { K.InitializeCriticalSection[1](c); mem.write32(c.arg(0) + 20, c.arg(1) & 0xffffff); return 1; }];
  // Encode/DecodePointer: the pointer XORed with a per-process cookie and rotated right by its low 5 bits, as Windows
  // does; the cookie is fixed per process id here (a run repeats itself; Windows draws it at random)
  const rotr = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
  const cookieOf = (pid) => (Math.imul(pid | 0x10001, 0x9e3779b1) ^ 0x2f6b5d17) >>> 0;
  const encode = (v, k) => rotr((v ^ k) >>> 0, k & 31);
  const decode = (v, k) => (rotr(v, (32 - (k & 31)) & 31) ^ k) >>> 0;
  const SYSTEM_COOKIE = 0x6d1a2c35;
  K.EncodePointer = [1, (c) => encode(c.arg(0), cookieOf(c.proc.pid))];
  K.DecodePointer = [1, (c) => decode(c.arg(0), cookieOf(c.proc.pid))];
  K.EncodeSystemPointer = [1, (c) => encode(c.arg(0), SYSTEM_COOKIE)];
  K.DecodeSystemPointer = [1, (c) => decode(c.arg(0), SYSTEM_COOKIE)];
  // vectored exception / continue handlers (win32/seh.js calls them): the handle is a block of the process heap, as
  // Windows returns its list entry
  const addVectored = (c, list) => {
    const h = c.proc.processHeap.alloc(8, true);
    if (!h) return c.fail(E.NOT_ENOUGH_MEMORY);
    const v = c.proc[list] ??= [];
    if (c.arg(0)) v.unshift({ h, fn: c.arg(1) }); else v.push({ h, fn: c.arg(1) });
    return h;
  };
  const removeVectored = (c, list) => {
    const v = c.proc[list] ?? [], i = v.findIndex((e) => e.h === c.arg(0));
    if (i < 0) return 0;
    c.proc.processHeap.free_(v[i].h); v.splice(i, 1);
    return 1;
  };
  K.AddVectoredExceptionHandler = [2, (c) => addVectored(c, 'vectored')];
  K.RemoveVectoredExceptionHandler = [1, (c) => removeVectored(c, 'vectored')];
  K.AddVectoredContinueHandler = [2, (c) => addVectored(c, 'vectoredContinue')];
  K.RemoveVectoredContinueHandler = [1, (c) => removeVectored(c, 'vectoredContinue')];
  K.GetSystemTimePreciseAsFileTime = [1, (c) => { c.out64(0, msToFiletime(vm.clock.wall())); }];
  K.GetCurrentProcessorNumber = [0, () => 0];
  K.SetThreadStackGuarantee = [1, (c) => { c.out32(0, 0); return 1; }]; // (the previous guarantee: none)
  K.IsWow64Process = [2, (c) => { c.out32(1, 0); return 1; }]; // (a 32-bit Windows: no WOW64 layer)
  registerKernel32Sync(K, vm, { enterCS, leaveCS });
  K.GetSystemDefaultLangID2 = K.GetVersion;

  api.define('kernel32.dll', K);
  registerKernel32File(api, vm, { createNamed, openNamed });
}

function alignPage(v) { return (v + 0xfff) & ~0xfff; }

/** Allocate a persistent ANSI string in the process heap; returns its address. */
export function allocString(ctx, s) {
  const p = ctx.proc.processHeap.alloc(s.length + 1);
  ctx.mem.writeCString(p, s);
  return p;
}
export function allocWString(ctx, s) {
  const p = ctx.proc.processHeap.alloc(2 * (s.length + 1));
  ctx.mem.writeWString(p, s);
  return p;
}
