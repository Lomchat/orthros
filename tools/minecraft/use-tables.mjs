#!/usr/bin/env node
// The tables the web client predicts its player's uses of blocks and items on blocks from, with their sounds, as the
// game's client runs them (docs/browser-ports.md, "Minecraft ports", "Using a block"): the block transformers (axes,
// hoes, shovels: the minecraft:block_transformer registry in the game's own codec, as a 26.3 server sends it in
// registry_data, and the items naming one), honeycomb's waxing, the doors', trapdoors', buttons' and fence gates' sound
// events and whether a hand opens them, the buckets' fluids and sounds, the blocks fire burns, the tags those rules read
// — read by DumpUseTables.java from the official server of lock.json `client.useTables` (official-server.mjs), written as
// the client's src/mineflayer/useTables.json (its source patch; a chunk of its own the client loads once a world shows,
// for a server that sends no transformers — 26.1 and older, single player —: nothing of it is fetched from Mojang by
// players).
//   node tools/minecraft/use-tables.mjs --out <client tree>/src/mineflayer/useTables.json [--java <java 25+>]
//   node tools/minecraft/use-tables.mjs --check <file>
// Scratch: /tmp/orthros-scratch/mcbuild/cache/use-tables/ (the run's working folder, removed after).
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
const pin = lock.client.useTables
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

const check = (file) => {
  const got = sha256(file)
  if (got !== pin.sha256) {
    console.error(`${file}: SHA-256 ${got}, lock.json client.useTables says ${pin.sha256} (a new game version: update the lock and the client's patch)`)
    process.exit(1)
  }
  console.log(`${file}: the use tables of ${pin.version} (lock.json client.useTables)`)
}

if (opt('--check')) {
  check(path.resolve(opt('--check')))
} else {
  const out = opt('--out')
  if (!out) { console.error('usage: use-tables.mjs --out <file> [--java <java>] | --check <file>'); process.exit(2) }
  const { classpath, javaMajor } = officialServer(pin.version, pin)
  const work = '/tmp/orthros-scratch/mcbuild/cache/use-tables'
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(work, { recursive: true })
  let dump
  try {
    // (the game's log goes to stdout too: the JSON is its last line)
    const stdout = execFileSync(javaFor(javaMajor, opt('--java')), ['-Xmx1500m', '-cp', classpath.join(':'), path.join(here, 'DumpUseTables.java')],
      { cwd: work, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] })
    dump = JSON.parse(stdout.trim().split('\n').at(-1))
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
  // (the minecraft: namespace left out of every name, as the client's other tables have them; the client puts it back
  // nowhere — it reads a server's registry_data the same way, namespaces dropped)
  const strip = s => (typeof s === 'string' ? s.replace(/^(#?)minecraft:/, '$1') : s)
  const stripDeep = v => (Array.isArray(v) ? v.map(stripDeep)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [strip(k), stripDeep(x)])) : strip(v))
  const table = stripDeep(dump)
  // (the block state providers a transformer names by their id, only: the others are the world generator's)
  const named = new Set()
  const walk = v => (Array.isArray(v) ? v.forEach(walk) : v && typeof v === 'object' ? Object.values(v).forEach(walk) : typeof v === 'string' && named.add(v))
  walk(table.transformers)
  table.providers = Object.fromEntries(Object.entries(table.providers).filter(([key]) => named.has(key)))
  fs.writeFileSync(out, `${JSON.stringify(table)}\n`)
  console.log(`${out}: ${dump.version}, ${Object.keys(dump.transformers).length} transformers, ${Object.keys(dump.items).length} items with one, ${fs.statSync(out).size} bytes`)
  check(out)
}
