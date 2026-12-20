#!/usr/bin/env node
// The tables the web client's item tooltips and names need from the game itself (docs/browser-ports.md, "Minecraft
// ports", "Item tooltips"), read from the official server Orthros installs for the private worlds (lock.json server, or
// one of server.earlier: data/engines/<id>/, its release.json class path), written as the client's src/react/inventory/itemTooltipData.ts
// (part of src-patches/0033-item-tooltips-names.patch), with what of it a join needs apart: the combat components'
// defaults in itemComponentDefaults.ts beside it, the renamed keys in src/gameLanguageRenames.ts (its line of them):
// - each item's default components that its tooltip shows (the game never sends an item's defaults): attribute
//   modifiers (a sword's attack damage and speed, armour points…), a music disc's song, a rocket's flight duration, a
//   beehive's bees and honey, a potion's empty contents and duration scale, a goat horn's instrument…; and how many
//   default components each item has (the advanced tooltips' "N component(s)") — the data generator's reports
//   (java net.minecraft.data.Main --reports: reports/minecraft/components/item/*.json);
// - the potions (their registry's order, their name key, their effects), the mob effects (category, attribute
//   modifiers), the attributes' sentiment, the dyes' firework colours, the slot groups' order, the player's base attack
//   damage and speed, the entity types not allowed in peaceful and those (and the block entity types) whose data only an
//   operator may set, the block entity types' order, the tropical fish's patterns and named variants —
//   DumpItemTooltipData.java, by reflection on the server's own registries;
// - the language keys the game renames when it loads a language (assets/minecraft/lang/deprecated.json "renamed": a
//   smithing template's and a banner pattern's names, a shulker box's contents lines…);
// - each item's default value of the components the client acts on (COMBAT_COMPONENTS: a spear's reach, stab, charge,
//   swing and use), whole — DumpItemTooltipData.java reads them field by field from the items once bound to the vanilla
//   data pack's registries — and put in the shape a stack that carries one has in the client (the protocol's: the
//   client tree's minecraft-data SlotComponent types for that version, field by field in the same order; a field or a
//   type that does not match stops the run).
// Run once per game version the client speaks (the tables are that version's; nothing of them is fetched by players):
//   node tools/minecraft/item-tooltip-data.mjs --out <client tree>/src/react/inventory/itemTooltipData.ts
//     [--version <v>: the server of that version, 26.1.2 by default — the client's table's] [--server-dir
//     <data/engines/minecraft-server-…>] [--java <java 25+>]
//     [--protocol <minecraft-data protocol.json of the server's version; else the client tree's, found from --out>]
// The table is 26.1.2's. What the tooltips and names read of it that changed since (the items, potions and effects added,
// the block entity types' order, the mobs not allowed in peaceful, each item's default components) is in a file of its
// own per later version, loaded by the client on such a server (itemTooltipTables.ts): the same command with --newer
//   node tools/minecraft/item-tooltip-data.mjs --newer --out <client tree>/src/react/inventory/itemTooltipData-26.3.json --version 26.3
//   … itemTooltipData-26.4.json --version 26.4   (a version whose server is not installed: from its pinned jar —
//     official-server.mjs —, of lock.json server, server.earlier or blockSounds.versions)
// Its scratch (the reports) goes to /tmp/orthros-scratch/mcbuild/cache/item-tooltip-data/, removed at the end.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { officialServer } from './official-server.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def }
const lock = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'))
const newer = args.includes('--newer')
const version = opt('--version', '26.1.2')
const pin = [lock.server, ...(lock.server.earlier ?? [])].find(s => s.version === version)
const pinned = pin ? { server: 'installed' } : lock.client.blockSounds.versions[version]
const serverDir = opt('--server-dir')
if (!pinned && !serverDir) { console.error(`lock.json server: no release of ${version} (server, server.earlier)`); process.exit(2) }
const out = opt('--out')
if (!out) { console.error('usage: item-tooltip-data.mjs --out <file> [--version <v>] [--server-dir <dir>] [--java <java>] [--protocol <protocol.json>] [--components-out <file>] [--renames-out <file>]'); process.exit(2) }
// (the client's table — not --newer — is three files: itemTooltipData.ts, itemComponentDefaults.ts beside it, and the
// renamed keys' line of src/gameLanguageRenames.ts)
const componentsOut = opt('--components-out', path.join(path.dirname(out), 'itemComponentDefaults.ts'))
const renamesOut = opt('--renames-out', path.join(path.dirname(out), '../../gameLanguageRenames.ts'))
if (!newer && !fs.existsSync(renamesOut)) { console.error(`${renamesOut}: not found (--renames-out)`); process.exit(2) }
const release = serverDir
  ? JSON.parse(fs.readFileSync(path.join(serverDir, 'release.json'), 'utf8'))
  : { version, ...officialServer(version, pinned) }
