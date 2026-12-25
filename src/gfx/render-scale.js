// Adaptive internal render resolution of the Direct3D 8/9 backend (docs/render-worker.md section 10).
//
// On a machine without a GPU (the WebGL renderer is a software rasterizer: SwiftShader, llvmpipe, Microsoft Basic
// Render...) the browser's GPU process rasterizes on the CPU and the frame's pixel work dominates. The backend then
// draws the back buffers — and the render targets of their size (a game's screen-sized post-processing targets) — into
// GL storage `s` times smaller in each direction, and upscales the back buffer to the canvas at present. Everything the
// game sees keeps the Direct3D sizes: surface descriptions, viewports, scissor and clear rectangles, StretchRect
// rectangles and readbacks (read back at full size, upsampled); only the picture's sharpness changes.
//
// This module holds the coordinate mapping (pure functions, tested) and the controller: per presented frame its
// render time — the backend's busy time between two presents: the render worker's replay, the GL calls blocked while
// the GPU process is behind included (it is behind whenever the rasterizer is the bottleneck) — against the frame
// budget. The scale steps down when the frames are render-bound for ~1.5 s, up when the next step's predicted render
// time stays comfortably under the budget for ~4 s; a step down that did not lower the render time is undone. (A fence
// after the present was tried as a measure of the GPU work left: Chrome updates a sync object's status between tasks of
// the worker's event loop, which a busy render worker reaches late — seconds measured, useless.)
//
// ORTHROS_RENDER_SCALE (worker debug global, switchable within a session): 'auto' (on a software GPU only; not the default: no fps gain measured),
// 'off', or a number in (0, 1] (that fixed scale, on any GPU — testing). ORTHROS_RENDER_BUDGET: the frame budget in ms
// (default 1000/30).

/** the scales the controller moves through, largest first (never below the last) */
export const SCALE_STEPS = Object.freeze([1, 0.85, 0.75, 0.6, 0.5]);
/** extra low step available only on software rasterizers when frames remain heavily over budget */
const SW_SCALE_STEPS = Object.freeze([1, 0.85, 0.75, 0.6, 0.5, 0.4]);
/** a fixed scale's lower bound */
const FIXED_MIN = 0.25;
/** frames render-bound this long before a step down; fast path when > 2x budget; under budget this long before a step up (ms) */
const DOWN_MS = 1500, DOWN_FAST_MS = 600, UP_MS = 4000;
/** after a change, the frames of this long are not judged (their GL work straddles the change) */
const SETTLE_MS = 500;
/** a step down that brought no gain is undone and the next one waits this long (ms) */
const NO_GAIN_HOLD_MS = 30000, MAX_HOLD_MS = 600000;
/** a step down is judged over the frames of this long after it (ms) */
const GAIN_MS = 3000;

/** GL size of a Direct3D size `w` at scale `k` */
export const scaledSize = (w, k) => (k === 1 ? w : Math.max(1, Math.round(w * k)));

/**
 * The GL window rectangle [x, y, w, h] of a Direct3D rectangle (l, t, r, b) on a target of Direct3D height `dh`: rows
 * flipped (GL rows go up) unless `flip` (texture targets are drawn y-flipped, their rows in Direct3D order), each edge
 * scaled by kx / ky and rounded — adjacent rectangles stay adjacent.
 */
export function glRect(l, t, r, b, dh, flip, kx, ky, out = [0, 0, 0, 0]) {
  const y0 = flip ? t : dh - b, y1 = flip ? b : dh - t;
  const X0 = kx === 1 ? l : Math.round(l * kx), X1 = kx === 1 ? r : Math.round(r * kx);
  const Y0 = ky === 1 ? y0 : Math.round(y0 * ky), Y1 = ky === 1 ? y1 : Math.round(y1 * ky);
  out[0] = X0; out[1] = Y0; out[2] = X1 - X0; out[3] = Y1 - Y0;
  return out;
}
/** a Direct3D column `x` of target `f` (bindTarget's record) in its GL storage */
export const glEdgeX = (f, x) => (f.kx === 1 ? x : Math.round(x * f.kx));
/** a Direct3D row edge `y` of target `f` in its GL storage (GL rows up unless the target is y-flipped) */
export const glEdgeY = (f, y) => { const v = f.flip ? y : f.dh - y; return f.ky === 1 ? v : Math.round(v * f.ky); };

/**
 * GL size of mip level `level` of a texture whose level 0 is (w0, h0) Direct3D texels, stored at scale `k`: level 0 scaled,
 * the others halved from it as GL requires of a complete texture.
 */
