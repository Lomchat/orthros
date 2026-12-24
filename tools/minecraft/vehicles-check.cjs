// Vehicles check of the Minecraft web client's riding (docs/browser-ports.md, "Minecraft ports", "Vehicles and mounts"),
// in Node, no browser: the client's patched mineflayer and @nxg-org/mineflayer-physics-util, from a dev tree
// (tools/minecraft/dev.sh new/build), as a 26.1 client of a scratch vanilla 26.1.2 server (the installed one, read only:
// data/engines/minecraft-server-26.1.2, a world of its own in --server-dir) on 127.0.0.1. The server's console (RCON)
// puts the bot on a horse, a boat on water, a chest boat on packed ice, a pig with a carrot on a stick, a camel sitting,
// a harnessed happy ghast, a strider on lava with a warped fungus on a stick and a tamed nautilus underwater; the bot
// drives each with its keys (charged jumps and dashes too, the pig's boost, a /tp of the driven horse, its rider's seat as it rears); after each drive
// the vehicle's position on the server must be the client's and the server's log must say no "moved wrongly" / "moved
// too quickly". Never against a live server (it summons, fills, kills entities and teleports): it refuses the live
// servers' ports (FC2M2's, the private worlds') and a server folder or log outside /tmp/orthros-scratch/.
//   node tools/minecraft/vehicles-check.cjs --tree /tmp/orthros-scratch/mcdev/<name>/tree
//     --server-dir /tmp/orthros-scratch/mcdev/<name>/server [--port 25920] [--rcon 25921] [test…]
//   tests: horse boat ice pig camel ghast strider nautilus (all by default). Exit 0 when all pass.
//   --running <its log> --rcon-password <p>: a scratch server already running, its folder under /tmp/orthros-scratch/
//   (a copy of FC2M2's Paper with its ViaVersion and ViaBackwards, say: its world flat, offline, RCON on), not started
//   nor stopped here; with it, --version <v> the client's version in place of 26.1 (26.4 on an official 26.4 server).
// The physics-util of the tree is compiled into <tree>/.orthros-deps/pu-dist (its package has no build: the client bundles
// its sources); the server (heap 1.5 GB) is started for the check and stopped after it.
const Module = require('module')
const childProcess = require('child_process')
const fs = require('fs')
const net = require('net')
const path = require('path')

