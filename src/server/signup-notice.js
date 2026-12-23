// Tells the server's owner about new accounts, on WhatsApp (docs/operations.md "New accounts"): off without its settings.
// Never in the way of a sign-up: sent aside, a failure only logged. One message at once, then at most one every `every`
// ms with the names of the meantime — accounts made in a row by a script are one message, not a hundred.

const HOW = { password: 'mot de passe', google: 'Google' };
const MAX_NAMES = 15;

/** `settings`: { url, key, chat, site } (the bot's address, its API key, the conversation, the site's address); `count()`: the accounts so far. */
export function createSignupNotice({ url, key, chat, site = '' } = {}, { count = () => null, every = 60_000, post = globalThis.fetch, log = console.error } = {}) {
  if (!url || !key || !chat) return () => {};
  let waiting = [], timer = null;
  const text = (names) => {
    const shown = names.slice(0, MAX_NAMES).map(({ username, how }) => `- *${username}* (${HOW[how] ?? how})`);
    if (names.length > MAX_NAMES) shown.push(`… et ${names.length - MAX_NAMES} autres`);
    const total = count();
    return ['🎮 *Orthros* 🎮', '', names.length > 1 ? `${names.length} nouveaux comptes :` : 'Nouveau compte :', ...shown,
      ...(total ? ['', `${total} compte${total > 1 ? 's' : ''} en tout.`] : []), ...(site ? ['', site] : [])].join('\n');
  };
  const send = async () => {
    const names = waiting; waiting = [];
    if (!names.length) { timer = null; return; }
    timer = setTimeout(send, every); timer.unref?.();
    try {
      const answer = await post(`${url.replace(/\/+$/, '')}/api/send`, { method: 'POST', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ chatId: chat, text: text(names) }) });
      if (!answer.ok) log(`signup notice: ${answer.status}`);
    } catch (e) { log(`signup notice: ${e.message}`); }
  };
  return (username, how) => { waiting.push({ username, how }); if (!timer) void send(); };
}