export function scaledLevel(w0, h0, k, level) {
  const w = scaledSize(w0, k), h = scaledSize(h0, k);
  return [Math.max(1, w >> level), Math.max(1, h >> level)];
}

/** Nearest-texel resample of RGBA8 pixels (a scaled texture level uploaded from guest memory: a rare path). */
export function resampleRgba(src, w, h, dw, dh) {
  const out = new Uint8Array(dw * dh * 4), s32 = new Uint32Array(src.buffer, src.byteOffset, w * h), d32 = new Uint32Array(out.buffer);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) * h / dh)) * w;
    for (let x = 0; x < dw; x++) d32[y * dw + x] = s32[sy + Math.min(w - 1, Math.floor((x + 0.5) * w / dw))];
  }
  return out;
}

/**
 * The mode a value of ORTHROS_RENDER_SCALE asks for: { mode: 'auto' | 'off' | 'fixed', s }.
 * `gpu` may be a boolean (`software` flag, legacy callers/tests) or a gpuClass string
 * ('software' | 'integrated' | 'discrete' | 'unknown').
 * Full native resolution (`off`, scale 1.0) is the default on every GPU. Adaptive scaling is opt-in via
 * `ORTHROS_RENDER_SCALE=auto` (or a fixed factor in (0, 1]).
 */
export function scaleMode(v, gpu) {
  if (v === 'off' || v === 0 || v === '0' || v === false) return { mode: 'off', s: 1 };
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' && v !== 'auto' ? Number(v) : NaN;
  if (n > 0 && n <= 1) return { mode: 'fixed', s: Math.max(FIXED_MIN, n) };
  const kind = typeof gpu === 'string' ? gpu : gpu ? 'software' : 'discrete';
  if (v === 'auto') return { mode: 'auto', s: kind === 'software' ? 0.5 : 1 };
  return { mode: 'off', s: 1 };
}

/**
 * Pick the automatic first-launch display mode from `modes` for `screenPx` and `gpuKind`:
 * - discrete / unknown: uncapped (largest mode)
 * - integrated: ~1920x1080 pixel budget
 * - software: ~1024x768 pixel budget
 * When capping, prefers a mode matching the player's screen aspect ratio (within 4%) of comparable area
 * (e.g. 1280x720 on a 16:9 screen without a GPU, 1920x1200 on a 16:10 integrated laptop).
 */
export function pickCappedMode(modes, screenPx, gpuKind) {
  const largest = (list) => {
    let best = null;
    for (const m of list) if (!best || m[0] * m[1] > best[0] * best[1] || (m[0] * m[1] === best[0] * best[1] && m[0] > best[0])) best = m;
    return best;
  };
  if (!modes?.length) return null;
  const capPx = gpuKind === 'software' ? 1024 * 768 : gpuKind === 'integrated' ? 1920 * 1080 : Infinity;
  const [sw, sh] = screenPx ?? [1920, 1080];
  if (!Number.isFinite(capPx) || sw * sh <= capPx) return largest(modes);
  const scrAspect = sw / sh;
  const aspectMaxPx = Math.round(capPx * (gpuKind === 'software' ? 1.35 : 1.2));
  const aspectMinPx = Math.round(capPx * 0.65);
  let bestAspect = null, bestAspectDist = Infinity;
  for (const m of modes) {
    const area = m[0] * m[1];
    if (area < aspectMinPx || area > aspectMaxPx) continue;
    if (Math.abs((m[0] / m[1]) / scrAspect - 1) > 0.04) continue;
    const dist = Math.abs(area - capPx);
    if (!bestAspect || dist < bestAspectDist || (dist === bestAspectDist && area < bestAspect[0] * bestAspect[1])) {
      bestAspect = m; bestAspectDist = dist;
    }
  }
  if (bestAspect) return bestAspect;
  // Wide / ultra-wide display (e.g. 21:9, 32:9) whose exact aspect ratio has no mode in the capped area band:
  // prefer the closest widescreen mode (e.g. 1280x720 on software, 1920x1080 on integrated) over a 4:3 mode.
  if (scrAspect > 1.5) {
    let bestWide = null, bestRatioDiff = Infinity, bestAreaDist = Infinity;
    for (const m of modes) {
      const area = m[0] * m[1], aspect = m[0] / m[1];
      if (area < aspectMinPx || area > aspectMaxPx || aspect < 1.5) continue;
      const ratioDiff = Math.abs(aspect / scrAspect - 1), areaDist = Math.abs(area - capPx);
      if (!bestWide || ratioDiff < bestRatioDiff - 0.02 || (Math.abs(ratioDiff - bestRatioDiff) <= 0.02 && areaDist < bestAreaDist)) {
        bestWide = m; bestRatioDiff = ratioDiff; bestAreaDist = areaDist;
      }
    }
    if (bestWide) return bestWide;
  }
  const under = modes.filter((m) => m[0] * m[1] <= capPx);
  if (under.length) {
    let best = null;
    for (const m of under) {
      if (!best) { best = m; continue; }
      const da = m[0] * m[1] - best[0] * best[1];
      if (da > 0 || (da === 0 && Math.abs((m[0] / m[1]) / scrAspect - 1) < Math.abs((best[0] / best[1]) / scrAspect - 1))) best = m;
    }
    return best;
  }
  let smallest = modes[0];
  for (const m of modes) if (m[0] * m[1] < smallest[0] * smallest[1]) smallest = m;
  return smallest;
}

