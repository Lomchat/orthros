// The page of an re3 browser port (src/server/ports/re3.js, docs/browser-ports.md "re3 ports"), /ports/re3/<manifest>/: the
// pinned engine release the manifest names (/engines/<release>/: an Emscripten ES module — SDL2 on WebGL 2, OpenAL on
// WebAudio, JSPI), the version's game files streamed into the game's folder with the release's own over them
// (../port-files.js: the game data every Orthros game reads — what the game reads first loaded before it starts, the
// rest as it goes, kept in the browser), and
// the files the engine writes there — saves, settings, its ini file — as the player's profile (profile.js), in
// IndexedDB under the installation's key and on the player's Orthros account (cloud-sync.js). A version with `mmo` has
// a shared world on the server besides (docs/mmo.md): the engine reaches it through Module.orthrosNet, the shared link
// (../../web/mmo-link.js) and what the engine asks of the page (who plays, a sign-in, its test hooks).
// Around the game, the frame every Orthros game has (/src/web/shell.js): the header (the mouse, the saves, the
// frame rate, full screen, back to the games), the loading screen, the game filling the rest of the window. It never
// loads the Win32 runtime, and nothing here names a game.
import { pickLang } from '../../web/lang.js';
import { createShell, lockKeys } from '../../web/shell.js';
import { escapeToGame } from '../../web/escape.js';
import { canvasGl, portDataSummary, portEvents, portPerf } from '../../web/perf-page.js';
import { pageStorage } from '../../web/storage-persist.js';
import { CloudSave } from '../../web/cloud-sync.js';
import { onAccountChange, accountState } from '../../web/account.js';
import { createMmoLink, LINK } from '../../web/mmo-link.js';
import { openStorage, readStorage, writeStorage } from '../goldsrc/storage.js';
import { openPortProfile } from '../port-profile.js';
import { profileKeeper, watchEngineWrites } from '../profile-keeper.js';
import { cloudProfile } from '../../vfs/profile-share.js';
import { treeFiles } from '../../vfs/game-tree.js';
import { engineUrls, openPortData, mountPortFiles } from '../port-files.js';
import { profileSnapshot, restoreProfile, setProfileIni, languageIni, envPreRun, toCloud } from './profile.js';
import { setIniDefaults } from '../../shared/ini.js';
import { SeedWatch, toBase64, fromBase64, seedPathOk } from '../../shared/profile-seed.js';
import { keyboardLayout } from '../../web/keyboard-layout.js';

