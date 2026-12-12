// Isolated offline protocol probe. Stops at the first Play packet; no world rendering or gameplay.
import net from 'node:net'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { clientInformation, registryData, knownPacks } from './configuration.mjs'
import { LoginOptions26_4 } from './bootstrap.mjs'
import { ACK_IDS, varint, readVarint, string, readString, frame, decode, takeFrame } from './wire.mjs'
const args = process.argv.slice(2)
const arg = (key, fallback) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback
const port = Number(arg('--port', 26644))
const out = arg('--out')
const username = 'Bootstrap26_4'
const trace = []
async function connection(state) {
  const socket = net.createConnection({ host: '127.0.0.1', port })
  let buffer = Buffer.alloc(0), wake, error
  const io = { socket, state, inbound: -1, outbound: -1 }
  const changed = () => { const callback = wake; wake = undefined; callback?.() }
  socket.on('data', data => { buffer = Buffer.concat([buffer, data]); changed() })
  socket.on('error', value => { error = value; changed() })
  socket.on('end', () => { error ??= new Error('Server closed connection'); changed() })
  socket.setTimeout(10000, () => socket.destroy(new Error('Bootstrap deadline')))
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  io.write = (id, payload = Buffer.alloc(0)) => {
    const bytes = frame(Buffer.concat([varint(id), payload]), io.outbound)
    socket.write(bytes) // fully framed under the old outbound options before returning
    trace.push({ direction: 'send', state: io.state, id, threshold: io.outbound, hex: bytes.toString('hex') })
  }
  io.read = async () => {
    for (;;) {
      const packet = takeFrame(buffer)
      if (packet) {
        buffer = buffer.subarray(packet.end)
        const body = decode(packet.body, io.inbound)
        const header = readVarint(body)
        if (!header) throw new Error('Empty packet')
        trace.push({ direction: 'receive', state: io.state, id: header.value, threshold: io.inbound, bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex'), ...(body.length <= 512 ? { hex: body.toString('hex') } : {}) })
        return { id: header.value, body: body.subarray(header.end) }
      }
      if (error) throw error
      await new Promise(resolve => { wake = resolve })
    }
  }
  const portBytes = Buffer.alloc(2); portBytes.writeUInt16BE(port)
  io.write(0, Buffer.concat([varint(778), string('127.0.0.1'), portBytes, varint(state === 'status' ? 1 : 2)]))
  return io
}
let status, login
const deadline = setTimeout(() => {
  status?.socket.destroy(new Error('Probe total deadline'))
  login?.socket.destroy(new Error('Probe total deadline'))
}, 30000)
try {
  status = await connection('status')
  status.write(0)
  const response = await status.read()
  assert.equal(response.id, 0)
  const info = JSON.parse(readString(response.body).value)
  assert.equal(info.version.protocol, 778, 'This probe requires a real protocol-778 server')
  assert.equal(info.version.name, '26.4')
  status.socket.destroy()
  login = await connection('login')
  const bootstrap = new LoginOptions26_4({
    inboundCompression: threshold => { trace.push({ transition: 'inbound', threshold }); login.inbound = threshold },
    sendAcknowledgement: name => login.write(ACK_IDS[name]),
    outboundCompression: threshold => { trace.push({ transition: 'outbound', threshold }); login.outbound = threshold },
  })
  login.write(0, Buffer.concat([string(username), Buffer.alloc(16)]))
  let finished = false, profile
  for (let count = 0; count < 10 && !finished; count++) {
    const packet = await login.read()
    if (packet.id === 3) bootstrap.compression(readVarint(packet.body).value)
    else if (packet.id === 6) { assert.equal(packet.body.length, 1); bootstrap.apply(packet.body[0]) }
    else if (packet.id === 2) {
      let offset = 16
      const name = readString(packet.body, offset); offset = name.end
      assert.equal(name.value, username)
      const properties = readVarint(packet.body, offset); offset = properties.end
      assert.equal(properties.value, 0, 'Offline fixture expects no profile properties')
      assert.equal(packet.body.length, offset + 17, 'session UUID then the new options byte')
      profile = { username: name.value, uuid: packet.body.subarray(0, 16).toString('hex'), sessionId: packet.body.subarray(offset, offset + 16).toString('hex'), options: packet.body.at(-1) }
      bootstrap.finish(profile.options)
      finished = true
    } else throw new Error(`Unexpected login packet ${packet.id}: ${packet.body.toString('hex')}`)
  }
  assert.equal(finished, true)
  login.state = 'configuration'
  login.write(0, clientInformation())
  const registries = [], packets = [], packs = []
  let configurationFinished = false, brand
  for (let count = 0; count < 256; count++) {
    const packet = await login.read()
    packets.push({ id: packet.id, bytes: packet.body.length })
    if (packet.id === 1) {
      const channel = readString(packet.body)
      if (channel.value === 'minecraft:brand') brand = readString(packet.body, channel.end).value
    } else if (packet.id === 15) {
      packs.push(...knownPacks(packet.body))
      login.write(7, varint(0)) // We have no local data packs: require the complete runtime registry.
    } else if (packet.id === 7) registries.push(registryData(packet.body))
    else if (packet.id === 4) { assert.equal(packet.body.length, 8); login.write(4, packet.body) }
    else if (packet.id === 5) { assert.equal(packet.body.length, 4); login.write(5, packet.body) }
    else if (packet.id === 3) {
      assert.equal(packet.body.length, 0)
      assert(registries.some(r => r.name === 'minecraft:dimension_type'), 'Missing runtime dimension registry')
      assert(registries.some(r => r.name === 'minecraft:worldgen/biome'), 'Missing runtime biome registry')
      login.write(3)
      login.state = 'play'
      configurationFinished = true
      break
    } else if (![10, 13, 14, 16, 17, 18, 21].includes(packet.id)) {
      throw new Error(`Unsupported configuration packet ${packet.id}`)
    }
  }
  assert(configurationFinished, 'Configuration did not finish within packet budget')
  const play = await login.read()
  // Pinned official GameProtocols registration order: CLIENTBOUND_LOGIN = 0x33.
  assert.equal(play.id, 0x33, 'First Play packet must be the official ClientboundLoginPacket')
  assert(play.body.length >= 5, 'Truncated Play login')
  const result = { ok: true, server: info.version, phaseReached: 'play', playable: false, profile, compression: { inbound: login.inbound, outbound: login.outbound }, brand, knownPacksOffered: packs, knownPacksSelected: [], registries, configurationPackets: packets, firstPlay: { id: play.id, bytes: play.body.length, playerId: play.body.readInt32BE(0), sha256: crypto.createHash('sha256').update(play.body).digest('hex') }, trace }
  if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify({ ...result, registries: registries.map(r => ({ name: r.name, entries: r.entries.length })), trace: `${trace.length} records${out ? ' in ' + out : ''}` }, null, 2))
} finally {
  clearTimeout(deadline)
  status?.socket.destroy()
  login?.socket.destroy()
}
