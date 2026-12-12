import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { supervise } from './server-process.mjs'

test('hard deadline kills an uncooperative child and releases resumed CLI input', { timeout: 3000 }, async () => {
  // No Java, server, socket or browser: this child deliberately ignores both stop and SIGTERM.
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.stdin.resume();console.log('ready');setInterval(()=>{},1000)"])
  const stdin = new PassThrough()
  await new Promise(resolve => child.stdout.once('data', resolve))
  const { done } = supervise(child, { stdin, stopAfterMs: 20, graceMs: 20, termMs: 20 })
  try {
    const result = await done
    assert.equal(result.signal, 'SIGKILL')
    assert.equal(stdin.listenerCount('data'), 0)
    assert.equal(stdin.isPaused(), true)
    assert.equal(child.exitCode, null)
  } finally {
    if (child.signalCode === null && child.exitCode === null) child.kill('SIGKILL')
    stdin.destroy()
  }
})