const STRINGS = {
  en: {
    subtitle: 'its original files, on a recompiled engine in your browser',
    failed: 'The game could not start: ', isolated: 'This page must be served with the browser isolation headers',
    noJspi: 'this browser cannot run the engine (WebAssembly JSPI): use a recent Chrome', noModule: 'the installed engine has no module to load',
    init: 'Starting the engine…', files: (pct) => `Loading the files · ${pct} %`, account: 'Checking your account\'s saves…',
    starting: 'Starting the game…', running: 'Game started. Click in the game to play.',
    steps: { engine: 'Starting the engine', files: 'Downloading the game files', game: 'Starting the game' },
    capture: 'Click the game to capture the mouse · Esc goes to the game (in full screen, twice releases the mouse) · ⛶ for full screen',
    released: 'Mouse released · click the game to capture it again',
    tips: [
      'The first launch downloads the game files into this browser: the next ones start from its own copy, much faster.',
      'Full screen (button above) gives the game the whole screen; hold Esc to leave it.',
      'In the game, a click captures the mouse; Esc releases it.',
      'Signed in to Orthros, your saves and settings follow you from one browser to another.',
      'The game runs entirely in your browser, from its original files: nothing is installed.',
    ],
    saveFailed: 'Saving in the browser failed. Keep this page open to retry.',
    restart: 'Restart the game', back: 'Back to the games', ended: 'The game has ended.',
    lateTitle: 'A save on your account', lateText: (t) => `Your account already has a save of ${t}, different from this browser's. Restart with your account's save, or send this browser's one over it (the account's stays in its history)?`,
    lateAccount: 'Restart with the account\'s save', lateDevice: 'Keep this browser\'s save',
    modes: { story: 'Story', free: 'Free mode', solo: 'Play' },
    modeNotes: { story: 'The game from its beginning, its saves at the safe houses.', free: 'The game completed at 100 %: the whole city open, every property bought, everything unlocked. Save from the pause menu, anywhere.' },
    worldLost: 'Multiplayer: connection to the world lost, reconnecting…', worldBack: 'Multiplayer: connected to the world again',
    worldSignIn: 'Multiplayer needs an Orthros account: sign in from the games\' page, then come back',
  },
  fr: {
    subtitle: 'ses fichiers d’origine, sur un moteur recompilé dans ton navigateur',
    failed: 'Le jeu n’a pas pu démarrer : ', isolated: 'Cette page doit être servie avec les en-têtes d’isolation du navigateur',
    noJspi: 'ce navigateur ne peut pas faire tourner le moteur (WebAssembly JSPI) : utilise un Chrome récent', noModule: 'le moteur installé n’a pas de module à charger',
    init: 'Démarrage du moteur…', files: (pct) => `Chargement des fichiers · ${pct} %`, account: 'Vérification des sauvegardes de ton compte…',
    starting: 'Lancement du jeu…', running: 'Partie lancée. Clique dans le jeu pour jouer.',
    steps: { engine: 'Démarrage du moteur', files: 'Téléchargement des fichiers du jeu', game: 'Lancement du jeu' },
    capture: 'Clique dans le jeu pour capturer la souris · Échap va au jeu (en plein écran, deux fois libère la souris) · ⛶ pour le plein écran',
    released: 'Souris libérée · clique dans le jeu pour la capturer de nouveau',
    tips: [
      'Le premier lancement télécharge les fichiers du jeu dans ce navigateur : les suivants partent de sa copie, bien plus vite.',
      'Le plein écran (bouton en haut) donne tout l’écran au jeu ; maintiens Échap pour en sortir.',
      'En jeu, un clic capture la souris ; Échap la libère.',
      'Connecté à Orthros, tes sauvegardes et tes réglages te suivent d’un navigateur à l’autre.',
      'Le jeu tourne entièrement dans ton navigateur, depuis ses fichiers d’origine : rien n’est installé.',
    ],
    saveFailed: 'La sauvegarde navigateur a échoué. Garde cette page ouverte pour réessayer.',
    restart: 'Relancer le jeu', back: 'Revenir aux jeux', ended: 'Le jeu s’est terminé.',
    lateTitle: 'Une sauvegarde sur ton compte', lateText: (t) => `Ton compte a déjà une sauvegarde de ${t}, différente de celle de ce navigateur. Relancer avec celle du compte, ou envoyer celle de ce navigateur par-dessus (celle du compte reste dans son historique) ?`,
    lateAccount: 'Relancer avec celle du compte', lateDevice: 'Garder celle de ce navigateur',
    modes: { story: 'Histoire', free: 'Mode libre', solo: 'Jouer' },
    modeNotes: { story: 'Le jeu depuis son début, ses sauvegardes dans les planques.', free: 'Le jeu fini à 100 % : toute la ville ouverte, toutes les propriétés achetées, tout débloqué. Sauvegarde depuis le menu pause, n’importe où.' },
    worldLost: 'Multijoueur : connexion au monde perdue, reconnexion…', worldBack: 'Multijoueur : de nouveau connecté au monde',
    worldSignIn: 'Le multijoueur demande un compte Orthros : connecte-toi depuis la page des jeux, puis reviens',
  },
};
const lang = pickLang(), S = STRINGS[lang] ?? STRINGS.en;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
/** The game's folder in the engine's file system: its files mounted there, its working directory. */
const ROOT = '/game';
const logs = [], session = { state: 'loading', logs, engine: null, config: null };
window.portSession = session;
let shell = null, cloud = null;
// Async asset loading outlives the original click. Resume the engine's audio on the next user gesture.
const audioContexts = new Set(), NativeAudioContext = globalThis.AudioContext;
if (NativeAudioContext) globalThis.AudioContext = class extends NativeAudioContext {
  constructor(...args) { super(...args); audioContexts.add(this); }
};
// (the engine's output measured: its level the last seconds, for the "sound blocked" hint and the session's report)
const audioMeter = { peak: 0, heard: 0 };
const NativeConnect = AudioNode.prototype.connect;
AudioNode.prototype.connect = function (target, ...rest) {
  if (target instanceof AudioDestinationNode && !target.context.__meter) {
    const meter = target.context.__meter = target.context.createAnalyser(); meter.fftSize = 1024;
    NativeConnect.call(this, meter);
  } else if (target instanceof AudioDestinationNode) NativeConnect.call(this, target.context.__meter);
  return NativeConnect.call(this, target, ...rest);
};
setInterval(() => {
  const buf = new Float32Array(1024); let peak = 0;
  for (const context of audioContexts) { if (!context.__meter) continue; context.__meter.getFloatTimeDomainData(buf); for (const v of buf) peak = Math.max(peak, Math.abs(v)); }
  audioMeter.peak = Math.max(audioMeter.peak * 0.9, peak); if (peak > 0.01) audioMeter.heard = performance.now();
}, 250);
const audioState = () => ({ contexts: [...audioContexts].map((c) => c.state), heard: audioMeter.heard ? Math.round((performance.now() - audioMeter.heard) / 1000) : null });
const resumeAudio = () => {
  for (const context of audioContexts) if (context.state !== 'running' && context.state !== 'closed') context.resume().then(() => soundHint(), log);
  soundHint();
};
document.addEventListener('pointerdown', resumeAudio, { capture: true });
document.addEventListener('keydown', resumeAudio, { capture: true });
// (the browser keeps the sound off until the page is used: told, with a button, while it is)
function soundHint() {
  const blocked = session.state === 'running' && [...audioContexts].some((c) => c.state === 'suspended');
  shell?.sound.classList.toggle('hidden', !blocked);
}
setInterval(soundHint, 1000);
let engine, FS = null, db, profileDb, keeper = null, cloudTimer, stopped = false, profileReady = false, finalSave = null, reloadWhenSaved = false;
/** The nodes of the mounted game files: never part of the profile. */
let gameNodes = new Set();
function log(line) { logs.push(String(line)); if (logs.length > 500) logs.shift(); shell?.log(String(line)); }
/** The engine's normal ways out: Emscripten's exit (ExitStatus) and the unwinding of its main loop. */
const isExit = (e) => e === 'unwind' || e?.name === 'ExitStatus';
window.addEventListener('error', (event) => {
  if (isExit(event.error) || (stopped && event.error === Infinity)) { event.preventDefault(); return; }
  log(`Page error: ${event.message}`); report('error', { message: String(event.message).slice(0, 300), where: 'page' });
});
window.addEventListener('unhandledrejection', (event) => {
  if (isExit(event.reason)) { event.preventDefault(); return; } // (the engine's glue rethrows its exit: the game ended)
  log(`Unhandled: ${event.reason?.message ?? event.reason}`); report('error', { message: String(event.reason?.message ?? event.reason).slice(0, 300), where: 'promise' });
});

