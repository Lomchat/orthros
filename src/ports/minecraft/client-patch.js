// Orthros' patch of the Minecraft ports' web client (src/server/ports/minecraft.js clientPage): the first script of the
// client's page (/ports/minecraft/<manifest>/app/index.html), a classic one, before the client's own. It changes what the
// client fetches and sees, nothing of its code:
// - its settings (config.json): this site as its proxy — Orthros' gateway, the only way to the version's servers — and,
//   for the version's servers in its multiplayer list and its title screen's version line, the client version the
//   player chose on the Orthros page (?mcVersion=);
// - a listed server's state, which the client asks of an outside service (api.mcstatus.io): answered from Orthros' own
//   status of the version's servers (/api/minecraft/<manifest>/status) and of its worlds opened to LAN (…/lan: the
//   client's Open to LAN, through Orthros since src-patches/0061-open-to-lan.patch); another server is told offline,
//   nothing is asked outside. With the server's message of the day as its text component, the names of its players and
//   the round trip of the request (the game's ping: the network's part of it, measured here; the multiplayer screen's
//   patch draws it as the game's bars) — asked again without a cache by the list's Refresh;
// - a computer's touch screen: not shown when the computer has a mouse or a touchpad. The client's inventory library
//   takes any touch capability (navigator.maxTouchPoints, ontouchstart, a coarse primary pointer) for a phone and then
//   ignores the mouse: nothing could be clicked in the inventory on a laptop with a touch screen (the owner's, 2026-12-10;
//   reproduced with a touch-capable context). A phone or a tablet — no fine pointer — keeps its touch;
// - what leads outside, hidden: the main menu's links to its authors' sites, a server's join link (a link to their
//   site), the pause screen's join-link row (a world shared through their relay and Google's and Cloudflare's STUN —
//   gone from the client since 0061-open-to-lan.patch, the rule kept for an older release this server may still
//   serve: a manifest not yet switched, a rollback); and the pause screen's buttons on its left, the item id under a
//   tooltip (the game shows it only with its advanced tooltips — a release built with 0033-item-tooltips-names.patch
//   draws the game's own tooltip, the rule kept for the older releases the same way);
// - the owner's layout (2026-12-10): the main menu's Singleplayer above Multiplayer (its "Connect to server", renamed),
//   without its first-visit hints, and the game mode on the world creation screen itself (its "More options…" opened
//   at once). Releases built with 0031-french-interface.patch do both in the client itself — its interface in the
//   player's language (uiLanguage.ts), "Connect to server" shown as the game's Multiplayer, the world creation without
//   its "More options…" —: the renaming and the opening below, which find their English texts, then find none (a French
//   interface, a release without the toggle) and change nothing; they stay for the releases before it;
// - its interface's scale at most the largest that fits the window, as the game's own automatic scale (320 × 240
//   units): it kept 3 on any window over 980 px wide, which put the inventory's recipe view out of a laptop's window.
//   Releases with the game's GUI Scale (Auto by default, a chosen one at most that largest: src-patches/
//   0074-options-screens.patch, scaleInterface.ts) do it themselves — this then never changes their scale —; it stays for the
//   releases before them;
// - Orthros' parameters of its address (?username=&mcVersion=&b=, play.js) kept across the client's own reloads of its
//   page: single player's Save and Quit and its death screen's Title Screen strip its address's query
//   (history.replaceState to the bare path) then reload, its error screen's Reset App and an update replace it
//   (location.search = …) — leaving a server or a private world no longer reloads (0030-connection-screens.patch) —:
//   the reloaded client had no name — joining asked for one in a browser prompt, and the gateway refused any other
//   spelling — and its servers lost the chosen version;
// - single player played with that name too (the client's localUsername setting, from the address: its default name
//   'wanderer' was every single player's);
// - the game's language by default (its config's defaultLanguage, while the player chose none in its Options): the
//   Orthros page's (src/web/lang.js: the visitor's flags, else the browser's), as a locale the release has ('fr' →
//   fr_fr, its supportedLanguages), else its English;
// - its full screen (F11, its Auto Fullscreen) the Orthros page's (play.js window.orthrosFullscreen): a frame's own full
//   screen gets no keyboard lock from Chrome, so Ctrl+W, Ctrl+T and Esc stayed the browser's.
(() => {
  /** This script's address: lang.js beside it, from the same build. */
  const ownScript = document.currentScript?.src;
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
  /**
   * `url`, an address the client gives its own page, with the parameters of Orthros' it dropped added back (another
   * page's as it is) — the name also as single player's (the client's setting localUsername, ?setting=localUsername:"…",
   * which it locks: its own default played every world as 'wanderer').
   */
  const withKept = (url) => {
    if (url == null) return url;
    let u; try { u = new URL(String(url), location.href); } catch { return url; }
    if (u.origin !== location.origin || u.pathname !== location.pathname) return url;
    const add = new URLSearchParams(Object.entries(kept).filter(([k]) => !u.searchParams.has(k)));
    if (kept.username && !u.searchParams.getAll('setting').some((s) => s.startsWith('localUsername:'))) add.append('setting', `localUsername:${JSON.stringify(kept.username)}`);
    const missing = add.toString();
    if (!missing) return url;
    u.search = u.search.length > 1 ? `${u.search}&${missing}` : missing;
    return u.href;
  };
  for (const method of ['replaceState', 'pushState']) {
    const own = History.prototype[method];
    History.prototype[method] = function (state, unused, url) { return arguments.length < 3 ? own.apply(this, arguments) : own.call(this, state, unused, withKept(url)); };
  }
  if (withKept(location.href) !== location.href) history.replaceState(history.state, '', location.href);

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

  // ---------------------------------------------------------------- full screen: the Orthros page's
  // (asked at each call: the Orthros page's bridge, play.js; none when this page is opened alone — its own full screen)
  const host = () => { try { return window.parent !== window ? window.parent.orthrosFullscreen : undefined; } catch { return undefined; } };
  const ownRequest = Element.prototype.requestFullscreen, ownExit = Document.prototype.exitFullscreen;
  const ownElement = Object.getOwnPropertyDescriptor(Document.prototype, 'fullscreenElement');
  Element.prototype.requestFullscreen = function (options) {
    const h = host();
    return h && this.ownerDocument === document ? h.enter() : ownRequest.call(this, options);
  };
  Document.prototype.exitFullscreen = function () {
    const h = host();
    return h && this === document && !ownElement.get.call(this) ? h.exit() : ownExit.call(this);
  };
  Object.defineProperty(Document.prototype, 'fullscreenElement', {
    configurable: true, enumerable: ownElement.enumerable,
    get() {
      const own = ownElement.get.call(this), h = this === document ? host() : undefined;
      return own ?? (h?.active() ? document.documentElement : null);
    },
  });
  if (navigator.keyboard) {
    const keyboard = navigator.keyboard, lock = keyboard.lock?.bind(keyboard), unlock = keyboard.unlock?.bind(keyboard);
    keyboard.lock = (codes) => { const h = host(); return h ? h.lock() : lock(codes); };
    keyboard.unlock = () => { const h = host(); return h ? h.unlock() : unlock(); };
  }

  // ---------------------------------------------------------------- what the player sees
  const style = document.createElement('style');
  // (the join links' titles: English in every language — uiLanguageTexts.ts leaves them so, hidden, for these rules)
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
  // (the round trip of a status request, as the game's server list shows a server's ping: the request's first byte to
  // the answer's — its resource timing, which a PerformanceObserver gets even when the page's timing buffer is full —
  // less the Orthros server's own time, its Server-Timing: the network's part alone, the same front, the same link the
  // game's connection takes. Without a timing, the fetch's own time, less that)
  const timings = new Map(), waiting = new Map();
  let observer = null;
  const timingOf = (href) => {
    if (!observer && typeof PerformanceObserver === 'function') {
      observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (!e.name.includes('/api/minecraft/')) continue;
          const resolve = waiting.get(e.name);
          if (resolve) { waiting.delete(e.name); resolve(e); } else { timings.set(e.name, e); if (timings.size > 8) timings.delete(timings.keys().next().value); }
        }
      });
      try { observer.observe({ type: 'resource' }); } catch { /* none */ }
    }
    return {
      /** The request's entry, once the browser has it (1 s at most). */
      entry: () => new Promise((resolve) => {
        const known = timings.get(href) ?? performance.getEntriesByName(href, 'resource').at(-1);
        if (known) { timings.delete(href); resolve(known); return; }
        waiting.set(href, resolve);
        setTimeout(() => { if (waiting.delete(href)) resolve(null); }, 1000);
      }),
    };
  };
  let statuses = null, asked = 0;
  /** The version's servers' state with the round trip it took (`latency`, ms), asked again after 5 s (1 s when `fresh`). */
  const status = (fresh = false) => {
    if (!statuses || performance.now() - statuses.at > (fresh ? 1000 : 5000)) {
      const href = new URL(`/api/minecraft/${encodeURIComponent(version)}/status?n=${++asked}${fresh ? '&fresh' : ''}`, location.href).href;
      const timing = timingOf(href);
      const answer = (async () => {
        const t0 = performance.now();
        const res = await native(href, { cache: 'no-store' });
        const t1 = performance.now();
        const body = await res.json();
        const own = Number(/(?:^|,)\s*status;dur=([\d.]+)/.exec(res.headers.get('server-timing') ?? '')?.[1] ?? 0);
        const e = await timing.entry();
        const trip = e && e.requestStart > 0 && e.responseStart >= e.requestStart ? e.responseStart - e.requestStart : t1 - t0;
        return { ...body, latency: Math.max(1, Math.round(trip - own)) };
      })().catch(() => ({ servers: [] }));
      statuses = { at: performance.now(), answer };
    }
    return statuses.answer;
  };
  let lanWorlds = null;
  /** The worlds opened to LAN, asked again after 3 s. */
  const lan = () => {
    if (!lanWorlds || performance.now() - lanWorlds.at > 3000) {
      lanWorlds = { at: performance.now(), answer: native(`/api/minecraft/${encodeURIComponent(version)}/lan`, { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ worlds: [] })) };
    }
    return lanWorlds.answer;
  };
  /**
   * A server's state as the outside service gives it (the client's ServerResponse): its message of the day as its text
   * component (the server's colours and styles; plain text from an older server), the names of its players and the round
   * trip (`latency`, which the service has not: the releases built with the multiplayer screen's patch draw it as the
   * game's bars).
   */
  const asService = (s, latency) => (!s?.online ? { online: false } : {
    online: true, version: { name_raw: s.version }, icon: s.favicon ?? undefined, motd: { raw: s.description ?? s.motd ?? '' },
    players: { online: s.players.online, max: s.players.max, list: s.players.names.map((n) => ({ name_raw: n, name_clean: n })) },
    ...(latency ? { latency } : {}),
  });
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('https://api.mcstatus.io/')) {
      const address = decodeURIComponent(url.split('/').pop() ?? '');
      // (the server list's Refresh asks without a cache: init { cache: 'reload' })
      const fresh = (init?.cache ?? (input instanceof Request ? input.cache : undefined)) === 'reload';
      if (/^lan-[a-z0-9]{6}\./.test(address)) {
        // (a world opened to LAN: as the game lists one — its host's "<player> - <world>", its version)
        if (fresh) lanWorlds = null;
        const world = ((await lan()).worlds ?? []).find((w) => w.address === address || w.address.replace(/:\d+$/, '') === address);
        return json(world ? { online: true, version: { name_raw: world.version }, motd: { raw: world.motd } } : { online: false });
      }
      const { servers, latency } = await status(fresh);
      return json(asService(servers.find((s) => s.address === address || s.address.replace(/:\d+$/, '') === address), latency));
    }
    const res = await native(input, init);
    if (res.ok && new URL(url, location.href).pathname === location.pathname.replace(/[^/]*$/, 'config.json')) {
      const config = await res.json();
      config.defaultProxy = location.origin; config.defaultProxies = [location.origin];
      if (chosen) for (const s of config.promoteServers ?? []) s.version = chosen;
      // (the title screen's version line: the version the player chose, as the game shows its own)
      if (chosen) config.rightSideText = `Minecraft ${chosen}`;
      const locales = (config.supportedLanguages ?? []).map((l) => String(l).split(' - ')[0]);
      if (locales.length && ownScript) {
        try {
          const { pickLang } = await import(new URL('../../web/lang.js', ownScript).href);
          const lang = pickLang();
          config.defaultLanguage = locales.find((l) => l.split('_')[0] === lang) ?? 'en_us';
        } catch { /* the browser's language, as the client takes it */ }
      }
      return json(config);
    }
    return res;
  };
})();
