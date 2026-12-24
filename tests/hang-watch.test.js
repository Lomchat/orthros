// A frozen page told by its watch (src/web/hang-watch.js): the logic its worker runs, on a clock of the test's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HangWatch } from '../src/web/hang-watch.js';

test('a visible page that stops beating is told at 15 s and at a minute, then its return; a hidden page and a machine that slept never', () => {
  let t = 0; const watch = new HangWatch(() => t), told = [];
  const run = (seconds, beats, data = { frames: 7 }) => { for (let i = 0; i < seconds; i++) { t += 1000; if (beats && i % 2 === 0) told.push(watch.beat(data)); told.push(watch.step()); } return told.splice(0).filter(Boolean); };
  assert.deepEqual(run(60, true), []);
  assert.deepEqual(run(100, false).map((h) => [Math.round(h.stuckMs / 1000), h.back, h.last.frames]), [[15, false, 7], [60, false, 7]]);
  assert.deepEqual(run(2, true).map((h) => h.back), [true]);
  assert.deepEqual([...run(1, true, { hidden: true }), ...run(300, false)], [], 'hidden');
  run(2, true); t += 8 * 3600e3;
  assert.deepEqual(run(10, false), [], 'eight hours asleep, the page not beating yet: no freeze');
});
