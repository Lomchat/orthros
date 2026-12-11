#!/usr/bin/env node
// The Minecraft ports' game sounds (docs/browser-ports.md, "Minecraft ports"): Mojang's own sound files of the client's
// newest version, served by Orthros — players' browsers ask no other site —, and the web client's sound map built from
// them. lock.json `sounds` pins them: each client version's JSON (piston-meta, by its SHA-1), its asset index (by the
// SHA-1 its JSON and the lock give), every object by the SHA-1 its index gives (resources.download.minecraft.net).
//   node tools/minecraft/sounds.mjs install [--engines-dir <dir>] [--cache <dir>]
//     the sound pack, data/engines/<sounds.id>/ (minecraft-sounds-<version>): the version's minecraft/sounds.json and
//     every minecraft/sounds/**.ogg of its asset index; for each older client version of the lock, the files its index
//     has and the newest has not (renamed or removed since: the old music, old mob sounds…) under
//     <version>/minecraft/sounds/ — identical objects one file (hard links) —; release.json says what it holds. Made in
//     <id>.part/ (an interrupted install resumes there: files already right are kept), then renamed: an installed pack is
//     never changed (new sounds: a new id). install-engine.mjs runs it for a release built from sources.
//   node tools/minecraft/sounds.mjs meta <out dir> [<engines dir>...] [--cache <dir>]
//     what a build of the client takes from the pack: its release.json's map part (<out>/pack.json) and the version's
//     sounds.json (<out>/sounds.json) — from the pack when one of the engines folders has it, else from Mojang's
//     metadata alone (a few MB, kept in --cache): the build needs no installed pack (lib.sh mc_sounds_map).
//   node tools/minecraft/sounds.mjs map <tree>
//     (in the build container, container.sh `sounds`, after the install) the client's sound map <tree>/generated/sounds.js
//     (rsbuild.config.ts copies it to dist/): the pinned upstream map's versions (generated/sounds-upstream.js, lock.json
//     soundsMap: 1.9.4 to 1.21.4, their ids from ViaVersion's mappings), the pack's version added — its events' ids from
//     the tree's minecraft-data (checked against the vanilla 26.1 server's registries report: id − 1 is the protocol id
//     for all 1902 sound events), their variants from the version's sounds.json, an event that names another (`type:
//     event`) replaced by that event's variants as the game resolves it (its volume and pitch multiplied, the weights
//     the named event's, each variant marked with the entry it came through: the game draws that entry first, then a
//     variant in the named event, with the same seeded random) —, each version of lock.json `sounds.maps` the same way
//     from its own sounds.json (the older client versions sound as they did: 1.12.2's old names, block.cloth.step…, the
//     variants' pitches and attenuation distances the upstream maps leave out; its ids minecraft-data's, or those of the
//     upstream map `sounds.mapIds` names, checked against the upstream map of its minor version — a version whose ids
//     disagree stops the build —, which it replaces, under that one's version: 1.12.2's map is the file's 1.12),
//     the older versions' own files (allSoundsVersionedMap), the pack's address on this site
//     (allSoundsMeta.baseUrl: /ports/minecraft/<manifest>/sounds/<id>/, src/server/ports/minecraft.js soundPackFile) and
//     each event's subtitle (allSoundsSubtitles: the closed captions' language key, sounds.json `subtitle`).
// A variant is written `volume;file;weight;attenuation distance[;pitch[;via]]` (the client's soundMapFormat.ts): `via`, for
// a variant of a named event, the index of the entry that names it in the event's list (`>` then the next ones when that
// event names another), its pitch then written even when 1 ('').
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OBJECTS = 'https://resources.download.minecraft.net/';
const SOUNDS = 'minecraft/sounds/';
const CACHE = '/tmp/orthros-scratch/mcbuild/cache/sounds';
const sha1 = (bytes) => crypto.createHash('sha1').update(bytes).digest('hex');
/** A version as a number that orders them: 1.21.4 → 12104, 26.1 → 260100. */
export const versionNumber = (v) => { const [x, y = '0', z = '0'] = String(v).split('.'); return Number(`${x.padStart(2, '0')}${y.padStart(2, '0')}${z.padStart(2, '0')}`); };
/** The pack's address from the client's page (/ports/minecraft/<manifest>/app/<release>/index.html): its manifest's. */
const baseUrlCode = (id) => `(/^\\/ports\\/minecraft\\/[^/]+\\//.exec(location.pathname) || ["../../"])[0] + ${JSON.stringify(`sounds/${id}/`)}`;
const num = (x) => String(Math.round(x * 10000) / 10000);

