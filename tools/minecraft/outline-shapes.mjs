#!/usr/bin/env node
// What is aimed at of each block (its outline: BlockState.getShape), read from the game's own server
// (DumpOutlineShapes.java) and written as the client's src/outlineShapes.json (docs/browser-ports.md, "Block outlines";
// src-patches/0216-evening-world-and-mobs.patch): the collision shapes of minecraft-data are not it — soul sand and mud
// collide an eighth lower, honey is thinner, a fence is higher, grass and flowers have none.
//   node tools/minecraft/outline-shapes.mjs <server folder, data/engines/minecraft-server-26.4> > src/outlineShapes.json
// The file: `shapes`, the boxes in 1/16 of a block, six numbers each; `tables`, for the blocks whose outline depends on
// their state: the properties it depends on (`p`) and the shape of each of their values (`s`, joined by commas), several
// blocks sharing one; `blocks`: a shape's number, or a table's as [number]; `moves`: those moved by their place. A block
// whose outline is its collision shape in every state is left out.
// Needs Java 25 or newer (ORTHROS_JAVA, else /usr/lib/jvm/java-25-openjdk-amd64/bin/java).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url)), folder = path.resolve(process.argv[2] ?? '')
const version = fs.readdirSync(path.join(folder, 'versions'))[0]
const jars = fs.readdirSync(path.join(folder, 'libraries'), { recursive: true }).filter(f => f.endsWith('.jar')).map(f => path.join(folder, 'libraries', f))
// (the game writes its logs where it runs)
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-outlines-'))
let lines
try {
  lines = execFileSync(process.env.ORTHROS_JAVA ?? '/usr/lib/jvm/java-25-openjdk-amd64/bin/java',
    ['-cp', [path.join(folder, 'versions', version, `server-${version}.jar`), ...jars].join(':'), path.join(here, 'DumpOutlineShapes.java')],
    { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')
} finally { fs.rmSync(cwd, { recursive: true, force: true }) }

const blocks = new Map(); let current
for (const line of lines) {
  // (its log prints before each line)
  const block = /@block (\S+) ([01]) (\S+)$/.exec(line), state = /@state (\S+) (\S+) (\S+)$/.exec(line)
  if (block) blocks.set(block[1], current = { moves: block[2] === '1', names: block[3] === '-' ? [] : block[3].split(','), states: [] })
  else if (state) current.states.push({ values: state[1] === '-' ? [] : state[1].split(','), outline: state[2], collision: state[3] })
}

const shapes = [], tables = [], out = {}, moves = []
const idOf = (list, key) => { const at = list.indexOf(key); return at >= 0 ? at : list.push(key) - 1 }
for (const [name, { moves: moved, names, states }] of blocks) {
  if (moved) moves.push(name)
  if (!moved && states.every(s => s.outline === s.collision)) continue
  // the properties the outline depends on: each one dropped when the others tell it all the same
  let kept = names.map((_, i) => i)
  const table = indexes => {
    const found = new Map()
    for (const s of states) {
      const key = indexes.map(i => s.values[i]).join(',')
      if (found.has(key) && found.get(key) !== s.outline) return undefined
      found.set(key, s.outline)
    }
    return found
  }
  for (const i of [...kept]) { const without = kept.filter(k => k !== i); if (table(without)) kept = without }
  const found = [...table(kept)].map(([key, outline]) => [key, idOf(shapes, outline)])
  out[name] = kept.length ? [idOf(tables, JSON.stringify({ p: kept.map(i => names[i]), s: Object.fromEntries(found) }))] : found[0][1]
}
const flat = shapes.map(s => s.slice(1, -1).split(/[;,]/).filter(Boolean).map(Number))
process.stdout.write(`${JSON.stringify({ version, shapes: flat, tables: tables.map(t => JSON.parse(t)), blocks: out, moves })}\n`)
console.error(`${Object.keys(out).length} of ${blocks.size} blocks with an outline of their own, ${flat.length} shapes, ${tables.length} tables, ${moves.length} moved by their place (${version})`)
