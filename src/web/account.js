// The Orthros account: the only identity of a player, on the home screen and on every game page (Windows games,
// browser ports). Who is signed in, signing in / up / out, and the accounts API's messages in the page's language.
// (The API itself: src/server/accounts.js; it answers in French, translated here for the English pages.)

const ERR_EN = {
  'Erreur de connexion.': 'Connection error.',
  'Origine refusée.': 'Origin refused.', 'Origine requise.': 'Origin required.', 'Trop de tentatives. Réessaie plus tard.': 'Too many attempts. Try again later.', 'Trop de tentatives.': 'Too many attempts.',
  'Identifiant : 3 à 32 caractères, lettres, chiffres, point, tiret ou souligné.': 'Username: 3 to 32 characters, letters, digits, dot, dash or underscore.',
  'Le mot de passe doit contenir de 10 à 128 caractères.': 'The password must be 10 to 128 characters long.', 'Cet identifiant est déjà pris.': 'This username is already taken.',
  'Identifiant ou mot de passe incorrect.': 'Wrong username or password.', 'Connexion requise.': 'Sign-in required.', 'Le nouveau mot de passe doit contenir de 10 à 128 caractères.': 'The new password must be 10 to 128 characters long.',
  'Mot de passe actuel incorrect.': 'Current password is wrong.', 'Mot de passe incorrect.': 'Wrong password.', 'Introuvable.': 'Not found.', 'Jeu introuvable.': 'Game not found.', 'Sauvegarde introuvable.': 'Save not found.',
  'Trop d’envois. Réessaie dans une minute.': 'Too many uploads. Try again in a minute.', 'Version de départ invalide.': 'Invalid starting version.', 'Sauvegarde trop volumineuse.': 'Save too large.',
  'Fichier de sauvegarde invalide.': 'Invalid save file.', 'Contenu de sauvegarde invalide.': 'Invalid save content.', 'Une autre sauvegarde existe en ligne.': 'Another save exists online.',
  'Espace cloud plein (512 Mo). Supprime une ancienne copie en ligne.': 'Cloud space full (512 MB). Delete an old online copy.', 'L’espace cloud du site est plein.': 'The site’s cloud space is full.', 'Méthode refusée.': 'Method not allowed.',
  'Le compte actif a changé. Relance le jeu depuis ton compte.': 'The signed-in account changed. Start the game again from your account.',
  'Crée un compte Orthros ou connecte-toi pour jouer en multijoueur.': 'Create an Orthros account or sign in to play multiplayer.',
  'Saisis ton identifiant pour confirmer.': 'Type your username to confirm.', 'Trop de favoris.': 'Too many favourites.', 'Connexion avec Google indisponible.': 'Google sign-in is unavailable.',
  'Définis d’abord un mot de passe : sans Google, ce sera ta seule façon de te connecter.': 'Set a password first: without Google, it will be your only way to sign in.',
  'Code inconnu.': 'Unknown code.', 'Ce code n’est plus valable.': 'This code is no longer valid.', 'Ce code a expiré.': 'This code has expired.',
  'Ce code a déjà servi autant de fois que prévu.': 'This code has already been used as many times as allowed.', 'Retire d’abord ce jeu de tes favoris.': 'Remove this game from your favourites first.',
  'Réservé à l’administration.': 'For the administration only.', 'Choisis d’abord un nom pour ton compte.': 'Choose a name for your account first.',
};
/** A message of the accounts API in language `lang` (the API's own text is French). */
export const errorText = (message, lang) => (lang === 'fr' ? message : ERR_EN[message] ?? message);

