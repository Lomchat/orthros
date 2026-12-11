// The Minecraft ports' sound map (tools/minecraft/sounds.mjs): a server names its sounds by their registry id — an id
// off by one plays another sound for every sound of the game —, and an event that names another must play that one's
// files as the game does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idsDisagreeing, olderFiles, soundsScript, subtitlesOf, upstreamRegistry, versionMap } from '../tools/minecraft/sounds.mjs';

test('the sound map: protocol ids from minecraft-data whichever its first id, events named by others resolved as the game does', () => {
  const events = {
    'entity.zombie.ambient': { sounds: [{ name: 'mob/zombie/say1', pitch: 0.8 }, 'mob/zombie/say2'] },
    'block.note_block.imitate.zombie': { sounds: [{ name: 'entity.zombie.ambient', type: 'event', volume: 0.5 }] },
    'music.creative': { sounds: [{ name: 'music.game', type: 'event', weight: 9 }, { name: 'music/game/creative/aria_math', stream: true }] },
    'music.game': { sounds: [{ name: 'music/game/clark', weight: 2 }, 'music/game/sweden'] },
    'block.stone.step': { sounds: [{ name: 'minecraft:step/stone1', attenuation_distance: 8 }] },
    'entity.chicken_picky.step': { sounds: ['mob/chicken/step1'] },
    'entity.cod.ambient': { sounds: [] },
  };
  const names = ['entity.zombie.ambient', 'block.note_block.imitate.zombie', 'music.creative', 'music.game', 'block.stone.step', 'entity.cod.ambient', 'intentionally_empty'];
  // (minecraft-data's 26.1 ids start at 1, its 1.20.4 ones at 0: the protocol's are from 0 either way)
  for (const first of [0, 1]) {
    const map = versionMap(events, names.map((name, i) => ({ id: i + first, name })));
    assert.deepEqual(Object.keys(map), ['0;entity.zombie.ambient', '1;block.note_block.imitate.zombie', '2;music.creative', '3;music.game', '4;block.stone.step', ';entity.chicken_picky.step']);
    assert.equal(map['0;entity.zombie.ambient'], '1;mob/zombie/say1;1;16;0.8,1;mob/zombie/say2;1;16');
    // (the named event's variants, its volume multiplied in; its weights its own — the reference's weight not counted —;
    // each marked with the entry it came through: the client draws that entry, then the variant, as the game)
    assert.equal(map['1;block.note_block.imitate.zombie'], '0.5;mob/zombie/say1;1;16;0.8;0,0.5;mob/zombie/say2;1;16;;0');
    assert.equal(map['2;music.creative'], '1;music/game/clark;2;16;;0,1;music/game/sweden;1;16;;0,1;music/game/creative/aria_math;1;16');
    assert.equal(map['4;block.stone.step'], '1;step/stone1;1;8');
  }
  assert.throws(() => versionMap(events, [{ id: 1, name: 'music.game' }, { id: 3, name: 'block.stone.step' }]), /registry/);
  // (an older version's own files: those the newest has not)
  const latest = { 'minecraft/sounds/step/stone1.ogg': {}, 'minecraft/sounds.json': {} };
  assert.deepEqual(olderFiles(latest, { 'minecraft/sounds/step/stone1.ogg': {}, 'minecraft/sounds/music/game/calm1.ogg': {}, 'minecraft/lang/fr_fr.json': {} }), ['music/game/calm1']);
  // (the script: the upstream versions kept, the pack's added and the other versions' of the pack — each with its own ids:
  // a version's sounds are numbered by its own registry —, older files oldest first, the pack's address from the page's)
  const window = {}, location = { pathname: '/ports/minecraft/minecraft-survie/app/minecraft-web-client-x/index.html' };
  const pack = { id: 'minecraft-sounds-26.3', version: '26.3', older: { '1.21.4': { files: ['a'] }, '1.12.2': { files: ['b'] }, '26.1': { files: [] } } };
  const maps = [{ version: '26.1', events, registry: [{ id: 1, name: 'block.stone.step' }] }];
  new Function('window', 'location', soundsScript({ upstream: { allSoundsMap: { '1.8': {}, '1.21.4': { '0;x': '1;y;1' } } }, pack, events, registry: [{ id: 0, name: 'music.game' }, { id: 1, name: 'block.stone.step' }], maps }))(window, location);
  assert.deepEqual(Object.keys(window.allSoundsMap), ['1.8', '1.21.4', '26.1', '26.3']);
  // (registry ids first, then the events the registry does not name, in name order)
  assert.deepEqual(Object.keys(window.allSoundsMap['26.1']), ['0;block.stone.step', ';block.note_block.imitate.zombie', ';entity.chicken_picky.step', ';entity.zombie.ambient', ';music.creative', ';music.game']);
  assert.equal(Object.keys(window.allSoundsMap['26.3']).find((k) => k.endsWith(';block.stone.step')), '1;block.stone.step');
  assert.deepEqual(Object.keys(window.allSoundsVersionedMap), ['1.12.2', '1.21.4', '26.1']);
  assert.deepEqual(window.allSoundsMeta, { format: 'ogg', baseUrl: '/ports/minecraft/minecraft-survie/sounds/minecraft-sounds-26.3/' });
  // (the closed captions: each event's own subtitle key, without its `subtitles.` — '' for `subtitles.<event>`, which the
  // client's soundsMap.ts subtitleOf reads back)
  assert.deepEqual(subtitlesOf({ ...events, 'block.stone.step': { subtitle: 'subtitles.block.generic.footsteps' }, 'entity.zombie.ambient': { subtitle: 'subtitles.entity.zombie.ambient' } }),
    { 'block.stone.step': 'block.generic.footsteps', 'entity.zombie.ambient': '' });
  assert.match(soundsScript({ upstream: { allSoundsMap: {} }, pack, events, registry: [{ id: 1, name: 'block.stone.step' }] }), /^window\.allSoundsSubtitles = \{\};$/m);
  // (an older version's own map: in place of the upstream map of its minor version, under that one's version, its ids
  // that map's — minecraft-data's 1.16.5 ids are 1.16's: a build with them stops —, or that map's own, events without a
  // sound absent)
  const upstream = { allSoundsMap: { '1.16.2': { '0;music.game': '1;x;1', '2;block.stone.step': '1;y;1' } } };
  const shifted = [{ version: '1.16.5', events, registry: [{ id: 0, name: 'music.game' }, { id: 1, name: 'block.stone.step' }] }];
  assert.throws(() => soundsScript({ upstream, pack, events, registry: [{ id: 0, name: 'music.game' }], maps: shifted }), /1\.16\.5: 1 sound ids differ from the upstream map's 1\.16\.2/);
  const sparse = [{ version: '1.16.5', events, registry: upstreamRegistry(upstream.allSoundsMap, '1.16.2'), sparse: true }];
  new Function('window', 'location', soundsScript({ upstream, pack, events, registry: [{ id: 0, name: 'music.game' }], maps: sparse }))(window, location);
  assert.deepEqual(Object.keys(window.allSoundsMap), ['1.16.2', '26.3']);
  assert.equal(window.allSoundsMap['1.16.2']['2;block.stone.step'], '1;step/stone1;1;8');
  assert.deepEqual(idsDisagreeing(window.allSoundsMap['1.16.2'], upstream.allSoundsMap['1.16.2']), []);
});
