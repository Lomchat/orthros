// The page of a Minecraft browser port (src/server/ports/minecraft.js, docs/browser-ports.md "Minecraft ports"),
// /ports/minecraft/<manifest>/: Minecraft: Java Edition in the browser, nothing to install, no game account. Under the
// frame every Orthros game has (/src/web/shell.js: the header — the mouse, the frame rate, full screen, back to the
// games — and the loading screen), the player sees the version's servers and their state, chooses a name — kept for
// them by Orthros while they keep it: nobody else can take it — and the client's version for the servers, then plays in
// a pinned third-party web client of the game's protocol, its own page in a frame (app/, with Orthros' patch:
// client-patch.js): its main menu, single player — the account's private worlds on the game's own server, a guest
// account's too where the version says so (src/server/ports/minecraft-worlds.js), else the client's own, worlds kept in
// this browser — and the version's servers in its multiplayer list, joined through Orthros' gateway. Nothing here names a
// server.
import { pickLang } from '../../web/lang.js';
import { createShell, lockKeys } from '../../web/shell.js';
import { escapeToGame } from '../../web/escape.js';
import { onAccountChange } from '../../web/account.js';
import { OWN_BUILD } from '../../shared/build-path.js';
import { pageStorage } from '../../web/storage-persist.js';
import { canvasGl, portEvents, portPerf } from '../../web/perf-page.js';