// ---------------------------------------------------------------- what the server learns of a session (/api/telemetry)
// (its start, its errors with the end of the engine's log, its end with its length and frame rate; a few a session)
/** the passive session record (perf-page.js: every 2 min of play and at the end, docs/real-machine-bench.md) */
let perfRecord = null;
/** the browser's storage of the game data: persistent asked at the start, its state in the telemetry (storage-persist.js) */
const storage = pageStorage();
const telemetry = portEvents({ port: 're3', state: () => session.state, storage, bench: params.get('benchrun') });
const report = (event, data) => telemetry.report(event, data);

// ---------------------------------------------------------------- the loading screen and passing messages
const toast = (text, ms = 5000) => shell?.toast(text, ms);
/** A status line: in the loading screen while it shows, then as a passing message over the game. */
const status = (text, error = false) => shell?.phase(text, error);
/** The start's steps (engine, files, game), each weighing its usual share of the wait; never going back. */
const progress = { weights: { engine: 0.2, files: 0.6, game: 0.2 }, parts: {} };
function step(k, state, value = '', fraction = undefined) {
  shell.step(k, state, value);
  progress.parts[k] = state === 'skip' ? null : fraction ?? (state === 'done' ? 1 : progress.parts[k] ?? 0);
  let weight = 0, done = 0;
  for (const [key, f] of Object.entries(progress.parts)) if (f !== null) { weight += progress.weights[key]; done += progress.weights[key] * f; }
  shell.progress(weight ? done / weight * 100 : 0);
}
function hideLoader() {
  if (!shell || shell.loader.classList.contains('hidden')) return;
  step('game', 'done');
  shell.hideLoader();
  gameData?.mark('playable'); // (the game shown: what it read until now is its launch set, src/vfs/launch-set.js)
  shell.running = true; shell.watchPointer(document);
  status(S.running);
}
/** The loading screen again, with its message and buttons (the end of the game, an error): the mouse given back. */
function showEnd(text, error, buttons) {
  shell.running = false; shell.showLoader(); status(text, error);
  if (document.pointerLockElement) document.exitPointerLock();
  const acts = Object.assign(document.createElement('div'), { className: 'acts' });
  for (const { label, primary, onclick } of buttons) {
    const b = document.createElement('button'); b.type = 'button'; b.className = primary ? 'primary' : ''; b.textContent = label; b.onclick = onclick;
    acts.append(b);
  }
  shell.choices.replaceChildren(acts);
  acts.querySelector('button')?.focus();
}
const fail = (error) => {
  if (session.state === 'error') { log(error?.stack ?? error); return; } // (one report: an abort then its rejection)
  const crashed = profileReady; // (an engine that ran: its profile is kept; a new start reloads the page — a stopped engine cannot start again)
  session.state = 'error'; log(error?.stack ?? error); world?.link.close();
  telemetry.crash(error, { crashed, logs });
  keeper?.stop(); if (cloudTimer) clearInterval(cloudTimer);
  if (!shell) return;
  showEnd(S.failed + (error?.message ?? error), true, [{ label: S.restart, primary: true, onclick: restart }]);
  if (crashed) finalSave = saveAndPush();
};
/**
 * The game ended (the player quit it from its menu: main() returned, or the engine exited): the profile saved here and
 * on the account, then the loading screen with "the game has ended", to start it again or go back to the games.
 */
function ended(code) {
  if (session.state === 'ended' || session.state === 'error' || !shell) return;
  log(`The game ended (${code ?? 0})`);
  endReport();
  session.state = 'ended'; session.exitCode = code ?? 0; world?.link.close();
  keeper?.stop(); if (cloudTimer) clearInterval(cloudTimer);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  showEnd(S.ended, false, [{ label: S.restart, primary: true, onclick: restart }, { label: S.back, onclick: () => shell.quit() }]);
  finalSave = saveAndPush();
}
/** Start again: the page reloaded (an engine that ran cannot start again in it) once the profile's last save is done. */
async function restart(event) {
  if (event?.currentTarget) event.currentTarget.disabled = true;
  await finalSave;
  location.reload();
}

// ---------------------------------------------------------------- the game's place: the window under the header
// (SDL sizes the game's screen to the canvas' size on the page: the game renders at the size it is shown, without
// bars; a mouse position maps one to one)
function fit() {
  const stage = $('stage'), canvas = $('canvas'), w = Math.max(320, stage.clientWidth), h = Math.max(240, stage.clientHeight);
  if (canvas.style.width === w + 'px' && canvas.style.height === h + 'px') return;
  canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
  // (SDL measures it again at the window's resize only: the header hidden or shown changes none)
  if (session.state === 'running') queueMicrotask(() => dispatchEvent(new Event('resize')));
}
addEventListener('resize', fit);
document.addEventListener('fullscreenchange', fit);
// (the engine's glue resets the canvas' style when it sets its size: put back)
new MutationObserver(fit).observe($('canvas'), { attributes: true, attributeFilter: ['style', 'width', 'height'] });
fit();