const args = process.argv.slice(2)
const arg = (k, fallback) => (args.includes(k) ? args[args.indexOf(k) + 1] : fallback)
const TREE = arg('--tree')
const SERVER_DIR = arg('--server-dir')
const PORT = Number(arg('--port', 25920))
const RCON_PORT = Number(arg('--rcon', 25921))
const RUNNING_LOG = arg('--running')
const VERSION = arg('--version', '26.1')
const optionNames = new Set(['--version', '--tree', '--server-dir', '--port', '--rcon', '--running', '--rcon-password'])
const only = args.filter((a, i) => !a.startsWith('--') && !optionNames.has(args[i - 1]))
if (!TREE || (!SERVER_DIR && !RUNNING_LOG) || (VERSION !== '26.1' && !RUNNING_LOG)) {
  console.error('usage: vehicles-check.cjs --tree <dev tree> --server-dir <scratch dir> [--port 25920] [--rcon 25921] [test…]; another --version: --running <log>')
  process.exit(2)
}
// (never a live server: FC2M2 25565 and its RCON 25575, the private worlds' manager 25580-25588 and 25681-25688)
const livePort = (p) => p === 25565 || p === 25575 || (p >= 25580 && p <= 25588) || (p >= 25681 && p <= 25688)
const SCRATCH = '/tmp/orthros-scratch/'
const inScratch = (p) => path.resolve(p).startsWith(SCRATCH)
if (livePort(PORT) || livePort(RCON_PORT) || (SERVER_DIR && !inScratch(SERVER_DIR)) || (RUNNING_LOG && !inScratch(RUNNING_LOG))) {
  console.error(`vehicles-check: a scratch server only (ports other than the live servers', its folder or log under ${SCRATCH})`)
  process.exit(2)
}
const ENGINE = '/srv/orthros/data/engines/minecraft-server-26.1.2'
const JAVA = '/usr/lib/jvm/java-25-openjdk-amd64/bin/java'
const RCON_PASSWORD = arg('--rcon-password', 'vehicles-check')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// (the tree's physics-util compiled for Node, its data beside it)
const PU_DIST = path.join(TREE, '.orthros-deps/pu-dist')
const puPackage = path.join(TREE, 'node_modules/@nxg-org/mineflayer-physics-util')
childProcess.execFileSync(path.join(TREE, 'node_modules/.bin/tsc'), ['-p', path.join(puPackage, 'tsconfig.json'), '--outDir', PU_DIST, '--declaration', 'false'], { stdio: 'inherit' })
for (const file of fs.readdirSync(path.join(puPackage, 'src/physics/info')).filter((f) => f.endsWith('.json'))) {
  fs.copyFileSync(path.join(puPackage, 'src/physics/info', file), path.join(PU_DIST, 'physics/info', file))
}
// (mineflayer's own dependencies: its folder of pnpm's store)
const MINEFLAYER = fs.realpathSync(path.join(TREE, 'node_modules/mineflayer'))
process.env.NODE_PATH = path.dirname(MINEFLAYER)
Module._initPaths()
const resolveFilename = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request === '@nxg-org/mineflayer-physics-util') return path.join(PU_DIST, 'index.js')
  return resolveFilename.call(this, request, ...rest)
}
// (the client's build rebuilds minecraft-data's attribute id mapper: scripts/makeOptimizedMcData.mjs; the same)
const mcData = require('minecraft-data')(VERSION)
;(() => {
  let mappings
  const find = (node) => {
    if (mappings || !node || typeof node !== 'object') return
    if (!Array.isArray(node) && node.name === 'key' && Array.isArray(node.type) && node.type[0] === 'mapper') { mappings = node.type[1].mappings; return }
    for (const child of Array.isArray(node) ? node : Object.values(node)) find(child)
  }
  find(mcData.protocol.play.toClient.types.packet_entity_update_attributes)
  const bare = (name) => name.replace(/^minecraft:/, '').split('.').pop()
  const known = new Map(Object.values(mappings).map((name) => [bare(name), name]))
  const rebuilt = Object.fromEntries(mcData.attributesArray.map((a, id) => [String(id), known.get(bare(a.resource)) ?? a.resource.replace(/^minecraft:/, '')]))
  for (const key of Object.keys(mappings)) delete mappings[key]
  Object.assign(mappings, rebuilt)
})()
const mineflayer = require(MINEFLAYER)

/** A minimal RCON client (the Source RCON protocol). */
function rconConnect (port, password) {
  return new Promise((resolve, reject) => {
    const pending = new Map()
    let buffer = Buffer.alloc(0)
    let nextId = 1
    const socket = net.connect(port, '127.0.0.1')
    const request = (type, body) => {
      const id = nextId++
      const payload = Buffer.from(body, 'utf8')
      const packet = Buffer.alloc(14 + payload.length)
      packet.writeInt32LE(10 + payload.length, 0)
      packet.writeInt32LE(id, 4)
      packet.writeInt32LE(type, 8)
      payload.copy(packet, 12)
      return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); socket.write(packet) })
    }
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data])
      while (buffer.length >= 4) {
        const length = buffer.readInt32LE(0)
        if (buffer.length < 4 + length) break
        const id = buffer.readInt32LE(4)
        const body = buffer.toString('utf8', 12, 4 + length - 2)
        buffer = buffer.subarray(4 + length)
        if (id === -1) for (const waiter of pending.values()) waiter.reject(new Error('RCON: wrong password'))
        pending.get(id)?.resolve(body)
        pending.delete(id)
      }
    })
    socket.on('error', reject)
    socket.on('connect', () => request(3, password).then(() => resolve({ command: (c) => request(2, c), close: () => socket.end() }), reject))
  })
}

