// The frame Orthros puts around every game, whatever runs it (the Windows games' page, the browser ports' pages):
//   - the header over the game (hidden in full screen only): Orthros, the game and its version, the runtime's own
//     indicators, whether the mouse is captured by the game, where the progress is saved, the frame rate, the settings,
//     full screen, back to the games;
//   - the loading screen before the game shows: the game's cover blurred behind, who plays (the Orthros account, or a
//     warning that nothing is saved on an account), the runtime's choices when it has some, the steps of the start;
//   - passing messages, the questions asked to the player, the "sound is off" button;
//   - "report a display problem" (a runtime that can record one: onReport), its button in the header and Ctrl+Shift+F;
//   - the game kept at full speed while the tab is hidden (background-play.js: `working`, the runtime's own state).
// The page drives it (createShell(...) and the methods it returns); it never names a game. Styles: player.css.
import { pickLang } from './lang.js';
import { h } from './dom.js';
import { gpuInfo, gpuShortName } from './gpu-class.js';
import { accountState, signIn, onAccountChange, googleSignIn, googleText, GOOGLE_G, displayName } from './account.js';
import { REPORT_GAP_MS } from '../shared/display-report.js';
import { KeepAwake } from './background-play.js';

const LOGO = new URL('./orthros_logo.png', import.meta.url).href;
const STRINGS = {
  en: {
    games: '☰ Games', gamesTitle: 'quit the game and return to the game list', fullscreen: '⛶ Full screen', fullscreenTitle: 'full screen: only the game, the mouse captured (hold Esc to leave)',
    settings: 'Settings', perfTitle: 'frames per second, the last minute, the slowest frames', loadingShort: 'loading', paused: 'paused',
    mouseLocked: 'Mouse captured', mouseFree: 'Mouse free', mouseWait: 'Mouse',
    mouseLockedTitle: 'The game has the mouse: Esc goes to the game, a second Esc releases the mouse (out of full screen the browser releases it at the first, the game still gets it)', mouseFreeTitle: 'The mouse is free: click the game to give it the mouse', mouseWaitTitle: 'The game is not running yet',
    saveOff: 'Not saved', saveOffTitle: 'You are not signed in: your progress stays only in this browser and can be lost. Click to sign in.',
    saveLocal: 'Saved in this browser', saveLocalTitle: 'This server has no accounts: your progress stays in this browser.',
    saveIdle: 'Account', saveIdleTitle: (u) => `Signed in as ${u}: your progress will be saved on your account`,
    saveSaving: 'Saving…', saveSavingTitle: 'Sending your progress to your account',
    saveSaved: (t) => `Saved ${t}`, saveSavedTitle: (u, t) => `Your progress is saved on the account ${u} (${t})`,
    saveError: 'Not sent', saveErrorTitle: (m) => `Your progress could not be sent to your account (${m}). It is kept here; click to try again.`,
    saveConflict: 'Conflict', saveConflictTitle: 'Your account has another, newer save of this game: click to choose which one to keep.',
    saveTooBig: 'Too large', saveTooBigTitle: 'These saves exceed the 64 MB an account keeps per game: they stay in this browser.',
    saveServer: 'Saved by the world', saveServerTitle: (u) => `Multiplayer: the world's server keeps the character of the account ${u}`,
    whoIn: (u) => [`Signed in as `, h('b', {}, u), ` — your progress is saved on your account.`],
    whoGuest: ['Playing as a ', h('b', {}, 'guest'), ': your progress is saved on your guest account, tied to this browser. Choose a name on the home screen to keep it everywhere.'],
    whoOff: 'You are not signed in: your progress will not be saved on an account. It stays only in this browser and can be lost.',
    whoLocal: 'This server has no accounts: your progress stays in this browser.',
    signIn: 'Sign in', register: 'Create an account', username: 'Username', password: 'Password', go: 'Continue', cancel: 'Cancel', google: 'Continue with Google',
    rules: 'Username: 3 to 32 characters. Password: at least 10 characters. There is no e-mail recovery: write it down.',
    signedIn: (u) => `Signed in as ${u}.`,
    conflictTitle: 'Two different saves', conflictText: (g) => `Your account has a save of ${g} made elsewhere, and this browser has another one that was never sent. Which one do you want to play with? The other one stays in your account's history.`,
    conflictAccount: 'The account\'s save', conflictDevice: 'This browser\'s save',
    quitTitle: (g) => `Quit ${g}?`, quitSaved: 'Your progress is saved on your account.', quitLocal: 'You are not signed in: your progress stays in this browser only.', quit: 'Quit', stay: 'Keep playing',
    quitSaving: 'Saving your progress…', quitFailed: 'Your progress could not be sent to your account. Quit anyway? It stays in this browser.',
    soundOff: 'Sound is off — click to turn it on', log: 'Launch log', ready: 'Ready',
    readyMark: '▶ Ready —', readyNote: (g) => `${g} is ready`, readyNoteBody: 'Its first images are on screen: come back to play.',
    notifyMe: 'Notify me when the game is ready', notifyOn: 'You will be notified when the game is ready.', notifyOff: 'Notifications are blocked for this site: the tab\'s title will say when the game is ready.',
    ahead: 'Preloading', aheadTitle: 'The game downloads ahead what players need next (what earlier sessions read): waiting a little before going on makes it faster.',
    whole: 'Game downloaded', wholeTitle: 'The whole game is being kept in this browser (settings: offline copy): once done it plays without waiting for the network.',
    launch: 'Ready to play', launchTitle: 'What the game still reads before it plays without freezing (a new game\'s first load too) is downloading now: waiting in the menu until then spares you the long freeze.',
    launchLeft: (s, wire) => (s === null || s === undefined ? `${Math.max(1, Math.ceil(wire / 1e6))} MB left` : s < 60 ? 'in < 1 min' : `in ~${Math.round(s / 60)} min`),
    report: 'Report a display problem', reportTitle: 'Report a display problem (Ctrl+Shift+F): records 2 seconds of what the game draws and of what the screen shows, and sends them to Orthros — press it while the problem is visible',
    reportRecording: 'Recording the display…', reportSending: 'Sending the display report…', reportSent: 'Thanks, sent', reportFailed: (m) => `Display report not sent (${m})`,
    reportWait: (s) => `A display report was just sent: the next one in ${s} s`, reportBusy: 'A display report is being made',
    dataOpening: 'Opening the account and saves window…', dataFailed: (why) => `The account and saves window could not open (${why}): try again, or reload the page`,
  },
  fr: {
    games: '☰ Jeux', gamesTitle: 'quitter la partie et revenir à la liste des jeux', fullscreen: '⛶ Plein écran', fullscreenTitle: 'plein écran : le jeu seul, la souris capturée (maintiens Échap pour sortir)',
    settings: 'Paramètres', perfTitle: 'images par seconde, la dernière minute, les images les plus lentes', loadingShort: 'chargement', paused: 'en pause',
    mouseLocked: 'Souris capturée', mouseFree: 'Souris libre', mouseWait: 'Souris',
    mouseLockedTitle: 'Le jeu a la souris : Échap va au jeu, un 2ᵉ Échap libère la souris (hors plein écran le navigateur la libère dès le 1er, le jeu le reçoit quand même)', mouseFreeTitle: 'La souris est libre : clique dans le jeu pour la lui donner', mouseWaitTitle: 'Le jeu n’a pas encore démarré',
    saveOff: 'Non sauvegardé', saveOffTitle: 'Tu n’es pas connecté : ta progression reste seulement dans ce navigateur et peut être perdue. Clique pour te connecter.',
    saveLocal: 'Sauvegarde locale', saveLocalTitle: 'Ce serveur n’a pas de comptes : ta progression reste dans ce navigateur.',
    saveIdle: 'Compte', saveIdleTitle: (u) => `Connecté en tant que ${u} : ta progression sera sauvegardée sur ton compte`,
    saveSaving: 'Envoi…', saveSavingTitle: 'Envoi de ta progression sur ton compte',
    saveSaved: (t) => `Sauvegardé ${t}`, saveSavedTitle: (u, t) => `Ta progression est sauvegardée sur le compte ${u} (${t})`,
    saveError: 'Non envoyé', saveErrorTitle: (m) => `Ta progression n’a pas pu être envoyée sur ton compte (${m}). Elle reste ici ; clique pour réessayer.`,
    saveConflict: 'Conflit', saveConflictTitle: 'Ton compte a une autre sauvegarde, plus récente, de ce jeu : clique pour choisir laquelle garder.',
    saveTooBig: 'Trop volumineux', saveTooBigTitle: 'Ces sauvegardes dépassent les 64 Mo qu’un compte garde par jeu : elles restent dans ce navigateur.',
    saveServer: 'Sauvegardé par le monde', saveServerTitle: (u) => `Multijoueur : le serveur du monde garde le personnage du compte ${u}`,
    whoIn: (u) => ['Connecté en tant que ', h('b', {}, u), ' — ta progression est sauvegardée sur ton compte.'],
    whoGuest: ['Tu joues en ', h('b', {}, 'invité'), ' : ta progression est sauvegardée sur ton compte invité, lié à ce navigateur. Choisis un nom sur l’accueil pour le garder partout.'],
    whoOff: 'Tu n’es pas connecté : ta progression ne sera pas sauvegardée sur un compte. Elle reste seulement dans ce navigateur et peut être perdue.',
    whoLocal: 'Ce serveur n’a pas de comptes : ta progression reste dans ce navigateur.',
    signIn: 'Se connecter', register: 'Créer un compte', username: 'Identifiant', password: 'Mot de passe', go: 'Continuer', cancel: 'Annuler', google: 'Continuer avec Google',
    rules: 'Identifiant : 3 à 32 caractères. Mot de passe : au moins 10 caractères. Pas de récupération par e-mail : note-le.',
    signedIn: (u) => `Connecté en tant que ${u}.`,
    conflictTitle: 'Deux sauvegardes différentes', conflictText: (g) => `Ton compte a une sauvegarde de ${g} faite ailleurs, et ce navigateur en a une autre jamais envoyée. Avec laquelle veux-tu jouer ? L’autre reste dans l’historique de ton compte.`,
    conflictAccount: 'Celle du compte', conflictDevice: 'Celle de ce navigateur',
    quitTitle: (g) => `Quitter ${g} ?`, quitSaved: 'Ta progression est sauvegardée sur ton compte.', quitLocal: 'Tu n’es pas connecté : ta progression reste seulement dans ce navigateur.', quit: 'Quitter', stay: 'Continuer à jouer',
    quitSaving: 'Sauvegarde de ta progression…', quitFailed: 'Ta progression n’a pas pu être envoyée sur ton compte. Quitter quand même ? Elle reste dans ce navigateur.',
    soundOff: 'Le son est coupé — clique pour l’activer', log: 'Journal de lancement', ready: 'Prêt',
    readyMark: '▶ Prêt —', readyNote: (g) => `${g} est prêt`, readyNoteBody: 'Ses premières images sont à l’écran : reviens jouer.',
    notifyMe: 'Me prévenir quand le jeu est prêt', notifyOn: 'Tu seras prévenu quand le jeu sera prêt.', notifyOff: 'Les notifications sont bloquées pour ce site : le titre de l’onglet dira quand le jeu est prêt.',
    ahead: 'Préchargement', aheadTitle: 'Le jeu télécharge à l’avance ce dont les joueurs ont besoin ensuite (ce que les sessions précédentes ont lu) : attendre un peu avant de continuer le rend plus rapide.',
    whole: 'Jeu téléchargé', wholeTitle: 'Le jeu entier est gardé dans ce navigateur (réglages : copie hors ligne) : une fois fini, il se joue sans attendre le réseau.',
    launch: 'Prêt à jouer', launchTitle: 'Ce que le jeu lit encore avant de tourner sans se figer (le premier chargement d’une nouvelle partie aussi) se télécharge maintenant : attendre dans le menu jusque-là t’évite le long gel.',
    launchLeft: (s, wire) => (s === null || s === undefined ? `encore ${Math.max(1, Math.ceil(wire / 1e6))} Mo` : s < 60 ? 'dans < 1 min' : `dans ~${Math.round(s / 60)} min`),
    report: 'Signaler un problème d’affichage', reportTitle: 'Signaler un problème d’affichage (Ctrl+Maj+F) : enregistre 2 secondes de ce que le jeu dessine et de ce que l’écran montre, et les envoie à Orthros — à utiliser pendant que le problème se voit',
    reportRecording: 'Enregistrement de l’affichage…', reportSending: 'Envoi du rapport d’affichage…', reportSent: 'Merci, envoyé', reportFailed: (m) => `Rapport d’affichage non envoyé (${m})`,
    reportWait: (s) => `Un rapport d’affichage vient d’être envoyé : le prochain dans ${s} s`, reportBusy: 'Un rapport d’affichage est en cours',
    dataOpening: 'Ouverture de la fenêtre du compte et des sauvegardes…', dataFailed: (why) => `La fenêtre du compte et des sauvegardes n’a pas pu s’ouvrir (${why}) : réessaie, ou recharge la page`,
  },
};
const ICON = {
  mouse: '<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 7v4"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5 4 4 0 0 1 17.5 18H7z"/>',
  alert: '<path d="M12 4l9 16H3L12 4zM12 10v4M12 17v.5"/>',
  check: '<path d="M5 12l4 4 10-10"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  sound: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="m22 9-6 6M16 9l6 6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  report: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M12 7v4M12 13.5v.5"/>',
};
/**
 * Full screen: the keyboard locked (Keyboard Lock) — Esc and the keys the browser's shortcuts are made of reach the game
 * (Ctrl+W, Ctrl+R, Ctrl+T, Alt+←, F5…: a game holds Ctrl to fire or crouch while letters move); holding Esc leaves the
 * full screen. Tab, Alt, the system key, F4 and F11 stay the system's (Alt+Tab, Alt+F4).
 */
