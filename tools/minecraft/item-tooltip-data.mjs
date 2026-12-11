#!/usr/bin/env node
// The tables the web client's item tooltips and names need from the game itself (docs/browser-ports.md, "Minecraft
// ports", "Item tooltips"), read from the official server Orthros installs for the private worlds (lock.json server, or
// one of server.earlier: data/engines/<id>/, its release.json class path), written as the client's src/react/inventory/itemTooltipData.ts
// (part of src-patches/0033-item-tooltips-names.patch):
// - each item's default components that its tooltip shows (the game never sends an item's defaults): attribute
//   modifiers (a sword's attack damage and speed, armour points…), a music disc's song, a rocket's flight duration, a
//   beehive's bees and honey, a potion's empty contents and duration scale, a goat horn's instrument…; and how many
//   default components each item has (the advanced tooltips' "N component(s)") — the data generator's reports
//   (java net.minecraft.data.Main --reports: reports/minecraft/components/item/*.json);
// - the potions (their registry's order, their name key, their effects), the mob effects (category, attribute
//   modifiers), the attributes' sentiment, the dyes' firework colours, the slot groups' order, the player's base attack
//   damage and speed — DumpItemTooltipData.java, by reflection on the server's own registries;
// - the language keys the game renames when it loads a language (assets/minecraft/lang/deprecated.json "renamed": a
//   smithing template's and a banner pattern's names, a shulker box's contents lines…).
// Run once per game version the client speaks (the tables are that version's; nothing of them is fetched by players):
//   node tools/minecraft/item-tooltip-data.mjs --out <client tree>/src/react/inventory/itemTooltipData.ts
//     [--version <v>: the server of that version, 26.1.2 by default — the client's table's] [--server-dir
//     <data/engines/minecraft-server-…>] [--java <java 25+>]
// Its scratch (the reports) goes to /tmp/orthros-scratch/mcbuild/cache/item-tooltip-data/, removed at the end.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const args = process.argv.slice(2)
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def }
const lock = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'))
const dataDir = fs.existsSync(path.join(root, 'data/engines')) ? path.join(root, 'data') : '/srv/orthros/data'
const version = opt('--version', '26.1.2')
const pin = [lock.server, ...(lock.server.earlier ?? [])].find(s => s.version === version)
if (!pin && !args.includes('--server-dir')) { console.error(`lock.json server: no release of ${version} (server, server.earlier)`); process.exit(2) }
const serverDir = opt('--server-dir', path.join(dataDir, 'engines', pin?.id ?? ''))
const out = opt('--out')
if (!out) { console.error('usage: item-tooltip-data.mjs --out <file> [--server-dir <dir>] [--java <java>]'); process.exit(2) }
const release = JSON.parse(fs.readFileSync(path.join(serverDir, 'release.json'), 'utf8'))
const java = opt('--java', process.env.ORTHROS_JAVA ?? [`/usr/lib/jvm/java-${release.javaMajor}-openjdk-amd64/bin/java`].find(j => fs.existsSync(j)) ?? 'java')
const classpath = release.classpath.map(c => path.join(serverDir, c)).join(':')
const serverJar = release.classpath.map(c => path.join(serverDir, c)).find(c => /\/versions\/[^/]+\/server-[^/]+\.jar$/.test(c))
const scratch = '/tmp/orthros-scratch/mcbuild/cache/item-tooltip-data'

