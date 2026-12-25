// tools/minecraft/dep-patches.mjs: the web client's source build writes its lockfile again when a dependency patch
// changes (the patch hashes pnpm keeps there), and only those may move — a dependency resolved anew (a git branch that
// moved, a range that took a newer release) would make the build no longer the pinned client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coveringPatch, lockfileDrift, lockedPatches, overlappingPatches, patchKeyOf, pinnedBranches, wantedPatches } from '../tools/minecraft/dep-patches.mjs';

const lockfile = (renderer, chatDeps) => `lockfileVersion: '9.0'

patchedDependencies:
  minecraft-protocol:
    hash: 09462c5a
    path: patches/minecraft-protocol@1.68.0.patch
${renderer ? `  minecraft-renderer:\n    hash: ${renderer}\n    path: patches/minecraft-renderer.patch\n` : ''}
importers:

  .:
    dependencies:
      minecraft-renderer:
        specifier: ^0.1.157
        version: 0.1.157${renderer ? `(patch_hash=${renderer})` : ''}(three@0.184.0)
      mineflayer:
        specifier: github:zardoy/mineflayer#gen-the-master
        version: https://codeload.github.com/zardoy/mineflayer/tar.gz/b8ed1f7e(encoding@0.1.13)

snapshots:

  prismarine-chat@1.11.0:
    dependencies:
${chatDeps}
  prismarine-item@1.18.0:
    dependencies:
      prismarine-nbt: 2.8.0
`;

test('dependency patches: new patch hashes are no drift; a dependency resolved anew is', () => {
  const nbt = '      prismarine-nbt: 2.8.0\n';
  const before = lockfile(null, `${nbt}    transitivePeerDependencies:\n      - supports-color\n`);
  // (pnpm also moves transitivePeerDependencies about: metadata, not a resolution)
  assert.deepEqual(lockfileDrift(before, lockfile('1b646969', nbt)), []);
  assert.deepEqual(lockedPatches(lockfile('1b646969', nbt))['minecraft-renderer'], { hash: '1b646969', path: 'patches/minecraft-renderer.patch' });
  assert.deepEqual(lockfileDrift(before, lockfile('1b646969', nbt).replace('tar.gz/b8ed1f7e', 'tar.gz/0c2e49d8')), [
    '+ importers > . > dependencies > mineflayer > version = https://codeload.github.com/zardoy/mineflayer/tar.gz/0c2e49d8(encoding@0.1.13)',
    '- importers > . > dependencies > mineflayer > version = https://codeload.github.com/zardoy/mineflayer/tar.gz/b8ed1f7e(encoding@0.1.13)',
  ]);
  assert.equal(lockfileDrift(before, lockfile(null, '      prismarine-nbt: 2.7.0\n')).length, 2);
  assert.equal(patchKeyOf('@zardoy__flying-squid@0.0.141.patch'), '@zardoy/flying-squid@0.0.141');
  assert.equal(patchKeyOf('minecraft-renderer.patch'), 'minecraft-renderer');
});

// (dev.sh dep-patch's editable copy starts from the tree's patch of the package: pnpm finds none for a package installed
// from git, and its patch-commit then wrote only the new change over upstream's minecraft-protocol fixes)
test('dependency patches: the patch covering a package is found; two that could patch one package are refused', () => {
  const { wanted } = wantedPatches({ 'minecraft-protocol': 'patches/minecraft-protocol@1.68.0.patch' },
    ['minecraft-protocol@1.68.0.patch', 'mineflayer@4.33.0.patch', '@zardoy__flying-squid@0.0.141.patch'], () => true);
  assert.deepEqual(Object.keys(wanted).sort(), ['@zardoy/flying-squid@0.0.141', 'minecraft-protocol', 'mineflayer@4.33.0']);
  assert.equal(coveringPatch(wanted, 'minecraft-protocol', '1.68.0').file, 'patches/minecraft-protocol@1.68.0.patch');
  assert.equal(coveringPatch(wanted, 'mineflayer', '4.33.0').file, 'patches/mineflayer@4.33.0.patch');
  assert.equal(coveringPatch(wanted, '@zardoy/flying-squid', '0.0.49'), undefined);
  assert.deepEqual(overlappingPatches(wanted), []);
  assert.deepEqual(overlappingPatches({ 'flying-squid@0.0.141': 'a', 'flying-squid@0.0.49': 'b' }), []);
  assert.equal(overlappingPatches(wantedPatches({}, ['minecraft-renderer.patch', 'minecraft-renderer@0.1.157.patch'], () => true).wanted).length, 1);
});

// (2026-12-24: prismarine-world's branch had moved: no dependency patch could change any more, nor the client be built)
test('dependency patches: a git branch is resolved to the commit the lockfile has, then named again', () => {
  const [a, b] = ['894aebf903b1ddc4570a8d4e3f2d632abec897a5', 'c4c47c0ffcc6cebcc85a414d73b1795cbfa2c6b9'];
  const pkg = '{ "x": "github:z/world#next-era", "y": "github:z/phys", "z": "github:z/phys-util#main", "w": "github:z/unknown" }';
  const lock = `overrides:\n  x: github:z/world#next-era\n  y: github:z/phys\nhttps://codeload.github.com/z/world/tar.gz/${a}\nhttps://codeload.github.com/z/phys/tar.gz/${b}\n`;
  const pins = pinnedBranches(pkg, lock);
  assert.equal(pins.pin(pkg), `{ "x": "github:z/world#${a}", "y": "github:z/phys#${b}", "z": "github:z/phys-util#main", "w": "github:z/unknown" }`);
  assert.equal(pins.unpin(pins.pin(pkg)), pkg);
  assert.equal(pins.unpin(pins.pin(lock)), lock);
});