// ---------------------------------------------------------------- the map (pure: tests/minecraft-sounds.test.js)
/**
 * A sound event's variants as the game picks them (SoundManager: an entry `type: event` stands for the named event — its
 * total weight in this one's draw, its own volume and pitch multiplied into the variant drawn there): [{ file, volume,
 * weight, attenuation, pitch, via? }]; a file named `minecraft:x` is `x`; `via`, a named event's variant: the indexes of
 * the entries it came through, this event's first (WeighedSoundEvents.getSound draws the entry, then the named event's
 * variant with the same random: the client needs the grouping to draw as the game). An event that names none it can
 * resolve: [].
 */
export function variantsOf(events, name, seen = new Set()) {
  const event = events[name];
  if (!event || seen.has(name)) return [];
  seen.add(name);
  const out = [];
  for (const [index, raw] of (event.sounds ?? []).entries()) {
    const s = typeof raw === 'string' ? { name: raw } : raw;
    const volume = s.volume ?? 1, pitch = s.pitch ?? 1;
    if (s.type === 'event') {
      for (const v of variantsOf(events, String(s.name).replace(/^minecraft:/, ''), new Set(seen))) out.push({ ...v, volume: v.volume * volume, pitch: v.pitch * pitch, via: [index, ...(v.via ?? [])] });
    } else {
      out.push({ file: String(s.name).replace(/^minecraft:/, ''), volume, weight: s.weight ?? 1, attenuation: s.attenuation_distance ?? 16, pitch });
    }
  }
  return out;
}

/** A variant as the client's map writes it. */
export const packVariant = (v) => `${num(v.volume)};${v.file};${v.weight};${num(v.attenuation)}${v.via?.length ? `;${v.pitch === 1 ? '' : num(v.pitch)};${v.via.join('>')}` : v.pitch === 1 ? '' : `;${num(v.pitch)}`}`;

/**
 * The client's map of a version: { '<protocol id>;<event>': '<variant>,<variant>…' } in registry order, then the events
 * the registry has not (sent by name only: `;<event>`); events without a sound left out. `registry`: minecraft-data's
 * sounds.json of the version ([{ id, name }]), whose ids start at 0 or 1 (its versions differ): the first is the
 * protocol's 0; `sparse`: the protocol's ids of an upstream map (from 0, the events without a sound missing).
 */
export function versionMap(events, registry, sparse = false) {
  const ids = registry.map((s) => s.id).sort((a, b) => a - b), shift = sparse ? 0 : ids[0];
  if (sparse ? ids.some((id, i) => !Number.isInteger(id) || id < 0 || id === ids[i - 1]) : !(shift === 0 || shift === 1) || ids.some((id, i) => id !== i + shift)) throw new Error(`${sparse ? 'the upstream map' : 'minecraft-data'}: the sound ids are not a registry (${sparse ? 'from 0, each once' : '0 or 1, then one by one'})`);
  const map = {}, named = new Set();
  for (const { id, name } of [...registry].sort((a, b) => a.id - b.id)) {
    named.add(name);
    const variants = variantsOf(events, name);
    if (variants.length) map[`${id - shift};${name}`] = variants.map(packVariant).join(',');
  }
  for (const name of Object.keys(events).filter((n) => !named.has(n)).sort()) {
    const variants = variantsOf(events, name);
    if (variants.length) map[`;${name}`] = variants.map(packVariant).join(',');
  }
  return map;
}

/** The upstream map of a version's minor version (1.20.4: 1.20.3's), the newest at or before it, or undefined. */
const upstreamOfMinor = (maps, version) => {
  const minor = (v) => String(v).split('.').slice(0, 2).join('.');
  return Object.keys(maps).filter((v) => minor(v) === minor(version) && versionNumber(v) <= versionNumber(version) && Object.keys(maps[v]).length)
    .sort((a, b) => versionNumber(b) - versionNumber(a))[0];
};

