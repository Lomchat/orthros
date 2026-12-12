import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registryData, knownPacks } from './configuration.mjs'
import { string, varint } from './wire.mjs'

test('runtime registry IDs stay aligned across nested NBT; absent, truncated or trailing data fails closed', () => {
  // Two synthetic wire entries, not a copied vanilla registry. First compound contains a list of two ints.
  const compound = Buffer.from('0a090001780300000002000000010000000200', 'hex')
  const body = Buffer.concat([string('test:registry'), varint(2), string('test:first'), Buffer.from([1]), compound, string('test:second'), Buffer.from([1, 10, 0])])
  assert.deepEqual(registryData(body), { name: 'test:registry', entries: [{ id: 0, key: 'test:first', nbtBytes: compound.length }, { id: 1, key: 'test:second', nbtBytes: 2 }] })
  assert.throws(() => registryData(body.subarray(0, -1)), /Truncated/)
  assert.throws(() => registryData(Buffer.concat([body, Buffer.from([0])])), /Trailing/)
  assert.throws(() => registryData(Buffer.concat([string('test:registry'), varint(1), string('test:key'), Buffer.from([0])])), /must be present/)
  assert.deepEqual(knownPacks(Buffer.concat([varint(1), string('minecraft'), string('core'), string('26.4')])), [{ namespace: 'minecraft', id: 'core', version: '26.4' }])
})
