// The class path of an official Minecraft: Java Edition server, for the tools that read the game's own tables from its
// classes (creative-tabs.mjs, use-tables.mjs): a version pinned `installed` from the installed release of its server
// (lock.json `server` or `server.earlier`: data/engines/<id>/, release.json) — not installed here, from the jar that
// entry pins, as another version's —; another one's server jar downloaded from its pinned address, checked by its SHA-1
// and size, and its bundle's libraries and server extracted into the cache — read, never served.
// Cache: /tmp/orthros-scratch/mcbuild/cache/official-servers/<version>/ (kept for the next run).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
export const SERVERS_CACHE = '/tmp/orthros-scratch/mcbuild/cache/official-servers'
const digest = (algo, file) => crypto.createHash(algo).update(fs.readFileSync(file)).digest('hex')

/**
 * The class path and Java of a version's official server. `pin`: { server: 'installed' } (the release of that version
 * among lock.json `server` and `server.earlier`, from `serverDir` or data/engines/) or { server: { url, sha1, size },
 * javaMajor }.
 */
export const officialServer = (version, pin, { serverDir } = {}) => {
  const lock = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'))
  if (pin.server === 'installed') {
    const installed = [lock.server, ...(lock.server.earlier ?? [])].find(s => s.version === version || s.version.startsWith(`${version}.`))
    if (!installed && !serverDir) throw new Error(`lock.json server: no release of ${version} (server, server.earlier)`)
    const dataDir = fs.existsSync(path.join(root, 'data/engines')) ? path.join(root, 'data') : '/srv/orthros/data'
    const dir = serverDir ?? path.join(dataDir, 'engines', installed.id)
    if (serverDir || fs.existsSync(path.join(dir, 'release.json'))) {
      const release = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8'))
      return { classpath: release.classpath.map(c => path.join(dir, c)), javaMajor: release.javaMajor }
    }
    pin = { server: installed.jar, javaMajor: installed.javaMajor }
  }
  const dir = path.join(SERVERS_CACHE, version)
  const jar = path.join(dir, 'server.jar')
  if (!fs.existsSync(jar) || digest('sha1', jar) !== pin.server.sha1) {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    execFileSync('curl', ['-sfL', '--max-time', '600', '-o', jar, pin.server.url], { stdio: 'inherit' })
  }
  const size = fs.statSync(jar).size, sha1 = digest('sha1', jar)
  if (size !== pin.server.size || sha1 !== pin.server.sha1) throw new Error(`${jar}: ${size} bytes, SHA-1 ${sha1} — the lock says ${pin.server.size}, ${pin.server.sha1}`)
  // (the bundle read, nothing of it run but the game's classes: its class path, then its files, each checked by the
  // SHA-256 its lists give)
  const x = path.join(dir, 'x')
  if (!fs.existsSync(path.join(x, 'done'))) {
    fs.rmSync(x, { recursive: true, force: true })
    fs.mkdirSync(x)
    execFileSync('bsdtar', ['-xf', jar, '-C', x, 'META-INF'])
    const meta = path.join(x, 'META-INF')
    for (const list of ['libraries', 'versions']) {
      for (const line of fs.readFileSync(path.join(meta, `${list}.list`), 'utf8').split('\n').filter(Boolean)) {
        const [sha256, , rel] = line.split('\t')
        if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) throw new Error(`${list}.list: unexpected line ${JSON.stringify(line)}`)
        if (digest('sha256', path.join(meta, list, rel)) !== sha256) throw new Error(`${list}/${rel}: not the bundle's SHA-256`)
      }
    }
    fs.writeFileSync(path.join(x, 'done'), '')
  }
  const meta = path.join(x, 'META-INF')
  const classpath = fs.readFileSync(path.join(meta, 'classpath-joined'), 'utf8').trim().split(';').map(c => path.join(meta, c))
  return { classpath, javaMajor: pin.javaMajor }
}

/** The Java to run a server's classes with: `--java`, ORTHROS_JAVA, else the JDK of its major version, else java */
export const javaFor = (javaMajor, given) => given ?? process.env.ORTHROS_JAVA
  ?? [`/usr/lib/jvm/java-${javaMajor}-openjdk-amd64/bin/java`].find(j => fs.existsSync(j)) ?? 'java'

/** `make()` run again only when `inputs` changed (their digest beside `file`) */
export const once = (file, inputs, make) => {
  const stamp = `${file}.inputs`, sum = crypto.createHash('sha256').update(Buffer.concat(inputs)).digest('hex')
  if (fs.existsSync(file) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === sum) return
  fs.rmSync(file, { recursive: true, force: true })
  make()
  fs.writeFileSync(stamp, sum)
}

/**
 * An obfuscated version's server with Mojang's own names given back (RemapServer.java, from the mappings `pin` has beside
 * its server): { named: its jar, classpath: that jar and its libraries }, kept in `cache` (a folder of the builds' cache).
 */
export const namedServer = (version, pin, { java = javaFor(pin.javaMajor), cache = `/tmp/orthros-scratch/mcbuild/cache/item-components/${version}` } = {}) => {
  fs.mkdirSync(cache, { recursive: true })
  const { classpath } = officialServer(version, { server: pin.server, javaMajor: pin.javaMajor })
  const versionJar = classpath.find((c) => c.includes(`${path.sep}versions${path.sep}`))
  // (Mojang's mappings of that server: ProGuard's text)
  const mappings = path.join(SERVERS_CACHE, version, 'server.txt')
  if (!fs.existsSync(mappings) || digest('sha1', mappings) !== pin.mappings.sha1) {
    execFileSync('curl', ['-sfL', '--max-time', '300', '-o', mappings, pin.mappings.url], { stdio: 'inherit' })
  }
  if (fs.statSync(mappings).size !== pin.mappings.size || digest('sha1', mappings) !== pin.mappings.sha1) throw new Error(`${mappings}: not the mappings lock.json pins`)
  const ASM = ['--add-exports', 'java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED', '--add-exports', 'java.base/jdk.internal.org.objectweb.asm.commons=ALL-UNNAMED']
  const run = (cmd, argv) => execFileSync('nice', ['-n', '15', cmd, ...argv], { cwd: cache, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 })
  const named = path.join(cache, 'server-named.jar')
  once(named, [fs.readFileSync(versionJar), fs.readFileSync(mappings), fs.readFileSync(path.join(here, 'RemapServer.java'))], () => {
    const classes = fs.mkdtempSync(path.join(cache, 'remap-'))
    run(path.join(path.dirname(java), 'javac'), [...ASM, '-d', classes, path.join(here, 'RemapServer.java')])
    run(java, [...ASM, '-cp', classes, 'RemapServer', mappings, versionJar, named])
    fs.rmSync(classes, { recursive: true, force: true })
  })
  return { named, classpath: [named, ...classpath.filter((c) => c !== versionJar)].join(':') }
}

/** The reports and the data an official server's own generator (net.minecraft.data.Main) writes of itself, in `dir`: reports/items.json, data/minecraft/tags/... */
export const serverData = (version, pin, dir) => {
  const { classpath } = officialServer(version, pin)
  fs.mkdirSync(dir, { recursive: true })
  execFileSync(javaFor(pin.javaMajor), ['-Xmx1500m', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), 'net.minecraft.data.Main', '--reports', '--server', '--output', dir],
    { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] })
  return dir
}