const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

/**
 * The decision part (no GL): frames measured (`add`) and the scale to use next (`decide`). Hysteresis: down only when the
 * frames are over budget *and* their render time is most of the frame (the render is what holds them), up only when the
 * next step's predicted render time — the measured one times the pixel ratio, an overestimate as part of it does not
 * scale with pixels — stays under 75 % of the budget: after a step up the frames are under budget, so they do not step
 * down again.
 */
export class ScaleController {
  constructor() { this.samples = []; this.changedAt = -Infinity; this.downFrom = null; this.noDownUntil = -Infinity; this.hold = 0; this.kept = 0; this.undone = 0; }
  /** the frame presented at `t` (scale `s`): `interval` since the previous present, `render` its render time (ms) */
  add(t, s, interval, render) {
    this.samples.push({ t, s, i: interval, r: render });
    while (this.samples.length > 256 || (this.samples.length && this.samples[0].t < t - 2 * UP_MS)) this.samples.shift();
  }
  /** the scale changed at `now`: the frames measured before it no longer count */
  changed(now) { this.changedAt = now; this.samples.length = 0; }
  /** the scale for the next frames (`s` the current one, `budget` the frame budget in ms, `steps` scale ladder) */
  decide(now, s, budget, steps = SCALE_STEPS, software = false) {
    const since = now - this.changedAt;
    // (the frames of the last `ms` at this scale, at least the last `n` of them: a menu at 2-3 fps has few frames per window)
    const window = (ms, n) => {
      const ok = this.samples.filter((x) => x.s === s && x.t >= this.changedAt + SETTLE_MS), recent = ok.filter((x) => x.t >= now - ms);
      return recent.length >= n ? recent : ok.slice(-n);
    };
    const k = steps.indexOf(s);
    // the verdict on the last step down: neither the render time nor the frame interval lower by 8 % (the frames bound
    // by work that does not scale with pixels — vertices, uploads, the replay, the emulator itself): undone, and the
    // next step down waits, twice longer at each such verdict (30 s, 1 min, ... 10 min: no oscillation).
    // On software rasterizers (SwiftShader/llvmpipe), scene transitions (load screen -> 3D map) can raise frame cost
    // during the 3 s verdict window even though scaling saves 4x-6x pixel work, so never undo back to 1.0 when still over budget.
    if (this.downFrom) {
      if (software) { this.downFrom = null; this.kept++; this.hold = 0; }
      else {
        if (since < GAIN_MS + SETTLE_MS) return s;
        const w = window(GAIN_MS, 4);
        if (w.length < 4) return s;
        const from = this.downFrom, r = median(w.map((x) => x.r)), i = median(w.map((x) => x.i));
        this.downFrom = null;
        if (r > 0.92 * from.r && i > 0.92 * from.i) { this.hold = Math.min(MAX_HOLD_MS, this.hold ? 2 * this.hold : NO_GAIN_HOLD_MS); this.noDownUntil = now + this.hold; this.undone++; return from.s; }
        this.kept++; this.hold = 0; // (a step that helped: the next ones are tried without the backed-off wait)
      }
    }
    if (since >= DOWN_FAST_MS + SETTLE_MS && k >= 0 && k < steps.length - 1 && now >= this.noDownUntil) {
      const wFast = window(DOWN_FAST_MS, 3);
      const rFast = wFast.length >= 3 ? median(wFast.map((x) => x.r)) : 0;
      const iFast = wFast.length >= 3 ? median(wFast.map((x) => x.i)) : 0;
      const heavy = wFast.length >= 3 && rFast > 2 * budget && iFast > budget * 1.1 && rFast >= 0.7 * iFast;
      const w = heavy ? wFast : since >= DOWN_MS + SETTLE_MS ? window(DOWN_MS, 4) : [];
      if (w.length >= (heavy ? 3 : 4)) {
        const r = heavy ? rFast : median(w.map((x) => x.r)), i = heavy ? iFast : median(w.map((x) => x.i));
        if (r > budget && i > budget * 1.05 && r >= 0.7 * i) {
          // Jump straight to the step whose pixel ratio (~ s^2) fits the budget instead of timidly stepping 1 -> 0.85
          // (where frame-to-frame scene variance on SwiftShader can mask the 8% gain check and trigger a 30s backoff).
          const est = s * Math.sqrt(budget / r);
          let nextK = k + 1;
          while (nextK + 1 < steps.length && steps[nextK] > est * 1.04) nextK++;
          this.downFrom = { s, r, i };
          return steps[nextK];
        }
      }
    }
    if (since >= UP_MS + SETTLE_MS && k > 0) {
      const w = window(UP_MS, 6);
      if (w.length >= 6) {
        const up = steps[k - 1], r = median(w.map((x) => x.r)) * (up / s) ** 2;
        if (r < 0.75 * budget) return up;
      }
    }
    if (k < 0) return steps.find((x) => x <= s) ?? steps[steps.length - 1]; // (from a fixed scale back to auto)
    return s;
  }
}

