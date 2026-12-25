// MX_WAITERS (kernel32.js mutexParked): a release keeps the mutex off the JIT's fast paths only while a thread is parked
// on it — a waiter missed would never be handed the mutex at its release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mutexParked } from '../src/win32/kernel32.js';
import { TS } from '../src/win32/process.js';

test('mutexParked: single, multiple and message waits on the mutex count; waits on other objects do not', () => {
  const o = { waitReason: 'wait:mutex 0x10' }, other = {};
  const t = (state, blockReason, waitObjs = null) => ({ state, blockReason, waitObjs });
  assert.equal(mutexParked([t(TS.BLOCKED, 'wait:mutex 0x10')], o), true);
  assert.equal(mutexParked([t(TS.BLOCKED, 'waitmany', [other, o])], o), true);
  assert.equal(mutexParked([t(TS.BLOCKED, 'MsgWait', [o])], o), true);
  assert.equal(mutexParked([t(TS.BLOCKED, 'waitmany', [other]), t(TS.BLOCKED, 'wait:mutex 0x20'), t(TS.BLOCKED, 'sleep'), t(TS.READY, 'waitmany', [o])], o), false);
  assert.equal(mutexParked([t(TS.BLOCKED, undefined)], {}), false);
});
