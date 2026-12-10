// Orthros' patch of the Minecraft ports' web client (src/server/ports/minecraft.js clientPage): the first script of the
// client's page (/ports/minecraft/<manifest>/app/index.html), a classic one, before the client's own. It changes what the
// client fetches and sees, nothing of its code:
// - its settings (config.json): this site as its proxy — Orthros' gateway, the only way to the version's servers — and,
//   for the version's servers in its multiplayer list, the client version the player chose on the Orthros page
//   (?mcVersion=);
// - a listed server's state, which the client asks of an outside service (api.mcstatus.io): answered from Orthros' own
//   status of the version's servers (/api/minecraft/<manifest>/status); another server is told offline, nothing is
//   asked outside;
// - a computer's touch screen: not shown when the computer has a mouse or a touchpad. The client's inventory library
//   takes any touch capability (navigator.maxTouchPoints, ontouchstart, a coarse primary pointer) for a phone and then
//   ignores the mouse: nothing could be clicked in the inventory on a laptop with a touch screen (the owner's, 2026-12-10;
//   reproduced with a touch-capable context). A phone or a tablet — no fine pointer — keeps its touch;
// - what leads outside, hidden: the main menu's links to its authors' sites, the join links (a link to their site, or
//   a world shared through their relay); and the pause screen's buttons on its left, the item id under a tooltip (the
//   game shows it only with its advanced tooltips);
// - the owner's layout (2026-12-10): the main menu's Singleplayer above Multiplayer (its "Connect to server", renamed),
//   without its first-visit hints, and the game mode on the world creation screen itself (its "More options…" opened
//   at once);
// - an item's lore under its name in the inventory's tooltip: the client wrote its raw JSON after the name — its built
//   code now leaves the name alone and gives the tooltip its lore lines from globalThis.__orthrosLoreLines
//   (tools/minecraft/patches.json);
// - its interface's scale at most the largest that fits the window, as the game's own automatic scale (320 × 240
//   units): it kept 3 on any window over 980 px wide, which put the inventory's recipe view out of a laptop's window;
// - Orthros' parameters of its address (?username=&mcVersion=&b=, play.js) kept across the client's own reloads of its
//   page: its pause screen's Disconnect, single player's Save and Quit and the death screen strip its address's query
//   (history.replaceState to the bare path) then reload, its error screen's Reset App and an update replace it
//   (location.search = …): the reloaded client had no name — joining asked for one in a browser prompt, and the gateway
//   refused any other spelling — and its servers lost the chosen version.
(() => {
  // ---------------------------------------------------------------- Orthros' parameters, kept across the client's reloads
  // (first: the client's bundle reads its address's query as it loads. Kept in this tab's sessionStorage — the Orthros
  // page's next frame, with a name, replaces them —, never in the client's own localStorage 'username': its name field
  // would then be editable, and the gateway refuses another spelling)
  /** The Minecraft version of Orthros' (its manifest) whose client this page is: /ports/minecraft/<version>/app/… */
  const version = decodeURIComponent(location.pathname.split('/')[3] ?? '');
  const KEEP = ['username', 'mcVersion', 'b'], storeKey = `orthros.minecraft.client.${version}`;
  /** Orthros' parameters `search` has, as an object. */
  const ours = (search) => { const q = new URLSearchParams(search); return Object.fromEntries(KEEP.filter((k) => q.has(k)).map((k) => [k, q.get(k)])); };
  let kept = ours(location.search);
  if ('username' in kept) {
    // (the frame the Orthros page opened: its parameters, b absent included, are this tab's from now on)
    try { sessionStorage.setItem(storeKey, JSON.stringify(kept)); } catch { /* no storage: this page's only */ }
  } else {
    // (a page the client opened itself — Reset App, an update, a world to load —: Orthros' parameters back in its
    // address before anything reads it, its own parameters left as they are)
    let stored = {}; try { stored = ours(Object.entries(JSON.parse(sessionStorage.getItem(storeKey)) ?? {})); } catch { /* none */ }
    kept = { ...stored, ...kept };
  }
  /** `url`, an address the client gives its own page, with the parameters of Orthros' it dropped added back (another page's as it is). */
  const withKept = (url) => {
    if (url == null) return url;
    let u; try { u = new URL(String(url), location.href); } catch { return url; }
    if (u.origin !== location.origin || u.pathname !== location.pathname) return url;
    const missing = new URLSearchParams(Object.entries(kept).filter(([k]) => !u.searchParams.has(k))).toString();
    if (!missing) return url;
    u.search = u.search.length > 1 ? `${u.search}&${missing}` : missing;
    return u.href;
  };
  for (const method of ['replaceState', 'pushState']) {
    const own = History.prototype[method];
    History.prototype[method] = function (state, unused, url) { return arguments.length < 3 ? own.apply(this, arguments) : own.call(this, state, unused, withKept(url)); };
  }
  if (withKept(location.href) !== location.href) history.replaceState(history.state, '', location.href);

  // ---------------------------------------------------------------- an item's lore
  /** A typed NBT value (prismarine-nbt's { type, value } all the way down) as plain data; anything else as it is. */
  const simplify = (x) => {
    if (!x || typeof x !== 'object' || typeof x.type !== 'string' || !('value' in x) || Object.keys(x).length !== 2) return x;
    if (x.type === 'compound') return Object.fromEntries(Object.entries(x.value).map(([k, v]) => [k, simplify(v)]));
    if (x.type === 'list') return (x.value?.value ?? []).map((v) => simplify(v && typeof v === 'object' && !('type' in v && 'value' in v) ? { type: x.value.type, value: v } : v));
    return x.value;
  };
  /** A text of the game (a string — JSON text or plain —, a component, its NBT form) as plain text. */
  const plain = (c) => {
    c = simplify(c);
    if (c == null) return '';
    if (typeof c === 'string') { if (/^[[{"]/.test(c)) { try { return plain(JSON.parse(c)); } catch { /* plain text */ } } return c; }
    if (Array.isArray(c)) return c.map(plain).join('');
    if (typeof c !== 'object') return String(c);
    return `${plain(c.text ?? c.translate ?? '')}${(c.extra ?? []).map(plain).join('')}`;
  };
  /**
   * An item's lore lines (its `lore` component — 1.20.5 and later —, else its NBT's display.Lore), for the inventory
   * tooltip's own lore under the name: tools/minecraft/patches.json puts this call in the client's item mapper.
   */
  globalThis.__orthrosLoreLines = (item) => {
    let lines = null;
    const component = Array.isArray(item?.components) ? item.components.find((c) => c?.type === 'lore' || c?.type === 'minecraft:lore') : null;
    if (component) lines = simplify(component.data);
    else if (item?.nbt) lines = simplify(item.nbt)?.display?.Lore;
    if (!Array.isArray(lines)) lines = lines == null ? [] : [lines];
    const text = lines.map(plain);
    return text.length ? text : undefined;
  };

  // ---------------------------------------------------------------- the interface's scale, fitting the window
  const fit = () => Math.max(1, Math.min(Math.floor(innerWidth / 320), Math.floor(innerHeight / 240)));
  const cap = () => { const s = window.currentScaling; if (s && s.scale > fit()) s.scale = fit(); };
  addEventListener('resize', () => setTimeout(cap, 0));
  setInterval(cap, 1000);

  // ---------------------------------------------------------------- a touch screen on a computer
  const nativeMatch = window.matchMedia.bind(window);
  if (nativeMatch('(any-pointer: fine)').matches) {
    try { Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 0, configurable: true }); } catch { /* kept */ }
    for (const o of [window, Window.prototype]) { try { delete o.ontouchstart; } catch { /* kept */ } }
    window.matchMedia = (query) => nativeMatch(String(query).replace(/\s+/g, '') === '(pointer:coarse)' ? 'not all' : query);
  }

  // ---------------------------------------------------------------- what the player sees
  const style = document.createElement('style');
  style.textContent = `[class*="product-link"],
    [title^="Copy a link that opens this server"],
    [class*="row"]:has(> [title="Display QR for the Join Link"]),
    div[style*="left: calc(env(safe-area-inset-left) + 5px)"]:has(> button),
    [class^="typeId-"] { display: none !important; }
    div[class^="menu-"]:not([class^="menu-row"]) > :has([data-test-id="singleplayer-button"]) { order: -1; }
    :has(> [data-test-id="singleplayer-button"]) > button:disabled:not([data-test-id]) { display: none !important; }`;
  document.head.append(style);
  // (its first-visit hints around the main menu's buttons — placed for its own order, over the buttons in this one —
  // not shown; nor its maps button, without a maps provider)
  try { localStorage.setItem('firstTimeTooltip', 'false'); } catch { /* no storage */ }
  /** A button's own text changed (React leaves a text node it did not change alone). */
  const relabel = (button, from, to) => {
    for (const node of button.childNodes) if (node.nodeType === 3 && node.data.trim() === from) node.data = to;
    for (const child of button.children) relabel(child, from, to);
  };
  const button = (root, text) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
  /** A screen of the client's just added: the main menu's buttons, the world creation's options. */
  const screen = (el) => {
    const servers = el.matches('[data-test-id="servers-screen-button"]') ? el : el.querySelector('[data-test-id="servers-screen-button"]');
    if (servers) relabel(servers, 'Connect to server', 'Multiplayer');
    const name = el.matches('input[placeholder="World name"]') ? el : el.querySelector('input[placeholder="World name"]');
    if (name) {
      // (the create world screen: its options opened — game mode, version —, the toggle and the fixed save type gone)
      const form = name.closest('form')?.parentElement ?? document.body, more = button(form, 'More options...');
      if (more) {
        more.click();
        setTimeout(() => { more.style.display = 'none'; const fixed = button(form, 'Save Type: Java'); if (fixed) fixed.style.display = 'none'; }, 0);
      }
    }
  };
  new MutationObserver((records) => {
    for (const r of records) for (const node of r.addedNodes) if (node.nodeType === 1) screen(node);
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ---------------------------------------------------------------- what the client fetches
  const chosen = kept.mcVersion;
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