export async function lockKeys() {
  const codes = ['Escape', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'F1', 'F2', 'F3', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F12'];
  for (let i = 0; i < 26; i++) codes.push('Key' + String.fromCharCode(65 + i));
  for (let i = 0; i < 10; i++) codes.push('Digit' + i);
  try { await navigator.keyboard?.lock?.(codes); } catch { /* keyboard lock unavailable: Esc leaves the full screen */ }
}
const svg = (name) => { const s = h('span', { class: 'ic', 'aria-hidden': 'true' }); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICON[name]}</svg>`; return s; };
/**
 * The account and saves window's code (data-manager.js: window.orthrosData), for a page that does not load it with
 * itself (the Minecraft port's: ~75 KB on a first visit's critical path) — loaded at its first opening; a failed load is
 * tried again at the next, under another address (the browser keeps a module's failed fetch for its address). Its style
 * sheet is the page's own: it holds the frame's palette as well.
 */
let dataManagerLoading = null, dataManagerTries = 0;
const loadDataManager = () => {
  if (window.orthrosData?.open) return Promise.resolve();
  if (!document.querySelector('link[href$="/data-manager.css"]')) {
    document.head.append(h('link', { rel: 'stylesheet', href: new URL('./data-manager.css', import.meta.url).href }));
  }
  dataManagerLoading ??= (dataManagerTries++ ? import(`./data-manager.js?try=${dataManagerTries}`) : import('./data-manager.js'))
    .catch((err) => { dataManagerLoading = null; throw err; });
  return dataManagerLoading;
};

/**
 * The frame around a game.
 * @param {{ title: string, version?: string, gameLanguage?: string, cover?: string, subtitle?: string, steps: { k: string, label: string }[],
 *   tips?: string[], extras?: HTMLElement[], headless?: boolean,
 *   onQuit?: () => Promise<boolean|void>, onFullscreen?: () => void, onMouse?: () => void, onPerf?: () => void, onSignedIn?: (user) => void,
 *   onReport?: (o: { recorded: () => void }) => Promise<{ ok: boolean, why?: string, again?: boolean }>,
 *   saves?: () => import('./cloud-sync.js').CloudSave|null, working?: () => boolean }} o
 * `onReport`: a display report made (recorded — `recorded()` once the recording is over —, then sent); none: no button
 * `working()`: the game loads or runs and works while the tab is hidden (an engine stopped with the page's animation
 * frames does not): the tab then kept in the foreground (background-play.js, `shell.awake`); none: never
 */
export function createShell(o) {
  const lang = pickLang(), S = STRINGS[lang] ?? STRINGS.en;
  document.documentElement.lang = lang;
  const shell = { lang, S, account: null, accounts: null, running: false };
  // (the game at full speed in a hidden tab: an inaudible signal keeps Chrome from lowering the page's process — its
  // state in the telemetry: shell.awake.sample() / take())
  shell.awake = new KeepAwake({ working: o.working ?? (() => false) });

  // ---------------------------------------------------------------- the header
  const fpsEl = h('span', { class: 'fps' }, '–'), sub = h('span', { class: 'sub' }), graph = h('canvas', { width: 96, height: 24 });
  // (the GPU the browser draws with, beside the frame rate — on a laptop with two, Windows gives the browser the
  // integrated one unless told otherwise: the player sees which; its full name on hover)
  const gpuFull = o.headless ? null : gpuInfo().renderer, gpuEl = h('span', { class: 'gpu', title: gpuFull ?? '' }, gpuShortName(gpuFull) ?? '');
  const perf = h('div', { class: 'perf', id: 'tbPerf', title: S.perfTitle }, fpsEl, h('span', { class: 'unit' }, 'fps'), graph, sub, gpuEl);
  if (o.onPerf) perf.onclick = o.onPerf; else perf.classList.add('still');
  const mouseText = h('span'), mouse = h('button', { type: 'button', class: 'pill mouse', id: 'tbMouse' }, svg('mouse'), mouseText);
  const saveText = h('span'), save = h('button', { type: 'button', class: 'pill save', id: 'tbSave' }, svg('cloud'), saveText);
  /**
   * The account and saves window at `tab`, its code loaded first where the page did not (loadDataManager): `button` busy
   * meanwhile (aria-busy, class `opening` — not `busy`, the save pill's own "saving" state —), a word when it takes a
   * moment (a slow link), and one when it failed.
   */
  const openDataManager = async (tab, button) => {
    if (window.orthrosData?.open) { window.orthrosData.open(tab); return; }
    if (button?.getAttribute('aria-busy') === 'true') return;
    button?.setAttribute('aria-busy', 'true'); button?.classList.add('opening'); if (button) button.style.cursor = 'progress';
    const slow = setTimeout(() => shell.toast(S.dataOpening, 30000), 400);
    try {
      await loadDataManager();
      clearTimeout(slow); if (toastEl.textContent === S.dataOpening) { toastEl.style.opacity = '0'; toastEl.classList.add('hidden'); }
      if (!window.orthrosData?.open) throw new Error('data-manager.js');
      window.orthrosData.open(tab);
    } catch (e) {
      clearTimeout(slow); shell.toast(S.dataFailed(e?.message ?? String(e)), 9000);
    } finally { button?.removeAttribute('aria-busy'); button?.classList.remove('opening'); if (button) button.style.cursor = ''; }
  };
  const settings = h('button', { type: 'button', class: 'icon', id: 'tbSettings', title: S.settings, 'aria-label': S.settings, onclick: () => openDataManager('cloud', settings) }, svg('gear'));
  const reportBtn = o.onReport ? h('button', { type: 'button', class: 'icon', id: 'tbReport', title: S.reportTitle, 'aria-label': S.report, onclick: () => shell.report() }, svg('report')) : null;
  const full = h('button', { type: 'button', id: 'tbFull', title: S.fullscreenTitle }, S.fullscreen);
  const games = h('button', { type: 'button', id: 'tbGames', class: 'quiet', title: S.gamesTitle }, S.games);
  // (the logo and the name lead home too, as the games button: asked first while a game runs)
  const home = h('a', { href: '/?menu', class: 'home', id: 'tbHome', title: S.gamesTitle }, h('img', { src: LOGO, alt: '' }), h('span', { class: 'name' }, 'Orthros'));
  const gameEl = h('span', { class: 'game', id: 'tbGame' }, o.title), tagEl = h('span', { class: 'tag' });
  const extras = h('div', { class: 'extras' }, ...(o.extras ?? []));
  const bar = h('div', { id: 'topbar' },
    h('div', { class: 'brand' }, home, h('span', { class: 'sep' }), gameEl, tagEl),
    h('div', { class: 'spacer' }), extras, mouse, save, perf, reportBtn, settings, full, games);
  shell.bar = bar; shell.extras = extras;
  // (readyMark: the game reached its first images while the tab was hidden — shell.hideLoader — until the tab is shown)
  let titleText = o.title, readyMark = false;
  const showTitle = () => { document.title = `${readyMark ? S.readyMark + ' ' : ''}${titleText} · Orthros`; };
  shell.setTitle = (title, version = o.version, language = o.gameLanguage) => {
    gameEl.textContent = title; titleText = title; showTitle();
    tagEl.textContent = [version, language?.toUpperCase()].filter(Boolean).join(' · ');
    tagEl.hidden = !tagEl.textContent;
  };
  shell.setTitle(o.title);

  // ---------------------------------------------------------------- the loading screen
  const stepsEl = h('ul', {}, o.steps.map((s) => h('li', { 'data-k': s.k }, h('span', { class: 'ic' }), h('span', {}, s.label), h('span', { class: 'v' }))));
  const fill = h('div', { class: 'fill' }), pctEl = h('span', { class: 'pct' }, '0%'), phaseEl = h('span', { class: 'phase', id: 'status', role: 'status' });
  const tipEl = h('div', { class: 'tip', id: 'tip' }), logEl = h('pre', { id: 'log' }), logBox = h('details', { class: 'log' }, h('summary', {}, S.log), logEl);
  const titleEl = h('div', { class: 'title', id: 'title' }, o.title), subEl = h('div', { class: 'subtitle', id: 'subtitle' }, o.subtitle ?? '');
  const who = h('div', { class: 'who' }), choices = h('div', { class: 'choices' });
  const progress = h('div', { class: 'progress' }, h('div', { class: 'bar' }, fill), h('div', { class: 'row' }, phaseEl, pctEl), stepsEl);
  const loaderBg = h('div', { class: 'bg' });
  // (a long first load in a hidden tab: the player may ask for a system notification when the game is ready — asked
  // only from this button, never automatically; shown while the browser has not been answered for this site)
  const notifyEl = h('button', { type: 'button', class: 'notify', id: 'notifyReady' }, S.notifyMe);
  notifyEl.hidden = !!o.headless || typeof globalThis.Notification !== 'function' || Notification.permission !== 'default';
  notifyEl.onclick = async () => {
    let p = 'default'; try { p = await Notification.requestPermission(); } catch { /* unsupported */ }
    notifyEl.disabled = true; notifyEl.textContent = p === 'granted' ? S.notifyOn : S.notifyOff;
  };
  const loader = h('div', { id: 'loader' }, loaderBg, h('div', { class: 'box' },
    h('div', { class: 'head' }, h('img', { src: LOGO, alt: '' }), h('div', {}, titleEl, subEl)), who, choices, progress, notifyEl, tipEl, logBox));
  if (o.cover) loaderBg.style.backgroundImage = `url(${o.cover})`;
  shell.loader = loader; shell.choices = choices; shell.logEl = logEl;
  let pct = 0, tipTimer = null;
  const tips = o.tips ?? [];
  if (tips.length) {
    let i = Math.floor(Math.random() * tips.length); tipEl.textContent = tips[i];
    tipTimer = setInterval(() => { i = (i + 1) % tips.length; tipEl.textContent = tips[i]; }, 9000);
  } else tipEl.hidden = true;
  /** One step of the start: '' (to come), 'active', 'done', 'skip'; its figure. */
  shell.step = (k, state, value = '') => { const li = stepsEl.querySelector(`li[data-k="${k}"]`); if (!li) return; li.className = state; li.querySelector('.v').textContent = value; };
  /** The bar (never going back) and the line under it. */
  shell.progress = (value, text) => {
    if (value != null) { pct = Math.max(pct, Math.min(99, Math.floor(value))); fill.style.width = pct + '%'; pctEl.textContent = pct + '%'; }
    if (text != null) phaseEl.textContent = text;
  };
  shell.phase = (text, error = false) => { phaseEl.textContent = text; phaseEl.classList.toggle('error', error); if (loader.classList.contains('hidden') && text) shell.toast(text, error ? 9000 : 5000); };
  /** Progress shown or not (the runtime's choices first, as the browser ports' modes). */
  shell.showProgress = (on) => { progress.hidden = !on; };
  /**
   * The game is ready (its first images: hideLoader without `now`) while the tab is hidden: the tab's title marks it
   * until the tab is shown, and a system notification says it when the player allowed them. What was done: shell.ready.
   */
  const signalReady = () => {
    const hidden = document.visibilityState === 'hidden';
    let notified = false;
    if (hidden) {
      readyMark = true; showTitle();
      document.addEventListener('visibilitychange', function back() { if (document.visibilityState !== 'visible') return; document.removeEventListener('visibilitychange', back); readyMark = false; showTitle(); });
      if (!o.headless && typeof globalThis.Notification === 'function' && Notification.permission === 'granted') {
        try { const n = new Notification(S.readyNote(titleText), { body: S.readyNoteBody, icon: LOGO, tag: 'orthros-ready' }); n.onclick = () => { window.focus(); n.close(); }; notified = true; } catch { /* no notification from this page */ }
      }
    }
    shell.ready = { hidden, notified };
  };
  // (`hiding`: the fade-out of 850 ms is under way — stats every 500 ms call hideLoader again meanwhile: one ready signal)
  let hiding = false;
  /** Hides the loading screen; false when it is already hidden or hiding (nothing done). */
  shell.hideLoader = (now = false) => {
    if (loader.classList.contains('hidden') || (hiding && !now)) return false;
    hiding = true;
    clearInterval(tipTimer);
    if (!now) signalReady();
    fill.style.width = '100%'; pctEl.textContent = '100%'; phaseEl.textContent = S.ready;
    if (now) { loader.classList.add('hidden'); return true; }
    setTimeout(() => { loader.classList.add('gone'); setTimeout(() => { loader.classList.add('hidden'); o.onLoaderHidden?.(); }, 600); }, 250);
    return true;
  };
  shell.showLoader = () => { hiding = false; loader.classList.remove('hidden', 'gone'); };
  shell.log = (line) => { logEl.textContent = (logEl.textContent + line + '\n').slice(-20000); };

  // ---------------------------------------------------------------- who plays
  function renderWho() {
    who.replaceChildren();
    if (shell.accounts === null) return;
    if (!shell.accounts) { who.className = 'who local'; who.append(svg('cloud'), h('p', {}, S.whoLocal)); return; }
    if (shell.account) { who.className = 'who in'; who.append(svg('user'), h('p', {}, ...(shell.account.guest ? S.whoGuest : S.whoIn(shell.account.username)))); return; }
    who.className = 'who off';
    const form = h('form', { class: 'signin', hidden: true });
    const user = h('input', { name: 'username', required: true, minlength: 3, maxlength: 32, autocomplete: 'username', 'aria-label': S.username, placeholder: S.username });
    const pass = h('input', { name: 'password', type: 'password', required: true, maxlength: 128, autocomplete: 'current-password', 'aria-label': S.password, placeholder: S.password });
    const err = h('p', { class: 'err', role: 'alert' }), submit = h('button', { type: 'submit', class: 'primary' }, S.go);
    let mode = 'login';
    form.append(user, pass, submit, h('button', { type: 'button', class: 'ghost', onclick: () => { form.hidden = true; } }, S.cancel), err, h('small', {}, S.rules));
    const open = (m) => { mode = m; form.hidden = false; pass.autocomplete = m === 'register' ? 'new-password' : 'current-password'; pass.minLength = m === 'register' ? 10 : 0; submit.textContent = m === 'register' ? S.register : S.signIn; user.focus(); };
    form.onsubmit = async (e) => {
      e.preventDefault(); e.stopPropagation(); submit.disabled = true; err.textContent = '';
      try { await signIn(mode, user.value, pass.value, lang); } catch (x) { err.textContent = x.message; } finally { submit.disabled = false; }
    };
    for (const type of ['keydown', 'keyup', 'keypress']) form.addEventListener(type, (e) => e.stopPropagation()); // (the game's key handlers never see what is typed here)
    // (Google: a small window, the page stays — signIn's listeners run when it says so)
    const gErr = h('p', { class: 'gerr', role: 'alert' }), g = h('span', { class: 'g', 'aria-hidden': 'true' }); g.innerHTML = GOOGLE_G;
    const google = shell.google ? h('button', { type: 'button', class: 'google', onclick: async () => { gErr.textContent = ''; const r = await googleSignIn(lang); if (!r.ok) gErr.textContent = googleText(r, lang); } }, g, S.google) : null;
    who.append(svg('alert'), h('div', {}, h('p', {}, S.whoOff), h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'primary', onclick: () => open('login') }, S.signIn),
      h('button', { type: 'button', onclick: () => open('register') }, S.register), google), gErr, form));
    shell.openSignIn = open;
  }
  onAccountChange(({ user }) => {
    const was = shell.account?.username; shell.account = user; renderWho(); renderSave();
    if (user && user.username !== was) { shell.toast(S.signedIn(displayName(user, lang)), 4000); o.onSignedIn?.(user); }
  });
  /** Who plays, asked of the server: { accounts, user }. */
  shell.ready = accountState().then((st) => { shell.accounts = st.accounts; shell.google = st.google; shell.account = st.user; renderWho(); renderSave(); return st; });

  // ---------------------------------------------------------------- the mouse
  /** true: the game has the mouse (pointer lock), false: free, null: no game yet. */
  shell.setMouse = (locked) => {
    mouse.classList.toggle('on', locked === true); mouse.classList.toggle('wait', locked == null);
    mouse.querySelector('.ic').innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICON[locked ? 'lock' : 'mouse']}</svg>`;
    mouseText.textContent = locked == null ? S.mouseWait : locked ? S.mouseLocked : S.mouseFree;
    mouse.title = locked == null ? S.mouseWaitTitle : locked ? S.mouseLockedTitle : S.mouseFreeTitle;
    mouse.setAttribute('aria-label', mouse.title);
  };
  shell.setMouse(null);

  // ---------------------------------------------------------------- the game data loading in the background
  /**
   * A pill in the header while the game data loads in the background (src/vfs/data-client.js onProgress, every
   * runtime): { kind: 'ahead', done, total, finished } — the learned order —, { kind: 'whole', bytes, total, done } — the
   * whole game kept in this browser; gone once done.
   */
  const pills = {};
  let launching = false;
  shell.setData = (p) => {
    const kind = p.kind === 'whole' ? 'whole' : p.kind === 'launch' ? 'launch' : 'ahead';
    let pill = pills[kind];
    if (!pill) {
      pill = pills[kind] = h('span', { class: 'pill data', title: S[kind + 'Title'] }, h('span', {}, S[kind]), h('i', {}, h('u')), h('b'));
      extras.append(pill);
    }
    const frac = kind === 'whole' ? p.bytes / Math.max(1, p.total) : kind === 'launch' ? p.here / Math.max(1, p.bytes) : p.done / Math.max(1, p.total), pct = Math.min(100, Math.floor(frac * 100));
    pill.querySelector('u').style.width = pct + '%';
    pill.querySelector('b').textContent = kind === 'launch' ? S.launchLeft(p.seconds, p.wireLeft) : pct + ' %';
    if (kind === 'launch') {
      // (the way to playable said while it lasts: the learned order's own pill comes back after it)
      launching = !p.done && p.here < p.bytes;
      pill.hidden = !launching;
      if (pills.ahead) pills.ahead.hidden = launching || pills.ahead.dataset.over === '1';
      return;
    }
    if (kind === 'ahead') pill.dataset.over = p.finished || !p.total ? '1' : '';
    pill.hidden = kind === 'whole' ? !!p.done || p.stopped : !!p.finished || !p.total || launching;
  };
  mouse.onclick = () => o.onMouse?.();
  /** Follows the pointer lock of `doc` (the page's, or a frame's of the same origin). */
  shell.watchPointer = (doc = document) => {
    const upd = () => shell.setMouse(shell.running ? !!doc.pointerLockElement : null);
    doc.addEventListener('pointerlockchange', upd); upd();
    return upd;
  };

  // ---------------------------------------------------------------- the saves
  let saveState = { state: 'off' };
  const clock = (t) => new Date(t).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
  function renderSave() {
    const s = saveState, u = displayName(shell.account, lang);
    let cls = '', text = '', title = '', icon = 'cloud';
    if (shell.accounts === false) { text = S.saveLocal; title = S.saveLocalTitle; }
    else if (!shell.account) { cls = 'warn'; icon = 'alert'; text = S.saveOff; title = S.saveOffTitle; }
    else if (s.state === 'saving') { cls = 'busy'; text = S.saveSaving; title = S.saveSavingTitle; }
    else if (s.state === 'saved') { cls = 'ok'; icon = 'check'; text = S.saveSaved(clock(s.at)); title = S.saveSavedTitle(u, clock(s.at)); }
    else if (s.state === 'error') { cls = 'bad'; icon = 'alert'; text = S.saveError; title = S.saveErrorTitle(s.message ?? '?'); }
    else if (s.state === 'conflict') { cls = 'bad'; icon = 'alert'; text = S.saveConflict; title = S.saveConflictTitle; }
    else if (s.state === 'toobig') { cls = 'bad'; icon = 'alert'; text = S.saveTooBig; title = S.saveTooBigTitle; }
    else if (s.state === 'server') { cls = 'ok'; icon = 'check'; text = S.saveServer; title = S.saveServerTitle(u); }
    else { text = `${S.saveIdle} · ${u}`; title = S.saveIdleTitle(u); }
    save.className = 'pill save ' + cls; save.title = title; save.setAttribute('aria-label', title); saveText.textContent = text;
    save.querySelector('.ic').innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICON[icon]}</svg>`;
  }
  /** A CloudSave status (cloud-sync.js), or the runtime's own: { state: off|idle|saving|saved|error|conflict|toobig, ... }. */
  shell.setSave = (status) => { saveState = status ?? { state: 'off' }; renderSave(); };
  save.onclick = async () => {
    const cloud = o.saves?.();
    if (!shell.account && shell.accounts) { shell.showLoaderSignIn?.(); return; }
    if (saveState.state === 'conflict' && cloud) { await shell.resolveConflict(cloud); return; }
    if (saveState.state === 'error' && cloud) cloud.push();
    else openDataManager('cloud', save);
  };
  /** Not signed in, from the header: the account window (the loading screen's form is gone with it). */
  shell.showLoaderSignIn = () => openDataManager('account', save);
  /** The player chooses between the account's save and this browser's: the CloudSave settles it. */
  shell.resolveConflict = async (cloud) => {
    const choice = await shell.ask({ title: S.conflictTitle, text: S.conflictText(o.title), buttons: [{ value: 'account', label: S.conflictAccount, primary: true }, { value: 'device', label: S.conflictDevice }] });
    if (choice) await cloud.resolve(choice);
    return choice;
  };

  // ---------------------------------------------------------------- the frame rate
  /** samples: [{ fps, p99, max }] every ~0.5 s (the last two shown, the last minute drawn); mode: 'loading', 'paused' or 'running'. */
  shell.setFps = (samples, mode = 'running', extra = '') => {
    const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
    if (mode === 'loading') { fpsEl.textContent = '…'; fpsEl.className = 'fps'; sub.textContent = S.loadingShort + (extra ? '\n' + extra : ''); }
    else if (mode === 'paused') { fpsEl.textContent = '❚❚'; fpsEl.className = 'fps'; sub.textContent = S.paused; }
    else {
      const last = samples.slice(-2), f = last.reduce((a, s) => a + s.fps, 0) / Math.max(1, last.length);
      fpsEl.textContent = f.toFixed(0); fpsEl.className = 'fps ' + (f >= 29.5 ? 'good' : f >= 20 ? 'warn' : 'bad');
      sub.textContent = `p99 ${ms(Math.max(0, ...last.map((s) => s.p99 ?? 0)))}\nmax ${ms(Math.max(0, ...last.map((s) => s.max ?? 0)))}`;
    }
    drawGraph(graph, mode === 'running' ? samples : []);
  };
  shell.drawGraph = drawGraph;

  // ---------------------------------------------------------------- passing messages, questions
  const toastEl = h('div', { id: 'toast', class: 'hidden' });
  let toastTimer = null;
  shell.toast = (text, ms = 5000) => {
    if (o.headless) return;
    toastEl.textContent = text; toastEl.classList.remove('hidden'); toastEl.style.opacity = '1';
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; setTimeout(() => toastEl.classList.add('hidden'), 700); }, ms);
  };
  const askEl = h('div', { id: 'ask', class: 'hidden', role: 'dialog', 'aria-modal': 'true' });
  /** A question: resolves to the value of the button chosen, null when dismissed (Escape, outside). */
  shell.ask = ({ title, text, buttons }) => new Promise((resolve) => {
    if (document.pointerLockElement) document.exitPointerLock();
    const done = (v) => { askEl.classList.add('hidden'); askEl.replaceChildren(); removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done(null); } else if (!askEl.contains(e.target)) { e.stopImmediatePropagation(); } };
    addEventListener('keydown', onKey, true);
    const btns = buttons.map((b) => h('button', { type: 'button', class: b.primary ? 'primary' : b.danger ? 'danger' : '', onclick: () => done(b.value) }, b.label));
    askEl.replaceChildren(h('div', { class: 'card' }, h('h3', {}, title), text ? h('p', {}, text) : null, h('div', { class: 'acts' }, btns)));
    askEl.onclick = (e) => { if (e.target === askEl) done(null); };
    for (const type of ['mousedown', 'mouseup', 'click', 'keyup']) askEl.addEventListener(type, (e) => e.stopPropagation());
    askEl.classList.remove('hidden'); (btns.find((b) => b.classList.contains('primary')) ?? btns[0])?.focus();
  });
  const soundEl = h('button', { id: 'soundHint', type: 'button', class: 'hidden' }, svg('sound'), h('span', {}, S.soundOff));
  shell.sound = soundEl;

  // ---------------------------------------------------------------- a display problem reported
  /**
   * The player reports a display problem (the header's button, or Ctrl+Shift+F — the header is hidden in full screen;
   * the keys never reach the game): the runtime records it (onReport: src/web/screen-report.js and the renderer's
   * half, src/shared/display-report.js) and sends it. One at a time, one per REPORT_GAP_MS; nothing is shown over the
   * game while it records (an overlay would change how the page is composited) — the button says it; then the sending
   * and its outcome as passing messages ("Merci, envoyé").
   */
  let reporting = false, reportedAt = -Infinity;
  shell.report = async () => {
    if (!o.onReport) return;
    if (reporting) { shell.toast(S.reportBusy, 3000); return; }
    const wait = reportedAt + REPORT_GAP_MS - Date.now();
    if (wait > 0) { shell.toast(S.reportWait(Math.ceil(wait / 1000)), 4000); return; }
    reporting = true; reportedAt = Date.now();
    reportBtn?.classList.add('busy'); if (reportBtn) reportBtn.title = S.reportRecording;
    let r;
    try { r = await o.onReport({ recorded: () => shell.toast(S.reportSending, 30000) }); } catch (e) { r = { ok: false, why: e?.message ?? String(e) }; }
    reporting = false;
    reportBtn?.classList.remove('busy'); if (reportBtn) reportBtn.title = S.reportTitle;
    if (r?.again) reportedAt = -Infinity; // (nothing was sent: the player may try again at once)
    shell.toast(r?.ok ? S.reportSent : S.reportFailed(r?.why ?? '?'), r?.ok ? 4000 : 8000);
  };
  if (o.onReport && !o.headless) {
    let ours = false; // (the F of a shortcut kept from the game: its key up too)
    addEventListener('keydown', (e) => {
      if (e.code !== 'KeyF' || !e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return;
      e.preventDefault(); e.stopImmediatePropagation(); ours = true;
      if (!e.repeat) shell.report();
    }, true);
    addEventListener('keyup', (e) => { if (ours && e.code === 'KeyF') { ours = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  }

  // ---------------------------------------------------------------- full screen, back to the games
  full.onclick = async (e) => {
    e.preventDefault();
    if (o.onFullscreen) return o.onFullscreen();
    try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { return; }
    await lockKeys();
  };
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) navigator.keyboard?.unlock?.(); });
  let quitting = false;
  /**
   * Back to the game list: asked first while a game runs — unless the game itself asked to quit (`ask: false`: its own
   * Quit Game, nothing in play to lose) —; the runtime saves (onQuit) before the page goes.
   */
  shell.quit = async ({ ask = true } = {}) => {
    if (quitting) return;
    if (ask && shell.running && !o.headless) {
      const signedIn = !!shell.account;
      const ok = await shell.ask({ title: S.quitTitle(o.title), text: signedIn ? S.quitSaved : S.quitLocal, buttons: [{ value: true, label: S.quit, primary: true }, { value: false, label: S.stay }] });
      if (!ok) return;
    }
    quitting = true; games.disabled = true;
    try {
      shell.toast(S.quitSaving, 20000);
      const saved = await o.onQuit?.();
      if (saved === false && shell.account && !(await shell.ask({ title: S.quitTitle(o.title), text: S.quitFailed, buttons: [{ value: true, label: S.quit, danger: true }, { value: false, label: S.stay }] }))) { quitting = false; games.disabled = false; return; }
    } catch (e) { console.error(e); }
    location.href = '/?menu';
  };
  games.onclick = home.onclick = (e) => { e.preventDefault(); shell.quit(); };
  /** The runtime's save before the page goes, without the question nor the navigation: how the bench suite (bench-suite.js) leaves a game. */
  shell.save = async () => { try { return await o.onQuit?.(); } catch (e) { console.error(e); return false; } };
  globalThis.orthrosShell ??= shell; // (the page's shell, for the bench suite around it)
  // (out of full screen the browser keeps its shortcuts: a page left with Ctrl or ⌘ held while the game runs — Ctrl+W,
  // Ctrl+R in the middle of a fight — asks first; watchKeys(doc): a frame's document the game's keys go to)
  let held = false;
  shell.watchKeys = (doc) => {
    const note = (e) => { held = e.ctrlKey || e.metaKey; };
    doc.addEventListener('keydown', note, true); doc.addEventListener('keyup', note, true);
    doc.defaultView?.addEventListener('blur', () => { held = false; });
  };
  shell.watchKeys(document);
  addEventListener('beforeunload', (e) => { if (held && shell.running && !quitting && !o.headless) { e.preventDefault(); e.returnValue = ''; } });
  // (the header and its windows keep their clicks: the game under them never sees them)
  for (const type of ['mousedown', 'mouseup', 'click', 'contextmenu', 'wheel']) bar.addEventListener(type, (e) => e.stopPropagation());

  if (!o.headless) document.body.append(loader, bar, toastEl, askEl, soundEl);
  else document.body.classList.add('nobar');
  return shell;
}

/** The frame rate of the last minute (120 samples) against 30 fps, the frames over 50 ms marked in red above. */
export function drawGraph(cv, samples) {
  const g = cv.getContext('2d'), w = cv.width, ht = cv.height, top = 60, span = 120;
  const y = (v) => ht - 1 - Math.min(v, top) / top * (ht - 2);
  g.clearRect(0, 0, w, ht); g.fillStyle = 'rgba(255,255,255,0.04)'; g.fillRect(0, 0, w, ht);
  g.strokeStyle = 'rgba(255,255,255,0.25)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, y(30)); g.lineTo(w, y(30)); g.stroke(); g.setLineDash([]);
  const shown = samples.slice(-span), x0 = w - shown.length * (w / span);
  g.strokeStyle = '#8fd18f'; g.beginPath();
  shown.forEach((p, i) => { const x = x0 + i * (w / span); if (i) g.lineTo(x, y(p.fps)); else g.moveTo(x, y(p.fps)); });
  g.stroke();
  g.fillStyle = '#ff6b6b'; shown.forEach((p, i) => { if ((p.max ?? 0) > 50) g.fillRect(x0 + i * (w / span), 0, 2, 4); });
}
