import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { Duplex } from 'node:stream'
import { test } from 'node:test'
import { frame, readVarint, string, takeFrame, varint, decode } from './experiments/login-26.4/wire.mjs'

const tree = process.argv[2]
if (!tree) throw new Error('Usage: node tools/minecraft/check-26.4-stream.mjs <built Minecraft client tree>')
const { createClient } = createRequire(resolve(tree, 'package.json'))('minecraft-protocol')
const threshold = 16

// Both 26.4 transports are activated at a packet boundary. Feed a single
// inbound stream chunk and assert the resulting wire frames, including a real
// zlib payload after the state change and exactly one ACK for each request.
const cases = [
  { version: '26.4', separateOptions: false, setup: [frame(Buffer.of(3, threshold))], acknowledgements: ['0103'] },
  { version: '26.4', separateOptions: true, setup: [frame(Buffer.of(3, threshold)), frame(Buffer.of(6, 2))], acknowledgements: ['0105', '020003'] },
  { version: '26.3', separateOptions: false, setup: [frame(Buffer.of(3, threshold))], acknowledgements: ['020003'] }
]
for (const fixture of cases) {
  const { version, separateOptions, setup, acknowledgements } = fixture
  const label = version === '26.3' ? '26.3 immediate compression' : separateOptions ? '26.4 APPLY_OPTIONS' : '26.4 LOGIN_FINISHED'
  test(label, { timeout: 5000 }, async () => {
    const written = []
    const socket = new Duplex({
      read () {},
      write (bytes, _encoding, done) { written.push(Buffer.from(bytes)); done() }
    })
    const username = 'StreamCheck'
    const client = createClient({ version, username, auth: 'offline', stream: socket })
    const read = []
    client.on('packet', (params, { name, state }) => read.push({ name, state, params }))
    try {
      await once(client, 'connect')
      // Remove the initial handshake and login start frames.
      assert.equal(written.length, 2)
      written.length = 0

      const options = version === '26.4' ? [Buffer.of(separateOptions ? 0 : 2)] : []
      const success = Buffer.concat([varint(2), Buffer.alloc(16), string(username), varint(0), Buffer.alloc(16), ...options])
      const payload = string('Orthros stream check '.repeat(5))
      const brand = Buffer.concat([varint(1), string('minecraft:brand'), payload])
      const reachedPlay = once(client, 'playerJoin')
      socket.push(Buffer.concat([
        ...setup,
        frame(success, version === '26.3' || separateOptions ? threshold : -1),
        frame(brand, threshold),
        frame(varint(3), threshold)
      ]))
      await reachedPlay

      assert.deepEqual(read.filter(({ state }) => state === 'configuration').map(({ name }) => name), ['custom_payload', 'finish_configuration'])
      assert.deepEqual(read.find(({ name }) => name === 'custom_payload').params.data, payload)
      assert.deepEqual(written.slice(0, acknowledgements.length).map(b => b.toString('hex')), acknowledgements)
      // No extra ACK is written. Settings (0) and FINISH_CONFIGURATION (3)
      // follow immediately, both using the newly enabled compression.
      const packets = written.slice(acknowledgements.length).map(bytes =>
        readVarint(decode(takeFrame(bytes).body, threshold)).value)
      assert.deepEqual(packets, [0, 3])
      assert.equal(client.compressionThreshold, threshold)
    } finally {
      socket.destroy()
    }
  })
}