/** An answer of the accounts API: its JSON, or an Error carrying its message (in `lang`) and HTTP status. */
export async function accountFetch(path, { method = 'GET', body, lang = 'en', headers = {} } = {}) {
  let response;
  try {
    response = await fetch(path, { method, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
  } catch { const e = new Error(lang === 'fr' ? 'Erreur de connexion.' : 'Connection error.'); e.status = 0; throw e; }
  if (!response.ok) {
    let message = null; try { message = (await response.json()).error; } catch { /* not JSON */ }
    const e = new Error(errorText(message, lang) || (lang === 'fr' ? 'Erreur de connexion.' : 'Connection error.')); e.status = response.status; throw e;
  }
  return response.json();
}

let current = null, google = false, library = false;
/** The /api/config the page already asked (main.js), or null: not asked a second time for the account. */
let pageConfig = null;
export const giveConfig = (asked) => { pageConfig = asked; };
/** The player the page last knew (a guest account named or signed in to another: its browser's records follow — rekey). */
let lastUser = null;
/** The signed-in player's favourite and hidden games as the server last said (null: to ask it) — favoriteGames, hiddenGames. */
let favorites = null, hidden = null;
const listeners = new Set();
/**
 * The server's accounts and who is signed in: { accounts: whether this server has accounts, google: whether it signs in
 * with Google, library: whether each player has a library of the games given to them (codes, D170), user: { username,
 * google: address | true | null, password: whether one is set, admin?: true } | null }.
 * Asked once per page (`fresh`: asked again).
 */
export function accountState({ fresh = false } = {}) {
  if (!current || fresh) {
    current = (async () => {
      const config = (await pageConfig) ?? await fetch('/api/config', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
      if (!config.accounts) return { accounts: false, google: false, library: false, user: null };
      google = !!config.google; library = !!config.library;
      try {
        const r = await accountFetch('/api/account');
        favorites = r.user ? r.favorites ?? null : null; // (they come with the answer: the library is ordered at once)
        hidden = r.user ? r.hidden ?? null : null;
        lastUser = r.user ?? null;
        return { accounts: true, google, library, user: r.user ?? null };
      } catch { return { accounts: true, google, library, user: null }; }
    })();
  }
  return current;
}
/** The signed-in player's favourite games (the catalog's game ids, in the order starred); [] when nobody is signed in. */
export async function favoriteGames() {
  if (!(await accountState()).user) return [];
  favorites ??= (await accountFetch('/api/account/favorites')).favorites;
  return [...favorites];
}
/** Star (`on`) or unstar game `id` on the account: resolves to the favourites as they now are, rejects with a readable Error. */
export async function setFavorite(id, on, lang = 'en') {
  favorites = (await accountFetch(`/api/account/favorites/${encodeURIComponent(id)}`, { method: on ? 'PUT' : 'DELETE', lang })).favorites;
  return [...favorites];
}
/** The games the signed-in player hid from the home screen (game ids); [] when nobody is signed in. */
export async function hiddenGames() {
  if (!(await accountState()).user) return [];
  hidden ??= (await accountFetch('/api/account/hidden')).hidden;
  return [...hidden];
}
/** Hide (`on`) or show again game `id`: resolves to the hidden games as they now are, rejects with a readable Error. */
export async function setHidden(id, on, lang = 'en') {
  hidden = (await accountFetch(`/api/account/hidden/${encodeURIComponent(id)}`, { method: on ? 'PUT' : 'DELETE', lang })).hidden;
  return [...hidden];
}
/**
 * Enter an access code: resolves to { added: [game ids new to the library], groups: [names], user? } — `user`: the
 * guest account made for a visitor without one (D173; the caller tells the page: accountChanged) —, rejects with a
 * readable Error.
 */
export const redeemCode = (code, lang = 'en') => accountFetch('/api/account/redeem', { method: 'POST', body: { code }, lang });
/** Told of every sign-in and sign-out made on this page: fn({ accounts, user }). Returns the unsubscribe. */
export function onAccountChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** A player's name as the pages show it: a guest account's is "Guest" (its own is no name: '~' and hex, D173). */
export const displayName = (user, lang = 'en') => (!user ? '' : user.guest ? (lang === 'fr' ? 'Invité' : 'Guest') : user.username);
/**
 * A guest account become `to` (named, or signed in to another account — its saves now that account's): this
 * browser's sync records of the guest's name follow (cloud-sync.js `orthros.sync.<name>.<game>`, `orthros.owner.<game>`),
 * so that its profiles stay the player's own — an account's own record of a game, when there is one, is kept.
 */
function rekey(from, to) {
  try {
    const keys = []; for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
    for (const k of keys) {
      if (k.startsWith(`orthros.sync.${from}.`)) {
        const dest = `orthros.sync.${to}.${k.slice(`orthros.sync.${from}.`.length)}`;
        if (localStorage.getItem(dest) === null) localStorage.setItem(dest, localStorage.getItem(k));
        localStorage.removeItem(k);
      } else if (k.startsWith('orthros.owner.') && localStorage.getItem(k) === from) localStorage.setItem(k, to);
    }
  } catch { /* storage off */ }
}
function changed(user) {
  if (lastUser?.guest && user && user.username !== lastUser.username) rekey(lastUser.username, user.username);
  lastUser = user ?? null;
  current = Promise.resolve({ accounts: true, google, library, user });
  favorites = null; hidden = null; // (another player, or none: theirs asked again)
  for (const fn of listeners) { try { fn({ accounts: true, google, library, user }); } catch (e) { console.error(e); } }
  return user;
}
/** Sign in (`mode` 'login') or create the account ('register'); resolves to the user, rejects with a readable Error. */
export async function signIn(mode, username, password, lang = 'en') {
  const result = await accountFetch('/api/account/' + (mode === 'register' ? 'register' : 'login'), { method: 'POST', body: { username, password }, lang });
  return changed(result.user);
}
export async function signOut(lang = 'en') {
  await accountFetch('/api/account/logout', { method: 'POST', lang });
  changed(null);
}
/**
 * Sign in or create the account with Google (`link`: Google added to the signed-in account), in a small window: the page
 * keeps running, the window tells its outcome over a channel of the origin (its opener is cut off by the pages'
 * cross-origin isolation) and closes. A blocked window: the whole page goes to Google and comes back.
 * Resolves to the outcome: { result: 'signed-in' | 'linked' | 'cancelled' | 'taken' | 'hasOther' | 'failed' | …, ok, username? }
 * — never when the player just closes the window.
 */
export function googleSignIn(lang = 'en', { link = false } = {}) {
  const flow = Math.random().toString(36).slice(2, 12).padEnd(8, '0');
  const q = new URLSearchParams({ lang, flow, ...(link ? { link: '1' } : {}) });
  const w = 480, ht = 680, left = Math.max(0, screenX + (outerWidth - w) / 2), top = Math.max(0, screenY + (outerHeight - ht) / 2);
  const channel = new BroadcastChannel('orthros-account');
  const win = window.open(`/api/account/google/start?${q}&popup=1`, 'orthros-google', `popup,width=${w},height=${ht},left=${Math.round(left)},top=${Math.round(top)}`);
  if (!win) { channel.close(); location.assign(`/api/account/google/start?${q}&back=${encodeURIComponent(location.pathname + location.search)}`); return new Promise(() => {}); }
  return new Promise((resolve) => {
    channel.onmessage = async (e) => {
      if (e.data?.type !== 'google' || e.data.flow !== flow) return;
      channel.close();
      if (e.data.ok) { const st = await accountState({ fresh: true }); changed(st.user); }
      resolve(e.data);
    };
  });
}
/** What a Google outcome says to the player, in `lang`. */
export function googleText(outcome, lang) {
  const fr = lang === 'fr';
  const T = { cancelled: fr ? 'Connexion avec Google annulée.' : 'Google sign-in cancelled.', taken: fr ? 'Ce compte Google est déjà lié à un autre compte Orthros.' : 'This Google account is already linked to another Orthros account.',
    hasOther: fr ? 'Ton compte Orthros est déjà lié à un autre compte Google.' : 'Your Orthros account is already linked to another Google account.',
    linked: fr ? 'Compte Google lié.' : 'Google account linked.', expired: fr ? 'La demande a expiré. Recommence.' : 'The request expired. Try again.' };
  return T[outcome.result] ?? (fr ? 'Google n’a pas pu confirmer ton identité. Réessaie.' : 'Google could not confirm who you are. Try again.');
}
/** The Google « G », for the buttons (Google's sign-in branding). */
export const GOOGLE_G = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
/** Signed in or out elsewhere on this page (the data window): the listeners told. */
export const accountChanged = (user) => changed(user);
