# Vice City — Orthros Edition: the shared world ("MMO")

Status: built 2026-10-20/21 (DECISIONS.md D102). The owner's decisions are binding (section 1). This is the contract
between the server (`src/server/mmo.js`, `mmo-proto.js`), the page (`src/web/mmo-link.js`, `src/ports/re3/play.js`)
and the engine (fork Lomchat/reVC, branch `orthros`, `src/extras/mmo/`, built with `-DREVC_ORTHROS_EXTRAS=ON`: the
Orthros Edition's release; the plain reVC build has none of it). Engine-defined record bodies (PLAYER_STATE, the
ENTITY_STATE kinds, EVENT / TARGETED subs, the character state blob, debug keys, test commands) are documented at the
top of each engine module (`mmo_players.cpp`, `mmo_entities.cpp`, `mmo_combat.cpp`, `mmo_session.cpp`,
`mmo_world.cpp`, `mmo_social.cpp`, `mmo_lobby.cpp`, `mmo_wire.cpp`).

## 1. The owner's decisions

1. Death works like the game: weapons lost, $100 hospital fee, respawn at the nearest hospital, remaining money kept.
2. A new character starts with $5000 and a pistol, at the Ocean View hotel.
3. Several characters per account (max from the manifest, default 8), each with its pseudo, skin and own state (money,
   weapons, position, health, armour); chosen when entering the multiplayer; the skin is changed in the game (the
   dressing, the 2 key; its choice before joining was removed on 2026-12-24, section 17). All characters of an admin account may use cheats.