const STRINGS = {
  en: {
    subtitle: 'single player and the shared servers, in your browser — no game account needed',
    steps: { client: 'Loading the client', menu: 'Main menu' },
    tips: [
      'Your name stays yours while you keep it: nobody else can take it here, and your progress on the servers stays with it.',
      'Single player: your worlds are kept in this browser.',
      'Multiplayer: the shared servers are in the list, ready to join.',
      'Click in the game to give it the mouse; Esc releases it.',
      'Full screen (button above) gives the game the whole screen; hold Esc to leave it.',
    ],
    online: (n, v, p, max) => [bold(n), ` · online · ${v} · ${p} / ${max} players`], offline: (n) => [bold(n), ' · not running right now'], checking: 'Checking the servers…',
    playing: (names) => ` (${names.join(', ')})`, public: 'With the game itself (Java Edition): ',
    name: 'Your name', namePlaceholder: '3 to 16 letters, digits or _', version: 'Client version (servers)', latest: ' (latest)',
    play: 'Play', loadingClient: 'Loading the client…',
    errors: { name: 'A name is 3 to 16 letters (no accents), digits or _.', taken: 'This name is already another player\'s: choose another one.',
      reserved: 'This name is reserved for the Orthros account of the same name.', many: 'No more names can be taken right now.',
      guest: 'Your browser refused the cookie that keeps your name.', signin: 'This game is for Orthros accounts: sign in first.', wait: 'Too many tries: wait a minute.' },
    capture: 'Click in the game to give it the mouse · Esc goes to the game (in full screen, twice releases the mouse)',
    soloWorlds: 'Single player: signed in, your worlds run on the game\'s own server and stay with your Orthros account; without an account, in this browser.',
    soloGuests: 'Single player: your worlds run on the game\'s own server and stay with your Orthros account, even a guest one.',
    soloSigned: 'Single player: signed in, your worlds run on the game\'s own server and stay with your Orthros account.',
    ctrlW: 'Out of full screen, Ctrl+W closes the tab: go full screen (⛶ above), or double-tap Walk Forwards to sprint.',
    client: 'Client', clientNote: 'a web client of the game\'s protocol, MIT licence', notInstalled: 'The client is not installed on this server yet.', failed: 'The game could not start: ',
  },
  fr: {
    subtitle: 'le solo et les serveurs partagés, dans ton navigateur — sans compte de jeu',
    steps: { client: 'Chargement du client', menu: 'Menu principal' },
    tips: [
      'Ton pseudo reste à toi tant que tu le gardes : personne d’autre ne peut le prendre ici, et ta progression sur les serveurs lui reste attachée.',
      'Solo : tes mondes sont gardés dans ce navigateur.',
      'Multijoueur : les serveurs partagés sont dans la liste, prêts à rejoindre.',
      'Clique dans le jeu pour lui donner la souris ; Échap la libère.',
      'Le plein écran (bouton en haut) donne tout l’écran au jeu ; maintiens Échap pour en sortir.',
    ],
    online: (n, v, p, max) => [bold(n), ` · en ligne · ${v} · ${p} / ${max} joueurs`], offline: (n) => [bold(n), ' · ne tourne pas en ce moment'], checking: 'Vérification des serveurs…',
    playing: (names) => ` (${names.join(', ')})`, public: 'Avec le vrai jeu (Java Edition) : ',
    name: 'Ton pseudo', namePlaceholder: '3 à 16 lettres, chiffres ou _', version: 'Version du client (serveurs)', latest: ' (la plus récente)',
    play: 'Jouer', loadingClient: 'Chargement du client…',
    errors: { name: 'Un pseudo fait 3 à 16 lettres (sans accent), chiffres ou _.', taken: 'Ce pseudo est déjà celui d’un autre joueur : choisis-en un autre.',
      reserved: 'Ce pseudo est réservé au compte Orthros du même nom.', many: 'Plus aucun pseudo ne peut être pris pour l’instant.',
      guest: 'Ton navigateur a refusé le cookie qui garde ton pseudo.', signin: 'Ce jeu est réservé aux comptes Orthros : connecte-toi d’abord.', wait: 'Trop d’essais : attends une minute.' },
    capture: 'Clique dans le jeu pour lui donner la souris · Échap va au jeu (en plein écran, deux fois libère la souris)',
    soloWorlds: 'Solo : connecté, tes mondes tournent sur le vrai serveur du jeu et restent avec ton compte Orthros ; sans compte, dans ce navigateur.',
    soloGuests: 'Solo : tes mondes tournent sur le vrai serveur du jeu et restent avec ton compte Orthros, même invité.',
    soloSigned: 'Solo : connecté, tes mondes tournent sur le vrai serveur du jeu et restent avec ton compte Orthros.',
    ctrlW: 'Hors plein écran, Ctrl+W ferme l’onglet : passe en plein écran (⛶ en haut), ou appuie deux fois sur Avancer pour sprinter.',
    client: 'Client', clientNote: 'un client web du protocole du jeu, licence MIT', notInstalled: 'Le client n’est pas encore installé sur ce serveur.', failed: 'Le jeu n’a pas pu démarrer : ',
  },
};
const lang = pickLang(), S = STRINGS[lang] ?? STRINGS.en;
const id = decodeURIComponent(location.pathname.split('/')[3]);
const api = `/api/minecraft/${encodeURIComponent(id)}`;
const frame = document.getElementById('game');
const NAME = /^[A-Za-z0-9_]{3,16}$/;
const session = window.portSession = { state: 'loading', name: null, version: null };
const stored = (k) => { try { return localStorage.getItem(`orthros.minecraft.${k}.${id}`); } catch { return null; } };
const store = (k, v) => { try { localStorage.setItem(`orthros.minecraft.${k}.${id}`, v); } catch { /* optional */ } };
function h(tag, attrs = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), attrs);
  for (const k of kids.flat()) if (k != null) el.append(k);
  return el;
}
function bold(text) { return h('b', { textContent: text }); }
let shell = null, man = null, mine = null;

/** The servers' state on the loading screen: each online with its version and players, or not running. */
async function showStatus(box) {
  box.replaceChildren(h('div', { className: 'server' }, h('span', { className: 'dot' }), S.checking));
  let servers = [];
  try { servers = (await (await fetch(`${api}/status`, { cache: 'no-store' })).json()).servers ?? []; } catch { /* offline */ }
  // (each server, and its address for the game itself when it has one: what a player with the real game types)
  box.replaceChildren(...servers.flatMap((s) => [h('div', { className: `server ${s.online ? 'on' : 'off'}` }, h('span', { className: 'dot' }),
    ...(s.online ? [...S.online(s.name, s.version || '?', s.players.online, s.players.max), s.players.names.length ? S.playing(s.players.names) : ''] : S.offline(s.name))),
  ...(s.public ? [h('div', { className: 'public' }, S.public, h('code', { textContent: s.public }))] : [])]));
}

