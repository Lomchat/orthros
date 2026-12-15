#!/usr/bin/env node
// The web client's game data of the versions newer than its pinned minecraft-data (docs/browser-ports.md, "Minecraft
// ports", "The versions offered"): the client speaks a version only with its data — blocks and their states, items,
// entities, sounds, particles, the protocol's packets —, and minecraft-data has 26.2 and 26.3 only in open pull requests.
// The package the client installs is made here from pinned pieces (lock.json client.minecraftData), on this machine:
//   node tools/minecraft/minecraft-data.mjs build [--out <file>] [--cache <dir>]
//     the published minecraft-data of the client (`base`: npm's tarball, checked by its sha512 — the lockfile's
//     integrity) with each newer version's files (`versions`: data/pc/<version>/<file> of a commit of the data's
//     repository, raw.githubusercontent.com, each checked by its SHA-256), its dataPaths.json entry (from the same commit;
//     a data type whose folder the base package has not keeps the base's newest version's), the features those versions
//     add (`features`, by name from the commit's features.json, and `addFeatures`), the fixes checked against the game
//     (`fixes`, below), its data.js written again as the package's own bin/generate_data.js writes it; packed as npm
//     packs (package/…), deterministic (names sorted, times and owners zero, gzip -n): its SHA-256 is pinned in the lock
//     (`output.sha256`) and its sha512 in the client's lockfile (pnpm `file:` dependency: lib.sh mc_minecraft_data puts
//     it in the build tree's vendor/). Downloads kept in --cache by their digests.
//   node tools/minecraft/minecraft-data.mjs reports <server jar> <out dir>
//     the vanilla server's reports (its data generator, --reports: registries, blocks and their states, packets),
//     and from 26.3 reports/entity_data.json, each entity type's synched data in their index's order, read from its classes
//     (DumpWorldData26_4.java); Java 25 on this machine (ORTHROS_JAVA)
//   node tools/minecraft/minecraft-data.mjs check <version> --reports <dir> --base-reports <dir> [--tarball <file>]
//     the version's data against the game's reports: every block (registry id, state ids, default state, each state's
//     properties as prismarine-block decodes them), item, entity, sound event, particle and attribute id, every packet id
//     of every state and direction (the game's packet names mapped to minecraft-data's by the base version's —
//     `--base-reports`: the reports of the base's newest version, 26.1, whose data the client plays with), the item
//     component type ids, the entities' metadata indices (entity_data.json); exits 1 on a difference
// The 26.4 overlay also runs the pinned server's report generator (no world or server is started).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { metadataKey } from './data-26.4.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CACHE = '/tmp/orthros-scratch/mcbuild/cache/minecraft-data';
const digest = (algo, bytes, enc = 'hex') => crypto.createHash(algo).update(bytes).digest(enc);
const lockOf = () => JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8')).client.minecraftData;

