// Reproducible, bounded loopback-only official server for this experiment. No active Orthros lock is edited.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { officialServer, javaFor } from '../../official-server.mjs'
import { supervise } from './server-process.mjs'
const args = process.argv.slice(2)
const arg = (key, fallback) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback
const root = path.resolve(arg('--dir', '/tmp/orthros-scratch/mcdev/bootstrap-26-4'))
if (!root.startsWith('/tmp/orthros-scratch/')) throw new Error('Experiment output must stay under /tmp/orthros-scratch/')
const port = Number(arg('--port', 26644))
const seconds = Number(arg('--seconds', 90))
if (!Number.isInteger(seconds) || seconds < 20 || seconds > 120) throw new Error('--seconds must be an integer from 20 to 120')
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid experiment port')
const pin = JSON.parse(fs.readFileSync(new URL('./pin.json', import.meta.url)))
const probe = net.createServer()
await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve) })
await new Promise(resolve => probe.close(resolve))
const cwd = path.join(root, 'server')
const marker = path.join(root, '.orthros-bootstrap-26-4')
if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() !== pin.server.sha1) throw new Error('Existing scratch uses a different server pin')
if (fs.existsSync(path.join(cwd, 'world')) && !fs.existsSync(marker)) throw new Error('Unmarked existing world: refusing to reuse it')
fs.mkdirSync(cwd, { recursive: true })
fs.writeFileSync(path.join(root, '.orthros-bootstrap-26-4'), pin.server.sha1 + '\n')
fs.writeFileSync(path.join(cwd, 'eula.txt'), 'eula=true\n')
fs.writeFileSync(path.join(cwd, 'server.properties'), [
  'server-ip=127.0.0.1', `server-port=${port}`, 'online-mode=false', 'white-list=false', 'enforce-whitelist=false',
  'enforce-secure-profile=false', 'enable-rcon=false', 'enable-query=false', 'max-players=1',
  'view-distance=2', 'simulation-distance=2', 'spawn-protection=0', 'level-name=world', 'level-type=minecraft:flat',
  'generator-settings={"layers":[{"block":"minecraft:bedrock","height":1}],"biome":"minecraft:plains"}',
  'generate-structures=false', 'network-compression-threshold=256', 'use-native-transport=false',
  'motd=Orthros isolated 26.4 bootstrap probe', '',
].join('\n'))
const resolved = officialServer(pin.version, pin)
const command = [javaFor(25), '-XX:ActiveProcessorCount=2', '-Xms256M', '-Xmx1024M', '-cp', resolved.classpath.join(':'), 'net.minecraft.server.Main', '--nogui']
fs.writeFileSync(path.join(root, 'official-server.json'), JSON.stringify({ ...pin, ...resolved }, null, 2) + '\n')
const child = spawn(command[0], command.slice(1), { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
if (child.pid) fs.writeFileSync(path.join(root, 'server.pid'), String(child.pid))
const log = fs.createWriteStream(path.join(root, 'server.log'))
for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log.write(data); process.stdout.write(data) })
const { stop, done } = supervise(child, { stopAfterMs: seconds * 1000 })
let peakRssMB = 0, minAvailableMB = Infinity
const sample = setInterval(() => {
  try {
    const rss = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${child.pid}/status`, 'utf8'))
    const available = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))
    peakRssMB = Math.max(peakRssMB, Number(rss?.[1] ?? 0) / 1024)
    minAvailableMB = Math.min(minAvailableMB, Number(available?.[1] ?? Infinity) / 1024)
    if (minAvailableMB < 16 * 1024) stop()
  } catch {}
}, 1000)
try {
  const { code, signal } = await done
  fs.writeFileSync(path.join(root, 'server-memory.json'), JSON.stringify({ peakRssMB, minAvailableMB, heapMB: 1024, activeProcessors: 2, code, signal }, null, 2) + '\n')
  process.exitCode = code ?? 1
} finally {
  clearInterval(sample)
  log.end()
}