/**
 * The events a version's map numbers otherwise than the upstream map of its minor version, whose ids are ViaVersion's
 * mappings: ['<event> <upstream id>→<id>'], [] when they agree (minecraft-data's 1.16.5 sounds are 1.16's, without
 * 1.16.2's piglin brute: every id after them one to seven off).
 */
export function idsDisagreeing(map, upstreamMap) {
  const ids = new Map(Object.keys(upstreamMap).map((k) => k.split(';')).map(([id, name]) => [name, id]));
  return Object.keys(map).map((k) => k.split(';')).filter(([id, name]) => id !== '' && ids.get(name) && ids.get(name) !== id).map(([id, name]) => `${name} ${ids.get(name)}→${id}`);
}

/** An upstream map's protocol ids as a sparse registry (versionMap's): [{ id, name }], the events it gives a sound only. */
export const upstreamRegistry = (maps, version) => {
  if (!maps[version]) throw new Error(`the upstream sound map has no version ${version}`);
  return Object.keys(maps[version]).map((k) => k.split(';')).filter(([id]) => id !== '').map(([id, name]) => ({ id: Number(id), name }));
};

/** The sound files an older version's asset index has and the newest's has not: names under minecraft/sounds/, no .ogg. */
export const olderFiles = (latest, older) => Object.keys(older).filter((p) => p.startsWith(SOUNDS) && p.endsWith('.ogg') && !latest[p])
  .map((p) => p.slice(SOUNDS.length, -4)).sort();

/**
 * Each sound event's subtitle, the closed captions' text (sounds.json `subtitle`: the language key the game shows when it
 * plays the event — its own, never the key of an event it names —; many events share one, every step sound's is
 * subtitles.block.generic.footsteps): { event: key without its `subtitles.` }, '' for `subtitles.<event>` itself.
 */
export function subtitlesOf(events) {
  const out = {};
  for (const [name, event] of Object.entries(events).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const key = event?.subtitle;
    if (typeof key !== 'string' || !key) continue;
    out[name] = key === `subtitles.${name}` ? '' : key.replace(/^subtitles\./, '');
  }
  return out;
}

/**
 * The client's sounds.js: the upstream maps, the pack's version's, the other versions' of the pack (`maps`: [{ version,
 * events, registry, sparse }], each from its own sounds.json and minecraft-data — a version's sound ids are its own —
 * or an upstream map's ids, `sparse`; its ids checked against the upstream map of its minor version, which it replaces),
 * the older versions' files, the pack's address, subtitles.
 */
export function soundsScript({ upstream, pack, events, registry, maps: own = [] }) {
  const maps = { ...upstream.allSoundsMap };
  for (const m of [...own].sort((a, b) => versionNumber(a.version) - versionNumber(b.version))) {
    const map = versionMap(m.events, m.registry, m.sparse);
    const line = upstreamOfMinor(upstream.allSoundsMap, m.version);
    const off = line ? idsDisagreeing(map, upstream.allSoundsMap[line]) : [];
    if (off.length) throw new Error(`${m.version}: ${off.length} sound ids differ from the upstream map's ${line} (ViaVersion's), e.g. ${off.slice(0, 3).join(', ')}: the version's ids are another registry's (lock.json sounds.mapIds)`);
    // (under the version of the upstream map it replaces, the newest of its minor version at or before it: 1.12.2's is
    // 1.12's — the versions between take it, their ids the same —, one map of each in the file)
    maps[line ?? m.version] = map;
  }
  maps[pack.version] = versionMap(events, registry);
  // (oldest first: the client takes the oldest version folder at or above its own that has the file)
  const versioned = Object.fromEntries(Object.entries(pack.older).sort(([a], [b]) => versionNumber(a) - versionNumber(b)).map(([v, o]) => [v, o.files]));
  return `// The web client's sound map (tools/minecraft/sounds.mjs map): ${Object.keys(maps).length} versions, ${[...own.map((m) => m.version), pack.version].join(', ')} from Mojang's sounds.json; files from ${pack.id}, on this site\n`
    + `window.allSoundsMap = ${JSON.stringify(maps)};\n`
    + `window.allSoundsVersionedMap = ${JSON.stringify(versioned)};\n`
    + `window.allSoundsMeta = { format: "ogg", baseUrl: ${baseUrlCode(pack.id)} };\n`
    // (the closed captions' keys, the pack version's for every version — the client's soundsMap.ts subtitleOf)
    + `window.allSoundsSubtitles = ${JSON.stringify(subtitlesOf(events))};\n`;
}