async function download(url, check, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(300000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      const why = check(bytes);
      if (why) throw new Error(why);
      return bytes;
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}
/** A file checked by its SHA-256, from the cache when it is there and right, else downloaded into it. */
async function cachedSha256(cache, url, sha256) {
  const file = path.join(cache, sha256);
  try { const b = fs.readFileSync(file); if (digest('sha256', b) === sha256) return b; } catch { /* not yet */ }
  const b = await download(url, (x) => (digest('sha256', x) === sha256 ? '' : `SHA-256 ${digest('sha256', x)}, expected ${sha256}`));
  fs.mkdirSync(cache, { recursive: true }); fs.writeFileSync(`${file}.part`, b); fs.renameSync(`${file}.part`, file);
  return b;
}

// ---------------------------------------------------------------- fixes (each checked against the game's classes)
/** A packet's type in a protocol.json: protocol.play.toClient.types.packet_<name>. */
const packetType = (protocol, state, dir, name) => protocol[state][dir].types[`packet_${name}`];
export const FIXES = {
  // ClientboundPlayerInfoUpdatePacket.Action (26.2, 26.3): ADD_PLAYER, INITIALIZE_CHAT, UPDATE_GAME_MODE, UPDATE_LISTED,
  // UPDATE_LATENCY, UPDATE_DISPLAY_NAME, UPDATE_LIST_ORDER, UPDATE_HAT — the action set's bits in that order, UPDATE_LISTED
  // written as a boolean (minecraft-data PRs #1350, #1353: the data had the hat before the list order and a varint)
  'player-info-actions': (protocol) => {
    const t = packetType(protocol, 'play', 'toClient', 'player_info');
    const flags = t[1].find((f) => f.name === 'action').type[1].flags;
    const hat = flags.indexOf('update_hat'), order = flags.indexOf('update_list_order');
    if (hat < 0 || order < 0) throw new Error('player_info: no update_hat / update_list_order');
    if (hat < order) [flags[hat], flags[order]] = [flags[order], flags[hat]];
    const entry = t[1].find((f) => f.name === 'data').type[1].type[1];
    const listed = entry.find((f) => f.name === 'listed').type[1].fields;
    listed.true = 'bool';
    return protocol;
  },
  // ServerboundSpectatorActionPacket (26.3): its entity is ByteBufCodecs.OPTIONAL_VAR_INT, one varint — 0 for none, else
  // the id + 1 —, as 26.2's data has it (`optvarint`, a plain varint: its writer adds the 1); the data had an option
  // (a boolean, then a varint), and the server's PacketDecoder disconnects on the byte left over
  'spectator-action-optvarint': (protocol) => {
    const entity = packetType(protocol, 'play', 'toServer', 'spectator_action')[1].find((f) => f.name === 'entityId');
    if (!entity) throw new Error('spectator_action: no entityId');
    entity.type = 'optvarint';
    return protocol;
  },
  // ClientboundMoveEntityPacket.Rot (26.3): the entity's id, onGround, then its yRot and xRot bytes — 26.1.2 and 26.2
  // write onGround last —, as 26.3's PosRot and Pos do (their onGround before their delta); the data kept the old order:
  // a mob turning without moving read as yaw 0 (its onGround byte) and its yaw as its pitch
  'entity-look-on-ground': (protocol) => {
    const t = packetType(protocol, 'play', 'toClient', 'entity_look');
    const names = t[1].map((f) => f.name).join(',');
    if (names === 'entityId,onGround,yaw,pitch') return protocol;
    if (names !== 'entityId,yaw,pitch,onGround') throw new Error(`entity_look: fields ${names}`);
    t[1] = [t[1][0], t[1][3], t[1][1], t[1][2]];
    return protocol;
  },
  // TeamColorArgument (26.2, 26.3: minecraft:team_color in the command_argument_type registry, in minecraft:color's place):
  // a colour of teams and waypoints, without color's reset; the data kept the old name
  'team-color-argument': (protocol) => {
    const { mappings } = protocol.types.command_node[1].find((f) => f.name === 'extraNodeData').type[1].fields['2'][1].find((f) => f.name === 'parser').type[1];
    const id = Object.keys(mappings).find((k) => mappings[k] === 'minecraft:color');
    if (id === undefined) throw new Error('command_node: no minecraft:color');
    mappings[id] = 'minecraft:team_color';
    return protocol;
  },
};
// (minecraft-data PR #1354: from 26.3 ClientboundAnimatePacket keeps wake up, critical hit and magic critical hit, as 0,
// 1 and 2 — 2, 4 and 5 before —, the arm swings in ClientboundSwingAnimationPacket)
export const ADD_FEATURES = {
  animateWithoutSwings: { name: 'animateWithoutSwings', description: 'the animation packet (ClientboundAnimatePacket) keeps only wake up (0), critical hit (1) and magic critical hit (2); arm swings come in the swing_animation packet', versions: ['26.3', 'latest'] },
};

/** data.js as the package's bin/generate_data.js writes it (a getter per JSON file, a path for the others). */
export function dataJs(dataPaths, exists) {
  return 'module.exports =\n{\n' + Object.keys(dataPaths).map((k1) => `  '${k1}': {\n` + Object.keys(dataPaths[k1]).map((k2) => `    '${k2}': {\n` + Object.keys(dataPaths[k1][k2]).map((k3) => {
    const loc = `minecraft-data/data/${dataPaths[k1][k2][k3]}/`;
    const file = exists(loc, k3);
    if (!file) throw new Error(`file not found: ${loc}${k3}`);
    return file.endsWith('.json') ? `      get ${k3} () { return require("./${loc}${file}") }` : `      ${k3}: __dirname + '/${loc}${file}'`;
  }).join(',\n') + '\n    }').join(',\n') + '\n  }').join(',\n') + '\n}\n';
}

// ---------------------------------------------------------------- build
async function build(out, cache) {
  const lock = lockOf();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-mcdata-'));
  try {
    const base = await (async () => {
      const file = path.join(cache, `${lock.base.package}-${lock.base.version}.tgz`);
      const ok = (b) => (`sha512-${digest('sha512', b, 'base64')}` === lock.base.integrity ? '' : 'integrity differs from the lock');
      try { const b = fs.readFileSync(file); if (!ok(b)) return file; } catch { /* not yet */ }
      const b = await download(lock.base.tarball, ok);
      fs.mkdirSync(cache, { recursive: true }); fs.writeFileSync(`${file}.part`, b); fs.renameSync(`${file}.part`, file);
      return file;
    })();
    const x = spawnSync('tar', ['-xzf', base, '-C', tmp, '--no-same-owner', '--no-same-permissions'], { stdio: 'inherit' });
    if (x.status !== 0) throw new Error(`tar -xzf ${base} failed`);
    const pkg = path.join(tmp, 'package'), data = path.join(pkg, 'minecraft-data/data');
    const dataPaths = JSON.parse(fs.readFileSync(path.join(data, 'dataPaths.json'), 'utf8'));
    const features = JSON.parse(fs.readFileSync(path.join(data, 'pc/common/features.json'), 'utf8'));
    const versionsList = JSON.parse(fs.readFileSync(path.join(data, 'pc/common/versions.json'), 'utf8'));
    const protocolVersions = JSON.parse(fs.readFileSync(path.join(data, 'pc/common/protocolVersions.json'), 'utf8'));
    const newest = versionsList.at(-1);
    for (const [version, src] of Object.entries(lock.versions)) {
      const raw = (rel) => `https://raw.githubusercontent.com/${src.repository}/${src.commit}/data/${rel}`;
      const dir = path.join(data, 'pc', version);
      fs.mkdirSync(dir, { recursive: true });
      for (const [file, sha256] of Object.entries(src.files)) fs.writeFileSync(path.join(dir, file), await cachedSha256(cache, raw(`pc/${version}/${file}`), sha256));
      // (its dataPaths entry and features, from the same commit)
      const theirPaths = JSON.parse(await cachedSha256(cache, raw('dataPaths.json'), src.common['dataPaths.json'])).pc[version];
      if (!theirPaths) throw new Error(`${src.repository}@${src.commit}: no dataPaths entry for ${version}`);
      const entry = {};
      for (const [key, where] of Object.entries(theirPaths)) {
        const has = fs.existsSync(path.join(data, where)) && fs.readdirSync(path.join(data, where)).some((f) => f.startsWith(`${key}.`));
        entry[key] = has ? where : dataPaths.pc[newest][key];
        if (!has) console.log(`${version} ${key}: ${where} is not in ${lock.base.package} ${lock.base.version}, ${entry[key]} kept (${newest}'s)`);
      }
      dataPaths.pc[version] = entry;
      const theirFeatures = JSON.parse(await cachedSha256(cache, raw('pc/common/features.json'), src.common['pc/common/features.json']));
      for (const name of src.features ?? []) {
        const f = theirFeatures.find((x) => x.name === name);
        if (!f) throw new Error(`${src.repository}@${src.commit}: no feature ${name}`);
        if (!features.some((x) => x.name === name)) features.push(f);
      }
      for (const name of src.addFeatures ?? []) if (!features.some((x) => x.name === name)) features.push(ADD_FEATURES[name]);
      for (const fix of src.fixes ?? []) {
        const file = path.join(dir, 'protocol.json');
        fs.writeFileSync(file, JSON.stringify(FIXES[fix](JSON.parse(fs.readFileSync(file, 'utf8'))), null, 2) + '\n');
      }
      if (!versionsList.includes(version)) versionsList.push(version);
      if (!protocolVersions.some((p) => p.minecraftVersion === version)) throw new Error(`${version}: not in the base's protocolVersions.json`);
    }
    if (lock.derived?.['26.4']) {
      const { from } = lock.derived['26.4'];
      const { overlay26_4 } = await import('./data-26.4.mjs');
      const { buildProtocol26_4 } = await import('./protocol-26.4.mjs');
      const readBase = (key) => JSON.parse(fs.readFileSync(path.join(data, dataPaths.pc[from][key], `${key}.json`), 'utf8'));
      const work = path.join(tmp, 'official');
      fs.mkdirSync(work);
      const { protocolVersion, data: overlay } = overlay26_4(readBase, work, buildProtocol26_4);
      const version = protocolVersion.minecraftVersion;
      const loc = `pc/${version}`;
      const dir = path.join(data, loc);
      fs.mkdirSync(dir, { recursive: true });
      dataPaths.pc[version] = { ...dataPaths.pc[from] };
      delete dataPaths.pc[version].proto;
      for (const [key, value] of Object.entries(overlay)) {
        dataPaths.pc[version][key] = loc;
        fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(value, null, 2) + '\n');
      }
      if (!versionsList.includes(version)) versionsList.push(version);
      const i = protocolVersions.findIndex(entry => entry.minecraftVersion === version);
      if (i === -1) protocolVersions.unshift(protocolVersion);
      else protocolVersions[i] = protocolVersion;
      fs.writeFileSync(path.join(data, 'pc/common/protocolVersions.json'), JSON.stringify(protocolVersions, null, 2) + '\n');
    }
    fs.writeFileSync(path.join(data, 'dataPaths.json'), JSON.stringify(dataPaths, null, 2) + '\n');
    fs.writeFileSync(path.join(data, 'pc/common/features.json'), JSON.stringify(features, null, 2) + '\n');
    fs.writeFileSync(path.join(data, 'pc/common/versions.json'), JSON.stringify(versionsList, null, 2) + '\n');
    fs.writeFileSync(path.join(pkg, 'data.js'), dataJs(dataPaths, (loc, key) => {
      const d = path.join(pkg, loc);
      if (fs.existsSync(path.join(d, `${key}.json`))) return `${key}.json`;
      return fs.existsSync(d) ? fs.readdirSync(d).sort().find((f) => f.startsWith(`${key}.`)) : undefined;
    }));
    const pj = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
    pj.version = lock.output.version;
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify(pj, null, 2) + '\n');
    // (packed as npm packs, the same bytes from the same inputs)
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const tar = spawnSync('sh', ['-c', 'tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u+rw,go+r,a+X --format=gnu -C "$1" -cf - package | gzip -9n > "$2.part" && mv -f "$2.part" "$2"', 'sh', tmp, out], { stdio: 'inherit' });
    if (tar.status !== 0) throw new Error('packing failed');
    const bytes = fs.readFileSync(out), sha256 = digest('sha256', bytes);
    console.log(`${out}: ${lock.base.package} ${lock.output.version} (${(bytes.length / 1e6).toFixed(1)} MB), SHA-256 ${sha256}, integrity sha512-${digest('sha512', bytes, 'base64')}`);
    if (lock.output.sha256 && sha256 !== lock.output.sha256) throw new Error(`SHA-256 ${sha256}, lock.json client.minecraftData.output.sha256 says ${lock.output.sha256}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- the game's reports, and the check against them
function reports(jar, out) {
  const java = process.env.ORTHROS_JAVA || '/usr/lib/jvm/java-25-openjdk-amd64/bin/java';
  fs.mkdirSync(out, { recursive: true });
  // (the bundler extracts its libraries in the current folder: the output's)
  const r = spawnSync(java, ['-Xmx1500m', '-DbundlerMainClass=net.minecraft.data.Main', '-jar', path.resolve(jar), '--reports', '--output', path.resolve(out)], { cwd: out, stdio: ['ignore', 'ignore', 'inherit'] });
  if (r.status !== 0) throw new Error(`the data generator of ${jar} failed`);
  // (the bundle's own jar and its libraries)
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-mcdata-bundle-'));
  let d;
  try {
    spawnSync('bsdtar', ['-xf', path.resolve(jar), '-C', bundle, 'META-INF'], { stdio: 'inherit' });
    const classpath = fs.readFileSync(path.join(bundle, 'META-INF/classpath-joined'), 'utf8').trim().split(';').map((f) => path.join(bundle, 'META-INF', f)).join(':');
    d = spawnSync(java, ['-Xmx1500m', '-cp', classpath, path.join(HERE, 'DumpWorldData26_4.java')], { cwd: out, encoding: 'utf8', maxBuffer: 64 << 20 });
  } finally {
    fs.rmSync(bundle, { recursive: true, force: true });
  }
  // (a version before 26.3 has not the classes it reads)
  if (d.status === 0) fs.writeFileSync(path.join(out, 'reports/entity_data.json'), JSON.stringify(JSON.parse(d.stdout.trim().split('\n').at(-1)).metadata));
  else console.log(`${jar}: no entity_data.json (DumpWorldData26_4.java does not run on this version)`);
  console.log(`${out}/reports: ${fs.readdirSync(path.join(out, 'reports')).join(', ')}`);
}

/**
 * The differences between minecraft-data's version and the game's reports: [message]. `md(key)`: the version's data of
 * that type; `rep`: { registries, blocks, packets, entityData (optional) }; `base`: { protocol, packets } of the base version (packet names).
 */
export function compare(md, rep, base) {
  const out = [];
  const reg = (name) => Object.fromEntries(Object.entries(rep.registries[`minecraft:${name}`].entries).map(([k, v]) => [k.replace(/^minecraft:/, ''), v.protocol_id]));
  // (blocks: id, states, default, and each state's properties as prismarine-block decodes a state id — the last
  // property varies fastest)
  const rb = reg('block'), blocks = md('blocks'), byName = new Map(blocks.map((b) => [b.name, b]));
  for (const [name, id] of Object.entries(rb)) {
    const b = byName.get(name), vb = rep.blocks[`minecraft:${name}`];
    if (!b) { out.push(`block ${name} missing`); continue; }
    if (b.id !== id) out.push(`block ${name}: id ${b.id}, the game's ${id}`);
    const ids = vb.states.map((s) => s.id), def = vb.states.find((s) => s.default)?.id;
    if (b.minStateId !== Math.min(...ids) || b.maxStateId !== Math.max(...ids)) out.push(`block ${name}: states ${b.minStateId}-${b.maxStateId}, the game's ${Math.min(...ids)}-${Math.max(...ids)}`);
    if (b.defaultState !== def) out.push(`block ${name}: default state ${b.defaultState}, the game's ${def}`);
    const props = b.states ?? [];
    const values = (p) => (p.values?.length ? p.values.map(String) : p.type === 'bool' ? ['true', 'false'] : null);
    if (JSON.stringify(props.map((p) => p.name).sort()) !== JSON.stringify(Object.keys(vb.properties ?? {}).sort())) { out.push(`block ${name}: properties ${props.map((p) => p.name)}, the game's ${Object.keys(vb.properties ?? {})}`); continue; }
    for (const s of vb.states) {
      let off = s.id - b.minStateId;
      const got = {};
      for (const p of [...props].reverse()) { const v = values(p); got[p.name] = v ? v[off % p.num_values] : String(off % p.num_values); off = Math.floor(off / p.num_values); }
      const bad = props.find((p) => values(p) && got[p.name] !== s.properties[p.name]);
      if (bad) { out.push(`block ${name} state ${s.id}: ${JSON.stringify(got)}, the game's ${JSON.stringify(s.properties)}`); break; }
    }
  }
  for (const b of blocks) if (!(b.name in rb)) out.push(`block ${b.name}: not in the game`);
  // (registries by name and id; sound ids are minecraft-data's either way: from 0 or from 1)
  const ids = (key, registry, nameOf = (e) => e.name, idOf = (e) => e.id) => {
    const data = md(key), r = reg(registry), got = new Map(data.map((e, i) => [nameOf(e), idOf(e, i)]));
    let shift = 0;
    if (key === 'sounds') shift = Math.min(...data.map((e) => e.id));
    for (const [n, id] of Object.entries(r)) {
      if (!got.has(n)) out.push(`${key}: ${n} missing`);
      else if (got.get(n) - shift !== id) out.push(`${key}: ${n} id ${got.get(n)}, the game's ${id}${shift ? ` (+${shift})` : ''}`);
    }
    for (const n of got.keys()) if (!(n in r)) out.push(`${key}: ${n} not in the game`);
  };
  ids('items', 'item'); ids('entities', 'entity_type'); ids('sounds', 'sound_event'); ids('particles', 'particle_type');
  ids('attributes', 'attribute', (e) => e.resource.replace(/^minecraft:/, ''), (e, i) => i);
  // (packets: the game's names → minecraft-data's, as the base version pairs them by id)
  const mdPackets = (p, state, dir) => Object.fromEntries(Object.entries(p[state][dir].types.packet[1][0].type[1].mappings).map(([k, v]) => [parseInt(k, 16), v]));
  const vPackets = (p, state, dir) => Object.fromEntries(Object.entries(p[state]?.[dir] ?? {}).map(([k, v]) => [v.protocol_id, k.replace(/^minecraft:/, '')]));
  const proto = md('protocol');
  const version = md('version').version;
  for (const [state, vstate] of [['handshaking', 'handshake'], ['status', 'status'], ['login', 'login'], ['configuration', 'configuration'], ['play', 'play']]) {
    for (const [dir, vdir] of [['toClient', 'clientbound'], ['toServer', 'serverbound']]) {
      const got = mdPackets(proto, state, dir), want = vPackets(rep.packets, vstate, vdir);
      const bGot = mdPackets(base.protocol, state, dir), bWant = vPackets(base.packets, vstate, vdir);
      const names = Object.fromEntries(Object.entries(bWant).filter(([i]) => i in bGot).map(([i, n]) => [n, bGot[i]]));
      for (const [i, n] of Object.entries(want)) {
        if (!(i in got)) out.push(`${state} ${dir} 0x${(+i).toString(16)}: the game's ${n} missing`);
        // 26.4 changes the login key's wire format and uses its own name so the legacy encryption handler cannot read it.
        else if (version === 778 && state === 'login' && dir === 'toServer' && n === 'key' && got[i] === 'login_key') continue;
        else if (names[n] && names[n] !== got[i]) out.push(`${state} ${dir} 0x${(+i).toString(16)}: ${got[i]}, the game's ${n} (${names[n]} in the base version)`);
      }
      // (handshaking toServer: minecraft-data keeps the legacy server list ping beside the handshake)
      for (const i of Object.keys(got)) if (!(i in want) && !(state === 'handshaking' && got[i] === 'legacy_server_list_ping')) out.push(`${state} ${dir} 0x${(+i).toString(16)}: ${got[i]} not in the game`);
    }
  }
  // (item component types: the protocol's mapper of them against the registry)
  const ct = reg('data_component_type');
  const mapping = proto.types.SlotComponentType?.[1]?.mappings;
  if (!mapping) out.push('protocol: no SlotComponentType mapper');
  else {
    const got = Object.fromEntries(Object.entries(mapping).map(([k, v]) => [v.replace(/^minecraft:/, ''), +k]));
    for (const [n, id] of Object.entries(ct)) if (got[n] !== id) out.push(`SlotComponentType ${n}: ${got[n]}, the game's ${id}`);
  }
  for (const e of rep.entityData ? md('entities') : []) {
    const want = (rep.entityData[e.name] ?? []).map(metadataKey).join(',');
    if (String(e.metadataKeys) !== want) out.push(`entity ${e.name}: metadata ${e.metadataKeys}, the game's ${want}`);
  }
  return out;
}

