// The page of a Minecraft browser port (src/server/ports/minecraft.js, docs/browser-ports.md "Minecraft ports"),
// /ports/minecraft/<manifest>/: a Minecraft: Java Edition server players join from their browser. Under the frame every
// Orthros game has (/src/web/shell.js: the header — the mouse, the frame rate, full screen, back to the games — and the
// loading screen), the player sees the server's state, chooses a name (kept for them by Orthros: nobody else can log
// in with it) and the client's version, then plays in a pinned third-party web client of the game's protocol, its own
// page in a frame (app/), which joins the server through Orthros' gateway (its proxy: /api/vm/net). The world and the players'
// progress are the server's: nothing is saved by the page. Nothing here names a server.
import { pickLang } from '../../web/lang.js';
import { createShell } from '../../web/shell.js';
import { escapeToGame } from '../../web/escape.js';

const STRINGS = {
  en: {
    subtitle: 'a shared world, in your browser — no game account needed',
    steps: { client: 'Loading the client', server: 'Joining the server' },
    tips: [
      'Your name is yours on this server: nobody else can log in with it, and your progress stays with it.',
      'Click in the game to give it the mouse; Esc releases it.',
      'Full screen (button above) gives the game the whole screen; hold Esc to leave it.',
      'The newest client version shows the most of the server\'s blocks and items as they are.',
    ],
    online: (v, n, max) => [`Server online · `, bold(v), ` · ${n} / ${max} players`], offline: 'The server is not running right now.', checking: 'Checking the server…',
    playing: (names) => ` (${names.join(', ')})`,
    name: 'Your name', namePlaceholder: '3 to 16 letters, digits or _', yours: 'Your names', version: 'Client version', latest: ' (latest)',
    play: 'Play', joining: 'Joining the server…', loadingClient: 'Loading the client…',
    errors: { name: 'A name is 3 to 16 letters (no accents), digits or _.', taken: 'This name is already someone else\'s: choose another one.',
      reserved: 'This name is reserved for an Orthros account of the same name.', many: 'You have 3 names on this server already: play with one of them.',
      guest: 'Your browser refused the cookie that keeps your name.', signin: 'This server is for Orthros accounts: sign in first.', wait: 'Too many tries: wait a minute.' },
    capture: 'Click in the game to give it the mouse · Esc goes to the game (in full screen, twice releases the mouse)',
    client: 'Client', clientNote: 'a web client of the game\'s protocol, MIT licence', notInstalled: 'The client is not installed on this server yet.', failed: 'The game could not start: ',
  },
  fr: {
    subtitle: 'un monde partagé, dans ton navigateur — sans compte de jeu',
    steps: { client: 'Chargement du client', server: 'Connexion au serveur' },
    tips: [
      'Ton pseudo est à toi sur ce serveur : personne d’autre ne peut se connecter avec, et ta progression lui reste attachée.',
      'Clique dans le jeu pour lui donner la souris ; Échap la libère.',
      'Le plein écran (bouton en haut) donne tout l’écran au jeu ; maintiens Échap pour en sortir.',
      'La version du client la plus récente affiche le plus fidèlement les blocs et objets du serveur.',
    ],
    online: (v, n, max) => ['Serveur en ligne · ', bold(v), ` · ${n} / ${max} joueurs`], offline: 'Le serveur ne tourne pas en ce moment.', checking: 'Vérification du serveur…',
    playing: (names) => ` (${names.join(', ')})`,
    name: 'Ton pseudo', namePlaceholder: '3 à 16 lettres, chiffres ou _', yours: 'Tes pseudos', version: 'Version du client', latest: ' (la plus récente)',
    play: 'Jouer', joining: 'Connexion au serveur…', loadingClient: 'Chargement du client…',
    errors: { name: 'Un pseudo fait 3 à 16 lettres (sans accent), chiffres ou _.', taken: 'Ce pseudo est déjà pris par quelqu’un d’autre : choisis-en un autre.',
      reserved: 'Ce pseudo est réservé au compte Orthros du même nom.', many: 'Tu as déjà 3 pseudos sur ce serveur : joue avec l’un d’eux.',
      guest: 'Ton navigateur a refusé le cookie qui garde ton pseudo.', signin: 'Ce serveur est réservé aux comptes Orthros : connecte-toi d’abord.', wait: 'Trop d’essais : attends une minute.' },
    capture: 'Clique dans le jeu pour lui donner la souris · Échap va au jeu (en plein écran, deux fois libère la souris)',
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
let shell = null, man = null, mine = [];

/** The server's state on the loading screen: online with its version and players, or not running. */
async function showStatus(el) {
  el.className = 'server'; el.replaceChildren(h('span', { className: 'dot' }), S.checking);
  let s = { online: false };
  try { s = await (await fetch(`${api}/status`, { cache: 'no-store' })).json(); } catch { /* offline */ }
  el.className = `server ${s.online ? 'on' : 'off'}`;
  el.replaceChildren(h('span', { className: 'dot' }), ...(s.online ? [...S.online(s.version || '?', s.players.online, s.players.max), s.players.names.length ? S.playing(s.players.names) : ''] : [S.offline]));
}

/** The loading screen's choices: the name, the client's version, Play; the client's credit. */
function render(available) {
  const box = shell.choices; box.replaceChildren();
  const server = h('div', { className: 'server' }); box.append(server); showStatus(server);
  const versions = man.minecraft.clientVersions;
  const account = shell.account?.username;
  const input = h('input', { id: 'mcName', type: 'text', maxLength: 16, autocomplete: 'nickname', spellcheck: false, placeholder: S.namePlaceholder,
    value: stored('name') ?? mine[0] ?? (NAME.test(account ?? '') ? account : '') });
  const select = h('select', { id: 'mcVersion' }, versions.map((v, i) => h('option', { value: v, textContent: v + (i === 0 ? S.latest : '') })));
  select.value = versions.includes(stored('version')) ? stored('version') : versions[0];
  const error = h('div', { className: 'error', role: 'alert' });
  const field = h('div', { className: 'field' }, h('label', { htmlFor: 'mcName', textContent: S.name }), input);
  if (mine.length > 1) field.append(h('span'), h('div', { className: 'mine', title: S.yours }, mine.map((n) => h('button', { type: 'button', textContent: n, onclick: () => { input.value = n; input.focus(); } }))));
  field.append(h('label', { htmlFor: 'mcVersion', textContent: S.version }), select);
  const play = h('button', { type: 'button', id: 'play', className: 'primary', textContent: S.play, disabled: !available });
  const go = () => enter(input.value.trim(), select.value, error, [input, select, play]);
  play.onclick = go;
  input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  box.append(field, error, h('div', { className: 'acts' }, play),
    h('p', { className: 'note' }, `${S.client} `, h('a', { href: 'https://github.com/zardoy/minecraft-web-client', target: '_blank', rel: 'noopener', textContent: 'minecraft-web-client' }), ` · ${S.clientNote}.`));
  (input.value ? play : input).focus();
}

/** The name taken (or kept), then the client in the frame, joining the server with it. */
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
  store('name', name); store('version', version);
  session.name = name; session.version = version;
  shell.showProgress(true); shell.step('client', 'active'); shell.progress(10, S.loadingClient);
  // (the server: this version, through this site — the client's proxy is Orthros' gateway, which knows the version's
  // server; a port named — not the game's usual one —: the client asks no outside DNS service for the name's record)
  frame.src = `app/index.html?${new URLSearchParams({ ip: `${id}:443`, proxy: location.origin, version, username: name, autoConnect: 'true', lockConnect: 'true' })}`;
  frame.hidden = false;
  shell.setSave({ state: 'server' });
  session.state = 'running';
}

/** The client's page loaded: Orthros' keys and Escape rule in it, the mouse and the frames it shows followed. */
frame.addEventListener('load', () => {
  if (session.state !== 'running') return;
  const win = frame.contentWindow, doc = frame.contentDocument;
  try { shell.watchKeys(doc); escapeToGame(win); } catch { /* not the client's page */ }
  doc?.addEventListener('pointerlockchange', () => shell.setMouse(!!doc.pointerLockElement));
  shell.step('client', 'done'); shell.step('server', 'active'); shell.progress(60, S.joining);
  // (the client shows its own connection's progress — and why it failed, if it did —: the loading screen goes)
  setTimeout(() => { shell.step('server', 'done'); shell.hideLoader(); shell.running = true; shell.setMouse(false); shell.toast(S.capture, 6000); frame.focus(); }, 800);
  // (the frame rate: the client's animation frames, a sample every half second)
  const samples = []; let count = 0, max = 0, last = 0, since = performance.now();
  const tick = (t) => {
    if (last) { count++; max = Math.max(max, t - last); } last = t;
    if (t - since >= 500) { samples.push({ fps: count * 1000 / (t - since), max, p99: max }); if (samples.length > 120) samples.shift(); count = 0; max = 0; since = t; shell.setFps(samples, document.hidden ? 'paused' : 'running'); }
    win.requestAnimationFrame(tick);
  };
  win.requestAnimationFrame(tick);
});

try {
  const [mr, lr, nr] = await Promise.all([fetch(`/api/manifest/${encodeURIComponent(id)}`), fetch('/api/manifests'), fetch(`${api}/name`, { cache: 'no-store' })]);
  if (!mr.ok || !lr.ok) throw new Error('version');
  man = await mr.json();
  const entry = (await lr.json()).find((m) => m.name === id);
  mine = nr.ok ? (await nr.json()).names ?? [] : [];
  shell = createShell({
    title: man.name, version: man.version, cover: `/api/cover/${encodeURIComponent(id)}${man.coverV ? `?v=${man.coverV}` : ''}`, subtitle: S.subtitle,
    steps: Object.entries(S.steps).map(([k, label]) => ({ k, label })), tips: S.tips,
    onMouse: () => { frame.focus(); shell.toast(S.capture, 4000); },
    onSignedIn: () => { if (session.state === 'ready') render(!!entry?.available); },
    saves: () => null,
    // (a server's game goes on in a hidden tab: the tab kept in the foreground)
    working: () => session.state === 'running',
  });
  shell.showProgress(false);
  await shell.ready;
  session.state = entry?.available ? 'ready' : 'missing';
  render(!!entry?.available);
  if (!entry?.available) shell.phase(S.notInstalled, true);
} catch (e) { if (shell) shell.phase(S.failed + e.message, true); else document.body.textContent = S.failed + e.message; }
