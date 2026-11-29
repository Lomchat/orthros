// The browser ports' profile kept as the engine writes it (src/ports/profile-keeper.js): a game saved, then the page
// reloaded before the next regular save, had lost its save (2026-11-29, Vice City's free mode).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileKeeper, watchEngineWrites } from '../src/ports/profile-keeper.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('profile keeper: a file the engine wrote is saved once it is closed (or removed), not at the next regular save', async () => {
  const files = new Map(), saved = [];
  const FS = { // (Emscripten's FS as its syscalls call it)
    write(stream, data) { stream.data += data; },
    close(stream) { files.set(stream.path, stream.data); },
    unlink(path) { files.delete(path); },
  };
  const keeper = profileKeeper({ every: 3600e3, gap: 0, save: async () => { saved.push(new Map(files)); } });
  let changes = 0;
  watchEngineWrites(FS, { changed: () => { changes++; }, done: (path) => keeper.soon(path) });
  const save = { path: '/game/userfiles/GTAVCfree1.b', data: '' };
  FS.write(save, 'head'); FS.write(save, 'blocks');
  await settle();
  assert.equal(saved.length, 0, 'not while the file is being written');
  FS.close(save);
  await settle();
  assert.deepEqual(saved.map((m) => m.get(save.path)), ['headblocks'], 'saved at once, whole');
  const log = { path: '/game/debug.log', data: '' };
  FS.write(log, 'line'); FS.close(log);
  await settle();
  assert.equal(saved.length, 1, 'a log: kept by the regular save');
  FS.unlink(save.path);
  await settle();
  assert.equal(saved.length, 2); assert.equal(saved[1].has(save.path), false, 'a removal saved too');
  assert.equal(changes, 4);
  keeper.stop();
});

test('profile keeper: one save at a time — one asked meanwhile runs after it (with the newer state), shared by later asks', async () => {
  const started = [], release = [];
  const keeper = profileKeeper({ every: 3600e3, save: () => { started.push(Date.now()); return new Promise((resolve) => release.push(resolve)); } });
  const first = keeper.now(), second = keeper.now(), third = keeper.now();
  await settle();
  assert.equal(started.length, 1); assert.equal(second, third);
  release.shift()(); await first; await settle();
  assert.equal(started.length, 2, 'the second after the first');
  release.shift()(); await second;
  assert.equal(started.length, 2);
  keeper.stop();
});
