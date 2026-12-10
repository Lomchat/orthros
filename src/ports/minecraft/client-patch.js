// Orthros' patch of the Minecraft ports' web client (src/server/ports/minecraft.js clientPage): the first script of the
// client's page (/ports/minecraft/<manifest>/app/index.html), a classic one, before the client's own. It changes what the
// client fetches, nothing of its code:
// - its settings (config.json): this site as its proxy — Orthros' gateway, the only way to the version's servers — and,
//   for the version's servers in its multiplayer list, the client version the player chose on the Orthros page
//   (?mcVersion=);
// - a listed server's state, which the client asks of an outside service (api.mcstatus.io): answered from Orthros' own
//   status of the version's servers (/api/minecraft/<manifest>/status); another server is told offline, nothing is
//   asked outside;
// - what leads outside, hidden: the main menu's links to its authors' sites, the join links (a link to their site, or
//   a world shared through their relay); and the pause screen's buttons on its left (the owner's wish, 2026-12-10: the
//   world's folder in single player — its packet recording ones are off in its config).
(() => {
  const style = document.createElement('style');
  style.textContent = `[class*="product-link"],
    [title^="Copy a link that opens this server"],
    [class*="row"]:has(> [title="Display QR for the Join Link"]),
    div[style*="left: calc(env(safe-area-inset-left) + 5px)"]:has(> button) { display: none !important; }`;
  document.head.append(style);
  const version = decodeURIComponent(location.pathname.split('/')[3] ?? '');
  const chosen = new URLSearchParams(location.search).get('mcVersion');
  const native = window.fetch.bind(window);
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  let statuses = null;
  /** The version's servers' state, asked again after 5 s. */
  const status = () => {
    if (!statuses || performance.now() - statuses.at > 5000) {
      statuses = { at: performance.now(), answer: native(`/api/minecraft/${encodeURIComponent(version)}/status`, { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ servers: [] })) };
    }
    return statuses.answer;
  };
  /** A server's state as the outside service gives it (the client's ServerResponse). */
  const asService = (s) => (!s?.online ? { online: false } : {
    online: true, version: { name_raw: s.version }, icon: s.favicon ?? undefined, motd: { raw: s.motd ?? '' },
    players: { online: s.players.online, max: s.players.max, list: s.players.names.map((n) => ({ name_raw: n, name_clean: n })) },
  });
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('https://api.mcstatus.io/')) {
      const address = decodeURIComponent(url.split('/').pop() ?? '');
      const { servers } = await status();
      return json(asService(servers.find((s) => s.address === address || s.address.replace(/:\d+$/, '') === address)));
    }
    const res = await native(input, init);
    if (res.ok && new URL(url, location.href).pathname === location.pathname.replace(/[^/]*$/, 'config.json')) {
      const config = await res.json();
      config.defaultProxy = location.origin; config.defaultProxies = [location.origin];
      if (chosen) for (const s of config.promoteServers ?? []) s.version = chosen;
      return json(config);
    }
    return res;
  };
})();