// ---------------------------------------------------------------- the mouse
// The engine captures the mouse itself when the game takes it (SDL's relative mode: pointer lock at the next input
// event) and tells the page (Module.orthrosMouse: true in the game, false in its menus — where it may draw its own
// cursor over a hidden one, so the canvas' CSS cursor tells nothing); for an engine that does not tell, its hidden
// cursor. A click captures it again only while the game wants it — after the browser released it (Esc) — never where the
// mouse must stay free.
let engineMouse = null;
const wantsMouse = () => session.state === 'running' && (engineMouse ?? $('canvas').style.cursor === 'none');
// (how to capture the mouse: told the first time the game wants it)
let captureTold = false;
function tellCapture() {
  if (captureTold || !wantsMouse() || document.pointerLockElement) return;
  captureTold = true; toast(S.capture, 7000);
}
new MutationObserver(tellCapture).observe($('canvas'), { attributes: true, attributeFilter: ['style'] });
/** The engine took the mouse (the game) or freed it (a menu). */
function onMouseMode(relative) { engineMouse = relative; tellCapture(); }
escapeToGame(window); // (the first Escape to the game, the next frees the mouse)
$('canvas').addEventListener('pointerdown', () => { if (wantsMouse() && document.pointerLockElement !== $('canvas')) $('canvas').requestPointerLock()?.catch?.(() => {}); });
$('canvas').addEventListener('contextmenu', (event) => event.preventDefault());
// (the engine may free the mouse a moment after the lock ends: only a release by the player is told)
document.addEventListener('pointerlockchange', () => setTimeout(() => { if (!document.pointerLockElement && wantsMouse() && !stopped) toast(S.released, 4000); }, 150));
/** The header's mouse indicator clicked: the game gets the mouse when it wants it, else the keys. */
function giveMouse() {
  $('canvas').focus();
  if (wantsMouse()) $('canvas').requestPointerLock()?.catch?.(() => {}); else toast(S.capture, 5000);
}

// ---------------------------------------------------------------- the header's frame rate
// (a frame is one the engine displayed: it calls Module.orthrosFrame after each)
const perf = { frames: [], samples: [], started: 0 };
function onFrame() {
  perfRecord?.shown();
  gameData?.progress(); // (the engine went on: the reads it asked for ahead are not waits — data-client.js holdCheck)
  perf.frames.push(performance.now());
  if (perf.frames.length > 400) perf.frames.splice(0, perf.frames.length - 400);
  if (session.state === 'running' && ++perf.started === 10) hideLoader(); // (its first images: the game is shown)
}
setInterval(() => {
  const now = performance.now(), recent = perf.frames.filter((t) => t > now - 500);
  const gaps = recent.slice(1).map((t, i) => t - recent[i]).sort((a, b) => a - b);
  perf.samples.push({ fps: recent.length * 2, max: gaps.at(-1) ?? 0, p99: gaps[Math.floor(gaps.length * 0.99)] ?? 0 });
  if (perf.samples.length > 120) perf.samples.shift();
  shell?.setFps(perf.samples, session.state !== 'running' || perf.started < 10 ? 'loading' : document.hidden ? 'paused' : 'running');
  const seed = seedWatch?.step(now, perf.started); if (seed) reportSeed(seed);
}, 500);
/** The session's end, once: its length and frame rate. */
function endReport() { perfRecord?.end(); telemetry.end({ frames: frameStats(), audio: audioState() }); }
/** The last minute's frame rate and slowest frames, for the session's report. */
function frameStats() {
  const a = perf.samples.filter((x) => x.fps > 0); if (!a.length) return null;
  return { fps: Math.round(a.reduce((t, x) => t + x.fps, 0) / a.length), p99: Math.round(Math.max(...a.map((x) => x.p99))) };
}

// ---------------------------------------------------------------- the profile, here and on the account (cloud-sync.js)
const name = decodeURIComponent(location.pathname.split('/').filter(Boolean)[2] ?? '');
const sessionId = crypto.randomUUID().replaceAll('-', '').slice(0, 24);
let config, tree, files, gameData;
/**
 * The profile now: the engine's tree once it is in place, else — before, or once saves of it stopped (the page goes, or
 * the account's copy replaced it) — the one kept in this browser.
 */
// (the profile's snapshot taken again only once the engine changed a file — a walk of the whole game folder, 1,500 files,
// a hitch in a frame: FS writes, removals and renames mark it)
let profileDirty = true, profileCache = null;
function snapshot() {
  if (profileDirty || !profileCache) { profileCache = profileSnapshot(FS, ROOT, gameNodes); profileDirty = false; }
  return profileCache;
}
/**
 * The profile kept as the engine writes it (profile-keeper.js): a file it wrote saved once it closes it — a game's save
 * before a reload can lose it —, every 10 s otherwise.
 */