const java = opt('--java', process.env.ORTHROS_JAVA ?? [`/usr/lib/jvm/java-${release.javaMajor}-openjdk-amd64/bin/java`].find(j => fs.existsSync(j)) ?? 'java')
const jars = release.classpath.map(c => path.resolve(serverDir ?? '/', c))
const classpath = jars.join(':')
const serverJar = jars.find(c => /\/versions\/[^/]+\/server-[^/]+\.jar$/.test(c))
const scratch = '/tmp/orthros-scratch/mcbuild/cache/item-tooltip-data'
/** The default components the client acts on (a spear's: attack reach, stab, charge, swing, use); 26.3 split
 * swing_animation into attack_animation and interact_animation (a version has the names it has) */
const COMBAT_COMPONENTS = ['attack_range', 'kinetic_weapon', 'piercing_weapon', 'swing_animation', 'attack_animation',
  'interact_animation', 'minimum_attack_charge', 'use_effects']

/** minecraft-data's protocol of the server's version (its SlotComponent types: the shape a stack's component has) */
const protocolPath = () => {
  const given = opt('--protocol')
  if (given) return given
  const data = path.join(path.resolve(out, '../../../..'), 'node_modules/minecraft-data/minecraft-data/data')
  const paths = JSON.parse(fs.readFileSync(path.join(data, 'dataPaths.json'), 'utf8')).pc
  const version = [release.version, release.version.split('.').slice(0, 2).join('.')].find(v => paths[v]?.protocol)
  if (!version) throw new Error(`minecraft-data in ${data} has no protocol for ${release.version} (--protocol)`)
  return path.join(data, paths[version].protocol, 'protocol.json')
}

/**
 * A component's value as the game's dump gives it (a record: its fields in order; an Optional: null when empty; a
 * holder: its value; an enum: its name) in the shape the protocol's type `type` gives a stack's component: a container's
 * fields by name, in order; an option left out when empty; a registry holder's inline form; a mapper's name.
 */
const protocolShape = (types, value, type, where) => {
  const fail = (why) => { throw new Error(`${where}: ${why} (${JSON.stringify(value)} as ${JSON.stringify(type)})`) }
  if (typeof type === 'string') {
    if (types[type] !== undefined && types[type] !== 'native') return protocolShape(types, value, types[type], `${where} ${type}`)
    if (['f32', 'f64'].includes(type)) return typeof value === 'number' ? value : fail('not a number')
    if (['varint', 'i32', 'i16', 'i8', 'u8', 'varlong', 'i64'].includes(type)) return Number.isInteger(value) ? value : fail('not an integer')
    if (type === 'bool') return typeof value === 'boolean' ? value : fail('not a boolean')
    if (type === 'string') return typeof value === 'string' ? value : fail('not a string')
    fail('an unknown type')
  }
  const [kind, spec] = type
  if (kind === 'container') {
    if (!Array.isArray(value) || value.length !== spec.length) fail(`not ${spec.length} fields`)
    const shaped = {}
    spec.forEach((field, i) => {
      if (!field.name) fail('an anonymous field')
      const v = protocolShape(types, value[i], field.type, `${where}.${field.name}`)
      if (v !== undefined) shaped[field.name] = v
    })
    return shaped
  }
  if (kind === 'pstring') return typeof value === 'string' ? value : fail('not a string')
  if (kind === 'option') return value === null ? undefined : protocolShape(types, value, spec, where)
  if (kind === 'mapper') return Object.values(spec.mappings).includes(value) ? value : fail('not one of its names')
  if (kind === 'registryEntryHolder') return { [spec.otherwise.name]: protocolShape(types, value, spec.otherwise.type, where) }
  fail('an unhandled type')
}