/** The loading screen's choices: the name, the client's version for the servers, Play; the client's credit. */
function render(available) {
  const box = shell.choices; box.replaceChildren();
  const servers = h('div', { className: 'servers' }); box.append(servers); showStatus(servers);
  const versions = man.minecraft.clientVersions;
  const account = shell.account?.guest ? undefined : shell.account?.username; // (a guest account, D173: no name of its own)
  // (the player's name: the one Orthros keeps for them, else this browser's last, else their account's)
  const input = h('input', { id: 'mcName', type: 'text', maxLength: 16, autocomplete: 'nickname', spellcheck: false, placeholder: S.namePlaceholder,
    value: mine ?? stored('name') ?? (NAME.test(account ?? '') ? account : '') });
  const select = h('select', { id: 'mcVersion' }, versions.map((v, i) => h('option', { value: v, textContent: v + (i === 0 ? S.latest : '') })));
  // (the version a player chose among the older ones is kept; the newest is not: a newer one first in the manifest — a new
  // release of the game the client speaks — reaches every player who had kept the default)
  const chosen = stored('clientVersion');
  select.value = versions.includes(chosen) ? chosen : versions[0];
  const error = h('div', { className: 'error', role: 'alert' });
  const field = h('div', { className: 'field' }, h('label', { htmlFor: 'mcName', textContent: S.name }), input,
    h('label', { htmlFor: 'mcVersion', textContent: S.version }), select);
  const play = h('button', { type: 'button', id: 'play', className: 'primary', textContent: S.play, disabled: !available });
  const go = () => enter(input.value.trim(), select.value, error, [input, select, play]);
  play.onclick = go;
  input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  box.append(field, error, h('div', { className: 'acts' }, play),
    h('p', { className: 'note' }, `${S.client} `, h('a', { href: 'https://github.com/zardoy/minecraft-web-client', target: '_blank', rel: 'noopener', textContent: 'minecraft-web-client' }), ` · ${S.clientNote}.`));
  (input.value ? play : input).focus();
}

/**
 * The files the client's page loads first (its scripts, styles and font: 640 KB, 8 s at 85 KB/s), brought into the
 * browser's cache while the player reads this page and chooses a name, then the code a join loads before its world shows
 * (the game, the world's renderer, the interface, the mesher: the client build's join-files.json, ~1.2 MB): the frame
 * asks for them by the same addresses. The page's files all at once; the join's two at a time once those are in, and
 * none started once Play is pressed — the frame's own files go first then (the client brings the rest ahead itself on an
 * idle title screen: its slowLinkStartup.ts).
 */
async function bringAhead() {
  if (navigator.connection?.saveData) return;
  const base = new URL(`app/${encodeURIComponent(man.minecraft.engine)}/`, location.href);
  const fetchAhead = (file) => new Promise((resolve) => {
    const link = h('link', { rel: 'prefetch', href: new URL(file, base).href });
    link.onload = link.onerror = resolve;
    document.head.append(link);
  });
  try {
    let files = Array.isArray(man.minecraft.preload) ? man.minecraft.preload : null;
    if (!files) {
      const html = await (await fetch(new URL('index.html', base), { priority: 'low' })).text();
      files = [...html.matchAll(/(?:src|href)="(?:\.\/)?(static\/[^"]+\.(?:js|css|ttf|woff2))"/g)].map(([, file]) => file);
    }
    await Promise.all(files.map(fetchAhead));
    const join = Array.isArray(man.minecraft.joinPreload) ? [...man.minecraft.joinPreload] : [];
    const next = async () => { while (join.length && session.state !== 'running') await fetchAhead(join.shift()); };
    await Promise.all([next(), next()]);
  } catch { /* the frame loads them */ }
}