function keepProfile() {
  keeper = profileKeeper({ save: writeProfile, onError: (error) => { log('Profile save failed: ' + (error?.message ?? error)); status(S.saveFailed, true); } });
  watchEngineWrites(FS, { changed: () => { profileDirty = true; }, done: (path) => keeper.soon(path) });
}
const currentProfile = async () => (profileReady && !stopped ? snapshot() : (await readStorage(profileDb, 'profile', 'files')) ?? []);
function newCloud(username) {
  return new CloudSave({
    ...cloudProfile(config), user: username, // (the game's profile, shared by its versions: docs/profiles.md)
    // (the account's copy put in place while the game runs: recorded as in step, the page reloaded to start on it)
    onStatus: (s) => { if (!world?.link.joined()) shell.setSave(s); if (reloadWhenSaved && s.state === 'saved') location.reload(); },
    read: async () => toCloud(await currentProfile()),
    // The account's files in place of the profile, the previous one kept aside in the same store: before the engine
    // starts; or once it has, a conflict settled from the header — the engine's files are not replaced under it: no
    // more saves of them, and the page reloads to start on the account's (the game over: they wait for its restart).
    write: async (list) => {
      const replacing = profileReady && !stopped;
      if (replacing) stopped = true;
      try {
        const old = replacing ? snapshot() : await readStorage(profileDb, 'profile', 'files');
        if (old?.length) await writeStorage(profileDb, 'profile', `aside-${new Date().toISOString()}`, old);
        await writeStorage(profileDb, 'profile', 'files', list.map((f) => ({ path: f.path, data: f.data })));
      } catch (error) { if (replacing) stopped = false; throw error; }
      if (replacing && session.state === 'running') reloadWhenSaved = true;
    },
  });
}
/**
 * Signed in while the game runs: its profile sent to the account, unless the account has another one — then the
 * player chooses: restart with the account's, or this browser's sent over it.
 */
async function lateSignIn(user) {
  if (cloud || !profileDb) { cloud?.follow(user); return; }
  cloud = newCloud(user.username);
  const head = await cloud.remoteHead().catch(() => null);
  cloud.remoteHash = head;
  if (!head) { if (session.state === 'running') await save(); cloud.push(); return; }
  const choice = await shell.ask({ title: S.lateTitle, text: S.lateText(config.name), buttons: [{ value: 'account', label: S.lateAccount, primary: true }, { value: 'device', label: S.lateDevice }] });
  if (choice === 'account') { stopped = true; keeper?.stop(); if (cloudTimer) clearInterval(cloudTimer); try { const remote = await cloud.fetchRemote(); if (remote) await cloud.applyRemote(remote); } finally { location.reload(); } }
  else if (choice === 'device') { await save(); cloud.resolve('device'); }
  else cloud.set({ state: 'conflict' });
}

let savedSnapshot = null;
/** The profile written to IndexedDB (one at a time: the keeper's). */
async function writeProfile() {
  if (!profileDb || !profileReady || stopped) return; // (stopped: the page goes, or the account's copy replaces this one)
  const files = snapshot();
  if (files === savedSnapshot) return; // (nothing written since the last save)
  await writeStorage(profileDb, 'profile', 'files', files);
  savedSnapshot = files; session.lastSaveAt = Date.now();
}
/** The profile saved as it is now: after a save in flight, whose snapshot may be older. */
const save = () => (keeper ? keeper.now() : writeProfile());
session.save = save;
/** The profile saved as it is now, then sent to the account. */
async function saveAndPush() {
  try {
    await save();
    const sent = cloud ? await cloud.push() : null;
    return !sent || !['error', 'toobig', 'conflict'].includes(sent.state);
  } catch (error) { log('Profile save failed: ' + (error?.message ?? error)); return false; }
}

