#!/usr/bin/env node
// The creative inventory's tabs as the game builds them (docs/browser-ports.md, "Minecraft ports", "Creative inventory"),
// for each game version of lock.json `creativeTabs`: each tab's place, look and name, its icon and its items with their
// data components (the potions, tipped arrows, enchanted books, goat horns, paintings, fireworks, lights, ominous
// bottles, suspicious stews… the game makes in its code, CreativeModeTabs), and the registries those components name
// entries of — read by DumpCreativeTabs.java from the official server of that version, written as the client's
// src/react/inventory/creativeTabs/tabs-<version>.json (part of src-patches/0067-creative-inventory.patch; nothing of it is
// fetched by players: the client loads its version's file as a chunk of its own when the creative inventory opens).
// A version pinned `installed` is run from the installed release of its server (lock.json `server` or `server.earlier`),
// another one from its pinned jar (official-server.mjs: downloaded, checked and extracted into its cache — read, never
// served).
//   node tools/minecraft/creative-tabs.mjs --out <client tree>/src/react/inventory/creativeTabs [--versions 26.3,26.1]
//     [--server-dir <data/engines/minecraft-server-…>] [--java <java 25+>]
// Scratch: /tmp/orthros-scratch/mcbuild/cache/creative-tabs/ (each run's working folder).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { officialServer, javaFor } from './official-server.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def }
const lock = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'))
const pins = lock.client.creativeTabs
const out = opt('--out')
if (!out) { console.error('usage: creative-tabs.mjs --out <dir> [--versions 26.3,26.1] [--server-dir <dir>] [--java <java>]'); process.exit(2) }
const versions = (opt('--versions') ?? Object.keys(pins.versions).join(',')).split(',')
const cache = '/tmp/orthros-scratch/mcbuild/cache/creative-tabs'
const digest = (algo, file) => crypto.createHash(algo).update(fs.readFileSync(file)).digest('hex')

/** The class path and Java of a version's official server: the installed one of lock.json `server` / `server.earlier`, else its pinned jar. */
const serverOf = (version) => {
  const pin = pins.versions[version]
  if (!pin) throw new Error(`lock.json client.creativeTabs.versions has no ${version}`)
  return officialServer(version, pin, { serverDir: opt('--server-dir') })
}

const strip = s => (typeof s === 'string' && s.startsWith('minecraft:') ? s.slice('minecraft:'.length) : s)
/** A value with every string's and key's minecraft: namespace left out (the client puts it back where the protocol wants it). */
const stripDeep = (v) => {
  if (typeof v === 'string') return strip(v)
  if (Array.isArray(v)) return v.map(stripDeep)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [strip(k), stripDeep(x)]))
  return v
}
/** A stack as the client's table has it: its item's name, or [name, components] (a count other than 1 never occurs). */
const entryOf = (stack) => {
  if ((stack.count ?? 1) !== 1) throw new Error(`a tab's stack of ${stack.count}: ${JSON.stringify(stack)}`)
  return stack.components ? [strip(stack.id), stripDeep(stack.components)] : strip(stack.id)
}

fs.mkdirSync(out, { recursive: true })
for (const version of versions) {
  const { classpath, javaMajor } = serverOf(version)
  const java = javaFor(javaMajor, opt('--java'))
  const work = path.join(cache, `run-${version}`)
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(work, { recursive: true })
  let dump
  try {
    // (the game's log goes to stdout too: the JSON is its last line)
    const stdout = execFileSync(java, ['-Xmx1500m', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), path.join(here, 'DumpCreativeTabs.java')],
      { cwd: work, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] })
    dump = JSON.parse(stdout.trim().split('\n').at(-1))
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const table = {
    version: dump.version,
    registries: Object.fromEntries(Object.entries(dump.registries).map(([k, list]) => [k, list.map(strip)])),
    tabs: dump.tabs.map(tab => {
      const items = tab.items.map(entryOf)
      const search = tab.search.map(entryOf)
      return {
        id: tab.id,
        name: tab.name,
        row: tab.row,
        column: tab.column,
        alignedRight: tab.alignedRight,
        type: tab.type,
        background: path.basename(strip(tab.background), '.png'),
        showTitle: tab.showTitle,
        canScroll: tab.canScroll,
        icon: entryOf(tab.icon),
        // (the search tab's own items are the others' search items: the client unites them as the game does, the
        // Operator Utilities' only for an operator who shows that tab)
        items: tab.type === 'search' ? [] : items,
        ...tab.type !== 'search' && !same(items, search) ? { search } : {},
      }
    }),
  }
  const file = path.join(out, `tabs-${version}.json`)
  fs.writeFileSync(file, `${JSON.stringify(table)}\n`)
  const sha256 = digest('sha256', file)
  // (the same game, the same table: a digest other than the lock's is a change to look at, then to pin)
  const pinned = pins.versions[version].sha256
  console.log(`${file}: ${dump.version}, ${table.tabs.length} tabs, ${table.tabs.reduce((n, t) => n + t.items.length, 0)} items, ${fs.statSync(file).size} bytes, sha256 ${sha256}${sha256 === pinned ? ' (the lock\'s)' : ` — NOT the lock's (${pinned || 'none'}): update lock.json client.creativeTabs.versions.${version}.sha256 once checked`}`)
}