/** The name taken (or kept), then the client in the frame, on its main menu, with that name. */
async function enter(name, version, error, controls) {
  if (session.state !== 'ready') return;
  error.textContent = '';
  if (!NAME.test(name)) { error.textContent = S.errors.name; return; }
  session.state = 'starting'; controls.forEach((c) => { c.disabled = true; });
  try {
    const r = await fetch(`${api}/name`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    const out = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (out.error) throw Object.assign(new Error(S.errors[out.error] ?? out.error), { shown: true });
  } catch (e) {
    session.state = 'ready'; controls.forEach((c) => { c.disabled = false; }); error.textContent = e.shown ? e.message : S.failed + e.message; return;
  }
  store('name', name); store('clientVersion', version === man.minecraft.clientVersions[0] ? '' : version);
  session.name = name; session.version = version;
  shell.showProgress(true); shell.step('client', 'active'); shell.progress(10, S.loadingClient);
  // (the client's page, under its release — app/<release>/: its files' addresses new with each release —: the name it
  // plays with, the version for the servers of its list — client-patch.js —, Orthros' patch from this page's build)
  frame.src = `app/${encodeURIComponent(man.minecraft.engine)}/index.html?${new URLSearchParams({ username: name, mcVersion: version, ...(OWN_BUILD ? { b: OWN_BUILD } : {}) })}`;
  frame.hidden = false;
  shell.setSave({ state: 'server' });
  session.state = 'running';
}

// The client's own full screen (F11, its Auto Fullscreen; client-patch.js routes its requestFullscreen, exitFullscreen,
// fullscreenElement and keyboard lock here): this page's, as the header's ⛶ — Chrome locks the keyboard (Ctrl+W, Ctrl+T,
// Esc to the game) only for the top page, never for a frame's own full screen.
window.orthrosFullscreen = {
  enter: async () => { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); await lockKeys(); },
  exit: () => document.exitFullscreen(),
  active: () => !!document.fullscreenElement,
  lock: () => lockKeys(),
  unlock: () => navigator.keyboard?.unlock?.(),
};
// Another account in the header's Account window while the client runs (signed in, a guest account named, signed out): told
// to the client, whose private worlds are that one's (src-patches: its orthrosWorlds.ts, SingleplayerProvider.tsx).
onAccountChange(() => { try { frame.contentWindow?.dispatchEvent(new frame.contentWindow.Event('orthros-account')); } catch { /* not the client's page */ } });
// The title screen's Quit Game (src-patches: the client's MainMenu.tsx, titleScreen.ts): back to the game list, as the
// game quits at once — on its title screen nothing is in play.
window.orthrosQuit = () => shell?.quit({ ask: false });
// The browser's storage of this page's origin (storage-persist.js, as every Orthros game's): asked to be persistent by the
// client when a world kept in this browser opens (src-patches: the client's localWorldSession.ts) — its worlds are
// never evicted when the disk runs short.
const storage = window.orthrosStorage = pageStorage();
// (the client follows its full screen by fullscreenchange on its own document)
document.addEventListener('fullscreenchange', () => {
  try { frame.contentDocument?.documentElement?.dispatchEvent(new frame.contentWindow.Event('fullscreenchange', { bubbles: true })); } catch { /* not the client's page */ }
});

// Out of full screen the browser keeps its shortcuts: Ctrl is the game's sprint, and Ctrl+W — W the forward key on a
// QWERTY or QWERTZ keyboard — closes the tab (the shell asks first). Said once, the first time Ctrl is held in the game
// out of full screen on such a keyboard (an AZERTY's forward key, Z, makes no shortcut).
const CTRL_HINT = 'orthros.minecraft.ctrlHint';
let ctrlHintChecked = false;
async function ctrlHint(e, doc) {
  if (ctrlHintChecked || e.repeat || !/^Control(Left|Right)$/.test(e.code) || document.fullscreenElement || !doc.pointerLockElement) return;
  ctrlHintChecked = true;
  try { if (localStorage.getItem(CTRL_HINT)) return; } catch { /* no storage: said this time */ }
  let forward;
  try { forward = (await navigator.keyboard?.getLayoutMap?.())?.get('KeyW'); } catch { /* unknown layout */ }
  if (forward && forward !== 'w') return;
  shell.toast(S.ctrlW, 9000);
  try { localStorage.setItem(CTRL_HINT, '1'); } catch { /* optional */ }
}