// ---------------------------------------------------------------- the shared first-launch profile (profile-seed.js)
// A game's first start may write caches before the player does anything (a sound cache built by reading the header of
// every audio file: a long first start on a slow link). With the manifest's `profileSeed`, an empty profile gets the
// small files first sessions of the version wrote identical (the server's quorum), in place before the engine starts;
// else this session reports its own, taken at the player's first input, once it has gone on playing (SeedWatch). The
// ini files the version's languages and defaults name are left out: the player's settings, the screen's size among them.
let seedWatch = null, seedLanguage = null;
/** The files a seed may hold now: the profile's but its ini files. */
const seedFiles = (iniNames) => profileSnapshot(FS, ROOT, gameNodes).filter((f) => !iniNames.has(f.path.toLowerCase()));
/** The server's set put in the empty profile (true), or a watch of this first session set (false). */
async function seedProfile(language, iniNames) {
  const url = `/api/profile-seed/${encodeURIComponent(name)}?lang=${encodeURIComponent(language ?? '')}`;
  let files = [];
  try {
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 3000); // (never holds the start long)
    const r = await fetch(url, { signal: ac.signal }).finally(() => clearTimeout(timer));
    const j = r.ok ? await r.json() : null;
    files = (Array.isArray(j?.files) ? j.files : []).map((f) => ({ path: f?.path, data: fromBase64(f?.data) })).filter((f) => f.data && seedPathOk(f.path) && !iniNames.has(f.path.toLowerCase()));
  } catch { /* none: learned below */ }
  if (files.length) { restoreProfile(FS, ROOT, files, log); log(`Profile: ${files.length} file(s) first sessions wrote put in place (shared first-launch profile)`); return true; }
  seedLanguage = language ?? '';
  seedWatch = new SeedWatch({ files: () => seedFiles(iniNames) });
  return false;
}
function reportSeed(files) {
  fetch(`/api/profile-seed/${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lang: seedLanguage, session: sessionId, files: files.map((f) => ({ path: f.path, data: toBase64(f.data) })) }) }).catch(() => {});
}
// (the player's first input: what the game wrote until then, before anything typed)
document.addEventListener('pointerdown', () => seedWatch?.input(performance.now(), perf.started, false), { capture: true });
document.addEventListener('keydown', (event) => seedWatch?.input(performance.now(), perf.started, event.key.length === 1), { capture: true });

// ---------------------------------------------------------------- the shared world (docs/mmo.md, section 6)
// A version with `mmo` has a world on the server (src/server/mmo.js, /api/mmo/<version>/ws). The engine owns its rules and
// every record; the page gives it, as Module.orthrosNet, the shared link (mmo-link.js: open, close, state, refusal,
// send, drain, away…) and what only the page knows: user() the Orthros account's name ('' when none); signIn() the
// account window over the game; `testing` (a boolean: ?mmotest in the page's address); `testCommands` (strings the
// engine takes one a frame) and debug(json) (the engine's state, every 500 ms under test). The link opens when the
// engine asks — its main menu's Multiplayer —, never before. A sign-in, a sign-out or another account on this page
// renews it (link.renew()): a link in use connects again as the account now signed in — the engine says HELLO again
// and is accepted, or refused (a sign-out: REFUSED 1, the world left) —, a refused one (waiting on a sign-in) opens
// again; a closed one stays closed. window.orthrosMmo: { link, state (the engine's last
// debug object), updates, at, command(text) } — tools/re3/mmo-check.mjs drives two pages through it.
/** @type {{ link: ReturnType<typeof createMmoLink>, net: object } | null} */
let world = null, signInAsked = false, signInAsking = false;
function createWorld(versionId, username) {
  const url = new URL(`/api/mmo/${encodeURIComponent(versionId)}/ws`, location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let last = LINK.CLOSED, lostInWorld = false, shownJoined = false;
  const link = createMmoLink({ url, log: (line) => log(`Shared world: ${line}`), onState: (state, l) => {
    session.world = { state, refusal: l.refusal(), joined: l.joined() };
    if (state !== last) {
      if (state === LINK.WAITING && last === LINK.OPEN && l.joined()) { lostInWorld = true; toast(S.worldLost, 6000); }
      else if (state === LINK.OPEN && lostInWorld) { lostInWorld = false; toast(S.worldBack, 3000); }
      else if (state === LINK.CLOSED || state === LINK.REFUSED) lostInWorld = false;
      last = state;
    }
    // (the header's saves: the world's server keeps the character while one is in the world)
    if (l.joined() !== shownJoined) { shownJoined = l.joined(); shell?.setSave(shownJoined ? { state: 'server' } : cloud?.status ?? null); }
  } });
  link.away(document.hidden);
  const probe = { link, state: null, updates: 0, at: 0, command: (text) => net.testCommands.push(String(text)) };
  const net = {
    ...link,
    user: () => shell?.account?.username ?? '',
    signIn: () => askSignIn(),
    testing: params.has('mmotest'),
    testCommands: [],
    debug: (json) => {
      // (a C float printed as nan/inf is no JSON number: read as null, the rest of the state kept)
      try { probe.state = JSON.parse(json); } catch {
        try { probe.state = { ...JSON.parse(String(json).replace(/(?<=[:,\[])\s*-?(?:nan|inf(?:inity)?)\b/gi, 'null')), nonFinite: true }; }
        catch { probe.state = { error: 'not JSON', text: String(json).slice(0, 65536) }; }
      }
      probe.updates++; probe.at = performance.now();
    },
  };
  window.orthrosMmo = probe;
  let account = username;
  onAccountChange(({ user }) => {
    const now = user?.username ?? null;
    if (now === account) return;
    account = now;
    if (user && signInAsked) { signInAsked = false; window.orthrosData?.close?.(); $('canvas').focus(); } // (back to the game)
    link.renew();
  });
  return { link, net };
}
/**
 * The engine asks for a sign-in (its multiplayer needs an Orthros account; the server refused the link with 1): who is
 * signed in asked of the server again — the page's own idea may be stale (a session ended elsewhere) —; signed in
 * there after all: the link tried again; else the account window (data-manager.js) — a modal dialog, over the game in
 * full screen too (the top layer); the mouse freed; closed once signed in.
 */
async function askSignIn() {
  if (signInAsking) return; // (the server's answer on its way)
  if (document.pointerLockElement) document.exitPointerLock();
  signInAsking = true;
  const st = await accountState({ fresh: true }).catch(() => null);
  signInAsking = false;
  if (st && !st.accounts) return; // (a server without accounts: the engine shows the refusal)
  if (st?.user) { world?.link.renew(); return; }
  signInAsked = true;
  if (window.orthrosData?.open) window.orthrosData.open('account');
  else toast(S.worldSignIn, 9000);
}

/** The game's language: the one chosen on the home screen (?gameLang=, else remembered), among the version's. */
function gameLanguage(man) {
  const options = man.languages ?? [];
  let wanted = params.get('gameLang'); if (!options.includes(wanted)) { try { wanted = localStorage.getItem('orthros.gameLanguage.' + (man.gameId ?? name)); } catch { wanted = null; } }
  return options.includes(wanted) ? wanted : options.includes(lang) ? lang : options.includes('en') ? 'en' : options[0] ?? null;
}

const fmtMB = (bytes) => `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;
/**
 * The game started: the account's saves first, then the engine, the files, the profile, the game's own start; `mode`:
 * one of the version's ways to play it (re3.modes: its arguments after re3.args), or none.
 */
async function start(mode = null) {
  session.state = 'starting'; session.mode = mode;
  storage.ask(); // (before the game data's first write: the store, the saves — storage-persist.js)
  perfRecord ??= portPerf({ runtime: 're3', storage, game: name, session: telemetry.session, version: config.version ?? null, bench: params.get('benchrun'), phase: () => session.state, data: () => portDataSummary(gameData, engine, { root: ROOT }), gl: () => canvasGl($('canvas')) });
  if (!crossOriginIsolated) throw new Error(S.isolated);
  if (typeof WebAssembly.Suspending !== 'function') throw new Error(S.noJspi);
  const r = config.re3, language = gameLanguage(config), own = r.languages?.[language] ?? {};
  if (!r.module) throw new Error(S.noModule);
  // (the game data opened now — its worker, the version's store, the learned order's list —, beside the account's saves
  // and the engine's download, ready by the time the engine's file system takes its files: openPortData)
  gameData ??= openPortData({ name, tree, manifest: config, session: sessionId, lang: language, log });
  step('engine', 'active'); step('files', ''); step('game', '');
  db = await openStorage(config.saveKey);
  // (the player's profile: the game's, its versions' copies of before merged in once — port-profile.js)
  profileDb = await openPortProfile(config, { toCloud, log });
  const who = await shell.ready;
  if (who.user) {
    status(S.account);
    cloud = newCloud(who.user.username);
    const what = await cloud.pull().catch((e) => { log('Account saves: ' + e.message); return 'offline'; });
    if (what === 'conflict') await shell.resolveConflict(cloud);
  }
  world = config.mmo ? createWorld(name, who.user?.username ?? null) : null;
  const layout = keyboardLayout(); // (the keyboard's: the engine names its keys as the player's keyboard does)
  status(S.init);
  // (the module's own files — its WebAssembly — beside it in the release; each by its content when the server gives it,
  // else under its release: engineUrls)
  const at = engineUrls(config, r.engine, true), moduleDir = r.module.slice(0, r.module.lastIndexOf('/') + 1);
  const t = performance.now();
  const { default: createEngine } = await import(at(r.module));
  engine = session.engine = await createEngine({
    canvas: $('canvas'), print: log, printErr: log, locateFile: (file) => at(moduleDir + file), noInitialRun: true,
    onAbort: (reason) => fail(new Error(String(reason))), onExit: (code) => ended(code), orthrosFrame: onFrame, orthrosMouse: onMouseMode,
    ...(world ? { orthrosNet: world.net } : {}), // (the shared world: the engine's way to it)
    orthrosKeyLayout: await layout, // (its controls read by the keys' places, named by the characters there: Module.orthrosKeyLayout)
    preRun: [envPreRun(own.env, log)], // (the language's environment, before the runtime copies it)
  });
  step('engine', 'done', `${((performance.now() - t) / 1000).toFixed(1)} s`);
  FS = engine.FS;
  FS.mkdirTree(ROOT);
  // (the game's files: its whole tree now — the release's own over the version's, as the server lists it —, what
  // earlier sessions read first loaded before the start, the rest later; a stream's next bytes read ahead; a game file
  // the engine writes anew, a file of the profile in its place)
  // (asyncReads: a read waiting for bytes suspends the engine — JSPI — instead of holding the page; rewritable: a game file
  // the engine writes anew, a file of the profile in its place)
  const t0 = performance.now();
  step('files', 'active', fmtMB(0), 0);
  let nodes;
  ({ nodes } = await mountPortFiles(gameData, { name, files, FS, root: ROOT, log, db, asyncReads: true, rewritable: true,
    onCopy: (bytes) => step('files', 'active', fmtMB(bytes), 0), onProgress: (progress) => shell.setData(progress) }));
  session.files = gameData; gameNodes = nodes;
  const loaded = await gameData.startup((p) => {
    const f = p.total ? p.bytes / p.total : 1, secs = (performance.now() - t0) / 1000;
    step('files', 'active', `${fmtMB(p.bytes)}${secs > 1 ? ` · ${(p.bytes / 1048576 / secs).toFixed(1)} MB/s` : ''}`, f); status(S.files(Math.round(f * 100)));
  });
  session.startup = { ...gameData.snapshot(), startupBytes: loaded.total, ms: Math.round(performance.now() - t0) };
  log(`Startup files: ${JSON.stringify(session.startup)}`);
  step('files', 'done', fmtMB(loaded.total));
  // (the profile in the game's folder, over the game's files it replaced; the language's settings — re3.languages.<code>,
  // the player's choice of the version's languages —, in every ini file a language names: a game's own copied into the
  // profile even when it has these settings, for the engine to write in)
  const kept = (await readStorage(profileDb, 'profile', 'files')) ?? [];
  if (config.profileSeed && params.get('profileseed') !== '0' && !kept.length) {
    await seedProfile(language, new Set([...languageIni(r.languages, language).map(([file]) => file), ...Object.keys(r.defaults ?? {})].map((file) => file.toLowerCase())));
  }
  restoreProfile(FS, ROOT, kept, log);
  profileReady = true; keepProfile();
  for (const [file, sections] of languageIni(r.languages, language)) {
    try { log(`${file}: ${setProfileIni(FS, ROOT, file, sections, gameNodes)} (${language})`); } catch (error) { log(`${file}: not set (${error.message})`); }
  }
  // (the version's defaults — re3.defaults —, set once in a profile: the player's later choice stays; a value of
  // re3.unchosen — the engine's own default — is no choice: a new default replaces it, any other value stays)
  for (const [file, sections] of Object.entries(r.defaults ?? {})) {
    const unchosen = Object.entries(r.unchosen ?? {}).find(([f]) => f.toLowerCase() === file.toLowerCase())?.[1];
    const edit = (text, own) => setIniDefaults(text, own, unchosen);
    try { log(`${file}: ${setProfileIni(FS, ROOT, file, sections, gameNodes, edit)} (defaults)`); } catch (error) { log(`${file}: defaults not set (${error.message})`); }
  }
  FS.chdir(ROOT);
  step('game', 'active', '', 0.3); status(S.starting);
  gameData.start(); // (the reads are learned from the engine's start; the learned order loads in the data worker)
  session.state = 'running'; report('start', { engine: r.engine, mode, signedIn: !!shell.account });
  telemetry.watch(() => ({ state: session.state, frames: perf.started, world: session.world?.joined ?? false, log: logs.at(-1)?.slice(-160) }));
  setTimeout(() => report('audio', audioState()), 60000); // (a minute in: is the game heard?)
  // (the account's copy: a minute after a change at most — CloudSave sends only what changed)
  cloudTimer = setInterval(() => { if (cloud && session.state === 'running') cloud.push(); }, 60000);
  $('canvas').focus();
  // (main() runs until the player quits the game: its promise settles then — JSPI; an engine on a main loop returns at
  // once and ends through onExit)
  const run = engine.callMain([...(r.args ?? []), ...(r.modes?.[mode]?.args ?? [])]);
  if (typeof run?.then === 'function') run.then((code) => ended(code), (error) => (isExit(error) ? ended(error.status) : fail(error)));
}

/**
 * Back to the games: the profile kept here and on the account; false when it could not be sent. (The engine is not
 * asked to quit: the page goes.)
 */
async function quit() {
  if (session.state === 'ended' || session.state === 'error') return finalSave ?? true;
  if (session.state !== 'running') return true;
  return saveAndPush();
}

/**
 * The version's ways to play the game, on the loading screen: one button each (the last one chosen focused), its
 * note under them; the game starts on the one chosen (?mode= chooses at once).
 */
function chooseMode(modes) {
  session.state = 'choosing'; shell.showProgress(false);
  const key = 'orthros.re3Mode.' + name;
  let last = null; try { last = localStorage.getItem(key); } catch { /* none */ }
  const note = Object.assign(document.createElement('p'), { className: 'note' }), acts = Object.assign(document.createElement('div'), { className: 'acts' });
  const buttons = modes.map((m, i) => Object.assign(document.createElement('button'), {
    type: 'button', id: 'mode-' + m, className: (last ?? modes[0]) === m ? 'primary' : '', textContent: S.modes[m] ?? m,
    onfocus: () => { note.textContent = S.modeNotes[m] ?? ''; }, onmouseenter: () => { note.textContent = S.modeNotes[m] ?? ''; },
    onclick: () => {
      try { localStorage.setItem(key, m); } catch { /* not kept */ }
      shell.choices.replaceChildren(); shell.showProgress(true);
      start(m).catch((error) => fail(error));
    },
  }));
  acts.append(...buttons);
  shell.choices.replaceChildren(acts, note);
  (buttons[modes.indexOf(last)] ?? buttons[0]).focus();
}

async function fullscreen() {
  try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch (error) { status(error.message, true); return; }
  await lockKeys();
  $('canvas').focus();
  if (wantsMouse()) $('canvas').requestPointerLock()?.catch?.(() => {}); // (in the game: the mouse captured at once, as the Windows games')
}

try {
  const [manifestResponse, treeResponse] = await Promise.all([fetch(`/api/manifest/${encodeURIComponent(name)}`), fetch(`/api/tree/${encodeURIComponent(name)}`)]);
  if (!manifestResponse.ok || !treeResponse.ok) throw new Error(`HTTP ${manifestResponse.ok ? treeResponse.status : manifestResponse.status}`);
  config = session.config = await manifestResponse.json();
  if (config.runtime !== 're3') throw new Error('not an re3 installation');
  tree = await treeResponse.json(); files = treeFiles(tree);
  shell = createShell({
    title: config.name, version: config.version, gameLanguage: gameLanguage(config), cover: `/api/cover/${encodeURIComponent(name)}${config.coverV ? `?v=${config.coverV}` : ''}`, subtitle: S.subtitle,
    steps: Object.entries(S.steps).map(([k, label]) => ({ k, label })), tips: S.tips,
    onQuit: quit, onFullscreen: fullscreen, onMouse: giveMouse, onSignedIn: lateSignIn, saves: () => cloud,
    onLoaderHidden: fit,
    working: () => session.state === 'starting', // (its load; the engine stops with the page's animation frames once it runs)
  });
  shell.sound.addEventListener('click', resumeAudio);
  const modes = Object.keys(config.re3.modes ?? {});
  if (modes.length > 1 && !modes.includes(params.get('mode'))) chooseMode(modes);
  else await start(modes.length ? (modes.includes(params.get('mode')) ? params.get('mode') : modes[0]) : null);
} catch (error) { if (shell) fail(error); else document.body.textContent = S.failed + (error.message ?? error); }

document.addEventListener('visibilitychange', () => {
  world?.link.away(document.hidden); // (the engine stops with the page's frames: the others are told, its entities go to them)
  if (document.hidden && session.state === 'running') save().then(() => cloud?.push()).catch(log);
});
window.addEventListener('pagehide', () => {
  world?.link.close();
  if (session.state === 'running') endReport();
  stopped = true; keeper?.stop(); if (cloudTimer) clearInterval(cloudTimer); gameData?.close();
});
