import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LoginOptions26_4 } from './bootstrap.mjs'
import { ACK_IDS, frame, decode, varint, string, takeFrame } from './wire.mjs'

// IDs/layouts from official 26.4 LoginProtocols, ConnectionOptionsPacket and the client listener, pinned in pin.json.
test('APPLY_OPTIONS acknowledges under the old transport, then switches outbound compression', () => {
  let inbound = -1, outbound = -1
  const trace = []
  const options = new LoginOptions26_4({
    inboundCompression: threshold => { inbound = threshold; trace.push(['inbound', threshold]) },
    sendAcknowledgement: name => { trace.push([name, frame(varint(ACK_IDS[name]), outbound).toString('hex'), inbound, outbound]) },
    outboundCompression: threshold => { outbound = threshold; trace.push(['outbound', threshold]) },
  })
  options.compression(256)
  assert.deepEqual([inbound, outbound], [-1, -1]) // receiving SETUP_COMPRESSION alone changes neither stream
  const apply = takeFrame(Buffer.from('020602', 'hex')).body
  assert.equal(apply[0], 6)
  options.apply(apply[1])
  assert.deepEqual(trace, [['inbound', 256], ['options_applied', '0105', 256, -1], ['outbound', 256]])
  assert.equal(frame(varint(3), outbound).toString('hex'), '020003')
})

test('LOGIN_FINISHED can enable compression itself; the success packet remains plain, configuration is compressed', () => {
  const username = 'Bootstrap26_4'
  const success = Buffer.concat([varint(2), Buffer.alloc(16), string(username), varint(0), Buffer.alloc(16), Buffer.from([2])])
  let inbound = -1, outbound = -1
  const sent = []
  const options = new LoginOptions26_4({
    inboundCompression: threshold => { inbound = threshold },
    sendAcknowledgement: name => sent.push(frame(varint(ACK_IDS[name]), outbound).toString('hex')),
    outboundCompression: threshold => { outbound = threshold },
  })
  options.compression(16)
  assert.deepEqual(decode(success, inbound), success)
  assert.throws(() => decode(success, 16)) // the old immediate-compression behavior misreads the plain success packet
  options.finish(success.at(-1))
  assert.deepEqual(sent, ['0103'])
  const configuration = Buffer.concat([varint(1), string('minecraft:brand'), string('vanilla')])
  const encoded = frame(configuration, outbound)
  assert.deepEqual(decode(takeFrame(encoded).body, inbound), configuration)
  assert.throws(() => options.finish(0), /already finished/)
})

test('unsupported encryption or missing compression parameters fail before acknowledgement or transport mutation', () => {
  const effects = []
  const options = new LoginOptions26_4({ inboundCompression: () => effects.push('in'), sendAcknowledgement: () => effects.push('ack'), outboundCompression: () => effects.push('out') })
  assert.throws(() => options.apply(2), /before SETUP_COMPRESSION/)
  assert.throws(() => options.apply(1), /encryption/)
  assert.throws(() => options.apply(4), /Unknown/)
  assert.deepEqual(effects, [])
})