/**
 * The controller of one device, called at each present after the frame's flush. `busy()`: the backend's cumulative busy
 * time (ms). `stats`: the device statistics' `rscale` record (cumulative: readers take differences).
 */
export class RenderScale {
  /** @param {{ software?: boolean, gpuKind?: string, busy: () => number, now?: () => number }} o */
  constructor(o) {
    this.gpuKind = o.gpuKind ?? (o.software ? 'software' : 'discrete');
    this.software = this.gpuKind === 'software';
    this.integrated = this.gpuKind === 'integrated';
    this.busy = o.busy; this.now = o.now ?? (() => performance.now());
    this.ctl = new ScaleController(); this.lastT = null; this.lastBusy = 0; this.modeKey = undefined; this.mode = null;
    this.stats = { mode: 'off', s: 1, changes: 0, min: 1, frames: 0, renderMs: 0, intervalMs: 0, software: this.software, gpuKind: this.gpuKind };
  }
  /** the mode now (the debug global read at every present: switchable within a session) */
  currentMode() {
    const v = globalThis.ORTHROS_RENDER_SCALE;
    if (v !== this.modeKey || !this.mode) { this.modeKey = v; this.mode = scaleMode(v, this.gpuKind); this.stats.mode = this.mode.mode; this.reset(); }
    return this.mode;
  }
  /** the scale the targets are created with (fixed scale, or auto's starting scale — 0.5 on software GPUs) */
  initial() { const m = this.currentMode(); return m.mode === 'off' ? 1 : (m.s ?? 1); }
  /** measurement state dropped (mode change, context loss) */
  reset() { this.lastT = null; this.ctl = new ScaleController(); this.ctl.changed(this.now()); }
  /** A frame was presented and flushed at scale `s`: measured; the scale for the next frame returned. */
  present(s) {
    const m = this.currentMode(), now = this.now();
    // (measured in every mode on a software/integrated GPU, or with a forced scale)
    if (m.mode === 'off' && !this.software) return 1;
    const busy = this.busy?.() ?? 0, st = this.stats;
    if (this.lastT !== null) {
      const interval = now - this.lastT, b = Math.max(0, Math.min(interval, busy - this.lastBusy));
      st.frames++; st.renderMs += b; st.intervalMs += interval;
      this.ctl.add(now, s, interval, b);
    }
    this.lastT = now; this.lastBusy = busy;
    if (m.mode !== 'auto') return m.s;
    const budget = Number(globalThis.ORTHROS_RENDER_BUDGET) > 0 ? Number(globalThis.ORTHROS_RENDER_BUDGET) : 1000 / 30;
    const c = this.ctl, k0 = c.kept, u0 = c.undone;
    const next = c.decide(now, s, budget, this.software ? SW_SCALE_STEPS : SCALE_STEPS, this.software);
    st.kept = (st.kept ?? 0) + c.kept - k0; st.undone = (st.undone ?? 0) + c.undone - u0; // (steps down kept / undone for no gain)
    if (next !== s) this.ctl.changed(now);
    return next;
  }
}