// ---------------------------------------------------------------- Mojang's metadata and files
const lockOf = () => JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8')).client.sounds;

async function download(url, want, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (want && sha1(bytes) !== want) throw new Error(`SHA-1 ${sha1(bytes)}, expected ${want}`);
      return bytes;
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}
/** A file checked by its SHA-1, from `cache` when it is there (and right), else downloaded into it. */
async function cached(cache, url, want) {
  const file = path.join(cache, want);
  try { const bytes = fs.readFileSync(file); if (sha1(bytes) === want) return bytes; } catch { /* not yet */ }
  const bytes = await download(url, want);
  fs.mkdirSync(cache, { recursive: true }); fs.writeFileSync(`${file}.part`, bytes); fs.renameSync(`${file}.part`, file);
  return bytes;
}
/** Each version's asset index ({ path: { hash, size } }), checked through its version JSON. */
async function indexes(lock, cache) {
  const out = {};
  for (const [version, pin] of Object.entries(lock.versions)) {
    const json = JSON.parse(await cached(cache, pin.json, pin.sha1));
    if (json.id !== version || json.assetIndex?.sha1 !== pin.assetIndex.sha1) throw new Error(`${version}: its JSON names asset index ${json.assetIndex?.id} ${json.assetIndex?.sha1}, the lock ${pin.assetIndex.id} ${pin.assetIndex.sha1}`);
    out[version] = JSON.parse(await cached(cache, json.assetIndex.url, pin.assetIndex.sha1)).objects;
  }
  return out;
}
/** What the map takes from the pack (its release.json holds it too): deterministic, from the pinned indexes. */
function packInfo(lock, idx) {
  const latest = idx[lock.version], json = latest['minecraft/sounds.json'];
  if (!json || json.hash !== lock.soundsJson) throw new Error(`${lock.version}: minecraft/sounds.json ${json?.hash}, the lock says ${lock.soundsJson}`);
  const older = {};
  for (const v of Object.keys(lock.versions).filter((v) => v !== lock.version).sort((a, b) => versionNumber(a) - versionNumber(b))) {
    older[v] = { assetIndex: lock.versions[v].assetIndex, files: olderFiles(latest, idx[v]) };
  }
  // (the versions whose own map the client gets too: their sounds.json, checked by the lock's SHA-1)
  const maps = {};
  for (const [v, want] of Object.entries(lock.maps ?? {})) {
    const own = idx[v]?.['minecraft/sounds.json'];
    if (!own || own.hash !== want) throw new Error(`${v}: minecraft/sounds.json ${own?.hash}, the lock says ${want}`);
    maps[v] = mapOf(lock, v, own.hash);
  }
  return { id: lock.id, version: lock.version, assetIndex: lock.versions[lock.version].assetIndex, soundsJson: json.hash, older, maps };
}
/** A version's map as pack.json gives it to `map`: its sounds.json, and the upstream map whose ids it takes (lock mapIds). */
const mapOf = (lock, v, soundsJson) => ({ soundsJson, ...(lock.mapIds?.[v] ? { ids: lock.mapIds[v] } : {}) });
/** A pack installed in one of `dirs` with the lock's contents, or null. */
function installedPack(lock, dirs) {
  for (const d of dirs) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(d, lock.id, 'release.json'), 'utf8'));
      if (r.id === lock.id && r.soundsJson === lock.soundsJson && r.assetIndex?.sha1 === lock.versions[lock.version].assetIndex.sha1 &&
        Object.entries(lock.maps ?? {}).every(([v, want]) => r.maps?.[v]?.soundsJson === want)) return path.join(d, lock.id);
    } catch { /* not there */ }
  }
  return null;
}

