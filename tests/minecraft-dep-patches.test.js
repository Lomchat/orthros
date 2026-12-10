// tools/minecraft/dep-patches.mjs: the web client's source build writes its lockfile again when a dependency patch
// changes (the patch hashes pnpm keeps there), and only those may move — a dependency resolved anew (a git branch that
// moved, a range that took a newer release) would make the build no longer the pinned client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockfileDrift, lockedPatches, patchKeyOf } from '../tools/minecraft/dep-patches.mjs';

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
