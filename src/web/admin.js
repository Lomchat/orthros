// The administration's page (admin.html, DECISIONS.md D170): the players — their libraries, groups, codes used and
// saves —, the access codes, the groups and the games. Everything comes from /api/admin/state (src/server/library.js);
// each change is answered with the new state, drawn again. The page speaks French: it is the owner's.
import { h } from './dom.js';

const $ = (id) => document.getElementById(id);
const DAY = 24 * 60 * 60 * 1000;
let state = null, tab = 'players', selected = null, detail = null, query = '', showTests = false;

// ---------------------------------------------------------------- the API
async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, { method, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) {
    let message = null; try { message = (await r.json()).error; } catch { /* not JSON */ }
    if (r.status === 401) location.href = '/';
    throw new Error(message || `Erreur ${r.status}`);
  }
  return r.json();
}
/** A change: the server's new state drawn, `ok` told; a refusal told, nothing else changed. Resolves to whether it went through. */
async function change(path, opts, ok) {
  try { state = (await api(path, opts)).state; render(); if (ok) toast(ok); return true; } catch (e) { toast(e.message, true); return false; }
}

// ---------------------------------------------------------------- words and numbers
const dateFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const date = (t) => (t ? dateFmt.format(t) : '—');
const when = (t) => (t ? timeFmt.format(t) : '—');
function ago(t) {
  if (!t) return 'jamais';
  const s = (Date.now() - t) / 1000;
  if (s < 90) return 'à l’instant';
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  if (s < 30 * 86400) return `il y a ${Math.round(s / 86400)} j`;
  return date(t);
}
function bytes(n) {
  if (!n) return '0';
  const u = ['o', 'Ko', 'Mo', 'Go']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i ? 1 : 0).replace('.', ',')} ${u[i]}`;
}
const plural = (n, one, many = one + 's') => `${n} ${n > 1 ? many : one}`;
const isTest = (p) => /^qa-check-/.test(p.username);
/** A player's name as shown: a guest account's (D173) has none of its own — "Invité" and its id's end. */
const nameOf = (p) => (p.guest ? `Invité ${p.username.slice(1, 5)}` : p.username);

// ---------------------------------------------------------------- the state's lookups
const game = (id) => state.games.find((g) => g.id === id);
const gameTitle = (id) => game(id)?.title ?? id;
const group = (id) => state.groups.find((g) => g.id === id);
const code = (id) => state.codes.find((c) => c.id === id);
const player = (id) => state.players.find((p) => p.id === id);
const byTitle = (a, b) => gameTitle(a).localeCompare(gameTitle(b), 'fr');
/** Where a game or a group came from: the administration, a code, the accounts of before. */
function sourceText(source) {
  if (source === 'admin') return 'donné par l’administration';
  if (source === 'migration') return 'compte d’avant les codes';
  if (source?.startsWith('code:')) { const c = code(source.slice(5)); return c ? `code ${c.code}` : 'code supprimé'; }
  return source ?? '';
}
/** A player's games: game id -> the ways they have it ([{ kind: 'direct' | 'group', source | group }]). Null: every game (administration). */
function accessOf(p) {
  if (p.admin) return null;
  const out = new Map(), add = (g, how) => { if (!out.has(g)) out.set(g, []); out.get(g).push(how); };
  for (const d of p.games) add(d.game, { kind: 'direct', source: d.source });
  for (const m of p.groups) for (const g of group(m.group)?.games ?? []) add(g, { kind: 'group', group: m.group });
  return out;
}
/** The people a code served — its accounts, guest accounts included: the count `maxUses` limits. */
const usedBy = (c) => c.uses.length;
function codeStatus(c) {
  if (c.disabled) return ['Désactivé', 'off'];
  if (c.expiresAt && c.expiresAt <= Date.now()) return ['Expiré', 'off'];
  if (c.maxUses !== null && usedBy(c) >= c.maxUses) return ['Épuisé', 'warn'];
  return ['Actif', 'ok'];
}
/** A code's invitation link: the server's address for them (--share-origin: a front's), else this page's. */
const inviteLink = (c) => `${state.shareOrigin || location.origin}/?code=${encodeURIComponent(c.code)}`;
function avatar(name) {
  let x = 0; for (const ch of name) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = (x % 50) + 10; // (amber to blood: the hound's colours)
  return h('span', { class: 'ox-avatar', style: `--c1:hsl(${hue + 20} 95% 68%);--c2:hsl(${hue} 80% 38%)`, 'aria-hidden': 'true' }, name[0].toUpperCase());
}
const chip = (text, kind = '', extra = {}) => h('span', { class: `ox-chip ${kind}`, title: extra.title ?? text }, text, extra.remove ? h('button', { type: 'button', 'aria-label': extra.removeLabel ?? 'Retirer', title: extra.removeLabel ?? 'Retirer', onclick: (e) => { e.stopPropagation(); extra.remove(); } }, '×') : null);
const btn = (text, onclick, kind = '', attrs = {}) => h('button', { type: 'button', class: `ox-btn ${kind}`, onclick, ...attrs }, text);

// ---------------------------------------------------------------- toasts and the window
function toast(text, error = false) {
  const el = h('div', { class: 'ox-toast' + (error ? ' error' : '') }, text);
  $('oxToasts').append(el);
  setTimeout(() => el.remove(), error ? 6000 : 3200);
}
/** The window, with `build(form, close)`'s content; resolves to what close was given (undefined: dismissed). */
function modal(build) {
  const dlg = $('oxModal');
  return new Promise((resolve) => {
    let result;
    const close = (value) => { result = value; dlg.close(); };
    const form = h('form', { method: 'dialog' });
    build(form, close);
    dlg.replaceChildren(form);
    dlg.onclose = () => resolve(result);
    dlg.showModal();
    form.querySelector('input:not([type=checkbox]), textarea')?.focus();
  });
}
const confirmBox = (title, text, ok = 'Confirmer', danger = true) => modal((form, close) => {
  form.append(h('h3', {}, title), h('p', {}, text), h('div', { class: 'actions' }, btn('Annuler', () => close(false), 'ghost'), btn(ok, () => close(true), danger ? 'danger' : 'primary')));
});
/** Checkboxes of `items` ([{ value, label }]) named `name`, `checked` the ones given. */
const checks = (name, items, checked) => h('div', { class: 'ox-checks' }, items.length ? items.map((it) => h('label', {}, h('input', { type: 'checkbox', name, value: it.value, checked: checked.includes(it.value) }), it.label)) : h('span', { class: 'ox-muted' }, 'Aucun pour l’instant.'));
/** A form's field: its label, its control (a list of boxes or a control with a button: a group, never a label within a label), its help. */
const field = (label, input, help) => h(['INPUT', 'TEXTAREA', 'SELECT'].includes(input.tagName) ? 'label' : 'div', { class: 'ox-field', ...(input.tagName === 'DIV' ? { role: 'group', 'aria-label': label } : {}) }, h('span', {}, label), input, help ? h('small', {}, help) : null);
const gameItems = () => [...state.games].sort((a, b) => a.title.localeCompare(b.title, 'fr')).map((g) => ({ value: g.id, label: g.title }));
const groupItems = () => state.groups.map((g) => ({ value: g.id, label: g.name }));
const values = (form, name) => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((i) => i.value);

// ---------------------------------------------------------------- drawing
function render() {
  if (!state) return;
  $('oxMe').textContent = `connecté : ${state.me}`;
  renderStats(); renderTabs();
  const panel = $('oxPanel');
  panel.replaceChildren(...({ players: playersTab, codes: codesTab, groups: groupsTab, games: gamesTab }[tab])());
  if (selected) renderDrawer();
}
function renderStats() {
  const real = state.players.filter((p) => !isTest(p) && !p.guest), guests = state.players.filter((p) => p.guest).length;
  const active = real.filter((p) => p.lastSeenAt && p.lastSeenAt > Date.now() - 7 * DAY).length;
  const live = state.codes.filter((c) => codeStatus(c)[1] === 'ok').length;
  const saveBytes = state.players.reduce((t, p) => t + p.saves.bytes, 0);
  const stat = (n, label, sub, i) => h('div', { class: 'ox-stat', style: `animation-delay:${i * 60}ms` }, h('span', {}, label), h('b', {}, String(n)), h('small', {}, sub));
  $('oxStats').replaceChildren(
    stat(real.length, 'Joueurs', `+ ${plural(guests, 'invité')} · ${plural(state.players.filter(isTest).length, 'compte')} de test`, 0),
    stat(active, 'Actifs', 'ces 7 derniers jours', 1),
    stat(live, 'Codes actifs', `sur ${state.codes.length}`, 2),
    stat(state.groups.length, 'Groupes', plural(state.groups.reduce((t, g) => t + g.members.length, 0), 'membre'), 3),
    stat(state.games.length, 'Jeux', plural(state.games.reduce((t, g) => t + g.versions.length, 0), 'version'), 4),
    stat(bytes(saveBytes), 'Sauvegardes', 'en ligne, tous comptes', 5));
}
function renderTabs() {
  const tabs = [['players', 'Joueurs', state.players.filter((p) => showTests || !isTest(p)).length], ['codes', 'Codes', state.codes.length], ['groups', 'Groupes', state.groups.length], ['games', 'Jeux', state.games.length]];
  $('oxTabs').replaceChildren(...tabs.map(([id, label, n]) => h('button', { type: 'button', class: 'ox-tab', role: 'tab', 'aria-selected': String(tab === id),
    onclick: () => { tab = id; location.hash = id; render(); } }, label, h('span', { class: 'n' }, String(n)))));
}

// ---- players
function playersTab() {
  const search = h('input', { class: 'ox-input', type: 'search', placeholder: 'Chercher un joueur…', value: query, 'aria-label': 'Chercher un joueur' });
  search.oninput = () => { query = search.value; const body = $('oxPlayers'); if (body) body.replaceChildren(...playerRows()); };
  const tests = h('label', { class: 'ox-muted', style: 'display:flex;gap:6px;align-items:center;font-size:13px;cursor:pointer' }, h('input', { type: 'checkbox', checked: showTests, onchange: (e) => { showTests = e.target.checked; render(); } }), 'Comptes de test');
  return [h('div', { class: 'ox-bar' }, search, h('span', { class: 'grow' }), tests),
    h('table', { class: 'ox-table' }, h('thead', {}, h('tr', {}, ...['Joueur', 'Bibliothèque', 'Groupes', 'Codes', 'Sauvegardes', 'Vu', 'Créé'].map((t) => h('th', {}, t)))),
      h('tbody', { id: 'oxPlayers' }, ...playerRows()))];
}
function playerRows() {
  const q = query.trim().toLowerCase();
  const list = state.players.filter((p) => (showTests || !isTest(p)) && (!q || nameOf(p).toLowerCase().includes(q) || p.username.includes(q) || String(p.google ?? '').toLowerCase().includes(q)))
    .sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
  if (!list.length) return [h('tr', {}, h('td', { colspan: 7, class: 'ox-empty' }, 'Aucun joueur.'))];
  return list.map((p) => {
    const access = accessOf(p);
    const row = h('tr', { class: 'ox-row' + (selected === p.id ? ' on' : ''), tabindex: 0, onclick: () => openPlayer(p.id), onkeydown: (e) => { if (e.key === 'Enter') openPlayer(p.id); } },
      h('td', {}, h('div', { class: 'ox-who' }, avatar(nameOf(p)), h('div', {}, h('b', {}, nameOf(p), p.admin || p.guest ? ' ' : '', p.admin ? chip('admin', 'admin') : p.guest ? chip('invité', 'warn', { title: 'Compte invité : fait par un code sans compte, lié à un navigateur, sans nom tant que le joueur n’en choisit pas' }) : null), h('small', {}, p.guest ? 'sans nom ni mot de passe' : p.google && p.google !== true ? p.google : p.password ? 'mot de passe' : '—')))),
      h('td', {}, access === null ? chip('tous les jeux', 'admin') : h('span', { class: 'ox-num' }, plural(access.size, 'jeu', 'jeux'))),
      h('td', {}, h('div', { class: 'ox-chips' }, ...p.groups.map((m) => chip(group(m.group)?.name ?? '?', 'group')))),
      h('td', {}, h('div', { class: 'ox-chips' }, ...p.codes.map((u) => chip(code(u.code)?.code ?? 'supprimé', 'code')))),
      h('td', { class: 'ox-num' }, p.saves.games ? `${plural(p.saves.games, 'jeu', 'jeux')} · ${bytes(p.saves.bytes)}` : '—'),
      h('td', { class: 'ox-num', title: when(p.lastSeenAt) }, ago(p.lastSeenAt)),
      h('td', { class: 'ox-num' }, date(p.createdAt)));
    return row;
  });
}
async function openPlayer(id) {
  selected = id; detail = null;
  render(); $('oxDrawer').classList.add('open'); $('oxDrawer').setAttribute('aria-hidden', 'false');
  try { const d = (await api(`/api/admin/players/${id}`)).player; if (selected === id) { detail = d; renderDrawer(); } } catch (e) { toast(e.message, true); }
}
function closeDrawer() {
  selected = null; detail = null;
  $('oxDrawer').classList.remove('open'); $('oxDrawer').setAttribute('aria-hidden', 'true');
  for (const r of document.querySelectorAll('.ox-row.on')) r.classList.remove('on');
}
function renderDrawer() {
  const p = player(selected); if (!p) { closeDrawer(); return; }
  const access = accessOf(p), base = `/api/admin/players/${p.id}`;
  const sect = (title, ...kids) => h('section', { class: 'ox-sect' }, h('h4', {}, title), ...kids);
  const kv = (...pairs) => h('div', { class: 'ox-kv' }, ...pairs.flatMap(([k, v]) => [h('span', {}, k), h('div', {}, v)]));
  // the library: each game and how they have it; the games given directly can be taken back
  let library;
  if (access === null) library = [h('p', { class: 'ox-muted' }, 'Administration : tous les jeux, toujours.')];
  else {
    const missing = state.games.filter((g) => !access.has(g.id)).sort((a, b) => a.title.localeCompare(b.title, 'fr'));
    const pick = h('select', { class: 'ox-select', 'aria-label': 'Jeu à donner' }, h('option', { value: '' }, missing.length ? 'Choisir un jeu…' : 'Il a déjà tous les jeux'), ...missing.map((g) => h('option', { value: g.id }, g.title)));
    library = [
      access.size ? h('ul', { class: 'ox-list' }, ...[...access.keys()].sort(byTitle).map((g) => {
        const ways = access.get(g), direct = ways.find((w) => w.kind === 'direct');
        return h('li', {}, h('div', { class: 'grow' }, h('b', {}, gameTitle(g)), h('small', {}, ways.map((w) => (w.kind === 'direct' ? sourceText(w.source) : `groupe ${group(w.group)?.name ?? '?'}`)).join(' · '))),
          direct ? btn('Retirer', async () => { if (await confirmBox(`Retirer ${gameTitle(g)} ?`, `${p.username} ne pourra plus y jouer${ways.length > 1 ? ' (sauf par ses groupes)' : ''}. Ses sauvegardes restent.`, 'Retirer')) change(`${base}/games/${encodeURIComponent(g)}`, { method: 'DELETE' }, 'Jeu retiré.'); }, 'small danger') : null);
      })) : h('p', { class: 'ox-muted' }, 'Aucun jeu : sa bibliothèque est vide.'),
      h('div', { class: 'ox-add' }, pick, btn('Donner', () => { if (pick.value) change(`${base}/games/${encodeURIComponent(pick.value)}`, { method: 'PUT' }, `${gameTitle(pick.value)} donné à ${p.username}.`); }, 'primary small', { disabled: !missing.length })),
    ];
  }
  const others = state.groups.filter((g) => !p.groups.some((m) => m.group === g.id));
  const groupPick = h('select', { class: 'ox-select', 'aria-label': 'Groupe' }, h('option', { value: '' }, others.length ? 'Ajouter à un groupe…' : 'Dans tous les groupes'), ...others.map((g) => h('option', { value: g.id }, g.name)));
  const drawer = $('oxDrawer');
  drawer.replaceChildren(
    h('header', {}, avatar(nameOf(p)), h('h2', {}, nameOf(p)), p.admin ? chip('admin', 'admin') : p.guest ? chip('invité', 'warn') : null, btn('Fermer', closeDrawer, 'ghost small')),
    sect('Compte', kv(
      ['Google', p.google && p.google !== true ? p.google : p.google ? 'lié' : '—'], ['Mot de passe', p.password ? 'oui' : 'non'],
      ['Créé', when(p.createdAt)], ['Vu', `${ago(p.lastSeenAt)}${p.lastSeenAt ? ` (${when(p.lastSeenAt)})` : ''}`],
      ['Sessions', h('span', {}, `${p.sessions} active${p.sessions > 1 ? 's' : ''} `, p.sessions ? btn('Déconnecter partout', async () => { if (await confirmBox('Déconnecter partout ?', `${p.username} devra se reconnecter sur chacun de ses navigateurs.`, 'Déconnecter')) change(`${base}/logout`, { method: 'POST' }, 'Sessions fermées.'); }, 'small ghost') : null)])),
    sect('Bibliothèque', ...library),
    sect('Groupes', p.groups.length ? h('div', { class: 'ox-chips', style: 'margin-bottom:10px' }, ...p.groups.map((m) => chip(group(m.group)?.name ?? '?', 'group', { title: `depuis le ${date(m.addedAt)} · ${sourceText(m.source)}`, removeLabel: 'Retirer du groupe',
      remove: async () => { if (await confirmBox(`Retirer du groupe ${group(m.group)?.name} ?`, `${p.username} perd les jeux de ce groupe qu’il n’a pas autrement.`, 'Retirer')) change(`${base}/groups/${m.group}`, { method: 'DELETE' }, 'Retiré du groupe.'); } })))
      : h('p', { class: 'ox-muted' }, 'Dans aucun groupe.'),
    h('div', { class: 'ox-add' }, groupPick, btn('Ajouter', () => { if (groupPick.value) change(`${base}/groups/${groupPick.value}`, { method: 'PUT' }, `Ajouté au groupe ${group(groupPick.value)?.name}.`); }, 'primary small', { disabled: !others.length }))),
    sect('Codes utilisés', p.codes.length ? h('ul', { class: 'ox-list' }, ...p.codes.map((u) => h('li', {}, chip(code(u.code)?.code ?? 'supprimé', 'code'), h('div', { class: 'grow' }, code(u.code)?.label ?? ''), h('span', { class: 'ox-num' }, when(u.usedAt))))) : h('p', { class: 'ox-muted' }, 'Aucun.')),
    sect('Sauvegardes en ligne', !detail ? h('p', { class: 'ox-muted' }, 'Chargement…') : detail.saves.length ? h('ul', { class: 'ox-list' }, ...detail.saves.map((s) => h('li', {},
      h('div', { class: 'grow' }, h('b', {}, saveTitle(s.game)), h('small', {}, `version ${s.version} · ${plural(s.versions, 'copie')} gardée${s.versions > 1 ? 's' : ''} · ${bytes(s.size)} · ${when(s.updatedAt)}`)),
      h('a', { class: 'ox-btn small ghost', href: `${base}/saves/${encodeURIComponent(s.game)}`, download: '' }, 'Télécharger')))) : h('p', { class: 'ox-muted' }, 'Aucune sauvegarde en ligne.')),
    sect('Favoris et masqués', !detail ? h('p', { class: 'ox-muted' }, '…') : h('div', { class: 'ox-chips' },
      ...detail.favorites.map((g) => chip(`★ ${gameTitle(g)}`, 'game')), ...detail.hidden.map((g) => chip(`masqué : ${gameTitle(g)}`)), !detail.favorites.length && !detail.hidden.length ? h('span', { class: 'ox-muted' }, 'Aucun.') : null)),
  );
}
/** A save's key — a profile key or a version's name — as a game's title. */
function saveTitle(key) {
  for (const g of state.games) if (g.id === key || g.versions.some((v) => v.name === key)) return `${g.title}${g.id === key ? '' : ` (${key})`}`;
  return key;
}

// ---- codes
function codesTab() {
  const list = state.codes;
  return [h('div', { class: 'ox-bar' }, btn('+ Nouveau code', () => codeForm(), 'primary'), h('span', { class: 'grow' }), h('span', { class: 'ox-muted' }, 'Un code ajoute ses jeux et groupes à la bibliothèque de qui l’entre.')),
    list.length ? h('div', { class: 'ox-cards' }, ...list.map(codeCard)) : h('p', { class: 'ox-empty' }, 'Aucun code. Crée le premier pour inviter un joueur.')];
}
function codeCard(c) {
  const [status, kind] = codeStatus(c), used = usedBy(c);
  const copy = (text, what) => navigator.clipboard?.writeText(text).then(() => toast(`${what} copié.`), () => toast('Copie impossible : sélectionne-le à la main.', true));
  return h('article', { class: 'ox-card' + (kind === 'ok' ? '' : ' dim') },
    h('header', {}, h('span', { class: 'ox-code' }, c.code), chip(status, kind)),
    c.label ? h('p', { class: 'note' }, c.label) : null,
    h('div', { class: 'ox-kv' },
      h('span', {}, 'Donne'), h('div', { class: 'ox-chips' }, ...c.games.slice().sort(byTitle).map((g) => chip(gameTitle(g), 'game')), ...c.groups.map((g) => chip(`groupe ${group(g)?.name ?? '?'}`, 'group'))),
      h('span', {}, 'Lien'), h('div', { class: 'ox-mono ox-link', title: 'Sans compte, ce lien fait un compte invité (ses jeux et ses sauvegardes en ligne aussitôt) ; le joueur lui choisit un nom plus tard, ou se connecte à son compte : tout y passe.' }, inviteLink(c)),
      h('span', {}, 'Utilisé'), h('div', {}, h('div', { class: 'ox-num' }, `${c.maxUses === null ? `${plural(used, 'personne')} · sans limite` : `${used} / ${c.maxUses} personnes`}`),
        c.maxUses !== null ? h('div', { class: 'ox-meter' }, h('i', { style: `width:${Math.min(100, (used / c.maxUses) * 100)}%` })) : null),
      h('span', {}, 'Expire'), h('div', { class: 'ox-num' }, c.expiresAt ? date(c.expiresAt) : 'jamais'),
      h('span', {}, 'Créé'), h('div', { class: 'ox-num' }, date(c.createdAt)),
      ...(c.uses.length ? [h('span', {}, 'Par'), h('ul', { class: 'ox-uses' }, ...c.uses.slice().reverse().map((u) => h('li', {}, h('b', {}, player(u.user) ? nameOf(player(u.user)) : 'compte supprimé'), h('span', { class: 'ox-num' }, when(u.usedAt)))),
        null)] : [])),
    h('footer', {},
      btn('Copier le lien', () => copy(inviteLink(c), 'Lien'), 'small primary'),
      btn('Copier le code', () => copy(c.code, `Code ${c.code}`), 'small'),
      btn('Modifier', () => codeForm(c), 'small'),
      btn(c.disabled ? 'Réactiver' : 'Désactiver', () => change(`/api/admin/codes/${c.id}`, { method: 'PATCH', body: { disabled: !c.disabled } }, c.disabled ? 'Code réactivé.' : 'Code désactivé.'), 'small ghost'),
      btn('Supprimer', async () => { if (await confirmBox(`Supprimer le code ${c.code} ?`, used ? `Ses ${used} joueur${used > 1 ? 's' : ''} gardent ce qu’il leur a donné ; seule la trace de qui l’a utilisé disparaît. Le désactiver la garde.` : 'Il n’a jamais servi.', 'Supprimer')) change(`/api/admin/codes/${c.id}`, { method: 'DELETE' }, 'Code supprimé.'); }, 'small danger')));
}
async function codeForm(c = null) {
  let suggestion = '';
  if (!c) { try { suggestion = (await api('/api/admin/code')).code; } catch { /* typed by hand */ } }
  await modal((form, close) => {
    const codeIn = h('input', { class: 'ox-input code', name: 'code', 'aria-label': 'Code', value: c ? c.code : suggestion, maxlength: 40, autocomplete: 'off', spellcheck: 'false', required: true, readonly: !!c });
    const regen = btn('↻', async () => { try { codeIn.value = (await api('/api/admin/code')).code; } catch (e) { toast(e.message, true); } }, '', { title: 'Un autre code au hasard', 'aria-label': 'Un autre code au hasard' });
    const label = h('input', { class: 'ox-input', name: 'label', value: c?.label ?? '', maxlength: 120, placeholder: 'Pour qui, pourquoi (visible de toi seul)' });
    const max = h('input', { class: 'ox-input', name: 'max', type: 'number', min: 1, step: 1, value: c?.maxUses ?? '', placeholder: 'Sans limite' });
    const exp = h('input', { class: 'ox-input', name: 'exp', type: 'date', value: c?.expiresAt ? new Date(c.expiresAt - new Date(c.expiresAt).getTimezoneOffset() * 60000).toISOString().slice(0, 10) : '' });
    const err = h('p', { class: 'err', role: 'alert' });
    form.append(h('h3', {}, c ? `Modifier le code ${c.code}` : 'Nouveau code d’accès'),
      h('p', {}, 'Partage son lien, ou le code à entrer avec « Ajouter un jeu » sur l’accueil : les jeux et les groupes cochés rejoignent la bibliothèque. Sans compte, il fait un compte invité, que le joueur nomme plus tard sans rien perdre.'),
      field('Code', c ? codeIn : h('div', { class: 'ox-codegen' }, codeIn, regen), c ? 'Un code ne se renomme pas : crée-en un autre.' : 'Proposé au hasard ; tu peux taper le tien (4 à 32 lettres ou chiffres, les tirets et les espaces ne comptent pas).'),
      field('Note', label),
      field('Jeux donnés', checks('games', gameItems(), c?.games ?? [])),
      field('Groupes rejoints', checks('groups', groupItems(), c?.groups ?? []), 'Un jeu ajouté plus tard à un groupe arrive aussi chez ses membres.'),
      h('div', { class: 'row' }, field('Personnes au plus', max, 'Chaque compte, invités compris (un invité qui choisit un nom n’est pas recompté). Vide : sans limite.'), field('Valable jusqu’au', exp, 'Vide : sans fin')),
      err,
      h('div', { class: 'actions' }, btn('Annuler', () => close(), 'ghost'), h('button', { type: 'submit', class: 'ox-btn primary' }, c ? 'Enregistrer' : 'Créer le code')));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const d = exp.value ? exp.value.split('-').map(Number) : null;
      const body = { label: label.value, games: values(form, 'games'), groups: values(form, 'groups'), maxUses: max.value === '' ? null : Number(max.value), expiresAt: d ? new Date(d[0], d[1] - 1, d[2], 23, 59, 59).getTime() : null };
      if (!body.games.length && !body.groups.length) { err.textContent = 'Coche au moins un jeu ou un groupe.'; return; }
      try {
        state = (await api(c ? `/api/admin/codes/${c.id}` : '/api/admin/codes', { method: c ? 'PATCH' : 'POST', body: c ? body : { ...body, code: codeIn.value } })).state;
        render(); close(true); toast(c ? 'Code enregistré.' : `Code ${codeIn.value.toUpperCase()} créé.`);
      } catch (x) { err.textContent = x.message; }
    };
  });
}

// ---- groups
function groupsTab() {
  return [h('div', { class: 'ox-bar' }, btn('+ Nouveau groupe', () => groupForm(), 'primary'), h('span', { class: 'grow' }), h('span', { class: 'ox-muted' }, 'Un groupe : des jeux et ses membres. Un jeu ajouté au groupe arrive chez tous.')),
    state.groups.length ? h('div', { class: 'ox-cards' }, ...state.groups.map(groupCard)) : h('p', { class: 'ox-empty' }, 'Aucun groupe.')];
}
function groupCard(g) {
  const linked = state.codes.filter((c) => c.groups.includes(g.id));
  const outside = state.players.filter((p) => !isTest(p) && !g.members.some((m) => m.user === p.id));
  const pick = h('select', { class: 'ox-select', 'aria-label': 'Joueur à ajouter' }, h('option', { value: '' }, outside.length ? 'Ajouter un joueur…' : 'Tous les joueurs y sont'), ...outside.map((p) => h('option', { value: p.id }, nameOf(p))));
  return h('article', { class: 'ox-card' },
    h('header', {}, h('h3', {}, g.name)),
    g.note ? h('p', { class: 'note' }, g.note) : null,
    h('div', { class: 'ox-kv' },
      h('span', {}, 'Jeux'), h('div', { class: 'ox-chips' }, ...(g.games.length ? g.games.slice().sort(byTitle).map((id) => chip(gameTitle(id), 'game')) : [h('span', { class: 'ox-muted' }, 'aucun')])),
      h('span', {}, 'Membres'), h('div', { class: 'ox-chips' }, ...(g.members.length ? g.members.map((m) => chip(player(m.user) ? nameOf(player(m.user)) : '?', '', { title: `depuis le ${date(m.addedAt)} · ${sourceText(m.source)}`, removeLabel: 'Retirer du groupe',
        remove: async () => { if (await confirmBox(`Retirer ${player(m.user) ? nameOf(player(m.user)) : '?'} du groupe ?`, 'Il perd les jeux de ce groupe qu’il n’a pas autrement.', 'Retirer')) change(`/api/admin/players/${m.user}/groups/${g.id}`, { method: 'DELETE' }, 'Retiré du groupe.'); } })) : [h('span', { class: 'ox-muted' }, 'aucun')])),
      h('span', {}, 'Codes'), h('div', { class: 'ox-chips' }, ...(linked.length ? linked.map((c) => chip(c.code, 'code')) : [h('span', { class: 'ox-muted' }, 'aucun')]))),
    h('div', { class: 'ox-add' }, pick, btn('Ajouter', () => { if (pick.value) change(`/api/admin/players/${pick.value}/groups/${g.id}`, { method: 'PUT' }, `${nameOf(player(pick.value))} ajouté.`); }, 'small', { disabled: !outside.length })),
    h('footer', {}, btn('Modifier', () => groupForm(g), 'small'),
      btn('Supprimer', async () => { if (await confirmBox(`Supprimer le groupe ${g.name} ?`, `Ses ${plural(g.members.length, 'membre')} perdent les jeux qu’ils n’ont que par lui, et les codes qui y menaient ne le donnent plus.`, 'Supprimer')) change(`/api/admin/groups/${g.id}`, { method: 'DELETE' }, 'Groupe supprimé.'); }, 'small danger')));
}
async function groupForm(g = null) {
  await modal((form, close) => {
    const name = h('input', { class: 'ox-input', name: 'name', value: g?.name ?? '', maxlength: 48, required: true, placeholder: 'Par exemple : Amis, Seigneur des Anneaux' });
    const note = h('textarea', { class: 'ox-input', name: 'note', maxlength: 300, placeholder: 'À quoi il sert (visible de toi seul)' }, g?.note ?? '');
    const err = h('p', { class: 'err', role: 'alert' });
    form.append(h('h3', {}, g ? `Modifier ${g.name}` : 'Nouveau groupe'), field('Nom', name), field('Note', note), field('Jeux du groupe', checks('games', gameItems(), g?.games ?? [])), err,
      h('div', { class: 'actions' }, btn('Annuler', () => close(), 'ghost'), h('button', { type: 'submit', class: 'ox-btn primary' }, g ? 'Enregistrer' : 'Créer le groupe')));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = { name: name.value, note: note.value, games: values(form, 'games') };
      try { state = (await api(g ? `/api/admin/groups/${g.id}` : '/api/admin/groups', { method: g ? 'PATCH' : 'POST', body })).state; render(); close(true); toast(g ? 'Groupe enregistré.' : 'Groupe créé.'); }
      catch (x) { err.textContent = x.message; }
    };
  });
}

// ---- games
function gamesTab() {
  const rows = [...state.games].sort((a, b) => a.title.localeCompare(b.title, 'fr')).map((g) => {
    const players = state.players.filter((p) => !isTest(p) && (p.admin || accessOf(p).has(g.id)));
    const groups = state.groups.filter((x) => x.games.includes(g.id)), codes = state.codes.filter((c) => c.games.includes(g.id));
    return h('tr', {},
      h('td', {}, h('div', { class: 'ox-who' }, h('div', {}, h('b', {}, g.title), h('small', { class: 'ox-mono' }, g.id)))),
      h('td', {}, h('div', { class: 'ox-chips' }, ...g.versions.map((v) => chip(v.version ?? v.name, v.hidden ? '' : 'game', { title: `${v.name} · ${v.runtime}${v.hidden ? ' · caché de l’accueil' : ''}` })))),
      h('td', {}, h('div', { class: 'ox-chips' }, ...players.map((p) => chip(p.username, p.admin ? 'admin' : '')))),
      h('td', {}, h('div', { class: 'ox-chips' }, ...groups.map((x) => chip(x.name, 'group')))),
      h('td', {}, h('div', { class: 'ox-chips' }, ...codes.map((c) => chip(c.code, 'code')))));
  });
  return [h('table', { class: 'ox-table' }, h('thead', {}, h('tr', {}, ...['Jeu', 'Versions', 'Joueurs qui l’ont', 'Groupes', 'Codes'].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows))];
}

// ---------------------------------------------------------------- go
addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected && !$('oxModal').open) closeDrawer(); });
tab = ['players', 'codes', 'groups', 'games'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'players';
api('/api/admin/state').then((r) => { state = r.state; render(); }).catch((e) => { $('oxPanel').replaceChildren(h('p', { class: 'ox-empty' }, e.message)); });