4. World cheats (weather, time, traffic, pedestrians' behaviour) apply to everyone. Slow / fast motion is disabled for
   everyone (cheats, adrenaline, scripted time scale). Personal cheats (weapons, vehicles, health, armour, wanted level,
   skin) are visible to everyone through the normal replication.
5. Police and wanted levels are kept: cops spawn around the wanted player and the others see them. Over remote players:
   the pseudo AND the wanted stars, MMO style.
6. Missions and activities are disabled in the multiplayer.
7. Garages are not personal: whatever is in any garage persists on the server; everyone can use every garage. Street
   cars despawn as in the game.
8. The teleport (the 9 key since 2026-11-30 — "teleport" typed until then) opens a list of all the game's save points;
   choosing one teleports there. For everyone,
   even with a wanted level. Since 2026-11-29 (the owner: "la vue principale soit la carte du jeu … et laisse la vue
   liste aussi") it opens on the pause menu's map of Vice City with a marker on each place — the radar's safe house or
   property sprite, its name and district under the mouse —, a click teleporting there; the list as before one key
   (V) or button ("Vue : Carte | Liste") away, the view kept for the session. The same for the garage (D137, 2026-11-29: "ouvert à tous sans limite"): the 1 key
   opens it for every player, admin or not, and makes as many vehicles as asked; they are the
   player's own, replicated as any other. The dressing (2026-11-29, the 2 key) too: every skin in a grid of cards, the shared world
   going on under it; the skin chosen is the character's — sent at once (`PLAYER_INFO`), kept on the account, seen by
   the others (docs/browser-ports.md, "DRESSING"). The inventory too (2026-11-29, the owner: the garage, the skins'
   and the weapons' grids and the inventory "ouverts à tous"): Tab opens it for every player (held since 2026-12-24: an overlay, he plays on), the world going on under
   it; a weapon dropped leaves the character and lies on the ground as a dead ped's, seen and taken by the others.
   The arsenal too (2026-11-29, the owner: everyone gives himself the weapons he wants): the 3 key opens it for every
   player; a weapon given is the character's own, as one picked up — saved with its weapons soon after they changed,
   in its hand as the others see it (the player's state: the weapon held) —; the game not paused under it.
   Since 2026-11-30 (the owner: "au lieu de cheat codes… sur les touches 1, 2 et 3 directement"; docs/browser-ports.md,
   "Orthros' keys") these windows are on keys of their own, read by their place on the keyboard (an AZERTY's too):
   0 the help, 1 the garage, 2 the dressing, 3 the arsenal, 9 the teleport, Tab the inventory — everyone's, none
   pausing the shared world; the chat's line open, they are its text. The codes HELP, GARAGE, DRESSING, ARSENAL and
   TELEPORT and the chat's words ("garage", "teleport"…) are gone: those words are said as any line. The game's own
   codes keep decision 10's rule.
9. Text chat on T, and names over heads.
10. A server admin list containing lomchat; only admins may use cheats in the multiplayer, the others are refused.
Also: combat everywhere (PvP), money / weapons / position kept except on death, a few players (not thousands),
traffic and pedestrians synchronised ("the same world"), no game saves in the multiplayer (all state on the server,
garage cars included), world persistence: nobody connected → the world is saved and frozen (its clock too); the first
arrival loads it; it stays live until the last one leaves.

The multiplayer is an entry of the game's own main menu ("Multiplayer" / "Multijoueur"), like the free mode: inherent to
the game, not a choice before launching it. It exists only in the Orthros Edition (`vice-city-orthros`), whose
manifest version has an `mmo` object.

## 2. Architecture

```
 engine (C++/wasm, one per browser tab)          page (JS)                     server (Node, one process)
 src/extras/mmo/*.cpp  --EM_JS-->  Module.orthrosNet = mmo-link  --WebSocket-->  src/server/mmo.js
   owns every game rule                generic: framing, queue,          generic hub: accounts, characters,
   (what a record means)               reconnect, heartbeat, away        slots, relay, ownership of ids,
                                                                          records + locks, world clock + vars,
                                                                          admins, persistence
```

* The server knows nothing about Vice City (CLAUDE.md: no game-specific code). It stores opaque blobs (character
  state, records), opaque world variables (id → int32), a clock (game minutes advancing at a rate), and arbitrates
  ownership of 32-bit network ids. Admin rights are checked on the server for world changes; personal cheats are a
  client rule (the engine refuses cheats when the server said "not admin").
* The page is a generic relay (`src/web/mmo-link.js`, Standardization rule: one shared module, usable by any
  runtime): the engine builds and parses every record; the page only adds its own PING / AWAY records.
* The engine is authoritative for its own player and for the ambient entities it owns (section 7). Hits are decided
  by the shooter's client and applied by the victim's owner.

## 3. Manifest

Version level (any runtime may use it; validated by the server's `mmoProblem(version)`), e.g. in
`data/games/vice-city-orthros/manifest.json` → `versions[0].mmo`:

```json
"mmo": { "maxCharacters": 8, "maxPlayers": 16 }
```

`maxCharacters` 1–16 (default 8), `maxPlayers` 2–32 (default 16). A version without `mmo` has no shared world: the
WebSocket refuses with reason 2 and the page does not create `Module.orthrosNet`. `docs/game-manifest.schema.json`
documents it. `/api/manifests` exposes `mmo: true` for such versions (the home card may show "Multijoueur").

## 4. Server (`src/server/mmo.js`)

`mmoApi({ getManifest, identify, dir, log, now }) → { handle(req, res, url) → bool, upgrade(req, socket, url) → bool,
flush() → void, close() → void }`, all state in its closure; wired in `server.js` (import; create after the account
API; `handle` in the handler chain; `upgrade` in the `upgrades` array; `server.mmo`; flush on 'close'; SIGTERM/SIGINT
flush in the CLI part). `dir` = `--mmo <dir>`, default `<accountsDir>/mmo`; without accounts the MMO is disabled.

* `GET /api/mmo/<versionId>` → `{ enabled, signedIn, admin, players }` (JSON, no-store).
* WebSocket `GET /api/mmo/<versionId>/ws` (`acceptWebSocket` from lan.js). Same-origin check (Origin's host ==
  Host header, as goldsrc.js udpRelay) before accepting, else raw 403. Not signed in (`identify(req)` null) → accept,
  send REFUSED(1) and close (so the page can tell). Unknown/disabled version → REFUSED(2). Session re-checked every
  60 s (logout → REFUSED(1), close).
* Files under `<dir>`: `admins.json` = `["lomchat"]` (lowercase usernames; re-read when its mtime changes; missing →
  no admin); `<versionId>/characters.json` = `{ nextId, characters: [{ id, user (account id), name, skin, money,
  state (base64), createdAt, updatedAt }] }`; `<versionId>/world.json` = `{ minutes, msPerMinute, vars: {id: value},
  records: {key: base64} }`. Atomic writes (`<f>.<pid>.tmp`, fsync, rename). Debounced 5 s while live; flushed when the
  last player leaves, on `flush()`, on `close()`.
* World lifecycle: a world is loaded at its first JOIN and unloaded (after flushing) when its last player leaves. Its
  clock only advances while it is loaded: `minutes(now) = baseMinutes + (now - baseMs) / msPerMinute`; on unload
  `minutes` is stored. Default `msPerMinute` 1000 (the game's own rate: one game minute per real second); new world
  starts at 12:00 of day 0 (minutes = 720).
* Slots: 0..maxPlayers-1, given at JOIN, freed at LEAVE/close. Rank: a world-wide counter increasing at each JOIN (the
  lowest present rank is the most senior player). Tag: a 12-bit value 1..0xFFE per in-world session, never one in use
  (by a live session, or by an id in the ownership table).
* Network ids (u32): players `0xFFF00000 | slot`; entities `(tag << 20) | counter` (counter 1..0xFFFFF, chosen by the
  engine). Owner of an entity id: the ownership table's entry, else the session whose tag it carries, else none.
* Ownership table: changed by OWN records and by departures. On LEAVE / close / AWAY(away=1) of a slot, every entity
  it owns whose position is known (from its ENTITY_STATE records in the last 15 s) is given to the nearest present,
  not-away player within 300 m (by their last PLAYER_STATE position); otherwise it is orphaned (owner 255: clients
  delete their copies). Each change is broadcast as OWNER. An entry naming another present player lasts until
  ENTITY_GONE, that player's departure or another OWN (forgetting it would hand the entity back to its creator): the
  engine sends ENTITY_GONE for every owned entity it deletes. Only orphan entries untouched for 60 s are forgotten.
  WELCOME's player list includes the joining player itself (its rank); LEAVE is answered LEFT then LOBBY.
* Records + locks (garages, generic): `key` u16 → bytes (≤ 4096) + holder slot. LOCK: if free or held by the asker →
  holder = asker, reply RECORD (holder = asker) to the asker and RECORD (holder) to the others; if held by another →
  reply RECORD (holder = other) to the asker. STORE: only from the holder: store data, holder = none, broadcast
  RECORD. UNLOCK: holder = none, broadcast. A holder leaving / going away releases its locks (data unchanged).
* Characters: name `^[A-Za-z0-9][A-Za-z0-9 _.-]{1,15}$` (2–16 characters, ASCII), unique case-insensitively per
  version; skin `^[A-Za-z0-9_]{1,20}$`; state ≤ 4096 bytes, opaque (empty = new character: the engine applies its
  defaults). At most `maxCharacters` per account. JOIN of a character already in the world from another socket:
  that older socket gets REFUSED(5) and is closed; the new one joins.
* Chat: text 1–120 bytes, printable ASCII or Latin-1 0xA0–0xFF only (else DENIED(3)); at most 1 per second (burst 5).
  The server keeps the last 20 lines per world and sends them after WELCOME.
* Admin-only requests (WORLD_SET, WORLD_EVENT) from non-admins → DENIED(type, 1).
* Limits per socket: frames ≤ 64 KB (bigger → close), ≤ 800 records/s and ≤ 256 KB/s inbound on average (token
  buckets; excess dropped, with one DENIED(type, 2) per second at most); lobby requests ≤ 5/s. Output: records to a
  socket are coalesced per event-loop turn into one frame; if `socket.writableLength` > 1 MB, realtime records
  (0x20–0x24) to it are dropped until it drains (control records still go).
* A peer silent for 45 s is closed (the page pings every 15 s).

## 5. Wire protocol

All little-endian. `str8` = u8 length + bytes. One WebSocket binary message = one or more records.
Client → server record: `u16 len | u8 type | body` (len counts type + body, ≤ 65535).
Server → client record: `u16 len | u8 type | u8 from | body` (len counts type + from + body; from = sender slot, 255 =
the server). Unknown types are ignored by both sides (forward compatibility).

### Client → server

| type | name | body |
|---|---|---|
| 0x01 | HELLO | u16 protocol (=1), u8 lang (0 en, 1 fr) — first record after the socket opens; reply LOBBY |
| 0x02 | CHAR_CREATE | str8 name, str8 skin → CHAR_RESULT then LOBBY |
| 0x03 | CHAR_SKIN | u32 charId, str8 skin → CHAR_RESULT then LOBBY |
| 0x04 | CHAR_DELETE | u32 charId → CHAR_RESULT then LOBBY |
| 0x05 | JOIN | u32 charId → WELCOME (+ RECORDs, CHAT history, PLAYER_JOIN to the others) or CHAR_RESULT(op 5, error) |
| 0x06 | LEAVE | — → LEFT; others get PLAYER_LEAVE (+ OWNER changes) |
| 0x07 | PING | f64 clientMs → PONG |
| 0x08 | AWAY | u8 source (0 engine: pause menu; 1 page: tab hidden), u8 away (0/1). A player is away if any source says so |
| 0x09 | CHAR_SAVE | i32 money, u16 n, n bytes state (in world only; stored for the joined character) |
| 0x0A | CHAT | str8 text → CHAT to everyone in the world (sender included) |
| 0x0B | WORLD_SET | admin: u8 op; op 1: u8 varId, i32 value; op 2: u16 minuteOfDay (0–1439, same day); op 3: f32 msPerMinute (30–60000) → WORLD to everyone |
| 0x0C | WORLD_EVENT | admin: u8 id, i32 arg → WORLD_EVENT to everyone (sender included) |
| 0x0D | LOCK | u16 key |
| 0x0E | STORE | u16 key, u16 n, n bytes (≤ 4096) |
| 0x0F | UNLOCK | u16 key |
| 0x10 | OWN | u32 netid, u8 op (1 claim: owner = me; 2 give: owner = `to`), u8 to. Claim refused (OWNER unchanged, to the asker only) when the entity's last state had flag bit 0 (driven by its owner's player) and its owner is present and not away. Give accepted only from the current owner |
| 0x11 | PLAYER_INFO | str8 skin → PLAYER_INFO to the others |
| 0x20 | PLAYER_STATE | f32 x, y, z, then engine bytes (≤ 240) — relayed to the others |
| 0x21 | ENTITY_STATE | u32 netid, u8 kind, u8 flags, f32 x, y, z, then engine bytes (≤ 400) — dropped unless sender owns netid; relayed |
| 0x22 | ENTITY_GONE | u32 netid, u8 reason — owner only; forgets the entry; relayed |
| 0x23 | EVENT | u8 sub, engine bytes (≤ 1000) — relayed to the others |
| 0x24 | TARGETED | u32 target netid, u8 sub, engine bytes (≤ 1000) — sent to the owner of target (player id → that slot) only |

### Server → client

| type | name | body |
|---|---|---|
| 0x80 | REFUSED | u8 reason (1 sign-in needed, 2 no shared world for this version, 3 world full, 4 protocol, 5 joined elsewhere, 6 server error), str8 detail; the socket closes after it |
| 0x81 | LOBBY | u8 admin, u8 maxCharacters, str8 username, u8 n, n × { u32 id, str8 name, str8 skin, i32 money, u8 online } |
| 0x83 | ONLINE | u8 players in the world now, u8 at most — with each LOBBY, then to every connection (lobby and world) when it changes |
| 0x82 | CHAR_RESULT | u8 op (2 create, 3 skin, 4 delete, 5 join), u8 status (0 ok, 1 invalid name, 2 name taken, 3 too many, 4 not found, 5 world full, 6 error, 7 invalid skin), u32 charId |
| 0x85 | WELCOME | u8 slot, u16 tag, f64 serverMs, u8 admin, u32 charId, str8 name, str8 skin, u16 n, n bytes state, WORLD body, u8 nPlayers, nPlayers × PLAYERINFO |
| 0x86 | LEFT | — |
| 0x87 | PONG | f64 clientMs, f64 serverMs |
| 0x8A | CHAT | u8 kind (0 player, 1 server notice), str8 name, str8 text (from = slot) |
| 0x8B | WORLD | f64 baseServerMs, f64 baseMinutes, f32 msPerMinute, u8 n, n × { u8 id, i32 value } |
| 0x8C | DENIED | u8 type (the request's), u8 reason (1 not admin, 2 rate limit, 3 invalid) |
| 0x8D | WORLD_EVENT | u8 id, i32 arg (from = the admin's slot) |
| 0x8E | RECORD | u16 key, u8 holder (255 none), u16 n, n bytes |
| 0x90 | OWNER | u32 netid, u8 owner (255: orphaned, delete it), u8 previous |
| 0x91 | PLAYER_JOIN | PLAYERINFO |
| 0x92 | PLAYER_AWAY | u8 slot, u8 away |
| 0x93 | PLAYER_LEAVE | u8 slot |
| 0x94 | PLAYER_INFO | u8 slot, str8 skin |
| 0x20–0x24 | relayed | as sent, with `from` = sender slot |

PLAYERINFO = u8 slot, u32 rank, u8 admin, u8 away, str8 name, str8 skin. After WELCOME the server sends every RECORD
of the world, then the chat history (CHAT records), then the current OWNER entries (if any). Game minutes are a
double: `minutes(serverNow) = baseMinutes + (serverNow - baseServerMs) / msPerMinute`; day = floor(minutes / 1440).

Page-made records (the shared link, section 6): PING every 15 s, AWAY(source 1) on visibility changes; and one
pseudo-record into the engine queue after a reconnection: `u16 len=2 | u8 0xFE | u8 255` (LINK_RESET).

### Engine-owned ranges (the server never reads them)

* ENTITY kinds (0x21): 1 ped, 2 automobile (cars, flyable helis, Orthros' planes and quads), 3 bike, 4 boat, 5 police
  heli (CHeli), 6 plane, 7 object. An Orthros plane's state carries its engine's speed and its nozzles in the extras
  (e1, e2; `orthros_aircraft.cpp`: its copy's propeller, sound and nozzles), and a plane is shared twice as far as other
  vehicles (`SeenFarther`: sent within 500 m, a copy made within 600 m and deleted beyond 660 m). Flags: bit 0 driven by its owner's player (locks it), bit 1 law entity (wanted player's police),
  bit 2 parked (from a car generator), bit 3 mission/script, bit 4 dead/wrecked.
  A vehicle's state ends with its tuning code (u32, Vice Extended's tuning: `orthros_tuning.h`; 0 none — §13): an
  older client's reading stops before it, a newer one reads it only when it is there.
* EVENT subs (0x23) and TARGETED subs (0x24), by module: 0x01–0x1F players, 0x20–0x3F combat, 0x40–0x5F entities,
  0x60–0x7F world, 0x80–0x9F social, 0xA0–0xBF session.
* World variables (WORLD n × {id, value}): 1 forced weather (-1 none), 2 world cheat bits (bit list in the world
  module), 3–15 reserved for the world module. Records: keys 0x0100 + hideout index (garages, 160 bytes).
* WORLD_EVENT ids: 1 BIGBANG (blow up cars: each client its own), others by the world module.

## 6. Page (`src/web/mmo-link.js` + `src/ports/re3/play.js`)

`createMmoLink({ url, log, onState }) → link` (generic, no game knowledge; node-testable):
* `link.open()` connect (idempotent); automatic reconnection with backoff (1, 2, 4, 8, 15 s…) after an unexpected
  close, then the LINK_RESET pseudo-record is queued for the engine. A REFUSED record stops reconnection
  (`state 3`, `refusal` = reason) until `open()` again.
* `link.state()` 0 closed, 1 connecting, 2 open, 3 refused, 4 waiting to reconnect; `link.refusal()`.
* `link.send(bytes /*Uint8Array, one or more client records*/, unreliable)` → bool; unreliable data is dropped when
  `bufferedAmount` > 256 KB; reliable data is sent (or queued while connecting, ≤ 1 MB).
* `link.drain(heapU8, ptr, cap)` → bytes written: queued server messages, each as `u32 length | message bytes`
  (whole messages only; a message bigger than cap is dropped); 0 when empty; -1 once after an overflow (queue > 8 MB
  was emptied: the engine resynchronises).
* `link.away(bool)` (page source); `link.close()`; heartbeat PING every 15 s while open.
* play.js: when the version has `mmo`, `engine.orthrosNet = { ...link, user: () => username or '', signIn: () =>
  shell.showLoaderSignIn-like sign-in prompt, testing: URL has `mmotest`, testCommands: [], debug(json) }`, the url
  `/api/mmo/<versionId>/ws` (ws/wss from location). Visibility → `link.away(document.hidden)`; pagehide → close.
  `window.orthrosMmo` = { link, state: last engine debug object, command(str) } for the test harness.

EM_JS functions (engine, `src/extras/mmo/mmo_wire.cpp`), all non-blocking:
`OrthrosNetAvailable()` (Module.orthrosNet exists), `OrthrosNetOpen()`, `OrthrosNetClose()`, `OrthrosNetState()`,
`OrthrosNetRefusal()`, `OrthrosNetSend(ptr, len, unreliable)`, `OrthrosNetDrain(ptr, cap)`, `OrthrosNetUser(ptr, cap)`,
`OrthrosNetSignIn()`, `OrthrosNetTesting()`, `OrthrosNetTestCommand(ptr, cap)` (next command string or 0),
`OrthrosNetDebug(jsonPtr)`. Pointers are converted with `>>> 0`; bodies keep explicit semicolons (EM_JS is
stringified on one line); `EM_JS_DEPS(orthros_mmo, "$UTF8ToString,$stringToUTF8")`.

## 7. Engine (`src/extras/mmo/`, compiled only with ORTHROS_EXTRAS)

Files and owners (one agent each during the build-up; headers `mmo.h` = hooks called by the game's code,
`mmo_internal.h` = between modules; `mmo_weak.cpp` = weak defaults of every function so each module builds alone):

| file | module | content |
|---|---|---|
| mmo_wire.cpp | core | EM_JS bridge, record framing (Out/In), dispatch by type/sub range, link state machine (HELLO on open, LINK_RESET → HELLO + JOIN again), clock sync (PING every 2 s; offset from the best of the last 8 RTTs), AWAY detection (pause menu), lobby data (LOBBY/CHAR_RESULT parsed), request helpers, the entity registry (side tables by pool index: netid, owner, flags; netid ↔ entity), remote players table (PLAYERINFO), test commands + debug JSON |
| mmo_session.cpp | session | join flow (WELCOME → load the base world like the free mode's "new free game" → GameLoaded), world preparation (stop the single-player threads, $313 = 0, remove clothes and save pickups, interior state reset, perks: m_bGetOutOfHospitalFree / JailFree false), character apply (skin, money, weapons, health, armour, position, new-character defaults), CHAR_SAVE every 10 s and at death/respawn/leave/money or weapon change, pause menu in MMO (no save; "Leave multiplayer"), leaving to the main menu, guards (missions, SCRIPT_NAME stop list, time scale, adrenaline, debug menu for non-admins), death rules (no PassTime, no ClearExcitingStuffFromArea, skin kept at respawn), test auto-join |
| mmo_lobby.cpp | lobby | main-menu entry "ORT_MP" and pages: characters list, character (Play, Appearance, Delete), new character (pseudo text field, appearance, Create), delete confirmation, connection / sign-in / errors; skin list (Tommy's outfits, special characters, ordinary peds — names EN/FR) |
| mmo_players.cpp | players | local player state (PLAYER_STATE ~15 Hz moving, 2 Hz still), remote player puppets (CCivilianPed, special model slots MI_SPECIAL01..21, kinematic, animations, weapon in hand, aim IK, seated in vehicle puppets), name tags + wanted stars, "away" marker, interiors (other area → hidden), skin changes (PLAYER_INFO) |
| mmo_entities.cpp | entities | ambient replication: local entities found by pool scan → netid; ENTITY_STATE for those near any remote player (peds 6 Hz, vehicles 10 Hz within 250 m); puppets (create when the model is loaded, kinematic ProcessControl, interpolation 100 ms behind, CanBeDeleted false); ownership: generation predicate, migration instead of removal, claim on entering a remote car, OWNER handling (puppet ↔ real conversion), law entities (wanted player's police: kept by their owner), car generators link, car parks |
| mmo_combat.cpp | combat | shooter-authoritative damage (peds, vehicles, tyres, melee impulses, knock-off, car vs ped), shot visuals (bullet traces, sniper bullets, flame shots), projectiles, explosions and fires (each owner damages only its own entities), deaths and kill feed, pickups (dynamic ones created and taken, static ones taken) |
| mmo_world.cpp | world | clock from the server (CClock), weather (deterministic from the clock + forced var), traffic lights on the shared clock, world cheats as absolute bits + world events, garages (records + locks, door mirror) |
| mmo_social.cpp | social | chat (T opens a line; Enter sends; Esc cancels; history of 8 lines, 15 s; Orthros' window keys are its text while it is open: `ChatOpen`), server notices and kill feed lines, teleport list (the 9 key — `ToggleTeleport`, OrthrosExtras::WindowKeyDown —: the 17 save points on the pause menu's map — orthros_map.cpp: a marker each, clicked, Tab / arrows / Enter, wheel zoom and drag — or in the help's list, V or the buttons switching them; clicked or chosen with arrows/Enter; fade, LoadScene, teleport; in a vehicle the vehicle goes too), admin gate for cheats (non-admins: "reserved to administrators"; admins: world cheats → WORLD_SET/WORLD_EVENT, personal ones as in the game, slow/fast motion refused), Orthros' windows (0 help, 1 garage, 2 dressing, 3 arsenal, 9 teleport, Tab inventory) not pausing in MMO, everyone's |

### Frame order (one main-loop iteration)

1. `OrthrosFrameYield` (sdl2.cpp) — page events, WebSocket messages queue up.
2. `OrthrosMmo::Pump()` — drain the page queue, dispatch every record (handlers may create/delete puppets: this is
   outside CWorld::Process; when the world is not ready they only store), send nothing yet.
3. `inputEventHandler` — keys (`KeyDown`, `TextInput`) and mouse.
4. In game: `CGame::Process`: `BeginProcess()` after `CPad::UpdatePads` (chat key, lists); `CClock::Update` →
   `ClockUpdate()`; …; `PreWorld()` before `CWorld::Process` (puppet creation from pending models, conversions);
   `CWorld::Process` (puppets' ProcessControl = interpolation); `PostWorld()` after it (capture local player + owned
   entities); …; `EndProcess()` at the end (flush the frame's records in one `OrthrosNetSend`).
   In the frontend: `FrontendFrame()` after `FrontEndMenuManager.Process`, then flush.
5. Rendering: `Render2d()` (name tags, before the HUD), `RenderOverlay()` (chat, lists, notices over everything).

Timing rule: interpolation and send rates use wall-clock `emscripten_get_now()` (never CTimer, which pauses, clamps
and scales). Puppet transforms are applied every frame from the buffered states.

### Ownership and population (entities)

* Every non-player ped and every vehicle in the pools is either *owned* (simulated here, has a netid with our tag) or
  a *puppet* (a copy of another client's entity: kinematic, no AI, no physics integration, `CanBeDeleted()` false,
  `bIsLocked`/UNK_CHAR so the game's removers leave it alone).
* Generation (`MayGenerateAt(pos, kind)`, called by every ambient spawner: peds, traffic, boats, parked cars, car
  parks, emergency vehicles): allowed iff no present, not-away remote player in the same area within 300 m of `pos`
  is strictly closer to `pos` than the local player (ties: the more senior rank wins). Law spawns for the local
  wanted player always pass (they belong to the wanted player).
* Migration instead of removal: where the game would delete an owned ambient entity for distance, if a remote player
  is within that entity's removal radius (peds 51 m, vehicles 120 m ×1.5) → OWN give to the nearest such player; the
  local copy becomes a puppet (deleted later when out of our view). Never for law entities or mission entities.
* Puppets beyond 300 m (or in another area) are deleted locally; they come back with the next state.
* The mods' houses and interiors (docs/browser-ports.md, "Houses and interiors"; orthros_places.h): a door changes the
  player's area as the game's interiors do — his state carries it, his copy is hidden on the clients in another area, and
  the area changed (or a jump of more than 20 m: a room under the street) bumps his `life`, so the others snap him across.
  Each player goes through his own doors; save points are not shown in a shared world (no saves there), every place is
  bought.
* OWNER received: owner = us → convert the puppet to a real entity (peds wander, cars `JoinCarWithRoadSystem` +
  cruise); owner = other → our real copy becomes a puppet; 255 → delete.
* Entering a remote-owned empty car (or one with an ambient driver): claim it (and its occupants) optimistically
  before the enter animation; a car driven by a remote player is ridden in instead (section 17).
* Vehicles driven by the local player are owned by us with flag bit 0.
* Puppets count in the game's ped/car counters (density stays the game's where players overlap).

### Combat authority

* A hit on a puppet (bullet, shotgun pellet, melee, sniper bullet, car impact by our own driven car) is detected by
  the shooter's client, which sends TARGETED damage to the victim's owner with the raw damage, method, piece, direction
  and the attacker netid; nothing is applied to the puppet locally except effects (blood, sparks). The owner calls the
  game's own `InflictDamage` with the attacker's puppet as culprit (armour, the player's ×0.33, death, credit).
* Explosions, projectiles, flames and fires are EVENTs replayed on every client; each client damages only what it
  owns (and its own player); puppets are skipped. A remote shot only draws (trace, muzzle flash, sound).
* The local player's death: EVENT with killer netid (from the last network damage) and weapon; every client prints
  the kill line; the puppet plays its death and is revived at the respawn state.
* Orthros' weapons (`revc-orthros-new-weapons.patch`; docs/browser-ports.md "Orthros' weapons"): types 48-207 after the
  game's, a byte as the game's in every record — the player's state (the weapon in hand), shots, TARGETED damage
  (its method), projectiles, the character's weapons on the account (`CHAR_SAVE`) —; a type is valid when the version's
  data declares it (`IsWeaponType`: every client reads the same `data/orthros/weapons.dat`, so the same numbers). A
  puppet holds its owner's weapon (its model streamed, as the game's); a remote shot's flash is its base weapon's (none
  for nails); the projectiles of Orthros' weapons (a 40 mm grenade, a flare, a homing rocket, a thrown satchel charge:
  their own models) are replayed as the game's, their blast or fire their owner's EVENT.
* GODMODE (2026-11-30, an administrator's as every code of the help's list; docs/browser-ports.md "GODMODE"): the damage
  of the others reaches a player only through his own engine — a TARGETED hit applied by the game's `InflictDamage`,
  `VehicleDamage`, `BurstTyre` on what it owns, explosions and flames replayed and applied by each client to its own
  player —, and that engine refuses it as it refuses the game's own (`OrthrosExtras::Invincible`; a rider knocked off
  his bike falls as in the game, unhurt):
  an administrator in GODMODE stays at full health whatever the others do, his car undamaged (checked: `mmo-check
  --scenario godmode`, B's hits and shots). Two limits, both of the shooter-authoritative design: a car owned by
  another client — the admin its passenger — is damaged and wrecked by its owner's engine (the admin is not hurt by
  its blast, his own engine's), and a modified client could ignore damage anyway (the server keeps no health). A
  server-side rule would need the server to know the health of every character and the hits (it relays them only).

### Session flow

Main menu → Multiplayer → (page: not signed in → message + "Sign in" opens the page's sign-in) → lobby (LOBBY) →
choose / create a character → JOIN → WELCOME → the base world (`orthros\freemode.b`, as the free mode's new game, but
without the free mode's save rules) loads → `GameLoaded` → world preparation, character, world state, records →
`IsActive()` true → playing. Pause menu: no Save; "Leave multiplayer" → CHAR_SAVE, LEAVE → back to the main menu.
Tab closed: the last CHAR_SAVE (every 10 s and at every money/weapon change) is the character's state.

### Test hooks

With `?mmotest` on the page URL (`OrthrosNetTesting()`), the engine reads one command per frame from
`orthrosNet.testCommands` and publishes a debug JSON every 500 ms (`window.orthrosMmo.state`): `{ mode, link, slot,
admin, inWorld, pos, area, health, maxHealth, infiniteSprint, stamina, money, wanted, weapon, vehicle, players: [{slot, name, pos, dist, area, away,
visible, stars}], owned: {peds, vehicles}, puppets: {peds, vehicles}, lobby: {characters}, chat: [last lines],
fps }`. Commands: `join <name> [skin]` (create if missing, then join; from the main menu), `leave`,
`tp <x> <y> <z>`, `weapon <id> <ammo>`, `fire` (one shot — at its target as a pad's lock with the auto-aim, whatever the camera looks at), `aim <slot>` (turn to a remote player), `car <model>`,
`say <text>`, `cheat <code>`, `teleport <index>`, `die`, `money <n>`, `key <rsKey>`, `menu` (open the pause menu);
GODMODE's (`src/extras/orthros_godmode.cpp`): `godhurt bullet [damage]|explosion|fire|fall [height]|drown|tyres|blowup|burn|left`,
its state under `godmode`; the special vehicles' (`src/extras/orthros_aircraft.cpp`): `aircraftplace <model>` (a plane
put on the runway as the GARAGE does), `aircraftinput <throttle> <pitch> <roll> <yaw>|off`, `aircraftvtol`,
`aircraftfire`, `aircraftseen` (the smoothness count of the copies seen), its state under `aircraft`; the draw distance's (`src/extras/orthros_render.cpp`): `render lod|island|neo|alpha|budget
<value>`, `view <x y z> <tx ty tz>|off` (the camera fixed there), its state under `render` ({ drawDistance, lodScale,
lodMultiplier, island, farClip, fogStart, weather, streaming: { used, available, requested }, view, msaa, ps2Alpha,
colourFilter, motionBlur, neo }) and its lists under `renderLists` ({ visible, offscreen: [now, most, capacity, times
grown] — CRenderer's view lists —; sorted, alphaEntities, alphaUnderwater, alphaAtomics, alphaBoat: [capacity, times grown]
— the sorted lists of transparent things —: `revc-orthros-ini-visible.patch`, they grow as a view asks more); the ini
file's (`src/core/re3.cpp`): `initest old|keys|badbindings|garbage|big|truncated|range` (a made reVC.ini read and written
as the game does, twice, its result checked, the player's own file put back), its result under `iniTest` ({ case, ok,
runs, ms, detail });
the garage's (any player's, `src/extras/orthros_garage.cpp`): `garagemenu`, `garagepick <model>`, `garagecolour`,
`garagespawn [model]` (its views, tabs and orders through `key V`, `key TAB`, `key S`
and the mouse), its state under `garage` ({ open, listOpen, rows, vehicles, selected, keyed (the selection framed: the
keys'), preview (the list view's), colours (the selected vehicle's), notes ([[model, "cannon,proof,…"]]: what is
special under each card shown, "" none), panel and turn (the list view's preview: its place and its angle), place, placeOf,
screen, last: { model, index, ok, pos, here }, view: grid|list, tab: 0 all, 1 + a kind, sort: name|speed, columns,
jobs, pictures: { ready, loading, failed, made, size, shown, shownReady }, cards: [[model, left, top, right, bottom]],
tabs: [[left, top, right, bottom]], views, sorts } — places in the screen's pixels, as last drawn: a card, a tab or a
button to put the mouse on); the inventory's (`src/extras/orthros_inventory.cpp`; opened with Tab pressed on the page,
its weapons dropped with `key J` or a click on their Drop button): `inventory` (any player's: opened or closed) and `invgoto` (an
administrator's: the player on the last weapon dropped), its state under `inventory` ({ open, listOpen, skin, preview:
none|loading|ready|failed, selected, inHand (weapon slots), controls (the player's, `DisablePlayerControls`), refused
(their value when Tab was last refused), vehicle, screen, drops, last: { weapon, ammo, pickup: none|live|gone, pos },
map: { zone (the game's zone key of the player's place), layout: { scale, left }, and orthros_map's: screen, tiles,
size, centre, player: [x, y] (-1 off the map), markers }, cards: [[slot, weapon, ammo, left, top, right, bottom,
dropLeft, dropTop, dropRight, dropBottom]] }); Orthros' windows: `window` (help|garage|dressing|arsenal|teleport|
inventory|none) and `actionKeys` (the game's Action's keys, rsKeyCodes: 69, E, by default); the chat's line being
typed: `chatInput` (its ASCII). Orthros' window keys are pressed on the page (mmo-check's `press(code[, key])`:
Playwright's press, or another layout's event dispatched — an AZERTY's Digit1 with the key "&"), never by `key`, which
gives the game an rsKeyCode behind the layer that reads the keys' places;
the arsenal's (any player's, `src/extras/orthros_arsenal.cpp`): `arsenalmenu`,
`arsenalpick <weapon>`, `arsenalgive [weapon]` (a weapon by its id: `colt45`, `m4`,
`minigun`…; its tabs and orders through `key TAB`, `key S` and the mouse), its state under `arsenal` ({ open, listOpen,
weapons, selected, models: { ready, loading, failed }, screen, pending, last: { weapon, type, ok, ammo, given
}, kinds: [{ tab, slot, carried, tabNote, heading }] (each kind's weapons carried — "knife+brassknuckle" —, "" none, and
its tab's and heading's notes as last drawn, null not drawn), held, carried: [[type, ammo]], copy (the selected weapon's axes and extents), and
the grid's — `Cards::Debug`: tab, columns, keyed, choice, pictures, cards, tabs, choices, place, placeOf }; `held` and
`carried` are the player's weapons in any game, the free mode's too). The grids' cards are still (no live model: the
`garageturn`, `dressingturn` and `arsenalturn` commands are gone since `revc-orthros-cards-still.patch`).
The movements on foot's (`src/extras/orthros_move.cpp`, an administrator's in a shared world, anyone's in the free
mode): `movecrouch` (the crouch key one frame: the free mode's — the shared world's players module has `crouch`,
`walk`, `sprint`, `jump`), `holdkeys <seconds> [aim] [left|right|forward|back] [sprint]` (those keys held in the game's
time: the aim key is the game's target key), `climbtest` (a climb looked for in front of the player now) and `climbfind
low|high|fence <radius>` (around the player, a place on the ground in front of something to climb of that kind and
the heading to face it), `pedclimbtest` (the game's ped nearest the player put at the last `climbfind`'s place, jumping
at its climb), its state under `move` ({ loaded, ducking, crouch (bCrouchWhenShooting), stance (the crouch's
blend, -1 none), anim (the movements' strongest animation), camDrop, climbing, hanging, vault, pedState, climbs, hangs,
vaults, rolls, rollKeys (the crouch or jump keys pressed during a roll: he stands up at its end), jumps (the player's
jumps launched), airFrames (the last one's frames looking for a climb in the air), crouchWalks, pedClimbs (the game's
peds' climbs), last (the player's last climb: low|high|fence|
fencehigh), found, kind, h (`climbtest`'s), find: { count, kind, ok, pos, heading, h }, pedTests, pedFound, pos,
standing, group (the
movements' animation group), ids: { duck, std, first } (the crouch's stance's animation and group, the group's first
animation) }). The swim's (`src/extras/orthros_swim.cpp`, an administrator's in a shared world, anyone's in the free
mode): `swimtp <x> <y> <z>` (the free mode's `tp`), `swimface <degrees> [camera degrees]` (the player turned, the camera
behind him or round him), `swimmove <seconds> [sprint]` (the walk keys held toward where the player faces, whatever
the camera, the sprint key too — on land as well) and `swimdown|swimup <seconds>` (the crouch key, the jump key), held
in the game's time, `swimjump`, `swimclimb` (an edge in front climbed now), `swimcam <right> <forward> <up>|off` (the game's fixed
camera at that offset from the player, looking at him: the checks' side views), `swimfind edge|beach <radius>` (around
the player, the nearest deep water with an edge to climb or a shore to swim to), its state under `swim` ({ loaded,
mode: off|surface|under|climb, anim, animId, animTime, animSpeed, speed, fast, stamina, level, water, depth, inWater,
weaponShown, edge, entries, shore, climbs, boats, ejects, dives, last (entered|shore|climb|climblow|boat|deck|
ejected|dive), enterKeys, carSought, boatTried (the enter key in the water), health, breath, camZ, group,
firstAnim }), `swimPhys` (the controls' frames and velocity, the ped's; driving) and `swimFind`. The parachute's
(`src/extras/orthros_parachute.cpp`): `paraheli <x> <y> <z> [heading]` (a Maverick held there — a hover —, the player
its driver; out of it by the game's exit key), `paraput <x> <y> <z> [heading]` (the player there on foot), `paraopen`
(the open key once), `parasteer left|right|brake|fast <seconds>`, `paracam <right> <forward> <up>|off` (the game's fixed
camera kept at that offset from the player, looking at him), `parawatch <x> <y> <z>` (fixed there, looking at the
nearest other player's copy under a canopy), `paraprobe <x> <y>`, `paratop <x0> <y0> <x1> <y1> <step>` (the highest roof
in a box), `paraedge` (the player on a roof put on its nearest edge over a drop that goes on, facing it), `paraleap` (a
step past that edge at the roof's height); its state
under `para` ({ loaded, group, firstAnim, models, mode: off|freefall|opening|open|landing, draw (0 none, 1 pack, 2
canopy, 3 collapsing), height, overWater, vz, forward, unfold, anim, heading, health, armour, hurt (the last damage:
amount, weapon type, mode, height), starts, fromAircraft, manual, auto, landings, waterLandings, startHeight,
openHeight, landSpeed, seen, seenOpen (other players' copies with a pack, a canopy), probe, top, edge, render,
atomics (the objects' models there) }). The jetpack's
(`src/extras/orthros_jetpack.cpp`): `jetpack on|off` (put on — the arsenal's give —, taken off as the exit key takes it),
`jetexit` (the exit key once, its own path), `jetfly up|down|fwd|back|left|right|fire|aim|stop <seconds>` (its keys held that
long in the game's time), `jetput <x> <y> <z> [heading]` (the player put there, at rest); its state under `jetpack` ({ loaded,
model, modelLoaded, worn, pending, flying, draw (0 none, 1 worn, 2 its flames lit), level (its engine's), vel, height
(over what is under him), pos, heading, standing, air, state, health, armour, weapon, gun (a weapon in hand), weaponShown,
anim, weights (its poses': hover, stand, forward, back, left, right; the gun's arm: level, up, down), gives, cheats,
takeoffs, landings, laid, dropped, pickedUp, fires (shots: its clip down, or its ammunition), waterStops, controls, maxZ, laidAt, last,
seen, seenLit (other players' copies wearing one, their flames lit), render, drawAt, swimming, inVehicle, camHeading,
group, firstAnim, aiming (the game's: Vice Extended's aim), aims, rockets (fired, their recoil), ammo, across (his speed
to his left, m/s), partial (the strongest of the game's partial animations: a weapon's), clip, weaponState,
fireFrames (frames with the fire button held), fireCalls, fireOk (the jetpack's own shots: tried, fired), throws, hold
(the rocket launcher's shoulder stance's blend), thrownHeld (a thrown weapon's button held, seconds), shotWhy (the last
shot asked for: its weapon, the weapon's state, its timer to go, its clip) }).
mmo-check's `clip()`
films a page's own frames one at a time (the engine's frames held on requestAnimationFrame, each released, drawn and
photographed; an mp4 at 16.67 frames a second: about the game's speed at the test machine's ~60 ms a frame).

### Movements on foot and swimming (2026-11-30)

The players crouch, walk crouched, roll, climb and swim (`src/extras/orthros_move.cpp`, `orthros_swim.cpp`;
docs/browser-ports.md "Orthros' modified Vice City": Vice Extended's movements and Orthros' swim), each client its own
player, the same rule for all. Nothing of it is on the wire: their animations are an animation group of the game's
(`ASSOCGRP_ORTHROS_MOVE`, anim/orthros_move.ifp loaded at the start as `ped.ifp`), and the crouch's stance and the
sprints with a weapon replace the game's in its own groups, so a player's copy mirrors them as any other — its owner's
strongest ones, their time, speed and blend (PLAYER_STATE's animations) — at its owner's place: the crouch's stance,
its walk and rolls, the climbs (the copy's place follows its owner's up the wall), the swims at the surface, the dive
and the strokes under water. The new ped states (`PED_CLIMBING`, `PED_ROLL`) are only in PLAYER_STATE's informative
ped state (the clients run one release). A copy never climbs, crouches nor swims by itself: puppets run no AI nor
buoyancy (`PuppetPedControl`), and the climbs and the swim ask `IsPuppet`. The game's peds a client owns climb there;
their copies on the others (mmo_entities: positions and move states only) slide up instead of climbing. Checked by
`tools/re3/mmo-check.mjs --scenario move,swim --admins …` (A crouches, walks crouched, climbs a ledge found near the
hotel; B sees A's copy play each where A is; then the swim's): 2026-11-30, 17/17 in 90 s over `-plus-r18`.

## 8. Test plan

* `node --test tests/mmo.test.js`: manifest validation; REFUSED without sign-in / cross-origin 403; lobby CRUD (name
  rules, uniqueness, max); JOIN → WELCOME; relay (from stamping, owner check, TARGETED routing); OWN claim/give/lock
  flag; departures → OWNER reassignment by distance; records/locks; chat rules + history; WORLD_SET admin only; clock
  frozen while empty; persistence across server restart; limits.
* `node --test tests/mmo-link.test.js`: framing, drain format, overflow, reconnection + LINK_RESET, away.
* Engine: every module builds (`/tmp/orthros-scratch/mmo/dev/build.sh <src> <build> <id>`), then
  `tools/re3/mmo-check.mjs` (two pages in one Chromium, two accounts, `?mmotest`): join both, see each other
  (positions within 2 m), chat both ways ("garage" said a line, no window; the chat's line open, a 1 typed there and
  no window), shoot → damage → death → respawn at hospital with −$100 and no weapons,
  ambient peds/cars near both present on both (same netids), owner migration when one walks away, wanted level →
  remote stars + cops visible to the other, world cheat by the admin applied on both, refused for the other, teleport
  list, garages store/restore across clients, leave + rejoin restores state, server restart → page reconnects;
  `vehicles` (~40 s with the joins, a few of them its own): the garage's grid opened by an ordinary player (1; the world
  not paused), the motorbikes' tab clicked, the mouse over a card changing nothing (its picture's pixels compared, the
  selection, no model asked) and its click, the vehicle seen by the other as a copy; `freevehicles` (alone, the free
  mode; `--width 1280 --height 720` for its photographs): the grid over the paused game, the pictures of the cards
  shown made all the same, what is special under the cards (the Comet's four-wheel drive, nothing under the Banshee's; the
  emergency tab: the Rhino's cannon, proof and blast, the fire truck's water cannon; the Voodoo's hydraulics), the
  mouse over a card changing nothing, Right framing the next card and C making its picture again in its next colours,
  S ordering by top speed, V showing the list (its preview turning: its angle and pixels) and the grid again
  (photographs: the grid, a card under the mouse, the framed card, the emergency tab, the order by speed, the list); `inventory` (`--admins`, ~50 s with the joins, ~20 s its own): Tab opens A's inventory (the world
  not paused), the M4's Drop clicked, the M4 and its rounds on the ground in front of A, seen by B, taken by B on it,
  A's pickup gone; `freeinventory` (alone, the free mode, `--width 1280 --height 720`): Tab over the paused game, the
  skin's preview ready, a card under the mouse and Enter, J, another weapon in hand, the pickup taken again (two
  photographs); `arsenal` (~50 s with the joins, ~20 s its own): the arsenal opened by an ordinary player (the
  world not paused), each kind's tab and heading telling the weapon carried of it, a Kruger given (`arsenalgive`) told
  at once, the assault rifles' tab clicked, the mouse over the M4's card changing nothing and its click: an M4 in B's
  hand, 150 rounds more, the arsenal still open, the rifles' tab telling the M4; Left framing the Kruger's card; Esc; A
  sees the M4 in B's hand; B leaves and joins again with it; `freearsenal` (alone, the free mode, ~60 s, ~15 s its
  own; `--width 1280 --height 720` for its photographs): the grid over the paused game, 33 weapons, the pictures of
  the cards shown made, the kinds told, the melee tab's 11 (the brass knuckles among them), the heavy weapons' tab,
  the mouse over the minigun's card changing nothing,
  its click: 500 rounds more, in hand, the grid still open, its tab telling it; S by damage; Esc, the game going
  on; `freesaves` (alone, the free mode, ~60 s): a save from the pause menu kept in the
  browser at once, the page reloaded at once, "Continue" and "Load Game" on it (docs/browser-ports.md, "The free
  mode").

## 9. How it was checked (2026-10-21)

* Node: `tests/mmo.test.js`, `tests/mmo-link.test.js`, `tests/mmo-check.test.js` (44 tests); `make test` green.
* Every module was reviewed and each finding verified by a second reader before being fixed (server: abuse limits,
  locks kept while away, records' key ranges, ping frames for hidden tabs, name rules; engine: untrusted bytes on every
  record, garage records sanitised, resynchronisation resets, leaving during an outage, the arrest penalty,
  test commands an allow-list for non-administrators, pickups claimed once).
* `tools/re3/mmo-check.mjs`, two players in one headless Chromium (SwiftShader, 0.3–2 frames a second), on a test
  server, development build then the pinned `revc-web-e3bf84d-plus-r1`: setup, basic (each sees the other within 2 m,
  away, money and place kept across leave/join, a dropped connection rejoined), chat, combat (shots, death, the kill
  line, respawn at the hospital with −$100 and no weapons), the combat module's own scenarios (TARGETED hits, blast,
  pickups, flames, grenade, vehicles), population (copies of the other's peds and cars with the same network ids, the
  owner's departure handing them over), world (cheats refused for a non-administrator, wanted stars over the
  administrator, police copies seen by the other, a world cheat on both, the teleport list with a wanted level),
  garage (a car stored by the door closing, kept by the server, known by the other). Last full run 51/56 (the five:
  harness waits and a ram too soft to hurt a player, as in the game — since adjusted); the pinned release 20/20 on
  basic, chat and population. `tools/re3/check.mjs`: reVC `--new-game`, the Orthros Edition `--new-game` and free mode
  through the menu, unchanged.
* Bandwidth: a player's link carried ~0.3 KB/s on average over a 30-minute run with both players together (states of
  the other player and of ~10–20 shared entities); well under the owner's slowest link (85 KB/s), not measured on a
  throttled link.
* Not checked in a real browser at 60 frames a second, nor on a real GPU: the feel of the remote players' animations
  and vehicles, and the population's density where three or more players meet.

### Several players (2026-10-21)

`tools/re3/mmo-check.mjs --players 3|4 --scenario crowd,perks --admins <test server's admins.json>` (one Chromium, one
browser context per player, all administrators of the test server; pages at 0.1–3 frames a second, slower when one of
them loads a scene: they share one GPU process):
* crowd: every player lists and sees every other within 2 m (its copy with its name), every chat line seen by all, an
  administrator's wanted stars seen by all; the shared entities audited over six samples (each network id owned by one
  client only, no copy of an id nobody owns, every copy naming its real owner, the entities near another player copies
  there); A kills B while the others watch (the kill line on all; B back at the hospital with 200 health, $100 less, no
  weapon, seen there by all); the last player leaves (dropped by all, the entities it owned taken over by those who
  stay, no copy left behind) and comes back (its money and place); a world cheat on all; a car stored in a hideout by
  C known by all.
* perks: every character has 200 health at most and the infinite sprint (the debug state's `maxHealth`,
  `infiniteSprint`, `stamina`); a new character starts with 200 health, $5000 and a pistol at the hotel; a sprint does
  not tire.
* freemode (`--scenario freemode`, one page, no shared world): the menu's free mode (ArrowDown, Enter, Enter, each sent
  again until the menu's page and row show it was read), 9 pressed, the second place chosen with the arrows and
  Enter, the player moved there (the debug state's `freeMode.pos`).
* freekeys (`--scenario freekeys`, one page, the free mode, ~70 s with the start, ~15 s its own; `--width 1280
  --height 720` for its photographs): Orthros' window keys — an AZERTY's 1 (the page's event: code Digit1, key "&")
  opens the garage over the paused game, 2 the dressing instead, 2 again closes it; 0 the help (photographed), Tab the
  inventory instead with its map, the player's arrow on it and the place's name (photographed), Tab closes it, the
  map's tiles let go, both Tabs' default prevented (the page's focus never moves); 9 the teleport, 3 the arsenal
  instead, Esc; in the pause menu 1 opens nothing; `GARAGE` typed opens nothing; the game's Action on E.
* freeteleport (`--scenario freeteleport`, one page, the free mode): 9 opens the map over the paused game
  (the debug state's `teleportView`, `teleportMap`: its 17 markers' places in pixels, its tiles loaded), the mouse over
  the third marker selects it, its click moves the player there; opened again, Tab selects the first marker, V shows
  the list on that row (`teleportRow`), Down and Enter move the player to the second place; opened again: the list
  (the view kept), Esc closes it.

Results on the development build (fork commits 79774f94, b09e6439): 3 players 40/40 (crowd 27, perks 6), 4 players
42/42, free mode 6/6; the two-player scenarios again (`--scenario all`) 59/60 then the failing one passed alone (a
player killed by the burning wreck the vehicle scenario leaves, out of its place: the population scenario now gathers
them again; vehicles and population then 14/14). A player's link: ~0.1–0.3 KB/s each way. One engine bug found: a remote pickup's copy waiting for its
model was dropped after 10 s of wall-clock time, before a slow client (a few frames in that time) had streamed the
model — never made there, never collectable; now 10 s and at least 120 frames (the debug state's `pickupCopies`: a
copy made "late" in a 4-player run, which the old rule dropped). Everything else that failed on the way was the
harness under the test machine's 0.1–1 frame a second: respawns (up to 10 minutes), the exit key missed, flames
leaping over a player at large time steps, a player knocked down (flames set fire only to one in control, as the
game's), a second teleport asked during the first one's fade (not taken: the list cannot be opened then either), a ram before
the other player's copy was made (its special model still streaming).

## 11. Away players, crimes on copies, the appearance picker (2026-10-22)

* An away player (pause menu open, or tab hidden) is hurt like anyone: the shooter sends every hit; a client in its
  pause menu applies hits at once (its death told at once, the fall played when the game runs again); a hidden tab's
  frozen engine applies the waiting hits when it runs again, up to 120 s old for hits on the player or its vehicle
  (other entities 20 s), never one stamped before the player's last spawn or join.
* Crimes: shooting or killing a cop, a ped or a player — a local one or another client's copy — counts as the game
  counts it (its own code reports the crime on the shooter's side before the hit is forwarded); stars shown to all.
* Appearance picker (`mmo_skins.cpp`, page `MENUPAGE_MMO_SKINS`): Men / Women / All, 168 skins sorted by category then
  name (Tommy's outfits, story characters, police and services, gangs, jobs and extras, Vice City's people), a live
  3D preview turning in its idle stance, keys, mouse, wheel, scrollbar; the models read from the game's archives by the
  picker itself before any game is loaded (never blocking a frame). The same models (`Skins_ModelState`,
  `Skins_DrawModel`, twelve kept) serve the in-game dressing grid (`orthros_dressing.cpp`, the 2 key), its pictures and its live
  skin; a skin chosen there is worn by `Session_Dress` (`ApplySkin`, then `SetMySkin` in the world). The inventory
  (`orthros_inventory.cpp`, the Tab key) draws the player's own skin with them, seen from the front over the game.
* Fixed meanwhile: the player's idle animations freed under another player's copy (a crash when two players stood
  idle together); the browser's streamed sound waiting forever on its two channels (a page frozen at 100 % CPU — also
  in reVC's card).
* Checks: `mmo-check.mjs` scenarios `away`, `aim` (real mouse clicks: M4, shotgun, bat), `stars`.

## 12. Vice Extended's aiming, first person and drive-by (2026-11-30)

Orthros' Vice City takes Vice Extended's free aim, first person and drive-by (docs/browser-ports.md, "Vice Extended";
D142). Nothing new on the wire: they are the player's own states and the game's own shots.
* The aim: Vice Extended aims through the game's `SetAimFlag` (`bIsAimingGun`, `m_fLookDirection`) and
  `m_fFPSMoveHeading` (the pitch), which PLAYER_STATE already carries (flag `PF_AIMING`, aim yaw and pitch): the copy
  aims its arm as before, on foot or seated (the drive-by).
* The animations: Vice Extended's walking aim (`GunMove_*`, `Gun_stand`), seated drive-by poses (`CAR_sit_DB`,
  `Drive_*_DB`, `DRIVE_BOAT_*_DB`) and deaths in vehicles (`CAR_die_*`) are in the game's own groups (the standard one;
  `anim/orthros_vext.ifp` on every client): PLAYER_STATE's strongest animations name them by group and id, the copy plays
  them as any other.
* The hits: the shooter's engine fires as in the game (on foot, in first person, out of a vehicle); a copy hit goes to
  its owner through `mmo_combat.cpp` (`PedDamage`), as every other hit.
* The first person is the local camera's only (the others see the player as ever).
* Checks: `mmo-check.mjs --scenario vext --admins` (A's pistol aimed freely, its shot hurting B; A's M4 aimed while
  walking — B sees A's copy aim and play `GunMove_FWD` —; A's shot in the first person hurting B; A aiming out of a car
  with an Uzi, B seeing A's copy aim from its seat, the drive-by's shot hurting B — the real buttons, Vice Extended's free
  camera on, the test's `look` now turning the vehicle camera too (`Combat_LookAt`) —) and
  `--scenario freevext` (alone, the free mode). The `aim` scenario passes as before with them (13/13, 125 s).

## 13. Vice Extended's tuning (2026-11-30)

Orthros' Vice City takes Vice Extended's tuning (docs/browser-ports.md, "Vice Extended's tuning"; D142): its parts on its
cars' frames, its wheels and its settings (engine, brakes, suspension, armour, tyres, hydraulics), put on in the garage's
tuning view, at random in the traffic.
* The wire: each vehicle's ENTITY_STATE ends with its tuning code (u32: 29 bits — wheels 5, spoiler 4, skirts 1, roof
  scoop 1, bonnet scoop 3, vents 2, engine 3, brakes 3, suspension 2, armour 3, tyres 1, hydraulics 1; each an option
  number, 0 none). A part put on or taken off sends the state at once (`Changed`); a copy whose code differs takes it
  (`TuningApply`: the owner's parts, wheels and settings), the traffic's random parts alike. An older client stops
  reading before the code (its copies stay plain); a newer one reads it only when the state has it.
* The hideouts' records (keys 0x0100 + index, `CStoredCar`'s 40 bytes): the parts in the flags' bits 8-23 with a mark in
  bit 31, the settings in the two bytes of padding — kept from and to the server when valid (`TuningSanitize`), cleared
  otherwise; a record without the mark is the game's, as before.
* Test hooks: the state's `tuning` ({ installed, vehicle (the player's model), modifiable, code, slots: [[option on,
  options its frames take]…] (the 12 kinds), stores, restored, restoredModel (the last `tunestore`'s copy), near: [[model,
  code, copy]…] (the tuned vehicles within 60 m, copies of the shared world told) }); the garage's `tune` ({ model, code,
  open, the cards grid's state: "kind:option" cards }) and `tuneView` (its button); the commands `tuneset <kind>
  <option>`, `tunecode <hex>`, `tunerandom` (Vice Extended's random parts forced), `tunestore` (the player's car stored
  as a garage of the game stores it and made again 6 m away), `garageview <grid|list|tuning>`, `tunepick <kind>
  <option>` (that card selected, its place known: the checks' mouse clicks it).
* Checks: `mmo-check.mjs --scenario freetune` (alone: a Sabre's spoiler and wheels put on by a click on their cards, the
  spoiler taken off, stored and made again with its parts) and `--scenario tune --admins` (B sees A's parts on A's car's
  copy, then without the spoiler).

## 14. Vice Extended's police, cheats and collectibles (2026-11-30)

Orthros' Vice City takes Vice Extended's police, AI, cheats and fixes (docs/browser-ports.md, "Vice Extended's police,
cheats and collectibles"; D142). Nothing new on the wire: each player's police is his own game's, as before.
* The cheats: its eight in HELP's list, gated as every code of the list (an administrator's only). AIRWAYS (cars hover,
  `CVehicle::bAirWaysCheat`) and BIGHEADS (`CPed::bBigHeadsCheat`) change what every vehicle or pedestrian does or
  shows: world cheats, the world's variable 2's bits 16 and 17 (`WC_AIRWAYS`, `WC_BIG_HEADS`), set and cleared for all
  as the others; the other six are personal.
* Test hooks: the state's `vext.police` ({ level, hides, lost, seenMsAgo, lastSeen, searching (cops looking for him),
  onPath (police cars on a wanted path), maxCops }), `vext.cheats` ({ invincible, noWanted, rcRocket, airWays, bigHeads
  }), `vext.collect` ({ shown, packages, rampages, icons }), `vext.wantedPaths` (paths read), `vext.health`,
  `vext.regen`; the commands `vextunseen <ms>` (the police last saw the player that long ago), `vexthealth <n>`,
  `vextpickups` (a hidden package and a rampage's pickup put near the player), `vextmap` (the open pause menu on its
  map), `vextcollect <0-2>`.
* Checks: `mmo-check.mjs --scenario freerest` (alone, the free mode: the paths read; in the mansion two stars, five
  cops, hidden, lost; the cheats on and off; the health back up; the map's overlays).

## 15. Vice Extended's turn signals (2026-11-30)

Orthros' Vice City takes Vice Extended's vehicles and lights (docs/browser-ports.md, "Vice Extended's vehicles, lights
and icons"; D142).
* The wire: a vehicle's ENTITY_STATE flags (u16) carry its turn signals — `VF_SIGNAL_LEFT` (1 << 12), `VF_SIGNAL_RIGHT`
  (1 << 13), both the hazard lights —; a copy (`OrthrosMmo::IsPuppet`) takes them, its own AI's signals left aside. An
  older client ignores the two bits.
* The VCPD WinterGreen as a police bike, the distant lights, the icons and the story's autosave are each player's own
  game's (the autosave never in a shared world).
* Test hooks: the state's `vext.lights` ({ model, newLights, lightTextures, signals: [left, right], lightsOn,
  steeringWheel, policeBike, siren, traffic, trafficSignalling }), `vext.icons` ({ keys, radio, sights, sightPref,
  weaponSight, helpIcons }), `vext.distantLights` ({ on, ms, msMax }), `vext.autosave` ({ pending, saves, result,
  slotOk, firstSlotOk, freeSaves, freeMode, onMission, waits: what a pending autosave waits for — "mission",
  "cutscene", "fade", "vehicle", "control"… }); the commands `vexttime <h> <m>`, `vextsiren`, `vexthelp`,
  `vextmissionpassed`, `vextnomission` (the script's "on a mission" flag cleared, as a mission's end does),
  `vextstoryseed` (the free mode's start copied as the story's first save).
* Checks: `mmo-check.mjs --scenario freelights` (alone, the free mode at night: the icons, a pistol's sight, the distant
  lights' cost, Vice Extended's Admiral's lights and Z/X/Y, its Perennial II and Manchez, the WinterGreen's siren, the
  traffic's signals, no autosave there) and `--scenario storyautosave` (a story game: a mission passed autosaves).

## 16. Vice Extended's photo mode and pedestrians' colours (2026-12-01)

Orthros' Vice City takes Vice Extended's photo mode and pedestrians' colours (docs/browser-ports.md, "Vice Extended's
photo mode, pedestrians and pad icons"; D142).
* A shared world cannot pause: there the photo mode leaves the world going on — the other players, the traffic, the
  world's clock — and holds its player still (his controls off: `PLAYERCONTROL_ORTHROS_PHOTO`; the others see him
  standing where he was); its sky's tab is left out (the clock and the weather are the server's) and its character's (a
  stand-in posed in a world that goes on); it closes when its player is hurt, dies or is busted. Its camera, light and
  effects are its player's own. Nothing new on the wire.
* Pedestrians' colours: an owned pedestrian takes its colours by its id once registered (`CPed::SetClothingVariation`),
  its copies by the same id: the same colours on every screen, no wire change.
* Test hooks: the state's `vext.photo` ({ on, pausesWorld, holdsPlayer, menu, tab, fov, photos, playerControls, cam,
  standIn, gameMs }), `vext.padIcons`, `vext.peds` ({ count, varied, models, colours }); the page's
  `portSession.engine.orthrosPhotos` (the last photos' names and sizes); the commands `vextphoto`, `vextphotoshot`,
  `vextphotomenu`, `vextphototab <+1|-1>`, `vextped <model> [count]` (pedestrians of that model ahead of the player).
* Checks: `mmo-check.mjs --scenario freephoto` (alone, the free mode: the pedestrians' colours, the pad icons, P, the
  game's time still, its menu, the character's tab and a skin on its stand-in, the camera moved, a photo downloaded, P
  again, the pause menu's row) and `--scenario photo` (a shared world: the world going on, A held, its tabs, closed when
  hurt).

## 17. Riding together, positions in step, the others on the map (2026-12-24)

The first evening with three real players (telemetry and `mmo:` log of 2026-12-24; one of them on a 4-core, 4 GB laptop at
20-30 fps): two sessions of three frozen for good ("la page ne répond plus"), a player drawn sitting in the air beside a
car, a friend's car that could not be entered. The owner's requests of that day are binding: passengers as long as there is
room; the others on the teleport's and Tab's maps, blinking, their names small; no appearance to choose before joining;
Tab an overlay that never stops the player, in every mode; how many play shown on the characters' screen and after.

* **Passengers** (`mmo_entities.cpp` "riding with another player"). The enter key at a vehicle another player drives
  (`PlayerMayEnter`: his last state's driven flag, his copy at the wheel, or his PLAYER_STATE's seat) seats the local
  player beside him at once — no door, no walk: the first seat free both here and by the others' states (`FreeSeat`), up to
  8 m/s, within 2.5 m of its sides; no seat left or too fast, a line says so. The vehicle stays its driver's: owned and
  simulated by him, a copy for the passengers, never claimed by them (`KeepPlayerVehicle`, `DrivenByLocalPlayer`: the wheel
  only). Nothing new on the wire: PLAYER_STATE's vehicle and seat. The exit key gets a passenger off beside the vehicle at
  any speed (`PassengerLeaves`; over 6 m/s he falls). Among
  the vehicles around, another player's counts twice its closeness (`CPlayerInfo::EvaluateCarPosition`): on a busy road the
  key took the traffic going by in front of him 7 times out of 21, 0 out of 21 since. A boat is boarded the same way, from
  its deck or swimming (`orthros_swim.cpp`).
* **The driver away or gone**: away (his pause menu, his tab hidden), the server hands his vehicle over; the passenger
  gives it straight back (`Entities_OnOwner`) and waits in it — taken, a helicopter would fall —, up to 15 s without a
  state from its owner, then he gets off. Gone, it is the passenger's own to leave. A vehicle deleted here lets the local
  player out first (`DeleteEntity`): the game's destructor took him out of the world for good. Beside a driver the garages
  neither charge nor paint (the driver's client does), the engine is not heard through the passenger's own keys, and he
  falls with the driver off a bike (`KnockOff`).
* **One seat, two players** (`SettleSeat`, every frame): the same rule on every client. The wheel: the vehicle's owner's by
  the server's table — the other one becomes his passenger, his own copy yields (`BecomePuppet`) —; another seat: the senior
  player's (rank). An entity simulated here that the server's table gives to another (`YieldLost`) becomes his copy as soon
  as the local player has left it: it used to stay where it was left, its owner's states unread.
* **Never sitting in the air**: a rider whose vehicle is not here (its model on its way, its seat taken) is hidden, without
  collision, until it is (`Remote.waiting`). Drawn at his place in the sitting pose, he also stood inside cars — what threw
  them at absurd speeds and froze the page (below). A player's vehicle is copied whatever the pools' room.
* **As late as their states come** (`Players_Delay`): copies were shown 100 ms behind, less than a state takes to come over
  the Internet from a player at 20 fps (its way, the 66-100 ms between two): they ran on guesses. Each player's need — a
  state's age when it arrives plus the time to the next — is watched, its worst kept a while; his copies and his entities'
  are shown that late, 100 to 400 ms. `Players_Ease`: a copy goes on at its velocity and is drawn to where the states put it
  in ~90 ms, instead of jumping (over 6 m: at once).
* **On the maps** (`orthros_map.cpp` `DrawPlayers`): each other player a round dot of his chat colour, blinking out of step,
  his name small beside it (grey: away), on the teleport's map (9) and Tab's.
* **How many play**: the server's ONLINE record; "3 joueurs en ligne" at the bottom of the characters' pages, under the
  radar while playing, under Tab's map.
* **Freezes** (each reproduced by `world-check.mjs --scenario soak`, none left in 20 games of a minute played at
  random by two to four players, where `-plus-r48` froze in 3 to 5 of 28): `CPhysical::ProcessCollision`'s
  number of steps is a byte made of a speed — past 127 the conversion gives anything in WebAssembly, thousands of millions
  of steps — (bounded, and speeds limited: `LimitSpeeds`); `CCarCtrl::WeaveForPed` / `WeaveForObject` divided by a distance
  of 0 (a player's copy at a car's centre), an infinite angle never brought back under pi, and
  `FindAngleToWeaveThroughTraffic` looped while two values that were not numbers differed. Crashes: a door's animation
  ending after its car was deleted; the policeman's model let go after a player wore it, every group of animations being
  made on it; the engine's static objects destroyed after its end ("memory access out of bounds" in place of "the game has
  ended"). A page frozen all the same tells it now: `src/web/hang-watch.js`, telemetry event `hang`.

### Checks without a browser

`tools/re3/world-check.mjs` plays two to eight players, each engine a Node process (`tools/re3/node-engine.mjs`: the
release's own WebAssembly and glue, the files from the disk, a WebGL that draws nothing, no sound), on a server of its own:
no GPU, no browser slot, 60 frames a second, the world joined in 4 s. `--scenario seats --players 3` (43 s), `away` (the
driver paused, both, the driver gone, a boat joined swimming), `quality` (the automatic level), `sync` (60 and 20 fps), `overlay`, `clothes` (each through a death and a new connection), `basic`, `soak` (random play; an engine that
answers no more is profiled with Linux perf, its function named), `cost` (the engine's instructions a frame at four
places, whatever else the machine does). What is drawn stays `mmo-check.mjs`'s.