function check(version, { reportsDir, baseReportsDir, tarball }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-mcdata-check-'));
  try {
    const t = tarball ?? path.join(CACHE, lockOf().output.file);
    const x = spawnSync('tar', ['-xzf', t, '-C', tmp, 'package/minecraft-data/data/dataPaths.json', `package/minecraft-data/data/pc`], { stdio: 'inherit' });
    if (x.status !== 0) throw new Error(`tar -xzf ${t} failed`);
    const data = path.join(tmp, 'package/minecraft-data/data');
    const dataPaths = JSON.parse(fs.readFileSync(path.join(data, 'dataPaths.json'), 'utf8')).pc;
    const read = (v) => (key) => JSON.parse(fs.readFileSync(path.join(data, dataPaths[v][key], `${key}.json`), 'utf8'));
    const rj = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, 'reports', f), 'utf8'));
    const lock = lockOf();
    const baseVersion = lock.derived?.[version]?.from ?? Object.keys(dataPaths).filter((v) => !(v in lock.versions) && !(v in (lock.derived ?? {}))).at(-1);
    const problems = compare(read(version), { registries: rj(reportsDir, 'registries.json'), blocks: rj(reportsDir, 'blocks.json'), packets: rj(reportsDir, 'packets.json'),
        entityData: fs.existsSync(path.join(reportsDir, 'reports/entity_data.json')) ? rj(reportsDir, 'entity_data.json') : undefined },
      { protocol: read(baseVersion)('protocol'), packets: rj(baseReportsDir, 'packets.json') });
    if (problems.length) { console.log(`${version}: ${problems.length} differences from the game's reports\n${problems.join('\n')}`); process.exitCode = 1; }
    else console.log(`${version}: blocks (every state), items, entities, sounds, particles, attributes, packets (${baseVersion}'s names), item component types and entity metadata as the game's reports`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k, d) => { const i = rest.indexOf(k); if (i < 0) return d; const v = rest[i + 1]; rest.splice(i, 2); return v; };
  const cache = path.resolve(opt('--cache', CACHE));
  const run = {
    build: () => build(path.resolve(opt('--out', path.join(cache, lockOf().output.file))), cache),
    reports: () => reports(rest[0], rest[1]),
    check: () => check(rest[0], { reportsDir: opt('--reports'), baseReportsDir: opt('--base-reports'), tarball: opt('--tarball') }),
  }[cmd];
  if (!run || (cmd === 'reports' && rest.length < 2) || (cmd === 'check' && !rest[0])) {
    console.error('usage: minecraft-data.mjs build [--out <file>] [--cache <dir>] | reports <server jar> <out dir> | check <version> --reports <dir> --base-reports <dir> [--tarball <file>]');
    process.exit(2);
  }
  Promise.resolve().then(run).catch((e) => { console.error(`minecraft-data.mjs ${cmd}: ${e.message}`); process.exit(1); });
}