fs.rmSync(scratch, { recursive: true, force: true })
fs.mkdirSync(scratch, { recursive: true })
try {
  // ---- the game's own: reports, registries, language renames
  execFileSync(java, ['-Xmx1500m', '-cp', classpath, 'net.minecraft.data.Main', '--reports', '--output', scratch],
    { cwd: scratch, stdio: ['ignore', 'ignore', 'inherit'] })
  const dump = JSON.parse(execFileSync(java, ['-Xmx1g', '-cp', classpath, path.join(here, 'DumpItemTooltipData.java')],
    { cwd: scratch, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }))
  const deprecated = JSON.parse(execFileSync('unzip', ['-p', serverJar, 'assets/minecraft/lang/deprecated.json'], { encoding: 'utf8' }))

  const itemsDir = path.join(scratch, 'reports/minecraft/components/item')
  const items = Object.fromEntries(fs.readdirSync(itemsDir).filter(f => f.endsWith('.json')).sort()
    .map(f => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(itemsDir, f), 'utf8')).components]))
  const strip = s => String(s).replace(/^minecraft:/, '')

  // ---- each item's defaults its tooltip shows
  const defaults = {}
  for (const [name, components] of Object.entries(items)) {
    const d = {}
    const c = key => components[`minecraft:${key}`]
    if (c('attribute_modifiers')?.length) {
      // (a modifier the tooltip does not show — a mob head's hidden waypoint range — has its display type last)
      d.attribute_modifiers = c('attribute_modifiers').map(m => [strip(m.type), m.amount, m.operation, m.slot ?? 'any', strip(m.id),
        ...m.display?.type && m.display.type !== 'default' ? [m.display.type] : []])
    }
    if (c('jukebox_playable') !== undefined) d.jukebox_playable = strip(c('jukebox_playable'))
    if (c('fireworks') !== undefined) d.fireworks = c('fireworks').flight_duration ?? 0
    if (c('bees') !== undefined) d.bees = c('bees').length
    if (c('block_state')?.honey_level !== undefined) d.honey_level = Number(c('block_state').honey_level)
    if (c('potion_contents') !== undefined) d.potion_contents = 1
    if (c('potion_duration_scale') !== undefined) d.potion_duration_scale = c('potion_duration_scale')
    if (c('ominous_bottle_amplifier') !== undefined) d.ominous_bottle_amplifier = c('ominous_bottle_amplifier')
    if (typeof c('instrument') === 'string') d.instrument = strip(c('instrument'))
    if (c('suspicious_stew_effects') !== undefined) d.suspicious_stew_effects = 1
    if (Object.keys(d).length) defaults[name] = d
  }

  // ---- how many default components each item has: those every item has, and the others' in groups
  const all = Object.values(items).map(c => Object.keys(c).map(strip))
  const base = all[0].filter(k => all.every(list => list.includes(k)))
  const groups = new Map()
  for (const [name, components] of Object.entries(items)) {
    const extra = Object.keys(components).map(strip).filter(k => !base.includes(k)).sort().join(' ')
    if (!extra) continue
    if (!groups.has(extra)) groups.set(extra, [])
    groups.get(extra).push(name)
  }

  const json = v => JSON.stringify(v)
  const lines = [
    '// Generated by Orthros\' tools/minecraft/item-tooltip-data.mjs from the official Minecraft: Java Edition',
    `// ${release.version} server (its data generator's item reports, its registries read by DumpItemTooltipData.java, its`,
    '// lang/deprecated.json): the item tooltips\' and names\' data the game keeps in its code — do not edit, run it again for',
    '// another version of the game.',
    '/* eslint-disable */',
    '',
    `export const TOOLTIP_DATA_VERSION = ${json(release.version)}`,
    '',
    '/** The potions in their registry\'s order: [registry name, the name its item is called by, [effect, duration (ticks), amplifier][]] */',
    `export const POTIONS: Array<[string, string, Array<[string, number, number]>]> = ${json(dump.potions)}`,
    '',
    '/** Each mob effect: its category and the attribute modifiers it applies ([attribute, amount at amplifier 0, at 1, operation]) */',
    'export const EFFECTS: Record<string, [string, Array<[string, number, number, string]>]> = {',
    ...dump.effects.map(([name, category, modifiers]) => `  ${name}: ${json([category, modifiers])},`),
    '}',
    '',
    '/** Each attribute\'s sentiment (the colour of its modifiers\' lines) */',
    `export const ATTRIBUTE_SENTIMENTS: Record<string, string> = ${json(Object.fromEntries(dump.attributes.map(([name, sentiment]) => [name, sentiment])))}`,
    '',
    '/** The dyes\' firework colours (a firework explosion\'s colour is named after the dye of that colour) */',
    `export const DYE_FIREWORK_COLORS: Record<number, string> = ${json(Object.fromEntries(dump.dyes.map(([name, color]) => [color, name])))}`,
    '',
    '/** The equipment slot groups, in the order the tooltip lists their attribute modifiers */',
    `export const SLOT_GROUPS = ${json(dump.slotGroups)}`,
    '',
    '/** The player\'s base attack damage and speed, which the tooltip adds to an item\'s base modifiers */',
    `export const PLAYER_BASE: Record<string, number> = ${json(dump.playerBase)}`,
    `export const BASE_MODIFIER_IDS = ${json(dump.baseModifierIds.map(strip))}`,
    '',
    '/**',
    ' * Each item\'s default components its tooltip shows: attribute_modifiers [attribute, amount, operation, slot group, id,',
    ' * its display type when not the default (hidden)];',
    ' * a song, a flight duration, bees and honey, potion contents (1: empty), a potion duration scale, an ominous bottle\'s',
    ' * amplifier, an instrument, suspicious stew effects (1: none)',
    ' */',
    'export const ITEM_DEFAULTS: Record<string, {',
    '  attribute_modifiers?: Array<[string, number, string, string, string, string?]>, jukebox_playable?: string, fireworks?: number,',
    '  bees?: number, honey_level?: number, potion_contents?: number, potion_duration_scale?: number,',
    '  ominous_bottle_amplifier?: number, instrument?: string, suspicious_stew_effects?: number',
    '}> = {',
    ...Object.entries(defaults).map(([name, d]) => `  ${name}: ${json(d)},`),
    '}',
    '',
    '/** The default components every item has */',
    `export const BASE_COMPONENTS = ${json(base)}`,
    '/** The other default components: [components, the items that have them] (names separated by spaces) */',
    'export const EXTRA_COMPONENTS: Array<[string, string]> = [',
    ...[...groups].map(([extra, names]) => `  ${json([extra, names.join(' ')])},`),
    ']',
    '',
    '/** The language keys the game renames as it loads a language (lang/deprecated.json renamed): from → to */',
    `export const RENAMED_KEYS: Record<string, string> = ${json(deprecated.renamed)}`,
    '',
  ]
  fs.writeFileSync(out, lines.join('\n'))
  console.log(`${out}: ${Object.keys(defaults).length} items with defaults, ${dump.potions.length} potions, ${dump.effects.length} effects, ${Object.keys(deprecated.renamed).length} renamed keys`)
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