async function meta(out, dirs, cache = CACHE) {
  const lock = lockOf();
  fs.mkdirSync(out, { recursive: true });
  const at = installedPack(lock, dirs);
  let pack, sounds;
  const own = {}; // (the other maps' sounds.json: sounds-<version>.json)
  const object = (hash) => cached(cache, OBJECTS + hash.slice(0, 2) + '/' + hash, hash);
  if (at) {
    const r = JSON.parse(fs.readFileSync(path.join(at, 'release.json'), 'utf8'));
    pack = { id: r.id, version: r.version, assetIndex: r.assetIndex, soundsJson: r.soundsJson, older: r.older, maps: Object.fromEntries(Object.keys(lock.maps ?? {}).map((v) => [v, mapOf(lock, v, r.maps[v].soundsJson)])) };
    sounds = fs.readFileSync(path.join(at, 'minecraft/sounds.json'));
    for (const v of Object.keys(lock.maps ?? {})) own[v] = fs.readFileSync(path.join(at, v, 'minecraft/sounds.json'));
  } else {
    const idx = await indexes(lock, cache);
    pack = packInfo(lock, idx);
    sounds = await object(lock.soundsJson);
    for (const [v, hash] of Object.entries(lock.maps ?? {})) own[v] = await object(hash);
  }
  if (sha1(sounds) !== lock.soundsJson) throw new Error(`sounds.json: SHA-1 ${sha1(sounds)}, the lock says ${lock.soundsJson}`);
  for (const [v, bytes] of Object.entries(own)) if (sha1(bytes) !== lock.maps[v]) throw new Error(`${v}/minecraft/sounds.json: SHA-1 ${sha1(bytes)}, the lock says ${lock.maps[v]}`);
  fs.writeFileSync(path.join(out, 'pack.json'), JSON.stringify(pack, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'sounds.json'), sounds);
  for (const [v, bytes] of Object.entries(own)) fs.writeFileSync(path.join(out, `sounds-${v}.json`), bytes);
  console.log(`sound pack ${pack.id}: ${at ? `installed (${at})` : 'not installed here, its map taken from Mojang\'s metadata'}`);
}

/** The sound pack installed in `engines` (nothing done when it is). */
export async function install(engines, cache = CACHE) {
  const lock = lockOf(), dest = path.join(engines, lock.id), part = `${dest}.part`;
  if (fs.existsSync(dest)) { console.log(`${dest}: installed already`); return; }
  const idx = await indexes(lock, cache), info = packInfo(lock, idx), latest = idx[lock.version];
  // (every file: where it goes, its object)
  const jobs = Object.entries(latest).filter(([p]) => p === 'minecraft/sounds.json' || (p.startsWith(SOUNDS) && p.endsWith('.ogg'))).map(([p, o]) => ({ rel: p, ...o }));
  for (const [v, o] of Object.entries(info.older)) for (const f of o.files) jobs.push({ rel: `${v}/${SOUNDS}${f}.ogg`, ...idx[v][`${SOUNDS}${f}.ogg`] });
  for (const v of Object.keys(info.maps)) jobs.push({ rel: `${v}/minecraft/sounds.json`, ...idx[v]['minecraft/sounds.json'] });
  fs.mkdirSync(part, { recursive: true });
  // (the other sound packs installed beside it: a file one of them has at the same place, checked by its SHA-1, is linked
  // from there — a new pack downloads only what is new)
  const others = fs.readdirSync(engines).filter((d) => /^minecraft-sounds-[^/]+$/.test(d) && d !== lock.id && fs.existsSync(path.join(engines, d, 'release.json'))).map((d) => path.join(engines, d));
  const installedTwin = (job) => {
    for (const o of others) {
      const f = path.join(o, job.rel);
      try { if (fs.statSync(f).size === job.size && sha1(fs.readFileSync(f)) === job.hash) return f; } catch { /* not there */ }
    }
    return null;
  };
  let linked = 0;
  const first = new Map(); // (hash → the file written with it: the others are links to it)
  let done = 0, fetched = 0, bytes = 0;
  const one = async (job) => {
    const to = path.join(part, job.rel);
    if (!path.resolve(to).startsWith(path.resolve(part) + path.sep)) throw new Error(`${job.rel}: not a path of the pack`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    let ok = false; try { ok = fs.statSync(to).size === job.size && sha1(fs.readFileSync(to)) === job.hash; } catch { /* absent */ }
    if (!ok) {
      const twin = first.get(job.hash) ?? installedTwin(job);
      fs.rmSync(to, { force: true });
      if (twin) { fs.linkSync(twin, to); if (!first.has(job.hash)) linked++; }
      else { const b = await download(OBJECTS + job.hash.slice(0, 2) + '/' + job.hash, job.hash); fs.writeFileSync(`${to}.part`, b); fs.renameSync(`${to}.part`, to); fetched++; }
    }
    if (!first.has(job.hash)) first.set(job.hash, to);
    bytes += job.size;
    if (++done % 500 === 0) console.log(`${done}/${jobs.length} files`);
  };
  // (identical objects after their first copy: a link, never a second download)
  const seen = new Set(), firsts = [], twins = [];
  for (const j of jobs) (seen.has(j.hash) ? twins : firsts).push(j), seen.add(j.hash);
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < firsts.length) await one(firsts[next++]); }));
  for (const j of twins) await one(j);
  const release = { ...info, kind: 'minecraft-sounds', from: 'Mojang\'s game assets (resources.download.minecraft.net), each object checked by the SHA-1 of its version\'s asset index (tools/minecraft/lock.json sounds)', files: jobs.length, bytes, installed: new Date().toISOString() };
  fs.writeFileSync(path.join(part, 'release.json'), JSON.stringify(release, null, 1) + '\n');
  fs.renameSync(part, dest);
  console.log(`${dest}: ${jobs.length} files (${(bytes / 1e6).toFixed(0)} MB, ${first.size} distinct), ${fetched} downloaded, ${linked} linked from ${others.map((o) => path.basename(o)).join(', ') || 'no other pack'}`);
}

