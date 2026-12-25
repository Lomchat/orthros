// The Minecraft ports' game languages (tools/minecraft/lang.mjs, docs/browser-ports.md "Minecraft ports"): the table a
// release ships for a locale — what a French player reads of every text of the game — and the client's settings that
// offer it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTable, languageName } from '../tools/minecraft/lang.mjs';
import { clientConfig } from '../src/server/ports/minecraft.js';

test('a locale\'s table: the servers\' version over the client\'s, ViaBackwards\' English of newer keys and its new items\' names in the locale, its own keys first', () => {
  const v261 = { 'item.minecraft.diamond_sword': 'Épée en diamant', 'container.chest': 'Coffre', 'language.name': 'Français', 'language.region': 'France' };
  const v263 = { 'container.chest': 'Coffre !', 'block.minecraft.black_concrete_slab': 'Dalle de béton noir', 'build.tooLow': 'La hauteur minimale de construction est de %s', 'item.minecraft.wheat': 'Blé', 'block.minecraft.wheat': 'Plants de blé' };
  const via = {
    '26.3': { 'block.minecraft.black_concrete_slab': 'Black Concrete Slab', 'build.tooLow': 'Minimum height for building is %s', 'block.minecraft.wheat': 'Wheat Crops',
      // (an English text that is a key of the game's: its own text kept; a key the locale lacks: left English)
      'item.minecraft.diamond_sword': 'container.chest', 'item.minecraft.unknown': 'Unknown' },
  };
  const t = buildTable([v261, v263], via);
  assert.equal(t['item.minecraft.diamond_sword'], 'Épée en diamant');
  assert.equal(t['container.chest'], 'Coffre !');
  assert.equal(t['Black Concrete Slab'], 'Dalle de béton noir');
  assert.equal(t['Minimum height for building is %s'], 'La hauteur minimale de construction est de %s');
  assert.equal(t['vb.item.black_concrete_slab'], 'Dalle de béton noir');
  assert.equal(t['vb.item.wheat'], 'Blé', 'an item is named by its item key before its block\'s');
  assert.equal(t.Unknown, undefined);
  assert.equal(languageName(t), 'Français (France)');
  // (the client's settings: the release's languages in its Options, none offered with English alone)
  const manifest = { name: 'MC', minecraft: { servers: [{ id: 'srv', name: 'S', port: 25565 }], clientVersions: ['26.1'] } };
  const config = clientConfig('mc', manifest, { supportedLanguages: ['en_us - English (United States)', 'fr_fr - Français (France)', 'bad'] });
  assert.deepEqual([config.displayLanguageSelector, config.supportedLanguages], [true, ['en_us - English (United States)', 'fr_fr - Français (France)']]);
  assert.equal(clientConfig('mc', manifest, { supportedLanguages: ['en_us - English (United States)'] }).displayLanguageSelector, undefined);
  // (the browser's own single player: offered unless the manifest says no)
  assert.equal(clientConfig('mc', manifest).localWorlds, undefined);
  assert.equal(clientConfig('mc', { minecraft: { ...manifest.minecraft, worlds: { browserWorlds: false } } }).localWorlds, false);
});
