// Settings put in a game's ini files — a re3 port's language settings and defaults (the manifest's re3.languages.<code>.ini
// and re3.defaults, docs/browser-ports.md "re3 ports"), a Win32 game's settings for a new player's profile (newProfileIni,
// src/vfs/profile-ini.js): each key set in its section, everything else of the file kept byte for byte — its other lines,
// their order, comments, spacing and line endings. A file is edited as its bytes, one character each (latin1): the
// manifests' names and values are printable ASCII, so what did not change is written back as it was read. The section
// named '' is the top of the file, the keys before any section header (a file of no sections: "Key = Value" lines).

const BOM = '\xef\xbb\xbf'; // (UTF-8's, read as latin1)
const SECTION = /^\s*\[([^\]]*)\]/;
// (a key line: its indentation, name, separator with its spaces, value; a name never starts a comment nor a section)
const KEY = /^(\s*)([^\s=;#[][^=]*?)(\s*=[ \t]*)(.*)$/;

/** A file's bytes as text, one character per byte. */
export function bytesToText(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}
/** Text of one character per byte back to its bytes. */
export const textToBytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

/**
 * `text` with each key of `sections` ({ <section>: { <key>: <value> } }) set: in place where the section has it (in
 * every section of that name, every line of that key: whichever one the engine reads), else added after the section's
 * last line, a missing section added at the end. Section and key names compare without case, as ini readers do; a
 * value is written and compared without the spaces around it, as they read it (the line's own spacing kept). Nothing to
 * change: `text` itself — the same settings set again change nothing.
 */
export function setIni(text, sections) {
  const bom = text.startsWith(BOM) ? BOM : '', body = text.slice(bom.length);
  const lines = body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const wanted = new Map(Object.entries(sections).map(([name, keys]) => [name.toLowerCase(),
    { name, last: -1, keys: new Map(Object.entries(keys).map(([key, value]) => [key.toLowerCase(), { key, value: String(value).trim(), found: false }])) }]));
  const top = wanted.get('') ?? null; // (the keys before any section header)
  wanted.delete('');
  let current = top;
  lines.forEach((line, i) => {
    const content = line.replace(/\r?\n$/, ''), end = line.slice(content.length);
    const s = SECTION.exec(content);
    if (s) { const name = s[1].trim().toLowerCase(); current = name ? wanted.get(name) ?? null : null; if (current) current.last = i; return; }
    if (!current) return;
    if (content.trim()) current.last = i; // (the section's last line that is not blank: added keys go after it)
    const k = KEY.exec(content), entry = k && current.keys.get(k[2].toLowerCase());
    if (!entry) return;
    entry.found = true;
    if (k[4].trimEnd() !== entry.value) lines[i] = k[1] + k[2] + k[3] + entry.value + end;
  });
  const added = (keys) => [...keys.values()].filter((e) => !e.found).map((e) => `${e.key}=${e.value}${eol}`);
  // (into the sections there, the last first: the earlier ones keep their place)
  for (const w of [...wanted.values()].filter((w) => w.last >= 0).sort((a, b) => b.last - a.last)) {
    const more = added(w.keys); if (!more.length) continue;
    if (!lines[w.last].endsWith('\n')) lines[w.last] += eol;
    lines.splice(w.last + 1, 0, ...more);
  }
  const missing = [...wanted.values()].filter((w) => w.last < 0 && w.keys.size);
  if (missing.length) {
    if (lines.length && !lines.at(-1).endsWith('\n')) lines[lines.length - 1] += eol;
    for (const w of missing) lines.push(...(lines.length && lines.at(-1).trim() ? [eol] : []), `[${w.name}]${eol}`, ...added(w.keys));
  }
  // (the top's keys last: after its last line, or first in a file whose first line is a header or that is empty)
  const more = top ? added(top.keys) : [];
  if (more.length) {
    if (top.last >= 0 && !lines[top.last].endsWith('\n')) lines[top.last] += eol;
    lines.splice(top.last + 1, 0, ...more);
  }
  const out = bom + lines.join('');
  return out === text ? text : out;
}

/**
 * `text`'s keys: section (lowercase; '' the top of the file, when it has keys) → key (lowercase) → value, without the
 * spaces around; a key's last line wins.
 */
export function readIni(text) {
  const out = new Map(); let current = null, atTop = true;
  for (const line of text.replace(/^\xef\xbb\xbf/, '').split(/\r?\n/)) {
    const s = SECTION.exec(line);
    if (s) { const name = s[1].trim().toLowerCase(); current = out.get(name) ?? new Map(); out.set(name, current); atTop = false; continue; }
    const k = KEY.exec(line);
    if (!k) continue;
    if (atTop && !current) { current = new Map(); out.set('', current); }
    current?.set(k[2].toLowerCase(), k[4].trim());
  }
  return out;
}

/** The section where an ini file records the defaults it got (setIniDefaults): `<section>.<key>=<value>` each. */
export const DEFAULTS_SECTION = 'OrthrosDefaults';
/** Two ini values alike: as numbers when both are (the engine writes 1.2 as "1.200000"), else as text without case. */
export function sameIniValue(a, b) {
  const x = String(a).trim(), y = String(b).trim(), number = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;
  if (number.test(x) && number.test(y)) return Math.abs(Number(x) - Number(y)) <= 1e-4 * Math.max(1, Math.abs(Number(y)));
  return x.toLowerCase() === y.toLowerCase();
}

/**
 * `text` with defaults ({ <section>: { <key>: <value> } }) set once: a key whose default the file has not got yet takes
 * it, and the file records it (DEFAULTS_SECTION, which the engine keeps as any section of its file); afterwards the
 * player's own choice stays. A default the manifest changes is set once more.
 * `unchosen` ({ <section>: { <key>: [<value>...] } }): for those keys, the values a file may hold that are not its
 * player's choice — the engine's own default, the old end of a range that grew —: a default not got yet replaces such a
 * value (or a missing key, or the default the file got before), any other value is the player's own and stays — the
 * default recorded all the same, the file not asked again until the manifest changes it.
 */
export function setIniDefaults(text, defaults, unchosen = {}) {
  const ini = readIni(text), got = ini.get(DEFAULTS_SECTION.toLowerCase()) ?? new Map(), set = {}, marks = {};
  const lower = (o) => new Map(Object.entries(o ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const free = lower(unchosen);
  for (const [section, keys] of Object.entries(defaults)) {
    const freeKeys = lower(free.get(section.toLowerCase()));
    for (const [key, value] of Object.entries(keys)) {
      const mark = `${section}.${key}`, before = got.get(mark.toLowerCase());
      if (before === String(value).trim()) continue;
      marks[mark] = value;
      const values = freeKeys.get(key.toLowerCase()), now = ini.get(section.toLowerCase())?.get(key.toLowerCase());
      if (values && now !== undefined && !(before !== undefined && sameIniValue(now, before)) && !values.some((v) => sameIniValue(now, v))) continue;
      (set[section] ??= {})[key] = value;
    }
  }
  return Object.keys(marks).length ? setIni(setIni(text, set), { [DEFAULTS_SECTION]: marks }) : text;
}
