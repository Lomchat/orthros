// Tells the server's owner, on WhatsApp, about new accounts and access codes used (docs/operations.md "Messages to the
// owner"): off without its settings. Never in the way of a sign-up or a code: sent aside, a failure only logged. One
// message at once, then at most one every `every` ms with what happened in the meantime — accounts made in a row by a
// script are one message, not a hundred.

const HOW = { password: 'mot de passe', google: 'Google' };
const MAX_LINES = 15, MAX_GAMES = 5;

/** The first `max` of `list`, and how many more. */
const some = (list, max, more) => (list.length > max ? [...list.slice(0, max), more(list.length - max)] : list);

/**
 * `settings`: { url, key, chat, site, every } (the bot's address, its API key, the conversation, the site's address, the
 * time between messages); `count()`: the accounts so far. Returns { account(username, how), code({ username, code, label, games, uses, maxUses }) }:
 * `username` null, a visitor without an account; `games`, the code's titles, told when it has no label.
 */
export function createOwnerNotice({ url, key, chat, site = '', every = 60_000 } = {}, { count = () => null, post = globalThis.fetch, log = console.error } = {}) {
  if (!url || !key || !chat) return { account() {}, code() {} };
  let accounts = [], codes = [], timer = null;
  const others = (n) => `… et ${n} autre${n > 1 ? 's' : ''}`;
  const text = () => {
    const parts = [];
    if (codes.length) {
      parts.push([codes.length > 1 ? `${codes.length} codes utilisés :` : 'Code utilisé :', ...some(codes.map(({ username, code, label, games, uses, maxUses }) => {
        const what = label || games.slice(0, MAX_GAMES).join(', ') + (games.length > MAX_GAMES ? ` et ${games.length - MAX_GAMES} de plus` : '');
        return `- *${code}*${what ? ` (${what})` : ''} par ${username ? `*${username}*` : 'un visiteur sans compte'}, ${uses === 1 ? '1re' : `${uses}e`} utilisation${maxUses ? ` sur ${maxUses}` : ''}`;
      }), MAX_LINES, others)].join('\n'));
    }
    if (accounts.length) {
      parts.push([accounts.length > 1 ? `${accounts.length} nouveaux comptes :` : 'Nouveau compte :',
        ...some(accounts.map(({ username, how }) => `- *${username}* (${HOW[how] ?? how})`), MAX_LINES, others)].join('\n'));
      const total = count(); if (total) parts.push(`${total} compte${total > 1 ? 's' : ''} en tout.`);
    }
    return ['🎮 *Orthros* 🎮', ...parts, ...(site ? [site] : [])].join('\n\n');
  };
  const send = async () => {
    if (!accounts.length && !codes.length) { timer = null; return; }
    timer = setTimeout(send, every); timer.unref?.();
    try {
      const body = JSON.stringify({ chatId: chat, text: text() });
      accounts = []; codes = [];
      const answer = await post(`${url.replace(/\/+$/, '')}/api/send`, { method: 'POST', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body });
      if (!answer.ok) log(`owner notice: ${answer.status}`);
    } catch (e) { log(`owner notice: ${e.message}`); }
  };
  const told = () => { if (!timer) void send(); };
  return {
    account(username, how) { accounts.push({ username, how }); told(); },
    code(use) { codes.push(use); told(); },
  };
}