/** The scratch server: its folder, its properties, java with the installed server's class path; resolves when done. */
async function startServer () {
  fs.mkdirSync(SERVER_DIR, { recursive: true })
  const release = JSON.parse(fs.readFileSync(path.join(ENGINE, 'release.json'), 'utf8'))
  fs.writeFileSync(path.join(SERVER_DIR, 'eula.txt'), 'eula=true\n')
  fs.writeFileSync(path.join(SERVER_DIR, 'server.properties'), [
    `server-port=${PORT}`, 'server-ip=127.0.0.1', 'online-mode=false', 'enable-rcon=true', `rcon.port=${RCON_PORT}`,
    `rcon.password=${RCON_PASSWORD}`, 'level-type=minecraft\\:flat', 'spawn-protection=0', 'max-players=4', 'view-distance=6',
    'simulation-distance=6', 'gamemode=survival', 'difficulty=peaceful', 'generate-structures=false', 'allow-flight=false', '',
  ].join('\n'))
  const log = path.join(SERVER_DIR, 'server.log')
  const out = fs.openSync(log, 'w')
  const java = childProcess.spawn(JAVA, ['-Xms512M', '-Xmx1536M', '-cp', release.classpath.map((p) => path.join(ENGINE, p)).join(':'), release.mainClass, '--nogui'],
    { cwd: SERVER_DIR, stdio: ['ignore', out, out] })
  for (let i = 0; i < 240; i++) {
    await sleep(500)
    if (/RCON running on/.test(fs.readFileSync(log, 'utf8'))) return { java, log }
    if (java.exitCode != null) break
  }
  java.kill()
  throw new Error(`the scratch server did not start: ${log}`)
}