// ---------------------------------------------------------------- what the server learns of a session (/api/telemetry)
// The passive record every game keeps (perf-page.js: frame times, the machine, its graphics card), and what the client
// counts of its play (src-patches: its playStats.ts — the network's and the server's pace, blocks that came back, the
// page's stalls), every 2 minutes and at the end. No name, place nor text.
const telemetry = portEvents({ port: 'minecraft', state: () => session.state, storage, max: 160 });
let perfRecord = null, playTimer = 0;
const played = () => { try { return frame.contentWindow?.orthrosPlayStats ?? null; } catch { return null; } };
function reportPlay() {
  const stats = played(); if (!stats) return;
  const kind = stats.phase(), counts = stats.take();
  if (counts.joins || counts.tick || counts.breaks.n) telemetry.report('play', { engine: man?.minecraft.engine, kind, ...counts });
}
function measure(win) {
  if (perfRecord) return;
  perfRecord = portPerf({ runtime: 'minecraft', win, storage, game: id, session: telemetry.session, version: man?.minecraft.engine ?? null, callbacks: true,
    phase: () => played()?.phase() ?? 'menu', draws: () => played()?.frames ?? 0, gl: () => canvasGl(win.document.getElementById('viewer-canvas')) });
  playTimer = setInterval(reportPlay, 120000);
  addEventListener('pagehide', () => { clearInterval(playTimer); reportPlay(); perfRecord.end(); }, { capture: true });
}

/** The client's page loaded: Orthros' keys and Escape rule in it, the mouse and the frames it shows followed. */
frame.addEventListener('load', () => {
  if (session.state !== 'running') return;
  const win = frame.contentWindow, doc = frame.contentDocument;
  // (the client opens its pause screen itself when the browser frees the mouse: no Escape sent to it then)
  try { shell.watchKeys(doc); escapeToGame(win, { freedOpensMenu: true }); } catch { /* not the client's page */ }
  doc?.addEventListener('keydown', (e) => { ctrlHint(e, doc); }, true);
  doc?.addEventListener('pointerlockchange', () => shell.setMouse(!!doc.pointerLockElement));
  shell.step('client', 'done'); shell.step('menu', 'active'); shell.progress(70);
  // (the client shows its own loading, then its main menu)
  setTimeout(() => { shell.step('menu', 'done'); shell.hideLoader(); shell.running = true; shell.setMouse(false); frame.focus(); }, 800);
  // (the frame rate: the client's animation frames, a sample every half second)
  const samples = []; let count = 0, max = 0, last = 0, since = performance.now();
  const tick = (t) => {
    if (last) { count++; max = Math.max(max, t - last); } last = t;
    if (t - since >= 500) { samples.push({ fps: count * 1000 / (t - since), max, p99: max }); if (samples.length > 120) samples.shift(); count = 0; max = 0; since = t; shell.setFps(samples, document.hidden ? 'paused' : 'running'); }
    win.requestAnimationFrame(tick);
  };
  win.requestAnimationFrame(tick);
  measure(win);
});

try {
  const [mr, lr] = await Promise.all([fetch(`/api/manifest/${encodeURIComponent(id)}`), fetch('/api/manifests')]);
  if (!mr.ok || !lr.ok) throw new Error('version');
  man = await mr.json();
  const entry = (await lr.json()).find((m) => m.name === id);
  const loadName = async () => { try { const r = await fetch(`${api}/name`, { cache: 'no-store' }); mine = r.ok ? (await r.json()).name ?? null : null; } catch { mine = null; } };
  await loadName();
  shell = createShell({
    title: man.name, version: man.version, cover: `/api/cover/${encodeURIComponent(id)}${man.coverV ? `?v=${man.coverV}` : ''}`, subtitle: S.subtitle,
    // (a version with private worlds: single player on the game's own server for a signed-in player, or any account)
    steps: Object.entries(S.steps).map(([k, label]) => ({ k, label })), tips: man.minecraft.worlds ? S.tips.map((tip, i) => (i === 1 ? (man.minecraft.worlds.guest ? S.soloGuests : man.minecraft.worlds.browserWorlds === false ? S.soloSigned : S.soloWorlds) : tip)) : S.tips,
    onMouse: () => { frame.focus(); shell.toast(S.capture, 4000); },
    // (signed in now: the name the account keeps)
    onSignedIn: async () => { if (session.state === 'ready') { await loadName(); render(!!entry?.available); } },
    saves: () => null,
    // (a server's game goes on in a hidden tab: the tab kept in the foreground)
    working: () => session.state === 'running',
  });
  shell.showProgress(false);
  await shell.ready;
  session.state = entry?.available ? 'ready' : 'missing';
  render(!!entry?.available);
  if (entry?.available) bringAhead(); else shell.phase(S.notInstalled, true);
} catch (e) { if (shell) shell.phase(S.failed + e.message, true); else document.body.textContent = S.failed + e.message; }