fs.rmSync(scratch, { recursive: true, force: true })
fs.mkdirSync(scratch, { recursive: true })
try {
  // ---- the game's own: reports, registries, language renames
  execFileSync(java, ['-Xmx1500m', '-cp', classpath, 'net.minecraft.data.Main', '--reports', '--output', scratch],
    { cwd: scratch, stdio: ['ignore', 'ignore', 'inherit'] })
  // (the last line: loading the data pack logs on stdout before it)
  const dump = JSON.parse(execFileSync(java, ['-Xmx1g', '-cp', classpath, path.join(here, 'DumpItemTooltipData.java'), ...COMBAT_COMPONENTS],
    { cwd: scratch, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').at(-1))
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
    if (typeof c('entity_data')?.id === 'string') d.entity_data = strip(c('entity_data').id)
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

  // ---- the default components the client acts on, in the protocol's shape: the value most items share (their base),
  // each item's other one, and null for an item without the component when there is a base (else it would get the base)
  const protocolTypes = JSON.parse(fs.readFileSync(protocolPath(), 'utf8')).types
  const slotComponents = protocolTypes.SlotComponent?.[1]?.find?.(field => field.name === 'data')?.type?.[1]?.fields
  if (!slotComponents) throw new Error('the protocol has no SlotComponent data switch')
  const componentBase = {}
  const componentDefaults = {}
  for (const [component, byItem] of Object.entries(dump.componentDefaults)) {
    if (!slotComponents[component]) throw new Error(`the protocol has no component ${component}`)
    const shaped = Object.fromEntries(Object.entries(byItem).map(([item, v]) => [item, protocolShape(protocolTypes, v, slotComponents[component], `${item} ${component}`)]))
    const counts = new Map()
    for (const v of Object.values(shaped)) counts.set(JSON.stringify(v), (counts.get(JSON.stringify(v)) ?? 0) + 1)
    const [common, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? []
    const base = count > Object.keys(items).length / 2 ? common : undefined
    if (base !== undefined) componentBase[component] = JSON.parse(base)
    for (const [item, v] of Object.entries(shaped)) {
      if (JSON.stringify(v) !== base) (componentDefaults[item] ??= {})[component] = v
    }
    if (base !== undefined) {
      for (const item of Object.keys(items)) if (!(item in shaped)) (componentDefaults[item] ??= {})[component] = null
    }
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
    ' * amplifier, an instrument, suspicious stew effects (1: none), a spawn egg\'s entity type (entity_data)',
    ' */',
    'export const ITEM_DEFAULTS: Record<string, {',
    '  attribute_modifiers?: Array<[string, number, string, string, string, string?]>, jukebox_playable?: string, fireworks?: number,',
    '  bees?: number, honey_level?: number, potion_contents?: number, potion_duration_scale?: number,',
    '  ominous_bottle_amplifier?: number, instrument?: string, suspicious_stew_effects?: number, entity_data?: string',
    '}> = {',
    ...Object.entries(defaults).map(([name, d]) => `  ${name}: ${json(d)},`),
    '}',
    '',
    '/** The entity types not allowed in peaceful (a spawn egg of one: "Disabled in Peaceful") */',
    `export const NOT_IN_PEACEFUL = ${json(dump.entityTypes.filter(([, peaceful]) => !peaceful).map(([name]) => strip(name)))}`,
    '/** The entity types whose data only an operator may set (a spawn egg carrying such data: the operator warning) */',
    `export const OP_ONLY_ENTITY_DATA = ${json(dump.entityTypes.filter(([, , op]) => op).map(([name]) => strip(name)))}`,
    '/** The block entity types in their registry\'s order (a block_entity_data component names its type by that index) */',
    `export const BLOCK_ENTITY_TYPES = ${json(dump.blockEntityTypes.map(([name]) => strip(name)))}`,
    '/** The block entity types whose data only an operator may set (a block item carrying such data: the operator warning) */',
    `export const OP_ONLY_BLOCK_ENTITY_DATA = ${json(dump.blockEntityTypes.filter(([, op]) => op).map(([name]) => strip(name)))}`,
    '',
    '/** The tropical fish\'s patterns: [name, network id] */',
    `export const TROPICAL_FISH_PATTERNS: Array<[string, number]> = ${json(dump.tropicalFishPatterns)}`,
    '/** Its common variants in order (a bucket of one is named entity.minecraft.tropical_fish.predefined.<index>): [pattern, base colour, pattern colour] */',
    `export const TROPICAL_FISH_VARIANTS: Array<[string, string, string]> = ${json(dump.tropicalFishVariants)}`,
    `export const TROPICAL_FISH_DEFAULT: [string, string, string] = ${json(dump.tropicalFishDefault)}`,
    '',
    '/** The default components every item has */',
    `export const BASE_COMPONENTS = ${json(base)}`,
    '/** The other default components: [components, the items that have them] (names separated by spaces) */',
    'export const EXTRA_COMPONENTS: Array<[string, string]> = [',
    ...[...groups].map(([extra, names]) => `  ${json([extra, names.join(' ')])},`),
    ']',
    '',
    '/** The language keys the game renames as it loads a language (lang/deprecated.json renamed): from → to */',
    "export { RENAMED_KEYS } from '../../gameLanguageRenames'",
    '',
    "export { ITEM_COMPONENT_DEFAULTS, ITEM_COMPONENT_BASE } from './itemComponentDefaults'",
    '',
  ]
  // (the tables combat reads — itemDefaults.ts, the swing, reach and use of a weapon —, a module of their own: a join loads
  // them without the tooltips' tables; and the renamed keys, which the language loads, in gameLanguageRenames.ts beside
  // its own — its line of them written again, the rest of it kept)
  const componentLines = [
    '/**',
    ' * Each item\'s default value of the components the client acts on, in the shape a stack carrying one has (the',
    ' * protocol\'s), where it is not the value the other items share (ITEM_COMPONENT_BASE; absent there: none; null: this',
    ' * item has none):',
    ` * ${COMBAT_COMPONENTS.filter(c => dump.componentDefaults[c]).join(', ')}`,
    ' */',
    'export const ITEM_COMPONENT_DEFAULTS: Record<string, Record<string, any>> = {',
    ...Object.entries(componentDefaults).sort(([a], [b]) => a.localeCompare(b)).map(([name, d]) => `  ${name}: ${json(d)},`),
    '}',
    `export const ITEM_COMPONENT_BASE: Record<string, any> = ${json(componentBase)}`,
    '',
  ]
  const renamedLine = /^export const RENAMED_KEYS: Record<string, string> = .*$/m
  const renames = newer ? '' : fs.readFileSync(renamesOut, 'utf8')
  if (!newer && (renames.match(new RegExp(renamedLine.source, 'gm')) ?? []).length !== 1) throw new Error(`${renamesOut}: no line \`export const RENAMED_KEYS: Record<string, string> = …\` (or several)`)
  // (--newer: the tables the client takes by version, a line each)
  const tables = {
    version: release.version,
    POTIONS: dump.potions,
    EFFECTS: Object.fromEntries(dump.effects.map(([name, category, modifiers]) => [name, [category, modifiers]])),
    ATTRIBUTE_SENTIMENTS: Object.fromEntries(dump.attributes.map(([name, sentiment]) => [name, sentiment])),
    ITEM_DEFAULTS: defaults,
    NOT_IN_PEACEFUL: dump.entityTypes.filter(([, peaceful]) => !peaceful).map(([name]) => strip(name)),
    BLOCK_ENTITY_TYPES: dump.blockEntityTypes.map(([name]) => strip(name)),
    BASE_COMPONENTS: base,
    EXTRA_COMPONENTS: [...groups].map(([extra, names]) => [extra, names.join(' ')]),
  }
  fs.writeFileSync(out, newer
    ? `{\n${Object.entries(tables).map(([key, value]) => `"${key}": ${json(value)}`).join(',\n')}\n}\n`
    : lines.join('\n'))
  if (!newer) {
    fs.writeFileSync(componentsOut, componentLines.join('\n'))
    fs.writeFileSync(renamesOut, renames.replace(renamedLine, () => `export const RENAMED_KEYS: Record<string, string> = ${json(deprecated.renamed)}`))
    console.log(`${componentsOut}, ${renamesOut}: written too`)
  }
  console.log(`${out}: ${Object.keys(defaults).length} items with defaults, ${dump.potions.length} potions, ${dump.effects.length} effects, ${Object.keys(deprecated.renamed).length} renamed keys, ${Object.keys(componentDefaults).length} items with their own combat components`)
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