function map(tree) {
  const g = path.join(tree, 'generated'), md = path.join(tree, 'node_modules/minecraft-data/minecraft-data/data');
  const pack = JSON.parse(fs.readFileSync(path.join(g, 'sound-pack/pack.json'), 'utf8'));
  const events = JSON.parse(fs.readFileSync(path.join(g, 'sound-pack/sounds.json'), 'utf8'));
  const dataPaths = JSON.parse(fs.readFileSync(path.join(md, 'dataPaths.json'), 'utf8')).pc;
  const registryOf = (v) => {
    const where = dataPaths[v]?.sounds;
    if (!where) throw new Error(`minecraft-data has no sounds for ${v}`);
    return { where, registry: JSON.parse(fs.readFileSync(path.join(md, where, 'sounds.json'), 'utf8')) };
  };
  const { where, registry } = registryOf(pack.version);
  const upstream = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(g, 'sounds-upstream.js'), 'utf8'), upstream);
  // (a version's ids: minecraft-data's, else — lock mapIds — those of the upstream map named, ViaVersion's)
  const maps = Object.entries(pack.maps ?? {}).map(([version, m]) => ({ version, events: JSON.parse(fs.readFileSync(path.join(g, `sound-pack/sounds-${version}.json`), 'utf8')),
    ...(m.ids ? { where: `the upstream map ${m.ids}`, registry: upstreamRegistry(upstream.window.allSoundsMap, m.ids), sparse: true } : { ...registryOf(version), where: `minecraft-data ${registryOf(version).where}` }) }));
  const script = soundsScript({ upstream: upstream.window, pack, events, registry, maps });
  fs.writeFileSync(path.join(g, 'sounds.js'), script);
  console.log(`sound map: ${[pack.version, ...maps.map((m) => m.version)].map((v) => { const m = v === pack.version ? { events, registry, where: `minecraft-data ${where}` } : maps.find((x) => x.version === v); return `${v} (${Object.keys(versionMap(m.events, m.registry, m.sparse)).length} events, ids of ${m.where})`; }).join(', ')} and the upstream ones, files from ${pack.id}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k, d) => { const i = rest.indexOf(k); if (i < 0) return d; const v = rest[i + 1]; rest.splice(i, 2); return v; };
  const root = path.resolve(HERE, '../..');
  const cache = path.resolve(opt('--cache', CACHE));
  const run = { install: () => install(path.resolve(opt('--engines-dir', path.join(root, 'data/engines'))), cache), meta: () => meta(path.resolve(rest[0]), rest.slice(1).map((d) => path.resolve(d)), cache), map: () => map(path.resolve(rest[0] ?? '.')) }[cmd];
  if (!run || (cmd !== 'install' && !rest[0])) { console.error('usage: sounds.mjs install [--engines-dir <dir>] | meta <out dir> [<engines dir>...] | map <tree>'); process.exit(2); }
  Promise.resolve().then(run).catch((e) => { console.error(`sounds.mjs ${cmd}: ${e.message}`); process.exit(1); });
}