async function main () {
  const { java, log } = RUNNING_LOG ? { java: null, log: RUNNING_LOG } : await startServer()
  let rcon
  const results = []
  const report = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`) }
  const warnings = () => {
    const text = fs.readFileSync(log, 'utf8')
    return { wrongly: (text.match(/moved wrongly/g) ?? []).length, quickly: (text.match(/moved too quickly/g) ?? []).length }
  }
  const cmd = (c) => rcon.command(c)
  let bot
  try {
    // (inside the try: the scratch server is stopped whatever fails)
    rcon = await rconConnect(RCON_PORT, RCON_PASSWORD)
    bot = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: 'CheckVehicles', version: VERSION, auth: 'offline' })
    bot.on('error', (err) => console.error('bot error', err))
    bot.on('kicked', (reason) => console.error('kicked', JSON.stringify(reason)))
    // (refused — a whitelist — or no spawn within a minute: the check stops)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no spawn within 60 s')), 60000)
      bot.once('spawn', () => { clearTimeout(timer); resolve() })
      bot.once('end', (reason) => { clearTimeout(timer); reject(new Error(`disconnected before spawning: ${reason}`)) })
    })
    await sleep(3000)
    // (the packets the bot writes, by name)
    const written = {}
    const write = bot._client.write.bind(bot._client)
    bot._client.write = (name, params) => { (written[name] ??= []).push({ t: Date.now(), params }); return write(name, params) }
    const sent = (name, since) => (written[name] ?? []).filter((p) => p.t >= since)

    // (a fresh place each run, a stone base built under each test's area)
    await cmd(`tp CheckVehicles 0 -60 ${400 + Math.floor(Math.random() * 20) * 200}`)
    await sleep(2000)
    const origin = bot.entity.position.floored()
    await cmd('gamerule spawn_mobs false')
    await cmd('time set day')

    const ticks = (n) => sleep(n * 50)
    const serverPos = async (selector) => {
      const m = (await cmd(`data get entity ${selector} Pos`)).match(/\[(-?[\d.E-]+)d, (-?[\d.E-]+)d, (-?[\d.E-]+)d\]/)
      return m ? { x: +m[1], y: +m[2], z: +m[3] } : null
    }
    const clear = () => { for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) bot.setControlState(k, false) }
    const mount = async (selector) => {
      await cmd(`ride CheckVehicles mount ${selector}`)
      for (let i = 0; i < 40 && !bot.vehicle; i++) await ticks(1)
      await ticks(10)
    }
    const dismount = async () => {
      clear()
      if (!bot.vehicle) return
      bot.setControlState('sneak', true)
      for (let i = 0; i < 40 && bot.vehicle; i++) await ticks(1)
      bot.setControlState('sneak', false)
      await ticks(5)
    }
    let area = 0
    const nextArea = async (floor = 'minecraft:grass_block') => {
      const x = origin.x + ++area * 40
      const y = origin.y - 1
      await cmd('kill @e[type=!player]')
      await cmd(`tp CheckVehicles ${x} ${origin.y} ${origin.z}`)
      await ticks(40)
      await cmd(`fill ${x - 16} ${y - 2} ${origin.z - 60} ${x + 16} ${y + 12} ${origin.z + 60} minecraft:air`)
      await cmd(`fill ${x - 16} ${y - 2} ${origin.z - 60} ${x + 16} ${y - 1} ${origin.z + 60} minecraft:stone`)
      await cmd(`fill ${x - 16} ${y} ${origin.z - 60} ${x + 16} ${y} ${origin.z + 60} ${floor}`)
      await ticks(10)
      return { x, y: origin.y, z: origin.z }
    }
    /** keys held n ticks, then `settle` ticks: the vehicle's move, its top, and the server's position of it */
    const drive = async (name, selector, keys, n, { minMove = 1, minRise, settle = 15 } = {}) => {
      const before = bot.vehicle?.position.clone()
      const warnBefore = warnings()
      const since = Date.now()
      for (const [k, v] of Object.entries(keys)) bot.setControlState(k, v)
      let top = before?.y ?? 0
      for (let i = 0; i < n + settle; i++) {
        if (i === n) clear()
        await ticks(1)
        if (bot.vehicle) top = Math.max(top, bot.vehicle.position.y)
      }
      const local = bot.vehicle?.position.clone()
      const server = await serverPos(selector)
      const warn = warnings()
      const moved = before && local ? local.distanceTo(before) : 0
      const gap = local && server ? Math.hypot(local.x - server.x, local.y - server.y, local.z - server.z) : NaN
      const rise = top - (before?.y ?? 0)
      const jumps = sent('entity_action', since).filter((p) => p.params.actionId === 'start_riding_jump').map((p) => p.params.jumpBoost)
      const ok = moved >= minMove && gap < 0.3 && warn.wrongly === warnBefore.wrongly && warn.quickly === warnBefore.quickly && (minRise == null || rise >= minRise)
      report(name, ok, `kind=${bot._horsePhysics?.getKind?.() ?? (bot._boatPhysics?.getCtx?.() ? 'boat' : 'none')} moved=${moved.toFixed(2)} ` +
        `rise=${rise.toFixed(2)} server-gap=${gap.toFixed(3)} vehicle_move=${sent('vehicle_move', since).length}/${n + settle} ` +
        `steer_boat=${sent('steer_boat', since).length} riding_jump=${jumps.join(',')} wrongly+${warn.wrongly - warnBefore.wrongly} quickly+${warn.quickly - warnBefore.quickly}`)
      return { moved }
    }
    const want = (name) => only.length === 0 || only.includes(name)

    if (want('horse')) {
      const at = await nextArea()
      await cmd(`summon minecraft:horse ${at.x} ${at.y} ${at.z} {Tame:1b,Rotation:[180f,0f],attributes:[{id:"minecraft:movement_speed",base:0.3d},{id:"minecraft:jump_strength",base:0.8d}],equipment:{saddle:{id:"minecraft:saddle",count:1}}}`)
      await ticks(10)
      await mount('@e[type=horse,limit=1]')
      bot.look(Math.PI, 0, true)
      await drive('horse walk', '@e[type=horse,limit=1]', { forward: true }, 30, { minMove: 8 })
      // (a full charge: jump released after 10-12 ticks, a jump boost of 90 or more)
      await drive('horse charged jump', '@e[type=horse,limit=1]', { jump: true }, 11, { minMove: 0, minRise: 3, settle: 25 })
      const target = await serverPos('@e[type=horse,limit=1]')
      await cmd(`tp @e[type=horse,limit=1] ${target.x + 6} ${target.y} ${target.z}`)
      await ticks(10)
      const after = bot.vehicle?.position
      report('horse teleported by the server', after != null && Math.abs(after.x - (target.x + 6)) < 0.01, `local ${after}`)
      // (its rider's place, on a horse half as big again, turned: at its seat, then up and back as it rears at a jump —
      // AbstractHorse.getPassengerAttachmentPoint)
      await cmd('attribute @e[type=horse,limit=1] minecraft:scale base set 1.5')
      bot.look(Math.PI - 57 * Math.PI / 180, 0, true)
      await ticks(20)
      const seat = async () => {
        await cmd('execute at CheckVehicles run summon minecraft:marker ~ ~ ~ {Tags:["seat"]}')
        const [rider, horse] = [await serverPos('@e[tag=seat,limit=1]'), await serverPos('@e[type=horse,limit=1]')]
        await cmd('kill @e[tag=seat]')
        return [rider.x - horse.x, rider.y - horse.y, rider.z - horse.z]
      }
      const own = () => { const p = bot.entity.position.minus(bot.vehicle.position); return [p.x, p.y, p.z] }
      const words = (v) => v.map((n) => n.toFixed(3)).join(' ')
      const still = [own(), await seat()]
      const offsets = []
      const each = () => offsets.push(own())
      bot.setControlState('jump', true)
      await ticks(11)
      bot.on('physicsTick', each)
      bot.setControlState('jump', false)
      await ticks(9)
      const reared = [own(), await seat()]
      await ticks(30)
      bot.removeListener('physicsTick', each)
      // (in the air the two are not read at the same moment on the server: its height is the seat's alone)
      const gaps = [Math.hypot(...still[0].map((v, i) => v - still[1][i])), Math.hypot(reared[0][0] - reared[1][0], reared[0][2] - reared[1][2])]
      const [far, back] = [Math.hypot(reared[0][0], reared[0][2]), own()]
      const steps = offsets.map((o) => Math.hypot(o[0], o[2])).filter((d) => d > 0.01).slice(0, 4).map((d) => d.toFixed(3))
      report('horse rearing, its rider with it', Math.max(...gaps) < 0.01 && Math.abs(far - 1.05) < 0.01 && Math.hypot(back[0], back[2]) < 1e-6,
        `seat ${words(still[0])} (server ${words(still[1])}), reared ${words(reared[0])} (server ${words(reared[1])}), back by ${steps.join(' ')}…`)
      await dismount()
    }
    if (want('boat')) {
      const at = await nextArea('minecraft:water')
      await cmd(`summon minecraft:oak_boat ${at.x} ${at.y - 1} ${at.z} {Rotation:[0f,0f]}`)
      await ticks(20)
      await mount('@e[type=oak_boat,limit=1]')
      bot.look(Math.PI, 0, true)
      await drive('boat on water', '@e[type=oak_boat,limit=1]', { forward: true }, 40, { minMove: 8 })
      await drive('boat on water turning', '@e[type=oak_boat,limit=1]', { forward: true, left: true }, 30, { minMove: 3 })
      await dismount()
    }
    if (want('ice')) {
      const at = await nextArea('minecraft:packed_ice')
      await cmd(`summon minecraft:oak_chest_boat ${at.x} ${at.y} ${at.z} {Rotation:[0f,0f]}`)
      await ticks(10)
      await mount('@e[type=oak_chest_boat,limit=1]')
      bot.look(Math.PI, 0, true)
      await drive('chest boat on packed ice', '@e[type=oak_chest_boat,limit=1]', { forward: true }, 25, { minMove: 15, settle: 120 })
      await dismount()
    }
    if (want('pig')) {
      const at = await nextArea()
      await cmd('item replace entity CheckVehicles hotbar.0 with minecraft:carrot_on_a_stick')
      bot.setQuickBarSlot(0)
      await cmd(`summon minecraft:pig ${at.x} ${at.y} ${at.z} {equipment:{saddle:{id:"minecraft:saddle",count:1}}}`)
      await ticks(10)
      await mount('@e[type=pig,limit=1]')
      bot.look(Math.PI, 0, true)
      const plain = await drive('pig on its carrot', '@e[type=pig,limit=1]', {}, 30, { minMove: 2 })
      bot.activateItem()
      await ticks(2)
      bot.deactivateItem()
      const state = bot._horsePhysics?.getCtx?.()?.state
      const boosted = await drive('pig boosted', '@e[type=pig,limit=1]', {}, 30, { minMove: 2 })
      report('pig boost synced', state?.boosting === true && state.boostTimeTotal >= 140 && state.boostTimeTotal <= 980 && boosted.moved > plain.moved,
        `boost ${state?.boostTimeTotal} ticks, ${plain.moved.toFixed(2)} then ${boosted.moved.toFixed(2)} blocks`)
      await dismount()
    }
    if (want('camel')) {
      const at = await nextArea('minecraft:sand')
      // (wild: a camel takes a saddle untamed, Camel.isTamed being always true)
      await cmd(`summon minecraft:camel ${at.x} ${at.y} ${at.z} {equipment:{saddle:{id:"minecraft:saddle",count:1}}}`)
      await ticks(10)
      await mount('@e[type=camel,limit=1]')
      bot.look(Math.PI, 0, true)
      // (sitting: forward stands it up, 52 ticks without moving)
      await cmd('data merge entity @e[type=camel,limit=1] {LastPoseTick:-1L}')
      await ticks(10)
      await drive('camel sitting, standing up', '@e[type=camel,limit=1]', { forward: true }, 50, { minMove: 0 })
      await drive('camel walk', '@e[type=camel,limit=1]', { forward: true }, 20, { minMove: 2 })
      await drive('camel dash', '@e[type=camel,limit=1]', { forward: true, jump: true }, 12, { minMove: 3, settle: 25 })
      await dismount()
    }
    if (want('ghast')) {
      const at = await nextArea()
      await cmd(`summon minecraft:happy_ghast ${at.x} ${at.y + 2} ${at.z} {equipment:{body:{id:"minecraft:white_harness",count:1}}}`)
      await ticks(10)
      await mount('@e[type=happy_ghast,limit=1]')
      bot.look(Math.PI, 0.6, true)
      await ticks(25)
      await drive('happy ghast flying up', '@e[type=happy_ghast,limit=1]', { forward: true }, 40, { minMove: 2, minRise: 1 })
      await dismount()
    }
    if (want('strider')) {
      const at = await nextArea('minecraft:lava')
      await cmd('item replace entity CheckVehicles hotbar.0 with minecraft:warped_fungus_on_a_stick')
      bot.setQuickBarSlot(0)
      await cmd(`summon minecraft:strider ${at.x} ${at.y - 0.5} ${at.z} {equipment:{saddle:{id:"minecraft:saddle",count:1}}}`)
      await ticks(10)
      await mount('@e[type=strider,limit=1]')
      bot.look(Math.PI, 0, true)
      await ticks(10)
      // (it walks on by itself: the server's position read a tick apart from the client's)
      await drive('strider on lava', '@e[type=strider,limit=1]', {}, 40, { minMove: 2 })
      await dismount()
    }
    if (want('nautilus')) {
      const at = await nextArea('minecraft:water')
      await cmd(`fill ${at.x - 8} ${at.y - 3} ${at.z - 20} ${at.x + 8} ${at.y - 1} ${at.z + 20} minecraft:water`)
      // (a saddle counts on a tamed nautilus only: its owner the bot)
      const hex = bot._client.uuid.replace(/-/g, '')
      const owner = [0, 8, 16, 24].map((i) => parseInt(hex.slice(i, i + 8), 16) | 0).join(',')
      await cmd(`summon minecraft:nautilus ${at.x} ${at.y - 3} ${at.z} {Owner:[I;${owner}],equipment:{saddle:{id:"minecraft:saddle",count:1}}}`)
      await ticks(10)
      await mount('@e[type=nautilus,limit=1]')
      bot.look(Math.PI, 0, true)
      await ticks(5)
      await drive('nautilus swimming', '@e[type=nautilus,limit=1]', { forward: true }, 30, { minMove: 2 })
      await dismount()
    }
  } finally {
    bot?.quit()
    if (rcon) await cmd('kill @e[type=!player]').catch(() => {})
    if (java) {
      if (rcon) await cmd('stop').catch(() => {})
      for (let i = 0; i < 60 && java.exitCode == null; i++) await sleep(500)
      if (java.exitCode == null) java.kill()
    }
    rcon?.close()
  }
  console.log(`RESULTS ${results.filter(Boolean).length}/${results.length} passed`)
  process.exit(results.length && results.every(Boolean) ? 0 : 1)
}

main().catch((err) => { console.error(err); process.exit(2) })
