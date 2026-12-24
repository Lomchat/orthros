// Multi-client check of an re3 port's shared world (docs/mmo.md, section 8): one Chromium, two browser contexts (up to
// four: --players) — two devices, each signed in to its own Orthros account (the QA accounts of /tmp/orthros-scratch/qa-accounts.json, shared
// with tools/re3/check.mjs and tools/goldsrc/check.mjs; made through the account API when missing) — each on the
// version's play page with ?mmotest, small windows. The engine then reads one test command a frame
// (window.orthrosMmo.command) and publishes its state every 500 ms (window.orthrosMmo.state: mode, link, slot, admin,
// inWorld, pos, health, money, wanted, weapon, vehicle, players, owned, puppets, chat…); every step here is a command,
// every check a wait on those states, every wait bounded (and the whole run by --seconds).
//
// Scenarios (--scenario, a comma list or all; every player joins first, whatever the scenario but freemode; the
// two-player scenarios use A and B, the others idle in the world):
//   basic       each sees the other at its place (2 m), away from the page shown to the other, leave + join again keeps
//               the money and the place, a dropped connection comes back (the engine joins again) — a server restart's
//               effect on the page
//   chat        a line each way, seen by both; "garage" said is a line, no window; the chat's line open, a 1 pressed is
//               typed there (Orthros' window keys are its text then), no window
//   combat      shots from A hurt B, B dies, respawns ($100 less, no weapon, elsewhere), A sees B there
//   population  ambient peds and cars around both: owned by one, copies on the other; B leaves: A's copies become its own
//   world       cheats: refused for a non-admin, an admin's wanted level shown to the other (stars), world cheats on both
//               (when the engine publishes `weather`), the teleport list
//   garage      a car stored in a hideout by A, found there by B
//   vehicles    the garage (its key, 1), everyone's: B (an ordinary player without --admins) opens its grid in the
//               shared world — the game not paused —, clicks the motorbikes' tab, the mouse over a card selects it, lit
//               and framed, still (its picture's pixels the same over a second and a half, no model asked), C its next
//               colours (its picture made again), its click makes that vehicle next to B, seen by A as a copy
//   dressing    the dressing (its key, 2), everyone's: B opens its grid of skins in the shared world — not paused —, its
//               first cards' pictures photographed before any hover, the "Women" button shows the women's skins, their
//               cards' pictures made; the mouse over a card selects it, lit and framed, still (its picture's pixels),
//               its click dresses B in it — the character's skin —, A sees B wear it
//   scroll      the cards' grids scrolled to the pixel (orthros_cards.cpp; the dressing's grid, the longest, opened by B):
//               a notch of the wheel glides to its target in real time (the glide held at 1.5 s: 63 % of the way then),
//               the card the grid glided to under the still mouse selected, notches add up, the scrollbar's thumb
//               dragged moves it continuously, End and Home glide to the ends with the selected card whole; half way,
//               lines cut at both edges (photographed); a card cut at an edge hovered (selected, lit and framed; the
//               mouse over its hidden part selects nothing) then clicked: that skin worn
//   inventory   the inventory (Tab held), everyone's (needs --admins: the weapons given and B moved by test commands): A's
//               M4 and pistol on their rows, the world not paused nor A held; J: the M4 in hand out of A's weapons, on the
//               ground in front of A with its rounds, seen by B (a copy); B on it takes them, A's pickup gone
//   arsenal     the arsenal (its key, 3), everyone's: B opens its grid in the shared world — not paused —, each kind's tab
//               and heading tell the weapon B carries of it (a check and its name, a dash when none); a Kruger given
//               (arsenalgive): shown at once; the assault rifles' tab clicked, the mouse over the M4's card selects it,
//               lit and framed, still (no model asked), its click gives B an M4 (150 rounds more), in its hand — the
//               arsenal still open —, the rifles' tab telling the M4 in the same state; Left selects the Kruger's card
//               (the keys', the mouse still); seen in B's
//               hand by A; B leaves and joins again: the M4 kept
//   godmode     GODMODE (--admins: the cheats, hit and godhurt are an administrator's): typed by A, on; B's hits applied
//               by A's engine without damage; the game's damage done to A (godhurt: a bullet, a blast, a fire, a 12 m
//               fall) refused, full health; thrown in deep water: put on dry land; in a car (--car): every damage
//               (godhurt: bullet, blast, fire, tyres, burning engine, blown up, a fall) and B's shots leave it intact;
//               the car left: an ordinary one again; typed again: off, A hurt again
//   away        an away player hurt like anyone: B in its pause menu hurt by A's shots and killed there (the kill line
//               on A at once), then B's tab hidden (its engine frozen: rAF held, document.hidden, visibilitychange) while
//               A shoots it: the hits, older than the old 20 s limit, applied when B shows again — B dies of them
//   aim         the mouse aim, a real click (Playwright's mouse on the canvas): the crosshair's line kept on B's copy
//               ("look"), A's M4, shotgun and baseball bat hurt B
//   stars       the wanted level as in the game: a local cop shot by A alone (B far) gives stars, kept when it dies;
//               a cop of B's (a copy on A) shot by A: hurt at B, A's stars, seen over A by B; a civilian of B's killed
//               by A: A's crime counted (chaos)
// Run only when named (--scenario crowd,perks or all,crowd…):
//   render      the draw distance (--admins; --width 1280 --height 720 for the owner's screen): A's camera fixed at each
//               of RENDER_VIEWS (B's page frozen meanwhile), the clock at noon, clear weather; each of RENDER_SETTINGS
//               applied in turn, the streaming left to settle, then photographed and measured over 8 s — the WebGL
//               draws a frame, the engine's work a frame (p50, p90), the streaming's memory —, a RENDER line each
//   crowd       --players 3 or 4 (one more device each, every one an administrator of the test server with --admins):
//               every player lists and sees every other at one place (2 m, its copy with its name), every line seen by
//               all, an admin's wanted stars seen by all, the shared entities audited (each network id owned by one
//               client, a copy on the others near it, no copy of an id nobody owns), A kills B while the others watch
//               (the kill line on all, B back with 200 health, $100 less, no weapon), the last player leaves (dropped by
//               all, its entities taken over) and comes back (its money and place), a world cheat on all, a car stored
//               in a hideout by C known by all
//   morecars    the vehicles added from mods (tools/re3/mods/more-cars.json; --admins: `ram`): a few of every source (MORECARS,
//               a comma list of their models, else six), each made under A by `car <number>`, seen by B 26 m away as a
//               copy of that number (its network id), then driven along Ocean Drive by its own engine (turned toward B,
//               140 m away, by `ram` at no speed; the throttle held by `sprint`): over 25 km/h on the speedometer,
//               photographed at 1280 x 720; A out of it (--exit-key). Then B's garage: every vehicle listed (the game's
//               100 and the added), "All" and each added kind's tab photographed with their pictures made
//               (MORECARS_GARAGE=0: not; MORECARS_TABS=16,…: those tabs photographed instead — 16 the helicopters, 17 the planes)
//   perks       every character: 200 health at most and the infinite sprint; a new character (made, checked, deleted):
//               200 health, $5000 and a pistol at the hotel, a sprint that does not tire
//   freemode    alone, one page and no shared world: the menu's free mode (ArrowDown, Enter, Enter as check.mjs --keys),
//               the teleport's key (9) opens it, V its list, a place chosen with the arrows and Enter, the player moved there
//   freekeys    alone, in the free mode: Orthros' windows on their keys, by their place on the keyboard — an AZERTY's 1
//               (the page's event: code Digit1, key "&") opens the garage over the paused game, 2 the dressing instead,
//               2 again closes it; 0 the help (photographed), Tab the inventory instead — its map, the player's arrow on
//               it, the place's name (photographed: --width 1280 --height 720) —, Tab closes it; 9 the teleport, 3 the arsenal instead,
//               Esc; Tab's default prevented (the page's focus never moves); in the pause menu 1 opens nothing; GARAGE
//               typed opens nothing (the codes gone); the game's Action on E (Tab is the inventory's); the keys named as
//               the page's keyboard has them (a US one here: W A S D, E, F, Q E)
//   freelayout  alone, in the free mode, the page's keyboard an AZERTY (navigator.keyboard.getLayoutMap() answers so, its
//               keys' events as that keyboard sends them: code KeyW, key "z"…): the game's controls read by the keys'
//               places, their names the AZERTY's (Z Q S D, E, F, A E); Z walks forward, Q turns; GODMODE typed by its
//               characters (its M is the Semicolon key) is on; F boards a car made beside him, E and A look right and
//               left, F out, E the Action on foot; the garage's search field (1, F) takes "sabre" typed by the AZERTY's
//               keys (its "a" is KeyQ); a US keyboard's events still work (W forward, GODMODE typed: off again); the
//               keyboard's controls page photographed (--width 1280 --height 720)
//   freeteleport alone, in the free mode: the teleport's key (9) opens the map (the pause menu's, a marker on each place) over
//               the paused game, the mouse over a marker selects it, the wheel zooms there, the map dragged with the left
//               button held (away from the markers), the marker's click moves the player there; opened again, Tab
//               selects a marker, V shows the list with that row, Down and Enter move the player to the next one; opened
//               again: the list (the view kept), Esc closes it (photographed: --width 1280 --height 720 for the owner's)
//   freevehicles alone, in the free mode as freemode starts it: 1 opens the garage's grid over the paused game, the
//               pictures of the cards shown made all the same, the mouse over a card selects it, lit and framed, still
//               (its picture's pixels the same), what is special under the cards (none under the Banshee's, four-wheel drive under the Comet's; the
//               emergency tab: the Rhino's cannon, proof and blast, the fire truck's water cannon; the Voodoo's
//               hydraulics), Right selects the next card (the keys'), C makes its picture again in its next colours, S
//               ordering by top speed, V the list — its preview turning — and back (photographed: --width 1280
//               --height 720 for the owner's)
//   freedressing alone, in the free mode: 2 opens the dressing's grid of skins over the paused game, the city's people's
//               tab clicked, a card's click dresses the player in that pedestrian; the game saved (dressingsave 1),
//               the page reloaded, "Continue": the player still wears it (the saved game keeps it)
//   freeinventory alone, in the free mode out of the mansion: THUGSTOOLS's weapons, Tab opens the inventory over the
//               paused game (the skin seen from the front, a card for each weapon; photographed), the mouse over the pistol's
//               card and Enter take it in hand, J drops it (another weapon in hand, its rounds on the ground), Tab closes it,
//               the player put on it takes it again (its rounds)
//   freearsenal alone, in the free mode: 3 opens the arsenal's grid over the paused game, 33 weapons, the pictures of
//               the cards shown made, each kind's tab and heading telling the weapon carried of it (photographed); the
//               melee tab: 11 weapons, the brass knuckles among them; the heavy weapons' tab clicked, the mouse over the minigun's card selects it (lit, still), its click gives it (500
//               rounds more, in hand, its tab telling it at once) and the grid stays; S orders by damage; Esc closes it,
//               the game going on with the minigun (photographed)
//   newweapons  Orthros' weapons beyond the game's (orthros_weapons.cpp; needs --admins): each given from the arsenal
//               (arsenalgive), seen in A's hand by B; an AK-47's bullets and a double-barrelled shotgun's pellets hurt B,
//               the M16's grenade launcher (launcher) and an RPG-7 kill or hurt a ped made 12 m from A (each its own
//               place), the flare gun's flare seen by B; A's inventory shows them; A leaves and joins again: kept on its character
//   moreweapons the weapons added on 2026-12-01 (types 100-118: the owner's list and GTA V's; needs --admins): A's arsenal
//               offers them, each picked has its model read (none failed), the cards of their extensions (mods, Paranoia 2,
//               GTA V) photographed at 1280 x 720; a silenced AKS-74U seen in A's hand by B, its bullets hurt B; an RGD-5
//               thrown at B (fire): B told of it in flight and of its blast, at B, hurt; a bayonet at arm's length, a real
//               click, hurts B; the HUD's drawn icon (a GTA V weapon's) photographed
//   speedometer the speedometer (orthros_speedometer.cpp; needs --admins: the cars launched by `ram`): each player in a
//               car of its own on Ocean Drive — with --lang en,fr A's page in English, B's in French —, the figure shown
//               at 0 at a stop, in its page's unit (mph, km/h), none on foot; its entry in B's Display page
//               (photographed) switches it off — none in the car — and on again; each launched along the road in turn
//               and accelerating: the figure follows the car's speed (photographed at 1280 x 720 whatever --width and
//               --height: 640 x 360 draws faster here); out of the car, it is gone; then A in a boat at sea, launched
//               and at full throttle: the figure follows it (photographed)
//   search      the grids' search field (orthros_cards.cpp), B's in the shared world — the world not paused —, as freesearch
//   freecollections alone, in the free mode: the grids' favourites and extensions (orthros_cards.h, API 6) — the garage's
//               kinds by type (helicopters and planes apart, a helicopter without four-wheel drive, the engine's audit
//               empty), a star put by a click (the card kept in place, not chosen) and taken off from its favourites'
//               copy, Space on the selected card, the favourites first under "All", the filter "Native" then "Vice City
//               Stories" (badges; the favourites' heading too), X the next one; the dressing's filter and the fan-made
//               outfits, a star; the arsenal's filter (San Andreas' weapons), a star; the page reloaded: every star back
//               (then taken off). About 3 minutes; photographed: --width 1280 --height 720
//   freeequipped alone, in the free mode: a Shamal made by the GARAGE ahead of the player in town where it is clear (no
//               runway); the ARSENAL without the dildos (81 weapons, "gode" and "vibro" find nothing); green cards — two
//               weapons given, the skin worn, the Sabre the player is in, its spoiler fitted (photographed: --width 1280
//               --height 720)
//   collections the grids' favourites in the shared world: B's star on the Comet (Space), kept in B's profile, back after
//               B's page reloaded and B in the world again
//   freesearch  alone, in the free mode: each grid's search field (searchGrids) — the garage's: F gives it the focus,
//               "sabre" typed (its S written, the order kept) finds the Sabre and the Sabre Turbo, Enter makes the first;
//               the dressing's: a click gives it the focus, "méca" ("méch" in English) — its é by the page's events of
//               an AZERTY's 2 key, no window opened nor closed — finds the mechanic alone, Esc empties it, Esc closes
//               it; the arsenal's: Ctrl+F, "fusil" ("rifle") finds every shotgun and rifle from every kind, an "x" more
//               nothing, Backspace them again, Right and Enter give the second — the grid still open —, Esc empties
//               it, Esc closes it (photographed: --width 1280 --height 720 --lang fr for the owner's)
//   vext        Vice Extended's aiming (orthros_vext.h; needs --admins: weapons, cars and the first person given by test
//               commands): A's free aim with a pistol (a weapon the game locks on), the mouse's right button held, its
//               click hurts B (the shooter decides: mmo_combat); A walks aiming an M4 (Vice Extended's GunMove
//               animations), B sees A's copy do it; A in the first-person camera (V's fourth view) hurts B; A at a car's wheel aims
//               with the right button and fires at B (drive-by): B hurt, B sees A's copy seated and aiming (photographed);
//               a marker on the map (vextmarker): the GPS' route on A's radar (photographed); MMO_VEXT_STEPS=aim,walk,fp,
//               driveby runs only those steps
//   freevext    alone, in the free mode out of the mansion: THUGSTOOLS' Ruger aimed freely (the right button held) while
//               walking (W held: GunMove, the player moving), Left Alt read as the walk with its press and release kept from
//               the browser, V's fourth view the first person (photographed aiming), back to the third with V
//   freenewweapons alone, the free mode: the game completed at 100 % loads; 3 opens the arsenal — the game's 33 and
//               Orthros' weapons, the heavy weapons' tab (RPG-7, M72 LAW…: photographed) —; some given (AK-47, M16 Little
//               Friend, RPG-7, flare gun), one in hand (photographed); the inventory shows them (photographed); the game
//               saved from the pause menu, the page reloaded, "Continue": they are kept
//   freesaves   alone, the free mode's "Continue" (the account's latest free save, else the game completed at 100 %), out
//               of the mansion (teleport 0), the weather forced by a cheat (the saved game's mark), the pause menu's
//               "Save Game" in the first slot, the save kept in IndexedDB within 2 s (its bytes), the page reloaded at
//               once: the save back in the engine's files, "Continue" takes it up (its weather and place), and reloaded
//               again: "Load Game" lists it (its first row loads it; photographed). About a minute; minutes the first
//               time on an account (the game completed at 100 % starts in the mansion, slow to draw here)
//   jetpack     the jetpack (orthros_jetpack.cpp; needs --admins: its test commands): A puts it on by the arsenal's give
//               on Ocean Beach's sand, B sees it on A's back; A takes off, B sees its flames, A's copy where A is, its
//               animations; A flies inland, B sees the copy go along without a jump (filmed from B); A takes it off 40 m
//               up: the parachute takes him (B sees it), he lands unhurt
//   freejetpack alone, in the free mode: its card in the arsenal's "Other" tab (SA badge, picture), clicked: worn, green;
//               up (Space), hovering, forward (W), turned (A), down (Ctrl) to a landing; taken off on the ground (F): laid,
//               walked over: worn again; taken off 10 m up (F): the game's fall; 40 m up: the parachute; ROCKETMAN typed; a pistol fired in flight;
//               down into the sea: the swim's, its flames out (photographs and clips)
//   swim        the shared world's swimming (orthros_swim.cpp; needs --admins: tp and the swim test commands): A and B
//               dropped over the sea swim at its surface, unhurt; B sees A's copy where A is with A's own animations —
//               treading water, the breaststroke (walk), the crawl (sprint), the dive under water (photographed from B)
//   freeswim    alone, in the free mode: fallen 14 m into the sea — treading water, unhurt, no weapon —, the
//               breaststroke, the crawl, a dive under water and back up (the breath), swum to a beach and walked out, a
//               quay climbed, a car driven into the sea left swimming, a boat boarded from the water (the enter key),
//               another climbed onto (the jump key, Vice Extended's way; photographed)
//   move        the shared world's movements on foot (orthros_move.cpp; needs --admins): A crouches (Vice Extended's
//               stance), walks crouched, climbs a ledge found near the hotel; B sees A's copy play each where A is
//   freemove    alone, in the free mode: the crouch, its walk (the camera lowered), a roll aside (a pistol aimed and a
//               side key), standing up; a low ledge, a high wall (hanging from its edge, pulled up) and a fence found by
//               climbfind and climbed with the jump key; a pedestrian put there climbs the low one too (photographed)
//   freelook    alone, in the free mode: clips of the game's own frames (clip()) from the side — the crouch's walk and
//               roll, a low and a high climb and its pull, treading water, the breaststroke, the crawl, a dive
//   freetune    alone, in the free mode: Vice Extended's tuning (orthros_tuning.h) in the garage's tuning view — a Sabre,
//               whose frames take every part: a spoiler and wheels fitted by a click on their cards, the spoiler taken
//               off ("none"), the car stored as a garage of the game stores it and made again with its parts (photographed)
//   loadmodes   (alone) the load menus for both modes (orthros_extras.h, LoadPress): the main menu's "Load Game" - its
//               selector switched to Free Mode - loads a free game, its pause menu's "Start New Game", "Load Game" - the
//               selector opened on Free Mode, switched to Story Mode - a story game (the saves made by vextstoryseed [free])
//   freeboats   (alone) the mods' boats (tools/re3/mods/boats.json): the GARAGE's boats' tab photographed, then each of
//               --mods-car made beside the player swimming off Ocean Beach, boarded with the enter key, driven - W held,
//               its speed read -, photographed, left, at cruising speed too (a jet-ski's rider astride: its photographs)
//   freewaterline (alone) boats' waterlines: each of --mods-car made on the sea off Ocean Beach at noon (MMO_WEATHER=5:
//               the hurricane's swell), photographed by a fixed camera (view) from above its side and level with the
//               water from two sides, as soon as it has settled (the sea inside a hull or not)
//   freewater   (alone) the water far off photographed at noon from places of the bay and the sea (MMO_WATER_SPOTS;
//               MMO_WATER_AB=1: each place with the water's wrap left to the state - waterwrap 0, as before - then set),
//               then from above (MMO_WATER_VIEWS: fixed cameras over the bay, as the owner saw it from a roof); no WebGL
//               draw fetching vertices past its buffers meanwhile (tools/check/webgl-ranges.mjs: the 3D immediate draws -
//               the far water - read the 2D ones' vertices before librw-im3d-vao.patch, each GPU showing it its own way)
//   storysaveanywhere (alone) the story saved anywhere from its pause menu (orthros_extras.h, SavingAnywhere): the game
//               completed at 100 % loaded as the story's first save; "Save Game" refused on a mission; out in a street
//               (swimtp, the mission's flag let go), saved over that first slot; the page reloaded, "Load Game": the player
//               at that place, the time as it was. storyautosave (alone): the story's autosave after a mission
//   photo       Vice Extended's photo mode in the shared world (orthros_vext.h; --admins for its last step, vexthealth): A
//               presses P - the world goes on, A held still -, its menu skips the sky's and the character's tabs, A hurt:
//               closed. freephoto (alone): the free mode's photo mode, the pedestrians' colours, the pad icons
//   tune        the shared world (needs --admins): A in a Sabre gets a spoiler and wheels (the test's tuning code); B sees
//               A's car's copy with them, then without the spoiler
// Orthros' window keys are pressed on the page as a keyboard sends them (a client's press(code[, key])): Playwright's own
// press (the US layout), or the event another layout sends for that place, dispatched to the page (an AZERTY's Digit1 is
// "&"); the engine's `key` command gives the game an rsKeyCode, behind the keyboard's layer that reads their place.
// Results: one CHECK line (JSON) per check, RESULTS (JSON) at the end; exit 0 when every check passed. On a failed check
// both pages are photographed, with their last states and logs, under /tmp/orthros-scratch/mmo-check/<run>/.
//
// Start it through the browser slot guard (CLAUDE.md, "Shared server budget"):
//   tools/with-browser-slot.sh node tools/re3/mmo-check.mjs [vice-city-orthros] --url http://127.0.0.1:8080
//     [--seconds 900] [--scenario basic|chat|combat|population|world|garage|vehicles|dressing|inventory|arsenal|crowd|perks|search|vext|tune|freetune|freemode|freekeys|freelayout|freeteleport|freevehicles|freedressing|freeinventory|freearsenal|freesearch|freevext|freesaves|swim|freeswim|move|freemove|freelook|all]
//     [--players 2..4]
//     [--admins <test server's admins.json>]
//     [--lang en|en,fr (one per player, the last for the rest)] [--skin <model>] [--weapon 26] [--car 130] [--exit-key f] [--width 480 --height 300] [--discard]
// --discard: the pages' rasterizer discarded but for the photographs (the swim's scenes: the sea under SwiftShader drew a
// frame every few seconds, slower than the checks' waits). MMO_GL=vulkan: drawn by Mesa's software Vulkan (lavapipe)
// instead of SwiftShader (tools/bench/port-perf.mjs): a second GPU, for what WebGL leaves to the GPU.
// --admins: every player made an admin of the test server (its <mmo dir>/admins.json, re-read by the server) before
// it joins; never the live server's. Without it, the admin checks are skipped. A QA account the test server does not
// know (its accounts made anew) is replaced by a new one.
import fs from 'node:fs';
import path from 'node:path';
import { spawn as spawnChild } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { v8LogArgs } from '../dev/v8-logs.mjs';
import { decodePng } from '../../src/gfx/codecs/png.js';
import { addProbe, noMultisampling, glFlags, glEnv } from '../bench/port-perf.mjs';
import { addWebglRanges, readWebglRanges } from '../check/webgl-ranges.mjs';

export const SCENARIOS = Object.freeze(['basic', 'chat', 'combat', 'combatx', 'combatp', 'combatv', 'away', 'aim', 'stars', 'population', 'world', 'garage', 'vehicles', 'dressing', 'scroll', 'inventory', 'arsenal', 'godmode']);
/** Scenarios run only when named (not in `all`): crowd (3 players or more), perks (a new character), speedometer, freemode,
 * freekeys, freelayout, freeteleport, freevehicles, freesaves, freedressing, freeinventory, freearsenal, freesearch, freeswim, freemove,
 * freelook, freevext, freemods (alone: Orthros' mods), freeplanes (alone: the special vehicles) and freenewweapons (alone: Orthros' weapons); render (the draw distance's photographs and measures); search (the grids' search field
 * in the shared world); swim, move, vext, modsvehicles, morecars (two players: an added vehicle seen by the other), planes and quad
 * (two players: the special vehicles), newweapons and moreweapons (two players: Orthros' weapons). */
export const NAMED_SCENARIOS = Object.freeze(['crowd', 'perks', 'speedometer', 'morecars', 'render', 'search', 'vext', 'tune', 'freetune', 'modsvehicles', 'freemods', 'freemode', 'freekeys', 'freelayout', 'freeteleport', 'freevehicles', 'freesaves', 'freedressing', 'freeinventory', 'freearsenal', 'freesearch', 'swim', 'freeswim', 'move', 'freemove', 'freelook', 'freevext', 'planes', 'quad', 'freeplanes', 'newweapons', 'moreweapons', 'freenewweapons', 'freerest', 'freecollections', 'freeequipped', 'collections', 'freelights', 'storyautosave', 'freephoto', 'photo', 'storysaveanywhere', 'freewater', 'loadmodes', 'freepictures', 'freemap', 'freeboats', 'freepara', 'parachute', 'freejetpack', 'jetpack', 'freeplaces', 'places', 'freewaterline', 'freeislands', 'islands', 'freeini', 'freelists']);
/** The scenarios of one page in the free mode, without a shared world: run alone (one or more of them). */
export const ALONE_SCENARIOS = Object.freeze(['freemods', 'freemode', 'freekeys', 'freelayout', 'freeteleport', 'freevehicles', 'freesaves', 'freedressing', 'freeinventory', 'freearsenal', 'freesearch', 'freeswim', 'freemove', 'freelook', 'freevext', 'freeplanes', 'freenewweapons', 'freetune', 'freerest', 'freecollections', 'freeequipped', 'freelights', 'storyautosave', 'freephoto', 'storysaveanywhere', 'freewater', 'loadmodes', 'freepictures', 'freemap', 'freeboats', 'freepara', 'freejetpack', 'freeplaces', 'freewaterline', 'freeislands', 'freeini', 'freelists']);
export const MAX_PLAYERS = 4;
/** A French AZERTY keyboard as Chrome tells it (navigator.keyboard.getLayoutMap(): KeyboardEvent.code → the key's character) */
const AZERTY = Object.freeze({
  Backquote: '²', Digit1: '&', Digit2: 'é', Digit3: '"', Digit4: "'", Digit5: '(', Digit6: '-', Digit7: 'è', Digit8: '_', Digit9: 'ç', Digit0: 'à',
  Minus: ')', Equal: '=', KeyQ: 'a', KeyW: 'z', KeyE: 'e', KeyR: 'r', KeyT: 't', KeyY: 'y', KeyU: 'u', KeyI: 'i', KeyO: 'o', KeyP: 'p',
  BracketLeft: '^', BracketRight: '$', KeyA: 'q', KeyS: 's', KeyD: 'd', KeyF: 'f', KeyG: 'g', KeyH: 'h', KeyJ: 'j', KeyK: 'k', KeyL: 'l',
  Semicolon: 'm', Quote: 'ù', Backslash: '*', IntlBackslash: '<', KeyZ: 'w', KeyX: 'x', KeyC: 'c', KeyV: 'v', KeyB: 'b', KeyN: 'n',
  KeyM: ',', Comma: ';', Period: ':', Slash: '!',
});
/** an AZERTY's character → [its key's place (code), the keyCode Chrome gives it] (a letter's: the letter's) */
const AZERTY_KEYS = Object.freeze(Object.fromEntries(Object.entries(AZERTY).map(([code, ch]) =>
  [ch, [code, /[a-z]/.test(ch) ? ch.toUpperCase().charCodeAt(0) : code.startsWith('Digit') ? code.charCodeAt(5) : 0]])));
/** the engine's names of its keys (forward, left, back, right, Action, a vehicle's enter, look left, right) as letters */
const keyNames = (s) => (Array.isArray(s?.keyNames) ? String.fromCharCode(...s.keyNames) : null);
/** The players' tags, in their order (the first one the most senior). */
export const TAGS = Object.freeze(['A', 'B', 'C', 'D']);
export const OUT_ROOT = process.env.MMO_CHECK_OUT || '/tmp/orthros-scratch/mmo-check';
// (a death to its respawn is ~8 s of the game's time, which advances at most ~60 ms a frame: at the test machine's 0.1–0.5
// frame a second, up to 10 minutes or more)
const RESPAWN_MS = 900000;
const BIKES = 9; // (the garage's motorbikes' tab: every vehicle's first, then the 17 kinds — orthros_garage.cpp)
// (the arsenal's assault rifles' and heavy weapons' tabs: every weapon's first, then the 9 kinds — orthros_arsenal.cpp —;
// the game's weapon types of the M4 and the minigun)
const RIFLES = 5, HEAVY = 7, OTHER = 9, M4 = 26, MINIGUN = 33;
// (the weapons added on 2026-12-01 — tools/re3/mods/new-weapons.json, types 100 to 118 —: the owner's list, then GTA V's)
const MORE_WEAPONS = Object.freeze(['mosin', 'ak74', 'akms', 'aks74u', 'aps', 'makarov', 'rpd', 'tt33', 'pkp', 'rgd5', 'bayonet', 'appistol',
  'assaultshotgun', 'combatpistol', 'heavyshotgun', 'heavysniper', 'marksmanpistol', 'specialcarbine', 'vintagepistol']);
const EMERGENCY = 12, BOATS = 15, HELICOPTERS = 16, PLANES = 17, MELEE = 1; // (the garage's ambulances and fire trucks', helicopters', planes' tabs; the arsenal's melee weapons')
/** Places of Vice City the scenarios use (a test tool's knowledge of the game it checks — never the runtime's). */
export const PLACES = Object.freeze({
  hotel: [233.5, -1278.45, 11.0],     // the Ocean View hotel's door, Ocean Drive (new characters start here)
  far: [-834.8, 1306.9, 11.0],        // Downtown, about 2.9 km away
  garageOut: [446.0, 638.4, 11.6],    // in front of the Vice Point hideout's door (hideout 0)
  garageIn: [454.06, 638.38, 11.6],   // inside it
});

/** The islands' test points (tools/re3/mods/islands.json — a test tool's knowledge of the data it checks): each island's
 * id, its zone's key, a point of its roads (a trail on Gun Cay) and whether it has roads. */
export const ISLANDS = Object.freeze([
  ['oleta', 'OLETA', [-297.9, 1717.5, 20.5], true],
  ['brooks', 'BROOKS', [-1678.3, 291.1, 16.9], true],
  ['everglades', 'EVERGL', [-1013.5, -1751.8, 13.9], true],
  ['guncay', 'GUNCAY', [1391.5, 1654.0, 14.4], false],
  ['estate', 'LLESTAT', [-328.5, 241.5, 19.7], true],
]);

const RENDER_DISCARD = process.env.MMO_RENDER_DISCARD === '1';
/** The draw distance's views (the render scenario): a camera's place and the point it looks at. */
export const RENDER_VIEWS = Object.freeze([
  { name: 'ocean-drive', pos: [255, -1350, 45], at: [255, -150, 20] },         // above Ocean Drive, looking north along it
  { name: 'bay', pos: [240, -1250, 80], at: [-600, -200, 20] },                  // from above the hotel, west across the bay
]);
/** The draw distance's settings compared (render test commands; island: the map memory option, 2 high; neo: the
 * Xbox-like pipelines). */
export const RENDER_SETTINGS = Object.freeze([
  { name: 'game-default', cmds: ['render lod 1.2', 'render island 0', 'render neo 0'] },
  { name: 'game-max', cmds: ['render lod 1.8', 'render island 0', 'render neo 0'] },
  { name: 'game-max-island', cmds: ['render lod 1.8', 'render island 2', 'render neo 0'] },
  { name: 'orthros-max', cmds: ['render lod 3', 'render island 2', 'render neo 0'] },
  { name: 'orthros-max-neo', cmds: ['render lod 3', 'render island 2', 'render neo 1'] },
]);

/** Water for the swimming scenarios (orthros_swim.cpp's "swimfind" found the beach and the quay): the sea off Ocean
 * Beach (deep, open), 14 m over it, a point 30 m from the beach's shore and its heading there, a point 0.75 m from a
 * quay at Viceport's docks (its top 1.05 m over the water) and its heading, the beach's sand for a car. */
export const SWIM = Object.freeze({
  sea: [850, -1278, 7.5], drop: [850, -1278, 20], beach: [694.36, -1275.95, 6.3], beachHeading: 67.5,
  quay: [-634.92, -1466.01, 6.4], quayHeading: -21.5, sand: [600, -1264, -200],
});

/** The command line: { manifest, url, seconds, scenarios, admins, lang, skin, weapon, car, exitKey, width, height, discard }. */
export function parseArgs(argv) {
  const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
  const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && VALUED.has(argv[i - 1].slice(2))));
  const num = (k, d, min, max) => {
    const v = Number(opt(k, d));
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`--${k}: a number from ${min} to ${max}`);
    return v;
  };
  const scenarios = scenarioList(opt('scenario', 'all'));
  const alone = scenarios.some((s) => ALONE_SCENARIOS.includes(s));
  if (alone && !scenarios.every((s) => ALONE_SCENARIOS.includes(s))) throw new Error(`--scenario ${ALONE_SCENARIOS.join(', ')}: alone (one page, no shared world)`);
  const players = num('players', alone ? 1 : 2, alone ? 1 : 2, MAX_PLAYERS);
  if (scenarios.includes('crowd') && players < 3) throw new Error('--scenario crowd: --players 3 or more');
  return {
    manifest: positional[0] ?? 'vice-city-orthros',
    url: String(opt('url', 'http://127.0.0.1:8080')).replace(/\/+$/, ''),
    seconds: num('seconds', 900, 30, 7200),
    scenarios,
    players,
    admins: opt('admins', null),
    lang: opt('lang', 'en'),
    skin: opt('skin', null),
    weapon: num('weapon', 26, 1, 255),
    car: num('car', 130, 1, 65535),
    planes: String(opt('planes', 'shamal,hydra')).split(',').map((p) => p.trim()).filter(Boolean),
    quad: opt('quad', 'splitz6'),
    exitKey: opt('exit-key', 'f'),
    // (Orthros' mods, freemods and modsvehicles: the added vehicles' number, the garage's tabs to photograph — page by
    // page, at most --mods-pages each —, an added vehicle and an original one to drive, a weapon to hold — the
    // arsenal's id —, a skin to wear, the steps — garage, drive, weapon, dressing, fire, water — and the vehicle
    // made by B in the shared world)
    modsVehicles: num('mods-vehicles', 0, 0, 400),
    modsTabs: String(opt('mods-tabs', '')).split(',').filter(Boolean).map(Number),
    modsPages: num('mods-pages', 3, 1, 30),
    modsCar: opt('mods-car', null),
    modsOriginal: opt('mods-original', null),
    modsWeapon: opt('mods-weapon', 'm4'),
    modsSkin: opt('mods-skin', null),
    modsSteps: String(opt('mods-steps', 'villa,hud,map,garage,drive,weapon,dressing,fire,water')).split(',').filter(Boolean),
    width: num('width', 480, 320, 3840),
    height: num('height', 300, 240, 2160),
    discard: argv.includes('--discard'),
  };
}
const VALUED = new Set(['url', 'seconds', 'scenario', 'players', 'admins', 'lang', 'skin', 'weapon', 'car', 'exit-key', 'width', 'height',
  'mods-vehicles', 'mods-tabs', 'mods-pages', 'mods-car', 'mods-original', 'mods-weapon', 'mods-skin', 'mods-steps', 'planes', 'quad']);
/** 'all' (the two-player scenarios, then any named one), one scenario or a comma list → the scenarios in their order. */
export function scenarioList(text) {
  const wanted = String(text).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const known = [...SCENARIOS, ...NAMED_SCENARIOS];
  for (const s of wanted) if (s !== 'all' && !known.includes(s)) throw new Error(`unknown scenario ${s} (${known.join(', ')}, all)`);
  if (!wanted.length || wanted.includes('all')) return [...SCENARIOS, ...NAMED_SCENARIOS.filter((s) => wanted.includes(s))];
  return known.filter((s) => wanted.includes(s));
}
/** A position as [x, y, z]: from [x, y, z] or { x, y, z }; null when none. */
export function vec(p) {
  if (Array.isArray(p) && p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) return p.slice(0, 3).map(Number);
  if (p && typeof p === 'object' && [p.x, p.y, p.z].every(Number.isFinite)) return [p.x, p.y, p.z];
  return null;
}
export function distance(a, b) {
  const p = vec(a), q = vec(b);
  return p && q ? Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) : Infinity;
}
export const offset = (p, dx = 0, dy = 0, dz = 0) => { const v = vec(p); return [v[0] + dx, v[1] + dy, v[2] + dz]; };
export const tpCommand = (p) => `tp ${vec(p).map((v) => v.toFixed(2)).join(' ')}`;
/**
 * A character's name for an account: the server's rule (2–16 of A-Z a-z 0-9 and single separators — space _ . - —
 * between them, a letter or digit first and last).
 */
export function characterName(username) {
  const trim = (x) => x.replace(/^[ _.-]+|[ _.-]+$/g, '');
  let n = trim(String(username).replace(/[^A-Za-z0-9 _.-]/g, '').replace(/([ _.-])[ _.-]+/g, '$1')).slice(0, 16);
  n = trim(n);
  if (n.length < 2) n = ('qa' + n).slice(0, 16);
  return n;
}
/** `state`'s entry for the remote player named `name` (case-insensitive), or null. */
export function playerIn(state, name) {
  const want = String(name).toLowerCase();
  return (Array.isArray(state?.players) ? state.players : []).find((p) => String(p?.name ?? '').toLowerCase() === want) ?? null;
}
/** Whether `observer` sees `target` (whose own state is given) within `meters` of where `target` is. */
export function seesAt(observer, target, targetName, meters = 2) {
  const entry = playerIn(observer, targetName), d = entry ? distance(entry.pos, target?.pos) : Infinity;
  return { ok: d <= meters, dist: Number.isFinite(d) ? Math.round(d * 100) / 100 : null, seen: !!entry };
}
/** Whether a chat line holds `text` (lines as strings or objects). */
export function chatHas(state, text) {
  return (Array.isArray(state?.chat) ? state.chat : []).some((line) => (typeof line === 'string' ? line : JSON.stringify(line)).includes(text));
}
const n = (v) => (Number.isFinite(v) ? v : Number.isFinite(v?.count) ? v.count : Array.isArray(v) ? v.length : 0);
/** The ambient entities a state tells of. */
export function census(state) {
  const ownedPeds = n(state?.owned?.peds), ownedVehicles = n(state?.owned?.vehicles), puppetPeds = n(state?.puppets?.peds), puppetVehicles = n(state?.puppets?.vehicles);
  return { ownedPeds, ownedVehicles, puppetPeds, puppetVehicles, owned: ownedPeds + ownedVehicles, puppets: puppetPeds + puppetVehicles };
}
/** The network ids a state lists (an engine may publish them: netids, or ids under owned / puppets), else null. */
export function netids(state, which = 'all') {
  const pick = (o) => (Array.isArray(o?.ids) ? o.ids : []);
  const ids = which === 'owned' ? pick(state?.owned) : which === 'puppets' ? pick(state?.puppets) : [...(Array.isArray(state?.netids) ? state.netids : []), ...pick(state?.owned), ...pick(state?.puppets)];
  return ids.length ? new Set(ids.map(Number)) : null;
}
export const unarmed = (state) => state?.weapon == null || state.weapon === 0 || state.weapon === 'unarmed' || (Array.isArray(state.weapon) && !state.weapon.length) || state.weapon?.id === 0;
export const dead = (state) => (Number.isFinite(state?.health) && state.health <= 0) || /dead|wasted|die/i.test(String(state?.mode ?? '')) || state?.dead === true;
/** The respawn's checks: the hospital's $100, the weapons gone, alive, elsewhere than the death. */
export function respawnChecks(beforeDeath, deathPos, after) {
  const fee = Math.max(0, (beforeDeath?.money ?? 0) - 100);
  return [
    { name: 'respawn: $100 paid', ok: after?.money === fee, detail: { before: beforeDeath?.money, after: after?.money, expected: fee } },
    { name: 'respawn: weapons lost', ok: unarmed(after), detail: { weapon: after?.weapon ?? null } },
    { name: 'respawn: alive', ok: Number.isFinite(after?.health) && after.health > 0, detail: { health: after?.health ?? null } },
    { name: 'respawn: at another place (the hospital)', ok: distance(deathPos, after?.pos) > 5, detail: { death: vec(deathPos), now: vec(after?.pos) } },
  ];
}
/** The shared world's forced weather as the engine publishes it (world.weather.var; a top-level weather else). */
export const weatherOf = (state) => state?.world?.weather?.var ?? state?.weather ?? null;
/** An admins file this check may change: never the live server's state. */
export function adminsPathAllowed(file) {
  const abs = path.resolve(file);
  return !(abs.startsWith('/var/lib/') || abs.startsWith('/srv/orthros/') || abs === '/srv/orthros');
}
/** `username` added to an admins list (lowercase, once). */
export function withAdmin(list, username) {
  const names = Array.isArray(list) ? list.map((x) => String(x).toLowerCase()) : [];
  const u = String(username).toLowerCase();
  return names.includes(u) ? names : [...names, u];
}
/** The run's outcome from its checks: { passed, failed, skipped, scenarios: { name: { ok, checks } } }. */
export function summarize(checks) {
  const scenarios = {};
  for (const c of checks) {
    const s = scenarios[c.scenario] ??= { ok: true, passed: 0, failed: 0, skipped: 0 };
    if (c.skipped) s.skipped++; else if (c.ok) s.passed++; else { s.failed++; s.ok = false; }
  }
  const failed = checks.filter((c) => !c.ok && !c.skipped).length;
  return { passed: failed === 0 && checks.some((c) => c.ok), failed, checks: checks.length, skipped: checks.filter((c) => c.skipped).length, scenarios };
}

/** The engine's id lists stop at this many (mmo_entities.cpp MAX_IDS): a full list may leave ids out. */
export const MAX_LISTED_IDS = 96;
/**
 * The shared entities' network ids across the players' states at one moment ([{ tag, slot, state }]): each id owned by
 * one client exactly, copies of it on the others near it, no copy of an id nobody owns.
 *   owners      { id: [tags owning it] }
 *   duplicates  ids owned by two clients or more
 *   ghosts      [{ tag, id, owner }]: a copy whose id no client owns (judged only when every owned list is complete)
 *   wrongOwner  [{ tag, id, owner, actual }]: a copy that names another owner than the one that has it
 *   coverage    { expected, present, missing: [{ tag, id, owner }] }: entities owned by one, within `radius` of
 *               another player, a copy there
 */
export function entityAudit(entries, radius = 50) {
  const ids = (o) => (Array.isArray(o?.ids) ? o.ids.map(Number) : []);
  const near = (s) => (Array.isArray(s?.near) ? s.near : []);
  const owners = {}, ownedBy = new Map(), puppetsOf = new Map(), complete = entries.every((e) => ids(e.state?.owned).length < MAX_LISTED_IDS);
  for (const { tag, state } of entries) {
    const mine = new Set(ids(state?.owned));
    for (const e of near(state)) if (e && e.copy === false) mine.add(Number(e.id));
    ownedBy.set(tag, mine);
    const copies = new Map(ids(state?.puppets).map((id) => [id, null]));
    for (const e of near(state)) if (e && e.copy === true) copies.set(Number(e.id), Number.isFinite(e.o) ? e.o : null);
    puppetsOf.set(tag, copies);
    for (const id of mine) (owners[id] ??= []).push(tag);
  }
  const duplicates = Object.keys(owners).filter((id) => owners[id].length > 1).map(Number);
  const bySlot = new Map(entries.map((e) => [e.slot, e.tag]));
  const ghosts = [], wrongOwner = [];
  for (const { tag } of entries)
    for (const [id, owner] of puppetsOf.get(tag)) {
      const actual = owners[id] ?? [];
      if (!actual.length) { if (complete) ghosts.push({ tag, id, owner }); continue; }
      if (owner != null && bySlot.has(owner) && !actual.includes(bySlot.get(owner))) wrongOwner.push({ tag, id, owner, actual });
    }
  const coverage = { expected: 0, present: 0, missing: [] };
  for (const { tag: ownerTag, state } of entries)
    for (const e of near(state)) {
      if (!e || e.copy !== false || !vec(e.p)) continue;
      for (const other of entries) {
        if (other.tag === ownerTag || distance(e.p, other.state?.pos) > radius || ownedBy.get(other.tag).has(Number(e.id))) continue; // (owned twice: a duplicate)
        coverage.expected++;
        if (puppetsOf.get(other.tag).has(Number(e.id))) coverage.present++;
        else coverage.missing.push({ tag: other.tag, id: Number(e.id), owner: ownerTag });
      }
    }
  return { owners, duplicates, ghosts, wrongOwner, coverage, complete };
}
/** What stays wrong in every one of several audits (a moment's handover is no fault): ids found in all of them. */
export function persistentFaults(audits) {
  if (!audits.length) return { duplicates: [], ghosts: [], wrongOwner: [] };
  const keyed = (list, key) => new Set(list.map(key));
  const inAll = (pick, key) => {
    const sets = audits.map((a) => keyed(pick(a), key));
    return pick(audits[audits.length - 1]).filter((x) => sets.every((s) => s.has(key(x))));
  };
  return {
    duplicates: inAll((a) => a.duplicates, (x) => String(x)),
    ghosts: inAll((a) => a.ghosts, (x) => `${x.tag}:${x.id}`),
    wrongOwner: inAll((a) => a.wrongOwner, (x) => `${x.tag}:${x.id}`),
  };
}
/** Places `count` players `apart` meters from one another around `place` (a line east-west, then north). */
export function gathering(place, count, apart = 3) {
  return Array.from({ length: count }, (_, i) => offset(place, (i % 2) * apart, Math.floor(i / 2) * apart));
}
/** The kill line of a death ("<killer> killed <victim>" / "<killer> a tué <victim>") among a state's chat lines. */
export function killLine(state, victim, killer = null) {
  return (Array.isArray(state?.chat) ? state.chat : []).find((l) => {
    const t = typeof l === 'string' ? l : JSON.stringify(l);
    return /killed|a tu/.test(t) && t.includes(victim) && (!killer || t.includes(killer));
  }) ?? null;
}

// ---------------------------------------------------------------- the run (a browser: never on import)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
  const o = parseArgs(process.argv.slice(2));
  const started = Date.now(), deadline = started + o.seconds * 1000;
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.join(OUT_ROOT, runId);
  fs.mkdirSync(out, { recursive: true }); process.env.TMPDIR = out;
  const left = () => deadline - Date.now();
  const checks = [];
  let shots = 0;
  const clients = [];
  /** one check: printed, kept, both pages photographed when it failed */
  async function check(scenario, name, ok, detail = {}, { skipped = false } = {}) {
    const c = { scenario, name, ok: !!ok, skipped, detail, at: Math.round((Date.now() - started) / 1000) };
    checks.push(c); console.log('CHECK', JSON.stringify(c));
    if (!ok && !skipped) await evidence(`${scenario}-${name}`);
    return !!ok;
  }
  const skip = (scenario, name, why) => check(scenario, name, true, { why }, { skipped: true });
  async function evidence(label) {
    if (shots >= 12) return;
    const slug = label.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60);
    for (const c of clients) {
      if (!c.page) continue;
      shots++;
      await c.page.screenshot({ path: path.join(out, `${String(shots).padStart(2, '0')}-${slug}-${c.tag}.png`), timeout: 20000 }).catch(() => {});
      // (the page's last log lines with a failed check's state: MMO_PAGE_LOGS of them, 120 by default — the page keeps 500)
      const ev = await c.page.evaluate((n) => ({ mmo: window.orthrosMmo ? { state: window.orthrosMmo.state, link: window.orthrosMmo.link.stats() } : null, session: window.portSession?.state, logs: window.portSession?.logs?.slice(-n) }), Number(process.env.MMO_PAGE_LOGS) || 120).catch((e) => ({ error: e.message }));
      fs.writeFileSync(path.join(out, `${String(shots).padStart(2, '0')}-${slug}-${c.tag}.json`), JSON.stringify(ev, null, 1));
    }
  }

  // ---- the server: the version, its world
  const manifests = await (await fetch(`${o.url}/api/manifests`)).json();
  const listed = manifests.find((m) => m.name === o.manifest);
  if (!listed?.available) throw new Error(`${o.manifest} is not available on ${o.url}: ${JSON.stringify(listed ?? null)}`);
  if (!listed.mmo) throw new Error(`${o.manifest} has no shared world (its version has no "mmo")`);
  // (--lang: the game's language, or one per player in their order — en,fr: A in English, B in French —, the last one for
  // the others)
  const langs = String(o.lang).split(',').map((l) => l.trim()).filter(Boolean);
  const langOf = (i) => langs[Math.min(i, langs.length - 1)] ?? 'en';
  const pageUrlOf = (i) => `${o.url}${listed.launchUrl}?mmotest&gameLang=${encodeURIComponent(langOf(i))}`;
  console.log('HOME', JSON.stringify({ title: listed.title, version: listed.version, pageUrl: pageUrlOf(0) }));

  // ---- the accounts (the QA ones, made when missing)
  const qaFile = '/tmp/orthros-scratch/qa-accounts.json';
  let qa = []; try { qa = JSON.parse(fs.readFileSync(qaFile, 'utf8'))[o.url] ?? []; } catch { /* none yet */ }
  async function signIn(context, i) {
    const page = await context.newPage(); await page.goto(`${o.url}/?menu`, { timeout: 60000 });
    const fresh = () => ({ username: `qa-check-${i + 1}-${Math.random().toString(36).slice(2, 7)}`, password: Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('') });
    const call = (a, create) => page.evaluate(async ({ a, create }) => {
      const r = await fetch(create ? '/api/account/register' : '/api/account/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: a.username, password: a.password }) });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    }, { a, create });
    let account = qa[i] ?? fresh(), created = !qa[i];
    let result = await call(account, created);
    // (a test server's accounts made anew — its accounts directory emptied —: the QA account made again there)
    if (result.status !== 200 && !created && result.status !== 429) { console.log('QA ACCOUNT', account.username, 'unknown here:', result.status, '— a new one'); account = fresh(); created = true; result = await call(account, true); }
    if (result.status !== 200) throw new Error(`QA account ${account.username}: ${result.status} ${JSON.stringify(result.body)}`);
    if (created) { qa[i] = account; let all = {}; try { all = JSON.parse(fs.readFileSync(qaFile, 'utf8')); } catch { /* new */ } all[o.url] = qa; fs.writeFileSync(qaFile, JSON.stringify(all, null, 1), { mode: 0o600 }); }
    const world = await page.evaluate((id) => fetch(`/api/mmo/${encodeURIComponent(id)}`, { cache: 'no-store' }).then((r) => r.json()).catch((e) => ({ error: e.message })), o.manifest);
    await page.close();
    return { username: result.body?.user?.username ?? account.username, world };
  }

  const { chromium } = await import('playwright');
  // (MMO_GL=vulkan: Mesa's software Vulkan, lavapipe, instead of SwiftShader - a second GPU's answers, tools/bench/port-perf.mjs)
  const glMode = process.env.MMO_GL ?? 'swiftshader';
  const browser = await chromium.launch({ headless: true, channel: 'chromium', ...(glMode === 'swiftshader' ? {} : { env: { ...process.env, ...glEnv(glMode) } }), args: v8LogArgs(['--no-sandbox', ...glFlags(glMode),
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...(process.env.MMO_CDP_PORT ? [`--remote-debugging-port=${process.env.MMO_CDP_PORT}`] : []), ...(process.env.MMO_JS_FLAGS ? [`--js-flags=${process.env.MMO_JS_FLAGS}`] : [])]) });
  const heartbeat = setInterval(async () => {
    const line = [];
    for (const c of clients) line.push(await c.read().then((s) => ({ c: c.tag, mode: s?.mode, link: s?._page?.link, inWorld: s?.inWorld, fps: s?.fps, updates: s?._page?.updates })).catch(() => ({ c: c.tag, closed: true })));
    console.log('PROGRESS', Math.round((Date.now() - started) / 1000), JSON.stringify(line));
  }, 15000);
  try {
    // ---- one device per player (two by default; --players up to four)
    for (const [i, tag] of TAGS.slice(0, o.players).entries()) {
      const context = await browser.newContext({ viewport: { width: o.width, height: o.height } });
      // (freelayout: the page's keyboard an AZERTY, as Chrome tells it — the engine names its keys from it)
      if (o.scenarios.includes('freelayout')) await context.addInitScript((layout) => {
        const map = new Map(Object.entries(layout)), getLayoutMap = async () => map;
        if (navigator.keyboard) Object.defineProperty(navigator.keyboard, 'getLayoutMap', { value: getLayoutMap, configurable: true });
        else Object.defineProperty(navigator, 'keyboard', { value: { getLayoutMap }, configurable: true });
      }, AZERTY);
      await noMultisampling(context); // (SwiftShader without the game's 4x: MMO_MSAA=1 keeps it)
      const who = await signIn(context, i);
      const c = { tag, context, page: null, username: who.username, name: characterName(who.username), world: who.world, lang: langOf(i), url: pageUrlOf(i) };
      c.read = async () => c.page.evaluate(() => {
        const m = window.orthrosMmo; if (!m) return null;
        return { ...(m.state ?? {}), _page: { link: m.link.state(), refusal: m.link.refusal(), joined: m.link.joined(), updates: m.updates, stats: m.link.stats() } };
      });
      c.cmd = async (text) => { console.log('COMMAND', tag, text); await c.page.evaluate((t) => window.orthrosMmo.command(t), text); };
      /** a key pressed by its place on the keyboard (KeyboardEvent.code: Digit1, Tab…): Playwright's press (the US
       * layout's key), or with `key` the event another layout sends for it — an AZERTY's Digit1 is "&" — dispatched to
       * the page, released 120 ms later */
      c.press = async (code, key = null) => {
        console.log('PRESS', tag, code, key ?? '');
        if (key === null) { await c.page.keyboard.press(code, { delay: 120 }); return; }
        await c.page.evaluate(([k, code]) => new Promise((done) => {
          const send = (type) => window.dispatchEvent(new KeyboardEvent(type, { key: k, code, bubbles: true, cancelable: true }));
          send('keydown'); setTimeout(() => { send('keyup'); done(); }, 120);
        }), [key, code]);
      };
      c.pageCall = (fn, arg) => c.page.evaluate(fn, arg);
      clients.push(c);
    }
    const [A, B] = clients;
    console.log('PLAYERS', JSON.stringify(clients.map((c) => ({ tag: c.tag, username: c.username, name: c.name, world: c.world }))));
    if (!A.world?.enabled && !o.scenarios.some((s) => ALONE_SCENARIOS.includes(s))) throw new Error(`the server's world for ${o.manifest} is not enabled: ${JSON.stringify(A.world)}`);
    if (o.admins) {
      if (!adminsPathAllowed(o.admins)) throw new Error(`--admins ${o.admins}: not the live server's state — give the test server's <mmo dir>/admins.json`);
      let list = []; try { list = JSON.parse(fs.readFileSync(o.admins, 'utf8')); } catch { /* new */ }
      fs.mkdirSync(path.dirname(path.resolve(o.admins)), { recursive: true });
      // (every player: in a shared world the test commands that set a player's state — money, tp, weapon, car — are an
      // administrator's only, like the cheats; the world scenario takes B's rights away for its non-admin checks)
      for (const c of clients) list = withAdmin(list, c.username);
      fs.writeFileSync(o.admins, JSON.stringify(list) + '\n');
      console.log('ADMIN', clients.map((c) => c.username).join(' '), 'in', o.admins);
    }

    /** waits until `predicate(state)` holds (polled every 500 ms), at most `ms` and never past the run's budget */
    async function until(c, ms, predicate) {
      const end = Math.min(Date.now() + ms, deadline);
      let state = null;
      for (;;) {
        state = await c.read().catch(() => null);
        let value = false; try { value = predicate(state); } catch { value = false; }
        if (value) return { ok: true, state, value };
        if (Date.now() >= end) return { ok: false, state, timedOut: true, budget: Date.now() >= deadline };
        await sleep(500);
      }
    }
    /** both states, read at once */
    const both = async () => Promise.all([A.read(), B.read()]);
    /** waits until `predicate(stateA, stateB)` holds, as until() */
    async function untilBoth(ms, predicate) {
      const end = Math.min(Date.now() + ms, deadline);
      for (;;) {
        const [a, b] = await both().catch(() => [null, null]);
        let value = false; try { value = predicate(a, b); } catch { value = false; }
        if (value || Date.now() >= end) return { ok: !!value, a, b };
        await sleep(500);
      }
    }

    /** every player's state, read at once (the clients' order) */
    const everyone = async (list = clients) => Promise.all(list.map((c) => c.read().catch(() => null)));
    /** waits until `predicate(states)` holds for the players of `list`, as until() */
    async function untilAll(ms, predicate, list = clients) {
      const end = Math.min(Date.now() + ms, deadline);
      for (;;) {
        const states = await everyone(list);
        let value = false; try { value = predicate(states); } catch { value = false; }
        if (value || Date.now() >= end) return { ok: !!value, states };
        await sleep(500);
      }
    }
    /** for every ordered pair (observer, target) of `list`: whether the observer sees the target within 2 m, a copy */
    const pairs = (list) => list.flatMap((x) => list.filter((y) => y !== x).map((y) => [x, y]));
    function crowdSight(list, states) {
      const at = new Map(list.map((c, i) => [c, states[i]]));
      return pairs(list).map(([x, y]) => {
        const s = seesAt(at.get(x), at.get(y), y.name), entry = playerIn(at.get(x), y.name);
        return { seer: x.tag, seen: y.tag, ...s, puppet: entry?.puppet ?? null, ok: s.ok && entry?.puppet === true };
      });
    }

    // ---- the pages: the engine at its main menu, publishing its state
    for (const c of clients) {
      c.page = await c.context.newPage();
      // (render: its WebGL draws and the engine's work a frame measured; MMO_RENDER_DISCARD=1 draws nothing — the CPU's
      // cost alone, many frames a second —, no photographs then)
      if (o.scenarios.includes('render')) await addProbe(c.page, { discard: RENDER_DISCARD });
      // (freewater: the draws that fetch vertices past their buffers counted - answered differently by each GPU,
      // tools/check/webgl-ranges.mjs -)
      if (o.scenarios.includes('freewater')) await addWebglRanges(c.page);
      // (--discard: the pages' WebGL rasterizer discarded - the scenes' logic at the frame rate of the engine's own work,
      // not of this server's software GPU -, drawn again for each photograph; tools/bench/port-perf.mjs's way)
      if (o.discard) await c.page.addInitScript(() => {
        const RD = 0x8C89, contexts = [], get = HTMLCanvasElement.prototype.getContext;
        window.__discard = true;
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          const gl = get.call(this, type, ...rest);
          if (gl && /webgl2/.test(type) && !contexts.includes(gl)) {
            contexts.push(gl);
            const disable = gl.disable.bind(gl);
            gl.disable = (cap) => (cap === RD && window.__discard ? undefined : disable(cap));
            gl.enable(RD);
          }
          return gl;
        };
        window.__setDiscard = (on) => { window.__discard = on; for (const gl of contexts) on ? gl.enable(RD) : gl.disable(RD); };
      });
      c.page.setDefaultTimeout(120000);
      c.page.on('pageerror', (error) => console.log('PAGE ERROR', c.tag, error.message));
      c.page.on('crash', () => console.log('CRASH', c.tag));
      await c.page.goto(c.url, { timeout: 120000 });
      await c.page.waitForFunction(() => ['running', 'error'].includes(window.portSession?.state), null, { timeout: Math.max(1000, Math.min(300000, left())) });
      const st = await c.page.evaluate(() => ({ state: portSession.state, status: document.querySelector('#status')?.textContent }));
      if (st.state !== 'running') throw new Error(`${c.tag}: the game did not start: ${st.status}`);
      if (!(await c.page.evaluate(() => !!window.orthrosMmo))) throw new Error(`${c.tag}: the page made no shared world link (its version's mmo?)`);
    }
    for (const c of clients) {
      const r = await until(c, 240000, (s) => s?._page?.updates > 0);
      if (!await check('setup', `${c.tag}: the engine publishes its state (?mmotest)`, r.ok, { mode: r.state?.mode })) throw new Error('no engine state: an engine without the shared world, or ?mmotest ignored');
    }

    // ---- both join (A first: the more senior)
    async function join(c) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await c.cmd(`join ${c.name}${o.skin ? ` ${o.skin}` : ''}`);
        const r = await until(c, attempt ? 240000 : 300000, (s) => s?.inWorld === true || (s?._page?.link === 3));
        if (r.state?._page?.link === 3) return { ok: false, state: r.state, refused: r.state._page.refusal };
        if (r.ok) return r;
        if (r.budget) return r;
      }
      return { ok: false };
    }
    const freeOnly = o.scenarios.some((s) => ALONE_SCENARIOS.includes(s)); // (the free mode: no shared world joined)
    for (const c of freeOnly ? [] : clients) {
      const r = await join(c);
      c.slot = r.state?.slot;
      if (!await check('setup', `${c.tag} joins the world as ${c.name}`, r.ok, { slot: r.state?.slot, admin: r.state?.admin, refused: r.refused ?? null, mode: r.state?.mode })) throw new Error(`${c.tag} could not join`);
      c.admin = !!r.state?.admin;
    }
    if (!freeOnly) {
      const states = await Promise.all(clients.map((c) => c.read()));
      const slots = states.map((s) => s?.slot);
      await check('setup', 'the players have their own slots', slots.every(Number.isFinite) && new Set(slots).size === slots.length, Object.fromEntries(clients.map((c, i) => [c.tag, slots[i]])));
      clients.forEach((c, i) => { c.slot = slots[i]; });
    }
    /** both at `place` (B a few meters east), each seeing the other there */
    async function together(scenario, place, apart = 3) {
      await A.cmd(tpCommand(place)); await B.cmd(tpCommand(offset(place, apart)));
      const r = await until(A, 60000, (s) => distance(s?.pos, place) < 3);
      const rb = await until(B, 60000, (s) => distance(s?.pos, offset(place, apart)) < 3);
      if (!r.ok || !rb.ok) { await check(scenario, 'both teleported together', false, { A: vec(r.state?.pos), B: vec(rb.state?.pos), place }); return false; }
      const seen = await untilBoth(30000, (a, b) => seesAt(a, b, B.name).ok && seesAt(b, a, A.name).ok);
      return check(scenario, 'each sees the other where it is (2 m)', seen.ok, { AseesB: seesAt(seen.a, seen.b, B.name), BseesA: seesAt(seen.b, seen.a, A.name) });
    }

    /** both alive (a respawn waited for) and healed (the health cheat: both are administrators of the test server) */
    async function healed() {
      for (const c of clients) {
        await until(c, RESPAWN_MS, (s) => !dead(s) && Number.isFinite(s?.health) && s.health > 0 && s?.inWorld !== false);
        await c.cmd('cheat ASPIRINE');
      }
      await untilBoth(20000, (a, b) => a?.health >= 99 && b?.health >= 99);
    }
    /**
     * The tab hidden (on) or shown again, as a browser does it: document.hidden and visibilitychange (the page tells the
     * world it is away) and the engine frozen — its frames wait for requestAnimationFrame, held meanwhile — while the
     * page's own tasks (the link, its queue) go on.
     */
    async function hideTab(c, on) {
      await c.pageCall((hide) => {
        if (!window.__mmoHide) {
          const raf = window.requestAnimationFrame.bind(window), held = [];
          const proto = (k) => Object.getOwnPropertyDescriptor(Document.prototype, k);
          const hidden = proto('hidden'), state = proto('visibilityState');
          const h = window.__mmoHide = { on: false, held, release: () => { for (const cb of held.splice(0)) raf(cb); } };
          window.requestAnimationFrame = (cb) => { if (h.on) { held.push(cb); return 0; } return raf(cb); };
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => h.on || hidden.get.call(document) });
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h.on ? 'hidden' : state.get.call(document)) });
        }
        window.__mmoHide.on = hide;
        document.dispatchEvent(new Event('visibilitychange'));
        if (!hide) window.__mmoHide.release();
      }, on);
    }
    /** the mouse on the middle of a page's canvas (where the game's own pointer stays) */
    async function mouseHome(c) {
      const box = await c.page.locator('#canvas').boundingBox();
      c.mouseAt = [box.x + box.width / 2, box.y + box.height / 2];
      await c.page.mouse.move(...c.mouseAt);
    }
    /** a real click of the mouse's left button on the canvas, held until the player's weapon fired (or `ms`) */
    async function click(c, ms = 30000) {
      if (!c.mouseAt) await mouseHome(c);
      const f0 = (await c.read())?.combat?.playerFires ?? 0;
      await c.page.mouse.down();
      const r = await until(c, ms, (s) => (s?.combat?.playerFires ?? 0) > f0);
      await c.page.mouse.up();
      return r;
    }
    /** the crosshair kept on a target ("look": <slot>, e<netid>, spawned), until its line meets it within `deg` */
    async function lookAt(c, target, deg = 2.5, ms = 60000) {
      if (!c.mouseAt) await mouseHome(c);
      await c.cmd(`look ${target} 90`);
      return until(c, ms, (s) => s?.combat?.look?.active === true && s.combat.look.err >= 0 && s.combat.look.err < deg);
    }
    /** clicks (each held until the weapon fired) until `done(state of watched)` or `max` clicks */
    async function clickUntil(c, watched, done, max = 8, wait = 15000, target = null) {
      let r = { ok: false }, clicks = 0;
      for (; clicks < max && !r.ok && left() > 60000; clicks++) {
        // (a target that moves — a shot cop runs, or comes for the shooter —: the crosshair put on it again first)
        if (target != null && clicks > 0) await lookAt(c, target);
        await click(c);
        r = await until(watched, wait, done);
      }
      return { ...r, clicks };
    }
    /** the player's wanted level cleared (the cheat: an administrator's) */
    async function unwanted(c) {
      await c.cmd('cheat LEAVEMEALONE');
      return until(c, 30000, (s) => (s?.wanted ?? 0) === 0);
    }
    /** shots from `shooter` at `victim` (the "fire" command: one shot each, a lock-on) until done(victim's state) */
    async function shootUntil(shooter, victim, done, max = 60) {
      let shots = 0, state = await victim.read();
      await shooter.cmd(`aim ${victim.slot}`); await sleep(1000);
      for (; shots < max && left() > 60000 && !done(state); shots++) {
        if (shots % 8 === 7) await shooter.cmd(`aim ${victim.slot}`);
        const f0 = (await shooter.read())?.combat?.fires ?? 0;
        await shooter.cmd(`fire ${victim.slot}`);
        await until(shooter, 30000, (s) => (s?.combat?.fires ?? 0) > f0);
        state = await victim.read();
      }
      return { shots, state, ok: done(state) };
    }
    // ---------------------------------------------------------------- the scenarios
    const scenarios = {
      async basic() {
        const r = await until(A, 30000, (s) => !!playerIn(s, B.name));
        const rb = await until(B, 30000, (s) => !!playerIn(s, A.name));
        await check('basic', 'each lists the other', r.ok && rb.ok, { A: (r.state?.players ?? []).map((p) => p.name), B: (rb.state?.players ?? []).map((p) => p.name) });
        await together('basic', PLACES.hotel);
        // (the page's away: the tab hidden)
        await A.pageCall(() => window.orthrosMmo.link.away(true));
        const away = await until(B, 15000, (s) => playerIn(s, A.name)?.away === true || playerIn(s, A.name)?.away === 1);
        await A.pageCall(() => window.orthrosMmo.link.away(false));
        const back = await until(B, 15000, (s) => { const p = playerIn(s, A.name); return p && !p.away; });
        await check('basic', 'the page\'s away shown to the other, then back', away.ok && back.ok, { away: away.ok, back: back.ok });
        // (leave and join again: the money and the place kept by the server)
        const spot = offset(PLACES.hotel, 6), money = 4321;
        await B.cmd(`money ${money}`); await B.cmd(tpCommand(spot));
        const set = await until(B, 30000, (s) => s?.money === money && distance(s?.pos, spot) < 3);
        await check('basic', 'money and place set', set.ok, { money: set.state?.money, pos: vec(set.state?.pos) });
        await sleep(Math.min(12000, Math.max(0, left()))); // (the character saved: every 10 s, and at a money change)
        await B.cmd('leave');
        const out1 = await until(B, 90000, (s) => s?.inWorld === false);
        const gone = await until(A, 30000, (s) => !playerIn(s, B.name));
        await check('basic', 'B leaves: out of the world, gone for A', out1.ok && gone.ok, { mode: out1.state?.mode });
        const again = await join(B);
        await check('basic', 'B joins again', again.ok, { mode: again.state?.mode });
        const kept = await until(B, 30000, (s) => s?.money === money && distance(s?.pos, spot) < 5);
        await check('basic', 'B finds its money and its place again', kept.ok, { money: kept.state?.money, pos: vec(kept.state?.pos), expected: { money, pos: spot } });
        B.slot = kept.state?.slot ?? B.slot;
        // (the connection dropped — as a server restart does: the page reconnects, the engine joins again)
        const connections = (await A.read())?._page?.stats?.connections ?? 0;
        await A.pageCall(() => window.orthrosMmo.link.drop());
        const reopened = await until(A, 60000, (s) => (s?._page?.stats?.connections ?? 0) > connections && s?._page?.link === 2);
        const rejoined = await until(A, 240000, (s) => s?.inWorld === true && s?._page?.joined === true);
        const seenAgain = await until(B, 60000, (s) => !!playerIn(s, A.name));
        await check('basic', 'a dropped connection comes back, A joins again, B sees A', reopened.ok && rejoined.ok && seenAgain.ok,
          { reopened: reopened.ok, rejoined: rejoined.ok, seen: seenAgain.ok, link: rejoined.state?._page?.stats });
        A.slot = rejoined.state?.slot ?? A.slot;
      },
      async chat() {
        const tag = Math.random().toString(36).slice(2, 7);
        for (const [from, to] of [[A, B], [B, A]]) {
          const text = `mmo-check ${from.tag} ${tag}`;
          await from.cmd(`say ${text}`);
          const r = await until(to, 20000, (s) => chatHas(s, text));
          const own = await until(from, 5000, (s) => chatHas(s, text));
          await check('chat', `${from.tag}'s line seen by ${to.tag} and by itself`, r.ok && own.ok, { text, to: r.state?.chat?.slice?.(-3), from: own.state?.chat?.slice?.(-3) });
        }
        // (the garage's word said is a line — the window is on its key now —; the chat's line open, Orthros' window keys
        // are its text: a 1 typed there, no window)
        const word = `garage ${tag}`;
        await A.cmd(`say ${word}`);
        const said = await until(B, 20000, (s) => chatHas(s, word));
        const aAfter = await A.read();
        await check('chat', '"garage" said: a line, no window', said.ok && aAfter?.window === 'none', { window: aAfter?.window, chat: said.state?.chat?.slice?.(-2) });
        await B.cmd('chatopen');
        const typing = await until(B, 10000, (s) => s?.chatOpen === true);
        await B.press('Digit1');
        const typed = await until(B, 10000, (s) => s?.chatInput === '1');
        await sleep(1500);
        const bAfter = await B.read();
        await check('chat', 'the chat\'s line open: 1 typed there, no window', typing.ok && typed.ok && bAfter?.window === 'none' && bAfter?.chatOpen === true,
          { chatOpen: bAfter?.chatOpen, input: bAfter?.chatInput, window: bAfter?.window });
        await B.cmd('key ESC');
        await until(B, 10000, (s) => s?.chatOpen === false);
      },
      async combat() {
        await healed();
        if (!(await together('combat', PLACES.hotel, 4))) return;
        const b = await B.read();
        if (!Number.isFinite(b?.money) || b.money < 200) { await B.cmd('money 1000'); await until(B, 15000, (s) => s?.money === 1000); }
        await A.cmd(`weapon ${o.weapon} 500`);
        const armed = await until(A, 15000, (s) => !unarmed(s));
        await check('combat', 'A armed', armed.ok, { weapon: armed.state?.weapon });
        await A.cmd(`aim ${B.slot}`); await sleep(1000);
        const start = await B.read(), linesBefore = new Set(((await A.read())?.chat ?? []).map((l) => JSON.stringify(l)));
        let hurt = false, killed = false, last = start, beforeDeath = start;
        for (let shot = 0; shot < 120 && left() > 60000 && !killed; shot++) {
          if (shot % 10 === 9) await A.cmd(`aim ${B.slot}`);
          const f0 = (await A.read())?.combat?.fires ?? 0;
          await A.cmd('fire');
          await until(A, 30000, (sa) => (sa?.combat?.fires ?? 0) > f0); // (one shot at a time: commands pile up under 1 fps)
          const s = await B.read();
          if (!dead(s)) beforeDeath = s;
          if (Number.isFinite(s?.health) && s.health < start.health) hurt = true;
          if (dead(s)) killed = true;
          last = s;
        }
        await check('combat', 'A\'s shots hurt B', hurt, { before: start?.health, now: last?.health });
        await check('combat', 'B dies of them', killed, { health: last?.health, mode: last?.mode });
        if (!killed) { await B.cmd('die'); beforeDeath = await B.read(); await until(B, 20000, dead); }
        const deathPos = vec(beforeDeath?.pos) ?? vec(start?.pos);
        // (a death to its respawn is ~8 s of game time; the engine advances at most ~60 ms a frame at the test machine's fps)
        const respawned = await until(B, RESPAWN_MS, (s) => !dead(s) && distance(s?.pos, deathPos) > 5 && s?.inWorld !== false);
        for (const c of respawnChecks(beforeDeath, deathPos, respawned.state)) await check('combat', c.name, c.ok && respawned.ok, c.detail);
        const seen = await untilBoth(30000, (a, bb) => seesAt(a, bb, B.name).ok);
        await check('combat', 'A sees B where B respawned', seen.ok, seesAt(seen.a, seen.b, B.name));
        const feed = await until(A, 10000, (s) => (s?.chat ?? []).some((l) => JSON.stringify(l).includes(B.name) && !linesBefore.has(JSON.stringify(l))));
        await check('combat', 'the kill told in A\'s lines', feed.ok, { chat: feed.state?.chat?.slice?.(-3) });
      },
      async combatx() {
        await healed();
        // (the combat module's own paths: a TARGETED hit without aiming, shots to the death and the kill line, a blast)
        const dump = async (tag) => { const [a, b] = await both(); console.log('COMBAT', tag, JSON.stringify({ A: { h: a?.health, ar: a?.armour, c: a?.combat, chat: a?.chat?.slice?.(-3) }, B: { h: b?.health, ar: b?.armour, c: b?.combat, chat: b?.chat?.slice?.(-3), dead: b?.dead } })); return [a, b]; };
        if (!(await together('combatx', PLACES.hotel, 4))) return;
        let [, b0] = await dump('start');
        await A.cmd(`hit ${B.slot} 30`);
        const hit = await until(B, 30000, (s) => Number.isFinite(s?.health) && s.health < b0.health);
        await check('combatx', 'hit <slot> hurts B (TARGETED, no aim)', hit.ok, { before: b0?.health, now: hit.state?.health, combat: hit.state?.combat });
        await dump('after hit');
        await A.cmd(`weapon ${o.weapon} 500`);
        await until(A, 15000, (s) => s?.weapon === o.weapon);
        await A.cmd(`aim ${B.slot}`); await sleep(1000);
        let killed = false, hurt = false, start = await B.read(), shots = 0;
        for (; shots < 80 && left() > 90000 && !killed; shots++) {
          if (shots % 8 === 7) await A.cmd(`aim ${B.slot}`);
          const f0 = (await A.read())?.combat?.fires ?? 0;
          await A.cmd(shots % 2 ? 'fire' : `fire ${B.slot}`);
          const fr = await until(A, 30000, (sa) => (sa?.combat?.fires ?? 0) > f0);
          const pb = playerIn(fr.state, B.name);
          console.log('FIRE', shots, JSON.stringify({ fires: fr.state?.combat?.fires, fired: fr.state?.combat?.fired, sent: fr.state?.combat?.hitsSent, ev: fr.state?.combat?.eventsSent, w: fr.state?.weapon, ammo: fr.state?.ammo, last: fr.state?.combat?.lastFire, trace: fr.state?.combat?.lastTrace, apos: fr.state?.pos, bpuppet: pb?.pos }));
          await sleep(300);
          const s = await B.read();
          if (Number.isFinite(s?.health) && s.health < start.health) hurt = true;
          if (dead(s)) killed = true;
        }
        await dump('after shots');
        await check('combatx', 'A\'s shots hurt B', hurt, { shots });
        await check('combatx', 'B dies of them', killed, { shots });
        const feedA = await until(A, 30000, (s) => (s?.chat ?? []).some((l) => /killed|a tu/.test(JSON.stringify(l)) && JSON.stringify(l).includes(B.name)));
        const feedB = await until(B, 30000, (s) => (s?.chat ?? []).some((l) => /killed|a tu/.test(JSON.stringify(l)) && JSON.stringify(l).includes(B.name)));
        await check('combatx', 'kill line on both', feedA.ok && feedB.ok, { A: feedA.state?.chat?.slice?.(-3), B: feedB.state?.chat?.slice?.(-3) });
        const respawned = await until(B, RESPAWN_MS, (s) => !dead(s) && s?.health > 0 && s?.inWorld !== false && Number.isFinite(s?.health) && s.health >= 99);
        await check('combatx', 'B respawned', respawned.ok, { health: respawned.state?.health, pos: vec(respawned.state?.pos), money: respawned.state?.money, weapon: respawned.state?.weapon });
        await dump('respawned');
        if (!(await together('combatx', PLACES.hotel, 4))) return;
        await A.cmd(`aim ${B.slot}`); await sleep(1500);
        const b1 = await B.read();
        await A.cmd('explode');
        const blast = await until(B, 30000, (s) => Number.isFinite(s?.health) && s.health < b1.health);
        await check('combatx', 'A\'s blast hurts B (replayed, applied by B)', blast.ok, { before: b1?.health, now: blast.state?.health });
        await dump('after blast');
      },
      async combatp() {
        await healed();
        // (pickups made and taken, a grenade seen and its blast, a flame)
        const dump = async (tag) => { const [a, b] = await both(); console.log('COMBAT', tag, JSON.stringify({ A: { h: a?.health, m: a?.money, seen: a?.combat?.seen, pk: a?.combat?.pickups, pr: a?.combat?.projectiles, ev: a?.combat?.eventsSent }, B: { h: b?.health, m: b?.money, seen: b?.combat?.seen, pk: b?.combat?.pickups, pc: b?.combat?.pickupCopies, pr: b?.combat?.projectiles, dead: b?.dead, blast: b?.combat?.lastBlast, fn: b?.combat?.flameNearest, ign: b?.combat?.ignitions, me: b?.combat?.me, wanted: b?.wanted, pos: b?.pos }, Apos: a?.pos })); return [a, b]; };
        if (!(await together('combatp', PLACES.hotel, 4))) return;
        await dump('start');
        // pickups
        const [a0, b0] = await both();
        await A.cmd('pickup 10');
        const made = await until(B, 120000, (s) => (s?.combat?.seen?.pickupsMade ?? 0) > (b0?.combat?.seen?.pickupsMade ?? 0));
        const [a1, b1] = await dump('pickup made');
        await check('combatp', 'a pickup A dropped is made on B too', made.ok, { A: a1?.combat?.pickups, B: b1?.combat?.pickups });
        if (made.ok) {
          const copy = await until(B, 30000, (s) => (s?.combat?.pickups ?? []).length > 0);
          const spot = (copy.state?.combat?.pickups ?? [])[0] ?? (a1?.combat?.pickups ?? [])[0];
          if (spot) await B.cmd(tpCommand([spot[0], spot[1], spot[2]]));
          const taken = await untilBoth(40000, (a, b) => (a?.combat?.pickups ?? []).length === 0 && (b?.combat?.pickups ?? []).length === 0 &&
            ((a?.money ?? 0) > (a0?.money ?? 0) || (b?.money ?? 0) > (b0?.money ?? 0)));
          await dump('pickup taken');
          await check('combatp', 'taken by one (money), gone for both', taken.ok, { money: { A: [a0?.money, taken.a?.money], B: [b0?.money, taken.b?.money] }, seenTaken: { A: taken.a?.combat?.seen?.pickupsTaken, B: taken.b?.combat?.seen?.pickupsTaken } });
          await B.cmd(tpCommand(offset(PLACES.hotel, 4)));
          await until(B, 30000, (s) => distance(s?.pos, offset(PLACES.hotel, 4)) < 3);
        }
        // a flame (on a player in control, as the game's flames set fire: one knocked down by the blast before gets up
        // first — game seconds, minutes at the test machine's fps)
        await until(B, 300000, (s) => s?.combat?.me?.inControl === true);
        const b3 = await B.read();
        if (!dead(b3)) {
          await A.cmd('weapon 31 500');
          await until(A, 15000, (s) => s?.weapon === 31);
          // (a flame's shot advances by the game's time step: at 0.1–1 frame a second it may leap over the player —
          // up to three bursts)
          let flames = { ok: false }, burnt = { ok: false };
          for (let burst = 0; burst < 3 && !burnt.ok && left() > 120000; burst++) {
            await A.cmd(`aim ${B.slot}`); await sleep(1000);
            for (let i = 0; i < 6; i++) { await A.cmd(`fire ${B.slot}`); await sleep(400); }
            flames = await until(B, 30000, (s) => (s?.combat?.seen?.flames ?? 0) > (b3?.combat?.seen?.flames ?? 0));
            burnt = await until(B, 40000, (s) => Number.isFinite(s?.health) && s.health < b3.health);
            console.log('FLAMES', burst, JSON.stringify({ flames: flames.ok, burnt: burnt.ok, nearest: burnt.state?.combat?.flameNearest, ignitions: burnt.state?.combat?.ignitions }));
          }
          await dump('flame');
          await check('combatp', 'A\'s flames seen by B, B burns', flames.ok && burnt.ok, { flames: flames.ok, health: [b3?.health, burnt.state?.health] });
        } else await skip('combatp', 'A\'s flames seen by B, B burns', 'B dead from the grenade');
        // a grenade
        await A.cmd('weapon 12 10');
        await until(A, 15000, (s) => s?.weapon === 12);
        const [, b2] = await dump('grenade armed');
        await A.cmd(`fire ${B.slot}`);
        const proj = await until(B, 30000, (s) => (s?.combat?.seen?.projectiles ?? 0) > (b2?.combat?.seen?.projectiles ?? 0));
        const blast = await until(B, 120000, (s) => (s?.combat?.seen?.explosions ?? 0) > (b2?.combat?.seen?.explosions ?? 0));
        const hurt = await until(B, 20000, (s) => Number.isFinite(s?.health) && s.health < b2.health);
        await dump('grenade');
        await check('combatp', 'A\'s grenade seen by B, its blast replayed, B hurt', proj.ok && blast.ok && hurt.ok, { proj: proj.ok, blast: blast.ok, hurt: [b2?.health, hurt.state?.health] });
      },
      async combatv() {
        await healed();
        // (vehicles: shots at a remote player's car, a car run into a remote player)
        const dump = async (tag) => { const [a, b] = await both(); console.log('COMBAT', tag, JSON.stringify({ A: { h: a?.health, veh: a?.vehicle, vh: a?.combat?.vehicleHealth, hits: [a?.combat?.hitsSent, a?.combat?.hitsReceived, a?.combat?.hitsApplied, a?.combat?.hitsDropped], last: a?.combat?.lastFire, reg: a?.registry }, B: { h: b?.health, veh: b?.vehicle, vh: b?.combat?.vehicleHealth, hits: [b?.combat?.hitsSent, b?.combat?.hitsReceived, b?.combat?.hitsApplied, b?.combat?.hitsDropped], last: b?.combat?.lastFire, reg: b?.registry, dead: b?.dead } })); return [a, b]; };
        await A.cmd(tpCommand(PLACES.hotel)); await B.cmd(tpCommand(offset(PLACES.hotel, 14)));
        await until(A, 60000, (s) => distance(s?.pos, PLACES.hotel) < 3); await until(B, 60000, (s) => distance(s?.pos, offset(PLACES.hotel, 14)) < 3);
        await A.cmd(`car ${o.car}`);
        const inCar = await until(A, 60000, (s) => !!s?.vehicle);
        if (!await check('combatv', 'A in a car of its own', inCar.ok, { vehicle: inCar.state?.vehicle })) return;
        await sleep(3000);
        let [a0, b0] = await dump('A in car');
        // B shoots A's car
        await B.cmd('weapon 26 500'); await until(B, 15000, (s) => s?.weapon === 26);
        for (let i = 0; i < 4; i++) { const f0 = (await B.read())?.combat?.fires ?? 0; await B.cmd(`fire ${A.slot}`); await until(B, 30000, (s) => (s?.combat?.fires ?? 0) > f0); }
        const shot = await until(A, 30000, (s) => (s?.combat?.hitsApplied ?? 0) > (a0?.combat?.hitsApplied ?? 0));
        [a0, b0] = await dump('B shot A in its car');
        await check('combatv', 'B\'s shots at A in its car applied by A (car or driver)', shot.ok, { vh: [shot.state?.combat?.vehicleHealth], health: shot.state?.health, hits: shot.state?.combat?.hitsApplied });
        // A runs into B (B's copy there first: a special model streamed in frames — minutes at 0.1 frame a second)
        await until(A, 180000, (s) => playerIn(s, B.name)?.puppet === true);
        let rammed = false;
        for (let i = 0; i < 3 && !rammed; i++) {
          const bh = await B.read();
          await A.cmd(`ram ${B.slot} 0.8`); // (a hit that hurts a player in the game: a hard one)
          const r = await until(B, 25000, (s) => (s?.combat?.hitsApplied ?? 0) > (bh?.combat?.hitsApplied ?? 0));
          rammed = r.ok;
          await dump(`ram ${i}`);
        }
        await check('combatv', 'A\'s car hits B (told by the car\'s owner, applied by B)', rammed, {});
        // B's blast next to A's car: A's car blows up (its owner's), B's copy of it is wrecked with it
        const w0 = (await B.read())?.combat?.wrecked ?? 0;
        await B.cmd(`aim ${A.slot}`); await sleep(1500);
        await B.cmd('explode');
        const wreck = await until(B, 120000, (s) => (s?.combat?.wrecked ?? 0) > w0);
        await dump('blast at the car');
        await check('combatv', 'A\'s car blown up there, its copy wrecked on B', wreck.ok, { wrecked: wreck.state?.combat?.wrecked });
      },
      async away() {
        // (an away player is hurt like anyone: in its pause menu, and with its tab hidden — its engine frozen)
        const C = (s) => s?.combat ?? {};
        const respawn = async (label, deathPos) => {
          const r = await until(B, RESPAWN_MS, (s) => !dead(s) && s?.inWorld !== false && Number.isFinite(s?.health) && s.health > 0 && distance(s?.pos, deathPos) > 5);
          await check('away', `B respawned (${label})`, r.ok, { health: r.state?.health, pos: vec(r.state?.pos) });
          return r.ok;
        };
        // (both alive, together and A armed — what a scenario before left — a burning wreck, the police — may kill one
        // meanwhile: tried again)
        const ready = async () => {
          for (let i = 0; i < 3 && left() > 300000; i++) {
            await unwanted(A);
            await healed();
            if (!(await together('away', PLACES.hotel, 4))) continue;
            await A.cmd(`weapon ${o.weapon} 500`);
            const r = await until(A, 15000, (s) => s?.weapon === o.weapon);
            if (r.ok && !dead(r.state) && distance(r.state?.pos, PLACES.hotel) < 3) return true;
          }
          return check('away', 'both ready (alive, together, A armed)', false, {});
        };
        // (the kill lines A shows, counted: the same line twice when A kills B again)
        const kills = (s) => (s?.chat ?? []).filter((l) => /killed|a tu/.test(JSON.stringify(l)) && JSON.stringify(l).includes(B.name)).length;
        if (!(await ready())) return;
        // -- the pause menu
        const b0 = await B.read(), a0 = await A.read(), chaos0 = C(a0).chaos, killsBefore0 = kills(a0);
        await B.cmd('menu');
        const paused = await until(B, 180000, (s) => s?.menuActive === true);
        const shownAway = await until(A, 30000, (s) => playerIn(s, B.name)?.away === true);
        if (!await check('away', 'B in its pause menu, away for A', paused.ok && shownAway.ok, { menuActive: paused.state?.menuActive, away: playerIn(shownAway.state, B.name)?.away })) return;
        let hurt = false;
        const shot = await shootUntil(A, B, (s) => { if (s?.menuActive && Number.isFinite(s?.health) && s.health < b0.health) hurt = true; return dead(s); }, 80);
        const bp = await B.read();
        await check('away', 'B hurt by A\'s shots in its pause menu (applied there)', hurt && C(bp).hitsPaused > (C(b0).hitsPaused ?? 0),
          { shots: shot.shots, health: [b0?.health, bp?.health], hitsPaused: C(bp).hitsPaused, menuActive: bp?.menuActive, applied: C(bp).hitsApplied, dropped: C(bp).hitsDropped });
        await check('away', 'B dies of them, its menu still open', shot.ok && bp?.menuActive === true, { dead: dead(bp), health: bp?.health, menuActive: bp?.menuActive });
        const feed = await until(A, 60000, (s) => kills(s) > killsBefore0 && !!killLine(s, B.name, A.name));
        const stillMenu = await B.read();
        await check('away', 'the kill line on A at once (B still in its menu)', feed.ok && stillMenu?.menuActive === true, { line: killLine(feed.state, B.name), chat: feed.state?.chat?.slice?.(-3), menuActive: stillMenu?.menuActive });
        const aState = await A.read();
        await check('away', 'A\'s shots on a player counted as crimes (A\'s chaos rose)', (C(aState).chaos ?? 0) > (chaos0 ?? 0), { chaos: [chaos0, C(aState).chaos], wanted: aState?.wanted });
        let closed = { ok: false };
        // (one Escape at a time, read by the engine before the next: at 0.2 frame a second a second one sent meanwhile
        // opens the menu again)
        for (let i = 0; i < 4 && !closed.ok; i++) {
          await B.cmd('key ESC');
          closed = await until(B, 180000, (s) => s?.menuActive === false);
          if (closed.ok) { await sleep(10000); closed = await until(B, 1000, (s) => s?.menuActive === false); }
        }
        await check('away', 'B back in the game (its menu closed)', closed.ok, {});
        if (shot.ok) await respawn('pause menu', vec(bp?.pos));
        await unwanted(A);
        // -- the tab hidden
        if (!(await ready())) return;
        // (shots for 60 s at most: at the test machine's 0.1–1 frame a second thirty M4 shots take minutes, past the
        // 120 s a hidden tab's hits are kept)
        await A.cmd(`weapon ${o.weapon} 500`);
        await until(A, 15000, (s) => s?.weapon === o.weapon);
        const h0 = await B.read(), killsBefore = kills(await A.read());
        await hideTab(B, true);
        const hiddenAway = await until(A, 30000, (s) => playerIn(s, B.name)?.away === true);
        await check('away', 'B\'s tab hidden: away for A', hiddenAway.ok, {});
        const sent0 = C(await A.read()).hitsSent ?? 0;
        const firstShot = Date.now();
        let a1 = await A.read(), shots = 0;
        await A.cmd(`aim ${B.slot}`); await sleep(1000);
        // (enough hits to kill — 200 health, the player's share of an M4's 40: 16 — within 60 s)
        for (; shots < 40 && left() > 120000 && Date.now() - firstShot < 60000 && (C(a1).hitsSent ?? 0) - sent0 < 18; shots++) {
          if (shots % 8 === 7) await A.cmd(`aim ${B.slot}`);
          const f0 = C(a1).fires ?? 0;
          await A.cmd(`fire ${B.slot}`);
          a1 = (await until(A, 30000, (s) => (C(s).fires ?? 0) > f0)).state ?? a1;
        }
        const sent = (C(a1).hitsSent ?? 0) - sent0;
        await check('away', 'A\'s shots hit B\'s copy while B is hidden (sent at once, the blood seen there)', sent > 0, { shots, sent, lastFire: C(a1).lastFire });
        // (older than the old 20 s limit when B runs again)
        await sleep(Math.max(0, 25000 - (Date.now() - firstShot)));
        const before = await B.read();
        await hideTab(B, false);
        const applied = await until(B, 180000, (s) => (C(s).hitsApplied ?? 0) > (C(before).hitsApplied ?? 0) && (dead(s) || (Number.isFinite(s?.health) && s.health < h0.health)));
        await check('away', 'B shown again: the hits sent while hidden (over 20 s old) applied', applied.ok,
          { waitedMs: Date.now() - firstShot, health: [h0?.health, applied.state?.health], applied: [C(before).hitsApplied, C(applied.state).hitsApplied], dropped: [C(before).hitsDropped, C(applied.state).hitsDropped] });
        // (a death only when enough hits were sent in the 60 s: 16 of an M4's)
        const died = await until(B, sent >= 16 ? 120000 : 5000, dead);
        if (sent >= 16 || died.ok) {
          await check('away', 'B dies of them', died.ok, { health: died.state?.health, sent });
          const feed2 = await until(A, 60000, (s) => kills(s) > killsBefore);
          await check('away', 'the kill line on A', feed2.ok, { chat: feed2.state?.chat?.slice?.(-3) });
        } else await skip('away', 'B dies of them', `${sent} hits sent in 60 s at this machine's frame rate: not enough to kill`);
        if (died.ok) await respawn('hidden tab', vec(died.state?.pos) ?? vec(h0?.pos));
        await unwanted(A);
      },
      async aim() {
        // (the mouse aim with real clicks: the crosshair's line kept on B's copy, A's M4, shotgun and bat)
        await healed();
        if (!(await together('aim', PLACES.hotel, 5))) return;
        await mouseHome(A);
        for (const [weapon, label, melee] of [[26, 'M4', false], [19, 'shotgun', false], [6, 'baseball bat', true]]) {
          if (left() < 120000) break;
          await healed();
          if (melee) {
            // (B up again — a shotgun knocks down — and still: A at arm's length from it, as A's copy of B shows it)
            const b = (await until(B, 300000, (s) => s?.combat?.me?.inControl === true)).state;
            const spot = offset(b?.pos, -1.2);
            await A.cmd(tpCommand(spot));
            const near = await until(A, 60000, (s) => distance(s?.pos, spot) < 1 && distance(playerIn(s, B.name)?.pos, s?.pos) < 1.6);
            if (!await check('aim', `${label}: A at arm's length from B`, near.ok, { A: vec(near.state?.pos), B: vec(playerIn(near.state, B.name)?.pos) })) continue;
          }
          await A.cmd(`weapon ${weapon} 500`);
          const armed = await until(A, 15000, (s) => s?.weapon === weapon);
          const aimed = await lookAt(A, B.slot, melee ? 25 : 1.5);
          const look = aimed.state?.combat?.look;
          if (!await check('aim', `${label}: the mouse aim's crosshair on B's copy`, armed.ok && aimed.ok && look?.mouse === true, { weapon: aimed.state?.weapon, look })) continue;
          const b0 = await B.read(), hb = b0?.health, applied0 = b0?.combat?.hitsApplied ?? 0;
          const sent0 = (await A.read())?.combat?.hitsSent ?? 0;
          // (A's hit, applied by B: its health down and one more network hit applied there)
          const r = await clickUntil(A, B, (s) => Number.isFinite(s?.health) && s.health < hb && (s?.combat?.hitsApplied ?? 0) > applied0, 6);
          // (A's own state a few frames later: published every 500 ms of its frames)
          const a = (await until(A, 15000, (s) => (s?.combat?.hitsSent ?? 0) > sent0)).state;
          await check('aim', `${label}: a real click hurts B (the player's own weapon path)`, r.ok && (a?.combat?.hitsSent ?? 0) > sent0,
            { clicks: r.clicks, health: [hb, r.state?.health], hitsSent: (a?.combat?.hitsSent ?? 0) - sent0, applied: (r.state?.combat?.hitsApplied ?? 0) - applied0,
              lastSent: a?.combat?.lastSent, received: r.state?.combat?.lastReceived, fires: a?.combat?.playerFires, look: a?.combat?.look });
        }
        await A.cmd('look off');
      },
      async tune() {
        // (Vice Extended's tuning in the shared world: A in a Sabre gets a spoiler and Vice Extended's wheels — the test's
        // code, as the garage's cards set them —; B sees A's car's copy with them, then the spoiler taken off)
        if (!o.admins) return skip('tune', 'A\'s parts seen by B', 'needs --admins (a car given by a test command)');
        const T = (s) => s?.tuning ?? {};
        await healed();
        if (!(await together('tune', PLACES.hotel, 10))) return;
        let inCar = { ok: false };
        for (let i = 0; i < 2 && !inCar.ok; i++) { await A.cmd('car 205'); inCar = await until(A, 120000, (s) => T(s).modifiable === true && T(s).vehicle === 205); }
        if (!await check('tune', 'A in a Sabre: Vice Extended\'s tuning takes it', inCar.ok, { tuning: T(inCar.state) })) return;
        // (wheels 11 — Classic II — and spoiler 3: the code's first five bits the wheels, the next four the spoiler)
        const code = 11 | 3 << 5;
        await A.cmd(`tunecode ${code.toString(16)}`);
        const onA = await until(A, 30000, (s) => T(s).code === code);
        const seen = await until(B, 90000, (s) => (T(s).near ?? []).some(([model, c, copy]) => model === 205 && c === code && copy === true));
        await check('tune', 'A\'s spoiler and wheels on its car; B sees its copy with them (the state\'s tuning code)', onA.ok && seen.ok,
          { A: T(onA.state).code, B: T(seen.state).near });
        await B.cmd(`look ${A.slot} 20`); await sleep(2500); await photo('tune-B-sees-A', [B, A]); await B.cmd('look off');
        await A.cmd('tuneset 1 0');
        const off = await until(B, 90000, (s) => (T(s).near ?? []).some(([model, c, copy]) => model === 205 && c === 11 && copy === true));
        await check('tune', 'A takes the spoiler off: B\'s copy follows (wheels kept)', off.ok, { B: T(off.state).near });
      },
      async vext() {
        // (Vice Extended's aiming, orthros_vext.h: free aim with a pistol, walking while aiming with an M4, the first
        // person, the drive-by — each hurting B through the shooter's hits —, and what B sees of A's copy)
        if (!o.admins) return skip('vext', 'free aim, first person, drive-by', 'needs --admins (weapons, cars, the first person given by test commands)');
        const V = (s) => s?.vext ?? {};
        const anim = (list, prefix) => (list ?? []).some((a) => a.startsWith(prefix));
        const copyOf = (s) => (V(s).copies ?? []).find((c) => c.name === A.name) ?? null;
        const hurtB = async (label, extra = {}, target = B.slot) => {
          const b0 = await B.read(), applied0 = b0?.combat?.hitsApplied ?? 0;
          const r = await clickUntil(A, B, (s) => Number.isFinite(s?.health) && s.health < b0?.health && (s?.combat?.hitsApplied ?? 0) > applied0, 8, 15000, target);
          await check('vext', label, r.ok, { clicks: r.clicks, health: [b0?.health, r.state?.health], A: V(await A.read()), ...extra });
        };
        await healed();
        if (!(await together('vext', PLACES.hotel, 10))) return;
        await mouseHome(A);
        // (MMO_VEXT_STEPS=aim,walk,fp,driveby: only those steps; all by default)
        const steps = (process.env.MMO_VEXT_STEPS ?? 'aim,walk,fp,driveby').split(',');
        let look = { state: null };
        if (steps.includes('aim')) {
        // 1. the pistol — a weapon the game locks on a target — aimed freely with the right button: its shot hurts B
        await A.cmd('weapon 17 500');
        await until(A, 15000, (s) => s?.weapon === 17);
        await A.page.mouse.down({ button: 'right' });
        const aimed = await until(A, 30000, (s) => V(s).aiming === true);
        await check('vext', 'the pistol aimed freely, the right button held (Vice Extended\'s aim, no lock-on)', aimed.ok, { vext: V(aimed.state) });
        look = await lookAt(A, B.slot, 1.5);
        await hurtB('the pistol aimed freely hurts B (A\'s hit, applied by B)', { look: look.state?.combat?.look });
        await A.page.mouse.up({ button: 'right' });
        await A.cmd('look off');
        }
        if (steps.includes('walk')) {
        // 2. the M4 aimed while walking: Vice Extended's GunMove animations, seen by B on A's copy (a pistol keeps the
        // game's own run and fire)
        await healed();
        await A.cmd('weapon 26 500');
        await until(A, 15000, (s) => s?.weapon === 26);
        await A.page.mouse.down({ button: 'right' });
        look = await lookAt(A, B.slot, 3); // (turned toward B: the walk goes to it, not into the hotel)
        await A.cmd('look off');
        const from = (await A.read())?.pos;
        await A.page.keyboard.down('KeyW'); // (the walk key held, as a player does)
        const walking = await until(A, 60000, (s) => V(s).aiming === true && anim(V(s).anims, 'GunMove_') && distance(s?.pos, from) > 1);
        await check('vext', 'A walks (W) while aiming an M4 (GunMove, its root motion: A moves)', walking.ok, { vext: V(walking.state), moved: distance(walking.state?.pos, from) });
        const seen = await until(B, 30000, (s) => copyOf(s)?.aimingGun === true && anim(copyOf(s)?.anims, 'GunMove_'));
        await check('vext', 'B sees A\'s copy aim and walk aiming (GunMove)', seen.ok, { copy: copyOf(seen.state) });
        await B.cmd(`look ${A.slot} 20`); await sleep(1500); // (B's camera on A's copy for the photograph)
        await photo('vext-aim-walk', [B, A]);
        await B.cmd('look off');
        await A.page.keyboard.up('KeyW');
        await A.page.mouse.up({ button: 'right' });
        await A.cmd('look off');
        }
        if (steps.includes('fp')) {
        // 3. the first person: V's fourth view (pressed; the test command when the frames are too slow for a press)
        await healed();
        let fp = { ok: false }, how = 'V';
        for (let i = 0; i < 4 && !fp.ok; i++) { await A.press('KeyV'); fp = await until(A, 8000, (s) => V(s).firstPerson === true); }
        if (!fp.ok) { how = 'vextfp on'; await A.cmd('vextfp on'); fp = await until(A, 20000, (s) => V(s).firstPerson === true); }
        await check('vext', `A in the first-person camera (${how})`, fp.ok, { vext: V(fp.state) });
        await A.page.mouse.down({ button: 'right' });
        look = await lookAt(A, B.slot, 2.5);
        await photo('vext-first-person', [A]);
        await hurtB('in the first person, A\'s shot hurts B', { look: look.state?.combat?.look });
        await A.page.mouse.up({ button: 'right' });
        await A.cmd('look off'); await A.cmd('vextfp off');
        await until(A, 20000, (s) => V(s).firstPerson === false);
        }
        if (steps.includes('driveby')) {
        // 4. the drive-by: an Uzi in hand, A at a car's wheel, the right button aims out of the car, a click fires at B
        await A.cmd('weapon 23 500');
        await until(A, 15000, (s) => s?.weapon === 23);
        // (on the beach's sand, flat and open: in front of the hotel the car stood askew on a planter's edge, B by the
        // porch's pillars; B there first, the car's copy made while B is near)
        await A.cmd(tpCommand(SWIM.sand)); await B.cmd(tpCommand([SWIM.sand[0], SWIM.sand[1] + 12, SWIM.sand[2]]));
        await until(A, 60000, (s) => Math.hypot((s?.pos?.[0] ?? 0) - SWIM.sand[0], (s?.pos?.[1] ?? 0) - SWIM.sand[1]) < 3);
        // (asked again once: at the test machine's slowest frames the new place's streaming may outlast the first)
        let inCar = { ok: false };
        for (let i = 0; i < 2 && !inCar.ok; i++) { await A.cmd(`car ${o.car}`); inCar = await until(A, 120000, (s) => V(s).seated === true); }
        if (!await check('vext', 'A at a car\'s wheel, an Uzi carried', inCar.ok, { vext: V(inCar.state) })) return;
        await healed();
        // (B 8 m on the driver's side, out of the car's way: aiming lets the handbrake go, Vice Extended's — a car
        // rolled onto a B put in front of it)
        const car = V((await until(A, 15000, (s) => !!V(s).car)).state).car;
        if (car) {
          const spot = [car.pos[0] - car.fwd[1] * 8, car.pos[1] + car.fwd[0] * 8, SWIM.sand[2]];
          await B.cmd(tpCommand(spot));
          await until(A, 90000, (s) => { const p = playerIn(s, B.name)?.pos; return !!p && Math.hypot(p[0] - spot[0], p[1] - spot[1]) < 2; });
        }
        await A.page.mouse.down({ button: 'right' });
        // (the free camera on, Vice Extended's: the vehicle camera the mouse turns, the drive-by's aim)
        const dbAim = await until(A, 90000, (s) => V(s).aiming === true && V(s).seated === true && V(s).freeCam === true);
        await check('vext', 'A aims out of the car (drive-by, the right button, the free camera)', dbAim.ok, { vext: V(dbAim.state) });
        // (the test's look turns the vehicle camera too — the mouse's way —, its crosshair's line on B)
        look = await lookAt(A, B.slot, 3, 120000);
        await check('vext', 'the drive-by\'s crosshair on B (the test\'s look, the vehicle camera)', look.ok, { look: look.state?.combat?.look });
        // (B's frames: 0.1 a second at times)
        const dbSeen = await until(B, 90000, (s) => copyOf(s)?.seated === true && copyOf(s)?.aimingGun === true);
        await check('vext', 'B sees A\'s copy aiming from the car', dbSeen.ok, { copy: copyOf(dbSeen.state) });
        await B.cmd(`look ${A.slot} 20`); await sleep(1500);
        await photo('vext-driveby', [B, A]);
        await B.cmd('look off');
        await hurtB('A\'s drive-by hurts B (A\'s hit, applied by B: the left button)', { look: look.state?.combat?.look }, B.slot);
        await A.page.mouse.up({ button: 'right' });
        await A.cmd('look off');
        // 5. the GPS: a marker on the map up Ocean Drive, the route on A's radar while it drives (photographed)
        await A.cmd('vextmarker 300 -700');
        const gps = await until(A, 60000, (s) => V(s).gps?.on === true && V(s).gps?.marker === true); // (0.1 fps at times)
        await check('vext', 'the GPS: the map\'s marker set, A in a car (the route drawn on the radar)', gps.ok, { gps: V(gps.state).gps });
        await sleep(3000);
        await photo('vext-gps', [A]);
        }
      },
      async stars() {
        // (the wanted level as in the game: a local cop, a copy of another's, a copy civilian killed)
        const C = (s) => s?.combat ?? {};
        await healed();
        await unwanted(A); await unwanted(B);
        await mouseHome(A);
        await A.cmd('weapon 17 300');
        await until(A, 15000, (s) => s?.weapon === 17);
        // -- a local cop, A alone
        await B.cmd(tpCommand(PLACES.far));
        await until(B, 90000, (s) => distance(s?.pos, PLACES.far) < 5);
        // (A at the hotel's door, the cop 6 m east: open ground, where B stands in the other checks)
        const alone = PLACES.hotel;
        await A.cmd(tpCommand(alone));
        await until(A, 60000, (s) => distance(s?.pos, alone) < 3);
        await sleep(3000);
        await A.cmd('spawn cop 6 0');
        const sp = await until(A, 90000, (s) => C(s).spawned && !C(s).spawned.dead && C(s).spawned.type === 6);
        if (await check('stars', 'a cop made next to A (alone)', sp.ok, { spawned: C(sp.state).spawned ?? null })) {
          const aimed = await lookAt(A, 'spawned');
          const w0 = (await A.read())?.wanted ?? 0, hp = C(sp.state).spawned.health;
          const hit = aimed.ok ? await clickUntil(A, A, (s) => (C(s).spawned?.health ?? hp) < hp, 6) : { ok: false };
          // (a cop shot: two stars at once, the game's EVENT_SHOOT_COP — a shot heard near a cop gives one only)
          const starred = await until(A, 30000, (s) => (s?.wanted ?? 0) >= 2);
          await check('stars', 'a local cop shot by A (alone): A wanted (2 stars)', hit.ok && starred.ok, { aimed: aimed.ok, health: [hp, C(hit.state).spawned?.health], wanted: [w0, starred.state?.wanted], chaos: C(starred.state).chaos });
          await A.cmd('weapon 26 300'); await until(A, 15000, (s) => s?.weapon === 26); // (the kill: an M4's burst — a shot ped runs, the crosshair follows it at the test machine's few frames)
          const killed = await clickUntil(A, A, (s) => C(s).spawned?.dead === true || !C(s).spawned, 20, 15000, 'spawned');
          const kept = await A.read();
          await check('stars', 'the local cop killed: A still wanted', killed.ok && (kept?.wanted ?? 0) >= 1, { clicks: killed.clicks, wanted: kept?.wanted, chaos: C(kept).chaos });
        }
        await A.cmd('look off');
        await unwanted(A);
        // -- a cop of B's: a copy on A
        await healed();
        if (!(await together('stars', PLACES.hotel, 6))) return;
        await A.cmd('weapon 17 300');
        await until(A, 15000, (s) => s?.weapon === 17);
        const copShot = async (kind) => {
          await B.cmd(`spawn ${kind} 5 0`); // (5 m east of B, 11 m east of A: B moves out of the line next)
          const bs = await until(B, 90000, (s) => (C(s).spawned?.id ?? 0) > 0 && !C(s).spawned.dead && C(s).spawned.type === (kind === 'cop' ? 6 : 4));
          const id = C(bs.state).spawned?.id;
          const copy = bs.ok ? await until(A, 90000, (s) => netids(s, 'puppets')?.has(id)) : { ok: false };
          if (!await check('stars', `B's ${kind}: a copy on A`, bs.ok && copy.ok, { spawned: C(bs.state).spawned ?? null })) return null;
          // (B out of the line of fire: its ped stands 5 m ahead of it, B maybe between A and it)
          const aside = offset(bs.state?.pos, 0, 10);
          await B.cmd(tpCommand(aside));
          await until(B, 60000, (s) => distance(s?.pos, aside) < 3);
          const aimed = await lookAt(A, `e${id}`);
          return { id, aimed, hp: C(bs.state).spawned.health };
        };
        const cop = await copShot('cop');
        if (cop) {
          const a0 = await A.read();
          const hit = cop.aimed.ok ? await clickUntil(A, B, (s) => (C(s).spawned?.health ?? cop.hp) < cop.hp, 6) : { ok: false };
          await check('stars', 'A\'s shot at the copy hurts B\'s cop', hit.ok, { aimed: cop.aimed.ok, look: C(cop.aimed.state).look, health: [cop.hp, C(hit.state).spawned?.health] });
          const starred = await until(A, 30000, (s) => (s?.wanted ?? 0) >= 2);
          await check('stars', 'a copy cop shot: A wanted (2 stars)', starred.ok, { wanted: [a0?.wanted, starred.state?.wanted], chaos: [C(a0).chaos, C(starred.state).chaos] });
          const seen = await until(B, 30000, (s) => (playerIn(s, A.name)?.stars ?? 0) >= 2);
          await check('stars', 'A\'s stars seen over A by B', seen.ok, { stars: playerIn(seen.state, A.name)?.stars ?? null });
          await A.cmd('weapon 26 300'); await until(A, 15000, (s) => s?.weapon === 26); // (the kill: an M4's burst — a shot ped runs, the crosshair follows it at the test machine's few frames)
          const killed = await clickUntil(A, B, (s) => C(s).spawned?.dead === true || !C(s).spawned, 20, 15000, `e${cop.id}`);
          const k = await A.read();
          await check('stars', 'B\'s cop killed by A: A still wanted', killed.ok && (k?.wanted ?? 0) >= 1, { clicks: killed.clicks, wanted: k?.wanted, chaos: C(k).chaos });
        }
        await A.cmd('look off');
        await unwanted(A);
        // -- a civilian of B's, killed by A: A's crime counted as the game does (chaos; stars when the police see it)
        // (A free again: the police that came may be arresting or killing it — a respawn then)
        await sleep(Math.min(5000, Math.max(0, left())));
        await until(A, RESPAWN_MS, (s) => !dead(s) && s?.combat?.me?.inControl === true && s?.inWorld !== false);
        await unwanted(A);
        await healed();
        if (!(await together('stars', PLACES.hotel, 6))) return;
        await A.cmd('weapon 17 300');
        await until(A, 15000, (s) => s?.weapon === 17);
        const civ = await copShot('civ');
        if (civ) {
          const a0 = await A.read();
          await A.cmd('weapon 26 300'); await until(A, 15000, (s) => s?.weapon === 26); // (the kill: an M4's burst — a shot ped runs, the crosshair follows it at the test machine's few frames)
          const killed = civ.aimed.ok ? await clickUntil(A, B, (s) => C(s).spawned?.dead === true || !C(s).spawned, 20, 15000, `e${civ.id}`) : { ok: false };
          const k = await until(A, 15000, (s) => (C(s).chaos ?? 0) > (C(a0).chaos ?? 0));
          await check('stars', 'B\'s civilian killed by A: A\'s crime counted', killed.ok && k.ok, { clicks: killed.clicks, chaos: [C(a0).chaos, C(k.state).chaos], wanted: k.state?.wanted });
        }
        await A.cmd('look off');
        await unwanted(A);
      },
      async population() {
        await healed();
        if (!(await together('population', PLACES.hotel, 5))) return;
        await sleep(Math.min(25000, Math.max(0, left()))); // (the streets fill)
        let [a, b] = await both();
        // (one of them killed meanwhile — a burning wreck of the scenario before, the police —: both brought back together)
        for (let again = 0; again < 2 && distance(a?.pos, b?.pos) > 30 && left() > 120000; again++) {
          console.log('POPULATION apart', JSON.stringify({ A: vec(a?.pos), B: vec(b?.pos) }));
          await healed();
          await together('population', PLACES.hotel, 5);
          await sleep(Math.min(25000, Math.max(0, left())));
          [a, b] = await both();
        }
        const ca = census(a), cb = census(b);
        await check('population', 'ambient peds and cars owned around them', ca.owned + cb.owned > 0, { A: ca, B: cb });
        await check('population', 'each has copies of the other\'s', ca.puppets > 0 && cb.puppets > 0, { A: ca, B: cb });
        const ia = netids(a), ib = netids(b);
        if (ia && ib) await check('population', 'the same network ids on both', [...ia].some((id) => ib.has(id)), { A: ia.size, B: ib.size });
        else await skip('population', 'the same network ids on both', 'the engine publishes no ids (owned.ids / puppets.ids / netids)');
        // (B goes away: what it owned near A goes to A — A's copies become its own)
        await B.cmd(tpCommand(PLACES.far));
        await until(B, 60000, (s) => distance(s?.pos, PLACES.far) < 5);
        const after = await until(A, 40000, (s) => { const c = census(s); return c.owned > ca.owned || c.puppets < ca.puppets / 2; });
        await check('population', 'B away: A owns what B had near it (or its copies go)', after.ok, { before: ca, after: census(after.state) });
        await B.cmd(tpCommand(offset(PLACES.hotel, 5)));
        await until(B, 60000, (s) => distance(s?.pos, offset(PLACES.hotel, 5)) < 5);
      },
      async world() {
        await together('world', PLACES.hotel, 6);
        if (o.admins && A.admin && B.admin) {
          // (B an ordinary player for these checks: off the list, joined again so that its engine knows)
          let list = []; try { list = JSON.parse(fs.readFileSync(o.admins, 'utf8')); } catch { /* none */ }
          fs.writeFileSync(o.admins, JSON.stringify(list.filter((u) => String(u).toLowerCase() !== B.username.toLowerCase())) + '\n');
          await B.cmd('leave');
          await until(B, 60000, (s) => s?.inWorld !== true);
          const r = await join(B);
          B.admin = !!r.state?.admin;
          await check('world', 'B joins again as an ordinary player', r.ok && !B.admin, { admin: r.state?.admin });
        }
        const admin = clients.find((c) => c.admin) ?? null, other = clients.find((c) => !c.admin) ?? null;
        if (other) {
          const before = await other.read();
          await other.cmd('cheat YOUWONTTAKEMEALIVE');
          await sleep(Math.min(6000, Math.max(0, left())));
          const after = await other.read();
          await check('world', `a cheat refused for a non-admin (${other.tag})`, (after?.wanted ?? 0) <= (before?.wanted ?? 0), { before: before?.wanted, after: after?.wanted });
          if (weatherOf(after) != null) {
            await other.cmd('cheat CATSANDDOGS'); await sleep(4000);
            const w = await other.read();
            await check('world', 'a world cheat refused for a non-admin', JSON.stringify(weatherOf(w)) === JSON.stringify(weatherOf(after)), { before: weatherOf(after), after: weatherOf(w) });
          }
        } else await skip('world', 'a cheat refused for a non-admin', 'both players are admins');
        if (admin) {
          const watcher = clients.find((c) => c !== admin);
          await admin.cmd('cheat YOUWONTTAKEMEALIVE');
          const wanted = await until(admin, 15000, (s) => (s?.wanted ?? 0) >= 2);
          await check('world', `an admin's cheat applied (${admin.tag} wanted)`, wanted.ok, { wanted: wanted.state?.wanted });
          const stars = await until(watcher, 20000, (s) => (playerIn(s, admin.name)?.stars ?? 0) >= 2);
          await check('world', 'the wanted stars shown over the admin to the other', stars.ok, { stars: playerIn(stars.state, admin.name)?.stars ?? null });
          await sleep(Math.min(20000, Math.max(0, left()))); // (the police come for the wanted player)
          const around = census(await watcher.read());
          await check('world', 'police around the wanted player seen by the other (copies)', around.puppets > 0, around);
          const s0 = await admin.read();
          if (weatherOf(s0) != null) {
            await admin.cmd('cheat CATSANDDOGS');
            const changed = await until(admin, 15000, (s) => JSON.stringify(weatherOf(s)) !== JSON.stringify(weatherOf(s0)));
            const same = await until(watcher, 15000, (s) => JSON.stringify(weatherOf(s)) === JSON.stringify(weatherOf(changed.state)));
            await check('world', 'an admin\'s world cheat applied on both', changed.ok && same.ok, { admin: weatherOf(changed.state), other: weatherOf(same.state) });
            await admin.cmd('cheat CATSANDDOGS'); // (back to the game's own weather)
          } else await skip('world', 'an admin\'s world cheat applied on both', 'the engine publishes no weather');
          // (the teleport list: for everyone, a wanted level too — once alive: the police may have killed the player)
          await until(admin, RESPAWN_MS, (s) => !dead(s) && s?.inWorld === true);
          const t0 = await admin.read();
          await admin.cmd('teleport 2');
          // (the next teleport once this one's fade is over: one asked meanwhile is not taken — the list cannot be
          // opened either while a teleport goes on)
          const p0 = await until(admin, 90000, (s) => distance(s?.pos, t0?.pos) > 20 && s?.teleporting === false);
          await admin.cmd('teleport 1');
          const p1 = await until(admin, 90000, (s) => distance(s?.pos, p0.state?.pos) > 20);
          // (the list's rows 2 and 1: mmo_social.cpp's third and second safehouses — not wherever a death or an arrest
          // by the police that came for the wanted player would put it)
          const rows = { 2: [428.4, 609.1, 12.0], 1: [-377.06, -545.43, 16.0] };
          await check('world', 'the teleport list moves the player there, wanted or not', p0.ok && p1.ok && distance(p0.state?.pos, rows[2]) < 6 && distance(p1.state?.pos, rows[1]) < 6,
            { from: vec(t0?.pos), first: vec(p0.state?.pos), second: vec(p1.state?.pos), expected: rows, wanted: [p0.state?.wanted, p1.state?.wanted] });
          await admin.cmd('cheat LEAVEMEALONE');
        } else {
          await skip('world', 'an admin\'s cheats', 'no admin (--admins <test server admins.json>)');
          const t0 = await B.read();
          await B.cmd('teleport 2');
          const p0 = await until(B, 45000, (s) => distance(s?.pos, t0?.pos) > 20);
          await check('world', 'the teleport list moves the player', p0.ok, { from: vec(t0?.pos), to: vec(p0.state?.pos) });
        }
      },
      async garage() {
        // (at the test machine's fps a teleport loads its scene for tens of seconds: generous waits)
        const stored = (s) => (s?.world?.garages ?? s?.garages ?? []).reduce((n, g) => n + (g?.record ?? 0), 0);
        const a0 = await A.read(), b0 = await B.read();
        await A.cmd(tpCommand(PLACES.garageOut));
        await until(A, 120000, (s) => distance(s?.pos, PLACES.garageOut) < 4);
        await A.cmd(`car ${o.car}`);
        const inCar = await until(A, 120000, (s) => !!s?.vehicle);
        if (!await check('garage', 'A in a car of its own', inCar.ok, { vehicle: inCar.state?.vehicle })) return;
        await A.cmd(tpCommand(PLACES.garageIn));
        await sleep(Math.min(15000, Math.max(0, left())));
        await A.cmd(`key ${o.exitKey}`);
        const out = await until(A, 90000, (s) => !s?.vehicle);
        if (!await check('garage', 'A out of the car, in the hideout', out.ok, { vehicle: out.state?.vehicle, pos: vec(out.state?.pos) })) return;
        await A.cmd(tpCommand(offset(PLACES.garageOut, -8)));
        const kept = await until(A, 240000, (s) => stored(s) > stored(a0));
        await check('garage', 'the door closed on the car: stored on the server', kept.ok, { before: stored(a0), after: stored(kept.state), garages: kept.state?.world?.garages ?? null });
        const known = await until(B, 60000, (s) => stored(s) > stored(b0));
        await check('garage', 'B knows the hideout holds A\'s car', known.ok, { before: stored(b0), after: stored(known.state) });
      },
      async perks() {
        // (the owner's rule: every character has 200 health at most and the infinite sprint; a new one starts at 200)
        const states = await everyone();
        await check('perks', 'every character: 200 health at most and the infinite sprint', states.every((s) => s?.maxHealth === 200 && s?.infiniteSprint === true),
          Object.fromEntries(clients.map((c, i) => [c.tag, { maxHealth: states[i]?.maxHealth ?? null, infiniteSprint: states[i]?.infiniteSprint ?? null, health: states[i]?.health }])));
        const P = clients[clients.length - 1], fresh = `nc-${Math.random().toString(36).slice(2, 8)}`;
        await P.cmd('leave');
        await until(P, 90000, (s) => s?.inWorld === false);
        await P.cmd(`join ${fresh}`);
        const r = await until(P, 300000, (s) => s?.inWorld === true && s?.char === fresh);
        const s = r.state;
        await check('perks', 'a new character: 200 health and the infinite sprint', r.ok && s?.health === 200 && s?.maxHealth === 200 && s?.infiniteSprint === true,
          { char: s?.char, health: s?.health, maxHealth: s?.maxHealth, infiniteSprint: s?.infiniteSprint });
        await check('perks', 'a new character: $5000 and a pistol, at the hotel', r.ok && s?.money === 5000 && (s?.weapons ?? []).some((w) => w?.[0] === 17) && distance(s?.pos, PLACES.hotel) < 5,
          { money: s?.money, weapons: s?.weapons, pos: vec(s?.pos) });
        if (r.ok) {
          // (sprinting longer than a stamina lasts: 4 s of the game's time, which empties 150 points at the test machine's fps)
          // (once the join's fade is over: the controls are the player's again)
          const spot = offset(PLACES.hotel, 3, 20);
          await P.cmd(tpCommand(spot)); await until(P, 60000, (x) => distance(x?.pos, spot) < 3);
          await until(P, 240000, (x) => x?.fade === 0);
          const s0 = await P.read();
          await P.cmd('sprint 6');
          let low = s0?.stamina ?? null, moved = 0;
          const end = Date.now() + Math.min(300000, Math.max(0, left() - 60000));
          while (Date.now() < end) {
            const x = await P.read();
            if (Number.isFinite(x?.stamina)) low = Math.min(low ?? x.stamina, x.stamina);
            moved = Math.max(moved, distance(x?.pos, s0?.pos));
            if (moved > 15) break;
            await sleep(500);
          }
          await sleep(3000);
          const s1 = await P.read();
          if (Number.isFinite(s1?.stamina)) low = Math.min(low, s1.stamina);
          await check('perks', 'a sprint does not tire (the stamina kept)', moved > 4 && Number.isFinite(low) && low >= (s0?.stamina ?? 0) - 1,
            { moved: Math.round(moved * 10) / 10, stamina: { start: s0?.stamina, lowest: low, end: s1?.stamina } });
        }
        // (the test character deleted, the player's own joined again)
        await P.cmd('leave');
        // (leaving closes the link: the menu's Multiplayer page opens it again, its character list)
        await until(P, 120000, (x) => x?.inWorld === false && x?.menuActive === true);
        await P.cmd('mpmenu');
        const listedAgain = await until(P, 90000, (x) => x?.lobby?.valid === true && (x.lobby.characters ?? []).some((c) => c?.name === fresh));
        if (!listedAgain.ok) console.log('LOBBY', JSON.stringify({ lobby: listedAgain.state?.lobby ?? null, menu: listedAgain.state?.lobbyMenu ?? null }));
        await P.cmd(`mpdelete ${fresh}`);
        const gone = await until(P, 30000, (x) => !(x?.lobby?.characters ?? []).some((c) => c?.name === fresh));
        await check('perks', 'the test character deleted', gone.ok, { characters: (gone.state?.lobby?.characters ?? []).map((c) => c?.name) });
        const back = await join(P);
        P.slot = back.state?.slot ?? P.slot;
        await check('perks', `${P.tag} joins again as ${P.name}`, back.ok && back.state?.char === P.name, { char: back.state?.char });
      },
      async crowd() {
        // (three players or more together: every one sees every other, its lines, its stars; the shared entities owned
        // once; a fight watched by a third; one leaving and coming back; a world cheat and a garage known by all)
        const N = clients.length, [C] = clients.slice(2);
        const listed = await untilAll(60000, (st) => clients.every((c, i) => clients.every((d) => d === c || !!playerIn(st[i], d.name))));
        await check('crowd', `each lists the ${N - 1} others`, listed.ok, Object.fromEntries(clients.map((c, i) => [c.tag, (listed.states[i]?.players ?? []).map((p) => p.name)])));
        // -- all gathered at one place
        async function gather(place) {
          const spots = gathering(place, N, 3);
          for (const [i, c] of clients.entries()) await c.cmd(tpCommand(spots[i]));
          const there = await untilAll(90000, (st) => st.every((s, i) => distance(s?.pos, spots[i]) < 3));
          if (!there.ok) { await check('crowd', 'all teleported together', false, Object.fromEntries(clients.map((c, i) => [c.tag, vec(there.states[i]?.pos)]))); return false; }
          const seen = await untilAll(60000, (st) => crowdSight(clients, st).every((x) => x.ok));
          const sight = crowdSight(clients, seen.states);
          return check('crowd', 'each sees every other where it is (2 m), a copy with its name', seen.ok, { failing: sight.filter((x) => !x.ok), pairs: sight.length });
        }
        await healedAll();
        await gather(PLACES.hotel);
        // -- every player's line seen by all
        const tag = Math.random().toString(36).slice(2, 7);
        for (const c of clients) await c.cmd(`say crowd ${c.tag} ${tag}`);
        const lines = await untilAll(60000, (st) => st.every((s) => clients.every((c) => chatHas(s, `crowd ${c.tag} ${tag}`))));
        await check('crowd', 'every player\'s line seen by all', lines.ok,
          Object.fromEntries(clients.map((c, i) => [c.tag, clients.filter((d) => !chatHas(lines.states[i], `crowd ${d.tag} ${tag}`)).map((d) => d.tag)])));
        // -- the shared entities: one owner each, copies on the others near them, no copy of nobody's
        await sleep(Math.min(20000, Math.max(0, left()))); // (the streets fill)
        const audits = [];
        for (let i = 0; i < 6; i++) {
          const st = await everyone();
          audits.push(entityAudit(clients.map((c, k) => ({ tag: c.tag, slot: c.slot, state: st[k] }))));
          await sleep(2500);
        }
        const last = audits[audits.length - 1], faults = persistentFaults(audits), counts = (await everyone()).map(census);
        await check('crowd', 'shared peds and cars present (owned here, copies there)', counts.some((x) => x.owned > 0) && counts.filter((x) => x.puppets > 0).length >= N - 1,
          Object.fromEntries(clients.map((c, i) => [c.tag, counts[i]])));
        await check('crowd', 'every network id owned by one client only (no duplicate)', faults.duplicates.length === 0,
          { duplicates: faults.duplicates.map((id) => ({ id, owners: last.owners[id] })), lastSample: last.duplicates.length });
        await check('crowd', 'no copy of an entity nobody owns (no ghost)', last.complete ? faults.ghosts.length === 0 : true,
          { ghosts: faults.ghosts.slice(0, 20), complete: last.complete, lastSample: last.ghosts.length });
        await check('crowd', 'every copy names its real owner', faults.wrongOwner.length === 0, { wrongOwner: faults.wrongOwner.slice(0, 20), lastSample: last.wrongOwner.length });
        const cov = audits.reduce((b, a) => (a.coverage.expected && a.coverage.present / a.coverage.expected > (b.coverage.expected ? b.coverage.present / b.coverage.expected : -1) ? a : b), audits[0]).coverage;
        await check('crowd', 'an entity near another player is a copy there (80 % or more)', cov.expected > 0 && cov.present / cov.expected >= 0.8,
          { expected: cov.expected, present: cov.present, missing: cov.missing.slice(0, 15) });
        // -- the wanted stars of one, seen by every other
        await A.cmd('cheat YOUWONTTAKEMEALIVE');
        const wanted = await until(A, 30000, (s) => (s?.wanted ?? 0) >= 2);
        const stars = await untilAll(40000, (st) => clients.every((c, i) => c === A || (playerIn(st[i], A.name)?.stars ?? 0) >= 2));
        await check('crowd', 'an admin\'s wanted level: its stars seen by every other', wanted.ok && stars.ok,
          { wanted: wanted.state?.wanted, stars: Object.fromEntries(clients.map((c, i) => [c.tag, playerIn(stars.states[i], A.name)?.stars ?? null])) });
        await A.cmd('cheat LEAVEMEALONE');
        await until(A, 30000, (s) => (s?.wanted ?? 0) === 0);
        // -- a fight: A kills B, C watches
        await healedAll();
        await gather(PLACES.hotel);
        const b0 = await B.read();
        if (!Number.isFinite(b0?.money) || b0.money < 200) { await B.cmd('money 1000'); await until(B, 15000, (s) => s?.money === 1000); }
        await A.cmd(`weapon ${o.weapon} 500`);
        await until(A, 15000, (s) => s?.weapon === o.weapon);
        await A.cmd(`aim ${B.slot}`); await sleep(1000);
        let start = await B.read(), beforeDeath = start, killed = false, hurt = false, shots = 0;
        for (; shots < 150 && left() > 120000 && !killed; shots++) {
          if (shots % 8 === 7) await A.cmd(`aim ${B.slot}`);
          const f0 = (await A.read())?.combat?.fires ?? 0;
          await A.cmd(`fire ${B.slot}`);
          await until(A, 30000, (sa) => (sa?.combat?.fires ?? 0) > f0);
          const s = await B.read();
          if (!dead(s)) beforeDeath = s;
          if (Number.isFinite(s?.health) && s.health < start.health) hurt = true;
          if (dead(s)) killed = true;
        }
        await check('crowd', 'A\'s shots hurt B, B dies', hurt && killed, { shots, start: start?.health, last: beforeDeath?.health });
        if (killed) {
          const deathPos = vec(beforeDeath?.pos);
          const feed = await untilAll(60000, (st) => st.every((s) => !!killLine(s, B.name, A.name)));
          await check('crowd', 'the kill line on every player (the watcher too)', feed.ok, Object.fromEntries(clients.map((c, i) => [c.tag, killLine(feed.states[i], B.name) ?? (feed.states[i]?.chat ?? []).slice(-3)])));
          const respawned = await until(B, RESPAWN_MS, (s) => !dead(s) && distance(s?.pos, deathPos) > 5 && s?.inWorld !== false && Number.isFinite(s?.health) && s.health > 0);
          for (const r of respawnChecks(beforeDeath, deathPos, respawned.state)) await check('crowd', r.name, r.ok && respawned.ok, r.detail);
          await check('crowd', 'respawn: 200 health (the new rule)', respawned.ok && respawned.state?.health === 200, { health: respawned.state?.health, maxHealth: respawned.state?.maxHealth });
          const watched = await untilAll(60000, (st) => clients.every((c, i) => c === B || distance(playerIn(st[i], B.name)?.pos, respawned.state?.pos) < 3));
          await check('crowd', 'every other sees B where it respawned', watched.ok, Object.fromEntries(clients.map((c, i) => [c.tag, c === B ? null : seesAt(watched.states[i], respawned.state, B.name)])));
        }
        // -- one leaves (the last: C or D): the others drop it and take over its entities; it comes back to its place
        const L = clients[N - 1], stay = clients.filter((c) => c !== L);
        await healedAll();
        await gather(PLACES.hotel);
        await sleep(Math.min(15000, Math.max(0, left())));
        const money = 3000 + Math.floor(Math.random() * 999), spot = offset(PLACES.hotel, 7, 6);
        await L.cmd(`money ${money}`); await L.cmd(tpCommand(spot));
        await until(L, 30000, (s) => s?.money === money && distance(s?.pos, spot) < 3);
        await sleep(Math.min(12000, Math.max(0, left()))); // (the character saved)
        const before = await everyone();
        const lAudit = entityAudit(clients.map((c, k) => ({ tag: c.tag, slot: c.slot, state: before[k] })));
        const lOwned = Object.keys(lAudit.owners).filter((id) => lAudit.owners[id].includes(L.tag)).map(Number);
        const copiedElsewhere = lOwned.filter((id) => stay.some((c, k) => netids(before[clients.indexOf(c)], 'puppets')?.has(id)));
        await L.cmd('leave');
        const out = await until(L, 90000, (s) => s?.inWorld === false);
        const dropped = await untilAll(40000, (st) => st.every((s) => !playerIn(s, L.name)), stay);
        await check('crowd', `${L.tag} leaves: every other drops it`, out.ok && dropped.ok, Object.fromEntries(stay.map((c, i) => [c.tag, (dropped.states[i]?.players ?? []).map((p) => p.name)])));
        await sleep(Math.min(8000, Math.max(0, left())));
        const takeover = await untilAll(40000, (st) => {
          const a = entityAudit(stay.map((c, k) => ({ tag: c.tag, slot: c.slot, state: st[k] })));
          return copiedElsewhere.every((id) => (a.owners[id]?.length ?? 0) === 1 || !stay.some((c, k) => netids(st[k], 'puppets')?.has(id)));
        }, stay);
        const ta = entityAudit(stay.map((c, k) => ({ tag: c.tag, slot: c.slot, state: takeover.states[k] })));
        const taken = copiedElsewhere.filter((id) => ta.owners[id]?.length === 1).length;
        const stillCopies = copiedElsewhere.filter((id) => !ta.owners[id] && stay.some((c, k) => netids(takeover.states[k], 'puppets')?.has(id)));
        await check('crowd', `${L.tag}'s entities taken over by those who stay (none left a copy of nobody's)`, takeover.ok && (copiedElsewhere.length === 0 || taken > 0),
          { owned: lOwned.length, copiedElsewhere: copiedElsewhere.length, takenOver: taken, stillCopies: stillCopies.slice(0, 20), duplicates: ta.duplicates });
        const again = await join(L);
        const kept = await until(L, 60000, (s) => s?.money === money && distance(s?.pos, spot) < 5);
        await check('crowd', `${L.tag} joins again: its money and its place`, again.ok && kept.ok, { money: kept.state?.money, pos: vec(kept.state?.pos), expected: { money, pos: spot } });
        L.slot = kept.state?.slot ?? again.state?.slot ?? L.slot;
        const relisted = await untilAll(60000, (st) => clients.every((c, i) => c === L || !!playerIn(st[i], L.name)));
        await check('crowd', `every other lists ${L.tag} again`, relisted.ok, {});
        // -- a world cheat on every player
        const w0 = await everyone();
        if (weatherOf(w0[0]) != null) {
          await A.cmd('cheat CATSANDDOGS');
          const changed = await until(A, 20000, (s) => JSON.stringify(weatherOf(s)) !== JSON.stringify(weatherOf(w0[0])));
          const same = await untilAll(30000, (st) => st.every((s) => JSON.stringify(weatherOf(s)) === JSON.stringify(weatherOf(changed.state))));
          await check('crowd', 'an admin\'s world cheat applied on every player', changed.ok && same.ok, Object.fromEntries(clients.map((c, i) => [c.tag, weatherOf(same.states[i])])));
          await A.cmd('cheat CATSANDDOGS');
          await untilAll(20000, (st) => st.every((s) => JSON.stringify(weatherOf(s)) === JSON.stringify(weatherOf(w0[0]))));
        } else await skip('crowd', 'an admin\'s world cheat applied on every player', 'the engine publishes no weather');
        // -- a garage: a car stored by C (or B), known by every player
        const G = C ?? B, stored = (s) => (s?.world?.garages ?? s?.garages ?? []).reduce((n, g) => n + (g?.record ?? 0), 0);
        const g0 = await everyone();
        await G.cmd(tpCommand(PLACES.garageOut));
        await until(G, 120000, (s) => distance(s?.pos, PLACES.garageOut) < 4);
        await G.cmd(`car ${o.car}`);
        const inCar = await until(G, 120000, (s) => !!s?.vehicle);
        if (!await check('crowd', `${G.tag} in a car of its own (garage)`, inCar.ok, { vehicle: inCar.state?.vehicle })) return;
        await G.cmd(tpCommand(PLACES.garageIn));
        await sleep(Math.min(15000, Math.max(0, left())));
        // (a scene loading in one page slows them all — one GPU process —: down to 0.1 frame a second, the exit key
        // pressed again while the player is still in)
        let outCar = { ok: false };
        for (let i = 0; i < 3 && !outCar.ok && left() > 120000; i++) { await G.cmd(`key ${o.exitKey}`); outCar = await until(G, 120000, (s) => !s?.vehicle); }
        if (!await check('crowd', `${G.tag} out of the car, in the hideout`, outCar.ok, { vehicle: outCar.state?.vehicle, pos: vec(outCar.state?.pos) })) return;
        await G.cmd(tpCommand(offset(PLACES.garageOut, -8)));
        const keptCar = await until(G, 240000, (s) => stored(s) > stored(g0[clients.indexOf(G)]));
        const known = await untilAll(60000, (st) => st.every((s, i) => stored(s) > stored(g0[i])));
        await check('crowd', `a car stored by ${G.tag} known by every player`, outCar.ok && keptCar.ok && known.ok,
          { before: g0.map(stored), after: known.states.map(stored) });
      },
      async freemode() {
        // (one page, no shared world: the game's free mode from its main menu, then the teleport's key (9), a place
        // chosen with the arrows and Enter, the player moved there)
        const [P] = clients;
        if (!await freeGame('freemode')) return;
        const p0 = vec((await P.read())?.freeMode?.pos);
        await P.press('Digit9');
        const open = await until(P, 60000, (s) => s?.teleportList === true);
        if (!await check('freemode', '9 opens the teleport\'s list', open.ok, { teleportList: open.state?.teleportList })) return;
        // (its list view: the map is the first one since the map view — V switches them)
        if (open.state?.teleportView !== 'list') { await P.cmd('key V'); await until(P, 20000, (s) => s?.teleportView === 'list'); }
        await P.cmd('key DOWN'); await sleep(3000); await P.cmd('key ENTER');
        const closed = await until(P, 60000, (s) => s?.teleportList === false);
        // (the list's second row: the safehouses' second, the Vercetti Estate — mmo_social.cpp's list)
        const estate = [-377.06, -545.43, 16.0];
        const moved = await until(P, 180000, (s) => distance(s?.freeMode?.pos, p0) > 20 && s?.teleporting === false);
        await check('freemode', 'a place chosen with the arrows and Enter: the player moved there', closed.ok && moved.ok && distance(moved.state?.freeMode?.pos, estate) < 6,
          { from: p0, to: vec(moved.state?.freeMode?.pos), expected: estate, dist: Math.round(distance(moved.state?.freeMode?.pos, estate) * 10) / 10 });
      },
      async freekeys() {
        // (one page, the free mode, out of the mansion: Orthros' windows on their keys, read by their place on the
        // keyboard — the engine's SDL scancodes —, one opening, the same closing, another taking its place)
        const [P] = clients;
        const win = (s) => s?.window ?? null;
        if (!await freeGame('freekeys')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        const t0 = Date.now();
        await P.press('Digit1', '&'); // (an AZERTY's 1)
        const garage = await until(P, 20000, (s) => win(s) === 'garage' && s?.paused === true);
        await check('freekeys', 'an AZERTY\'s 1 (Digit1, "&") opens the garage over the paused game', garage.ok, { window: win(garage.state), paused: garage.state?.paused });
        await P.press('Digit2');
        const dressing = await until(P, 20000, (s) => win(s) === 'dressing');
        await P.press('Digit2');
        const none = await until(P, 20000, (s) => win(s) === 'none' && s?.paused === false);
        await check('freekeys', '2: the dressing instead of the garage; 2 again closes it, the game going on', dressing.ok && none.ok,
          { dressing: win(dressing.state), after: win(none.state), paused: none.state?.paused });
        await P.press('Digit0');
        const help = await until(P, 20000, (s) => win(s) === 'help');
        if (help.ok) await photo('help');
        // (Tab is the game's alone: its default prevented — no focus moved on the page —, whatever has the focus; held, the
        // inventory over the game that goes on)
        const focus = () => P.page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName || null);
        const focused = await focus();
        await P.page.evaluate(() => { window.__tabs = []; window.addEventListener('keydown', (e) => { if (e.code === 'Tab') window.__tabs.push(e.defaultPrevented); }); });
        const map = (s) => invOf(s)?.map ?? null;
        const inventory = await openInventory(P, (s) => win(s) === 'inventory' && map(s)?.tiles === true && map(s)?.player?.[0] >= 0);
        await check('freekeys', '0 the help; Tab held: the inventory instead, the game not paused, its map with the player\'s arrow on it, the place named',
          help.ok && inventory.ok && inventory.state?.paused === false && !!map(inventory.state)?.zone, { help: help.ok, window: win(inventory.state), paused: inventory.state?.paused, map: map(inventory.state) });
        await photo('inventory-map');
        const shut = await closeInventory(P);
        const tabs = await P.page.evaluate(() => window.__tabs), after = await focus();
        await check('freekeys', 'Tab let go: gone; the page\'s focus never moved (its default prevented)',
          shut.ok && win(shut.state) === 'none' && tabs?.length >= 1 && tabs.every(Boolean) && after === focused, { window: win(shut.state), tabs, focus: [focused, after] });
        await P.press('Digit9');
        const teleport = await until(P, 20000, (s) => win(s) === 'teleport');
        await P.press('Digit3');
        const arsenal = await until(P, 20000, (s) => win(s) === 'arsenal');
        await P.cmd('key ESC');
        const closed = await until(P, 20000, (s) => win(s) === 'none');
        await check('freekeys', '9 the teleport, 3 the arsenal instead, Esc closes it', teleport.ok && arsenal.ok && closed.ok,
          { teleport: teleport.ok, arsenal: arsenal.ok, after: win(closed.state) });
        // (in the game's menus the keys are theirs: the pause menu, 1 pressed, no window)
        await P.cmd('menu');
        const menu = await until(P, 20000, (s) => s?.menuActive === true);
        await P.press('Digit1'); await sleep(1500);
        const inMenu = await P.read();
        await P.cmd('key ESC');
        const back = await until(P, 20000, (s) => s?.menuActive === false);
        await check('freekeys', 'in the pause menu 1 opens nothing', menu.ok && inMenu?.window === 'none' && back.ok, { menu: inMenu?.menuActive, window: inMenu?.window, back: back.ok });
        await P.cmd('cheat GARAGE'); await sleep(2000);
        const code = await P.read();
        await check('freekeys', 'GARAGE typed opens nothing (the codes gone); the game\'s Action on E, Tab the inventory\'s',
          win(code) === 'none' && code?.actionKeys?.[0] === 'E'.charCodeAt(0), { window: win(code), actionKeys: code?.actionKeys, seconds: Math.round((Date.now() - t0) / 1000) });
        const named = keyNames(code);
        await check('freekeys', 'the keys named as a US keyboard has them: W A S D, E, F, Q E', o.scenarios.includes('freelayout') || named === 'WASDEFQE', { keyNames: named });
      },
      async freelayout() {
        // (one page, the free mode, an AZERTY keyboard — the page's layout and its events —: the game's controls by the
        // keys' places, named as that keyboard has them; text by the characters typed)
        const [P] = clients;
        if (!await freeGame('freelayout')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        const t0 = Date.now();
        /** an AZERTY key, as its page's events are: its place, the character it types, its keyCode; keypress too (the
         * text: SDL's text events) unless `held`; released after `ms` */
        const az = (ch, ms = 150, held = false) => P.page.evaluate(([[code, keyCode], key, ms, held]) => new Promise((done) => {
          const send = (type, extra = {}) => window.dispatchEvent(new KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, ...extra }));
          send('keydown');
          if (!held) send('keypress', { keyCode: key.charCodeAt(0), charCode: key.charCodeAt(0), which: key.charCodeAt(0) });
          setTimeout(() => { send('keyup'); done(); }, ms);
        }), [AZERTY_KEYS[ch], ch, ms, held]);
        const typeAz = async (word) => { for (const ch of word) { await az(ch); await sleep(150); } };
        /** an AZERTY key held until `predicate` holds (at most `ms`: under a frame a second a step is a few frames), then released */
        const holdAz = async (ch, ms, predicate) => {
          const send = (type) => P.page.evaluate(([[code, keyCode], key, type]) => window.dispatchEvent(new KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true })), [AZERTY_KEYS[ch], ch, type]);
          await send('keydown'); const r = await until(P, ms, predicate); await send('keyup'); return r;
        };
        const pos = (s) => vec(s?.freeMode?.pos);
        /** the angle in degrees between two moves on the ground (from a to b, from c to d) */
        const angle = (a, b, c, d) => {
          const u = [b[0] - a[0], b[1] - a[1]], v = [d[0] - c[0], d[1] - c[1]];
          return Math.round(Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1)))) * 180 / Math.PI);
        };
        // -- the names
        const s0 = await until(P, 20000, (s) => !!keyNames(s) && !!pos(s));
        await check('freelayout', 'the keys named as the AZERTY has them: Z Q S D (walk), E (Action), F (vehicle), A E (look)', keyNames(s0.state) === 'ZQSDEFAE', { keyNames: keyNames(s0.state) });
        // -- Z forward, Q turns
        // (Q turns him to the camera's left: he goes another way than Z took him)
        const moving = await holdAz('z', 40000, (s) => distance(pos(s), pos(s0.state)) > 1);
        await sleep(3000); const s1 = await P.read();
        const turning = await holdAz('q', 40000, (s) => distance(pos(s), pos(s1)) > 1);
        const turned = moving.ok && turning.ok ? angle(pos(s0.state), pos(moving.state), pos(s1), pos(turning.state)) : null;
        await check('freelayout', 'Z (KeyW, "z") walks him forward, Q (KeyA, "q") turns him (another way)', moving.ok && turning.ok && turned > 45,
          { moved: Math.round(distance(pos(moving.state), pos(s0.state)) * 10) / 10, then: Math.round(distance(pos(turning.state), pos(s1)) * 10) / 10, turned });
        // -- GODMODE typed by the AZERTY's characters (its M: the Semicolon key)
        const god = (s) => s?.godmode?.on ?? null;
        const before = god(await P.read());
        await typeAz('godmode');
        const on = await until(P, 20000, (s) => god(s) === true);
        await check('freelayout', 'GODMODE typed on the AZERTY (g o d m o d e: its m the Semicolon key) is on', before === false && on.ok, { before, after: god(on.state) });
        // -- F boards a car, E and A look, F out, E the Action
        await P.cmd('garagespawn admiral'); await sleep(3000);
        let driving = { ok: false };
        for (let i = 0; i < 3 && !driving.ok; i++) { await az('f', 300, true); driving = await until(P, 20000, (s) => s?.swimPhys?.driving === true); }
        const look = async (ch, field) => (await holdAz(ch, 20000, (s) => s?.pad?.[field] === true)).ok;
        const right = driving.ok && await look('e', 'lookRight'), left = driving.ok && await look('a', 'lookLeft');
        await check('freelayout', 'F (KeyF) boards a car beside him; in it E (KeyE) looks right, A (KeyQ, "a") left', driving.ok && right && left, { driving: driving.ok, right, left });
        let off = { ok: false };
        for (let i = 0; i < 3 && !off.ok; i++) { await az('f', 300, true); off = await until(P, 20000, (s) => s?.swimPhys?.driving === false); }
        await until(P, 60000, (s) => s?.move?.pedState === 1); // (out of the car: walking — its controls back)
        const action = await look('e', 'action');
        await check('freelayout', 'F out of it; on foot E is the Action', off.ok && action, { out: off.ok, action });
        // -- the garage's search field: text by the characters typed
        await az('&', 150, true); // (Digit1: the garage)
        const g0 = await until(P, 60000, (s) => s?.garage?.open === true && s.garage.view === 'grid' && s.garage.search?.field?.[2] > 0);
        await az('f');
        const gf = await until(P, 20000, (s) => s?.garage?.search?.focused === true);
        await typeAz('sabre');
        const sabre = await until(P, 60000, (s) => s?.garage?.search?.text === 'sabre' && s.garage.search.results === 2);
        await check('freelayout', 'the garage\'s search: F gives it the focus, "sabre" typed on the AZERTY (its a: KeyQ) found',
          g0.ok && gf.ok && sabre.ok, { open: g0.ok, focused: gf.ok, search: sabre.state?.garage?.search ?? null });
        await P.cmd('key ESC'); await until(P, 20000, (s) => s?.garage?.search?.text === '');
        await P.cmd('key ESC'); const shut = await until(P, 20000, (s) => s?.garage?.open === false);
        // -- a US keyboard's events (Playwright's): W forward, GODMODE typed: off again
        const s2 = await P.read();
        await P.page.keyboard.down('KeyW'); const usMoving = await until(P, 40000, (s) => distance(pos(s), pos(s2)) > 1); await P.page.keyboard.up('KeyW');
        await P.page.keyboard.type('godmode', { delay: 150 });
        const usOff = await until(P, 20000, (s) => god(s) === false);
        await check('freelayout', 'a US keyboard\'s events: W walks him, GODMODE typed turns it off', shut.ok && usMoving.ok && usOff.ok,
          { closed: shut.ok, moved: Math.round(distance(pos(usMoving.state), pos(s2)) * 10) / 10, godmode: god(usOff.state), seconds: Math.round((Date.now() - t0) / 1000) });
        // -- the keyboard's controls page, its keys named as the AZERTY has them (photographed)
        // (the menus drawn — light — even with --discard: their pages at their speed, the photograph not black)
        const menuOf = (s) => s?.speedometer?.menu ?? null;
        await P.page.evaluate(() => window.__setDiscard?.(false));
        // (as the speedometer's check: an entry found by the names the engine publishes, a key the menu let pass sent again)
        async function select(page, entry, key) {
          for (let i = 0; i < 10; i++) {
            const m = menuOf((await until(P, 15000, (s) => menuOf(s)?.[0] === page)).state);
            if (m?.[1] === entry) return true;
            await P.cmd(`key ${key}`);
            await until(P, 20000, (s) => menuOf(s)?.[1] !== m?.[1]);
          }
          return false;
        }
        /** Enter until the page `from` is left (the first key after a page's change can be lost) */
        async function enter(from) {
          for (let i = 0; i < 4; i++) { await P.cmd('key ENTER'); if ((await until(P, 15000, (s) => !!menuOf(s)?.[0] && menuOf(s)[0] !== from)).ok) return true; }
          return false;
        }
        let opened = { ok: false };
        for (let i = 0; i < 3 && !opened.ok; i++) { await P.cmd('menu'); opened = await until(P, 90000, (s) => menuOf(s)?.[0] === 'FET_PAU'); }
        const reached = opened.ok && await select('FET_PAU', 'FET_OPT', 'UP') && await enter('FET_PAU') && await select('FET_OPT', 'FEO_CON', 'DOWN') &&
          await enter('FET_OPT') && await select('FET_CTL', 'FEC_RED', 'DOWN') && await enter('FET_CTL');
        // (Vice Extended's menus: a page of two first — on foot, vehicles —, its first one entered: the list of keys)
        let shown = await P.read();
        if (reached && menuOf(shown)?.[1]) { await enter(menuOf(shown)[0]); shown = await P.read(); }
        const page = { ok: reached && !menuOf(shown)?.[1], state: shown };
        await sleep(3000); await photo('freelayout-controls');
        await check('freelayout', 'the keyboard\'s controls page (photographed)', page.ok, { menu: menuOf(page.state) });
        for (let i = 0; i < 6 && (await P.read())?.menuActive; i++) { await P.cmd('key ESC'); await sleep(1500); }
      },
      async freeteleport() {
        // (one page, the free mode: the teleport's map first — mmo_social.cpp's places in its list's order, a marker
        // each —, then its list, V switching them; the game paused under both)
        const [P] = clients;
        if (!await freeGame('freeteleport')) return;
        const tp = (s) => s?.teleportMap ?? null;
        /** 9 pressed until the list is open (refused while the game holds the player: the free mode's start) */
        async function openTeleport(ready) {
          let r = { ok: false };
          for (let i = 0; i < 6 && !r.ok; i++) {
            if ((await P.read())?.teleportList !== true) await P.press('Digit9');
            r = await until(P, 15000, (s) => s?.teleportList === true && ready(s));
          }
          return r;
        }
        const open = await openTeleport((s) => s.teleportView === 'map' && tp(s)?.tiles === true && tp(s)?.markers?.length === 17);
        if (!await check('freeteleport', '9 opens the map, a marker on each place, over the paused game', open.ok && open.state?.paused === true,
          { view: open.state?.teleportView, map: tp(open.state), paused: open.state?.paused })) return;
        await photo('freeteleport-map');
        // (the safehouses' third — row and marker 2 —, then their second, the Vercetti Estate)
        const vicePoint = [428.4, 609.1, 12.0], estate = [-377.06, -545.43, 16.0];
        await mouseOn(P, tp(open.state), tp(open.state).markers[2]);
        const hovered = await until(P, 20000, (s) => tp(s)?.selected === 2);
        await check('freeteleport', 'the mouse over a marker selects it', hovered.ok, { selected: tp(hovered.state)?.selected });
        await photo('freeteleport-hover');
        // (two notches of the wheel there: zoomed towards the mouse; then the left button held on the map away from the
        // markers and moved towards the screen's middle: the map follows — the markers with it —, let go once it did)
        const whole = tp(open.state).whole;
        await P.page.mouse.wheel(0, -100); await sleep(300); await P.page.mouse.wheel(0, -100);
        const zoomed = await until(P, 20000, (s) => tp(s)?.size > whole * 1.3 && tp(s)?.markers?.length === 17);
        await check('freeteleport', 'the wheel zooms the map towards the mouse', zoomed.ok, { size: tp(zoomed.state)?.size, whole, centre: tp(zoomed.state)?.centre });
        if (zoomed.ok) await photo('freeteleport-zoom');
        if (zoomed.ok) {
          const z = tp(zoomed.state), mid = (m) => [(m[0] + m[2]) / 2, (m[1] + m[3]) / 2], [w, h] = z.screen;
          let from = null;
          for (let y = h * 0.3; y <= h * 0.7 && !from; y += 20) for (let x = w * 0.3; x <= w * 0.7 && !from; x += 20) {
            if (z.markers.every((m) => Math.hypot(mid(m)[0] - x, mid(m)[1] - y) > 50) && Math.hypot(z.player[0] - x, z.player[1] - y) > 50) from = [x, y];
          }
          if (!from) throw new Error('no place on the map away from the markers to drag it from');
          const box = await P.page.locator('#canvas').boundingBox(), px = (p) => [box.x + p[0] * box.width / w, box.y + p[1] * box.height / h];
          const [dx, dy] = [Math.sign(w / 2 - mid(z.markers[2])[0]) * 80, Math.sign(h / 2 - mid(z.markers[2])[1]) * 50];
          await P.page.mouse.move(...px(from)); await sleep(300); await P.page.mouse.down();
          await P.page.mouse.move(...px([from[0] + dx, from[1] + dy]), { steps: 4 });
          const dragged = await until(P, 20000, (s) => Math.hypot(mid(tp(s)?.markers?.[2] ?? [0, 0, 0, 0])[0] - mid(z.markers[2])[0], mid(tp(s)?.markers?.[2] ?? [0, 0, 0, 0])[1] - mid(z.markers[2])[1]) > 20);
          await P.page.mouse.up();
          await check('freeteleport', 'the map dragged with the left button held', dragged.ok && dragged.state?.teleportList === true,
            { from, by: [dx, dy], centre: [z.centre, tp(dragged.state)?.centre], marker: [z.markers[2], tp(dragged.state)?.markers?.[2]] });
          await until(P, 10000, (s) => tp(s)?.dragging === false);
          await mouseOn(P, tp(dragged.state ?? zoomed.state), tp((await P.read()) ?? zoomed.state).markers[2]);
          await until(P, 20000, (s) => tp(s)?.selected === 2);
        }
        await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
        const moved = await until(P, 180000, (s) => s?.teleportList === false && s?.teleporting === false && distance(s?.freeMode?.pos, vicePoint) < 6);
        if (!await check('freeteleport', 'its click moves the player there', moved.ok,
          { to: vec(moved.state?.freeMode?.pos), expected: vicePoint, list: moved.state?.teleportList })) return;
        // (the keys: Tab on the map, V to the list with that row, Down and Enter)
        const again = await openTeleport((s) => s.teleportView === 'map' && tp(s)?.markers?.length === 17);
        if (!await check('freeteleport', 'opened again: the map', again.ok, { view: again.state?.teleportView })) return;
        await P.cmd('key TAB');
        const tabbed = await until(P, 20000, (s) => tp(s)?.selected === 0);
        await P.cmd('key V');
        const list = await until(P, 20000, (s) => s?.teleportView === 'list' && s?.teleportList === true && s?.teleportRow === 0);
        await P.cmd('key DOWN');
        const down = await until(P, 20000, (s) => s?.teleportRow === 1);
        await photo('freeteleport-list');
        await P.cmd('key ENTER');
        const moved2 = await until(P, 180000, (s) => s?.teleportList === false && s?.teleporting === false && distance(s?.freeMode?.pos, estate) < 6);
        await check('freeteleport', 'Tab on the map, V: the list on that row, Down and Enter: the player moved to the next', tabbed.ok && list.ok && down.ok && moved2.ok,
          { tabbed: tp(tabbed.state)?.selected, view: list.state?.teleportView, row: down.state?.teleportRow, to: vec(moved2.state?.freeMode?.pos), expected: estate });
        const kept = await openTeleport((s) => s.teleportView === 'list');
        await P.cmd('key ESC');
        const closed = await until(P, 20000, (s) => s?.teleportList === false);
        await check('freeteleport', 'opened again: the list (the view kept), Esc closes it', kept.ok && closed.ok, { view: kept.state?.teleportView, open: closed.state?.teleportList });
      },
      async vehicles() {
        // (the garage is everyone's — without --admins both players are ordinary ones —, the shared world goes on under
        // it; it opens on its grid of cards; a tab clicked shows its kind's, the mouse over a card selects it — C acts on
        // it —, its click makes it — as soon as its model is loaded —; the vehicle is replicated as any other)
        for (const c of [A, B]) await c.cmd('teleport 0'); // (the teleport list, everyone's: both at its first place)
        await untilBoth(60000, (a, b) => distance(a?.pos, b?.pos) < 10 && a?.teleporting === false && b?.teleporting === false);
        await B.page.mouse.move(4, 4); // (over no card: its pictures photographed as made)
        await B.press('Digit1');
        const open = await until(B, 30000, (s) => garageOf(s)?.open === true && garageOf(s)?.tabs?.[BIKES]?.[2] > 0);
        if (!await check('vehicles', `1 opens the garage's grid (${B.admin ? 'an admin' : 'an ordinary player'}), the world not paused`,
          open.ok && open.state?.paused === false && garageOf(open.state).view === 'grid', { admin: B.admin, paused: open.state?.paused, view: garageOf(open.state)?.view })) return;
        await picturesPhoto(B, garageOf, 'garage-before-hover');
        // (the motorbikes' tab clicked, then the mouse over the Freeway's card, from where they were last drawn)
        await mouseOn(B, garageOf(open.state), garageOf(open.state).tabs[BIKES]);
        await B.page.mouse.down(); await sleep(200); await B.page.mouse.up();
        const bikes = await until(B, 30000, (s) => garageOf(s)?.tab === BIKES && cardOf(s, 'freeway'));
        if (!await check('vehicles', 'the motorbikes\' tab clicked shows their cards', bikes.ok,
          { tab: garageOf(bikes.state)?.tab, cards: (garageOf(bikes.state)?.cards ?? []).map((c) => c[0]) })) return;
        const gb = garageOf(bikes.state), bike = [cardOf(bikes.state, 'freeway'), ...gb.cards].find((c) => c && c[0] !== gb.selected);
        const lit = await hoverLit(B, garageOf, bike, (a, b) => b?.preview === 'none' && b?.cached === a?.cached);
        await check('vehicles', `the mouse over a card (${bike?.[0]}) selects it, lit and framed; its picture still, no model asked`, lit.ok, lit.detail);
        // (C: the next colours of the card under the mouse, its picture made again)
        const c0 = garageOf(await B.read());
        await B.cmd('key C');
        const painted = await until(B, 60000, (s) => garageOf(s)?.selected === bike?.[0] && String(garageOf(s)?.colours) !== String(c0?.colours) &&
          garageOf(s)?.pictures?.made > c0?.pictures?.made && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
        await check('vehicles', `C on the card under the mouse (${bike?.[0]}): its next colours, its picture made again`, painted.ok,
          { selected: garageOf(painted.state)?.selected, colours: [c0?.colours, garageOf(painted.state)?.colours], made: [c0?.pictures?.made, garageOf(painted.state)?.pictures?.made] });
        // (clicked where it is now: C shows it whole, the grid may have glided under the mouse)
        const there = cardOf(painted.state ?? await B.read(), bike?.[0]);
        if (there) await mouseOn(B, garageOf(painted.state ?? await B.read()), there.slice(1));
        await B.page.mouse.down(); await sleep(200); await B.page.mouse.up();
        const made = await until(B, 60000, (s) => garageOf(s)?.open === false && garageOf(s)?.last?.model === bike?.[0] && garageOf(s)?.last?.ok === true && garageOf(s)?.last?.here > 0);
        if (!await check('vehicles', 'its click makes it next to B', made.ok && distance(garageOf(made.state)?.last?.pos, made.state?.pos) < 12,
          { last: garageOf(made.state)?.last, pos: vec(made.state?.pos) })) return;
        const { index, pos } = garageOf(made.state).last;
        const seen = await until(A, 60000, (s) => (s?.near ?? []).some((e) => e.m === index && e.copy === true && distance(e.p, pos) < 8));
        await check('vehicles', 'A sees it there (a copy)', seen.ok, { index, pos });
      },
      async scroll() {
        // (the cards' grids scrolled to the pixel, every grid's — orthros_cards.cpp —, checked on the dressing's, the
        // longest: B, an ordinary player, the shared world going on under it)
        const scrollOf = (s) => dressOf(s)?.scroll ?? null, near = (a, b, d = 1.5) => Math.abs(a - b) <= d;
        const settled = (s) => !!scrollOf(s) && scrollOf(s).at === scrollOf(s).target;
        for (const c of [A, B]) await c.cmd('teleport 0');
        await untilBoth(60000, (a, b) => distance(a?.pos, b?.pos) < 10 && a?.teleporting === false && b?.teleporting === false);
        await B.page.mouse.move(4, 4);
        await B.press('Digit2');
        const open = await until(B, 30000, (s) => dressOf(s)?.open === true && scrollOf(s)?.max > 0 && dressOf(s)?.cards?.length > 0);
        if (!await check('scroll', '2 opens the dressing, its lines taller than its area: the scroll published (pixels)', open.ok, { scroll: scrollOf(open.state) })) return;
        await B.cmd('dressingpick player'); // (the list's start)
        const top = await until(B, 20000, (s) => dressOf(s)?.selected === 'player' && settled(s) && scrollOf(s).target === 0);
        const area = scrollOf(top.state ?? open.state).area, g0 = dressOf(top.state ?? open.state);
        const box = await B.page.locator('#canvas').boundingBox(), sx = box.width / g0.screen[0], sy = box.height / g0.screen[1];
        const at = (x, y) => B.page.mouse.move(box.x + x * sx, box.y + y * sy);
        // -- a notch of the wheel, the glide held at 1.5 s (followed at the test machine's few frames a second)
        await B.cmd('cardsease 1500');
        await until(B, 10000, (s) => scrollOf(s)?.ease === 1500);
        // (the mouse at the area's middle, over the first column's cards — it selects the card under it —, then the
        // selection taken back to the first card: the glide's own selection seen after the notch)
        const mx = g0.cards?.[0] ? (g0.cards[0][1] + g0.cards[0][3]) / 2 : g0.screen[0] * 0.5, my = (area[0] + area[1]) / 2;
        await at(mx, my); await sleep(500);
        await B.cmd('dressingpick player');
        await until(B, 10000, (s) => dressOf(s)?.selected === 'player');
        const at0 = scrollOf(await B.read()).at;
        await B.page.mouse.wheel(0, 100);
        const samples = [];
        for (const end = Date.now() + 30000; Date.now() < end;) {
          const s = scrollOf(await B.read());
          if (!samples.length || s.stamp !== samples.at(-1).stamp) samples.push({ at: s.at, target: s.target, stamp: s.stamp });
          if (s.target > at0 && s.at === s.target) break;
          await sleep(150);
        }
        const last = samples.at(-1), notch = last.target - at0, gliding = samples.filter((x) => x.target === last.target);
        const between = gliding.filter((x) => x.at > at0 + 0.5 && x.at < last.target - 0.5);
        const monotonic = gliding.every((x, i) => i === 0 || x.at >= gliding[i - 1].at - 0.01);
        // (in real time, whatever the frames: from one state published while it glides to the next, the way left shrinks
        // by exp(-dt / 1500 ms), dt the engine's own clock between the two — the glide's last steps)
        const pairs = [];
        for (let i = 1; i < gliding.length; i++) {
          const a = gliding[i - 1], b = gliding[i], T = last.target;
          if (b.at >= T - 0.01 || T - a.at < 1) continue;
          pairs.push({ dt: Math.round(b.stamp - a.stamp), left: +((T - b.at) / (T - a.at)).toFixed(3), expected: +Math.exp(-(b.stamp - a.stamp) / 1500).toFixed(3) });
        }
        await check('scroll', 'a notch of the wheel: its target at once, glided to smoothly in real time (the way left shrinking by exp(-dt / 1.5 s))',
          notch > 20 && last.at === last.target && monotonic && between.length >= 2 && pairs.length >= 1 && pairs.every((p) => Math.abs(p.left - p.expected) < 0.03),
          { notchPx: notch, intermediate: between.map((x) => x.at), pairs });
        // -- the grid glided under the still mouse: the card now under it selected (the first card's no more)
        await sleep(600);
        const gw = dressOf(await B.read());
        const under = (gw?.cards ?? []).find((c) => mx >= c[1] && mx <= c[3] && my >= c[2] && my <= c[4]);
        if (under && under[0] !== 'player')
          await check('scroll', `the grid glided under the still mouse: the card now under it (${under[0]}) selected`, gw.selected === under[0], { selected: gw.selected, under: under[0] });
        else await skip('scroll', 'the card the grid glided to under the mouse selected', under ? 'the first card under the mouse' : 'the mouse between two lines');
        // -- notches add up: two more at once, from the target (not from where the glide is)
        const before = scrollOf(await B.read()).target;
        await B.page.mouse.wheel(0, 100); await B.page.mouse.wheel(0, 100);
        const two = await until(B, 8000, (s) => scrollOf(s)?.target >= before + 2 * notch - 1.5);
        await check('scroll', 'two notches at once add up: the target two notches further', two.ok && near(scrollOf(two.state).target, before + 2 * notch),
          { before, after: scrollOf(two.state)?.target, notch });
        await B.cmd('cardsease off');
        await until(B, 15000, (s) => scrollOf(s)?.ease === 70 && settled(s));
        // -- the scrollbar's thumb dragged: the grid follows the mouse continuously, and stays where it was let go
        const s1 = scrollOf(await B.read()), thumbX = (s1.bar[0] + s1.bar[2]) / 2, thumbY = (s1.thumb[0] + s1.thumb[1]) / 2;
        await at(thumbX, thumbY); await sleep(300);
        await B.page.mouse.down();
        await until(B, 15000, (s) => scrollOf(s)?.dragging === true);
        const drag = [];
        for (let k = 1; k <= 4; k++) {
          const was = drag.length ? drag.at(-1).at : s1.at;
          await at(thumbX, thumbY + k * 12);
          const r = await until(B, 15000, (s) => scrollOf(s)?.at > was + 1);
          drag.push({ at: scrollOf(r.state)?.at, dragging: scrollOf(r.state)?.dragging });
        }
        await B.page.mouse.up();
        const up = await until(B, 15000, (s) => scrollOf(s)?.dragging === false);
        const released = scrollOf(up.state ?? await B.read());
        await check('scroll', 'the scrollbar\'s thumb dragged: the grid follows the mouse continuously, then stays',
          drag.every((x, i) => x.dragging && x.at > (i ? drag[i - 1].at : s1.at)) && released.dragging === false && near(released.at, drag.at(-1).at, 2),
          { from: s1.at, drag, released: released.at });
        // -- End, then Home: glided to the ends, the selected card shown whole
        await B.cmd('key END');
        const end = await until(B, 15000, (s) => scrollOf(s)?.target === scrollOf(s)?.max && settled(s) && !!dressOf(s)?.placeOf);
        const full = (g) => Math.max(...(g?.cards ?? []).map((c) => c[4] - c[2]));
        const pe = dressOf(end.state)?.place ?? [0, 0, 0, 0];
        await check('scroll', 'End: glided to the end, the last card selected and shown whole',
          end.ok && near(pe[3] - pe[1], full(dressOf(end.state)), 1) && pe[3] <= area[1] + 0.5,
          { scroll: scrollOf(end.state), selected: dressOf(end.state)?.selected, place: pe });
        await B.cmd('key HOME');
        const home = await until(B, 15000, (s) => scrollOf(s)?.target === 0 && settled(s) && dressOf(s)?.selected === 'player');
        await check('scroll', 'Home: glided back to the start, the first card selected', home.ok, { scroll: scrollOf(home.state), selected: dressOf(home.state)?.selected });
        // -- half way: lines cut at both edges, photographed; a card cut at an edge hovered, then clicked
        await at(g0.screen[0] * 0.5, (area[0] + area[1]) / 2); await sleep(300);
        const steps = Math.max(1, Math.round(scrollOf(home.state ?? await B.read()).max / 2 / notch));
        for (let k = 0; k < steps; k++) await B.page.mouse.wheel(0, 100);
        let half = null, cutTop = [], cutBottom = [];
        for (let tries = 0; tries < 5; tries++) {
          // (settled, and still so a second later: every notch sent read)
          let r = await until(B, 15000, (s) => settled(s) && scrollOf(s).at > 0);
          for (let k = 0; k < 10 && r.ok; k++) {
            await sleep(1200);
            const again = await B.read();
            if (settled(again) && scrollOf(again).at === scrollOf(r.state).at) break;
            r = await until(B, 15000, (s) => settled(s) && scrollOf(s).at > 0);
          }
          half = r.state; const g = dressOf(half), f = full(g);
          cutTop = (g?.cards ?? []).filter((c) => near(c[2], area[0], 0.6) && c[4] - c[2] < f - 1);
          cutBottom = (g?.cards ?? []).filter((c) => near(c[4], area[1], 0.6) && c[4] - c[2] < f - 1);
          if (cutTop.length && cutBottom.length) break;
          await B.page.mouse.wheel(0, 100);
        }
        await check('scroll', 'half way: lines cut at the area\'s top and bottom edges, their cards\' places the parts shown',
          cutTop.length > 0 && cutBottom.length > 0, { scroll: scrollOf(half), cutTop: cutTop.map((c) => c[0]), cutBottom: cutBottom.map((c) => c[0]) });
        await sleep(800); await photo('cards-scroll-half-way');
        const g = dressOf(half), f = full(g);
        const pick = [...cutBottom, ...cutTop].find((c) => c[4] - c[2] >= f * 0.25 && c[0] !== g.worn && c[0] !== g.selected);
        if (!pick) return skip('scroll', 'a cut card hovered then clicked', 'no cut card a quarter shown');
        const lit = await hoverLit(B, dressOf, pick);
        await check('scroll', `the mouse over a card cut at an edge (${pick[0]}, ${Math.round((pick[4] - pick[2]) / f * 100)} % shown) selects it, lit and framed`, lit.ok,
          { ...lit.detail, card: pick });
        // (the mouse over a card's hidden part — above the area, a line cut at its top —: nothing selected there)
        const hidden = (dressOf(await B.read())?.cards ?? []).find((c) => near(c[2], area[0], 0.6) && c[4] - c[2] < f - 1 && c[0] !== pick[0]);
        if (hidden) {
          const s0 = scrollOf(await B.read()).stamp;
          await at((hidden[1] + hidden[3]) / 2, area[0] - 3);
          const seen = await until(B, 15000, (s) => scrollOf(s)?.stamp > s0 + 1000);
          await check('scroll', `the mouse over a cut card's hidden part (${hidden[0]}, above the area) selects nothing`, seen.ok && dressOf(seen.state)?.selected === pick[0],
            { selected: dressOf(seen.state)?.selected, card: hidden });
        } else await skip('scroll', 'the mouse over a cut card\'s hidden part selects nothing', 'no card cut at the top');
        // (the click on its middle where it is now: a notch of the wheel read late — a frame a second here — may have
        // moved the grid since it was picked)
        const now = (dressOf(await B.read())?.cards ?? []).find((c) => c[0] === pick[0]);
        if (!now) return skip('scroll', 'its click: that skin worn', 'the card scrolled away');
        await mouseOn(B, g, now.slice(1));
        await B.page.mouse.down(); await sleep(200); await B.page.mouse.up();
        const worn = await until(B, 30000, (s) => dressOf(s)?.open === false && dressOf(s)?.last?.ok === true && dressOf(s)?.worn?.toLowerCase() === pick[0].toLowerCase());
        await check('scroll', 'its click: that skin worn (the card clicked the one under the mouse)', worn.ok, { last: dressOf(worn.state)?.last, worn: dressOf(worn.state)?.worn });
      },
      async dressing() {
        // (the dressing is everyone's — without --admins both players are ordinary ones —, the shared world goes on under
        // it; its grid opens on every skin; the "Women" button shows the women's, their pictures made; the mouse over a
        // card selects it, still, its click dresses B in it — the character's skin, told to the others: A sees B wear it)
        const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
        for (const c of [A, B]) await c.cmd('teleport 0');
        await untilBoth(60000, (a, b) => distance(a?.pos, b?.pos) < 10 && a?.teleporting === false && b?.teleporting === false);
        await B.page.mouse.move(4, 4); // (over no card: the pictures photographed as made, before any hover)
        await B.press('Digit2');
        const open = await until(B, 30000, (s) => dressOf(s)?.open === true && dressOf(s)?.choices?.[0]?.[2]?.[2] > 0 && dressOf(s)?.cards?.length > 0);
        if (!await check('dressing', `2 opens the grid of every skin (${B.admin ? 'an admin' : 'an ordinary player'}), the world not paused`,
          open.ok && open.state?.paused === false && dressOf(open.state).count === dressOf(open.state).total,
          { admin: B.admin, paused: open.state?.paused, count: dressOf(open.state)?.count, total: dressOf(open.state)?.total })) return;
        // (the first cards' pictures — Tommy's outfits, the story's characters: the grid at the list's start —,
        // photographed before any hover: the pictures as made, the faces' check by eye)
        await B.cmd('dressingpick player'); // (the list's start, whatever B wears: Tommy's outfits, the story's characters)
        await until(B, 20000, (s) => dressOf(s)?.selected === 'player');
        const first = await picturesPhoto(B, dressOf, 'dressing-all-before-hover');
        await check('dressing', 'the first cards\' pictures made, before any hover', first.ok, { pictures: dressOf(first.state)?.pictures });
        // (the choice's third button, Women, clicked where it was last drawn)
        await mouseOn(B, dressOf(open.state), dressOf(open.state).choices[0][2]);
        await B.page.mouse.down(); await sleep(200); await B.page.mouse.up();
        const women = await until(B, 20000, (s) => dressOf(s)?.choice?.[0] === 2 && dressOf(s)?.cards?.length > 1);
        if (!await check('dressing', 'the "Women" button shows the women\'s skins only', women.ok && dressOf(women.state).count < dressOf(women.state).total,
          { choice: dressOf(women.state)?.choice, count: dressOf(women.state)?.count, cards: (dressOf(women.state)?.cards ?? []).map((c) => c[0]) })) return;
        const pictured = await until(B, 60000, (s) => dressOf(s)?.choice?.[0] === 2 && dressOf(s)?.pictures?.shown > 0 && dressOf(s).pictures.shownReady === dressOf(s).pictures.shown);
        await check('dressing', 'the pictures of the cards shown made', pictured.ok, { pictures: dressOf(pictured.state)?.pictures, seconds: Math.round((Date.now() - started) / 1000) });
        await photo('dressing-women');
        const g = dressOf(pictured.state ?? women.state), pick = g.cards.slice(1).find((c) => !same(c[0], g.worn) && !same(c[0], g.selected)) ?? g.cards[0];
        const lit = await hoverLit(B, dressOf, pick);
        await check('dressing', `the mouse over a card (${pick[0]}) selects it, lit and framed; its picture still, no picture made`, lit.ok, lit.detail);
        await photo('dressing-hover');
        await B.page.mouse.down(); await sleep(200); await B.page.mouse.up();
        const worn = await until(B, 30000, (s) => dressOf(s)?.open === false && dressOf(s)?.last?.ok === true && same(dressOf(s)?.worn, pick[0]) && same(s?.me?.skin, pick[0]));
        if (!await check('dressing', 'its click dresses B in it: the character\'s skin', worn.ok,
          { last: dressOf(worn.state)?.last, worn: dressOf(worn.state)?.worn, character: worn.state?.me?.skin })) return;
        const seen = await until(A, 30000, (s) => (s?.players ?? []).some((p) => p.name === B.name && same(p.skin, pick[0]) && p.puppet === true));
        await check('dressing', 'A sees B wear it', seen.ok, { players: (seen.state?.players ?? []).map((p) => ({ name: p.name, skin: p.skin, puppet: p.puppet, model: p.model, special: p.special })) });
        await photo('dressing-worn');
      },
      async freedressing() {
        // (one page, the free mode, out of the Vercetti mansion: 2 opens the dressing's grid over the paused game; the
        // city's people's tab clicked, a pedestrian's card clicked: the player wears it; saved, the page reloaded,
        // "Continue": the saved game has the player in it — the game itself put its own model back)
        const [P] = clients;
        const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
        if (!await freeGame('freedressing')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        await P.press('Digit2');
        const open = await until(P, 30000, (s) => dressOf(s)?.open === true && dressOf(s)?.tabs?.[6]?.[2] > 0 && dressOf(s)?.pictures?.shown > 0);
        if (!await check('freedressing', '2 opens the dressing\'s grid over the paused game', open.ok && open.state?.paused === true,
          { paused: open.state?.paused, count: dressOf(open.state)?.count })) return;
        await mouseOn(P, dressOf(open.state), dressOf(open.state).tabs[6]); // (the city's people: pedestrians of the game's own list)
        await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
        const people = await until(P, 60000, (s) => dressOf(s)?.tab === 6 && dressOf(s)?.pictures?.shown > 0 && dressOf(s).pictures.shownReady === dressOf(s).pictures.shown);
        await check('freedressing', 'the people\'s tab: its cards\' pictures made, the game paused', people.ok && people.state?.paused === true,
          { tab: dressOf(people.state)?.tab, pictures: dressOf(people.state)?.pictures });
        await photo('freedressing-people');
        const g = dressOf(people.state ?? open.state), pick = (g.cards ?? []).slice(2).find((c) => !same(c[0], g.worn)) ?? g.cards?.[0];
        if (!pick) return;
        await mouseOn(P, g, pick.slice(1));
        await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
        const worn = await until(P, 30000, (s) => dressOf(s)?.open === false && dressOf(s)?.last?.ok === true && same(dressOf(s)?.worn, pick[0]));
        if (!await check('freedressing', `a card's click: the player wears it (${pick[0]}), the game going on`, worn.ok && worn.state?.paused === false,
          { last: dressOf(worn.state)?.last, worn: dressOf(worn.state)?.worn, paused: worn.state?.paused })) return;
        // -- saved in the first slot (a test command: as the pause menu's "Save Game" — the menus' own driving is
        // freesaves' check), the page reloaded, "Continue"
        const file = /^userfiles\/GTAVCfree\d+\.b$/;
        const earlier = await savedFiles(P, file);
        await P.cmd('dressingsave 1');
        let savedFile = null;
        for (const end = Date.now() + 30000; !savedFile && Date.now() < end;) {
          await sleep(200); const now = await savedFiles(P, file);
          savedFile = Object.keys(now.kept).find((f) => now.kept[f] && now.kept[f] !== earlier.kept[f] && now.kept[f] === now.engine[f]) ?? null;
        }
        if (!await check('freedressing', 'the game saved, kept in the browser', !!savedFile, { file: savedFile })) return;
        if (!(await reload(P)).ok || !await mainMenuRow('freedressing', 'ORT_CON', '"Continue"')) return; // (that save)
        const resumed = await until(P, 180000, (s) => !!vec(s?.freeMode?.pos) && s?.menuActive === false && !!dressOf(s)?.worn);
        await check('freedressing', '"Continue": the saved game has the player in that skin', resumed.ok && same(dressOf(resumed.state)?.worn, pick[0]),
          { worn: dressOf(resumed.state)?.worn, expected: pick[0] });
      },
      async inventory() {
        // (the inventory is everyone's — Tab, the shared world going on under it —; a weapon dropped is a pickup of the
        // shared world's, as a dead ped's: seen by the others, the first one on it takes it — its maker's pickup gone)
        if (!o.admins) return skip('inventory', 'a weapon dropped, taken by B', 'needs --admins (the weapon and tp test commands)');
        for (const c of [A, B]) await c.cmd('teleport 0');
        await untilBoth(60000, (a, b) => distance(a?.pos, b?.pos) < 10 && a?.teleporting === false && b?.teleporting === false);
        await A.cmd('weapon 26 120'); await A.cmd('weapon 17 34');
        const armed = await until(A, 30000, (s) => carried(s, 26) > 0 && carried(s, 17) > 0);
        if (!await check('inventory', 'A armed (M4, pistol)', armed.ok, { weapons: armed.state?.weapons })) return;
        const b0 = carried(await B.read(), 26);
        // (the teleport over: it holds the player too)
        const open = await openInventory(A, (s) => !!invCard(s, 17) && !!invCard(s, 26) && invOf(s).controls === 0);
        if (!await check('inventory', 'Tab held shows the inventory, the world going on, the player\'s controls his: a row for each weapon', open.ok && open.state?.paused === false && invOf(open.state)?.controls === 0,
          { paused: open.state?.paused, controls: invOf(open.state)?.controls, weapons: (invOf(open.state)?.weapons ?? []).map((c) => c[1]) })) return;
        const rounds = invCard(open.state, 26)[2]; // (the M4's rounds: the account's own before the command's too)
        await A.cmd('weapon 26 1'); // (in hand: the last weapon given)
        await until(A, 20000, (s) => s?.weapon === 26 || s?.weapon?.id === 26 || invOf(s)?.inHand === invCard(s, 26)?.[0]);
        await A.cmd('key J');
        const dropped = await until(A, 30000, (s) => carried(s, 26) === 0 && invOf(s)?.last?.weapon === 26 && invOf(s)?.last?.pickup === 'live');
        const at = invOf(dropped.state)?.last?.pos, away = at && dropped.state?.pos ? Math.hypot(at[0] - dropped.state.pos[0], at[1] - dropped.state.pos[1]) : -1;
        if (!await check('inventory', 'J: the M4 in hand out of A\'s weapons, on the ground in front of A with its rounds',
          dropped.ok && invOf(dropped.state).last.ammo === rounds + 1 && away > 1.3 && away < 3, { last: invOf(dropped.state)?.last, rounds, pos: vec(dropped.state?.pos), away })) return;
        const seen = await until(B, 30000, (s) => (s?.combat?.pickups ?? []).some((p) => distance(p, at) < 1));
        await check('inventory', 'B sees it (the shared world\'s pickup)', seen.ok, { pickups: seen.state?.combat?.pickups ?? null });
        await closeInventory(A);
        await B.cmd(tpCommand(offset(at, 0.3, 0, 0.3)));
        const taken = await until(B, 30000, (s) => carried(s, 26) === b0 + rounds + 1);
        const gone = await until(A, 20000, (s) => invOf(s)?.last?.pickup === 'gone' && invOf(s)?.open === false);
        await check('inventory', 'B on it takes the M4 and its rounds, A\'s pickup gone', taken.ok && gone.ok,
          { B: taken.state?.weapons, before: b0, rounds, A: invOf(gone.state)?.last, open: invOf(gone.state)?.open });
      },
      async godmode() {
        // (GODMODE, an administrator's in the shared world: A invincible — B's hits applied by A's engine and refused, the
        // game's own damage of every kind refused —, A's car undamaged; the car left an ordinary one again; typed again:
        // off, A hurt again)
        if (!o.admins) return skip('godmode', 'A invincible, its car undamaged', 'needs --admins (the cheats, hit and godhurt are an administrator\'s)');
        const god = (s) => s?.godmode ?? {};
        const full = (s) => Number.isFinite(god(s).health) && god(s).health >= god(s).maxHealth && god(s).dead === false;
        const look = (s) => ({ health: god(s).health, max: god(s).maxHealth, armour: god(s).armour, dead: god(s).dead, fire: god(s).onFire, state: god(s).pedState });
        await healed();
        // (both at the hotel, B 4 m away: B's hits name A's slot, no sight needed)
        await A.cmd(tpCommand(PLACES.hotel)); await B.cmd(tpCommand(offset(PLACES.hotel, 4)));
        const placed = await untilBoth(60000, (a, b) => distance(a?.pos, PLACES.hotel) < 3 && distance(b?.pos, offset(PLACES.hotel, 4)) < 3);
        if (!await check('godmode', 'both at the hotel', placed.ok, { A: vec(placed.a?.pos), B: vec(placed.b?.pos) })) return;
        await A.cmd('cheat GODMODE');
        const on = await until(A, 30000, (s) => god(s).on === true);
        if (!await check('godmode', 'GODMODE typed: on (A an administrator)', on.ok, { godmode: god(on.state) })) return;
        // (the others' damage: told by them, applied by A's own engine — refused)
        const applied = (s) => s?.combat?.hitsApplied ?? 0, a0 = await A.read();
        await B.cmd(`hit ${A.slot} 80`); await B.cmd(`hit ${A.slot} 80`);
        const hit = await until(A, 40000, (s) => applied(s) >= applied(a0) + 2);
        await sleep(1000);
        const afterHit = await A.read();
        await check('godmode', 'B\'s two hits of 80 applied by A\'s engine: no damage', hit.ok && full(afterHit), { applied: [applied(a0), applied(afterHit)], ...look(afterHit) });
        // (the game's own damage, kind by kind: each refused — the hooks asked —, the health at its maximum, alive)
        // (a fall: up first — the teleport —, then come down at least 5 m from there, on its feet: the street or an awning)
        // (a command runs a frame or more after it is sent — seconds here: its counter waited for, then the hooks asked)
        async function hurt(kind, settle, what) {
          const s0 = await A.read(), r0 = god(s0).refused ?? 0, h0 = god(s0).hurts ?? 0, z0 = god(s0).pos?.[2] ?? 0;
          let peak = -Infinity, last = null;
          await A.cmd(`godhurt ${kind}`);
          const ran = await until(A, 60000, (s) => (god(s).hurts ?? 0) > h0);
          // (a fall asks only as it lands: minutes of frames here)
          const asked = kind === 'burn' ? ran : await until(A, Math.max(30000, kind.startsWith('fall') ? settle : 0), (s) => (god(s).refused ?? 0) > r0);
          const settled = await until(A, settle, (s) => {
            if (!kind.startsWith('fall')) return what(s);
            const z = god(s).pos?.[2] ?? 0, still = last !== null && Math.abs(z - last) < 0.2;
            peak = Math.max(peak, z); last = z;
            return peak > z0 + 5 && z < peak - 5 && still && what(s);
          });
          await sleep(1000);
          const state = await A.read();
          // (its fires and blasts put out: the next steps drawn at their pace; run before the next step counts its own)
          const h1 = god(state).hurts ?? 0;
          await A.cmd('godhurt calm');
          await until(A, 60000, (s) => (god(s).hurts ?? 0) > h1);
          return { asked: ran.ok && asked.ok, settled: settled.ok, state };
        }
        const standing = (s) => Number.isFinite(god(s).pedState) && god(s).pos && god(s).inWater === false;
        for (const [kind, settle] of [['bullet 120', 3000], ['explosion', 8000], ['fire', 5000], ['fall 12', 300000]]) {
          const r = await hurt(kind, settle, (s) => standing(s) && full(s));
          await check('godmode', `on foot, ${kind.split(' ')[0]}: refused, full health, alive`, r.asked && r.settled && full(r.state) && god(r.state).onFire === false, look(r.state));
        }
        const rescues0 = god(await A.read()).rescues ?? 0;
        await A.cmd('godhurt drown');
        // (a second of the game's time in the water: twenty frames, a minute or more here)
        let wetSeen = false;
        const ashore = await until(A, 300000, (s) => { wetSeen ||= god(s).inWater === true; return (god(s).rescues ?? 0) > rescues0 && god(s).inWater === false; });
        const wet = { ok: wetSeen };
        await sleep(1000);
        const dry = await A.read();
        await check('godmode', 'thrown in deep water: put on dry land, alive at full health', ashore.ok && full(dry),
          { wet: wet.ok, rescue: god(dry).lastRescue, ...look(dry) });
        // (in a car: no damage of any kind, from A's game or B's shots)
        let inCar = { ok: false };
        for (let i = 0; i < 2 && !inCar.ok; i++) { await A.cmd(`car ${o.car}`); inCar = await until(A, 120000, (s) => god(s).vehicle?.model > 0); }
        if (!await check('godmode', 'A in a car', inCar.ok, { vehicle: god(inCar.state).vehicle })) return;
        const v0 = god(inCar.state).vehicle;
        const intact = (v) => !!v && v.health >= v0.health && !v.wrecked && !v.onFire && v.burst === 0 && v.doors === v0.doors && v.panels === v0.panels;
        for (const [kind, settle] of [['bullet 400', 3000], ['explosion', 8000], ['fire', 5000], ['tyres', 3000], ['burn', 20000], ['blowup', 3000], ['fall 12', 300000]]) {
          // (what the game sets directly — a burning engine's health — is put back within a frame)
          const r = await hurt(kind, settle, (s) => intact(god(s).vehicle) && god(s).vehicle.inWater === false);
          await check('godmode', `in the car, ${kind.split(' ')[0]}: the car undamaged, A at full health`, r.asked && r.settled && intact(god(r.state).vehicle) && full(r.state),
            { vehicle: god(r.state).vehicle, before: v0, ...look(r.state) });
        }
        // (in a car sinking: the car and A on the nearest road, both intact)
        const carRescues = god(await A.read()).rescues ?? 0;
        await A.cmd('godhurt drown');
        // (the car's time in the water may fall between two states at this frame rate: the rescue tells it)
        let carWet = false;
        // (a car floats a while before it sinks: minutes at this frame rate)
        const fished = await until(A, 600000, (s) => { carWet ||= god(s).vehicle?.inWater === true; return (god(s).rescues ?? 0) > carRescues && god(s).vehicle?.inWater === false; });
        await sleep(1000);
        const road = await A.read();
        await check('godmode', 'in the car thrown in deep water: the car and A on the nearest road, intact', fished.ok && !!god(road).vehicle && intact(god(road).vehicle) && full(road),
          { seenInWater: carWet, rescue: god(road).lastRescue, vehicle: god(road).vehicle, ...look(road) });
        // (both back on Ocean Drive — A's car with A —, B 8 m away with an M4)
        const street = offset(PLACES.hotel, 14, 0);
        await A.cmd(tpCommand(street)); await B.cmd(tpCommand(offset(street, 0, 8)));
        await B.cmd('weapon 26 300');
        await until(B, 30000, (s) => carried(s, 26) > 0 && distance(s?.pos, offset(street, 0, 8)) < 3);
        await until(A, 30000, (s) => distance(god(s).pos, street) < 4);
        const c0 = await A.read();
        const shot = await shootUntil(B, A, (s) => applied(s) >= applied(c0) + 3, 20);
        await check('godmode', 'B\'s shots at A\'s car applied by A\'s engine: the car undamaged', shot.ok && intact(god(shot.state).vehicle) && full(shot.state),
          { shots: shot.shots, applied: [applied(c0), applied(shot.state)], vehicle: god(shot.state).vehicle });
        // (the car left: an ordinary one again)
        let out = { ok: false };
        for (let i = 0; i < 3 && !out.ok; i++) { await A.cmd(`key ${o.exitKey}`); out = await until(A, 60000, (s) => !god(s).vehicle && god(s).left?.model === v0.model); }
        const l0 = god(out.state).left;
        await A.cmd('godhurt left 300');
        const damaged = await until(A, 20000, (s) => god(s).left && god(s).left.health < l0.health);
        await check('godmode', 'the car left: an ordinary one again (shot: damaged)', out.ok && damaged.ok, { before: l0, after: god(damaged.state).left });
        // (typed again: off, hurt again)
        await A.cmd('cheat GODMODE');
        const off = await until(A, 30000, (s) => god(s).on === false);
        const life = (s) => god(s).health + god(s).armour, h0 = await A.read();
        await A.cmd('godhurt bullet 30');
        const own = await until(A, 30000, (s) => life(s) < life(h0) - 5);
        await B.cmd(`hit ${A.slot} 30`);
        const remote = await until(A, 40000, (s) => life(s) < life(own.state) - 5);
        await check('godmode', 'GODMODE typed again: off, A hurt again (A\'s game, then B\'s hit)', off.ok && own.ok && remote.ok,
          { before: look(h0), own: look(own.state), remote: look(remote.state) });
        await A.cmd('cheat ASPIRINE');
      },
      async render() {
        if (!o.admins) return skip('render', 'the draw distance measured', 'needs --admins (the view, render and time test commands)');
        // (the settings the profile started with — the manifest's defaults —, and the WebGL context's multisampling)
        const start = (await A.read())?.render ?? {};
        const antialias = await A.page.evaluate(() => document.querySelector('#canvas')?.getContext('webgl2')?.getContextAttributes()?.antialias ?? null);
        console.log('RENDER-START', JSON.stringify({ drawDistance: start.drawDistance, island: start.island, msaa: start.msaa, ps2Alpha: start.ps2Alpha, neo: start.neo, colourFilter: start.colourFilter, motionBlur: start.motionBlur, antialias }));
        await hideTab(B, true); // (B's page frozen: its drawing out of the shared GPU process)
        await A.cmd('weather 0'); await A.cmd('cheat LEAVEMEALONE');
        const probe = () => A.page.evaluate(() => ({ draws: perfProbe.draws, frames: perfProbe.frames, work: perfProbe.work.length, at: performance.now() }));
        const pct = (a, q) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] : null);
        const results = [];
        // (MMO_RENDER_SETTINGS / MMO_RENDER_VIEWS=<name>,…: some of them only)
        const only = (list, env) => (process.env[env] ? list.filter((x) => process.env[env].split(',').includes(x.name)) : list);
        const settings = only(RENDER_SETTINGS, 'MMO_RENDER_SETTINGS'), views = only(RENDER_VIEWS, 'MMO_RENDER_VIEWS');
        for (const view of views) {
          await A.cmd(`view ${[...view.pos, ...view.at].join(' ')}`);
          const fixed = await until(A, 30000, (s) => s?.render?.view === true);
          if (!await check('render', `${view.name}: the camera fixed`, fixed.ok, { render: fixed.state?.render })) continue;
          for (const setting of settings) {
            for (const c of setting.cmds) await A.cmd(c);
            await A.cmd('time 12 0');
            // (the streaming settled: nothing requested over three looks in a row, at most 60 s)
            let calm = 0;
            const settled = await until(A, 60000, (s) => { calm = s?.render?.streaming?.requested === 0 ? calm + 1 : 0; return calm >= 3; });
            await sleep(2000);
            const p0 = await probe();
            await sleep(RENDER_DISCARD ? 10000 : 8000);
            const p1 = await probe();
            const work = await A.page.evaluate((from) => perfProbe.work.slice(from), p0.work);
            const st = (await A.read())?.render ?? {};
            const r = { view: view.name, setting: setting.name, settled: settled.ok, drawsPerFrame: Math.round((p1.draws - p0.draws) / Math.max(1, p1.frames - p0.frames)),
              fps: Math.round(1000 * (p1.frames - p0.frames) / (p1.at - p0.at) * 100) / 100, workP50: pct(work, 0.5), workP90: pct(work, 0.9),
              streamingMB: st.streaming?.used, lodScale: st.lodScale, island: st.island, msaa: st.msaa, farClip: st.farClip, fogStart: st.fogStart };
            results.push(r); console.log('RENDER', JSON.stringify(r));
            if (!RENDER_DISCARD) await photo(`render-${view.name}-${setting.name}`, [A], 240000); // (a frame every few seconds here)
          }
        }
        await check('render', 'every view measured in every setting', results.length === views.length * settings.length, { results: results.length });
        fs.writeFileSync(path.join(out, 'render.json'), JSON.stringify(results, null, 1));
        for (const c of RENDER_SETTINGS[0].cmds) await A.cmd(c);
        await A.cmd('view off');
        // (the help's list (0) at this size: its codes, GODMODE among them)
        if (!RENDER_DISCARD) { await A.press('Digit0'); await sleep(4000); await photo('render-help', [A]); await A.press('Digit0'); }
        await hideTab(B, false);
      },
      async freeinventory() {
        // (one page, the free mode, out of the mansion: the weapons of a cheat; Tab opens the inventory over the paused game,
        // the skin seen from the front; a card under the mouse and Enter take its weapon in hand, J drops it; once closed,
        // the player on its pickup takes it again)
        const [P] = clients;
        if (!await freeGame('freeinventory')) return;
        // (out of the mansion — a teleport is refused for a while after the free mode's start: asked again)
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        await P.cmd('cheat THUGSTOOLS'); await sleep(1500);
        const open = await openInventory(P, (s) => (invOf(s).weapons ?? []).length >= 8 && !!invCard(s, 17));
        if (!await check('freeinventory', 'Tab held: the inventory over the game that goes on: a row for each weapon, the map',
          open.ok && open.state?.paused === false && invOf(open.state)?.map?.tiles === true, { paused: open.state?.paused, map: invOf(open.state)?.map?.tiles, weapons: (invOf(open.state)?.weapons ?? []).map((c) => c[1]) })) return;
        await photo('inventory');
        // (he walks with it shown: the game's keys stay the game's)
        const from = open.state?.freeMode?.pos;
        await P.page.keyboard.down('w');
        const walked = await until(P, 40000, (s) => distance(s?.freeMode?.pos, from) > 1.5 && invOf(s)?.open === true);
        await P.page.keyboard.up('w');
        await check('freeinventory', 'he walks with it shown', walked.ok, { from, pos: walked.state?.freeMode?.pos });
        await photo('inventory-walking');
        // (the wheel past the fists, which are not dropped)
        const inHand = (s) => (invOf(s)?.weapons ?? []).find((c) => c[0] === invOf(s).inHand) ?? null;
        let had = inHand(walked.state);
        for (let i = 0; i < 6 && !had?.[1]; i++) { await P.page.mouse.move(200, 120); await P.page.mouse.wheel(0, 100); had = inHand((await until(P, 6000, (s) => !!inHand(s)?.[1])).state ?? await P.read()); }
        await P.cmd('key J');
        const dropped = await until(P, 20000, (s) => invOf(s)?.last?.weapon === had?.[1] && invOf(s).last.pickup === 'live' && !invCard(s, had[1]));
        await check('freeinventory', 'J drops the weapon in hand — another one in hand —, its rounds on the ground', dropped.ok && invOf(dropped.state).inHand !== had[0],
          { had, last: invOf(dropped.state)?.last, inHand: invOf(dropped.state)?.inHand });
        const closed = await closeInventory(P);
        await P.cmd('invgoto');
        const taken = await until(P, 30000, (s) => invOf(s)?.last?.pickup === 'gone');
        const again = await openInventory(P, (s) => !!invCard(s, had?.[1]));
        await check('freeinventory', 'Tab let go: gone; the player on its pickup takes the weapon again', closed.ok && taken.ok && again.ok,
          { closed: closed.ok, taken: taken.ok, row: invCard(again.state, had?.[1]) ?? null });
        await closeInventory(P);
      },
      async arsenal() {
        // (the arsenal is everyone's — without --admins both players are ordinary ones —, the shared world goes on under
        // it; a tab clicked shows its kind's, the mouse over a card selects it, its click gives its weapon — the grid
        // stays —: B's own, in its hand as A sees it, kept on its character)
        for (const c of [A, B]) await c.cmd('teleport 0');
        await untilBoth(60000, (a, b) => distance(a?.pos, b?.pos) < 10 && a?.teleporting === false && b?.teleporting === false);
        const before = carried(await B.read(), M4);
        await B.page.mouse.move(4, 4); // (over no card: its pictures photographed as made)
        await B.press('Digit3');
        const open = await until(B, 30000, (s) => arsenalOf(s)?.open === true && arsenalOf(s)?.tabs?.[RIFLES]?.[2] > 0);
        if (!await check('arsenal', `3 opens the arsenal's grid (${B.admin ? 'an admin' : 'an ordinary player'}), the world not paused`,
          open.ok && open.state?.paused === false && arsenalOf(open.state).weapons >= 33, { admin: B.admin, paused: open.state?.paused, weapons: arsenalOf(open.state)?.weapons })) return;
        const pictured = await picturesPhoto(B, arsenalOf, 'arsenal-before-hover');
        // (each kind's tab — and heading, when shown — tells the weapon B carries of it; a Kruger given: told at once)
        const told = kindsTold(pictured.state ?? open.state);
        await check('arsenal', 'each kind\'s tab and heading tell the weapon B carries of it (a check and its name, a dash when none)', told.ok, told.detail);
        await B.cmd('arsenalgive ruger');
        const ruger = await until(B, 30000, (s) => arsenalOf(s)?.last?.weapon === 'ruger' && arsenalOf(s)?.last?.ok === true && kindOf(s, RIFLES)?.carried === 'ruger' &&
          kindOf(s, RIFLES)?.tabNote === 'ruger');
        await check('arsenal', 'a Kruger given: the rifles\' tab tells it', ruger.ok,
          { last: arsenalOf(ruger.state)?.last, rifles: kindOf(ruger.state, RIFLES) });
        await mouseOn(B, arsenalOf(open.state), arsenalOf(open.state).tabs[RIFLES]);
        await B.page.mouse.down(); await sleep(200); await B.page.mouse.up();
        const rifles = await until(B, 30000, (s) => arsenalOf(s)?.tab === RIFLES && arsenalCard(s, 'm4'));
        if (!await check('arsenal', 'the assault rifles\' tab clicked shows their cards', rifles.ok,
          { tab: arsenalOf(rifles.state)?.tab, cards: (arsenalOf(rifles.state)?.cards ?? []).map((c) => c[0]) })) return;
        const lit = await hoverLit(B, arsenalOf, arsenalCard(rifles.state, 'm4'), (a, b) => JSON.stringify(b?.models) === JSON.stringify(a?.models));
        await check('arsenal', 'the mouse over a card (M4) selects it, lit and framed; its picture still, no model asked', lit.ok, lit.detail);
        await B.page.mouse.down(); await sleep(200); await B.page.mouse.up();
        const given = await until(B, 30000, (s) => s?.weapon === M4 && carried(s, M4) >= Math.max(0, before) + 150 && arsenalOf(s)?.open === true &&
          kindOf(s, RIFLES)?.carried === 'm4' && kindOf(s, RIFLES)?.tabNote === 'm4');
        if (!await check('arsenal', 'its click gives B an M4 in hand, 150 rounds more, the arsenal still open, the rifles\' tab telling the M4',
          given.ok,
          { weapon: given.state?.weapon, weapons: given.state?.weapons, before, last: arsenalOf(given.state)?.last, open: arsenalOf(given.state)?.open,
            rifles: kindOf(given.state, RIFLES) })) return;
        // (the keys move the selection, the mouse still over the M4: Left, the Kruger)
        await B.cmd('key LEFT');
        const keyed = await until(B, 15000, (s) => arsenalOf(s)?.selected === 'ruger' && arsenalOf(s)?.placeOf === 'ruger');
        await check('arsenal', 'Left: the Kruger\'s card selected (the keys\', the mouse still)', keyed.ok,
          { selected: arsenalOf(keyed.state)?.selected, placeOf: arsenalOf(keyed.state)?.placeOf });
        await B.cmd('key ESC');
        const closed = await until(B, 20000, (s) => arsenalOf(s)?.open === false);
        const seen = await until(A, 60000, (s) => playerIn(s, B.name)?.weapon === M4 && playerIn(s, B.name)?.weaponShown === true);
        await check('arsenal', 'Esc closes it; A sees the M4 in B\'s hand', closed.ok && seen.ok, { closed: closed.ok, B: playerIn(seen.state, B.name) });
        // (B's character saved soon after its weapons changed: kept when it leaves and joins again)
        await sleep(Math.min(4000, Math.max(0, left())));
        await B.cmd('leave');
        const out = await until(B, 90000, (s) => s?.inWorld === false);
        const again = out.ok ? await join(B) : { ok: false };
        const kept = again.ok ? await until(B, 30000, (s) => carried(s, M4) >= 150) : { ok: false };
        await check('arsenal', 'B leaves and joins again: the M4 kept', kept.ok, { out: out.ok, joined: again.ok, weapons: kept.state?.weapons });
        B.slot = kept.state?.slot ?? B.slot;
      },
      async morecars() {
        // (the vehicles added from mods, tools/re3/mods/more-cars.json: a few of every source — the real cars' heavy models
        // with wheels of their own, a role's car, San Andreas' with its one wheel copied and its collision converted,
        // The Warriors', Liberty City Stories' on the game's wheels, Bully's scooter on an added bike's handling —, each
        // made under A by `car <model>`, seen by B as a copy of that model, then driven by its own engine along Ocean
        // Drive — turned toward B by `ram`, an administrator's, at no speed; the throttle held by `sprint` —: its speed
        // read by the speedometer, its photograph taken at 1280 x 720)
        const spec = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'mods/more-cars.json'), 'utf8'));
        const byModel = Object.fromEntries(spec.vehicles.map((v) => [v.model, v]));
        // (a police car last: made by `car`, it is locked as the game's are — CARLOCK_LOCKED_INITIALLY, its role's —,
        // the player kept in it; the garage's are made unlocked)
        // (MORECARS= empty: the garage alone; MORECARS_GARAGE=0: no garage)
        const wanted = (process.env.MORECARS ?? 'p959,saalpha,twcoupe,lcskurum,blyscoot,ltdpol').split(',').filter((m) => byModel[m]);
        const meter = (s) => s?.speedometer ?? null;
        const places = [offset(PLACES.hotel, 14, -70), offset(PLACES.hotel, 14, 70)];
        if (!A.admin) { await skip('morecars', 'the drives', 'not an administrator: --admins'); return; }
        const watch = offset(places[0], 8, 25);
        for (const m of wanted) {
          const v = byModel[m];
          // (B 26 m away while A gets in: the copies a player's page lists are within 120 m)
          await B.cmd(tpCommand(watch));
          await A.cmd(tpCommand(places[0]));
          await untilBoth(60000, (a, b) => distance(a?.pos, places[0]) < 6 && distance(b?.pos, watch) < 6);
          // (its model streamed in frames: two minutes a try, at a tenth of a frame a second)
          let inCar = { ok: false };
          for (let i = 0; i < 3 && !inCar.ok && left() > 150000; i++) {
            await A.cmd(`car ${v.id}`);
            inCar = await until(A, 120000, (s) => s?.vehicle === v.id);
          }
          const netid = (inCar.state ?? await A.read())?.playerVehicle;
          if (!await check('morecars', `${v.name[0]} (${v.id}): A in it`, inCar.ok, { vehicle: inCar.state?.vehicle, model: v.id, netid })) continue;
          const seen = await until(B, 60000, (s) => (s?.near ?? []).some((e) => e.id === netid && e.m === v.id && e.copy === true));
          await check('morecars', `${v.name[0]}: B sees it (a copy of model ${v.id})`, seen.ok,
            { netid, copy: (seen.state?.near ?? []).find((e) => e.id === netid) ?? null });
          await B.cmd(tpCommand(places[1]));
          await until(B, 60000, (s) => distance(s?.pos, places[1]) < 6);
          await hideTab(B, true);
          // (a motorbike not turned: `ram` would tip it over; the throttle held 12 s of the game's time — minutes of
          // the test machine's at its slowest frames)
          if (v.type !== 'bike') await A.cmd(`ram ${B.slot} 0`);
          await A.cmd('sprint 12');
          let top = 0, s1 = null;
          const end = Date.now() + 180000;
          while (Date.now() < end) {
            s1 = await A.read().catch(() => null);
            top = Math.max(top, meter(s1)?.actual ?? 0);
            if (top > 25 || (s1?.speedometer && !s1.vehicle)) break;
            await sleep(400);
          }
          await A.page.setViewportSize({ width: 1280, height: 720 });
          await photo(`morecars-${m}`, [A]);
          await A.page.setViewportSize({ width: o.width, height: o.height });
          await check('morecars', `${v.name[0]}: driven by its engine (over 25 km/h)`, top > 25 && s1?.vehicle === v.id, { top: Math.round(top), vehicle: s1?.vehicle });
          await A.cmd('stop');
          // (out of it: the next one is made only for a player on foot — once the car has stopped, the getting out given
          // two minutes a try: at a tenth of a frame a second, its second and a half of the game's time takes minutes)
          await until(A, 120000, (s) => (meter(s)?.actual ?? 0) < 5);
          let out = { ok: false };
          for (let i = 0; i < 3 && !out.ok && left() > 150000; i++) { await A.cmd(`key ${o.exitKey}`); out = await until(A, 120000, (s) => !s?.vehicle); }
          await check('morecars', `${v.name[0]}: A out of it`, out.ok, { vehicle: out.state?.vehicle });
          await hideTab(B, false);
        }
        // (the garage lists them, at B's: its grid at 1280 x 720, every vehicle's tab then each kind's in turn, the
        // pictures of the cards shown made — photographed; MORECARS_GARAGE=0: the drives alone)
        if (process.env.MORECARS_GARAGE === '0') return;
        await B.page.setViewportSize({ width: 1280, height: 720 });
        // (the key pressed again while the grid is not open: at the test machine's slowest frames a press may be lost)
        let open = { ok: false };
        for (let i = 0; i < 3 && !open.ok; i++) {
          if (!garageOf(await B.read())?.open) await B.press('Digit1');
          open = await until(B, 90000, (s) => garageOf(s)?.open === true && garageOf(s)?.pictures?.shown > 0);
        }
        await check('morecars', `the garage lists the ${spec.vehicles.length} added vehicles among its own`, open.ok && garageOf(open.state).vehicles >= 100 + spec.vehicles.length,
          { vehicles: garageOf(open.state)?.vehicles });
        // ("All" — the kinds by type since 2026-11-30, the extensions a filter: orthros_cards.h —; MORECARS_TABS=16,…:
        // those tabs instead — 16 the helicopters, 17 the planes)
        const tabs = process.env.MORECARS_TABS ? process.env.MORECARS_TABS.split(',').map(Number) : null;
        for (let tab = 0, t0 = garageOf(open.state)?.tab; tab < 24 && open.ok && left() > 120000; tab++) {
          const s0 = await B.read();
          if (tabs ? tabs.includes(tab) : tab === 0) {
            const shown = await until(B, 180000, (s) => garageOf(s)?.pictures?.shown > 0 && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
            await photo(`morecars-garage-tab${tab}`, [B]);
            await check('morecars', `the garage's tab ${tab}: its cards' pictures made`, shown.ok, { tab: garageOf(shown.state)?.tab, pictures: garageOf(shown.state)?.pictures });
          }
          await B.cmd('key TAB');
          const next = await until(B, 20000, (s) => garageOf(s)?.tab !== garageOf(s0)?.tab);
          if (garageOf(next.state)?.tab === t0) break;
        }
        await B.cmd('key ESC');
        await B.page.setViewportSize({ width: o.width, height: o.height });
      },
      async newweapons() {
        // (Orthros' weapons beyond the game's 37 — orthros_weapons.cpp —, each from the arsenal: an AK-47's bullets and a
        // double-barrelled shotgun's pellets hurt B, who sees A hold them; the M16's grenade launcher and an RPG-7 at a ped
        // made in front of A; the flare gun's flare a projectile B sees; A's inventory shows them; kept on A's character)
        if (!o.admins) return skip('newweapons', 'Orthros\' weapons', 'needs --admins (the test commands: give, tp, spawn, launcher)');
        const C = (s) => s?.combat ?? {};
        const typeOf = {};
        async function give(c, id) {
          await c.cmd(`arsenalgive ${id}`);
          const r = await until(c, 240000, (s) => arsenalOf(s)?.last?.weapon === id && arsenalOf(s)?.last?.ok === true && arsenalOf(s)?.held >= 48);
          if (r.ok) typeOf[id] = arsenalOf(r.state).held;
          return r;
        }
        if (!(await together('newweapons', PLACES.hotel, 6))) return;
        // -- bullets: an AK-47, seen in A's hand by B, its shots hurt B
        const ak = await give(A, 'ak47');
        const seenAk = ak.ok ? await until(B, 60000, (s) => playerIn(s, A.name)?.weapon === typeOf.ak47 && playerIn(s, A.name)?.weaponShown === true) : { ok: false };
        if (!await check('newweapons', 'an AK-47 given from the arsenal (an Orthros type), seen in A\'s hand by B', ak.ok && seenAk.ok,
          { type: typeOf.ak47, last: arsenalOf(ak.state)?.last, held: arsenalOf(ak.state)?.held, Bsees: playerIn(seenAk.state, A.name) })) return;
        const hp0 = (await B.read())?.health;
        const shot = await shootUntil(A, B, (s) => s?.health < hp0 || dead(s), 20);
        await check('newweapons', 'its bullets hurt B', shot.ok, { shots: shot.shots, health: [hp0, shot.state?.health] });
        await healed();
        // -- pellets: the double-barrelled shotgun
        const db = await give(A, 'doublebarrel');
        const hp1 = (await B.read())?.health;
        const pellets = db.ok ? await shootUntil(A, B, (s) => s?.health < hp1 || dead(s), 12) : { ok: false };
        await check('newweapons', 'a double-barrelled shotgun\'s pellets hurt B', db.ok && pellets.ok, { type: typeOf.doublebarrel, shots: pellets.shots, health: [hp1, pellets.state?.health] });
        await healed();
        await A.cmd('look off');
        // -- explosives at a ped made 12 m from A (B out of the way, 25 m north), each at its own place: where a blast killed
        // the last one its fire may still burn, and a ped made there died before the shot now and then
        await B.cmd(tpCommand(offset(PLACES.hotel, 0, 25)));
        await until(B, 60000, (s) => distance(s?.pos, offset(PLACES.hotel, 0, 25)) < 4);
        async function target(label, at = '12 0') {
          await A.cmd(`spawn civ ${at}`);
          const sp = await until(A, 90000, (s) => C(s).spawned && !C(s).spawned.dead);
          const aimed = sp.ok ? await lookAt(A, 'spawned', 4) : { ok: false };
          if (!await check('newweapons', `a ped made 12 m from A (${label})`, sp.ok && aimed.ok, { spawned: C(sp.state).spawned ?? null, look: C(aimed.state).look ?? null })) return null;
          return C(sp.state).spawned;
        }
        const gl = await give(A, 'm16gl');
        const t1 = gl.ok ? await target('grenade launcher') : null;
        if (t1) {
          const before = C(await A.read());
          await A.cmd('launcher');
          const boom = await until(A, 90000, (s) => C(s).spawned?.dead === true || (C(s).spawned?.health ?? t1.health) < t1.health || !C(s).spawned);
          const seen = await until(B, 30000, (s) => (C(s).seen?.projectiles ?? 0) > 0 || (C(s).seen?.explosions ?? 0) > 0);
          await check('newweapons', 'the M16\'s grenade launcher (the look-behind input; `launcher`): a grenade, the ped killed or hurt; B told of it',
            boom.ok && (C(boom.state).launcherShots ?? 0) > (before.launcherShots ?? 0) && C(boom.state).launcherRounds === 9,
            { rounds: [before.launcherRounds, C(boom.state).launcherRounds], shots: C(boom.state).launcherShots, spawned: C(boom.state).spawned ?? null, Bseen: C(seen.state).seen ?? null });
        }
        const rpg = await give(A, 'rpg7');
        const t2 = rpg.ok ? await target('RPG-7', '-12 0') : null;
        if (t2) {
          await A.cmd('fire');
          const boom = await until(A, 90000, (s) => C(s).spawned?.dead === true || (C(s).spawned?.health ?? t2.health) < t2.health || !C(s).spawned);
          await check('newweapons', 'an RPG-7\'s rocket: the ped killed or hurt', boom.ok, { lastFire: C(boom.state).lastFire ?? null, spawned: C(boom.state).spawned ?? null });
        }
        const flare = await give(A, 'flaregun');
        if (flare.ok && await target('flare gun', '0 -12')) {
          const p0 = C(await B.read()).seen?.projectiles ?? 0;
          await A.cmd('fire');
          const flew = await until(B, 60000, (s) => (C(s).seen?.projectiles ?? 0) > p0);
          await check('newweapons', 'a flare fired: a projectile B sees', flew.ok, { lastFire: C((await A.read())).lastFire ?? null, Bseen: C(flew.state).seen ?? null });
        }
        await A.cmd('look off');
        // -- the inventory shows them; kept on A's character
        const inv = await openInventory(A, (s) => !!invCard(s, typeOf.flaregun));
        await check('newweapons', 'A\'s inventory: a card for each Orthros weapon carried', inv.ok && !!invCard(inv.state, typeOf.rpg7) && !!invCard(inv.state, typeOf.m16gl),
          { types: typeOf, cards: (invOf(inv.state)?.weapons ?? []).map((c) => c[1]) });
        await photo('newweapons-inventory', [A]);
        await closeInventory(A);
        await sleep(Math.min(4000, Math.max(0, left())));
        await A.cmd('leave');
        const out = await until(A, 90000, (s) => s?.inWorld === false);
        const again = out.ok ? await join(A) : { ok: false };
        const kept = again.ok ? await until(A, 30000, (s) => carried(s, typeOf.rpg7) > 0 && carried(s, typeOf.flaregun) > 0) : { ok: false };
        await check('newweapons', 'A leaves and joins again: its Orthros weapons kept', kept.ok, { weapons: kept.state?.weapons, types: typeOf });
        A.slot = kept.state?.slot ?? A.slot;
      },
      async moreweapons() {
        // (the weapons added on 2026-12-01 — the owner's list and GTA V's, types 100 and up —: the arsenal offers them,
        // each one picked there has its model read — none failed —, the cards of the three extensions they come from
        // photographed at 1280 x 720; a silenced AKS-74U seen in A's hand by B, its bullets hurt B; an RGD-5 thrown at
        // B: B told of the grenade in flight and of its blast, at B, hurt by it; a bayonet at arm's
        // length, a real click: B hurt; the HUD's drawn icon photographed)
        if (!o.admins) return skip('moreweapons', 'the weapons added on 2026-12-01', 'needs --admins (the test commands: tp, spawn, fire, look)');
        const C = (s) => s?.combat ?? {};
        const typeOf = {};
        async function give(c, id) {
          await c.cmd(`arsenalgive ${id}`);
          const r = await until(c, 240000, (s) => arsenalOf(s)?.last?.weapon === id && arsenalOf(s)?.last?.ok === true && arsenalOf(s)?.held >= 100);
          if (r.ok) typeOf[id] = arsenalOf(r.state).held;
          return r;
        }
        // (a page at the owner's size, its grid's pictures made again for it, photographed, then back to the test's size)
        async function photo720(c, label, ready = () => true) {
          await c.page.setViewportSize({ width: 1280, height: 720 });
          const u0 = (await c.read())?._page?.updates ?? 0;
          await until(c, 120000, (s) => (s?._page?.updates ?? 0) >= u0 + 3 && ready(s));
          await photo(label, [c]);
          await c.page.setViewportSize({ width: o.width, height: o.height });
        }
        if (!(await together('moreweapons', PLACES.hotel, 6))) return;
        // -- the arsenal: every added weapon offered, picked, its model read; the extensions' cards photographed
        await A.press('Digit3');
        const open = await until(A, 60000, (s) => arsenalOf(s)?.open === true && arsenalOf(s)?.pictures?.shown > 0);
        if (!await check('moreweapons', '3 opens the arsenal: 100 weapons (the game\'s 33, Orthros\' 48 shown and the 19 added)',
          open.ok && arsenalOf(open.state).weapons >= 100, { weapons: arsenalOf(open.state)?.weapons })) return;
        // (each one picked — the grid scrolled to its card —: its card shown and the pictures of the cards shown made — its
        // model read and drawn —, no model failed)
        const cardsMade = {};
        for (const id of MORE_WEAPONS) {
          await A.cmd(`arsenalpick ${id}`);
          const r = await until(A, 120000, (s) => arsenalOf(s)?.selected === id && !!arsenalCard(s, id) && gridReady(arsenalOf)(s));
          cardsMade[id] = r.ok ? 'made' : arsenalOf(r.state)?.selected !== id ? 'not picked' : !arsenalCard(r.state, id) ? 'not shown' : 'picture not made';
        }
        const after = arsenalOf(await A.read());
        await check('moreweapons', `the ${MORE_WEAPONS.length} added weapons picked in the arsenal: each one's card shown, its picture made (no model failed)`,
          Object.values(cardsMade).every((m) => m === 'made') && (after?.models?.failed ?? 1) === 0, { cards: cardsMade, models: after?.models, pictures: after?.pictures });
        // (at the owner's size — the filter's list whole —: each extension the added ones come from, its cards from the
        // top and from the end)
        await A.page.setViewportSize({ width: 1280, height: 720 });
        const u0 = (await A.read())?._page?.updates ?? 0, screen0 = arsenalOf(await A.read())?.screen?.[0];
        await until(A, 120000, (s) => (s?._page?.updates ?? 0) >= u0 + 3 && arsenalOf(s)?.screen?.[0] !== screen0 && gridReady(arsenalOf)(s));
        const filtered = {};
        for (const ext of ['mods', 'paranoia2', 'gtav']) {
          const f = await pickFilter(A, arsenalOf, ext);
          filtered[ext] = f.ok;
          await A.page.mouse.move(4, 4);
          await until(A, 120000, gridReady(arsenalOf));
          await photo(`moreweapons-arsenal-${ext}`, [A]);
          await A.cmd('key END');
          await sleep(1500);
          await until(A, 120000, gridReady(arsenalOf));
          await photo(`moreweapons-arsenal-${ext}-end`, [A]);
          await A.cmd('key HOME');
        }
        await check('moreweapons', 'the arsenal filtered by each extension the added ones come from (Mod, Paranoia 2, GTA V; photographed)',
          Object.values(filtered).every(Boolean), { filtered });
        await pickFilter(A, arsenalOf, 'all');
        await A.page.setViewportSize({ width: o.width, height: o.height });
        await A.cmd('key ESC');
        await until(A, 20000, (s) => arsenalOf(s)?.open === false);
        // -- bullets: a silenced AKS-74U, seen in A's hand by B, its shots hurt B
        const gun = await give(A, 'aks74u');
        const seenGun = gun.ok ? await until(B, 60000, (s) => playerIn(s, A.name)?.weapon === typeOf.aks74u && playerIn(s, A.name)?.weaponShown === true) : { ok: false };
        if (!await check('moreweapons', 'a silenced AKS-74U given from the arsenal (an added type), seen in A\'s hand by B', gun.ok && seenGun.ok,
          { type: typeOf.aks74u, last: arsenalOf(gun.state)?.last, Bsees: playerIn(seenGun.state, A.name) })) return;
        const hp0 = (await B.read())?.health;
        const shot = await shootUntil(A, B, (s) => s?.health < hp0 || dead(s), 20);
        await check('moreweapons', 'its bullets hurt B', shot.ok, { shots: shot.shots, health: [hp0, shot.state?.health] });
        await healed();
        // -- the RGD-5: thrown at B 7 m ahead of A (`fire <B>`: A turned to B, a throw where A faces — a ped near A would run
        // from it —): one grenade less, B told of the grenade in flight and of its blast (the game's grenade's), which B's
        // engine replays — the grenade stopped by B or the ground as the game's is (revc-orthros-more-weapons.patch: its
        // model collides as the game's grenade's), B hurt — (before the patch: its blast 32.5 m from B, B unhurt; the game's
        // grenade thrown the same way 1 m from B, B hurt by 82.5 as the RGD-5 now)
        async function throwAtB(label, arm, carriedOf) {
          await A.cmd(tpCommand(PLACES.hotel));
          await B.cmd(tpCommand(offset(PLACES.hotel, 7)));
          const placed = await untilBoth(60000, (a, b) => distance(a?.pos, PLACES.hotel) < 2 && distance(b?.pos, offset(PLACES.hotel, 7)) < 2);
          const armed = await arm();
          if (!await check('moreweapons', `${label} in A's hand, B 7 m ahead of A`, armed && placed.ok, { A: vec(placed.a?.pos), B: vec(placed.b?.pos) })) return null;
          const b0 = await B.read(), seen0 = C(b0).seen ?? {}, hb = b0?.health, n0 = carriedOf(await A.read());
          // (turned to B first: a throw leaves along the ped's matrix, which follows its heading at its next frames)
          await A.cmd(`aim ${B.slot}`);
          const u0 = (await A.read())?._page?.updates ?? 0;
          await until(A, 30000, (s) => (s?._page?.updates ?? 0) >= u0 + 6);
          await A.cmd(`fire ${B.slot}`);
          const thrown = await until(A, 30000, (s) => carriedOf(s) < n0);
          const told = await until(B, 60000, (s) => (C(s).seen?.projectiles ?? 0) > (seen0.projectiles ?? 0) && (C(s).seen?.explosions ?? 0) > (seen0.explosions ?? 0));
          const hurt = await until(B, 30000, (s) => (Number.isFinite(s?.health) && s.health < hb) || dead(s));
          return { thrown, told, hurt, n0, hb, blast: C(told.state).lastBlast ?? null };
        }
        const r1 = await throwAtB('RGD-5 grenades', async () => (await give(A, 'rgd5')).ok, (s) => carried(s, typeOf.rgd5));
        if (r1) await check('moreweapons', 'an RGD-5 thrown at B (`fire`): one grenade less, B told of it in flight and of its blast (a grenade\'s, at B), B hurt',
          r1.thrown.ok && r1.told.ok && r1.blast?.type === 0 && r1.blast?.dist < 5 && r1.hurt.ok,
          { grenades: [r1.n0, carried(r1.thrown.state, typeOf.rgd5)], Bseen: C(r1.told.state).seen ?? null, blast: r1.blast, health: [r1.hb, r1.hurt.state?.health] });
        await A.cmd('look off');
        await healed();
        // -- the bayonet: A at arm's length from B (back near A), a real click
        await B.cmd(tpCommand(offset(PLACES.hotel, 4)));
        const b = (await until(B, 300000, (s) => s?.combat?.me?.inControl === true && distance(s?.pos, offset(PLACES.hotel, 4)) < 3)).state;
        const spot = offset(b?.pos, -1.2);
        await A.cmd(tpCommand(spot));
        const near = await until(A, 60000, (s) => distance(s?.pos, spot) < 1 && distance(playerIn(s, B.name)?.pos, s?.pos) < 1.6);
        const blade = await give(A, 'bayonet');
        await mouseHome(A);
        const aimedB = near.ok && blade.ok ? await lookAt(A, B.slot, 25) : { ok: false };
        if (await check('moreweapons', 'a bayonet given, A at arm\'s length from B, the crosshair on B\'s copy', near.ok && blade.ok && aimedB.ok,
          { type: typeOf.bayonet, A: vec(near.state?.pos), B: vec(playerIn(near.state, B.name)?.pos), look: aimedB.state?.combat?.look })) {
          const s0 = await B.read(), hb = s0?.health, applied0 = s0?.combat?.hitsApplied ?? 0;
          const r = await clickUntil(A, B, (s) => Number.isFinite(s?.health) && s.health < hb && (s?.combat?.hitsApplied ?? 0) > applied0, 6);
          await check('moreweapons', 'the bayonet: a real click hurts B', r.ok, { clicks: r.clicks, health: [hb, r.state?.health] });
        }
        await A.cmd('look off');
        // -- the HUD's icon drawn from its model (a GTA V weapon's: its pack kept the game's icon)
        const carbine = await give(A, 'specialcarbine');
        if (carbine.ok) await photo720(A, 'moreweapons-hud-icon');
      },
      async speedometer() {
        // (each player in a car of its own on Ocean Drive, 140 m apart: at a stop the figure is 0, in the page's unit; each
        // launched toward the other in turn — `ram`, an administrator's — and accelerating, its figure follows the car's
        // speed; out of the car, on foot, there is none)
        const meter = (s) => s?.speedometer ?? null;
        const unitOf = (c) => (c.lang === 'fr' ? 'km/h' : 'mph');
        const inUnit = (m) => (m.unit === 'km/h' ? m.actual : m.actual / 1.609344);
        const follows = (m) => !!m?.drawn && m.actual > 30 && Math.abs(m.value - inUnit(m)) <= Math.max(3, 0.08 * inUnit(m));
        const places = [offset(PLACES.hotel, 14, -70), offset(PLACES.hotel, 14, 70)];
        // (a page photographed at 1280 x 720 whatever the run's size — a small one draws faster here —, a few of its
        // frames drawn at that size first)
        const photo720 = async (c, label) => {
          await c.page.setViewportSize({ width: 1280, height: 720 });
          const u0 = (await c.read())?._page?.updates ?? 0;
          await until(c, 60000, (s) => (s?._page?.updates ?? 0) >= u0 + 3);
          await photo(label, [c]);
          await c.page.setViewportSize({ width: o.width, height: o.height });
        };
        await A.cmd(tpCommand(places[0])); await B.cmd(tpCommand(places[1]));
        const there = await untilBoth(60000, (a, b) => distance(a?.pos, places[0]) < 4 && distance(b?.pos, places[1]) < 4);
        const onFoot = await untilBoth(10000, (a, b) => meter(a)?.drawn === false && meter(b)?.drawn === false);
        if (!await check('speedometer', 'on foot: no speedometer', there.ok && onFoot.ok, { A: meter(onFoot.a), B: meter(onFoot.b) })) return;
        // (the car's model streamed in frames: at the test machine's slowest, the command's own 30 s wait is not enough —
        // asked again)
        for (let i = 0; i < 3; i++) {
          const [a, b] = await both();
          for (const [c, s] of [[A, a], [B, b]]) if (!s?.vehicle) await c.cmd(`car ${o.car}`);
          if ((await untilBoth(45000, (x, y) => !!x?.vehicle && !!y?.vehicle)).ok) break;
        }
        const still = await untilBoth(60000, (a, b) => [[A, a], [B, b]].every(([c, s]) => !!s?.vehicle && meter(s)?.drawn === true && meter(s).value === 0 && meter(s).unit === unitOf(c)));
        if (!await check('speedometer', 'in a car at a stop: 0, in the page\'s unit', still.ok, { A: meter(still.a), B: meter(still.b) })) return;
        // (its entry in B's Display page, found by the names the engine publishes — the menu's page and selected entry —,
        // Right switches it: off, none in the car; on again, shown — at a stop, before the drive: the menus in a few seconds)
        const menuAt = (s) => meter(s)?.menu ?? null;
        async function select(c, page, entry, key) {
          for (let i = 0; i < 14; i++) {
            const m = menuAt((await until(c, 20000, (s) => menuAt(s)?.[0] === page)).state);
            if (m?.[1] === entry) return true;
            await c.cmd(`key ${key}`);
            await until(c, 20000, (s) => menuAt(s)?.[1] !== m?.[1]);
          }
          return false;
        }
        async function toEntry(c) {
          await c.cmd('menu');
          const ok = await select(c, 'FET_PAU', 'FET_OPT', 'UP') && (await c.cmd('key ENTER'), await select(c, 'FET_OPT', 'FEO_DIS', 'DOWN')) &&
            (await c.cmd('key ENTER'), await select(c, 'FEH_DIS', 'ORT_SPD', 'DOWN'));
          return ok;
        }
        async function backToGame(c) {
          for (const page of ['FET_OPT', 'FET_PAU', null]) {
            await c.cmd('key ESC');
            await until(c, 20000, (s) => (page ? menuAt(s)?.[0] === page : s?.menuActive === false));
          }
        }
        // (one page at work at a time, the other's engine frozen — its tab hidden —: half the test machine's drawing)
        await hideTab(A, true);
        let reached = await toEntry(B);
        await photo720(B, `speedometer-menu-${B.lang}`);
        await B.cmd('key RIGHT');
        const off = await until(B, 20000, (s) => meter(s)?.on === false);
        await backToGame(B);
        const hidden = await until(B, 30000, (s) => s?.menuActive === false && !!s?.vehicle && meter(s)?.drawn === false);
        await check('speedometer', 'its entry in the Display page switches it off: none in the car', reached && off.ok && hidden.ok,
          { reached, off: meter(off.state), hidden: meter(hidden.state) });
        reached = await toEntry(B);
        await B.cmd('key RIGHT');
        const on = await until(B, 20000, (s) => meter(s)?.on === true);
        await backToGame(B);
        const shown = await until(B, 30000, (s) => s?.menuActive === false && !!s?.vehicle && meter(s)?.drawn === true);
        await check('speedometer', 'and on again: shown', reached && on.ok && shown.ok, { reached, on: meter(on.state), shown: meter(shown.state) });
        await hideTab(A, false);
        for (const [driver, other] of [[A, B], [B, A]]) {
          if (!driver.admin) { await skip('speedometer', `${driver.tag} driving`, 'not an administrator: --admins'); continue; }
          await hideTab(other, true);
          await driver.cmd(`ram ${other.slot} 0.45`); await driver.cmd('sprint 5');
          const fast = await until(driver, 30000, (s) => meter(s)?.drawn === true && meter(s).actual > 60);
          const followed = await until(driver, 15000, (s) => follows(meter(s)));
          await photo720(driver, `speedometer-${driver.lang}`);
          await check('speedometer', `${driver.tag} driving: the figure follows the car's speed (${unitOf(driver)})`, fast.ok && followed.ok,
            { fast: meter(fast.state), followed: meter(followed.state) });
          await driver.cmd('stop');
          await hideTab(other, false);
        }
        await A.cmd(`key ${o.exitKey}`);
        const gone = await until(A, 60000, (s) => !s?.vehicle && meter(s)?.drawn === false);
        await check('speedometer', 'out of the car: gone', gone.ok, { vehicle: gone.state?.vehicle, meter: meter(gone.state) });
        // (a boat: each player in a Squalo of its own — made on the road, then taken out to sea, `tp` moving the player's
        // vehicle —, 350 m apart; A's launched toward B's and at full throttle: its figure follows it)
        if (!A.admin) return;
        await B.cmd(`key ${o.exitKey}`); await until(B, 60000, (s) => !s?.vehicle);
        const SQUALO = 176, sea = [[800, -1350, 8], [800, -1000, 8]];
        for (let i = 0; i < 3; i++) {
          const [a, b] = await both();
          for (const [c, s] of [[A, a], [B, b]]) if (s?.vehicle !== SQUALO) await c.cmd(`car ${SQUALO}`);
          if ((await untilBoth(45000, (x, y) => x?.vehicle === SQUALO && y?.vehicle === SQUALO)).ok) break;
        }
        await A.cmd(tpCommand(sea[0])); await B.cmd(tpCommand(sea[1]));
        const afloat = await untilBoth(60000, (a, b) => distance(a?.pos, sea[0]) < 15 && distance(b?.pos, sea[1]) < 15 && a?.vehicle === SQUALO);
        await hideTab(B, true);
        await A.cmd(`ram ${B.slot} 0.4`); await A.cmd('sprint 5');
        const sailing = await until(A, 30000, (s) => s?.vehicle === SQUALO && follows(meter(s)));
        await photo720(A, `speedometer-boat-${A.lang}`);
        await check('speedometer', `A in a boat at sea: the figure follows its speed (${unitOf(A)})`, afloat.ok && sailing.ok,
          { afloat: afloat.ok, pos: vec(sailing.state?.pos), meter: meter(sailing.state) });
        await A.cmd('stop');
        await hideTab(B, false);
      },
      async freeplanes() {
        // (alone, the free mode: each plane named by --planes but the last by its model — as the GARAGE makes it — put
        // on the airport's runway with the player at its controls (the controls held by `aircraftinput`: throttle,
        // pitch, roll, yaw); full throttle: it rolls and takes off; pulled up: it climbs; banked: it turns. The last, the
        // VTOL jet: its nozzles turned down, it rises straight up; its rockets fired)
        const [P] = clients;
        if (!await freeGame('freeplanes')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        const air = (s) => s?.aircraft ?? null;
        const turned = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
        let last = null;
        const place = async (plane) => {
          // (the player on foot at the long runway's north end, facing south along it — aircraftat —, the GARAGE's plane
          // ahead of him as any vehicle, the player put at its controls — garageboard)
          await P.cmd('aircraftinput off');
          if (air(await P.read())?.model >= 0) { await P.cmd(`key ${o.exitKey.toUpperCase()}`); await until(P, 60000, (s) => air(s)?.model === -1); }
          await P.cmd('aircraftat -1640 -1040 14 180');
          await sleep(3000);
          // (asked again when there was no room, as a player would: a big plane's whole box — the airliner's 32 x 49 m —
          // must be clear, a vehicle passing by takes it)
          for (let k = 0, made = { ok: false }; k < 3 && !made.ok; k++) {
            if (k) await sleep(10000);
            await P.cmd(`garagespawn ${plane}`);
            made = await until(P, k ? 60000 : 120000, (s) => garageOf(s)?.last?.model === plane && garageOf(s)?.last?.ok === true && garageOf(s)?.last?.here > 0);
          }
          await P.cmd('garageboard');
          const r = await until(P, 120000, (s) => air(s)?.plane === true && air(s)?.model !== last);
          last = air(r.state)?.model ?? last;
          return r;
        };
        let first = true;
        for (const plane of o.planes.slice(0, -1)) {
          const placed = await place(plane);
          if (!await check('freeplanes', `the ${plane} ahead of the player on the runway, he at its controls`, placed.ok, { aircraft: air(placed.state), pos: vec(placed.state?.pos) })) return;
          await photo(`planes-${plane}-runway`, [P]);
          if (first) {
            // (the keyboard's own controls, once: W the throttle; the Down arrow the elevator — the nose up —, not the
            // brakes it is bound to as well; the keys held on the page)
            await P.page.keyboard.down('KeyW');
            const throttle = await until(P, 60000, (s) => air(s)?.input?.[0] > 0.9 && air(s)?.engine > 0.6);
            await P.page.keyboard.down('ArrowDown');
            const elevator = await until(P, 30000, (s) => air(s)?.input?.[1] > 0.9 && air(s)?.input?.[0] > 0.9);
            await P.page.keyboard.up('ArrowDown'); await P.page.keyboard.up('KeyW');
            // (the mouse's stick: moved down the screen, the nose up — moved again and again until a state shows it)
            const box = await P.page.locator('canvas').first().boundingBox().catch(() => null);
            let mouse = { ok: false };
            if (box) {
              const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
              for (let i = 0; i < 12 && !mouse.ok; i++) {
                await P.page.mouse.move(cx, cy - 60); await P.page.mouse.move(cx, cy + 60, { steps: 6 });
                mouse = await until(P, 700, (s) => air(s)?.input?.[1] > 0.05);
              }
            }
            await check('freeplanes', 'the mouse: moved down, the nose up (San Andreas\' mouse flying)', mouse.ok, { input: air(mouse.state)?.input });
            await check('freeplanes', 'the keys: W the throttle, the Down arrow the nose up (not the brakes)', throttle.ok && elevator.ok,
              { throttle: air(throttle.state)?.input, elevator: air(elevator.state)?.input, engine: air(elevator.state)?.engine });
            first = false;
          }
          await P.cmd('aircraftinput 1 0 0 0');
          const fast = await until(P, 300000, (s) => air(s)?.kmh > 130);
          await P.cmd('aircraftinput 1 0.7 0 0');
          const high = plane === o.planes[0] ? 6 : 25; // (the first lands again on the runway: not too high, not too far — the sea is past its end)
          const up = await until(P, 180000, (s) => air(s)?.airborne === true && air(s)?.alt > high);
          await check('freeplanes', `the ${plane}: full throttle it rolls, pulled up it takes off and climbs`, fast.ok && up.ok, { fast: air(fast.state), up: air(up.state) });
          await photo(`planes-${plane}-climb`, [P]);
          if (!up.ok) continue;
          if (plane === o.planes[0]) {
            // (the first lands again straight ahead, on the long runway: throttle back, the nose held level — it sinks
            // as it slows —, then the brakes; whole, wheels down, upright)
            // (an approach flown as a pilot does, a state every half second: the sink held near 2.5 m/s by the
            // elevator, the speed by the throttle, the nose raised for the flare under 3 m)
            let down = { ok: false }, last = air(await P.read());
            for (const end = Date.now() + 180000; Date.now() < end;) {
              await sleep(500);
              const st = await P.read(); const a = air(st);
              if (!a?.plane) break;
              if (a.airborne === false && a.alt < 4) { down = { ok: true, state: st }; break; }
              const vz = (a.z - last.z) / 0.5; last = a;
              const pitch = a.alt < 2.5 ? 0.6 : Math.max(-0.5, Math.min(0.6, 0.2 + 0.25 * (-2.5 - vz)));
              const throttle = a.kmh < 90 ? 0.7 : a.kmh > 120 ? 0.2 : 0.45;
              await P.cmd(`aircraftinput ${throttle.toFixed(2)} ${pitch.toFixed(2)} 0 0`);
            }
            await P.cmd('aircraftinput -1 0 0 0');
            const stop = await until(P, 120000, (s) => air(s)?.kmh < 15);
            const st = air(stop.state);
            await check('freeplanes', `the ${plane}: throttled back, it lands and stops, whole and upright`, down.ok && stop.ok && st.health > 500 && st.upZ > 0.8,
              { touchdown: air(down.state), stopped: st });
            await photo(`planes-${plane}-landed`, [P]);
            continue;
          }
          await P.cmd('aircraftinput 0.8 0.2 0.8 0');
          const h0 = air(up.state).heading;
          const bank = await until(P, 180000, (s) => turned(air(s)?.heading, h0) > 40 && air(s)?.alt > 10);
          await check('freeplanes', `the ${plane}: banked, it turns, still flying`, bank.ok, { from: h0, at: air(bank.state) });
          await photo(`planes-${plane}-turn`, [P]);
          await P.cmd('aircraftinput 0.8 0.1 -0.3 0');
          await clip(`planes-${plane}-flight`, P, 60);
        }
        const vtol = o.planes[o.planes.length - 1];
        const on = await place(vtol);
        if (!await check('freeplanes', `the ${vtol} on the runway`, on.ok, { aircraft: air(on.state) })) return;
        await P.cmd('aircraftvtol');
        const down = await until(P, 60000, (s) => air(s)?.nozzles > 0.95);
        await P.cmd('aircraftinput 0.7 0 0 0');
        const rise = await until(P, 120000, (s) => air(s)?.airborne === true && air(s)?.alt > 12);
        await check('freeplanes', `the ${vtol}: nozzles down, it rises straight up`, down.ok && rise.ok && air(rise.state).kmh < 80, { down: air(down.state), rise: air(rise.state) });
        await photo(`planes-${vtol}-vtol`, [P]);
        await clip(`planes-${vtol}-hover`, P, 40);
        const before = air(rise.state)?.rockets ?? 0;
        await P.cmd('aircraftfire');
        const fired = await until(P, 30000, (s) => (air(s)?.rockets ?? 0) > before && (air(s)?.projectiles ?? 0) > 0);
        await check('freeplanes', `the ${vtol}: its rockets fired, in flight`, fired.ok, { rockets: air(fired.state)?.rockets, projectiles: air(fired.state)?.projectiles });
        await photo(`planes-${vtol}-rockets`, [P]);
        await P.cmd('aircraftinput off');
      },
      async planes() {
        // (A's plane on the runway — as the GARAGE makes it —, B on foot beside it: A takes off and flies past; B sees
        // the copy of A's plane flying, smoothly — each frame's step against the copy's speed: none more than 2 m off,
        // none backwards —, its engine and nozzles A's; the VTOL jet's rockets fired by A seen by B)
        const air = (s) => s?.aircraft ?? null;
        const plane = o.planes[0] ?? 'shamal';
        const side = [-1590, -1170, 14];
        await B.cmd(tpCommand(side));
        // (A on foot at the long runway's north end, facing south: the GARAGE's plane ahead of A, A put at its controls)
        await A.cmd('aircraftat -1640 -1040 14 180'); await sleep(3000);
        await A.cmd(`garagespawn ${plane}`);
        await until(A, 120000, (s) => garageOf(s)?.last?.model === plane && garageOf(s)?.last?.ok === true && garageOf(s)?.last?.here > 0);
        await A.cmd('garageboard');
        const placed = await untilBoth(180000, (a, b) => air(a)?.plane === true && distance(b?.pos, side) < 6);
        if (!await check('planes', `A's ${plane} on the runway, B beside it`, placed.ok, { A: air(placed.a), B: vec(placed.b?.pos) })) return;
        await B.cmd('aircraftseen');
        await A.cmd('aircraftinput 1 0 0 0');
        const fast = await until(A, 300000, (s) => air(s)?.kmh > 125);
        await A.cmd('aircraftinput 1 0.6 0 0');
        const up = await until(A, 180000, (s) => air(s)?.airborne === true && air(s)?.alt > 15);
        const seen = await until(B, 60000, (s) => air(s)?.seen?.frames > 40 && air(s).seen.kmh > 100);
        const sn = air(seen.state)?.seen;
        await check('planes', 'B sees A\'s plane fly, smoothly (no step 2 m off its speed, none backwards)',
          fast.ok && up.ok && seen.ok && sn.jumps === 0 && sn.backs === 0, { A: air(up.state), seen: sn });
        await photo('planes-seen', [B]);
        await B.cmd(`aim ${A.slot}`); // (B's camera on A: its plane in the clip)
        await clip('planes-seen-by-B', B, 50);
        await A.cmd('aircraftinput off');
        const vtol = o.planes[1];
        if (!vtol) return;
        await A.cmd(`key ${o.exitKey.toUpperCase()}`); await until(A, 60000, (s) => air(s)?.model === -1);
        await A.cmd(`garagespawn ${vtol}`);
        await until(A, 120000, (s) => garageOf(s)?.last?.model === vtol && garageOf(s)?.last?.ok === true && garageOf(s)?.last?.here > 0);
        await A.cmd('garageboard');
        const on = await until(A, 180000, (s) => air(s)?.plane === true && air(s)?.model !== air(placed.a)?.model);
        const p0 = (await B.read())?.combat?.seen?.projectiles ?? 0;
        await A.cmd('aircraftfire');
        const shot = await until(B, 60000, (s) => (s?.combat?.seen?.projectiles ?? 0) > p0);
        await check('planes', `A's ${vtol} fires its rockets: B sees them`, on.ok && shot.ok, { A: air(on.state), seen: shot.state?.combat?.seen });
      },
      async quad() {
        // (the quad — --quad, its model's name: a car whose handling says HANDLING_IS_BIKE — out of A's GARAGE in front of
        // A; A gets on (the enter key), seated astride as on a motorbike, launched toward B: it rolls, its copy seen by B;
        // photographed from both)
        const air = (s) => s?.aircraft ?? null;
        const side = offset(PLACES.hotel, 14, -70), other = offset(PLACES.hotel, 14, 70);
        await A.cmd('aircraftinput off');
        await A.cmd(tpCommand(side)); await B.cmd(tpCommand(other));
        await untilBoth(60000, (a, b) => distance(a?.pos, side) < 8 && distance(b?.pos, other) < 4);
        for (let i = 0; i < 4 && (await A.read())?.vehicle; i++) { // (A on foot first: out of the plane of the scenario before)
          await A.cmd(`key ${o.exitKey}`);
          await until(A, 20000, (s) => !s?.vehicle);
        }
        await A.cmd(`garagespawn ${o.quad}`);
        const made = await until(A, 60000, (s) => s?.garage?.last?.ok === true && s.garage.last.model === o.quad);
        let on = { ok: false };
        for (let i = 0; i < 4 && !on.ok; i++) {
          await A.cmd(`key ${o.exitKey}`); // (the enter key, held for the engine's frames)
          on = await until(A, 30000, (s) => air(s)?.quad === true);
        }
        const astride = await until(A, 30000, (s) => air(s)?.astride === true);
        if (!await check('quad', 'the quad out of the GARAGE, A gets on it, seated astride (a motorbike\'s riding pose)', made.ok && on.ok && astride.ok,
          { last: made.state?.garage?.last, aircraft: air(astride.state) })) return;
        await photo('quad-astride', [A]);
        await A.cmd(`ram ${B.slot} 0.35`); await A.cmd('sprint 5');
        const rolls = await until(A, 60000, (s) => air(s)?.kmh > 20);
        const seen = await until(B, 60000, (s) => (s?.near ?? []).some((e) => e?.m === air(rolls.state)?.model && e?.copy === true));
        await check('quad', 'the quad rolls, seen by B', rolls.ok && seen.ok, { A: air(rolls.state), seenByB: seen.ok });
        await photo('quad-rolling', [A, B]);
        await clip('quad-rolling', A, 40);
        await A.cmd('stop');
      },
      async places() {
        // (the shared world — needs --admins: placeat is an administrator's —: A walks into the door of Rosenberg's office —
        // the cutscenes' interior, an area of its own (6) —, B 5 m away; B sees A, then A's area 6 and A's copy hidden;
        // A out by its door: area 0, B sees A again by the door)
        const [A, B] = clients, S = 'places', PL = (s) => s?.places ?? null;
        const ID = String(process.env.PLACES_MMO ?? 'rosenberg-office'), AREA = Number(process.env.PLACES_MMO_AREA ?? 6);
        await A.cmd(`placeat ${ID} door 0`);
        const near = await until(A, 300000, (s) => PL(s)?.nearPlace === ID && PL(s)?.nearDist < 8.5 && PL(s)?.travel === 0);
        if (!await check(S, `A before ${ID}'s door`, near.ok, { places: PL(near.state) })) return;
        const [x, y, z] = vec(PL(near.state).pos);
        await B.cmd(`tp ${x + 2} ${y + 4} ${z}`);
        const him = (s) => (s?.players ?? []).find((p) => p.slot === A.slot) ?? null;
        const seen = await until(B, 300000, (s) => him(s)?.puppet === true && him(s)?.visible === true && him(s)?.dist < 15);
        await check(S, 'B sees A by the door', seen.ok, { A: him(seen.state) });
        await sleep(2000); await photo('places-mmo-before', [A, B]);
        const used = PL(near.state)?.used?.[0] ?? 0;
        await A.cmd('walk 6');
        let inside = await until(A, 300000, (s) => PL(s)?.used?.[0] > used && PL(s)?.travel === 0 && PL(s)?.area === AREA);
        if (!inside.ok) {
          await A.cmd(`placedoor ${ID} 0`);
          inside = await until(A, 300000, (s) => PL(s)?.used?.[0] > used && PL(s)?.travel === 0 && PL(s)?.area === AREA);
        }
        const gone = await until(B, 300000, (s) => him(s)?.area === AREA && him(s)?.visible !== true);
        await check(S, `A through the door: in its area (${AREA}), B sees A's area, A's copy hidden`, inside.ok && gone.ok, { A: PL(inside.state), seenByB: him(gone.state) });
        await sleep(3000); await photo('places-mmo-inside', [A, B]);
        const out = PL(await A.read())?.used?.[0] ?? 0;
        await A.cmd('placenear');
        const outside = await until(A, 300000, (s) => PL(s)?.used?.[0] > out && PL(s)?.travel === 0 && PL(s)?.area === 0);
        const again = await until(B, 300000, (s) => him(s)?.area === 0 && him(s)?.visible === true && him(s)?.puppet === true && him(s)?.dist < 25);
        await check(S, 'A out: the main map, B sees A again by the door', outside.ok && again.ok, { A: PL(outside.state), seenByB: him(again.state) });
        await sleep(2000); await photo('places-mmo-after', [A, B]);
      },
      async islands() {
        // (the shared world on an island — needs --admins: tp —: A on Oleta's road, B 12 m away; B sees A there; the
        // island's pedestrians and cars live around them, each owned by one of the two, a copy on the other)
        const [A, B] = clients, S = 'islands', I = (s) => s?.islands ?? null;
        const at = ISLANDS[0][2];
        await A.cmd(`tp ${at[0]} ${at[1]} ${at[2] + 1}`);
        const there = await until(A, 300000, (s) => I(s)?.zone === 'OLETA' && I(s)?.ground > 0);
        if (!await check(S, 'A on Oleta (its zone)', there.ok, { islands: I(there.state) })) return;
        const [x, y, z] = vec(I(there.state).pos);
        await B.cmd(`tp ${x + 8} ${y + 9} ${z + 1}`);
        const him = (s) => (s?.players ?? []).find((p) => p.slot === A.slot) ?? null;
        const seen = await until(B, 300000, (s) => I(s)?.zone === 'OLETA' && him(s)?.puppet === true && him(s)?.visible === true && him(s)?.dist < 20);
        await check(S, 'B on Oleta sees A there', seen.ok, { A: him(seen.state), B: I(seen.state) });
        await sleep(2000); await photo('islands-mmo-seen', [A, B]);
        const shared = (s) => (s?.near ?? []).filter((e) => distance(e.p, [x, y, z]) < 120);
        const life = await until(B, 400000, (s) => shared(s).some((e) => e.copy === true) || ((s?.owned?.peds ?? 0) + (s?.owned?.vehicles ?? 0) > 0 && shared(s).length > 0));
        const lifeA = await until(A, 120000, (s) => shared(s).length > 0);
        await check(S, 'the island\'s pedestrians and cars around them, shared: owned by one, a copy on the other',
          life.ok && lifeA.ok && [...shared(life.state), ...shared(lifeA.state)].some((e) => e.copy === true),
          { B: shared(life.state).slice(0, 8), A: shared(lifeA.state).slice(0, 8) });
        await sleep(2000); await photo('islands-mmo-life', [A, B]);
      },
      async freesaves() {
        // (the owner's sequence, 2026-11-29: a free game saved from the pause menu, the page reloaded at once — then
        // neither the free mode's "Load Game" nor its "Continue" had it. The save kept in this browser as soon as the
        // engine wrote it (src/ports/profile-keeper.js); after the reload, the main menu's "Continue" takes it up, and its
        // "Load Game" has it — its selector on Free Mode, the latest game's, loaded from its first slot. The saved game told
        // from the game completed at 100 % by its weather, forced by a cheat before the save: a saved game's own)
        const [P] = clients;
        if (!await mainMenuRow('freesaves', 'FES_NGA', '"New Game"')) return;
        await menuRow(P, 1); // (Free Mode: the game completed at 100 %)
        const started = await until(P, 300000, (s) => !!vec(s?.freeMode?.pos) && s?.menuActive === false);
        if (!await check('freesaves', 'the free mode: a player in the city', started.ok, { freeMode: started.state?.freeMode ?? null })) return;
        // (out of the mansion at once — its interior draws at a frame every few seconds here, and the load's fade-in, which
        // the pause menu waits for, counts in the game's time: minutes there —; a teleport has a fade of its own)
        const mansion = vec(started.state.freeMode.pos);
        await P.cmd('teleport 0');
        const out = await until(P, 120000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, mansion) > 20);
        const savedAt = vec(out.state?.freeMode?.pos);
        const forced = (s) => s?.world?.weather?.forced;
        const before = forced(started.state);
        const [code, weather] = before === 3 ? ['CATSANDDOGS', 2] : ['CANTSEEATHING', 3];
        await P.cmd(`cheat ${code}`);
        const marked = await until(P, 60000, (s) => forced(s) === weather);
        if (!await check('freesaves', `the weather forced (${code}): the saved game's mark`, marked.ok, { before, after: forced(marked.state) })) return;
        // (the pause menu, asked once — "menu": the game opens it once its screen has faded in after the load, minutes
        // in the mansion here, where a key a frame held for three is read; Esc again and again would close it as well)
        await P.cmd('menu');
        const pause = await until(P, Math.max(1000, left() - 90000), (s) => s?.menuActive === true);
        if (!await check('freesaves', 'the pause menu', pause.ok, { fade: pause.state?.fade })) return;
        await sleep(1000);
        // (its second row, "Save Game": the save screen, its cursor on Cancel — the ninth row —, then the first slot, Yes)
        await menuRow(P, 1);
        const saveScreen = await until(P, 120000, (s) => s?.menuActive === true && s?.lobbyMenu?.cursor === 8);
        if (!await check('freesaves', 'the pause menu\'s "Save Game": the save screen', saveScreen.ok, { cursor: saveScreen.state?.lobbyMenu?.cursor })) return;
        // (the free mode's saves as they are: a player's account may hold some already — the test's account, from an earlier run)
        const file = /^userfiles\/GTAVCfree\d+\.b$/;
        const earlier = await savedFiles(P, file);
        await sleep(800);
        await menuRow(P, 0); await sleep(1200); // (the first slot; a confirmation when it holds a game)
        await menuRow(P, 2); // (Yes)
        let written = earlier, savedFile = null;
        for (const end = Date.now() + 30000; !savedFile && Date.now() < end;) {
          await sleep(100); written = await savedFiles(P, file);
          savedFile = Object.keys(written.engine).find((p) => written.engine[p] !== earlier.engine[p]) ?? null;
        }
        if (!await check('freesaves', 'the game saved: its file written', !!savedFile, { file: savedFile, earlier: earlier.engine, now: written.engine })) return;
        const at = Date.now(), digest = written.engine[savedFile];
        let kept = written;
        while (kept.kept[savedFile] !== digest && Date.now() - at < 2000) { await sleep(100); kept = await savedFiles(P, file); }
        await check('freesaves', 'the save kept in the browser at once (2 s; before, at the next 10 s save)', kept.kept[savedFile] === digest, { file: savedFile, digest, kept: kept.kept[savedFile] ?? null, ms: Date.now() - at });
        // -- the page reloaded at once: "Continue" takes the save up
        const back = await reload(P);
        if (!await check('freesaves', 'the page reloaded: the game\'s main menu', back.ok, {})) return;
        const there = await savedFiles(P, file);
        await check('freesaves', 'the save put back in the engine\'s files', there.engine[savedFile] === digest, { file: savedFile, digest, there: there.engine[savedFile] ?? null });
        if (!await mainMenuRow('freesaves', 'ORT_CON', '"Continue"')) return;
        const resumed = await until(P, 120000, (s) => !!vec(s?.freeMode?.pos) && s?.menuActive === false);
        // (the saved game: its weather, and its place when the teleport had moved the player out of the mansion)
        const same = (s) => forced(s) === weather && (!savedAt || distance(s?.freeMode?.pos, savedAt) < 10);
        await check('freesaves', '"Continue": the saved game (its weather, its place), not the game completed at 100 %', resumed.ok && same(resumed.state),
          { weather: forced(resumed.state), expected: weather, start: before, pos: vec(resumed.state?.freeMode?.pos), savedAt, mansion });
        // -- reloaded again: "Load Game" lists it — its first row loads it (an empty row does nothing)
        if (!(await reload(P)).ok || !await mainMenuRow('freesaves', 'FES_LOA', '"Load Game"')) return;
        const lists = await until(P, 30000, (s) => s?.pauseSave?.lists === 'free');
        await sleep(1500); await photo('freesaves-load-game');
        await check('freesaves', '"Load Game": its selector on Free Mode (the latest game\'s)', lists.ok, { pauseSave: lists.state?.pauseSave });
        await menuRow(P, 1); await sleep(1200); // (its first slot - under the selector -: the confirmation, when it holds a game)
        await menuRow(P, 2); // (Yes)
        const loaded = await until(P, 120000, (s) => !!vec(s?.freeMode?.pos) && s?.menuActive === false);
        await check('freesaves', '"Load Game": the save listed, loaded from its first row (its weather, its place)', loaded.ok && same(loaded.state),
          { weather: forced(loaded.state), expected: weather, pos: vec(loaded.state?.freeMode?.pos), savedAt });
      },
      async freemods() {
        // (Orthros' mods, the mods' folder in the version: alone, in the free mode — the villa redecorated, where the game
        // completed at 100 % starts; out of it, the HUD and the radar; the garage, its vehicles counted, its added kinds'
        // tabs photographed page by page; an added vehicle and an original one made, entered with the game's key and
        // driven, W held; a weapon in hand; a skin worn and the dressing's grid; fire — the nearby cars blown up by the
        // game's cheat —; water)
        const [P] = clients, steps = new Set(o.modsSteps), meter = (s) => s?.speedometer ?? null;
        if (!await freeGame('freemods')) return;
        // (the mansion photographed once the start's fade is over: the screen not faded — TheCamera's status 0)
        if (steps.has('villa')) { await until(P, 120000, (s) => s?.fade === 0); await sleep(3000); await photo('mods-villa'); }
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        if (steps.has('hud')) { await sleep(4000); await photo('mods-hud'); }
        if (steps.has('map')) {
          // (the teleport's map — the pause menu's, made again from the radar's tiles —: photographed, closed)
          await P.press('Digit9');
          const map = await until(P, 30000, (s) => s?.teleportList === true || s?.teleportView === 'map');
          await sleep(4000); await photo('mods-teleport-map');
          await P.cmd('key ESC');
          await until(P, 20000, (s) => s?.teleportList !== true);
          await check('freemods', '9 opens the teleport\'s map (photographed)', map.ok, { view: map.state?.teleportView });
        }
        if (steps.has('garage')) {
          await P.page.mouse.move(4, 4);
          await P.press('Digit1');
          const open = await until(P, 30000, (s) => garageOf(s)?.open === true && garageOf(s)?.pictures?.shown > 0);
          const count = garageOf(open.state)?.vehicles;
          await check('freemods', `1 opens the garage: the game's 100 vehicles and the ${o.modsVehicles} added`, open.ok && count === 100 + o.modsVehicles, { vehicles: count });
          let last = open.state;
          for (const t of o.modsTabs) {
            await mouseOn(P, garageOf(last), garageOf(last)?.tabs?.[t]);
            await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
            await P.page.mouse.move(4, 4);
            let r = await until(P, 90000, (s) => garageOf(s)?.tab === t && garageOf(s)?.pictures?.shown > 0 && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
            for (let page = 0; page < o.modsPages && r.ok; page++) {
              await sleep(500); await photo(`mods-garage-tab${t}-${page}`);
              const sc = garageOf(r.state)?.scroll;
              if (!sc || sc.at >= sc.max - 1) break;
              await P.cmd('key PGDN');
              await until(P, 20000, (s) => garageOf(s)?.scroll?.at > sc.at + 1 && Math.abs(garageOf(s).scroll.at - garageOf(s).scroll.target) < 1);
              r = await until(P, 90000, (s) => garageOf(s)?.pictures?.shown > 0 && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
            }
            await check('freemods', `the garage's tab ${t}: its pictures made`, r.ok, { tab: garageOf(r.state)?.tab, pictures: garageOf(r.state)?.pictures,
              cards: (garageOf(r.state)?.cards ?? []).map((c) => c[0]) });
            last = r.state ?? last;
          }
          await P.cmd('key ESC');
          await until(P, 20000, (s) => garageOf(s)?.open === false);
        }
        if (steps.has('drive')) {
          // (each at a save point of its own — the teleport's places: the Ocean View's door, two safe houses by a road,
          // the north beach's —, the vehicles left there not in the next one's way; made in front of the player)
          const spots = [[0, [233.5, -1278.45, 11]], [7, [90.8, -806.1, 10.3]], [8, [14.5, -1498.6, 12.2]], [2, [428.4, 609.1, 12]]];
          let k = 0;
          for (const model of [...String(o.modsCar ?? '').split(','), o.modsOriginal].filter(Boolean)) {
            const [place, at] = spots[k++ % spots.length];
            await P.cmd(`teleport ${place}`);
            await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, at) < 6);
            await P.cmd(`garagespawn ${model}`);
            const made = await until(P, 90000, (s) => garageOf(s)?.last?.model === model && garageOf(s)?.last?.ok === true && garageOf(s).last.here > 0);
            if (!await check('freemods', `${model} made in front of the player`, made.ok, { last: garageOf(made.state)?.last })) continue;
            const index = garageOf(made.state).last.index;
            await sleep(2000); await photo(`mods-made-${model}`);
            let inside = { ok: false };
            for (let i = 0; i < 4 && !inside.ok; i++) { await P.cmd(`key ${o.exitKey.toUpperCase()}`); inside = await until(P, 60000, (s) => meter(s)?.model === index); }
            // (driven in a small window — the test machine draws a frame every few seconds at 1280 x 720 in the city —,
            // photographed at 1280 x 720: a few of its frames drawn at that size first)
            await P.page.setViewportSize({ width: 480, height: 300 });
            await P.page.keyboard.down('w');
            const moving = await until(P, 240000, (s) => meter(s)?.model === index && meter(s).actual > 8);
            await P.page.setViewportSize({ width: o.width, height: o.height });
            const u0 = (await P.read())?._page?.updates ?? 0;
            await until(P, 60000, (s) => (s?._page?.updates ?? 0) >= u0 + 3);
            await photo(`mods-drive-${model}`);
            await P.page.keyboard.up('w');
            await check('freemods', `${model}: entered with the game's key, W held drives it`, inside.ok && moving.ok, { meter: meter(moving.state ?? inside.state) });
            await P.page.keyboard.down('s'); // (braked to a stop: the game lets the player out of a stopped vehicle)
            await until(P, 90000, (s) => (meter(s)?.actual ?? 99) < 3);
            await P.page.keyboard.up('s');
            let out = { ok: false };
            for (let i = 0; i < 5 && !out.ok; i++) { await P.cmd(`key ${o.exitKey.toUpperCase()}`); out = await until(P, 90000, (s) => meter(s)?.model === -1); }
            if (!await check('freemods', `out of ${model}`, out.ok, { meter: meter(out.state) })) return;
          }
        }
        if (steps.has('weapon')) {
          // (the M4: the game's weapon type 26 — its rounds grow by the arsenal's 150; read with the arsenal open)
          await P.press('Digit3');
          const open = await until(P, 30000, (s) => arsenalOf(s)?.open === true);
          const before = carried(open.state, M4);
          await P.cmd(`arsenalgive ${o.modsWeapon}`);
          const held = await until(P, 60000, (s) => carried(s, M4) > before);
          await P.cmd('key ESC');
          await until(P, 20000, (s) => arsenalOf(s)?.open === false);
          await sleep(3000); await photo(`mods-weapon-${o.modsWeapon}`);
          await check('freemods', `${o.modsWeapon} given, in hand`, held.ok, { before, after: carried(held.state, M4) });
        }
        if (steps.has('dressing') && o.modsSkin) {
          await P.press('Digit2');
          const grid = await until(P, 30000, (s) => dressOf(s)?.open === true);
          await P.cmd(`dressingpick ${o.modsSkin}`);
          const shown = await until(P, 90000, (s) => dressOf(s)?.pictures?.shown > 0 && dressOf(s).pictures.shownReady === dressOf(s).pictures.shown);
          await sleep(500); await photo(`mods-dressing-${o.modsSkin}`);
          await P.cmd(`dressingwear ${o.modsSkin}`);
          const worn = await until(P, 60000, (s) => dressOf(s)?.open === false);
          await sleep(3000); await photo(`mods-worn-${o.modsSkin}`);
          await check('freemods', `the dressing: ${o.modsSkin}'s card, worn`, grid.ok && shown.ok && worn.ok, { dressing: dressOf(worn.state ?? shown.state) });
        }
        if (steps.has('fire')) {
          await P.cmd('garagespawn admiral');
          await until(P, 60000, (s) => garageOf(s)?.last?.model === 'admiral' && garageOf(s)?.last?.ok === true);
          await P.cmd('cheat BIGBANG');
          await sleep(2500); await photo('mods-fire');
          await sleep(4000); await photo('mods-fire-2');
        }
        if (steps.has('water')) {
          // (places by the sea — the teleport's: the Viceport boatyard, the north beach's —; tp is the shared world's)
          for (const [place, pos] of [[11, [-660, -1477.8, 13]], [4, [529.7, 1272.2, 16.8]], [2, [428.4, 609.1, 12]]]) {
            await P.cmd(`teleport ${place}`);
            await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, pos) < 10);
            await sleep(6000); await photo(`mods-water-${place}`);
          }
        }
      },
      async modsvehicles() {
        // (Orthros' mods in the shared world: an added vehicle made by B from the garage's command, seen by A — the same
        // model, its own number: every player has the same files)
        for (const c of [A, B]) await c.cmd('teleport 0');
        await untilBoth(60000, (a, b) => distance(a?.pos, b?.pos) < 10 && a?.teleporting === false && b?.teleporting === false);
        const car = String(o.modsCar).split(',')[0];
        await B.cmd(`garagespawn ${car}`);
        const made = await until(B, 90000, (s) => garageOf(s)?.last?.model === car && garageOf(s)?.last?.ok === true && garageOf(s)?.last?.here > 0);
        if (!await check('modsvehicles', `B makes ${car} (an added vehicle)`, made.ok, { last: garageOf(made.state)?.last })) return;
        const { index, pos } = garageOf(made.state).last;
        const seen = await until(A, 90000, (s) => (s?.near ?? []).some((e) => e.m === index && e.copy === true && distance(e.p, pos) < 8));
        await sleep(1500); await photo('modsvehicles');
        await check('modsvehicles', `A sees it there (a copy, model ${index})`, seen.ok, { index, pos });
      },
      async freevehicles() {
        // (one page, the free mode, out of the Vercetti mansion — slow to draw on the test machine —: 1 opens
        // the grid over the paused game, the pictures of the cards shown made all the same — the models read by the
        // garage —; the card under the mouse turns its vehicle; S orders by top speed; V shows the list and the grid again)
        const [P] = clients;
        if (!await freeGame('freevehicles')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        await P.press('Digit1');
        const open = await until(P, 30000, (s) => garageOf(s)?.open === true && garageOf(s)?.pictures?.shown > 0);
        if (!await check('freevehicles', '1 opens the garage\'s grid over the paused game, 100 vehicles',
          open.ok && open.state?.paused === true && garageOf(open.state).vehicles >= 100 && garageOf(open.state).view === 'grid',
          { paused: open.state?.paused, vehicles: garageOf(open.state)?.vehicles, view: garageOf(open.state)?.view })) return;
        // (stars an earlier run left — the favourites first under "All", orthros_cards.h — taken off: the cards as listed)
        await clearStars(P, garageOf, 'garagepick');
        await P.cmd('key HOME');
        const pictured = await until(P, 90000, (s) => garageOf(s)?.pictures?.shown > 0 && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
        await check('freevehicles', 'the pictures of the cards shown made, the game paused', pictured.ok && pictured.state?.paused === true,
          { pictures: garageOf(pictured.state)?.pictures, jobs: garageOf(pictured.state)?.jobs, seconds: Math.round((Date.now() - started) / 1000) });
        // (what is special about each vehicle under its card: none under the Banshee's, four-wheel drive under the Comet's)
        const clean = noteOf(pictured.state, 'banshee'), comet = noteOf(pictured.state, 'comet');
        await check('freevehicles', 'under the cards, what is special: nothing under the Banshee\'s, four-wheel drive under the Comet\'s', clean === '' && comet === '4wd', { banshee: clean, comet });
        await photo('garage-grid');
        const g0 = garageOf(pictured.state), pick = cardOf(pictured.state, 'infernus') ?? g0?.cards?.find((c) => c[0] !== g0.selected);
        const lit = await hoverLit(P, garageOf, pick, (a, b) => b?.preview === 'none' && b?.cached === a?.cached);
        await check('freevehicles', `the mouse over a card (${pick?.[0]}) selects it, lit and framed; its picture still, no model asked`, lit.ok, lit.detail);
        await photo('garage-grid-hover');
        // (the keys move the selection — Right: the next card —; C, its next colours: its picture made again)
        const s0 = garageOf(await P.read()), order = (s0?.cards ?? []).map((c) => c[0]), next = order[order.indexOf(s0?.selected) + 1];
        await P.cmd('key RIGHT');
        const keyed = await until(P, 20000, (s) => garageOf(s)?.selected === next && garageOf(s)?.placeOf === next);
        const k0 = garageOf(keyed.state ?? await P.read());
        await P.cmd('key C');
        const painted = await until(P, 60000, (s) => garageOf(s)?.pictures?.made > k0.pictures.made && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown &&
          String(garageOf(s)?.colours) !== String(k0.colours));
        await check('freevehicles', `Right: the next card (${next}) selected; C: its next colours, its picture made again`, keyed.ok && painted.ok,
          { selected: garageOf(keyed.state)?.selected, colours: [k0.colours, garageOf(painted.state)?.colours],
            made: [k0.pictures?.made, garageOf(painted.state)?.pictures?.made] });
        await photo('garage-grid-keyed');
        // (the ambulances' and fire trucks' tab clicked: the fire truck's water cannon and siren; the Rhino — the
        // military kind's — its cannon, proof and blast; the Voodoo's hydraulics; the taxis' jump told when their missions
        // are done — its state shown, not checked)
        await mouseOn(P, garageOf(painted.state ?? keyed.state), garageOf(painted.state ?? keyed.state)?.tabs?.[EMERGENCY]);
        await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
        const service = await until(P, 60000, (s) => garageOf(s)?.tab === EMERGENCY && noteOf(s, 'firetruk') !== null && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
        const has = (s, model, ids) => ids.every((id) => (noteOf(s, model) ?? '').split(',').includes(id));
        await sleep(500); await photo('garage-emergency');
        await P.cmd('garagepick rhino');
        const rhino = await until(P, 30000, (s) => noteOf(s, 'rhino') !== null);
        await check('freevehicles', 'the emergency tab: the fire truck\'s water cannon and siren; the Rhino\'s cannon, proof, blast and missions, under their cards (two lines)',
          service.ok && has(rhino.state, 'rhino', ['cannon', 'proof', 'rams', 'vigilante']) && has(service.state, 'firetruk', ['watercannon', 'siren']),
          { notes: [...(garageOf(service.state)?.notes ?? []), ...(garageOf(rhino.state)?.notes ?? [])] });
        await P.cmd('garagepick voodoo');
        const voodoo = await until(P, 20000, (s) => has(s, 'voodoo', ['hydraulics']));
        await P.cmd('garagepick taxi');
        const taxi = await until(P, 20000, (s) => noteOf(s, 'taxi') !== null);
        await check('freevehicles', 'the Voodoo\'s hydraulics under its card', voodoo.ok, { voodoo: noteOf(voodoo.state, 'voodoo'), taxi: noteOf(taxi.state, 'taxi') });
        await P.cmd('key S');
        const fast = await until(P, 60000, (s) => garageOf(s)?.sort === 'speed' && garageOf(s)?.pictures?.shown > 0 && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
        await check('freevehicles', 'S orders the cards by top speed, their pictures made', fast.ok, { sort: garageOf(fast.state)?.sort, first: garageOf(fast.state)?.cards?.[0]?.[0] });
        await photo('garage-grid-speed');
        await P.cmd('key V');
        const list = await until(P, 60000, (s) => garageOf(s)?.view === 'list' && garageOf(s)?.open === true && garageOf(s)?.preview === 'ready' && garageOf(s)?.panel?.[2] > 0);
        // (the list's preview turning — the owner's: the list's may turn, the grid's not —: its angle and its pixels a
        // second and a half of the engine's frames apart)
        const turning = await changesOver(P, garageOf, (s) => garageOf(s)?.panel, (s) => garageOf(s)?.turn);
        await photo('garage-list');
        // (V: the next view — the grid, the list, Vice Extended's tuning since plus-r28 —, until the grid again)
        let back = { ok: false };
        for (let i = 0; i < 3 && !back.ok; i++) {
          await P.cmd('key V');
          back = await until(P, 20000, (s) => garageOf(s)?.view === (i < 2 ? ['tuning', 'grid'][i] : 'grid') && garageOf(s)?.open === true);
          if (back.ok && garageOf(back.state).view !== 'grid') back = { ok: false };
        }
        await check('freevehicles', 'V shows the list, its preview turning, then the grid again', list.ok && turning.ok && back.ok,
          { list: list.ok, grid: back.ok, ...turning.detail });
      },
      async freevext() {
        // (one page, the free mode, out of the mansion: THUGSTOOLS' Ruger aimed freely while walking — the keys and the
        // mouse as a player does it —, V's fourth view the first person and back: Vice Extended's, in a game of one's own)
        const [P] = clients;
        const V = (s) => s?.vext ?? {};
        const RUGER = 27;
        // (V held until the camera's mode changes: a short press is lost at this machine's frame rate)
        const holdV = async () => {
          const m0 = V(await P.read()).camMode;
          await P.page.keyboard.down('KeyV');
          const r = await until(P, 15000, (s) => V(s).camMode !== m0);
          await P.page.keyboard.up('KeyV');
          await sleep(500);
          return r;
        };
        if (!await freeGame('freevext')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        await mouseHome(P);
        await P.cmd('cheat THUGSTOOLS');
        let armed = await until(P, 15000, (s) => V(s).weapon === RUGER);
        for (let i = 0; i < 12 && !armed.ok; i++) { await P.page.mouse.wheel(0, 120); armed = await until(P, 4000, (s) => V(s).weapon === RUGER); }
        if (!await check('freevext', 'the Ruger in hand (THUGSTOOLS, the wheel)', armed.ok, { vext: V(armed.state) })) return;
        await P.page.mouse.down({ button: 'right' });
        const from = (await P.read())?.freeMode?.pos;
        await P.page.keyboard.down('KeyW');
        const walking = await until(P, 60000, (s) => V(s).aiming === true && (V(s).anims ?? []).some((a) => a.startsWith('GunMove_')) && distance(s?.freeMode?.pos, from) > 1);
        await check('freevext', 'the Ruger aimed freely (right button) while walking (W): GunMove, the player moves', walking.ok,
          { vext: V(walking.state), moved: distance(walking.state?.freeMode?.pos, from) });
        await photo('freevext-aim-walk');
        await P.page.keyboard.up('KeyW');
        await P.page.mouse.up({ button: 'right' });
        // (Left Alt, the walk: its press and release kept from the browser — a Windows browser's menu —, the game reads it)
        await P.pageCall(() => { window.__altSeen = []; for (const t of ['keydown', 'keyup']) window.addEventListener(t, (e) => { if (e.key === 'Alt') window.__altSeen.push([t, e.defaultPrevented]); }); });
        await P.page.keyboard.down('AltLeft');
        const walkKey = await until(P, 20000, (s) => V(s).walk?.walkKey === true);
        await P.page.keyboard.up('AltLeft');
        const altSeen = await P.pageCall(() => window.__altSeen);
        await check('freevext', 'Left Alt: the walk key read by the game, its press and release kept from the browser',
          walkKey.ok && altSeen.length >= 2 && altSeen.every(([, prevented]) => prevented), { walkKey: V(walkKey.state).walk?.walkKey, altSeen });
        let fp = { ok: false };
        for (let i = 0; i < 5 && !fp.ok; i++) { await holdV(); fp = await until(P, 3000, (s) => V(s).firstPerson === true); }
        await check('freevext', 'V\'s fourth view: the first person', fp.ok, { vext: V(fp.state) });
        if (fp.ok) {
          await P.page.mouse.down({ button: 'right' });
          await until(P, 15000, (s) => V(s).aiming === true);
          await photo('freevext-first-person-aim');
          await P.page.mouse.up({ button: 'right' });
          await sleep(1000);
          const back = await holdV();
          await check('freevext', 'V again: back to the third person', back.ok && V(back.state).firstPerson === false, { vext: V(back.state) });
        }
      },
      async freenewweapons() {
        // (one page, the free mode: the game completed at 100 % loads — the original save —; the arsenal lists the game's
        // weapons and Orthros' — the heavy weapons' tab photographed —; some given, one in hand photographed; the
        // inventory shows them; the game saved, the page reloaded, "Continue": kept)
        const [P] = clients;
        if (!await freeGame('freenewweapons')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        const photo720 = async (label) => {
          await P.page.setViewportSize({ width: 1280, height: 720 });
          const u0 = (await P.read())?._page?.updates ?? 0;
          await until(P, 60000, (s) => (s?._page?.updates ?? 0) >= u0 + 3);
          await photo(label, [P]);
          await P.page.setViewportSize({ width: o.width, height: o.height });
        };
        await P.press('Digit3');
        const open = await until(P, 60000, (s) => arsenalOf(s)?.open === true && arsenalOf(s)?.pictures?.shown > 0);
        if (!await check('freenewweapons', '3 opens the arsenal: the game\'s 33 weapons and Orthros\' (46 or more: 52 less the 4 hidden)',
          open.ok && arsenalOf(open.state).weapons >= 79, { weapons: arsenalOf(open.state)?.weapons })) return;
        // (a tab clicked — again while the game, at a frame a second or less here, has not taken it —, then its pictures
        // left to be made: every model of the tab read, none failed)
        const tabClick = async (tab) => {
          for (let i = 0; i < 4; i++) {
            await mouseOn(P, arsenalOf(open.state), arsenalOf(open.state).tabs[tab]);
            await P.page.mouse.down(); await sleep(400); await P.page.mouse.up();
            if ((await until(P, 20000, (s) => arsenalOf(s)?.tab === tab)).ok) return;
          }
        };
        const madeAll = (s) => arsenalOf(s).pictures.shownReady === arsenalOf(s).pictures.shown || (arsenalOf(s).models?.failed ?? 0) > 0;
        await tabClick(HEAVY);
        const heavy = await until(P, 300000, (s) => arsenalOf(s)?.tab === HEAVY && arsenalCard(s, 'rpg7') && arsenalCard(s, 'm72law') && madeAll(s));
        await check('freenewweapons', 'the heavy weapons\' tab: the RPG-7, the M72 LAW… beside the game\'s, their pictures made (no model failed)',
          heavy.ok && (arsenalOf(heavy.state).models?.failed ?? 0) === 0,
          { cards: (arsenalOf(heavy.state)?.cards ?? []).map((c) => c[0]), pictures: arsenalOf(heavy.state)?.pictures, models: arsenalOf(heavy.state)?.models });
        await P.page.mouse.move(4, 4);
        await photo720('newweapons-arsenal-heavy');
        await tabClick(RIFLES);
        const rifles = await until(P, 300000, (s) => arsenalOf(s)?.tab === RIFLES && arsenalCard(s, 'ak47') && madeAll(s));
        await P.page.mouse.move(4, 4);
        await photo720('newweapons-arsenal-rifles');
        await check('freenewweapons', 'the assault rifles\' tab: the AK-47, the M16 Little Friend… beside the M4 and the Kruger, their pictures made (no model failed)',
          rifles.ok && !!arsenalCard(rifles.state, 'm16gl') && (arsenalOf(rifles.state).models?.failed ?? 0) === 0,
          { cards: (arsenalOf(rifles.state)?.cards ?? []).map((c) => c[0]), pictures: arsenalOf(rifles.state)?.pictures, models: arsenalOf(rifles.state)?.models });
        const typeOf = {};
        for (const id of ['ak47', 'flaregun', 'rpg7', 'm16gl']) {
          await P.cmd(`arsenalgive ${id}`);
          const r = await until(P, 240000, (s) => arsenalOf(s)?.last?.weapon === id && arsenalOf(s)?.last?.ok === true && arsenalOf(s)?.held >= 48);
          typeOf[id] = r.ok ? arsenalOf(r.state).held : null;
        }
        await check('freenewweapons', 'four given (AK-47, flare gun, RPG-7, M16 Little Friend): Orthros\' types, carried',
          Object.values(typeOf).every((t) => t >= 48), { types: typeOf, carried: arsenalOf(await P.read())?.carried });
        // (one weapon a slot, as the game's: the M16, an assault rifle too, took the AK-47's place)
        const kept = ['flaregun', 'rpg7', 'm16gl'].map((id) => typeOf[id]);
        await P.cmd('key ESC');
        await until(P, 20000, (s) => arsenalOf(s)?.open === false);
        // (the player turned towards the camera — back, the game's S, held a few frames —: the weapon seen in his hands)
        await P.cmd('arsenalgive m16gl');
        await until(P, 60000, (s) => arsenalOf(s)?.held === typeOf.m16gl);
        await P.page.keyboard.down('s');
        const u0 = (await P.read())?._page?.updates ?? 0;
        await until(P, 30000, (s) => (s?._page?.updates ?? 0) >= u0 + 8);
        await P.page.keyboard.up('s');
        await sleep(2500);
        await photo720('newweapons-in-hand');
        const inv = await openInventory(P, (s) => !!invCard(s, typeOf.m16gl));
        await check('freenewweapons', 'the inventory: a card for each carried (the M16 in the AK-47\'s place)', inv.ok && kept.every((t) => !!invCard(inv.state, t)) && !invCard(inv.state, typeOf.ak47),
          { cards: (invOf(inv.state)?.weapons ?? []).map((c) => c[1]) });
        await photo720('newweapons-inventory');
        await closeInventory(P);
        // -- saved from the pause menu (as freesaves), the page reloaded, "Continue": kept
        await P.cmd('menu');
        const pause = await until(P, Math.max(1000, left() - 90000), (s) => s?.menuActive === true);
        if (!await check('freenewweapons', 'the pause menu', pause.ok, {})) return;
        await sleep(1000);
        await menuRow(P, 1);
        const saveScreen = await until(P, 30000, (s) => s?.menuActive === true && s?.lobbyMenu?.cursor === 8);
        if (!await check('freenewweapons', 'its "Save Game": the save screen', saveScreen.ok, { cursor: saveScreen.state?.lobbyMenu?.cursor })) return;
        const file = /^userfiles\/GTAVCfree\d+\.b$/;
        const earlier = await savedFiles(P, file);
        await sleep(800);
        await menuRow(P, 0); await sleep(1200);
        await menuRow(P, 2);
        let savedFile = null;
        for (const end = Date.now() + 30000; !savedFile && Date.now() < end;) {
          await sleep(200);
          const written = await savedFiles(P, file);
          savedFile = Object.keys(written.engine).find((p) => written.engine[p] !== earlier.engine[p]) ?? null;
        }
        if (!await check('freenewweapons', 'the game saved with Orthros\' weapons', !!savedFile, { file: savedFile })) return;
        await sleep(3000);
        if (!(await reload(P)).ok || !await mainMenuRow('freenewweapons', 'ORT_CON', '"Continue"')) return; // (that save)
        const resumed = await until(P, 300000, (s) => !!vec(s?.freeMode?.pos) && s?.menuActive === false &&
          kept.every((t) => (s?.weapons ?? arsenalOf(s)?.carried ?? []).some((w) => w[0] === t)));
        await check('freenewweapons', 'reloaded, "Continue": the saved game, its Orthros weapons kept', resumed.ok,
          { weapons: resumed.state?.weapons ?? arsenalOf(resumed.state)?.carried, types: typeOf });
      },
      async freearsenal() {
        // (one page, the free mode, out of the Vercetti mansion: 3 opens the arsenal's grid over the paused game, the
        // pictures of the cards shown made; the heavy weapons' tab, the minigun turning under the mouse, its click gives
        // it — the grid stays —; S orders by damage; Esc closes it, the minigun in hand)
        const [P] = clients;
        if (!await freeGame('freearsenal')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        const before = carried(await P.read(), MINIGUN);
        await P.press('Digit3');
        const open = await until(P, 30000, (s) => arsenalOf(s)?.open === true && arsenalOf(s)?.pictures?.shown > 0);
        if (!await check('freearsenal', '3 opens the arsenal\'s grid over the paused game, the game\'s 33 weapons and Orthros\' (plus-r27)',
          open.ok && open.state?.paused === true && arsenalOf(open.state).weapons >= 33, { paused: open.state?.paused, weapons: arsenalOf(open.state)?.weapons })) return;
        const pictured = await until(P, 90000, (s) => arsenalOf(s)?.pictures?.shown > 0 && arsenalOf(s).pictures.shownReady === arsenalOf(s).pictures.shown);
        await check('freearsenal', 'the pictures of the cards shown made, the game paused', pictured.ok && pictured.state?.paused === true,
          { pictures: arsenalOf(pictured.state)?.pictures, models: arsenalOf(pictured.state)?.models, seconds: Math.round((Date.now() - started) / 1000) });
        const told = kindsTold(pictured.state);
        await check('freearsenal', 'each kind\'s tab and heading tell the weapon carried of it (a check and its name, a dash when none)', told.ok, told.detail);
        await photo('arsenal-grid');
        // (the brass knuckles — the bare hands' weapon slot — among the melee weapons: 11 in their tab)
        await mouseOn(P, arsenalOf(pictured.state), arsenalOf(pictured.state).tabs[MELEE]);
        await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
        const melee = await until(P, 20000, (s) => arsenalOf(s)?.tab === MELEE && arsenalCard(s, 'brassknuckle'));
        await check('freearsenal', 'the melee tab: the game\'s 11 weapons at least, the brass knuckles among them', melee.ok && arsenalOf(melee.state).cards.length >= 11,
          { cards: (arsenalOf(melee.state)?.cards ?? []).map((c) => c[0]) });
        await mouseOn(P, arsenalOf(pictured.state), arsenalOf(pictured.state).tabs[HEAVY]);
        await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
        const heavy = await until(P, 30000, (s) => arsenalOf(s)?.tab === HEAVY && arsenalCard(s, 'minigun') && arsenalOf(s).pictures.shownReady === arsenalOf(s).pictures.shown);
        if (!await check('freearsenal', 'the heavy weapons\' tab clicked shows their cards', heavy.ok,
          { tab: arsenalOf(heavy.state)?.tab, cards: (arsenalOf(heavy.state)?.cards ?? []).map((c) => c[0]) })) return;
        const lit = await hoverLit(P, arsenalOf, arsenalCard(heavy.state, 'minigun'), (a, b) => JSON.stringify(b?.models) === JSON.stringify(a?.models));
        await check('freearsenal', 'the mouse over a card (minigun) selects it, lit and framed; its picture still, no model asked', lit.ok, lit.detail);
        await photo('arsenal-heavy-hover');
        await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
        const given = await until(P, 30000, (s) => arsenalOf(s)?.held === MINIGUN && arsenalOf(s)?.last?.ok === true && arsenalOf(s)?.last?.weapon === 'minigun' &&
          carried(s, MINIGUN) >= Math.max(0, before) + 500 && arsenalOf(s)?.open === true && kindOf(s, HEAVY)?.carried === 'minigun' && kindOf(s, HEAVY)?.tabNote === 'minigun');
        await check('freearsenal', 'its click gives the minigun, 500 rounds more, in hand, the grid still open, the heavy weapons\' tab telling it',
          given.ok,
          { last: arsenalOf(given.state)?.last, held: arsenalOf(given.state)?.held, carried: arsenalOf(given.state)?.carried, before, open: arsenalOf(given.state)?.open,
            heavy: kindOf(given.state, HEAVY) });
        await photo('arsenal-heavy-given');
        await P.cmd('key S');
        const strongest = await until(P, 30000, (s) => arsenalOf(s)?.choice?.[0] === 1 && arsenalOf(s)?.cards?.[0]?.[0] === 'minigun');
        await check('freearsenal', 'S orders them by damage: the heavy weapons\' strongest first (the minigun)', strongest.ok,
          { choice: arsenalOf(strongest.state)?.choice, first: arsenalOf(strongest.state)?.cards?.map((c) => c[0]) });
        await P.cmd('key ESC');
        const closed = await until(P, 20000, (s) => arsenalOf(s)?.open === false && s?.paused === false && arsenalOf(s)?.held === MINIGUN);
        await check('freearsenal', 'Esc closes it, the game going on, the minigun in hand', closed.ok,
          { open: arsenalOf(closed.state)?.open, paused: closed.state?.paused, held: arsenalOf(closed.state)?.held });
      },
      async freecollections() {
        // (one page, the free mode, out of the mansion: the grids' favourites and extensions — orthros_cards.h, API 6 —:
        // the garage's kinds by type (helicopters and planes apart; a helicopter without four-wheel drive; no vehicle its
        // data contradict — the engine's audit), a star put by a click and taken off from the other copy, Space on the
        // selected card, the favourites first under "All", the extension filter (the game's own, VCS; X the next) and
        // the badges; the dressing's (the five outfits of the fan-made extension, a star) and the arsenal's (Orthros'
        // weapons by extension, a star); the page reloaded: the favourites back from the profile's file — then taken
        // off, the QA account's profile as before)
        const [P] = clients, G = garageOf, D = dressOf, A = arsenalOf, S = 'freecollections';
        if (!await freeGame(S)) return;
        await closeGrids(P);
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        const click = (g, place) => clickOn(P, g, place), ready = gridReady;
        const names = (of, s) => (of(s)?.cards ?? []).map((c) => c[0]);
        const exts = (of, s) => (of(s)?.cards ?? []).map((c) => c[6]);
        const favs = (of, s) => of(s)?.favourites ?? [];
        const card = (of, s, name) => (of(s)?.cards ?? []).find((c) => c[0] === name) ?? null;
        const clear = (of, pick) => clearStars(P, of, pick);
        async function tab(of, t) {
          const s0 = await P.read();
          await click(of(s0), of(s0)?.tabs?.[t]);
          return until(P, 90000, (s) => of(s)?.tab === t && ready(of)(s));
        }
        const filter = (of, value) => pickFilter(P, of, value);
        await P.press('Digit1');
        // (sorted by name — an order another scenario left, by speed, kept for the session: its "Name" button clicked,
        // S toggles)
        for (let i = 0; i < 3; i++) {
          const g = await until(P, 30000, (s) => G(s)?.open === true && (G(s)?.sorts?.[0]?.[2] ?? 0) > 0);
          if (G(g.state)?.choice?.[0] === 0) break;
          await clickOn(P, G(g.state), G(g.state).sorts[0]);
          await until(P, 20000, (s) => G(s)?.choice?.[0] === 0);
        }
        const open = await until(P, 120000, (s) => G(s)?.open === true && G(s)?.choice?.[0] === 0 && ready(G)(s));
        if (!await check(S, '1 opens the garage: 246 vehicles, none its data contradict (the engine\'s audit of kinds and notes)',
          open.ok && G(open.state).vehicles >= 246 && Array.isArray(G(open.state).audit) && G(open.state).audit.length === 0,
          { vehicles: G(open.state)?.vehicles, audit: G(open.state)?.audit })) return;
        await clear(G, 'garagepick');
        // (helicopters and planes apart; a helicopter's notes without four-wheel drive; its badge)
        const helis = await tab(G, HELICOPTERS), heli = noteOf(helis.state, 'vcsambul');
        await check(S, 'the helicopters\' tab: the game\'s and VCS\'s, no plane; the Air Ambulance without four-wheel drive, its VCS badge',
          helis.ok && ['maverick', 'hunter', 'vcsambul', 'vcschopp'].every((n) => names(G, helis.state).includes(n)) &&
          !names(G, helis.state).some((n) => ['hydra', 'skimmer', 'shamal'].includes(n)) && heli !== null && !heli.split(',').includes('4wd') &&
          card(G, helis.state, 'vcsambul')?.[6] === 'vcs' && card(G, helis.state, 'maverick')?.[6] === '',
          { cards: names(G, helis.state), notes: G(helis.state)?.notes });
        await photo('garage-helicopters');
        const planes = await tab(G, PLANES);
        await check(S, 'the planes\' tab: the Skimmer, the Hydra, the Shamal, the Dodo, the biplane; no helicopter',
          planes.ok && ['skimmer', 'hydra', 'shamal', 'sadodo', 'biplane'].every((n) => names(G, planes.state).includes(n)) && !names(G, planes.state).includes('maverick'),
          { cards: names(G, planes.state) });
        // (a star put by a click on the Infernus' card under "All": a favourite, first under its own heading, the card
        // kept where it was, not chosen; taken off from its favourites' copy)
        await tab(G, 0);
        await P.cmd('garagepick infernus');
        // (its card where the pick glided it: selected, the grid still over two states a second and a half apart — a
        // state read before the pick showed it elsewhere)
        let shown = { ok: false };
        for (let i = 0; i < 10 && !shown.ok; i++) {
          const a = await until(P, 30000, (s) => G(s)?.selected === 'infernus' && card(G, s, 'infernus')?.[7]?.[2] > 0 && ready(G)(s));
          await sleep(1500);
          const b = await P.read();
          shown = { ok: a.ok && ready(G)(b) && String(card(G, a.state, 'infernus')) === String(card(G, b, 'infernus')), state: b };
        }
        const before = shown.ok ? card(G, shown.state, 'infernus') : null;
        if (before) await click(G(shown.state), before[7]);
        const starred = await until(P, 20000, (s) => favs(G, s).includes('infernus') && G(s)?.scroll?.at === G(s)?.scroll?.target);
        const kept = (G(starred.state)?.cards ?? []).some((c) => c[0] === 'infernus' && Math.abs(c[2] - (before?.[2] ?? -99)) < 2);
        await check(S, 'a click on the Infernus\' star: a favourite, first under "All" under its own heading, its card where it was, not chosen',
          starred.ok && G(starred.state).first?.[0] === '#favourites' && G(starred.state).first?.[1] === 'infernus' && kept &&
          G(starred.state).open === true && G(starred.state).last?.model === G(shown.state)?.last?.model,
          { first: G(starred.state)?.first?.slice(0, 4), favourites: favs(G, starred.state), kept });
        await P.cmd('key HOME');
        const top = await until(P, 30000, (s) => G(s)?.scroll?.at === 0 && G(s)?.cards?.[0]?.[0] === 'infernus' && ready(G)(s));
        if (top.ok) await click(G(top.state), G(top.state).cards[0][7]);
        const unstarred = await until(P, 20000, (s) => !favs(G, s).includes('infernus') && G(s)?.first?.[0] !== '#favourites');
        await check(S, 'its star taken off from the favourites\' copy: no favourite, no heading of theirs',
          top.ok && unstarred.ok, { first: G(unstarred.state)?.first?.slice(0, 3), favourites: favs(G, unstarred.state) });
        // (Space on the selected card: three favourites, the "All" tab photographed with them first)
        for (const model of ['comet', 'vcsambul', 'rdelorea']) {
          await P.cmd(`garagepick ${model}`);
          await until(P, 10000, (s) => G(s)?.selected === model);
          await P.cmd('key SPACE');
          await until(P, 10000, (s) => favs(G, s).includes(model));
        }
        await P.cmd('key HOME');
        const three = await until(P, 60000, (s) => favs(G, s).length === 3 && G(s)?.scroll?.at === 0 && G(s)?.first?.[0] === '#favourites' && ready(G)(s));
        await check(S, 'Space on the selected card: the Comet, the Air Ambulance and the DeLorean favourites, first under "All"',
          three.ok && ['comet', 'vcsambul', 'rdelorea'].every((m) => G(three.state).first.slice(1, 4).includes(m)), { first: G(three.state)?.first?.slice(0, 6) });
        await sleep(500); await photo('garage-all-favourites');
        // (the extension filter: the game's own — no badge —, then Vice City Stories alone — the favourites' heading too —;
        // X the next extension; every one again)
        const native = await filter(G, 'native');
        await check(S, 'the filter "Native": the game\'s own vehicles only, no badge',
          native.ok && exts(G, native.state).length > 0 && exts(G, native.state).every((e) => e === ''),
          { cards: names(G, native.state), options: G(native.state)?.filter?.options?.map((x) => [x[0], x[1]]) });
        const vcs = await filter(G, 'vcs');
        await check(S, 'the filter "Vice City Stories": its 16 vehicles only, each with its badge; the favourites\' heading with the Air Ambulance alone',
          vcs.ok && exts(G, vcs.state).length > 0 && exts(G, vcs.state).every((e) => e === 'vcs') && G(vcs.state).first?.[0] === '#favourites' &&
          G(vcs.state).first?.[1] === 'vcsambul' && G(vcs.state).filter.options.find((x) => x[0] === 'vcs')?.[1] === 16,
          { cards: names(G, vcs.state), first: G(vcs.state)?.first?.slice(0, 4) });
        await sleep(500); await photo('garage-filter-vcs');
        const order = (G(vcs.state)?.filter?.options ?? []).map((x) => x[0]), next = order[order.indexOf('vcs') + 1];
        await P.cmd('key X');
        const xed = await until(P, 30000, (s) => G(s)?.filter?.value === next && ready(G)(s));
        await check(S, `X: the next extension (${next})`, xed.ok && exts(G, xed.state).every((e) => e === next), { value: G(xed.state)?.filter?.value });
        const all = await filter(G, 'all');
        await check(S, 'the filter "All" again', all.ok, { value: G(all.state)?.filter?.value });
        await P.cmd('key ESC');
        await until(P, 20000, (s) => G(s)?.open === false);
        // (the dressing: the fan-made outfits by the filter, each with its badge; one's star)
        await P.press('Digit2');
        const dOpen = await until(P, 30000, (s) => D(s)?.open === true && ready(D)(s));
        await clear(D, 'dressingpick');
        const dOptions = (D(dOpen.state)?.filter?.options ?? []).map((x) => x[0]);
        const outfits = await filter(D, 'mods');
        const lcsSuit = outfits.ok ? card(D, outfits.state, 'plylcs') : null;
        if (lcsSuit) await click(D(outfits.state), lcsSuit[7]);
        const dStar = await until(P, 20000, (s) => favs(D, s).includes('plylcs'));
        await check(S, 'the dressing: its filter (the game\'s own, the HD pedestrians, the fan-made outfits); "Mods": the five outfits, badged; a star on one',
          dOpen.ok && ['native', 'hdpeds', 'mods'].every((v) => dOptions.includes(v)) && outfits.ok && names(D, outfits.state).length === 5 &&
          exts(D, outfits.state).every((e) => e === 'mods') && dStar.ok,
          { options: dOptions, cards: names(D, outfits.state), favourites: favs(D, dStar.state) });
        await sleep(500); await photo('dressing-filter-mods');
        await filter(D, 'all');
        await P.cmd('key ESC');
        await until(P, 20000, (s) => D(s)?.open === false);
        // (the arsenal: Orthros' weapons by extension — San Andreas' —, Space on the M4: a favourite first under "All")
        await P.press('Digit3');
        const aOpen = await until(P, 30000, (s) => A(s)?.open === true && ready(A)(s));
        await clear(A, 'arsenalpick');
        const sa = await filter(A, 'sa');
        await check(S, 'the arsenal\'s filter "San Andreas": its weapons only, each with its badge',
          aOpen.ok && sa.ok && exts(A, sa.state).length > 0 && exts(A, sa.state).every((e) => e === 'sa'),
          { cards: names(A, sa.state), options: A(sa.state)?.filter?.options?.map((x) => [x[0], x[1]]) });
        await sleep(500); await photo('arsenal-filter-sa');
        await filter(A, 'all');
        await P.cmd('arsenalpick m4');
        await until(P, 10000, (s) => A(s)?.selected === 'm4');
        await P.cmd('key SPACE');
        await P.cmd('key HOME');
        const aStar = await until(P, 30000, (s) => favs(A, s).includes('m4') && A(s)?.first?.[0] === '#favourites' && A(s)?.first?.[1] === 'm4' && ready(A)(s));
        await check(S, 'the arsenal: Space on the M4, a favourite first under "All"', aStar.ok, { first: A(aStar.state)?.first?.slice(0, 4) });
        await sleep(500); await photo('arsenal-favourites');
        await P.cmd('key ESC');
        await until(P, 20000, (s) => A(s)?.open === false);
        // (the favourites' file kept in the profile — IndexedDB — then the page reloaded: the stars back)
        const file = /orthros_favourites\.txt$/;
        let saved = await savedFiles(P, file);
        for (const at = Date.now(); Date.now() - at < 15000; saved = await savedFiles(P, file)) {
          const [path0] = Object.keys(saved.engine);
          if (path0 && saved.kept[path0] === saved.engine[path0]) break;
          await sleep(300);
        }
        const [favPath] = Object.keys(saved.engine);
        if (!await check(S, 'the favourites\' file in the profile (IndexedDB), as the engine wrote it', !!favPath && saved.kept[favPath] === saved.engine[favPath], saved)) return;
        await reload(P);
        if (!await freeGame(S)) return;
        await P.press('Digit1');
        const back = await until(P, 120000, (s) => G(s)?.open === true && Array.isArray(G(s)?.favourites));
        const gBack = favs(G, back.state);
        await P.cmd('key ESC');
        await until(P, 20000, (s) => G(s)?.open === false);
        await P.press('Digit2');
        const dBack = await until(P, 60000, (s) => D(s)?.open === true);
        const dFavs = favs(D, dBack.state);
        await clear(D, 'dressingpick');
        await P.cmd('key ESC');
        await until(P, 20000, (s) => D(s)?.open === false);
        await P.press('Digit3');
        const aBack = await until(P, 60000, (s) => A(s)?.open === true);
        const aFavs = favs(A, aBack.state);
        await clear(A, 'arsenalpick');
        await P.cmd('key ESC');
        await until(P, 20000, (s) => A(s)?.open === false);
        await P.press('Digit1');
        await until(P, 60000, (s) => G(s)?.open === true);
        const cleared = await clear(G, 'garagepick');
        await P.cmd('key ESC');
        await check(S, 'the page reloaded: the garage\'s, the dressing\'s and the arsenal\'s favourites back (then taken off)',
          back.ok && ['comet', 'vcsambul', 'rdelorea'].every((m) => gBack.includes(m)) && dFavs.includes('plylcs') && aFavs.includes('m4') && cleared,
          { garage: gBack, dressing: dFavs, arsenal: aFavs, opened: [back.ok, dBack.ok, aBack.ok], cleared });
      },
      async freepictures() {
        // (one page, the free mode, out of the mansion: every card's picture of the three grids — the ARSENAL, the
        // dressing, the garage — and of a Sabre's tuning made and read back by orthros_cards.cpp's survey ("cardssurvey
        // on"): none given up on — its model absent, refused or too slow —, none empty or a speck — framed wrong —; the
        // spiked bat's card photographed: 2026-12-01, its two stray vertices made its picture a speck; the offline half
        // is mods.py's item_problems)
        const [P] = clients;
        if (!await freeGame('freepictures')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        await P.cmd('cardssurvey on');
        const tuneOf = (s) => garageOf(s)?.tune ?? null;
        const done = (of) => (s) => {
          const v = of(s)?.survey;
          return !!v && v.items > 0 && v.counts.pending === 0 && v.read + v.counts.failed >= v.items;
        };
        // (its first tab, "All", clicked if another is shown — the survey's cards are those the grid lists —, every
        // picture then left to be made; a card drawn wrong — given up on, a speck, not made — chosen by its pick command
        // and photographed, the first two)
        const survey = async (name, of, open, pick) => {
          for (let i = 0; i < 4 && open.ok && of(await P.read())?.tab !== 0; i++) {
            const g = of(await P.read());
            await mouseOn(P, g, g.tabs[0]);
            await P.page.mouse.down(); await sleep(300); await P.page.mouse.up();
            await until(P, 15000, (s) => of(s)?.tab === 0);
          }
          const r = open.ok ? await until(P, 900000, (s) => of(s)?.tab === 0 && done(of)(s)) : open;
          const v = of(r.state)?.survey ?? null;
          await check('freepictures', `${name}: every card's picture made and read back — none given up on, none empty or a speck`,
            r.ok && v?.counts.failed === 0 && v?.counts.small === 0, { survey: v, tab: of(r.state)?.tab, filter: of(r.state)?.filter?.value, seconds: Math.round((Date.now() - started) / 1000) });
          const wrong = [...(v?.failed ?? []), ...(v?.small ?? []), ...(v?.pending ?? [])].map((w) => w[0]).filter(Boolean);
          for (const id of pick ? wrong.slice(0, 2) : []) {
            await P.cmd(`${pick} ${id}`); await sleep(4000);
            await P.page.mouse.move(4, 4); await sleep(800); await photo(`pictures-${pick}-${id}`);
          }
          return r;
        };
        // (the ARSENAL, then its spiked bat's card shown — the melee weapons' tab — and photographed)
        await P.page.mouse.move(4, 4);
        await P.press('Digit3');
        const arsenal = await survey('the ARSENAL', arsenalOf, await until(P, 60000, (s) => arsenalOf(s)?.open === true && !!arsenalOf(s)?.survey), 'arsenalpick');
        if (arsenal.ok) {
          await P.cmd('arsenalpick spikedbat');
          const bat = await until(P, 30000, (s) => !!arsenalCard(s, 'spikedbat') && arsenalOf(s).pictures.shownReady === arsenalOf(s).pictures.shown);
          await P.page.mouse.move(4, 4); await sleep(800); await photo('pictures-arsenal-spikedbat');
          await check('freepictures', 'the spiked bat\'s card shown, its picture made', bat.ok, { card: arsenalCard(bat.state, 'spikedbat') });
        }
        await P.cmd('key ESC'); await until(P, 20000, (s) => arsenalOf(s)?.open === false);
        // (the dressing)
        await P.press('Digit2');
        await survey('the dressing', dressOf, await until(P, 60000, (s) => dressOf(s)?.open === true && !!dressOf(s)?.survey), 'dressingpick');
        await P.press('Digit2'); await until(P, 20000, (s) => dressOf(s)?.open === false);
        // (the garage's grid)
        await P.cmd('garageview grid'); await sleep(500);
        await P.press('Digit1');
        await survey('the garage', garageOf, await until(P, 60000, (s) => garageOf(s)?.open === true && garageOf(s)?.view === 'grid' && !!garageOf(s)?.survey), 'garagepick');
        // (closed after every picture made, the game going on — 2026-12-01: a vehicle with Vice Extended's lights wrote
        // past the GARAGE's frames, and the game stopped at its closing)
        const u0 = (await P.read())?._page?.updates ?? 0;
        await P.press('Digit1');
        const closed = await until(P, 60000, (s) => garageOf(s)?.open === false && (s?._page?.updates ?? 0) >= u0 + 10);
        await check('freepictures', 'the garage closed after its every picture made: the game going on', closed.ok,
          { open: garageOf(closed.state)?.open, updates: closed.state?._page?.updates, u0 });
        // (a Sabre's tuning: Vice Extended's parts, the car as each would make it)
        let inCar = { ok: false };
        for (let i = 0; i < 3 && !inCar.ok; i++) {
          await P.cmd('garagespawn sabre'); await sleep(3000); await P.cmd('key F');
          inCar = await until(P, 60000, (s) => s?.tuning?.modifiable === true && s?.tuning?.vehicle === 205);
        }
        await check('freepictures', 'in a Sabre (its tuning\'s parts the cards)', inCar.ok, { tuning: inCar.state?.tuning });
        await P.cmd('garageview tuning'); await sleep(500); await P.press('Digit1');
        await survey('a Sabre\'s tuning', tuneOf, inCar.ok ? await until(P, 120000, (s) => garageOf(s)?.view === 'tuning' && !!tuneOf(s)?.survey) : inCar);
        await P.press('Digit1');
        await P.cmd('cardssurvey off');
      },
      async freeboats() {
        // (one page, the free mode: the mods' boats — tools/re3/mods/boats.json —: the GARAGE's boats' tab photographed,
        // page by page; then each of --mods-car made beside the player swimming off Ocean Beach, boarded with the enter
        // key, driven — W held: its speed read —, photographed, left; a jet-ski's rider astride, a motorbike's pose)
        const [P] = clients, meter = (s) => s?.speedometer ?? null, swim = (s) => s?.swim ?? null;
        if (!await freeGame('freeboats')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        await P.cmd('garageview grid'); await sleep(500);
        await P.page.mouse.move(4, 4);
        await P.press('Digit1');
        const open = await until(P, 60000, (s) => garageOf(s)?.open === true && garageOf(s)?.view === 'grid' && garageOf(s)?.pictures?.shown > 0);
        let tab = open;
        for (let i = 0; i < 4 && open.ok && garageOf(tab.state)?.tab !== BOATS; i++) {
          const g = garageOf(await P.read());
          await mouseOn(P, g, g.tabs[BOATS]); await P.page.mouse.down(); await sleep(300); await P.page.mouse.up();
          tab = await until(P, 20000, (s) => garageOf(s)?.tab === BOATS);
        }
        const shown = await until(P, 120000, (s) => garageOf(s)?.tab === BOATS && garageOf(s).pictures.shown > 0 && garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
        await P.page.mouse.move(4, 4); await sleep(800); await photo('boats-garage-tab');
        const first = (garageOf(shown.state)?.cards ?? []).map((c) => c[0]);
        // (the tab's next page: the wheel)
        await P.page.mouse.move(640, 420); await P.page.mouse.wheel(0, 500); await sleep(1500);
        const second = await until(P, 120000, (s) => garageOf(s).pictures.shownReady === garageOf(s).pictures.shown);
        await P.page.mouse.move(4, 4); await sleep(800); await photo('boats-garage-tab-2');
        const cards = [...new Set([...first, ...(garageOf(second.state)?.cards ?? []).map((c) => c[0])])];
        await check('freeboats', 'the GARAGE\'s boats\' tab: the game\'s, VCS\'s and the added boats, their pictures made',
          shown.ok && (o.modsCar ? String(o.modsCar).split(',').every((m) => cards.includes(m)) : true), { cards });
        await P.press('Digit1'); await until(P, 20000, (s) => garageOf(s)?.open === false);
        let k = 0;
        for (const model of String(o.modsCar ?? '').split(',').filter(Boolean)) {
          // (in the water — again while the last boat's deck holds him —, 80 m from the last one; the model read first:
          // minutes here for a boat of a few MB)
          let swimming = { ok: false };
          for (let i = 0; i < 3 && !swimming.ok; i++) {
            await P.cmd(`swimtp ${offset(SWIM.sea, 80 * k, 0, 2).join(' ')}`);
            swimming = await until(P, 60000, (s) => swim(s)?.mode === 'surface');
          }
          k++;
          await P.cmd(`garagespawn ${model}`);
          const made = await until(P, 300000, (s) => garageOf(s)?.last?.model === model && garageOf(s)?.last?.ok === true && garageOf(s).last.here > 0);
          if (!await check('freeboats', `${model} made beside the player, in the water`, made.ok, { last: garageOf(made.state)?.last })) continue;
          const index = garageOf(made.state).last.index;
          let inside = { ok: false };
          for (let i = 0; i < 4 && !inside.ok; i++) { await P.cmd('key F'); inside = await until(P, 40000, (s) => meter(s)?.model === index); }
          await sleep(2500); await photo(`boats-${model}-aboard`, [P], 90000);
          // (driven in a small window — a frame every few seconds at 1280 x 720 here —, photographed at 1280 x 720)
          await P.page.setViewportSize({ width: 480, height: 300 });
          await P.page.keyboard.down('w');
          const moving = await until(P, 240000, (s) => meter(s)?.model === index && meter(s).actual > 8);
          await P.page.setViewportSize({ width: o.width, height: o.height });
          const u0 = (await P.read())?._page?.updates ?? 0;
          await until(P, 60000, (s) => (s?._page?.updates ?? 0) >= u0 + 3);
          await photo(`boats-${model}-driven`, [P], 90000);
          // (at cruising speed too — the stern squats, the sea over a low deck shows then —, 25 km/h or two minutes more)
          await P.page.setViewportSize({ width: 480, height: 300 });
          await until(P, 120000, (s) => meter(s)?.model === index && meter(s).actual > 25);
          await P.page.setViewportSize({ width: o.width, height: o.height });
          const u1 = (await P.read())?._page?.updates ?? 0;
          await until(P, 60000, (s) => (s?._page?.updates ?? 0) >= u1 + 3);
          await photo(`boats-${model}-cruising`, [P], 90000);
          await P.page.keyboard.up('w');
          await check('freeboats', `${model}: boarded with the enter key, W held drives it on the water`, inside.ok && moving.ok,
            { meter: meter(moving.state ?? inside.state) });
          await P.page.keyboard.down('s');
          await until(P, 90000, (s) => (meter(s)?.actual ?? 99) < 3);
          await P.page.keyboard.up('s');
          let out = { ok: false };
          for (let i = 0; i < 5 && !out.ok; i++) { await P.cmd('key F'); out = await until(P, 60000, (s) => meter(s)?.model === -1); }
          await check('freeboats', `out of ${model}`, out.ok, { meter: meter(out.state) });
        }
      },
      async freewaterline() {
        // (one page, the free mode: boats' waterlines — each of --mods-car made on the calm sea off Ocean Beach at noon,
        // 30 m apart, left to settle, then photographed by a fixed camera — `view` —, from above its side (its cockpit:
        // the sea inside it or not) and level with the water from two sides (its waterline); 2026-12-01, the owner:
        // "y a de l'eau dedans, comme s'ils étaient trop bas")
        const [P] = clients, swim = (s) => s?.swim ?? null;
        if (!await freeGame('freewaterline')) return;
        // (calm at noon; MMO_WEATHER=5: the hurricane's swell, which lifts the sea into a hull that does not keep it out)
        await P.cmd(`weather ${process.env.MMO_WEATHER ?? 0}`); await P.cmd('time 12 0');
        // (each photographed as soon as it has settled, near the player: the game deletes a boat left out of view)
        const water = SWIM.sea[2] - 1.68; // (the sea's level off Ocean Beach: 5.82)
        let k = 0;
        for (const model of String(o.modsCar ?? '').split(',').filter(Boolean)) {
          let swimming = { ok: false };
          for (let i = 0; i < 3 && !swimming.ok; i++) {
            await P.cmd(`swimtp ${offset(SWIM.sea, 30 * k, 0, 2).join(' ')}`);
            swimming = await until(P, 60000, (s) => swim(s)?.mode === 'surface');
          }
          k++;
          await P.cmd(`garagespawn ${model}`);
          const r = await until(P, 300000, (s) => garageOf(s)?.last?.model === model && garageOf(s)?.last?.ok === true && garageOf(s).last.here > 0);
          if (!await check('freewaterline', `${model} made on the sea`, r.ok, { last: garageOf(r.state)?.last })) continue;
          const pos = garageOf(r.state).last.pos;
          await sleep(6000); // (settled on the water)
          const shots = [['above', [pos[0] + 5, pos[1] + 5, water + 4.5]], ['side-x', [pos[0] + 9, pos[1], water + 1.0]], ['side-y', [pos[0], pos[1] + 11, water + 1.0]]];
          for (const [name, cam] of shots) {
            await P.cmd(`view ${[...cam, pos[0], pos[1], water + 0.6].map((x) => x.toFixed(2)).join(' ')}`);
            const u0 = (await P.read())?._page?.updates ?? 0;
            await until(P, 60000, (s) => s?.render?.view === true && (s?._page?.updates ?? 0) >= u0 + 4);
            await sleep(1500); await photo(`waterline-${model}-${name}`, [P], 90000);
          }
          await P.cmd('view off'); await sleep(1000);
        }
        await P.cmd('view off');
      },
      async freemap() {
        // (one page, the free mode, out of the mansion: the game's own map everywhere — the radar's tiles, its disc, its
        // blips and the player's arrow; the teleport's map (9), the inventory's (Tab), the pause menu's with Vice
        // Extended's overlays of collectibles (Tab there: the hidden packages, the rampages) — photographed: since
        // 2026-12-01 the mods replace neither the radar's tiles, nor the menu's map, nor the radar's icons)
        const [P] = clients;
        const V = (s) => s?.vext ?? {};
        if (!await freeGame('freemap')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        await sleep(4000); await photo('freemap-radar');
        let tp = { ok: false };
        for (let i = 0; i < 6 && !tp.ok; i++) {
          if ((await P.read())?.teleportList !== true) await P.press('Digit9');
          tp = await until(P, 15000, (s) => s?.teleportList === true && s?.teleportView === 'map' && s?.teleportMap?.tiles === true);
        }
        await check('freemap', '9: the teleport\'s map, its tiles read', tp.ok, { view: tp.state?.teleportView, map: tp.state?.teleportMap?.tiles });
        await sleep(2000); await photo('freemap-teleport');
        await P.cmd('key ESC'); await until(P, 20000, (s) => s?.teleportList !== true);
        const map = (s) => invOf(s)?.map ?? null;
        const inv = await openInventory(P, (s) => map(s)?.tiles === true && map(s)?.player?.[0] >= 0);
        await check('freemap', 'Tab: the inventory\'s map, the player\'s arrow on it', inv.ok, { map: map(inv.state) });
        await sleep(1500); await photo('freemap-inventory');
        await closeInventory(P);
        await P.cmd('vextpickups'); await sleep(1000);
        await P.cmd('menu');
        const pause = await until(P, 90000, (s) => s?.menuActive === true);
        if (!await check('freemap', 'the pause menu', pause.ok, {})) return;
        await P.cmd('vextmap'); await sleep(2500); await photo('freemap-pause');
        let packages = { ok: false };
        for (let i = 0; i < 3 && !packages.ok; i++) { await P.press('Tab'); packages = await until(P, 10000, (s) => V(s).collect?.shown === 1); }
        await sleep(1500); await photo('freemap-pause-packages');
        await P.cmd('key TAB');
        const rampages = await until(P, 20000, (s) => V(s).collect?.shown === 2);
        await sleep(1500); await photo('freemap-pause-rampages');
        await check('freemap', 'the pause menu\'s map, Tab: the hidden packages\' overlay, then the rampages\'', packages.ok && rampages.ok,
          { collect: V(rampages.state).collect });
        await P.cmd('vextcollect 0'); await P.cmd('key ESC');
      },
      async freeplaces() {
        // (the houses and interiors — orthros_places.h, tools/re3/mods/places.json —: alone, in the free mode, every place
        // bought; for each of PLACES (a comma list, else one of each mod's) its first door walked into — the player put
        // 3 m before it, facing it, W held —, the room photographed at 1280 x 720 once its fade is over, then out by the
        // door nearest him (placenear: put in it); a new safe house's save point walked into: the game's save screen, the
        // game saved there, the page reloaded, "Continue": the player back in that room; its icon on the radar there and
        // on the pause menu's map; the teleport's map with the places (9))
        const [P] = clients, S = 'freeplaces', PL = (s) => s?.places ?? null;
        if (!await freeGame(S)) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        const read = await until(P, 20000, (s) => PL(s)?.places > 0);
        if (!await check(S, 'the places read (places.dat), every one bought in the free mode', read.ok && PL(read.state).places >= 40 &&
          PL(read.state).owned === PL(read.state).places, { places: PL(read.state) })) return;
        const ids = String(process.env.PLACES ?? 'ef-police,ef-docks,rosenberg-office,easter-egg,marina-sands').split(',').filter(Boolean);
        for (const id of ids) {
          await P.cmd(`placeat ${id} door 0`);
          const near = await until(P, 60000, (s) => PL(s)?.nearPlace === id && PL(s)?.nearDist < 8.5 && PL(s)?.travel === 0);
          const used = PL(near.state)?.used?.[0] ?? 0;
          await sleep(1500);
          await P.cmd('walk 6');
          let inside = await until(P, 120000, (s) => PL(s)?.used?.[0] > used && PL(s)?.travel === 0 && s?.fade === 0);
          let walked = inside.ok;
          if (!inside.ok) { // (a wall in the way, or a frame every few seconds: put in it, the door's logic the same)
            await P.cmd(`placedoor ${id} 0`);
            inside = await until(P, 180000, (s) => PL(s)?.used?.[0] > used && PL(s)?.travel === 0 && s?.fade === 0);
          }
          if (!inside.ok && process.env.PLACES_LOGS) { const logs = await P.page.evaluate(() => window.portSession?.logs?.slice(-50)).catch((e) => [e.message]); for (const l of logs ?? []) console.log('PAGELOG', String(l).slice(0, 300)); }
          await check(S, `${id}: its door ${walked ? 'walked into' : 'gone through (placedoor)'}, the room's side`, inside.ok && PL(inside.state)?.lastPlace === id,
            { near: PL(near.state)?.nearDist, places: PL(inside.state) });
          // (the room seen from where the door puts the player, at eye height, the way the script turns him — the
          // follow camera, behind him, is often outside a small room's walls)
          const to = PL(inside.state)?.lastTo, h = (PL(inside.state)?.lastHeading ?? 0) * Math.PI / 180;
          if (to) {
            const [fx, fy] = [-Math.sin(h), Math.cos(h)];
            await P.cmd(`view ${to[0] - fx * 0.5} ${to[1] - fy * 0.5} ${to[2] + 1.5} ${to[0] + fx * 6} ${to[1] + fy * 6} ${to[2] + 1.0}`);
          }
          await sleep(6000); await photo(`places-${id}-inside`);
          await P.cmd('view off'); await sleep(1500);
          const out = PL((await P.read()))?.used?.[0] ?? 0;
          await P.cmd('placenear');
          const back = await until(P, 180000, (s) => PL(s)?.used?.[0] > out && PL(s)?.travel === 0 && s?.fade === 0 && PL(s)?.area === 0);
          await check(S, `${id}: out by the door nearest, the main map`, back.ok, { places: PL(back.state) });
        }
        // -- the places without doors (buildings the mods open): photographed from the teleport's spot; the pizzeria's
        // counter: hurt (a bullet, GODMODE off), the counter walked into, health back for its price
        for (const id of String(process.env.PLACES_SHOW ?? 'washington-pizza,howlin-petes,car-showroom').split(',').filter(Boolean)) {
          await P.cmd(`placeat ${id}`);
          await until(P, 60000, (s) => PL(s)?.travel === 0); await sleep(5000);
          await photo(`places-${id}`);
        }
        await P.cmd('placeat washington-pizza food 0');
        await until(P, 60000, (s) => PL(s)?.travel === 0); await sleep(2000);
        await P.cmd('placehealth 120'); await sleep(1500);
        const hurt = await until(P, 20000, (s) => PL(s)?.health < 200);
        const before = await P.read(), money = PL(before)?.money ?? 0;
        await P.cmd('walk 6');
        let fed = await until(P, 60000, (s) => PL(s)?.used?.[3] > 0);
        if (!fed.ok) { await P.cmd('placein washington-pizza food 0'); fed = await until(P, 120000, (s) => PL(s)?.used?.[3] > 0); }
        await check(S, 'Washington Pizza\'s counter: health back, paid', hurt.ok && fed.ok && PL(fed.state)?.health >= 200 && PL(fed.state)?.money < money,
          { hurt: PL(hurt.state)?.health, after: PL(fed.state)?.health, money: [money, PL(fed.state)?.money] });
        await sleep(1500); await photo('places-pizza-counter');
        if (process.env.PLACES_VISITS_ONLY) return;
        // -- a new safe house's save point (Extended Features' docks apartment, area 0 upstairs)
        const SAVE = String(process.env.PLACES_SAVE ?? 'ef-docks'), SAVE_AT = (process.env.PLACES_SAVE_AT ?? '-852.93,-1018.50,17.22').split(',').map(Number);
        await P.cmd(`placeat ${SAVE} save 0`);
        await until(P, 60000, (s) => PL(s)?.travel === 0 && distance(vec(PL(s)?.pos), SAVE_AT) < 9);
        await sleep(2000);
        const props = await until(P, 20000, (s) => PL(s)?.props > 0);
        await photo('places-save-point');
        await P.cmd('walk 6');
        let saveScreen = await until(P, 90000, (s) => s?.menuActive === true && s?.lobbyMenu?.cursor === 8);
        if (!saveScreen.ok) { // (a frame every few seconds: put on it, its logic the same)
          await P.cmd(`placein ${SAVE} save 0`);
          saveScreen = await until(P, 180000, (s) => s?.menuActive === true && s?.lobbyMenu?.cursor === 8);
        }
        if (!await check(S, `${SAVE}: its save point (the game's pickup) walked into: the save screen`, props.ok && saveScreen.ok,
          { places: PL(saveScreen.state), cursor: saveScreen.state?.lobbyMenu?.cursor })) return;
        await sleep(1500); await photo('places-save-screen');
        const file = /^userfiles\/GTAVCfree\d+\.b$/;
        const earlier = await savedFiles(P, file);
        await sleep(800);
        await menuRow(P, 0); await sleep(1200);
        await menuRow(P, 2);
        let written = earlier, savedFile = null;
        for (const end = Date.now() + 30000; !savedFile && Date.now() < end;) {
          await sleep(100); written = await savedFiles(P, file);
          savedFile = Object.keys(written.engine).find((p) => written.engine[p] !== earlier.engine[p]) ?? null;
        }
        if (!await check(S, 'the game saved there: its file written', !!savedFile, { file: savedFile })) return;
        await sleep(2500);
        const back = await reload(P);
        if (!await check(S, 'the page reloaded: the game\'s main menu', back.ok, {})) return;
        if (!await mainMenuRow(S, 'ORT_CON', '"Continue"')) return;
        const resumed = await until(P, 300000, (s) => !!vec(s?.freeMode?.pos) && s?.menuActive === false && PL(s)?.places > 0);
        await check(S, `"Continue": the saved game, the player in ${SAVE}'s room`, resumed.ok && distance(vec(PL(resumed.state)?.pos), SAVE_AT) < 4,
          { pos: PL(resumed.state)?.pos, expected: SAVE_AT });
        await until(P, 120000, (s) => s?.fade === 0);
        const radar = await until(P, 120000, (s) => PL(s)?.radarBlips > 0);
        await sleep(2000); await photo('places-radar');
        await check(S, `${SAVE}'s icon (the game's safe house) on the radar`, radar.ok, { radarBlips: PL(radar.state)?.radarBlips });
        await P.cmd('menu');
        const pause = await until(P, 90000, (s) => s?.menuActive === true);
        if (pause.ok) {
          await P.cmd('vextmap');
          const onMap = await until(P, 20000, (s) => PL(s)?.menuBlips > 0);
          await sleep(2500); await photo('places-pause-map');
          await check(S, 'the safe houses\' icons on the pause menu\'s map', onMap.ok, { menuBlips: PL(onMap.state)?.menuBlips });
          await P.cmd('key ESC'); await sleep(1500); await P.cmd('key ESC');
          await until(P, 30000, (s) => s?.menuActive === false);
        }
        let tp = { ok: false };
        for (let i = 0; i < 6 && !tp.ok; i++) {
          if ((await P.read())?.teleportList !== true) await P.press('Digit9');
          tp = await until(P, 15000, (s) => s?.teleportList === true && s?.teleportMap?.tiles === true && (s?.teleportMap?.markers ?? []).length > 17);
        }
        await sleep(2000); await photo('places-teleport-map');
        await check(S, '9: the teleport\'s map with the places (the game\'s 17 and the mods\')', tp.ok, { markers: (tp.state?.teleportMap?.markers ?? []).length });
        await P.cmd('key ESC');
      },
      async freeislands() {
        // (the islands — orthros_zones.h, tools/re3/mods/islands.json —: alone, in the free mode; their data read (zones,
        // joins, the scenes' path nodes after the game's), the pause menu's map grown to them; each of ISLANDS taken in
        // turn (tp to a road of it, a trail on Gun Cay): its zone's name and the game's zone its population is, the ground
        // under the player, then pedestrians and cars near, moving (cars only where there are roads: two or more, then the
        // vehicles moving within 120 m read for 30 s — the city's on Ocean Drive first, to compare), photographed with
        // the radar; a car driven on Oleta's road (W held: its speed); its two safe houses' save points walked into — the
        // game's save screen —, the game saved in each; their icons on the radar and on the pause menu's map; the
        // teleport's map with them (9))
        const [P] = clients, S = 'freeislands', I = (s) => s?.islands ?? null, PL = (s) => s?.places ?? null;
        if (!await freeGame(S)) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        const read = await until(P, 30000, (s) => I(s)?.zones > 0);
        const d = I(read.state);
        await check(S, 'the islands\' data read: 5 zones, their joins to the city, the scenes\' path nodes after the game\'s (9,642 of its own)',
          read.ok && d.zones === 5 && d.joins >= 10 && d.nodes[0] + d.nodes[1] === 9642 && d.nodes[2] > 700 && d.nodes[3] > 1800,
          { islands: d });
        await check(S, 'the pause menu\'s map grown to the islands (its transform from islands.dat)', read.ok && Math.abs(d.menuMap[1] - 0.0218) < 0.002,
          { menuMap: d?.menuMap });
        // (the traffic: the vehicles moving within 120 m — the debug state's cars, boats among them —, read every 2 s; the
        // city's on Ocean Drive first, to compare — ISLANDS_CITY=0: not —; at each island at least ISLANDS_CARS of them)
        const TR = (s) => s?.traffic ?? null;
        const sample = async (ms) => {
          const n = [];
          for (const end = Date.now() + ms; Date.now() < end;) { n.push(I(await P.read())?.cars?.[1] ?? 0); await sleep(2000); }
          return { mean: +(n.reduce((a, b) => a + b, 0) / Math.max(1, n.length)).toFixed(2), max: Math.max(0, ...n), reads: n.length };
        };
        const CARS = Number(process.env.ISLANDS_CARS ?? 2);
        if (process.env.ISLANDS_CITY !== '0') {
          const ocean = [233.5, -1278.4, 12.1];
          await P.cmd(`landtp ${ocean[0]} ${ocean[1]} ${ocean[2]}`);
          await until(P, 120000, (s) => distance(vec(I(s)?.pos), ocean) < 15);
          await sleep(20000);
          const city = await sample(30000), st = await P.read();
          await photo('islands-city-ocean-drive');
          await check(S, `the city on Ocean Drive, measured: ${city.mean} vehicles moving within 120 m on average (at most ${city.max})`, true,
            { sample: city, traffic: TR(st), zone: I(st)?.zone });
        }
        for (const [id, key, at, roads] of ISLANDS.filter((x) => (process.env.ISLANDS ?? 'oleta,brooks,everglades,guncay,estate').split(',').includes(x[0]))) {
          await P.cmd(`landtp ${at[0]} ${at[1]} ${at[2] + 1}`);
          const there = await until(P, 180000, (s) => I(s)?.zone === key && I(s)?.ground > 0 && distance(vec(I(s)?.pos), at) < 12);
          await check(S, `${id}: the player there, in its zone (${key}, the population of ${I(there.state)?.info}), on its ground`, there.ok,
            { islands: I(there.state) });
          await sleep(4000); await photo(`islands-${id}-arrival`);
          // (still there: a player killed meanwhile wakes at a hospital in town, its people counted instead)
          const life = await until(P, Number(process.env.ISLANDS_WAIT ?? 300000), (s) => I(s)?.zone === key && I(s)?.peds?.[1] > 0 && (!roads || I(s)?.cars?.[1] >= CARS));
          const traffic = await sample(30000); // (where there is no road: the boats around)
          await check(S, `${id}: pedestrians${roads ? ` and ${CARS}+ vehicles` : ''} near, moving, the player still there (then ${traffic.mean} vehicles moving on average, at most ${traffic.max})`, life.ok,
            { peds: I(life.state)?.peds, cars: I(life.state)?.cars, near: I(life.state)?.near, zone: I(life.state)?.zone, pos: I(life.state)?.pos,
              sample: traffic, traffic: TR(life.state) });
          await sleep(2000); await photo(`islands-${id}-life`);
          if (id === 'oleta' && !process.env.ISLANDS_NO_DRIVE) {
            let inCar = { ok: false };
            for (let i = 0; i < 3 && !inCar.ok; i++) {
              await P.cmd('garagespawn sabre'); await sleep(3000); await P.cmd('key F');
              inCar = await until(P, 60000, (s) => (s?.speedometer?.model ?? -1) >= 0);
            }
            const start = vec(I(await P.read())?.pos);
            await P.page.setViewportSize({ width: 480, height: 300 });
            await P.page.keyboard.down('w');
            const moving = await until(P, 240000, (s) => (s?.speedometer?.actual ?? 0) > 15 && distance(vec(I(s)?.pos), start) > 15);
            await P.page.setViewportSize({ width: o.width, height: o.height });
            await photo('islands-oleta-driving', [P], 90000);
            await P.page.keyboard.up('w');
            await check(S, 'oleta: a car driven on its road (W held)', inCar.ok && moving.ok,
              { speedometer: moving.state?.speedometer, from: start, to: I(moving.state)?.pos });
            await P.page.keyboard.down('s'); await until(P, 60000, (s) => (s?.speedometer?.actual ?? 99) < 3); await P.page.keyboard.up('s');
            for (let i = 0; i < 4 && ((await P.read())?.speedometer?.model ?? -1) >= 0; i++) { await P.cmd('key F'); await sleep(4000); }
          }
        }
        // -- the two safe houses on the islands: their save points walked into, the game saved in each
        const file = /^userfiles\/GTAVCfree\d+\.b$/;
        for (const id of (process.env.ISLANDS_SAVES ?? 'ef-oleta,ef-everglades').split(',').filter(Boolean)) {
          await P.cmd(`placeat ${id} save 0`);
          await until(P, 120000, (s) => PL(s)?.travel === 0 && PL(s)?.props > 0);
          await sleep(2000); await photo(`islands-${id}-save-point`);
          await P.cmd('walk 6');
          // (the drive's car came from the garage — a cheat to the game, CPad::bHasPlayerCheated —: the save screen opens
          // on the game's warning first, its OK — the second row — to the save slots)
          const slots = async (ms) => {
            const open = await until(P, ms, (s) => s?.menuActive === true && [1, 8].includes(s?.lobbyMenu?.cursor));
            if (open.ok && open.state.lobbyMenu.cursor === 1) { await sleep(1500); if ((await P.read())?.lobbyMenu?.cursor === 1) await P.cmd('key ENTER'); }
            return until(P, open.ok ? 30000 : 1, (s) => s?.menuActive === true && s?.lobbyMenu?.cursor === 8);
          };
          let screen = await slots(90000);
          if (!screen.ok) { await P.cmd(`placein ${id} save 0`); screen = await slots(180000); }
          if (!await check(S, `${id}: its save point walked into, the save screen`, screen.ok,
            { menuActive: screen.state?.menuActive, lobbyMenu: screen.state?.lobbyMenu, places: PL(screen.state) })) continue;
          const earlier = await savedFiles(P, file);
          await sleep(800); await menuRow(P, 0); await sleep(1200); await menuRow(P, 2);
          let saved = null;
          for (const end = Date.now() + 30000; !saved && Date.now() < end;) {
            await sleep(100); const now = await savedFiles(P, file);
            saved = Object.keys(now.engine).find((f) => now.engine[f] !== earlier.engine[f]) ?? null;
          }
          await check(S, `${id}: the game saved there (its file written)`, !!saved, { file: saved });
          await sleep(2500);
          for (let i = 0; i < 3 && (await P.read())?.menuActive; i++) { await P.cmd('key ESC'); await sleep(1500); }
          await until(P, 60000, (s) => s?.menuActive === false);
        }
        // -- the map: the radar on Oleta (its tiles painted), the safe houses' icons, the pause menu's map, the teleport's
        // (by the Oleta house's sign: its icon a short-range one, as the game's safe houses', within the radar's circle only)
        await P.cmd('landtp -847.7 1677.1 15.7');
        await until(P, 120000, (s) => I(s)?.zone === 'OLETA');
        const radar = await until(P, 60000, (s) => PL(s)?.radarBlips > 0);
        await sleep(3000); await photo('islands-radar');
        await check(S, 'the radar over Oleta, the Oleta house\'s icon on it', radar.ok, { radarBlips: PL(radar.state)?.radarBlips });
        await P.cmd('menu');
        if ((await until(P, 90000, (s) => s?.menuActive === true)).ok) {
          await P.cmd('vextmap');
          const map = await until(P, 20000, (s) => PL(s)?.menuBlips >= 22);
          await sleep(2500); await photo('islands-pause-map');
          await check(S, 'the pause menu\'s map: the islands, every safe house\'s icon (the islands\' two among them)', map.ok, { menuBlips: PL(map.state)?.menuBlips });
          await P.cmd('key ESC'); await sleep(1500); await P.cmd('key ESC');
          await until(P, 30000, (s) => s?.menuActive === false);
        }
        let tp = { ok: false };
        for (let i = 0; i < 6 && !tp.ok; i++) {
          if ((await P.read())?.teleportList !== true) await P.press('Digit9');
          tp = await until(P, 15000, (s) => s?.teleportList === true && s?.teleportMap?.tiles === true && (s?.teleportMap?.markers ?? []).length >= 62);
        }
        await sleep(2000); await photo('islands-teleport-map');
        await check(S, '9: the teleport\'s map with the islands\' safe houses (the game\'s 17, the places\' 45)', tp.ok, { markers: (tp.state?.teleportMap?.markers ?? []).length });
        await P.cmd('key ESC');
      },
      async freeequipped() {
        // (alone, the free mode, out of the mansion — the owner's wishes of 2026-11-30, orthros_cards.h API 7 —: a plane
        // made by the GARAGE ahead of the player in town, where its whole shape is clear (no runway, no teleport); the
        // ARSENAL without the dildos (hidden by their data); green cards for what the player has: two weapons carried —
        // not only the one in hand —, the skin worn, the car he is in, a part fitted on it)
        const [P] = clients, G = garageOf, D = dressOf, A = arsenalOf, S = 'freeequipped';
        if (!await freeGame(S)) return;
        await closeGrids(P);
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        const card = (of, s, name) => (of(s)?.cards ?? []).find((c) => c[0] === name) ?? null;
        const green = (of, s, name) => card(of, s, name)?.[8] === 1;
        // (a plane ahead)
        const at = vec((await P.read())?.freeMode?.pos);
        await P.cmd('garagespawn shamal');
        const plane = await until(P, 120000, (s) => G(s)?.last?.model === 'shamal' && G(s)?.last?.ok === true && G(s)?.last?.here > 0);
        const pp = G(plane.state)?.last?.pos, me = vec(plane.state?.freeMode?.pos), away = pp && me ? distance(pp, me) : -1;
        await check(S, `a Shamal made ahead of the player in town where it is clear (${G(plane.state)?.last?.tries} places tried): no runway, no teleport`,
          plane.ok && away > 4 && away < 70 && Math.abs(pp[2] - me[2]) < 6 && distance(pp, [-1640, -1065, 13]) > 300 && distance(me, at) < 5,
          { last: G(plane.state)?.last, player: me, away });
        await sleep(3000); await photo('equipped-plane-ahead');
        // (the arsenal: the dildos and vibrators hidden — none in its grid, none found —; two weapons given: both green)
        await P.press('Digit3');
        const aOpen = await until(P, 30000, (s) => A(s)?.open === true && gridReady(A)(s));
        await P.cmd('key F'); await until(P, 20000, (s) => A(s)?.search?.focused === true);
        await P.page.keyboard.type(o.lang === 'en' ? 'dildo' : 'gode', { delay: 200 });
        const gode = await until(P, 30000, (s) => (A(s)?.search?.text ?? '').length >= 4);
        await P.cmd('key ESC'); await until(P, 20000, (s) => A(s)?.search?.text === '');
        await P.cmd('key F'); await until(P, 20000, (s) => A(s)?.search?.focused === true);
        await P.page.keyboard.type('vibro', { delay: 200 });
        const vibro = await until(P, 30000, (s) => A(s)?.search?.text === 'vibro');
        await P.cmd('key ESC'); await until(P, 20000, (s) => A(s)?.search?.text === '');
        await check(S, 'the ARSENAL without the dildos and vibrators: 81 weapons, "gode" and "vibro" find nothing',
          aOpen.ok && A(aOpen.state).weapons === 81 && gode.ok && A(gode.state).search.results === 0 && vibro.ok && A(vibro.state).search.results === 0,
          { weapons: A(aOpen.state)?.weapons, gode: A(gode.state)?.search, vibro: A(vibro.state)?.search });
        for (const w of ['colt45', 'm4']) await P.cmd(`arsenalgive ${w}`);
        await until(P, 60000, (s) => A(s)?.last?.weapon === 'm4' && A(s)?.last?.ok === true);
        await P.cmd('arsenalpick colt45');
        const pistol = await until(P, 30000, (s) => green(A, s, 'colt45') && card(A, s, 'python')?.[8] === 0 && gridReady(A)(s));
        await P.cmd('arsenalpick m4');
        const rifle = await until(P, 30000, (s) => green(A, s, 'm4') && A(s)?.held !== undefined);
        await check(S, 'two weapons given: the .45 and the M4 green — both carried, one in hand —, the .357 not',
          pistol.ok && rifle.ok, { held: A(rifle.state)?.held, carried: A(rifle.state)?.carried, pistol: card(A, pistol.state, 'colt45'), python: card(A, pistol.state, 'python') });
        await P.cmd('arsenalpick colt45'); await until(P, 20000, (s) => gridReady(A)(s));
        await sleep(500); await photo('equipped-arsenal');
        await P.cmd('key ESC'); await until(P, 20000, (s) => A(s)?.open === false);
        // (the dressing: the skin worn green)
        await P.press('Digit2');
        const dOpen = await until(P, 30000, (s) => D(s)?.open === true && !!D(s)?.worn);
        const worn = D(dOpen.state)?.worn;
        await P.cmd(`dressingpick ${worn}`);
        const wornCard = await until(P, 60000, (s) => green(D, s, worn) && (D(s)?.cards ?? []).some((c) => c[0] !== worn && c[8] === 0) && gridReady(D)(s));
        await check(S, `the dressing: the skin worn (${worn}) green, the others not`, dOpen.ok && wornCard.ok, { worn, card: card(D, wornCard.state, worn) });
        await sleep(500); await photo('equipped-dressing');
        await P.cmd('key ESC'); await until(P, 20000, (s) => D(s)?.open === false);
        // (in a Sabre: its card green in the garage; a spoiler fitted: its tuning card green)
        const T = (s) => s?.tuning ?? {};
        let inCar = { ok: false };
        for (let i = 0; i < 3 && !inCar.ok; i++) {
          await P.cmd('garagespawn sabre'); await sleep(3000); await P.cmd('key F');
          inCar = await until(P, 60000, (s) => T(s).vehicle === 205);
        }
        await P.press('Digit1');
        await until(P, 30000, (s) => G(s)?.open === true);
        await P.cmd('garagepick sabre');
        const car = await until(P, 60000, (s) => green(G, s, 'sabre') && (G(s)?.cards ?? []).some((c) => c[0] !== 'sabre' && c[8] === 0) && gridReady(G)(s));
        await check(S, 'in a Sabre: its card green in the garage, the others not', inCar.ok && car.ok, { card: card(G, car.state, 'sabre') });
        await sleep(500); await photo('equipped-garage-car');
        await P.cmd('key ESC'); await until(P, 20000, (s) => G(s)?.open === false);
        await P.cmd('tuneset 1 2');
        await P.cmd('garageview tuning'); await sleep(500); await P.press('Digit1');
        const tune = (s) => G(s)?.tune ?? {};
        await until(P, 120000, (s) => G(s)?.open === true && G(s)?.view === 'tuning' && (tune(s).cards?.length ?? 0) > 2);
        await P.cmd('tunepick 1 2');
        const part = await until(P, 120000, (s) => green(tune, s, 'spoiler:2') && card(tune, s, 'spoiler:1')?.[8] === 0 && tune(s).pictures?.shownReady === tune(s).pictures?.shown);
        await check(S, 'a spoiler fitted: its tuning card green, the other spoilers not', part.ok, { fitted: card(tune, part.state, 'spoiler:2'), other: card(tune, part.state, 'spoiler:1') });
        await sleep(500); await photo('equipped-tuning');
        await P.cmd('garageview grid');
        await P.cmd('key ESC');
        await until(P, 20000, (s) => G(s)?.open === false);
      },
      async collections() {
        // (the grids' favourites in the shared world — B's —: a star put with Space on the Comet, first under "All", kept
        // in B's profile; B's page reloaded, B back in the world: the star there — then taken off)
        const G = garageOf;
        await B.press('Digit1');
        const open = await until(B, 60000, (s) => G(s)?.open === true && G(s)?.pictures?.shown > 0);
        await clearStars(B, G, 'garagepick');
        await B.cmd('garagepick comet');
        await until(B, 20000, (s) => G(s)?.selected === 'comet');
        await B.cmd('key SPACE');
        const starred = await until(B, 30000, (s) => (G(s)?.favourites ?? []).includes('comet') && G(s)?.first?.[0] === '#favourites');
        await check('collections', 'B in the shared world (the game going on): Space puts a star on the Comet, first under "All"',
          open.ok && starred.ok && starred.state?.paused === false, { first: G(starred.state)?.first?.slice(0, 3), paused: starred.state?.paused });
        await B.cmd('key ESC');
        await until(B, 20000, (s) => G(s)?.open === false);
        const file = /orthros_favourites\.txt$/;
        let saved = await savedFiles(B, file);
        for (const at = Date.now(); Date.now() - at < 15000; saved = await savedFiles(B, file)) {
          const [path0] = Object.keys(saved.engine);
          if (path0 && saved.kept[path0] === saved.engine[path0]) break;
          await sleep(300);
        }
        const [favPath] = Object.keys(saved.engine);
        await check('collections', 'the favourites\' file in B\'s profile (IndexedDB)', !!favPath && saved.kept[favPath] === saved.engine[favPath], saved);
        await reload(B);
        const r = await join(B);
        await B.press('Digit1');
        const back = await until(B, 120000, (s) => G(s)?.open === true && Array.isArray(G(s)?.favourites));
        const favs = G(back.state)?.favourites ?? [];
        const cleared = await clearStars(B, G, 'garagepick');
        await B.cmd('key ESC');
        await check('collections', 'B\'s page reloaded, B back in the world: the Comet\'s star kept (then taken off)', r.ok && back.ok && favs.includes('comet') && cleared,
          { joined: r.ok, favourites: favs, cleared });
      },
      async freesearch() {
        // (one page, the free mode, out of the Vercetti mansion: the three grids' search field, searchGrids)
        const [P] = clients;
        if (!await freeGame('freesearch')) return;
        await P.cmd('teleport 0');
        await until(P, 60000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        await searchGrids(P, 'freesearch');
      },
      async search() {
        // (the shared world: B's three grids' search field, the world not paused — searchGrids)
        await searchGrids(B, 'search');
      },
      async swim() {
        // (the owner's wish of 2026-11-30: no more drowning — the shared world's players swim, each copy with its owner's
        // own animations, where its owner is)
        if (!o.admins) return skip('swim', 'A swims, B sees it', 'needs --admins (tp and the swim test commands)');
        const h0 = (await A.read())?.health;
        await A.cmd(tpCommand(SWIM.sea)); await B.cmd(tpCommand(offset(SWIM.sea, 0, 8)));
        const both = await untilBoth(90000, (a, b) => swimOf(a)?.mode === 'surface' && swimOf(b)?.mode === 'surface' && Math.abs(swimOf(a).depth) < 0.4);
        if (!await check('swim', 'both dropped over the sea swim at its surface, unhurt', both.ok && both.a?.health >= h0,
          { A: swimOf(both.a), B: swimOf(both.b)?.mode, health: [h0, both.a?.health] })) return;
        const { group, firstAnim } = swimOf(both.a);
        // (an animation of A's copy on B: the swim's group, its kth animation, mostly blended in)
        const plays = (b, ...k) => (playerIn(b, A.name)?.puppetAnims ?? []).some((x) => x[0] === group && k.includes(x[1] - firstAnim) && x[3] > 0.5);
        const view = async (label) => { await B.cmd(`aim ${A.slot}`); await sleep(1500); await photo(label); };
        const tread = await untilBoth(30000, (a, b) => plays(b, 0) && seesAt(b, a, A.name, 3).ok);
        await check('swim', 'B sees A treading water where A is', tread.ok, { anims: playerIn(tread.b, A.name)?.puppetAnims, at: seesAt(tread.b, tread.a, A.name, 3) });
        await view('swim-tread');
        await A.cmd('walk 6');
        const breast = await untilBoth(40000, (a, b) => /breast/i.test(swimOf(a)?.anim ?? '') && swimOf(a).speed > 0.8 && plays(b, 1) && seesAt(b, a, A.name, 3).ok);
        await check('swim', 'A swims the breaststroke (walk), B sees it where A is', breast.ok, { A: swimOf(breast.a), anims: playerIn(breast.b, A.name)?.puppetAnims });
        await view('swim-breaststroke');
        await A.cmd('sprint 6');
        // (three times as fast since 2026-12-01, 7.8 m/s: its copy keeps up — near its owner's last state ("gap"), its
        // stroke played at its owner's speed (an anim's fifth field), neither sliding nor jumping)
        const stroke = (b, k) => (playerIn(b, A.name)?.puppetAnims ?? []).find((x) => x[0] === group && x[1] - firstAnim === k && x[3] > 0.5);
        const crawl = await untilBoth(40000, (a, b) => /crawl/i.test(swimOf(a)?.anim ?? '') && swimOf(a).speed > 6.5 && plays(b, 2) && seesAt(b, a, A.name, 6).ok &&
          Math.abs((stroke(b, 2)?.[4] ?? 0) - swimOf(a).animSpeed) < 0.4 && (playerIn(b, A.name)?.gap ?? 99) < 3);
        await check('swim', 'A swims the crawl (sprint), 7.8 m/s, B sees it there, its stroke as fast, no slide, no jump', crawl.ok,
          { A: swimOf(crawl.a), gap: playerIn(crawl.b, A.name)?.gap, anims: playerIn(crawl.b, A.name)?.puppetAnims });
        await view('swim-crawl');
        await A.cmd('stop'); await A.cmd('swimdown 3');
        const under = await untilBoth(40000, (a, b) => swimOf(a)?.mode === 'under' && swimOf(a).depth > 1.2 && plays(b, 5, 6, 7, 8));
        await check('swim', 'A dives under water (the crouch key), B sees it dive', under.ok, { A: swimOf(under.a), anims: playerIn(under.b, A.name)?.puppetAnims });
        await view('swim-under');
        await A.cmd('swimup 4');
        const up = await until(A, 180000, (s) => swimOf(s)?.mode === 'surface' && swimOf(s).breath > 29);
        await check('swim', 'A back up (the jump key), its breath whole again', up.ok, { A: swimOf(up.state) });
      },
      async parachute() {
        // (two players in the shared world: A dropped 80 m over Ocean Beach's sand by B — free fall, the canopy opened by
        // itself —; B sees A's copy with its pack, then under its canopy, playing A's parachute's animations; A lands by B)
        const para = (s) => s?.para ?? {};
        if (!o.admins) return skip('parachute', 'B sees A under a parachute', 'needs --admins (tp)');
        const sand = [600, -1270, 10], drop = offset(sand, 0, 30);
        await B.cmd(tpCommand(sand)); await A.cmd(tpCommand(drop));
        await untilBoth(60000, (a, b) => distance(vec(a?.pos), drop) < 8 && distance(vec(b?.pos), sand) < 8);
        await sleep(5000);
        await A.cmd(`paraput ${drop[0]} ${drop[1]} ${drop[2] + 80} 180`);
        const fall = await until(A, 90000, (s) => para(s).mode === 'freefall');
        if (!await check('parachute', 'A dropped 80 m over the beach: free fall, the parachute given', fall.ok, { para: para(fall.state) })) return;
        const { group } = para(fall.state);
        const plays = (b) => (playerIn(b, A.name)?.puppetAnims ?? []).some((x) => x[0] === group && x[3] > 0.5);
        const view = async (label) => { await B.cmd(`aim ${A.slot}`); await sleep(1500); await photo(label); };
        const pack = await untilBoth(90000, (a, b) => para(b).seen >= 1 && plays(b));
        await check('parachute', 'B sees A\'s copy fall with the pack, playing the parachute\'s animations', pack.ok,
          { A: para(pack.a), B: { seen: para(pack.b).seen, anims: playerIn(pack.b, A.name)?.puppetAnims } });
        await view('parachute-seen-fall');
        const open = await untilBoth(300000, (a, b) => ['opening', 'open'].includes(para(a).mode) && para(b).seenOpen >= 1 && plays(b));
        await check('parachute', 'A\'s canopy opened by itself: B sees it over A\'s copy', open.ok,
          { A: para(open.a), B: { seen: para(open.b).seen, seenOpen: para(open.b).seenOpen, anims: playerIn(open.b, A.name)?.puppetAnims } });
        await sleep(2000); await view('parachute-seen-open');
        const landed = await untilBoth(500000, (a, b) => para(a).landings + para(a).waterLandings >= 1 && para(a).mode === 'off' && para(b).seenOpen === 0);
        await check('parachute', 'A landed by B: its copy\'s canopy gone on B too', landed.ok,
          { A: para(landed.a), B: { seen: para(landed.b).seen, seenOpen: para(landed.b).seenOpen } });
        await view('parachute-landed');
      },
      async jetpack() {
        // (two players in the shared world: A puts the jetpack on by the arsenal's give and takes off over the beach; B sees
        // it on A's copy, its flames lit, A's copy in the air where A is, playing the jetpack's animations, flying forward
        // without a jump between two states (filmed from B); A takes it off 40 m up: the parachute takes him, B sees it,
        // the jetpack gone from A's copy, A lands unhurt)
        if (!o.admins) return skip('jetpack', 'B sees A fly the jetpack', 'needs --admins (tp and the jetpack\'s test commands)');
        const jet = (s) => s?.jetpack ?? {};
        const near2 = (s, p) => Math.hypot((vec(s?.pos)?.[0] ?? 0) - p[0], (vec(s?.pos)?.[1] ?? 0) - p[1]) < 6;
        await A.cmd(`swimtp ${SWIM.sand.join(' ')}`); await B.cmd(`swimtp ${offset(SWIM.sand, -14, -6).join(' ')}`);
        await untilBoth(60000, (a, b) => near2(a, SWIM.sand) && near2(b, offset(SWIM.sand, -14, -6)));
        await sleep(5000);
        await A.cmd('arsenalgive jetpack');
        const worn = await untilBoth(90000, (a, b) => jet(a).worn === true && jet(b).seen >= 1);
        if (!await check('jetpack', 'A puts it on (the arsenal\'s give): B sees it on A\'s back', worn.ok, { A: jet(worn.a), B: { seen: jet(worn.b).seen } })) return;
        const { group } = jet(worn.a);
        const plays = (b) => (playerIn(b, A.name)?.puppetAnims ?? []).some((x) => x[0] === group && x[3] > 0.3);
        const view = async (label) => { await B.cmd(`aim ${A.slot}`); await sleep(1500); await photo(label); };
        await view('jetpack-seen-worn');
        await A.cmd('jetfly up 3');
        const lit = await untilBoth(120000, (a, b) => jet(a).flying && jet(a).height > 4 && jet(b).seenLit >= 1 && plays(b) && seesAt(b, a, A.name, 3).ok);
        await check('jetpack', 'A takes off: B sees its flames lit, A\'s copy in the air where A is, playing the jetpack\'s animations', lit.ok,
          { A: jet(lit.a), B: { seen: jet(lit.b).seen, seenLit: jet(lit.b).seenLit, anims: playerIn(lit.b, A.name)?.puppetAnims, at: seesAt(lit.b, lit.a, A.name, 3) } });
        await view('jetpack-seen-flying');
        // (flying forward, inland — west, the walk's forward —: A's copy on B where A is, state after state, and going along
        // without a jump; filmed from B)
        await A.cmd('swimface 90'); await sleep(1500);
        await B.cmd(`aim ${A.slot}`); await sleep(1000);
        await A.cmd('jetfly fwd 12');
        await until(A, 60000, (s) => Math.hypot(jet(s).vel?.[0] ?? 0, jet(s).vel?.[1] ?? 0) > 5);
        const seen = [];
        for (let i = 0; i < 12; i++) {
          const [a, b] = [await A.read(), await B.read()];
          const p = playerIn(b, A.name)?.pos;
          if (p) seen.push({ p: vec(p), a: vec(jet(a).pos), gap: distance(vec(p), vec(jet(a).pos)) });
          await sleep(700);
        }
        const steps = seen.slice(1).map((x, i) => distance(x.p, seen[i].p));
        const moved = seen.length > 1 ? distance(seen[seen.length - 1].p, seen[0].p) : 0;
        const ownMoved = seen.length > 1 ? distance(seen[seen.length - 1].a, seen[0].a) : 0;
        const gap = Math.max(0, ...seen.map((x) => x.gap));
        await check('jetpack', 'A flies forward: B sees A\'s copy go along where A is (within 6 m, its interpolation behind), no step farther than A went',
          seen.length >= 8 && moved > 1.5 && gap < 6 && Math.max(0, ...steps) <= ownMoved + 2, { samples: seen.length, moved, ownMoved, gap, steps });
        await clip('jetpack-seen-forward', B, 40);
        await A.cmd('jetfly stop 0');
        // (taken off 40 m up over the sand — the exit key's own path —: he falls, the parachute takes him; B sees the
        // jetpack gone from his copy, the parachute's pack or canopy on it; he lands unhurt)
        const para = (s) => s?.para ?? {};
        await A.cmd(`swimtp ${SWIM.sand.join(' ')}`);
        await until(A, 60000, (s) => near2(s, SWIM.sand) && jet(s).standing);
        await A.cmd('jetfly up 10');
        const high = await until(A, 300000, (s) => jet(s).height > 40);
        await A.cmd('jetfly stop 0');
        const life = (s) => (jet(s).health ?? 0) + (jet(s).armour ?? 0); // (its armour takes it first)
        const h0 = life(high.state);
        await A.cmd('jetexit');
        const chute = await untilBoth(300000, (a, b) => jet(a).worn === false && ['freefall', 'opening', 'open'].includes(para(a).mode) &&
          jet(b).seen === 0 && (para(b).seen ?? 0) + (para(b).seenOpen ?? 0) >= 1);
        await check('jetpack', 'A takes it off 40 m up: falls, the parachute takes him; B sees the jetpack gone from A\'s copy, the parachute on it', chute.ok,
          { A: { jetpack: jet(chute.a), para: para(chute.a) }, B: { jetpack: jet(chute.b).seen, para: [para(chute.b).seen, para(chute.b).seenOpen] } });
        await view('jetpack-seen-parachute');
        const fell = await until(A, 900000, (s) => para(s).mode === 'off' && (para(s).landings ?? 0) >= 1 && jet(s).standing);
        await check('jetpack', 'A lands under the canopy, unhurt', fell.ok && life(fell.state) >= h0, { h0, after: life(fell.state), para: para(fell.state) });
        await view('jetpack-seen-fallen');
      },
      async freejetpack() {
        // (one page, the free mode: the jetpack as the owner plays it (orthros_jetpack.cpp) — its card in the arsenal's
        // "Other" tab (San Andreas' badge), clicked: worn, its card green; on the beach up (Space), hovering when let go,
        // forward (W), a step aside (A, the walk's left by its place: no turn — the owner's wish, 2026-12-01), down (Ctrl)
        // to a landing; taken off on the ground (F): laid there, walked over: worn again; up again, taken off in the air
        // (F): he falls, hurt; ROCKETMAN typed: worn; an M4 aimed (the right button held: Vice Extended's aim) and fired
        // (the left one) in flight, Ctrl down while aiming, no shot; a rocket launcher aimed and fired, its recoil; down
        // into the sea: the swim's, its flames out)
        const [P] = clients;
        const jet = (s) => s?.jetpack ?? {};
        const speed = (s) => Math.hypot(jet(s).vel?.[0] ?? 0, jet(s).vel?.[1] ?? 0);
        const turned = (a, b) => { const d = ((a - b) % 360 + 540) % 360 - 180; return Math.abs(d); };
        const hold = async (code, ms, predicate) => { await P.page.keyboard.down(code); const r = await until(P, ms, predicate); await P.page.keyboard.up(code); return r; };
        const photo720 = async (label) => {
          await P.page.setViewportSize({ width: 1280, height: 720 });
          const u0 = (await P.read())?._page?.updates ?? 0;
          await until(P, 60000, (s) => (s?._page?.updates ?? 0) >= u0 + 3);
          await photo(label, [P]);
          await P.page.setViewportSize({ width: o.width, height: o.height });
        };
        if (!await freeGame('freejetpack')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        // (on Ocean Beach's sand, by the sea: open sky)
        await P.cmd(`swimtp ${SWIM.sand.join(' ')}`);
        await until(P, 60000, (s) => Math.hypot((s?.freeMode?.pos?.[0] ?? 0) - SWIM.sand[0], (s?.freeMode?.pos?.[1] ?? 0) - SWIM.sand[1]) < 4);
        await sleep(6000); // (its collisions streamed in)
        const j0 = jet(await P.read());
        if (!await check('freejetpack', 'its animations and its model in (the object 7600)', j0.loaded === true && j0.model === 7600 && j0.worn === false, { jetpack: j0 })) return;
        // (MMO_JET_PARTS=weapons,sea… : those parts alone — fly (the arsenal, up, hover, forward, aside, down), ground (laid,
        // picked up), drops (10 m, 40 m: the parachute), code (ROCKETMAN), weapons (an M4, a rocket launcher), sea)
        const parts = new Set((process.env.MMO_JET_PARTS ?? 'all').split(','));
        const part = (name) => parts.has('all') || parts.has(name);
        if (!part('fly')) {
          await P.cmd('jetpack on');
          if (!await check('freejetpack', 'worn (jetpack on)', (await until(P, 60000, (s) => jet(s).worn === true)).ok, {})) return;
        } else {
        // -- the arsenal: the "Other" tab, the jetpack's card (San Andreas' badge), clicked
        await P.press('Digit3');
        const open = await until(P, 60000, (s) => arsenalOf(s)?.open === true && arsenalOf(s)?.tabs?.length > OTHER);
        if (!await check('freejetpack', '3 opens the arsenal', open.ok, { arsenal: arsenalOf(open.state)?.open })) return;
        for (let i = 0; i < 4; i++) {
          await mouseOn(P, arsenalOf(open.state), arsenalOf(open.state).tabs[OTHER]);
          await P.page.mouse.down(); await sleep(400); await P.page.mouse.up();
          if ((await until(P, 20000, (s) => arsenalOf(s)?.tab === OTHER)).ok) break;
        }
        const madeAll = (s) => arsenalOf(s).pictures.shownReady === arsenalOf(s).pictures.shown || (arsenalOf(s).models?.failed ?? 0) > 0;
        const card = await until(P, 180000, (s) => arsenalOf(s)?.tab === OTHER && arsenalCard(s, 'jetpack') && madeAll(s));
        const c0 = arsenalCard(card.state, 'jetpack');
        await check('freejetpack', 'the "Other" tab: the jetpack\'s card, San Andreas\' badge, its picture made', card.ok && c0?.[6] === 'sa' && c0?.[8] === 0 &&
          (arsenalOf(card.state).models?.failed ?? 0) === 0, { card: c0, pictures: arsenalOf(card.state)?.pictures, models: arsenalOf(card.state)?.models });
        await P.page.mouse.move(4, 4);
        await photo720('freejetpack-arsenal');
        let worn = { ok: false };
        for (let i = 0; i < 3 && !worn.ok; i++) {
          const g = arsenalOf(await P.read()), place = arsenalCard(g ? { arsenal: g } : null, 'jetpack');
          await mouseOn(P, g, place?.slice(1, 5));
          await P.page.mouse.down(); await sleep(400); await P.page.mouse.up();
          worn = await until(P, 60000, (s) => jet(s).worn === true && arsenalCard(s, 'jetpack')?.[8] === 1);
        }
        await check('freejetpack', 'its card clicked: the jetpack worn, its card green', worn.ok, { jetpack: jet(worn.state), card: arsenalCard(worn.state, 'jetpack') });
        await P.page.mouse.move(4, 4);
        await photo720('freejetpack-arsenal-worn');
        await P.cmd('key ESC');
        await until(P, 20000, (s) => arsenalOf(s)?.open === false);
        if (!worn.ok) return;
        await P.cmd('swimcam 2.5 -4.5 1.2'); await sleep(1500);
        await photo('freejetpack-worn');
        // -- up (Space), then hovering once let go
        const h0 = jet(await P.read()).health;
        const up = await hold('Space', 180000, (s) => jet(s).flying && jet(s).height > 6);
        await check('freejetpack', 'up (Space): off the ground, its flames lit', up.ok && jet(up.state).draw === 2 && jet(up.state).takeoffs >= 1, { jetpack: jet(up.state) });
        await photo('freejetpack-takeoff');
        await until(P, 60000, (s) => Math.abs(jet(s).vel?.[2] ?? 9) < 0.3);
        const z1 = jet(await P.read()).pos?.[2]; await sleep(4000); const s2 = jet(await P.read());
        await check('freejetpack', 'let go: hovering (still in the air, its flames lit)', s2.flying && Math.abs(s2.pos[2] - z1) < 0.8 && Math.abs(s2.vel[2]) < 0.4 && s2.draw === 2,
          { z: [z1, s2.pos?.[2]], jetpack: s2, renderLists: (await P.read())?.renderLists });
        await clip('freejetpack-hover', P, 25);
        // -- forward (W), filmed
        await P.cmd('swimcam off'); await sleep(500);
        await P.cmd('swimface 90'); await sleep(1500); // (inland: west; the follow camera behind him)
        await P.page.keyboard.down('KeyW');
        const fwd = await until(P, 120000, (s) => speed(s) > 6 && jet(s).weights?.[2] > 0.3);
        await clip('freejetpack-forward', P, 40);
        await P.page.keyboard.up('KeyW');
        await check('freejetpack', 'forward (W): flying forward, leaning in (its animation)', fwd.ok, { jetpack: jet(fwd.state) });
        // -- a step aside to the left (A's place): moved across his heading, no turn
        const s0 = jet(await P.read()), hd0 = s0.heading, p0 = s0.pos;
        const aside = (s) => { const h = hd0 * Math.PI / 180, d = [jet(s).pos[0] - p0[0], jet(s).pos[1] - p0[1]]; return -(d[0] * Math.cos(h) + d[1] * Math.sin(h)); };
        const left = await hold('KeyA', 90000, (s) => aside(s) > 4 && jet(s).across > 2);
        await check('freejetpack', 'left (A by its place): a step aside to his left, no turn', left.ok && turned(jet(left.state).heading, hd0) < 20,
          { from: hd0, aside: aside(left.state), jetpack: jet(left.state) });
        await photo('freejetpack-aside');
        // -- down (Ctrl) to a landing, unhurt
        await P.cmd('swimcam 3 -4 0.6'); await sleep(1000);
        const land = await hold('ControlLeft', 240000, (s) => jet(s).landings >= 1 && !jet(s).flying && jet(s).standing);
        await check('freejetpack', 'down (Ctrl): landed, standing on it, its flames out, unhurt', land.ok && jet(land.state).draw === 1 && jet(land.state).health >= h0,
          { jetpack: jet(land.state), h0 });
        await photo('freejetpack-landed');
        }
        if (part('ground')) {
        // -- taken off on the ground (F): laid behind him; walked over: worn again
        const off = await hold('KeyF', 60000, (s) => jet(s).worn === false);
        await check('freejetpack', 'F on the ground: taken off, laid behind him (a pickup)', off.ok && jet(off.state).laid >= 1 && jet(off.state).draw === 0, { jetpack: jet(off.state) });
        await sleep(2000); await photo('freejetpack-laid');
        const at = jet(off.state).laidAt;
        await P.cmd(`jetput ${at[0]} ${at[1]} ${at[2] + 0.5} 0`);
        const again = await until(P, 60000, (s) => jet(s).worn === true && jet(s).pickedUp >= 1);
        await check('freejetpack', 'walked over it: worn again', again.ok, { jetpack: jet(again.state), laidAt: at });
        }
        if (part('drops')) {
        // -- taken off 10 m up (F), over the sand: the game's own fall (no parachute under 18 m: its rules, its damage)
        const para = (s) => s?.para ?? {};
        const life = (s) => (jet(s).health ?? 0) + (jet(s).armour ?? 0); // (the free mode's game at 100 %: its armour takes it first)
        await P.cmd(`swimtp ${SWIM.sand.join(' ')}`);
        await until(P, 60000, (s) => Math.hypot((jet(s).pos?.[0] ?? 0) - SWIM.sand[0], (jet(s).pos?.[1] ?? 0) - SWIM.sand[1]) < 4 && jet(s).standing);
        const low = await hold('Space', 300000, (s) => jet(s).height > 10);
        await until(P, 30000, (s) => Math.abs(jet(s).vel?.[2] ?? 9) < 1);
        const starts0 = para(await P.read()).starts ?? 0;
        const drop1 = await hold('KeyF', 60000, (s) => jet(s).worn === false);
        const fall1 = await until(P, 600000, (s) => jet(s).standing && jet(s).height < 2 && !jet(s).air); // (SwiftShader: a frame every few seconds there)
        await check('freejetpack', 'F 10 m up: taken off, he falls to the ground — the game\'s own fall, no parachute under 18 m', low.ok && drop1.ok && fall1.ok &&
          jet(drop1.state).dropped >= 1 && (para(fall1.state).starts ?? 0) === starts0, { jetpack: jet(fall1.state), para: para(fall1.state) });
        // -- taken off 40 m up (F): he falls, the parachute takes him (orthros_parachute.cpp), he lands unhurt
        await P.page.keyboard.type('ROCKETMAN', { delay: 150 });
        await until(P, 60000, (s) => jet(s).worn === true);
        const high = await hold('Space', 300000, (s) => jet(s).height > 40);
        await until(P, 30000, (s) => Math.abs(jet(s).vel?.[2] ?? 9) < 1);
        const hh = life(await P.read());
        await P.cmd('swimcam 5 -6 -6'); await sleep(800);
        const drop = await hold('KeyF', 60000, (s) => jet(s).worn === false);
        const chute = await until(P, 300000, (s) => ['freefall', 'opening', 'open'].includes(para(s).mode));
        await check('freejetpack', 'F 40 m up: taken off, he falls — the parachute takes him (its pack, its canopy)', high.ok && drop.ok && chute.ok &&
          (para(chute.state).starts ?? 0) > starts0, { jetpack: jet(chute.state), para: para(chute.state) });
        await photo('freejetpack-parachute');
        const fall = await until(P, 900000, (s) => para(s).mode === 'off' && (para(s).landings ?? 0) >= 1 && jet(s).standing);
        await check('freejetpack', '… and lands under its canopy, unhurt', fall.ok && life(fall.state) >= hh, { before: hh, after: life(fall.state), para: para(fall.state) });
        await P.cmd('swimcam off');
        }
        if (part('code')) {
        // -- ROCKETMAN typed: worn (a code)
        await P.page.keyboard.type('ROCKETMAN', { delay: 150 });
        const code = await until(P, 60000, (s) => jet(s).worn === true && jet(s).cheats >= 2);
        await check('freejetpack', 'ROCKETMAN typed: worn', code.ok, { jetpack: jet(code.state) });
        }
        if (part('weapons')) {
        // -- an M4 in hand while flying: aimed (the right button held: Vice Extended's aim, its reticle), fired (the left one)
        await P.cmd('arsenalgive m4');
        await until(P, 60000, (s) => arsenalOf(s)?.held === M4);
        await hold('Space', 120000, (s) => jet(s).flying && jet(s).height > 4);
        await P.page.mouse.move(640, 300);
        await P.page.mouse.down({ button: 'right' });
        const aimed = await until(P, 60000, (s) => jet(s).aiming === true && jet(s).weaponShown === true);
        await sleep(1500); await photo('freejetpack-m4-aimed');
        // (shots seen by the clip going down: at 100 % — the free mode's — the ammunition's total never does)
        const fires0 = jet(await P.read()).fires;
        await P.page.mouse.down();
        const shot = await until(P, 60000, (s) => jet(s).fires >= fires0 + 3);
        await photo('freejetpack-m4-fired');
        await P.page.mouse.up();
        await check('freejetpack', 'an M4 while flying: aimed (the right button held: Vice Extended\'s aim), fired (the left one: three shots or more), still flying',
          aimed.ok && shot.ok && jet(shot.state).flying && jet(shot.state).weapon === M4, { aimed: aimed.ok, jetpack: jet(shot.state) });
        // (aiming still, Ctrl held: down, no shot — the left button's release seen by the game first: ten frames of its
        // controls past, the frames with the fire button held counted then)
        const frames0 = jet(await P.read()).controls ?? 0;
        await until(P, 120000, (s) => (jet(s).controls ?? 0) > frames0 + 10);
        const fires1 = jet(await P.read()).fireFrames;
        const downAim = await hold('ControlLeft', 60000, (s) => (jet(s).vel?.[2] ?? 0) < -2 && jet(s).aiming === true);
        await check('freejetpack', 'aiming, Ctrl held: down, not a shot', downAim.ok && jet(downAim.state).fireFrames === fires1, { jetpack: jet(downAim.state), fireFrames: fires1 });
        await P.page.mouse.up({ button: 'right' });
        // -- a rocket launcher: aimed, a rocket fired, its recoil
        await P.cmd('arsenalgive rocketlauncher');
        await until(P, 60000, (s) => arsenalOf(s)?.held === 30);
        await hold('Space', 120000, (s) => jet(s).flying && jet(s).height > 6);
        await P.page.mouse.down({ button: 'right' });
        // (on his shoulder: the game's own stance with it, its arms — the jetpack's "hold" —)
        const aimedR = await until(P, 60000, (s) => jet(s).aiming === true && jet(s).weaponShown === true && jet(s).hold > 0.8);
        await sleep(1500); await photo('freejetpack-rocket-aimed');
        const rockets0 = jet(await P.read()).rockets;
        await P.page.mouse.down();
        const rocket = await until(P, 60000, (s) => jet(s).rockets > rockets0);
        await P.page.mouse.up();
        await sleep(1000); await photo('freejetpack-rocket-fired');
        await P.page.mouse.up({ button: 'right' });
        await check('freejetpack', 'a rocket launcher while flying: on his shoulder, aimed, a rocket fired — its recoil —, still flying', aimedR.ok && rocket.ok && jet(rocket.state).flying,
          { aimed: aimedR.ok, jetpack: jet(rocket.state) });
        // -- a grenade: thrown when the left button is let go
        await P.cmd('arsenalgive grenade');
        await until(P, 60000, (s) => arsenalOf(s)?.held === 12);
        await hold('Space', 120000, (s) => jet(s).flying && jet(s).height > 6);
        const throws0 = jet(await P.read()).throws ?? 0;
        // (held until the game has seen it held — a frame or more —, a little longer, let go)
        await P.page.mouse.down({ button: 'right' });
        await P.page.mouse.down();
        await until(P, 60000, (s) => (jet(s).thrownHeld ?? 0) > 0); await sleep(600);
        await P.page.mouse.up();
        const thrown = await until(P, 60000, (s) => (jet(s).throws ?? 0) > throws0);
        await sleep(600); await photo('freejetpack-grenade');
        await P.page.mouse.up({ button: 'right' });
        await check('freejetpack', 'a grenade while flying: thrown as the left button is let go, still flying', thrown.ok && jet(thrown.state).flying,
          { jetpack: jet(thrown.state) });
        await P.cmd('swimcam off');
        }
        if (!part('sea')) return;
        // -- down into the sea: the swim's, its flames out (still on his back)
        await P.cmd(`jetput ${SWIM.drop.join(' ')} 0`);
        await until(P, 60000, (s) => distance(jet(s).pos, SWIM.drop) < 6);
        const sea = await hold('ControlLeft', 180000, (s) => s?.swim?.mode === 'surface' && jet(s).waterStops >= 1);
        await check('freejetpack', 'down into the sea: swimming, its flames out, still on his back', sea.ok && jet(sea.state).draw === 1 && jet(sea.state).worn,
          { jetpack: jet(sea.state), swim: sea.state?.swim?.mode });
        await P.cmd('swimcam 2 -4 1.5'); await sleep(1500);
        await photo('freejetpack-sea');
        await P.cmd('swimcam off');
      },
      async freeini() {
        // (2026-12-01: the save menu's crash, SaveINISettings — the bindings' name list one short, read past its end —,
        // and a damaged reVC.ini's: the engine's own check of each case, "initest", re3.cpp — a made file read and written
        // as the game does, twice, its result checked, the player's file put back —, then the pause menu's save written)
        const [P] = clients;
        if (!await freeGame('freeini')) return;
        const ini = (s) => s?.iniTest ?? {};
        for (const [name, what] of [['old', 'an earlier build\'s bindings\' names: read with them, the player\'s keys kept, written with the right ones'],
          ['keys', 'every keyboard key bound, written and read back the same (",", "#", control characters among them)'],
          ['badbindings', 'bindings of no key (empty, unknown, past the range, 20,000 characters): left at their defaults, no crash'],
          ['garbage', '64 KB of random bytes: read and written, no crash'],
          ['big', '3,000 unknown sections of 30 keys, 8 KB values: kept, no crash'],
          ['truncated', 'a file cut in a line: read and written, no crash'],
          ['range', 'a language and a radio station no menu offers: the defaults']]) {
          const runs0 = ini(await P.read()).runs ?? 0;
          await P.cmd(`initest ${name}`);
          const r = await until(P, 120000, (s) => (ini(s).runs ?? 0) > runs0);
          await check('freeini', `${name}: ${what}`, r.ok && ini(r.state).ok === true && ini(r.state).case === name, { iniTest: ini(r.state) });
        }
        // (and the game's own save of its settings, the player's file back: the pause menu's Save Game, its screen)
        await P.cmd('menu');
        const pause = await until(P, 60000, (s) => s?.menuActive === true);
        await check('freeini', 'still running: the pause menu opens', pause.ok, { menuActive: pause.state?.menuActive });
        await P.cmd('key ESC');
      },
      async freelists() {
        // (2026-12-01: a view's lists of entities grow as it asks — CViewEntityList, CLinkList's growth —: Ocean Beach
        // asked more than 4,000 of the game's 2,000-long list, written past it then capped; measured here where it did:
        // the sea off the beach, the beach, Downtown from the air)
        const [P] = clients;
        if (!await freeGame('freelists')) return;
        const lists = (s) => s?.renderLists ?? {};
        // (MMO_LISTS_ISLAND=0: the whole map loaded — the menu's "Island loading" at its first value —, the most a view
        // can ask)
        if (process.env.MMO_LISTS_ISLAND) { await P.cmd(`render island ${process.env.MMO_LISTS_ISLAND}`); await P.cmd('render lod 3'); await sleep(2000); }
        // (each view toward the city: Orthros' draw distance shows it all from there)
        for (const [label, cmd, face, cam] of [['the sea off Ocean Beach, toward the city', `swimtp ${SWIM.drop.join(' ')}`, 'swimface 75', 'swimcam 0 -6 2.5'],
          ['Ocean Beach\'s sand, toward the city', `swimtp ${SWIM.beach.join(' ')}`, `swimface ${SWIM.beachHeading}`, 'swimcam 0 -6 2.5'],
          ['over Ocean Drive, 20 m up, north along the beach', 'jetput 600 -1264 21 0', '', 'swimcam 0 -6 2'],
          ['Downtown from 60 m up, south over the city', 'jetput -378.5 -589.1 85 180', '', 'swimcam 0 -8 3'],
          ['Oleta from 40 m up, south over the island and Vice Point', `jetput ${ISLANDS[0][2][0]} ${ISLANDS[0][2][1]} ${ISLANDS[0][2][2] + 40} 180`, '', 'swimcam 0 -8 3']]) {
          if (cmd.startsWith('jetput')) { await P.cmd('jetpack on'); await until(P, 60000, (s) => s?.jetpack?.worn === true); }
          await P.cmd(cmd); await sleep(3000); if (face) await P.cmd(face); await P.cmd(cam);
          // (the view settled: its streaming done — a few seconds of frames —, then its lists read)
          const settled = await until(P, 120000, (s) => (s?.render?.streaming?.requested ?? 99) < 5 && (lists(s).visible?.[0] ?? 0) > 0);
          await sleep(4000);
          const s = await P.read(), l = lists(s);
          await photo(`freelists-${label.replace(/[^A-Za-z]+/g, '-').toLowerCase()}`);
          await check('freelists', `${label}: every visible entity in its list (now ${l.visible?.[0]}, most ${l.visible?.[1]}, capacity ${l.visible?.[2]}), the off-screen ones too`,
            settled.ok && l.visible?.[2] >= l.visible?.[1] && l.offscreen?.[2] >= l.offscreen?.[1] && s?.menuActive === false,
            { renderLists: l, render: s?.render });
        }
        // (the growth itself: the lists made 32 long, the beach toward the city again — they must grow back past it, the
        // game drawing on)
        await P.cmd('render lists 32');
        await P.cmd(`swimtp ${SWIM.beach.join(' ')}`); await sleep(3000); await P.cmd(`swimface ${SWIM.beachHeading}`); await P.cmd('swimcam 0 -6 2.5');
        const grew = await until(P, 120000, (s) => (lists(s).visible?.[3] ?? 0) >= 1 && (lists(s).alphaEntities?.[1] ?? 0) >= 1 && (lists(s).visible?.[1] ?? 0) > 32);
        await sleep(3000);
        const g = await P.read(), gl = lists(g);
        await photo('freelists-grown');
        await check('freelists', `made 32 long, the lists grow back: visible most ${gl.visible?.[1]} in ${gl.visible?.[2]} (grown ${gl.visible?.[3]} times), transparent things ${gl.alphaEntities?.[0]} (grown ${gl.alphaEntities?.[1]})`,
          grew.ok && gl.visible?.[2] >= gl.visible?.[1] && g?.menuActive === false, { renderLists: gl });
        await P.cmd('swimcam off');
      },
      async freeswim() {
        // (one page, the free mode: the swim's every way in and out, as the owner plays)
        const [P] = clients;
        if (!await freeGame('freeswim')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        const h0 = swimOf(await P.read())?.health;
        await P.cmd(`swimtp ${SWIM.drop.join(' ')}`);
        const sea = await until(P, 90000, (s) => swimOf(s)?.mode === 'surface' && Math.abs(swimOf(s).depth) < 0.4 && /tread/i.test(swimOf(s).anim));
        if (!await check('freeswim', 'fallen 14 m into the sea: treading water at its surface, unhurt, no weapon in hand', sea.ok &&
          swimOf(sea.state).health >= h0 && !swimOf(sea.state).weaponShown, { swim: swimOf(sea.state), h0 })) return;
        await photo('freeswim-tread');
        // (his speed measured: the velocity the game moves him by — three times the first one since 2026-12-01: the
        // breaststroke 4.05 m/s, the crawl 7.8, under water 4.5 —, the strokes played as fast)
        const moving = (s) => Math.hypot(s?.swimPhys?.vel?.[0] ?? 0, s?.swimPhys?.vel?.[1] ?? 0);
        await P.cmd('swimmove 5');
        const breast = await until(P, 90000, (s) => /breast/i.test(swimOf(s)?.anim ?? '') && moving(s) > 3.6);
        await check('freeswim', 'the walk key: the breaststroke, three times as fast as before (4 m/s)', breast.ok && swimOf(breast.state).animSpeed > 1.5,
          { speed: moving(breast.state), swim: swimOf(breast.state) });
        await photo('freeswim-breaststroke');
        await P.cmd('swimmove 5 sprint');
        const crawl = await until(P, 90000, (s) => /crawl/i.test(swimOf(s)?.anim ?? '') && moving(s) > 7.0);
        await check('freeswim', 'the sprint key: the crawl, three times as fast as before (7.8 m/s)', crawl.ok && swimOf(crawl.state).animSpeed > 2.4,
          { speed: moving(crawl.state), swim: swimOf(crawl.state) });
        await photo('freeswim-crawl');
        // (the crouch key held 0.6 s: some 2.5 m down — three times as fast as the first swim's, its 1.5 s)
        await P.cmd('swimmove 0'); await P.cmd('swimdown 0.6');
        const under = await until(P, 40000, (s) => swimOf(s)?.mode === 'under' && swimOf(s).depth > 1.5 && swimOf(s).breath < 30);
        await check('freeswim', 'the crouch key: a dive under water, its breath running', under.ok, { swim: swimOf(under.state) });
        await photo('freeswim-under');
        await P.cmd('swimmove 3');
        const underFast = await until(P, 90000, (s) => swimOf(s)?.mode === 'under' && moving(s) > 4.0);
        await P.cmd('swimmove 0');
        await check('freeswim', 'under water, the walk key: three times as fast as before (4.5 m/s)', underFast.ok, { speed: moving(underFast.state), swim: swimOf(underFast.state) });
        const up = await until(P, 180000, (s) => swimOf(s)?.mode === 'surface' && swimOf(s).breath > 29);
        await check('freeswim', 'let go: back up at the surface, its breath whole again', up.ok, { swim: swimOf(up.state) });
        // (out of the water: the beach)
        await P.cmd(`swimtp ${SWIM.beach.join(' ')}`); await sleep(2000); await P.cmd(`swimface ${SWIM.beachHeading}`); await sleep(1000);
        await P.cmd('swimcam 0 -6 2.5'); await sleep(1500); await photo('freeswim-beach-start'); await P.cmd('swimcam off');
        await P.cmd('swimmove 60');
        const shore = await until(P, 180000, (s) => swimOf(s)?.shore >= 1 && swimOf(s).mode === 'off');
        await check('freeswim', 'swum to the beach: he stands up and walks out', shore.ok, { swim: swimOf(shore.state), renderLists: shore.state?.renderLists });
        await sleep(1500); await photo('freeswim-beach'); await P.cmd('swimmove 0');
        // (a quay: pushing forward against it - the walk keys toward it -, he climbs it; seen from his right)
        await P.cmd(`swimtp ${SWIM.quay.join(' ')}`); await sleep(2000); await P.cmd(`swimface ${SWIM.quayHeading}`);
        await until(P, 30000, (s) => swimOf(s)?.mode === 'surface' && Math.abs(swimOf(s).depth) < 0.3);
        await P.cmd('swimmove 3');
        // (the climb's two seconds may fall between two of the page's readings, he swims fast: its count kept)
        const climbing = await until(P, 60000, (s) => swimOf(s)?.mode === 'climb' || (swimOf(s)?.climbs ?? 0) >= 1);
        await P.cmd(`swimface ${SWIM.quayHeading} 90`);
        await photo('freeswim-climb');
        const climbed = await until(P, 60000, (s) => swimOf(s)?.climbs >= 1 && swimOf(s).mode === 'off' && s?.swimPhys?.standing && s.swimPhys.pos[2] > swimOf(s).level + 1.6);
        await check('freeswim', 'pushing against a quay 1 m high: he climbs it, standing on it', climbing.ok && climbed.ok, { swim: swimOf(climbed.state), phys: climbed.state?.swimPhys });
        await photo('freeswim-quay');
        // (a car driven into the sea: he swims out of it as it sinks)
        await P.cmd(`swimtp ${SWIM.sand.join(' ')}`); await sleep(2000); await P.cmd('swimface 0'); await P.cmd('garagespawn admiral'); await sleep(3000);
        let driving = { ok: false };
        for (let i = 0; i < 6 && !driving.ok; i++) { // (the enter key again while it is not read: a frame every few seconds)
          await P.cmd('key F');
          driving = await until(P, 15000, (s) => s?.swimPhys?.driving === true && s.swimPhys.vehicle === 175); // (the Admiral)
        }
        await P.cmd(`swimtp ${offset(SWIM.sea, 0, 0, 2).join(' ')}`);
        const out = await until(P, 90000, (s) => swimOf(s)?.ejects >= 1 && swimOf(s).mode === 'surface');
        await check('freeswim', 'a car driven into the sea: he swims out of it as it sinks, unhurt', driving.ok && out.ok && swimOf(out.state).health > 0,
          { driving: driving.ok, swim: swimOf(out.state) });
        await photo('freeswim-sunk');
        // (then a boat beside him: the enter key)
        await P.cmd('garagespawn squalo'); await sleep(3000); await P.cmd('key F');
        const boat = await until(P, 40000, (s) => swimOf(s)?.boats >= 1 && s?.swimPhys?.driving === true);
        await check('freeswim', 'a boat beside him: the enter key boards it from the water', boat.ok, { swim: swimOf(boat.state), phys: boat.state?.swimPhys, garage: boat.state?.garage?.last });
        await photo('freeswim-boat');
        // (and Vice Extended's way: the jump key in front of a boat climbs onto its deck)
        await P.cmd('key F'); await sleep(3000);
        await P.cmd(`swimtp ${offset(SWIM.sea, 30, 0, 2).join(' ')}`);
        await until(P, 60000, (s) => swimOf(s)?.mode === 'surface');
        await P.cmd('garagespawn squalo'); await sleep(3000);
        const at = await P.read();
        const bp = at?.garage?.last?.pos, me = at?.swimPhys?.pos;
        if (bp && me) {
          const heading = Math.atan2(-(bp[0] - me[0]), bp[1] - me[1]) * 180 / Math.PI;
          await P.cmd(`swimface ${heading.toFixed(1)}`); await sleep(500);
          const b0 = swimOf(at)?.boats ?? 0;
          for (let i = 0; i < 6; i++) {
            await P.cmd('swimmove 0.6'); await sleep(1200); await P.cmd('swimjump');
            const r = await until(P, 4000, (s) => swimOf(s)?.boats > b0);
            if (r.ok) break;
          }
          const deck = await until(P, 20000, (s) => swimOf(s)?.boats > b0 && swimOf(s).mode === 'off' && swimOf(s).last === 'deck');
          await check('freeswim', 'swum to a boat: the jump key climbs onto its deck', deck.ok, { swim: swimOf(deck.state), phys: deck.state?.swimPhys, boat: bp });
          await photo('freeswim-deck');
        } else await check('freeswim', 'swum to a boat: the jump key climbs onto its deck', false, { why: 'no boat made', garage: at?.garage?.last });
      },
      async freemove() {
        // (one page, the free mode: Vice Extended's movements on foot — the crouch, its walk and its roll, the climbs —, as
        // the owner plays; each step waited for in the engine's state, photographed)
        const [P] = clients;
        if (!await freeGame('freemove')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        const loaded = await until(P, 20000, (s) => moveOf(s)?.loaded === true);
        if (!await check('freemove', 'the movements\' animations loaded (anim/orthros_move.ifp)', loaded.ok, { move: moveOf(loaded.state) })) return;
        // (the crouch: the game's key, Vice Extended's stance; walking crouched; up again)
        await P.cmd('movecrouch');
        const crouch = await until(P, 30000, (s) => moveOf(s)?.ducking && moveOf(s).crouch && moveOf(s).stance > 0.9);
        await check('freemove', 'the crouch key: crouched in Vice Extended\'s stance', crouch.ok, { move: moveOf(crouch.state) });
        await photo('freemove-crouch');
        const p0 = moveOf(await P.read())?.pos;
        await P.cmd('swimmove 4');
        const walk = await until(P, 40000, (s) => moveOf(s)?.ducking && /crouch_forward/i.test(moveOf(s).anim) && distance(moveOf(s).pos, p0) > 0.8);
        await check('freemove', 'the walk key crouched: walking crouched, the camera lowered with him', walk.ok && moveOf(walk.state).camDrop > 0.1,
          { move: moveOf(walk.state), from: p0 });
        await photo('freemove-crouchwalk');
        await P.cmd('swimmove 0');
        const still = await until(P, 20000, (s) => moveOf(s)?.ducking && moveOf(s).stance > 0.9 && !/crouch_forward/i.test(moveOf(s).anim));
        await check('freemove', 'stopped: still crouched, in the stance', still.ok, { move: moveOf(still.state) });
        // (the roll: a pistol aimed - the target key held - and a side key)
        await P.cmd('arsenalgive colt45'); await sleep(1500);
        await P.cmd('holdkeys 1.5 aim right');
        const roll = await until(P, 30000, (s) => moveOf(s)?.rolls >= 1);
        await sleep(300); await photo('freemove-roll');
        const rolled = await until(P, 30000, (s) => moveOf(s)?.rolls >= 1 && moveOf(s).ducking && !/roll/i.test(moveOf(s).anim));
        await check('freemove', 'crouched, aiming, a side key: a roll aside, crouched again after it', roll.ok && rolled.ok, { move: moveOf(rolled.state) });
        // (the aim and the side key held on: Vice Extended's rolls may follow one another - the key pressed during one stands
        // him up at its end, a few seconds at the test machine's frames)
        await P.cmd('movecrouch');
        const up = await until(P, 90000, (s) => moveOf(s) && !moveOf(s).ducking && moveOf(s).stance < 0);
        await check('freemove', 'the crouch key again: standing up', up.ok, { move: moveOf(up.state) });
        // (the climbs: a place found on the ground in front of each kind, faced, the jump key)
        for (const kind of ['low', 'high', 'fence']) {
          // (each looked for from the hotel's door, on the street; the last climb over first)
          await until(P, 120000, (s) => moveOf(s) && !moveOf(s).climbing);
          await P.cmd(`swimtp ${PLACES.hotel.join(' ')}`); await sleep(2500);
          const n = moveOf(await P.read())?.find?.count ?? 0;
          await P.cmd(`climbfind ${kind} 40`);
          const found = await until(P, 60000, (s) => moveOf(s)?.find?.count > n);
          const f = moveOf(found.state)?.find;
          if (!f?.ok) { await check('freemove', `a ${kind} climb found within 30 m`, false, { find: f }); continue; }
          await P.cmd(`swimtp ${f.pos.join(' ')}`); await sleep(1500); await P.cmd(`swimface ${f.heading}`); await sleep(1500);
          const before = moveOf(await P.read());
          await P.cmd('swimjump');
          // (the climb's start: a few frames, half a minute at the test machine's slowest)
          const started = await until(P, 60000, (s) => moveOf(s)?.climbs > before.climbs);
          await P.cmd(`swimface ${f.heading} 90`); await sleep(400); await photo(`freemove-climb-${kind}`);
          if (kind === 'high') {
            const hang = await until(P, 60000, (s) => moveOf(s)?.hanging);
            await photo('freemove-climb-hang');
            await check('freemove', 'a high wall: jumped up to its edge, hanging from it', hang.ok, { move: moveOf(hang.state), find: f });
            await P.cmd('swimjump');
          }
          // (the high wall's pull-up: long under SwiftShader)
          const done = await until(P, kind === 'high' ? 180000 : 60000, (s) => moveOf(s)?.climbs > before.climbs && !moveOf(s).climbing && moveOf(s).standing);
          const m = moveOf(done.state);
          const risen = m && before.pos ? m.pos[2] - before.pos[2] : 0;
          const ok = started.ok && done.ok && (kind === 'fence' ? distance(m.pos, before.pos) > 1.0 : risen > Math.min(0.5, f.h * 0.5));
          await check('freemove', `the jump key before ${kind === 'fence' ? 'a fence: vaulted over it' : `a ${kind} ledge (${f.h.toFixed(2)} m): climbed onto it`}`, ok,
            { move: m, from: before.pos, risen, find: f });
          await P.cmd(`swimface ${f.heading}`); await sleep(1200); await photo(`freemove-climbed-${kind}`);
          if (kind === 'low') {
            // (a pedestrian of the game's, the nearest, put at the same place and jumping at it: it climbs too)
            const m0 = moveOf(await P.read());
            await P.cmd(`swimtp ${PLACES.hotel.join(' ')}`); await sleep(1500); // (the player off the ledge's top)
            await P.cmd('pedclimbtest');
            const tried = await until(P, 20000, (s) => moveOf(s)?.pedTests > (m0.pedTests ?? 0));
            if (!moveOf(tried.state)?.pedFound) await skip('freemove', 'a pedestrian climbs the same ledge', 'no pedestrian near the player');
            else {
              const ped = await until(P, 20000, (s) => moveOf(s)?.pedClimbs > m0.pedClimbs);
              await sleep(500); await photo('freemove-ped-climb');
              await check('freemove', 'a pedestrian of the game\'s jumping at the same ledge climbs it', ped.ok, { move: moveOf(ped.state) });
            }
          }
        }
      },
      async freetune() {
        // (one page, the free mode: Vice Extended's tuning in the garage's third view — a Sabre, whose frames take every
        // part —: a spoiler and wheels fitted by a click on their cards, the spoiler taken off with its kind's "none";
        // the car stored as a garage of the game stores it — the 100 % save's records unchanged, its tuning in their
        // spare bits — and made again beside it with its parts)
        const [P] = clients, T = (s) => s?.tuning ?? {}, slotOf = (s, k) => T(s).slots?.[k]?.[0], fitsOf = (s, k) => T(s).slots?.[k]?.[1];
        const tuneGrid = (s) => garageOf(s)?.tune ?? {};
        if (!await freeGame('freetune')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        let inCar = { ok: false };
        for (let i = 0; i < 3 && !inCar.ok; i++) {
          await P.cmd('garagespawn sabre'); await sleep(3000); await P.cmd('key F');
          inCar = await until(P, 60000, (s) => T(s).modifiable === true && T(s).vehicle === 205);
        }
        const fits = [16, 9, 1, 1, 4, 2, 4, 4, 3, 4, 1, 1];
        await check('freetune', 'in a Sabre: Vice Extended\'s tuning installed, its frames taking every part (16 wheels, 9 spoilers, skirts, scoops, vents; the settings)',
          inCar.ok && T(inCar.state).installed === true && fits.every((n, k) => fitsOf(inCar.state, k) === n), { tuning: T(inCar.state) });
        if (!inCar.ok) return;
        // (1, then the tuning view: its cards, their pictures made)
        await P.cmd('garageview tuning'); await sleep(500); await P.press('Digit1');
        const open = await until(P, 120000, (s) => garageOf(s)?.open === true && garageOf(s)?.view === 'tuning' && (tuneGrid(s).cards?.length ?? 0) > 4 &&
          tuneGrid(s).pictures?.shown > 0 && tuneGrid(s).pictures.shownReady === tuneGrid(s).pictures.shown);
        await check('freetune', '1, then the tuning view: the Sabre\'s parts as cards, their pictures made (the car as each part would make it)', open.ok,
          { view: garageOf(open.state)?.view, cards: (tuneGrid(open.state).cards ?? []).map((c) => c[0]).slice(0, 12), pictures: tuneGrid(open.state).pictures });
        await photo('freetune-grid');
        const fit = async (kind, option, slot, label) => {
          // (the card selected first — asked again at the test machine's slowest frames —, then the mouse on it)
          let picked = { ok: false };
          for (let i = 0; i < 3 && !picked.ok; i++) {
            await P.cmd(`tunepick ${kind} ${option}`);
            picked = await until(P, 40000, (s) => tuneGrid(s).placeOf === `${['wheels', 'spoiler'][kind]}:${option}` && (tuneGrid(s).place?.[2] ?? 0) > 0);
          }
          if (!picked.ok) return check('freetune', label, false, { picked: tuneGrid(picked.state).placeOf });
          await mouseOn(P, garageOf(picked.state), tuneGrid(picked.state).place);
          await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
          const done = await until(P, 60000, (s) => slotOf(s, slot) === option);
          await check('freetune', label, picked.ok && done.ok, { picked: tuneGrid(picked.state).placeOf, tuning: T(done.state) });
          return done;
        };
        await fit(1, 3, 1, 'a click on the "Spoiler 3" card: fitted on the Sabre (its spoiler frame)');
        await fit(0, 11, 0, 'a click on the "Classic II" wheels\' card (Vice Extended\'s own): on its four wheels');
        // (the grid's pictures made again with the parts: then the car seen, the garage closed)
        await until(P, 60000, (s) => tuneGrid(s).pictures?.shownReady === tuneGrid(s).pictures?.shown);
        await photo('freetune-grid-fitted');
        await P.cmd('garagemenu');
        await until(P, 20000, (s) => garageOf(s)?.open === false);
        await sleep(2000); await photo('freetune-car');
        // (the spoiler taken off: its kind's "none")
        await P.cmd('garageview tuning'); await P.cmd('garagemenu');
        await until(P, 60000, (s) => garageOf(s)?.open === true && garageOf(s)?.view === 'tuning');
        await fit(1, 0, 1, 'a click on the spoiler\'s "None" card: taken off, the wheels kept');
        await P.cmd('garagemenu');
        // (stored and made again, as a garage of the game does at a save or when the player comes back)
        const before = await P.read(), code = T(before).code;
        await P.cmd('tunestore');
        const stored = await until(P, 90000, (s) => T(s).stores > (T(before).stores ?? 0) && T(s).restoredModel === 205); // (0 frames a second at times)
        await check('freetune', 'stored as a garage of the game stores a car (its 40-byte record), made again: its tuning kept',
          stored.ok && code > 0 && T(stored.state).restored === code && T(stored.state).restoredModel === 205,
          { code, restored: T(stored.state).restored, restoredModel: T(stored.state).restoredModel });
      },
      async freerest() {
        // (one page, the free mode: the rest of Vice Extended — its police paths read, the police's new eyes (more cops
        // a star; in the mansion, out of their sight: hidden; unseen for long: lost, the stars gone), its new cheats on
        // and off, the health coming back up to half, the pause menu map's overlays of collectibles)
        const [P] = clients;
        const V = (s) => s?.vext ?? {}, C = (s) => V(s).cheats ?? {}, POL = (s) => V(s).police ?? {};
        if (!await freeGame('freerest')) return;
        const s0 = await P.read();
        await check('freerest', 'Vice Extended\'s police paths read (data/vext/wanted_paths.ipl: 91), the health\'s regeneration on',
          V(s0).wantedPaths === 91 && V(s0).regen === true, { wantedPaths: V(s0).wantedPaths, regen: V(s0).regen });
        // (the police, in the mansion — where the free mode starts —: two stars, Vice Extended's five cops; no cop sees
        // through its walls: hidden; then as if unseen for long: lost, the stars gone)
        await P.cmd('cheat YOUWONTTAKEMEALIVE');
        const wanted = await until(P, 30000, (s) => POL(s).level === 2 && POL(s).maxCops === 5);
        await check('freerest', 'two stars: Vice Extended\'s five cops (the game\'s three)', wanted.ok, { police: POL(wanted.state) });
        const hidden = await until(P, 60000, (s) => POL(s).hides === true);
        await check('freerest', 'in the mansion, out of the cops\' sight: hidden from the police (unseen for 0.5 s on foot)', hidden.ok,
          { police: POL(hidden.state), pos: hidden.state?.freeMode?.pos });
        await P.cmd('vextunseen 600000');
        const lost = await until(P, 30000, (s) => POL(s).level === 0);
        await check('freerest', 'unseen for long (25 s and 5 s a star): lost by the police, the stars gone', lost.ok, { police: POL(lost.state) });
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        // (its cheats, each on then off: as typed, through the game's reader)
        const flags = { BIGHEADS: 'bigHeads', AEZAKMI: 'noWanted', RCROCKET: 'rcRocket', AIRWAYS: 'airWays', IAMINVINCIBLE: 'invincible' };
        const on = {};
        for (const [code, flag] of Object.entries(flags)) {
          await P.cmd(`cheat ${code}`);
          on[code] = (await until(P, 30000, (s) => C(s)[flag] === true)).ok;
          if (code === 'BIGHEADS') { await sleep(1500); await photo('freerest-bigheads'); }
          if (code === 'AEZAKMI') {
            await P.cmd('cheat YOUWONTTAKEMEALIVE');
            // (the stars the cheat gives taken back by AEZAKMI: waited for, not read once — under a frame a second the
            // first state read after it may be the frame that gave them)
            await sleep(3000);
            on.noStars = (await until(P, 30000, (s) => POL(s).level === 0)).ok;
          }
        }
        for (const code of Object.keys(flags)) await P.cmd(`cheat ${code}`);
        const off = await until(P, 30000, (s) => Object.values(flags).every((f) => C(s)[f] === false));
        await check('freerest', 'its cheats typed: BIGHEADS, AEZAKMI (no star then), RCROCKET, AIRWAYS, IAMINVINCIBLE on, then off again',
          Object.keys(flags).every((c) => on[c]) && on.noStars && off.ok, { on, cheats: C(off.state) });
        // (the health: down to 20, standing still it comes back up)
        await P.cmd('vexthealth 20');
        const low = await until(P, 30000, (s) => V(s).health <= 21);
        const healed = low.ok ? await until(P, 120000, (s) => V(s).health > 25) : low;
        await check('freerest', 'health at 20, standing still out of a fight: it comes back up (to half at most)',
          low.ok && healed.ok && V(healed.state).health <= 50.5, { low: V(low.state).health, health: V(healed.state).health });
        // (the pause menu's map: Tab's overlays — the hidden packages, the rampages —, a package and a rampage put near)
        await P.cmd('vextpickups'); await sleep(1000);
        await P.cmd('menu');
        const pause = await until(P, 90000, (s) => s?.menuActive === true);
        if (!await check('freerest', 'the pause menu', pause.ok, {})) return;
        await P.cmd('vextmap'); await sleep(1500);
        // (the page's Tab first, as a player presses it — again at the slowest frames —, then the game's key)
        let packages = { ok: false };
        for (let i = 0; i < 3 && !packages.ok; i++) { await P.press('Tab'); packages = await until(P, 10000, (s) => V(s).collect?.shown === 1); }
        await sleep(1500); await photo('freerest-map-packages');
        await P.cmd('key TAB');
        const rampages = await until(P, 20000, (s) => V(s).collect?.shown === 2);
        await sleep(1500); await photo('freerest-map-rampages');
        const cl = V(rampages.state).collect ?? {};
        await check('freerest', 'on the map, Tab: the hidden packages\' overlay, then the rampages\' (their icons read; the package and rampage put near counted)',
          packages.ok && rampages.ok && cl.icons === true && cl.packages >= 1 && cl.rampages >= 1, { collect: cl });
        await P.cmd('vextcollect 0'); await P.cmd('key ESC');
      },
      async freelights() {
        // (one page, the free mode, at night: Vice Extended's vehicles and lights — its Admiral's light frames, steering
        // wheel and turn signals on Z, X and Y; its new Perennial II and Manchez; the mods' VCPD WinterGreen as a police
        // bike, its siren lights; the traffic signalling its turns)
        const [P] = clients;
        const V = (s) => s?.vext ?? {}, L = (s) => V(s).lights ?? {};
        if (!await freeGame('freelights')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        await P.cmd('vexttime 22 30');
        // (the icons: a help text's keys as key caps, the radios' logos read, a pistol's sight while aiming)
        const I = (s) => V(s).icons ?? {};
        await P.cmd('vexthelp');
        const help = await until(P, 20000, (s) => I(s).helpIcons >= 3);
        await sleep(1500); await photo('freelights-help-key-icons');
        await check('freelights', 'a help text naming three keys: their key caps (Orthros\' key icons), the radios\' logos read', help.ok && I(help.state).keys === true && I(help.state).radio === true,
          { icons: I(help.state) });
        await P.cmd('arsenalgive colt45');
        const armed = await until(P, 20000, (s) => I(s).weaponSight === 2);
        await P.page.mouse.down({ button: 'right' }); await sleep(2500); await photo('freelights-pistol-sight'); await P.page.mouse.up({ button: 'right' });
        await check('freelights', 'the pistol in hand: its sight (Vice Extended\'s weapon sights, "complex" by default)', armed.ok && I(armed.state).sights === true && I(armed.state).sightPref === 2,
          { icons: I(armed.state) });
        // (Vice Extended's distant lights at night: their cost a frame)
        const dl = await until(P, 20000, (s) => V(s).distantLights?.on === true && V(s).distantLights.ms > 0);
        await sleep(1500); await photo('freelights-night-distant-lights');
        await check('freelights', 'at night, Vice Extended\'s distant lights on (their cost a frame measured)', dl.ok, { distantLights: V(dl.state).distantLights });
        // (on foot first - F again at the slowest frames -, the vehicle made beside the player, F again until in it)
        const leave = async () => {
          let out = { ok: (L(await P.read()).model ?? -1) === -1 };
          for (let i = 0; i < 4 && !out.ok; i++) { await P.cmd('key F'); out = await until(P, 45000, (s) => L(s).model === -1); }
          await sleep(1500);
          return out.ok;
        };
        // (each vehicle made at a place of its own along Ocean Drive: F takes the nearest vehicle, the last one's else)
        let rides = 0;
        const ride = async (model, id) => {
          let r = { ok: false };
          for (let i = 0; i < 3 && !r.ok; i++) {
            await leave();
            await P.cmd(`swimtp 245 ${-1300 + 70 * (++rides)} 11`); await sleep(4000);
            await P.cmd(`garagespawn ${model}`); await sleep(5000);
            for (let k = 0; k < 3 && !r.ok; k++) { await P.cmd('key F'); r = await until(P, 40000, (s) => L(s).model === id); }
          }
          return r;
        };
        // (Vice Extended's Admiral: its light frames, its "lights" textures, its steering wheel; Z, X, Y)
        const admiral = await ride('admiral', 175);
        await check('freelights', 'in Vice Extended\'s Admiral: its light frames and "lights"/"lightson" textures, its steering wheel',
          admiral.ok && L(admiral.state).newLights === true && L(admiral.state).lightTextures === true && L(admiral.state).steeringWheel === true,
          { lights: L(admiral.state) });
        if (admiral.ok) {
          // (a key the game may miss at its slowest frames: pressed again while the state has not changed)
          const sig = async (key, want) => {
            let r = { ok: false };
            for (let i = 0; i < 3 && !r.ok; i++) {
              const before = JSON.stringify(L(await P.read()).signals);
              await P.cmd(`key ${key}`);
              r = await until(P, 25000, (s) => JSON.stringify(L(s).signals) === JSON.stringify(want) || JSON.stringify(L(s).signals) !== before);
              r.ok = JSON.stringify(L(r.state).signals) === JSON.stringify(want);
              if (!r.ok && JSON.stringify(L(r.state).signals) !== before) break; // (changed, but not to this: a fault, not a lost key)
            }
            return r;
          };
          const left = await sig('Z', [1, 0]), right = await sig('X', [0, 1]), hazard = await sig('Y', [1, 1]);
          await sleep(1500); await photo('freelights-admiral-hazard');
          const off = await sig('Y', [0, 0]);
          await check('freelights', 'its turn signals: Z left, X right, Y the hazard lights, Y again off', left.ok && right.ok && hazard.ok && off.ok,
            { left: left.ok, right: right.ok, hazard: hazard.ok, off: off.ok, lights: L(off.state) });
          await leave();
        }
        // (the traffic: a car signalling its turn ahead - here, in the busy streets of the start, before the rides' quieter
        // places)
        const traffic = await until(P, 120000, (s) => L(s).trafficSignalling > 0);
        await check('freelights', 'the traffic signals its turns (a driven car with a turn signal on)', traffic.ok, { lights: L(traffic.state) });
        // (its new vehicles: the Perennial II, the Manchez)
        const peren = await ride('peren2', 7100);
        await check('freelights', 'Vice Extended\'s Perennial II (7100): driven, its light frames', peren.ok && L(peren.state).newLights === true, { lights: L(peren.state) });
        await sleep(1500); await photo('freelights-perennial2');
        if (peren.ok) await leave();
        const manchez = await ride('manchez', 7103);
        await check('freelights', 'Vice Extended\'s Manchez (7103): ridden', manchez.ok, { lights: L(manchez.state) });
        await sleep(1500); await photo('freelights-manchez');
        if (manchez.ok) await leave();
        // (the mods' VCPD WinterGreen: a police bike — Vice Extended's siren lights and antenna)
        const wg = await ride('vcswgrnp', 6007);
        let siren = { ok: false };
        if (wg.ok) { await P.cmd('vextsiren'); siren = await until(P, 20000, (s) => L(s).siren === true); await sleep(1500); await photo('freelights-police-bike-siren'); }
        await check('freelights', 'the mods\' VCPD WinterGreen: a police bike (its role), its siren and siren lights on', wg.ok && L(wg.state).policeBike === true && siren.ok,
          { lights: L(siren.state ?? wg.state) });
        if (wg.ok) { await P.cmd('vextsiren'); await leave(); }
        // (no autosave in the free mode: a mission passed changes nothing)
        await P.cmd('vextmissionpassed'); await sleep(8000);
        const A = (await P.read())?.vext?.autosave ?? {};
        await check('freelights', 'the free mode: a mission passed saves nothing (the story\'s autosave only)', A.saves === 0 && A.pending === false && A.slotOk === false, { autosave: A });
      },
      async photo() {
        // (a shared world, which cannot pause: A's photo mode with the world going on - its clock -, A held still - its
        // controls off -, the sky's and the character's tabs left out - E from the camera's: the light's -; A hurt: closed)
        const F = (s) => s?.vext?.photo ?? {};
        await healed();
        await A.cmd(tpCommand(PLACES.hotel));
        const placed = await until(A, 60000, (s) => distance(s?.pos, PLACES.hotel) < 3);
        if (!await check('photo', 'A at the hotel', placed.ok, { A: vec(placed.state?.pos) })) return;
        let on = { ok: false };
        for (let i = 0; i < 2 && !on.ok; i++) { await A.press('KeyP'); on = await until(A, 60000, (s) => F(s).on === true); }
        const c0 = (await A.read())?.world?.clock;
        const going = await until(A, 45000, (s) => !!s?.world?.clock && s.world.clock !== c0 && F(s).on === true);
        await check('photo', 'P in a shared world: the photo mode, the world going on (its clock), A held still (its controls off)',
          on.ok && going.ok && F(going.state).pausesWorld === false && F(going.state).holdsPlayer === true && F(going.state).playerControls === false,
          { photo: F(going.state ?? on.state), clock: [c0, going.state?.world?.clock] });
        const hold = async (code, predicate, ms = 30000) => {
          await A.page.keyboard.down(code);
          const r = await until(A, ms, predicate);
          await A.page.keyboard.up(code); await sleep(800);
          return r;
        };
        const menu = await hold('Tab', (s) => F(s).menu === true);
        const tab = menu.ok ? await hold('KeyE', (s) => F(s).tab !== 0) : menu;
        await sleep(1500); await photo('photo-world-menu', [A]);
        await check('photo', 'its menu: E from the camera\'s tab to the light\'s (the character\'s and the sky\'s left out)', menu.ok && tab.ok && F(tab.state).tab === 3,
          { photo: F(tab.state ?? menu.state) });
        if (!o.admins) { await hold('KeyP', (s) => F(s).on === false); return skip('photo', 'A hurt: the photo mode closed', 'needs --admins (vexthealth)'); }
        await A.cmd('vexthealth 40');
        const closed = await until(A, 30000, (s) => F(s).on === false && F(s).playerControls === true);
        await check('photo', 'A hurt: the photo mode closed, A\'s controls back', closed.ok, { photo: F(closed.state), health: closed.state?.health });
        await healed();
      },
      async freephoto() {
        // (one page, the free mode: Vice Extended's pedestrians' colours on the streets and its pad's icons read; its photo
        // mode on P - the game paused -, its menu on Tab, a tab on E, a skin of the dressing worn by the stand-in, the
        // camera moved by W, a photo on T downloaded by the page, P again: closed; then the pause menu's row)
        const [P] = clients;
        const V = (s) => s?.vext ?? {}, F = (s) => V(s).photo ?? {};
        // (a key held until the game shows it took it: at a frame or less a second, a short press falls between two frames)
        const hold = async (code, predicate, ms = 30000) => {
          await P.page.keyboard.down(code);
          const r = await until(P, ms, predicate);
          await P.page.keyboard.up(code); await sleep(800);
          return r;
        };
        if (!await freeGame('freephoto')) return;
        // (three cab drivers - Vice Extended's hmoca, three colours - made ahead: each the next colour)
        let peds = { ok: false };
        for (let i = 0; i < 2 && !peds.ok; i++) { await P.cmd('vextped hmoca 3'); peds = await until(P, 60000, (s) => (V(s).peds?.varied ?? 0) >= 3 && (V(s).peds?.colours ?? 0) >= 3); }
        await sleep(1500); await photo('freephoto-peds');
        await check('freephoto', 'Vice Extended\'s pedestrians\' colours: three of a model made, each in its next colour', peds.ok, { peds: V(peds.state).peds });
        await check('freephoto', 'Vice Extended\'s pad icons (d-pad, select, sticks): their nine textures read', V(peds.state).padIcons === 9, { padIcons: V(peds.state).padIcons });
        // (P: the photo mode, the game paused - its time still -, the player's controls kept as they were)
        // (P, its effect waited for - a press again before it shows would close it -; refused during a fade, the free
        // game's first one long at a frame a second: pressed again then)
        let on = { ok: false };
        for (let i = 0; i < 8 && !on.ok; i++) { await P.press('KeyP'); on = await until(P, 30000, (s) => F(s).on === true); }
        const t0 = F(await P.read()).gameMs;
        await sleep(4000);
        const still = await P.read();
        await check('freephoto', 'P: the photo mode, the game paused (its time still)', on.ok && F(still).pausesWorld === true && F(still).holdsPlayer === false && F(still).gameMs === t0,
          { photo: F(still), gameMs: [t0, F(still).gameMs] });
        // (its menu on Tab, the character's tab on E, its clothes - the dressing's skins - on the stand-in)
        const menu = await hold('Tab', (s) => F(s).menu === true);
        const tab = menu.ok ? await hold('KeyE', (s) => F(s).tab === 1) : menu;
        const clothes = tab.ok ? await hold('KeyS', (s) => F(s).item === 1) : tab;
        const worn = clothes.ok ? await hold('KeyD', (s) => F(s).standIn >= 0) : clothes;
        await sleep(2000); await photo('freephoto-menu-character');
        await check('freephoto', 'its menu on Tab, the character\'s tab on E, a skin of the dressing worn by its stand-in (D)', menu.ok && tab.ok && worn.ok,
          { photo: F(worn.state ?? tab.state ?? menu.state) });
        // (the menu closed: W moves the camera)
        await hold('Tab', (s) => F(s).menu === false);
        const cam0 = F(await P.read()).cam;
        await P.page.keyboard.down('KeyW');
        const moved = await until(P, 30000, (s) => distance(F(s).cam, cam0) > 0.5);
        await P.page.keyboard.up('KeyW');
        await check('freephoto', 'W: its camera moved', moved.ok, { cam: [cam0, F(moved.state).cam] });
        // (T: a photo - the frame without the menu -, downloaded by the page as a PNG)
        const download = P.page.waitForEvent('download', { timeout: 60000 }).catch(() => null);
        const shot = await hold('KeyT', (s) => F(s).photos >= 1);
        const file = await download;
        if (file) await file.saveAs(path.join(out, 'freephoto-downloaded.png')).catch(() => {}); // (the photo itself kept beside the check's)
        const kept = await P.page.evaluate(() => window.portSession?.engine?.orthrosPhotos ?? null).catch(() => null);
        await sleep(1500); await photo('freephoto-photo-taken');
        await check('freephoto', 'T: a photo, downloaded by the page as a PNG', shot.ok && !!file && /^vice-city-\d{8}-\d{6}\.png$/.test(file.suggestedFilename()) && (kept?.[0]?.bytes ?? 0) > 20000,
          { photos: F(shot.state).photos, file: file?.suggestedFilename() ?? null, kept });
        // (P again: closed, the stand-in gone, the game going on)
        let off = { ok: false };
        for (let i = 0; i < 2 && !off.ok; i++) { await P.press('KeyP'); off = await until(P, 60000, (s) => F(s).on === false); }
        const t1 = F(await P.read()).gameMs;
        const going = await until(P, 20000, (s) => F(s).gameMs > t1);
        await check('freephoto', 'P again: closed, its stand-in gone, the game going on', off.ok && F(off.state).standIn === -1 && going.ok && F(going.state).playerControls === true,
          { photo: F(going.state ?? off.state) });
        // (the pause menu's "Photo mode" row: the pad's way in)
        const menuOf = (s) => s?.speedometer?.menu ?? null;
        await P.cmd('menu');
        let row = false;
        for (let i = 0; i < 12 && !row; i++) {
          const m = menuOf((await until(P, 15000, (s) => menuOf(s)?.[0] === 'FET_PAU')).state);
          if (m?.[1] === 'FEM_PHT') { row = true; break; }
          await P.cmd('key DOWN'); await until(P, 20000, (s) => menuOf(s)?.[1] !== m?.[1]);
        }
        let byMenu = { ok: false };
        for (let i = 0; i < 3 && row && !byMenu.ok; i++) { await P.cmd('key ENTER'); byMenu = await until(P, 20000, (s) => F(s).on === true && s?.menuActive === false); }
        await check('freephoto', 'the pause menu\'s "Photo mode" row: the photo mode', row && byMenu.ok, { photo: F(byMenu.state) });
        if (byMenu.ok) { await P.press('KeyP'); await until(P, 20000, (s) => F(s).on === false); }
      },
      async freewater() {
        // (one page, the free mode at noon: the water far from the camera photographed from the same places each run -
        // the bay between Starfish Island and Washington Beach, the open sea off Ocean Beach -: the owner's pink and white
        // sheet where the far water should be, 2026-12-01; MMO_WATER_SPOTS=x,y,heading;... other places)
        const [P] = clients;
        if (!await freeGame('freewater')) return;
        await P.cmd('vexttime 12 0');
        const spots = (process.env.MMO_WATER_SPOTS ?? '-120,-520,270;40,-520,90;-60,-700,0;-200,-330,180;694.36,-1275.95,67.5')
          .split(';').map((t) => t.split(',').map(Number));
        let shots = 0;
        for (const [x, y, h] of spots) {
          await P.cmd(`swimtp ${x} ${y} -200`);
          const there = await until(P, 90000, (s) => Math.hypot((s?.freeMode?.pos?.[0] ?? 1e9) - x, (s?.freeMode?.pos?.[1] ?? 1e9) - y) < 8);
          await P.cmd(`swimface ${h}`);
          await sleep(6000); // (the scene streamed in, a few frames drawn)
          if (process.env.MMO_WATER_AB) { // (the same view with the water's wrap left to the state - as before - then set)
            await P.cmd('waterwrap 0'); await sleep(5000); await photo(`freewater-${x}_${y}_${h}-before`);
            await P.cmd('waterwrap 1'); await sleep(5000);
          }
          await photo(`freewater-${x}_${y}_${h}`, clients, 90000);
          shots += there.ok ? 1 : 0;
          console.log('WEBGL RANGES', `${x},${y}`, JSON.stringify(await readWebglRanges(P.page)));
        }
        await check('freewater', 'the water photographed from each place (at noon)', shots === spots.length, { shots, spots: spots.length });
        // (from above: the camera fixed over the bay - "view", orthros_render.cpp -, the whole bay far water)
        const views = (process.env.MMO_WATER_VIEWS ?? '-378,-560,55,-800,-500,5;-160,-620,45,150,-560,5').split(';').filter(Boolean).map((t) => t.split(',').map(Number));
        for (const [vx, vy, vz, tx, ty, tz] of views) {
          await P.cmd(`view ${vx} ${vy} ${vz} ${tx} ${ty} ${tz}`);
          // (fixed, then the scene streamed in - nothing requested over three looks -, a few frames drawn: 0-3 a second here)
          await until(P, 60000, (s) => s?.render?.view === true);
          let calm = 0;
          await until(P, 90000, (s) => { calm = s?.render?.streaming?.requested === 0 ? calm + 1 : 0; return calm >= 3; });
          await sleep(6000);
          await photo(`freewater-view-${vx}_${vy}_${vz}`, clients, 90000);
          console.log('WEBGL RANGES', `view ${vx},${vy},${vz}`, JSON.stringify(await readWebglRanges(P.page)));
        }
        if (views.length) await P.cmd('view off');
        const ranges = await readWebglRanges(P.page);
        await check('freewater', 'no WebGL draw fetches vertices past its buffers (each GPU answers those its own way)', ranges && ranges.draws > 0 && ranges.outOfRange === 0,
          ranges ? { draws: ranges.draws, outOfRange: ranges.outOfRange, errors: ranges.errors, faults: ranges.faults, first: ranges.first.slice(0, 3) } : { audit: 'missing' });
      },
      async freepara() {
        // (one page, the free mode: the parachute as the owner plays it (orthros_parachute.cpp) — out of a helicopter in
        // flight 90 m over the sea by the game's exit key, free fall, the canopy opened by hand (the game's Fire: the mouse's
        // left button), steered left and braked by the walk's keys (by their places: A, S), landed in the water: swimming;
        // then off the roof of Downtown's highest tower by the Hyman Condo's door (PLACES.far), walked over its edge (W), no
        // key: the canopy opened by itself at 35 m, landed on the ground with San Andreas' landing, unhurt)
        const [P] = clients;
        const para = (s) => s?.para ?? {};
        const angle = (a, b) => { const d = ((a - b) % 360 + 540) % 360 - 180; return Math.abs(d); };
        const holdKey = async (code, ms, predicate) => { await P.page.keyboard.down(code); const r = await until(P, ms, predicate); await P.page.keyboard.up(code); return r; };
        const holdFire = async (ms, predicate) => { await P.page.mouse.move(640, 360); await P.page.mouse.down(); const r = await until(P, ms, predicate); await P.page.mouse.up(); return r; };
        if (!await freeGame('freepara')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        // (their atomics still there once a game started: CStreaming::ReInit removes no model read from a model file)
        const p0 = para(await P.read());
        if (!await check('freepara', 'its animations and models in (the objects 7200, 7201 and their atomics)', p0.loaded === true && p0.models?.[0] === 7200 &&
          p0.models?.[1] === 7201 && p0.atomics?.[0] === 1 && p0.atomics?.[1] === 1, { para: p0 })) return;
        const h0 = p0.health, a0 = p0.armour;
        const unhurt = (s) => para(s).health >= h0 && para(s).armour >= a0;
        const parts = (process.env.MMO_PARA_PARTS ?? 'heli,tower').split(','); // (MMO_PARA_PARTS=tower: the tower's jump alone)
        if (parts.includes('heli')) {
        // -- a helicopter 90 m over the sea off Ocean Beach, the player its driver; out of it by the exit key (F's place)
        await P.cmd(`paraheli ${SWIM.sea[0]} ${SWIM.sea[1]} 90 90`);
        const heli = await until(P, 60000, (s) => para(s).inVehicle === true);
        if (!await check('freepara', 'a helicopter 90 m over the sea, the player its driver', heli.ok, { para: para(heli.state) })) return;
        await P.cmd('paracam 0 -10 3'); await sleep(3000); await photo('freepara-heli');
        const fall = await holdKey('KeyF', 120000, (s) => para(s).mode === 'freefall');
        await check('freepara', 'out of the helicopter in flight (the exit key): free fall, the pack on his back', fall.ok &&
          para(fall.state).fromAircraft === 1 && para(fall.state).draw === 1 && para(fall.state).weaponShown === false, { para: para(fall.state) });
        await sleep(1500); await photo('freepara-freefall');
        // -- the canopy opened by hand: the game's Fire, the mouse's left button
        const opened = await holdFire(60000, (s) => ['opening', 'open'].includes(para(s).mode));
        await check('freepara', 'the canopy opened by hand (Fire: the mouse\'s left button), over the auto-opening\'s height', opened.ok &&
          para(opened.state).manual === 1 && para(opened.state).auto === 0 && para(opened.state).openHeight > 36, { para: para(opened.state) });
        await sleep(2500); await photo('freepara-opening');
        const open = await until(P, 120000, (s) => para(s).mode === 'open');
        await P.cmd('paracam 0 -14 1'); await sleep(2500); await photo('freepara-open');
        // -- steered left (the walk's left key: A's place, an AZERTY's Q), then braked (S)
        const h1 = para(open.state).heading;
        const left = await holdKey('KeyA', 60000, (s) => /steerL/i.test(para(s).anim) && angle(para(s).heading, h1) > 25);
        await check('freepara', 'steered left (the walk\'s left key): he turns, the canopy banks (San Andreas\' PARA_steerL)', left.ok,
          { para: para(left.state), from: h1 });
        await photo('freepara-steer-left');
        const brake = await holdKey('KeyS', 60000, (s) => /decel/i.test(para(s).anim) && para(s).forward < 5);
        await check('freepara', 'braked (the walk\'s back key): slower (San Andreas\' PARA_decel)', brake.ok, { para: para(brake.state) });
        await photo('freepara-brake');
        // -- down into the sea: the canopy let go a metre over it, the swim's
        const sea = await until(P, 400000, (s) => para(s).waterLandings >= 1 && s?.swim?.mode === 'surface');
        await check('freepara', 'landed in the sea: the canopy let go, swimming, unhurt', sea.ok && unhurt(sea.state),
          { para: para(sea.state), swim: sea.state?.swim?.mode, h0, a0 });
        await P.cmd('paracam 0 -6 2'); await sleep(3000); await photo('freepara-swimming');
        }
        if (!parts.includes('tower')) return;
        // -- Downtown's highest tower by the Hyman Condo's door (PLACES.far: its save point — stood on, the save screen
        // opens —, 25 m from it): its roof found, stood on, its nearest edge faced
        const near = offset(PLACES.far, 25, 0, 0);
        await P.cmd(`paraput ${near.join(' ')} 0`);
        await until(P, 60000, (s) => distance(s?.freeMode?.pos, near) < 5);
        await sleep(8000); // (its collisions streamed in)
        const before = para(await P.read());
        await check('freepara', 'put in Downtown\'s street: no parachute (a teleport\'s fall is not a jump)', before.mode === 'off' &&
          before.starts === p0.starts + (parts.includes('heli') ? 1 : 0), { para: before });
        const [fx, fy] = PLACES.far;
        await P.cmd(`paratop ${fx - 150} ${fy - 150} ${fx + 150} ${fy + 150} 4`);
        const top = await until(P, 30000, (s) => (para(s).top?.[2] ?? -1000) > 40);
        if (!await check('freepara', 'Downtown\'s highest roof by the Hyman Condo found', top.ok, { top: para(top.state).top })) return;
        const [tx, ty, tz] = para(top.state).top;
        await P.cmd(`paraput ${tx} ${ty} ${tz + 1.5} 0`);
        await until(P, 60000, (s) => distance(s?.freeMode?.pos, [tx, ty, tz + 1]) < 3);
        await sleep(3000);
        await P.cmd('paraedge');
        const edge = await until(P, 30000, (s) => para(s).edge?.[0] === 1);
        if (!await check('freepara', 'on that roof, facing its nearest edge', edge.ok, { edge: para(edge.state).edge, top: [tx, ty, tz] })) return;
        await P.cmd('paracam 1.5 -6 2.5'); await sleep(4000); await photo('freepara-roof');
        // (off the edge: a step past it at the roof's height — its railing in the way of a walk —, then he falls)
        const ready = para(await P.read()); // (his life before the leap: the tower's landing compared with it)
        await P.cmd('paraleap');
        const jump = await until(P, 120000, (s) => para(s).mode === 'freefall');
        await check('freepara', 'off the tower\'s roof: free fall, the parachute given', jump.ok &&
          para(jump.state).startHeight >= 18, { para: para(jump.state), roof: tz });
        await P.cmd('paracam 0 -8 4'); await sleep(1500); await photo('freepara-tower-fall');
        const autos = para(jump.state).auto;
        const auto = await until(P, 200000, (s) => para(s).auto > autos);
        await check('freepara', 'no key: the canopy opened by itself near the ground (35 m)', auto.ok && para(auto.state).openHeight <= 36 &&
          para(auto.state).openHeight > 20, { para: para(auto.state) });
        await sleep(2000); await photo('freepara-auto-open');
        const landing = await until(P, 400000, (s) => para(s).landings >= 1);
        await check('freepara', 'landed on the ground: San Andreas\' landing (PARA_Land), the canopy collapsing', landing.ok &&
          /para_land/i.test(para(landing.state).anim), { para: para(landing.state) });
        await P.cmd('paracam 3 -6 1.5'); await sleep(1000); await photo('freepara-landing');
        const done = await until(P, 120000, (s) => para(s).mode === 'off');
        await check('freepara', 'back on his feet, unhurt, the canopy and the pack gone', done.ok && para(done.state).health >= ready.health &&
          para(done.state).armour >= ready.armour && para(done.state).draw === 0 && para(done.state).landSpeed < 8,
          { para: para(done.state), before: [ready.health, ready.armour] });
        await P.cmd('paracam off');
      },
      async loadmodes() {
        // (one page: the main menu's "Load Game" - its selector on the saves of either mode - loads a free game, then that
        // free game's pause menu - "Start New Game", "Load Game", its selector opened on Free Mode, switched to Story Mode -
        // loads a story game; the saves made by the test hook from the game completed at 100 %, one of each mode)
        const [P] = clients;
        const S = (s) => s?.pauseSave ?? {}, menuOf = (s) => s?.speedometer?.menu ?? null;
        const start = await until(P, 300000, (s) => s?.menuActive === true && !!s?.vext);
        if (!await check('loadmodes', 'the main menu', start.ok, {})) return;
        await P.cmd('vextstoryseed'); await sleep(1000); await P.cmd('vextstoryseed free');
        async function select(page, entry, key) {
          for (let i = 0; i < 12; i++) {
            const m = menuOf((await until(P, 15000, (s) => menuOf(s)?.[0] === page)).state);
            if (m?.[1] === entry) return true;
            await P.cmd(`key ${key}`);
            await until(P, 20000, (s) => menuOf(s)?.[1] !== m?.[1]);
          }
          return false;
        }
        async function enter(from) {
          for (let i = 0; i < 4; i++) { await P.cmd('key ENTER'); if ((await until(P, 15000, (s) => !!menuOf(s)?.[0] && menuOf(s)[0] !== from)).ok) return true; }
          return false;
        }
        // (a slot of the load page's list loaded: its first, Yes)
        const loadFirst = async () => {
          if (!await select('FET_LG', 'FEM_SL1', 'DOWN')) return false;
          await P.cmd('key ENTER');
          return await select('FET_LG', 'FEM_YES', 'DOWN') && (await P.cmd('key ENTER'), true);
        };
        // -- the main menu's "Load Game": Free Mode, its first slot
        const page = await select('FEM_MM', 'FES_LOA', 'DOWN') && await enter('FEM_MM');
        const free = page && await savesOf(P, 'free', select);
        await sleep(1500); await photo('loadmodes-main-load-free');
        if (!await check('loadmodes', 'the main menu\'s "Load Game": its selector, switched to Free Mode', free, { pauseSave: S(await P.read()) })) return;
        await loadFirst();
        const inFree = await until(P, 400000, (s) => s?.menuActive === false && S(s).free === true && !!vec(s?.freeMode?.pos));
        if (!await check('loadmodes', 'a free game loaded from the main menu', inFree.ok, { pauseSave: S(inFree.state) })) return;
        // -- its pause menu: "Start New Game", "Load Game" - opened on Free Mode -, Story Mode, its first slot
        await sleep(15000); // (the load's fade: the pause menu opens after it)
        await P.cmd('menu');
        await until(P, 300000, (s) => s?.menuActive === true);
        const opened = await select('FET_PAU', 'FEH_SGA', 'DOWN') && await enter('FET_PAU') && await select('FEP_STG', 'FES_LOA', 'DOWN') && await enter('FEP_STG');
        const onFree = await until(P, 20000, (s) => menuOf(s)?.[0] === 'FET_LG' && S(s).lists === 'free');
        await check('loadmodes', 'the free game\'s pause menu, "Start New Game", "Load Game": its selector on Free Mode (the mode played)', opened && onFree.ok,
          { pauseSave: S(onFree.state), menu: menuOf(onFree.state) });
        const story = await savesOf(P, 'story', select);
        await sleep(1500); await photo('loadmodes-pause-load-story');
        await loadFirst();
        const inStory = await until(P, 400000, (s) => s?.menuActive === false && S(s).free === false && S(s).row === true && !!s?.vext?.walk);
        await check('loadmodes', 'switched to Story Mode: a story game loaded from the free game\'s pause menu', story && inStory.ok, { pauseSave: S(inStory.state) });
      },
      async storysaveanywhere() {
        // (one page, the story: the free mode's start - the game completed - loaded as the story's first save; the pause
        // menu's "Save Game" - the free mode's row - refused on a mission, its reason shown; the game saved on a street
        // away from any safe house over that first save, the page reloaded, "Continue" - the latest game, of either mode -:
        // the player back at that place, the time as it was - no six hours passed, as a safe house's save does)
        const [P] = clients;
        const S = (s) => s?.pauseSave ?? {}, menuOf = (s) => s?.speedometer?.menu ?? null;
        const flat = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : Infinity);
        const minutes = (c) => (c ? c[0] * 60 + c[1] : NaN), apart = (a, b) => { const d = Math.abs(minutes(a) - minutes(b)) % 1440; return Math.min(d, 1440 - d); };
        const start = await until(P, 300000, (s) => s?.menuActive === true && !!s?.vext);
        if (!await check('storysaveanywhere', 'the main menu', start.ok, {})) return;
        await P.cmd('vextstoryseed');
        const seeded = await until(P, 20000, (s) => s?.vext?.autosave?.firstSlotOk === true);
        if (!await check('storysaveanywhere', 'the story\'s first save made from the free mode\'s start (a test hook)', seeded.ok, {})) return;
        async function select(page, entry, key) {
          for (let i = 0; i < 12; i++) {
            const m = menuOf((await until(P, 15000, (s) => menuOf(s)?.[0] === page)).state);
            if (m?.[1] === entry) return true;
            await P.cmd(`key ${key}`);
            await until(P, 20000, (s) => menuOf(s)?.[1] !== m?.[1]);
          }
          return false;
        }
        async function enter(from) {
          for (let i = 0; i < 4; i++) { await P.cmd('key ENTER'); if ((await until(P, 15000, (s) => !!menuOf(s)?.[0] && menuOf(s)[0] !== from)).ok) return true; }
          return false;
        }
        // (the main menu's "Load Game", its first slot, Yes: the story game)
        const load = async () => {
          const reached = await select('FEM_MM', 'FES_LOA', 'DOWN') && await enter('FEM_MM') && await savesOf(P, 'story', select) &&
            await select('FET_LG', 'FEM_SL1', 'DOWN');
          if (!reached) return { ok: false, state: await P.read() };
          await P.cmd('key ENTER');
          await select('FET_LG', 'FEM_YES', 'DOWN'); await P.cmd('key ENTER');
          return until(P, 400000, (s) => s?.menuActive === false && S(s).row === true && S(s).free === false && !!s?.vext?.walk);
        };
        const inGame = await load();
        if (!await check('storysaveanywhere', 'the story game loaded: the pause menu has "Save Game"', inGame.ok, { pauseSave: S(inGame.state) })) return;
        // (on a mission - the loaded game's script starts its own -: the row refused, its reason beside it)
        const refused = await until(P, 120000, (s) => S(s).refusal === 'mission');
        await P.cmd('menu');
        await until(P, 120000, (s) => s?.menuActive === true);
        await sleep(2000); await photo('storysaveanywhere-refused');
        await check('storysaveanywhere', 'on a mission: "Save Game" refused, its reason shown', refused.ok, { pauseSave: S(refused.state) });
        await menuRow(P, 0); // (Resume)
        await until(P, 60000, (s) => s?.menuActive === false);
        // (the mission let go - a test hook, as its end would -; a street of Ocean Beach, 80 m from the hotel's safe house)
        // (swimtp: out of the mansion's interior as the free mode's teleport takes a player out; the mission's flag let go
        // each time the script sets it again; the load's fade-in waited for - refused meanwhile -, minutes at a frame a
        // second. Ocean Drive, 40 m north of the hotel's door)
        const street = [250.0, -1240.0];
        await P.cmd(`swimtp ${street[0]} ${street[1]} -200`);
        let free = { ok: false };
        for (const end = Date.now() + 900000; !free.ok && Date.now() < end;) {
          const s = await P.read();
          if (S(s).refusal === 'mission') await P.cmd('vextnomission');
          if (flat(S(s).pos, street) > 20) await P.cmd(`swimtp ${street[0]} ${street[1]} -200`);
          free = await until(P, 15000, (t) => S(t).refusal === '' && flat(S(t).pos, street) < 5);
        }
        if (!await check('storysaveanywhere', 'on foot in the street, no mission: "Save Game" allowed', free.ok, { pauseSave: S(free.state) })) return;
        const savedAt = S(free.state).pos, savedClock = S(free.state).clock;
        // (the pause menu's "Save Game": the save screen, its first slot - the seed, a confirmation -, Yes)
        await P.cmd('menu');
        const pause = await until(P, 120000, (s) => s?.menuActive === true);
        await sleep(1000);
        await menuRow(P, 1);
        const saveScreen = await until(P, 60000, (s) => s?.menuActive === true && s?.lobbyMenu?.cursor === 8);
        if (!await check('storysaveanywhere', 'the pause menu\'s "Save Game": the save screen', pause.ok && saveScreen.ok, { cursor: saveScreen.state?.lobbyMenu?.cursor, pauseSave: S(saveScreen.state) })) return;
        const file = /^userfiles\/GTAVCsf1\.b$/;
        const earlier = await savedFiles(P, file);
        await sleep(800);
        await menuRow(P, 0); await sleep(1200);
        await menuRow(P, 2); // (Yes)
        let written = earlier, savedFile = null;
        for (const end = Date.now() + 60000; !savedFile && Date.now() < end;) {
          await sleep(200); written = await savedFiles(P, file);
          savedFile = Object.keys(written.engine).find((f) => written.engine[f] !== earlier.engine[f]) ?? null;
        }
        if (!await check('storysaveanywhere', 'the story saved there: its first slot written', !!savedFile, { file: savedFile, pauseSave: S(await P.read()) })) return;
        await sleep(3000);
        // (the page reloaded: "Continue" - the latest game of either mode, by the time written in each save: this story
        // game, later than the free games the account saved before (freesaves run first on the same account) -: the
        // player in that street, the time as it was. "Load Game" with its selector: loadmodes)
        const back = await reload(P);
        if (!await check('storysaveanywhere', 'the page reloaded: the game\'s main menu', back.ok, {})) return;
        const freeSaves = Object.keys((await savedFiles(P, /^userfiles\/GTAVCfree\d+\.b$/)).engine);
        if (!await mainMenuRow('storysaveanywhere', 'ORT_CON', '"Continue"')) return;
        const loaded = await until(P, 400000, (s) => s?.menuActive === false && S(s).row === true && !!s?.vext?.walk);
        await sleep(3000); await photo('storysaveanywhere-loaded');
        const there = S(loaded.state);
        await check('storysaveanywhere', '"Continue": the story game, the latest (the account\'s free saves older): the player back where it was saved, not at a safe house; no six hours passed',
          loaded.ok && there.free === false && flat(there.pos, savedAt) < 5 && apart(there.clock, savedClock) < 120,
          { free: there.free, freeSaves, savedAt, pos: there.pos, savedClock, clock: there.clock, metres: flat(there.pos, savedAt) });
      },
      async storyautosave() {
        // (one page, the story: the free mode's start - the game completed - loaded as the story's first save; a mission
        // passed, the game saved in its autosave row once the player is free, the row listed in "Load Game")
        const [P] = clients;
        const A = (s) => s?.vext?.autosave ?? {}, menuOf = (s) => s?.speedometer?.menu ?? null;
        const start = await until(P, 300000, (s) => s?.menuActive === true && !!s?.vext);
        if (!await check('storyautosave', 'the main menu', start.ok, {})) return;
        await P.cmd('vextstoryseed');
        const seeded = await until(P, 20000, (s) => A(s).firstSlotOk === true);
        if (!await check('storyautosave', 'the story\'s first save made from the free mode\'s start (a test hook)', seeded.ok, { autosave: A(seeded.state) })) return;
        async function select(page, entry, key) {
          for (let i = 0; i < 12; i++) {
            const m = menuOf((await until(P, 15000, (s) => menuOf(s)?.[0] === page)).state);
            if (m?.[1] === entry) return true;
            await P.cmd(`key ${key}`);
            await until(P, 20000, (s) => menuOf(s)?.[1] !== m?.[1]);
          }
          return false;
        }
        async function enter(from) {
          for (let i = 0; i < 4; i++) { await P.cmd('key ENTER'); if ((await until(P, 15000, (s) => !!menuOf(s)?.[0] && menuOf(s)[0] !== from)).ok) return true; }
          return false;
        }
        const reached = await select('FEM_MM', 'FES_LOA', 'DOWN') && await enter('FEM_MM') && await savesOf(P, 'story', select) &&
          await select('FET_LG', 'FEM_SL1', 'DOWN');
        await photo('storyautosave-load-page');
        if (!await check('storyautosave', 'Load Game: the story\'s slots, its first one selected (and the autosave row, empty)', reached, { menu: menuOf(await P.read()) })) return;
        await P.cmd('key ENTER');
        await select('FET_LG', 'FEM_YES', 'DOWN'); await P.cmd('key ENTER');
        const inGame = await until(P, 400000, (s) => s?.menuActive === false && A(s).freeMode === false && A(s).freeSaves === false && !!s?.vext?.walk);
        if (!await check('storyautosave', 'the story game loaded (not the free mode)', inGame.ok, { autosave: A(inGame.state) })) return;
        await sleep(15000); // (the load's fade)
        await P.cmd('vextmissionpassed');
        // (on a mission - the loaded game's script starts its own -: nothing saved while it lasts; then let go, as the
        // mission's end would - vextnomission, each time the script sets it again -, the player free: saved)
        const waiting = await until(P, 20000, (s) => A(s).pending === true);
        let held = null, saved = { ok: false, state: waiting.state };
        // (minutes: the passed text's 4 s and the load's fade are the game's time, slow at a frame a second)
        for (const end = Date.now() + 600000; waiting.ok && Date.now() < end;) {
          const s = await P.read();
          saved.state = s;
          if (A(s).saves === 1) { saved.ok = true; break; }
          if (A(s).waits === 'mission') { held ??= A(s); await sleep(5000); await P.cmd('vextnomission'); }
          await sleep(2000);
        }
        await check('storyautosave', 'on a mission: the autosave waits (nothing saved while it lasts)', waiting.ok && (held ? held.saves === 0 : true), { autosave: held ?? A(waiting.state) });
        await sleep(1000); await photo('storyautosave-saved');
        await check('storyautosave', 'a mission passed: the game autosaved once the player is free (its own slot, listed)',
          saved.ok && A(saved.state).result === 0 && A(saved.state).slotOk === true && A(saved.state).pending === false, { autosave: A(saved.state) });
      },
      async freelook() {
        // (one page, the free mode: the movements filmed from the side for their look — clips of the game's own frames,
        // clip(): the crouch's walk and roll, a low and a high climb, the swims at the surface, a dive; no check of its own
        // but that each was reached)
        const [P] = clients;
        if (!await freeGame('freelook')) return;
        for (let i = 0, out = { ok: false }; i < 6 && !out.ok; i++) {
          await P.cmd('teleport 0');
          out = await until(P, 15000, (s) => s?.teleporting === false && distance(s?.freeMode?.pos, [-378.5, -589.1, 25.3]) > 20);
        }
        const film = async (label, frames, cam) => { if (cam) { await P.cmd(`swimcam ${cam}`); await sleep(800); } await clip(label, P, frames); };
        // the crouch
        await P.cmd('movecrouch');
        const crouched = await until(P, 30000, (s) => moveOf(s)?.ducking && moveOf(s).stance > 0.9);
        await check('freelook', 'crouched', crouched.ok, { move: moveOf(crouched.state) });
        await P.cmd('swimcam 2.5 3.5 0.8'); await sleep(800); await P.cmd('swimmove 3');
        await film('crouch-walk', 45);
        await P.cmd('swimmove 0'); await P.cmd('swimcam off'); await sleep(1000);
        await P.cmd('arsenalgive colt45'); await sleep(1500);
        await P.cmd('swimcam 0 -4 1.2'); await sleep(800); await P.cmd('holdkeys 1.2 aim right');
        await film('crouch-roll', 30);
        await P.cmd('swimcam off'); await P.cmd('movecrouch'); await until(P, 20000, (s) => moveOf(s) && !moveOf(s).ducking);
        // the climbs
        for (const kind of ['low', 'high']) {
          await P.cmd(`swimtp ${PLACES.hotel.join(' ')}`); await sleep(2500);
          const n = moveOf(await P.read())?.find?.count ?? 0;
          await P.cmd(`climbfind ${kind} 30`);
          const f = moveOf((await until(P, 60000, (s) => moveOf(s)?.find?.count > n)).state)?.find;
          if (!await check('freelook', `a ${kind} climb found`, f?.ok === true, { find: f })) continue;
          await P.cmd(`swimtp ${f.pos.join(' ')}`); await sleep(1500); await P.cmd(`swimface ${f.heading}`); await sleep(1200);
          await P.cmd('swimcam 3.5 0.3 1.0'); await sleep(800);
          await P.cmd('swimjump');
          await film(`climb-${kind}`, kind === 'high' ? 30 : 40);
          if (kind === 'high') { await P.cmd('swimjump'); await film('climb-pull', 40); }
          await P.cmd('swimcam off'); await sleep(1000);
        }
        // the swims (Vice Extended's animations at the surface, Orthros' own under it), filmed close from the side
        await P.cmd(`swimtp ${SWIM.sea.join(' ')}`);
        const sea = await until(P, 60000, (s) => swimOf(s)?.mode === 'surface' && Math.abs(swimOf(s).depth) < 0.6);
        await check('freelook', 'swimming', sea.ok, { swim: swimOf(sea.state) });
        await P.cmd('swimface 90'); await sleep(1500);
        await film('swim-tread', 30, '2.4 0.3 0.5');
        await P.cmd('swimcam 2.2 1.8 0.6'); await sleep(800); await P.cmd('swimmove 6');
        await film('swim-breast', 50);
        await P.cmd('swimmove 0'); await P.cmd('swimcam off'); await sleep(2000);
        await P.cmd('swimcam 2.6 3.2 0.7'); await sleep(800); await P.cmd('swimmove 5 sprint');
        await film('swim-crawl', 45);
        await P.cmd('swimmove 0'); await P.cmd('swimcam off'); await sleep(1500);
        await P.cmd('swimcam 3 1 1.2'); await sleep(800); await P.cmd('swimdown 2');
        await film('swim-dive', 45);
        await P.cmd('swimcam off');
      },
      async move() {
        // (the shared world: B sees A's movements on foot on A's copy, with A's own animations, where A is)
        if (!o.admins) return skip('move', 'A crouches and climbs, B sees it', 'needs --admins (tp and the test commands)');
        const m0 = moveOf(await A.read());
        if (!await check('move', 'the movements\' animations loaded', m0?.loaded === true, { move: m0 })) return;
        const { group, ids } = m0;
        // (an animation of A's copy on B: [group, id] mostly blended in)
        const copyPlays = (b, g, test) => (playerIn(b, A.name)?.puppetAnims ?? []).some((x) => x[0] === g && test(x[1]) && x[3] > 0.5);
        const view = async (label) => { await B.cmd(`aim ${A.slot}`); await sleep(1500); await photo(label); };
        await A.cmd(tpCommand(PLACES.hotel)); await B.cmd(tpCommand(offset(PLACES.hotel, 0, 6)));
        await untilBoth(60000, (a, b) => seesAt(b, a, A.name, 3).ok);
        await A.cmd('crouch');
        const crouch = await untilBoth(40000, (a, b) => moveOf(a)?.ducking && copyPlays(b, ids.std, (id) => id === ids.duck) && seesAt(b, a, A.name, 3).ok);
        await check('move', 'A crouches: B sees A\'s copy crouched (Vice Extended\'s stance)', crouch.ok, { A: moveOf(crouch.a), anims: playerIn(crouch.b, A.name)?.puppetAnims });
        await view('move-crouch');
        await A.cmd('walk 4');
        const walk = await untilBoth(40000, (a, b) => /crouch_forward/i.test(moveOf(a)?.anim ?? '') && copyPlays(b, group, (id) => id === ids.first + 7) && seesAt(b, a, A.name, 3).ok);
        await check('move', 'A walks crouched: B sees A\'s copy walking crouched where A is', walk.ok, { A: moveOf(walk.a), anims: playerIn(walk.b, A.name)?.puppetAnims });
        await view('move-crouchwalk');
        await A.cmd('stop'); await A.cmd('crouch');
        await until(A, 20000, (s) => moveOf(s) && !moveOf(s).ducking);
        // (a climb: a ledge found near the hotel, faced, the jump key)
        const n = moveOf(await A.read())?.find?.count ?? 0;
        await A.cmd('climbfind low 30');
        const found = await until(A, 60000, (s) => moveOf(s)?.find?.count > n);
        const f = moveOf(found.state)?.find;
        if (!await check('move', 'a ledge to climb found near A', f?.ok === true, { find: f })) return;
        await A.cmd(`swimtp ${f.pos.join(' ')}`); await B.cmd(tpCommand(offset(f.pos, 4, 0, 0.5)));
        await sleep(2500); await A.cmd(`swimface ${f.heading}`); await sleep(1500);
        const c0 = moveOf(await A.read()).climbs;
        await A.cmd('jump');
        const climb = await untilBoth(30000, (a, b) => moveOf(a)?.climbs > c0 && copyPlays(b, group, (id) => id >= ids.first && id <= ids.first + 5));
        await check('move', 'A climbs a ledge: B sees A\'s copy climbing (Vice Extended\'s climb)', climb.ok, { A: moveOf(climb.a), anims: playerIn(climb.b, A.name)?.puppetAnims });
        await view('move-climb');
        const on = await untilBoth(30000, (a, b) => moveOf(a)?.climbs > c0 && !moveOf(a).climbing && moveOf(a).standing && seesAt(b, a, A.name, 2).ok);
        await check('move', 'A on the ledge: B sees A\'s copy standing there', on.ok, { A: moveOf(on.a), at: seesAt(on.b, on.a, A.name, 2) });
        await view('move-climbed');
      },
    };
    /** the main menu's free mode page (true: shown, its cursor on its first row, Continue) */
    /** the main menu's row `key` (its rows by their texts' keys: ORT_CON Continue, FES_NGA New Game, FES_LOA Load Game,
     * FES_DEL Delete Game, ORT_MP Multiplayer…) chosen: the keys check.mjs --keys gives — ArrowDown / ArrowUp, Enter —,
     * each sent again until the menu shows it was read (the menu's page and row, lobbyMenu in the engine's state). The
     * cursor is read before each key and moved only off its row: a key sent first whatever the row moved the cursor off
     * the first one, Continue, whenever the engine read it — Enter then chose "New Game" (a frame a second: a key's press
     * is missed or not) */
    async function mainMenuRow(scenario, key, label) {
      const [P] = clients;
      const menu = await until(P, 120000, (s) => s?.menuActive === true && s?.lobbyMenu?.page === 'start' && (s.lobbyMenu.rows ?? []).includes(key));
      if (!await check(scenario, 'the main menu', menu.ok, { menuActive: menu.state?.menuActive, menu: menu.state?.lobbyMenu ?? null })) return false;
      const row = menu.state.lobbyMenu.rows.indexOf(key);
      let at = menu.state.lobbyMenu.cursor;
      for (let i = 0; i < 20 && at !== row; i++) {
        await P.cmd(`key ${(at ?? 0) < row ? 'DOWN' : 'UP'}`);
        const moved = await until(P, 10000, (s) => s?.lobbyMenu?.cursor !== at);
        at = (moved.ok ? moved.state : await P.read())?.lobbyMenu?.cursor;
      }
      let r = { ok: false };
      for (let i = 0; i < 6 && at === row; i++) { await P.cmd('key ENTER'); r = await until(P, 15000, (s) => s?.lobbyMenu?.page !== 'start' || s?.menuActive === false); if (r.ok) break; }
      if (!await check(scenario, `the main menu's ${label} (ArrowDown, Enter)`, r.ok, { row, cursor: at, page: r.state?.speedometer?.menu ?? null, menu: r.state?.lobbyMenu ?? null })) return false;
      await sleep(1500); // (the page's own fade: keys read once it is shown)
      return true;
    }
    /** the load or delete page's selector set to `mode` ('story' or 'free'): Right on it until its list is that mode's
     * (`select(page, entry, key)`: the scenario's own row chooser) */
    async function savesOf(c, mode, select) {
      for (let i = 0; i < 4; i++) {
        if ((await c.read())?.pauseSave?.lists === mode) return true;
        await select('FET_LG', 'ORT_SMO', 'UP');
        await c.cmd('key RIGHT');
        if ((await until(c, 20000, (s) => s?.pauseSave?.lists === mode)).ok) return true;
      }
      return false;
    }
    /** the row `row` of the menu's page chosen (Down / Up until the cursor is on it), then Enter */
    async function menuRow(c, row) {
      for (let i = 0; i < 12; i++) {
        const s = await c.read();
        if (s?.lobbyMenu?.cursor === row) break;
        await c.cmd(`key ${(s?.lobbyMenu?.cursor ?? 0) < row ? 'DOWN' : 'UP'}`); await sleep(600);
      }
      const at = (await c.read())?.lobbyMenu?.cursor;
      await c.cmd('key ENTER');
      return at === row;
    }
    /** the free mode's game from the main menu, once a run (true: the player in the city, its start's fade passed) */
    let inFreeGame = false;
    async function freeGame(scenario) {
      if (inFreeGame) return true;
      const [P] = clients;
      if (!await mainMenuRow(scenario, 'FES_NGA', '"New Game"')) return false;
      await menuRow(P, 1); // (the new game's page: Story Mode, Free Mode, Back)
      const inGame = await until(P, 400000, (s) => !!vec(s?.freeMode?.pos) && s?.menuActive === false);
      if (!await check(scenario, 'the free mode: a player in the city', inGame.ok, { freeMode: inGame.state?.freeMode ?? null, menuActive: inGame.state?.menuActive })) return false;
      await sleep(Math.min(20000, Math.max(0, left()))); // (the start's fade)
      inFreeGame = true;
      return true;
    }
    /**
     * the grids' search field (orthros_cards.cpp) on `P`'s page, the grids opened by their keys: the garage's — F (its "f"
     * not written), "sabre" typed (its S written, the order kept): the Sabre and the Sabre Turbo, Enter makes the first —;
     * the dressing's — a click on the field, "m", an AZERTY's "é" (the page's events of its 2 key: no window opened nor
     * closed) and "ca" ("ch" in English): the mechanic alone, Esc empties it (every skin back), Esc closes it —; the
     * arsenal's — Ctrl+F, "fusil" ("rifle" in English): every shotgun and rifle from every kind, an "x" more finds nothing,
     * Backspace finds them again, Right and Enter give the second one, the grid still open, Esc empties it, Esc closes it
     * (photographed: the arsenal's filtered grid, its "nothing found")
     */
    async function searchGrids(P, scenario) {
      const french = P.lang === 'fr';
      const names = (g) => (g?.cards ?? []).map((c) => c[0]);
      const type = (text) => P.page.keyboard.type(text, { delay: 150 });
      // -- the garage
      await P.press('Digit1');
      const g0 = await until(P, 60000, (s) => garageOf(s)?.open === true && garageOf(s)?.view === 'grid' && garageOf(s)?.search?.field?.[2] > 0);
      if (!await check(scenario, '1 opens the garage\'s grid, its search field drawn after the buttons', g0.ok, { search: garageOf(g0.state)?.search ?? null })) return;
      const sort = garageOf(g0.state).sort; // (the order a scenario before left: kept)
      await P.page.keyboard.press('KeyF');
      const gf = await until(P, 20000, (s) => garageOf(s)?.search?.focused === true);
      await type('sabre');
      const sabre = await until(P, 60000, (s) => garageOf(s)?.search?.text === 'sabre' && garageOf(s)?.search?.results === 2);
      const gs = garageOf(sabre.state);
      const first = names(gs)[0];
      await check(scenario, 'garage: F gives the field the focus (its "f" not written); "sabre" typed — its S written, the order kept —: the Sabre and the Sabre Turbo, the first selected',
        gf.ok && sabre.ok && gs.sort === sort && String(names(gs).sort()) === 'sabre,sabretur' && gs.selected === first,
        { search: gs?.search, sort: [sort, gs?.sort], cards: names(gs), selected: gs?.selected });
      await photo(`${scenario}-garage-sabre`);
      await P.page.keyboard.press('Enter');
      const made = await until(P, 60000, (s) => garageOf(s)?.open === false && garageOf(s)?.last?.model === first);
      await check(scenario, `garage: Enter makes the first card found (${first}), the garage closed`, made.ok, { open: garageOf(made.state)?.open, last: garageOf(made.state)?.last });
      // -- the dressing
      await P.press('Digit2');
      const d0 = await until(P, 60000, (s) => dressOf(s)?.open === true && dressOf(s)?.search?.field?.[2] > 0);
      if (!await check(scenario, '2 opens the dressing, its search field drawn', d0.ok, { search: dressOf(d0.state)?.search ?? null })) return;
      await mouseOn(P, dressOf(d0.state), dressOf(d0.state).search.field);
      await P.page.mouse.down(); await sleep(200); await P.page.mouse.up();
      const df = await until(P, 20000, (s) => dressOf(s)?.search?.focused === true);
      await type('m');
      await until(P, 20000, (s) => dressOf(s)?.search?.text === 'm');
      // (an AZERTY's 2 key without Shift: "é" — its place is Orthros' dressing key —, the page's events as that keyboard sends them)
      await P.page.evaluate(() => new Promise((done) => {
        const send = (type, extra = {}) => window.dispatchEvent(new KeyboardEvent(type, { key: 'é', code: 'Digit2', keyCode: 50, bubbles: true, cancelable: true, ...extra }));
        send('keydown'); send('keypress', { keyCode: 233, charCode: 233 }); setTimeout(() => { send('keyup'); done(); }, 120);
      }));
      await type(french ? 'ca' : 'ch');
      const word = french ? 'méca' : 'méch';
      const meca = await until(P, 60000, (s) => dressOf(s)?.search?.text === word && dressOf(s)?.search?.results === 1);
      const dm = dressOf(meca.state);
      await check(scenario, `dressing: a click gives the field the focus; "${word}" typed — its é by an AZERTY's 2 key, the dressing still open —: the mechanic alone (accents aside)`,
        df.ok && meca.ok && dm.open === true && String(names(dm)) === 'HMYAP' && meca.state?.window === 'dressing',
        { search: dm?.search, cards: names(dm), open: dm?.open, window: meca.state?.window });
      await photo(`${scenario}-dressing-meca`);
      await P.cmd('key ESC');
      const emptied = await until(P, 30000, (s) => dressOf(s)?.search?.text === '' && dressOf(s)?.search?.focused === false && dressOf(s)?.open === true && dressOf(s)?.count >= Math.max(2, dressOf(d0.state).count));
      await P.cmd('key ESC');
      const dclosed = await until(P, 30000, (s) => dressOf(s)?.open === false);
      await check(scenario, 'dressing: Esc empties the field — the skins back (every kind\'s tab), the focus gone —, Esc again closes it', emptied.ok && dclosed.ok,
        { search: dressOf(emptied.state)?.search, count: dressOf(emptied.state)?.count, total: dressOf(emptied.state)?.total, open: dressOf(dclosed.state)?.open });
      // -- the arsenal
      await P.press('Digit3');
      const a0 = await until(P, 60000, (s) => arsenalOf(s)?.open === true && arsenalOf(s)?.search?.field?.[2] > 0);
      if (!await check(scenario, '3 opens the arsenal, its search field drawn', a0.ok, { search: arsenalOf(a0.state)?.search ?? null })) return;
      const choice = arsenalOf(a0.state).choice?.[0]; // (the order a scenario before left: kept)
      // (the game's weapons only — Orthros' rifles, plus-r27, beside them otherwise —: the extension filter "Native")
      await pickFilter(P, arsenalOf, 'native');
      await P.page.keyboard.press('Control+KeyF');
      const af = await until(P, 20000, (s) => arsenalOf(s)?.search?.focused === true);
      const query = french ? 'fusil' : 'rifle';
      const expected = french ? ['shotgun', 'spas12', 'stubby', 'm4', 'ruger', 'sniper', 'laserscope'] : ['m4', 'ruger', 'sniper', 'laserscope'];
      await type(query);
      const found = await until(P, 60000, (s) => arsenalOf(s)?.search?.text === query && arsenalOf(s)?.search?.results === expected.length &&
        arsenalOf(s).pictures.shownReady === arsenalOf(s).pictures.shown);
      const af1 = arsenalOf(found.state);
      await check(scenario, `arsenal: Ctrl+F gives the field the focus; "${query}" typed: ${expected.length} weapons from every kind (the first tab), their headings`,
        af.ok && found.ok && af1.tab === 0 && names(af1).length > 0 && names(af1).every((w) => expected.includes(w)) && af1.choice?.[0] === choice,
        { search: af1?.search, tab: af1?.tab, cards: names(af1), choice: af1?.choice });
      await sleep(500); await photo(`${scenario}-arsenal-${query}`);
      await type('x');
      const nothing = await until(P, 60000, (s) => arsenalOf(s)?.search?.text === `${query}x` && arsenalOf(s)?.search?.results === 0 && arsenalOf(s)?.cards?.length === 0);
      await check(scenario, `arsenal: "${query}x" finds nothing (no card, a word says so)`, nothing.ok, { search: arsenalOf(nothing.state)?.search, cards: names(arsenalOf(nothing.state)) });
      await sleep(500); await photo(`${scenario}-arsenal-nothing`);
      await P.page.keyboard.press('Backspace');
      const back = await until(P, 60000, (s) => arsenalOf(s)?.search?.text === query && arsenalOf(s)?.search?.results === expected.length && arsenalOf(s)?.cards?.length > 1);
      const order = names(arsenalOf(back.state)), second = order[1];
      await P.page.keyboard.press('ArrowRight');
      const moved = await until(P, 30000, (s) => arsenalOf(s)?.selected === second);
      await P.page.keyboard.press('Enter');
      const given = await until(P, 60000, (s) => arsenalOf(s)?.last?.weapon === second && arsenalOf(s)?.last?.ok === true && arsenalOf(s)?.open === true && arsenalOf(s)?.search?.text === query);
      await check(scenario, `arsenal: Backspace finds them again; Right selects the second (${second}), Enter gives it — the grid still open, the search kept`,
        back.ok && moved.ok && given.ok, { order, selected: arsenalOf(moved.state)?.selected, last: arsenalOf(given.state)?.last, open: arsenalOf(given.state)?.open });
      await P.cmd('key ESC');
      const aEmptied = await until(P, 30000, (s) => arsenalOf(s)?.search?.text === '' && arsenalOf(s)?.open === true);
      await pickFilter(P, arsenalOf, 'all');
      await P.cmd('key ESC');
      const aClosed = await until(P, 30000, (s) => arsenalOf(s)?.open === false);
      await check(scenario, 'arsenal: Esc empties the field, Esc again closes it', aEmptied.ok && aClosed.ok,
        { search: arsenalOf(aEmptied.state)?.search, open: arsenalOf(aClosed.state)?.open });
    }
    /** the page loaded again (the same browser profile, as the player's reload), the engine publishing its state */
    async function reload(c) {
      inFreeGame = false;
      await c.page.goto(c.url, { timeout: 120000 });
      await c.page.waitForFunction(() => ['running', 'error'].includes(window.portSession?.state), null, { timeout: Math.max(1000, Math.min(300000, left())) });
      return until(c, 120000, (s) => s?.menuActive === true);
    }
    /**
     * the engine's files in its userfiles folder whose path matches `re` (its file system) and the profile's in IndexedDB:
     * { engine: { path: digest }, kept: { path: digest } } (a digest of the bytes: a save told from an older one)
     */
    const savedFiles = (c, re) => c.page.evaluate(async (source) => {
      const match = new RegExp(source, 'i'), engine = {}, kept = {};
      const digest = (bytes) => { let h = 0x811c9dc5; for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193); return `${bytes.length}:${(h >>> 0).toString(16)}`; };
      const FS = window.portSession?.engine?.FS;
      (function walk(dir, rel) {
        let names = []; try { names = FS.readdir(dir); } catch { return; }
        for (const name of names) {
          if (name === '.' || name === '..') continue;
          let node = null; try { node = FS.lookupPath(`${dir}/${name}`, { follow: false }).node; } catch { continue; }
          if (FS.isDir(node.mode)) { if (/^userfiles$/i.test(name) || rel) walk(`${dir}/${name}`, `${rel}${name}/`); } else if (match.test(rel + name)) engine[rel + name] = digest(FS.readFile(`${dir}/${name}`));
        }
      })('/game', '');
      const config = window.portSession?.config ?? {}, name = `orthros-profile:${config.profileKey ?? config.name}`;
      const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      try {
        const files = await new Promise((resolve) => { try { const r = db.transaction('profile').objectStore('profile').get('files'); r.onsuccess = () => resolve(r.result ?? []); r.onerror = () => resolve([]); } catch { resolve([]); } });
        for (const f of files) if (match.test(f.path) && f.data) kept[f.path] = digest(f.data);
      } finally { db.close(); }
      return { engine, kept };
    }, re.source);
    /** a photograph of every page, kept whatever the checks (the garage's previews) — the game's frame: the page's data
     * meter (src/web/data-meter.js, shown here by the test machine's slow frames) hidden while it is taken */
    async function photo(label, list = clients, timeout = 30000) {
      const meter = (hidden) => (c) => c.page.evaluate((h) => { for (const m of document.querySelectorAll('body > canvas[aria-hidden="true"]')) m.style.visibility = h ? 'hidden' : ''; }, hidden).catch(() => {});
      const draw = (on) => Promise.all(list.map((c) => c.page?.evaluate((d) => window.__setDiscard?.(d), !on).catch(() => {})));
      if (o.discard) { await draw(true); await sleep(2500); } // (a few frames drawn first)
      for (const c of list) {
        if (!c.page) continue;
        await meter(true)(c);
        await c.page.screenshot({ path: path.join(out, `photo-${label.replace(/[^A-Za-z0-9_-]+/g, '_')}-${c.tag}.png`), timeout }).catch(() => {});
        await meter(false)(c);
      }
      if (o.discard) await draw(false);
    }
    /**
     * A clip of one page's own frames, each one of the game's: the engine's frames held on requestAnimationFrame, released
     * one at a time, each drawn (the rasterizer on with --discard) and photographed — `frames` of them, written as
     * <out>/clip-<label>/NNNN.png and <out>/clip-<label>.mp4 at 16.67 frames a second (a frame is up to ~60 ms of the
     * game's time here: about its own speed). The page's other animation frames are released with the engine's.
     */
    async function clip(label, c = clients[0], frames = 50) {
      const dir = path.join(out, `clip-${label.replace(/[^A-Za-z0-9_-]+/g, '_')}`);
      fs.mkdirSync(dir, { recursive: true });
      if (o.discard) await c.page.evaluate(() => window.__setDiscard?.(false)).catch(() => {});
      // (the page's loading meter hidden meanwhile: the frames held, it would say the game is working)
      const meter = (hidden) => c.page.evaluate((h) => { for (const m of document.querySelectorAll('body > canvas[aria-hidden="true"]')) m.style.visibility = h ? 'hidden' : ''; }, hidden).catch(() => {});
      await meter(true);
      await c.page.evaluate(() => {
        if (!window.__clip) {
          const raf = window.requestAnimationFrame.bind(window), held = [];
          const k = window.__clip = { on: false, held, release: () => { for (const cb of held.splice(0)) raf(cb); } };
          window.requestAnimationFrame = (cb) => { if (k.on) { held.push(cb); return 0; } return raf(cb); };
        }
        window.__clip.on = true;
      });
      const waitHeld = () => c.page.waitForFunction(() => window.__clip.held.length > 0, null, { timeout: 60000, polling: 20 }).then(() => true, () => false);
      for (let i = 0; i < frames; i++) {
        if (!await waitHeld()) { console.log('CLIP', label, 'no frame asked for: stopped at', i); break; }
        await c.page.evaluate(() => window.__clip.release());
        await waitHeld(); // (the engine's frame done: its next one asked for)
        await c.page.screenshot({ path: path.join(dir, `${String(i).padStart(4, '0')}.png`), timeout: 30000 }).catch(() => {});
      }
      await c.page.evaluate(() => { window.__clip.on = false; window.__clip.release(); });
      await meter(false);
      if (o.discard) await c.page.evaluate(() => window.__setDiscard?.(true)).catch(() => {});
      await new Promise((resolve) => {
        const ff = spawnChild('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '16.67', '-i', path.join(dir, '%04d.png'), '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', dir + '.mp4'], { stdio: 'ignore' });
        ff.on('exit', resolve); ff.on('error', resolve);
      });
      console.log('CLIP', label, dir + '.mp4');
    }
    /** the swim's state in the engine's (orthros_swim.cpp's debug key) */
    const swimOf = (s) => s?.swim ?? null;
    const moveOf = (s) => s?.move ?? null;
    /** the inventory's state in the engine's (orthros_inventory.cpp's debug key); a weapon's card ([slot, weapon, ammo, its
     * place, its Drop button's]); the rounds of a weapon the player carries (the session's state; 0 without it) */
    const invOf = (s) => s?.inventory ?? null;
    /** a weapon's row in the inventory ([slot, type, ammo, left, top, right, bottom]), null if it is not carried */
    const invCard = (s, weapon) => (invOf(s)?.weapons ?? []).find((c) => c[1] === weapon) ?? null;
    /** the rounds the player carries of a weapon type (the engine's "weapons" — the arsenal's "carried" in the free mode —:
     * [type, ammo]…), 0 if none */
    const carried = (s, weapon) => (s?.weapons ?? arsenalOf(s)?.carried ?? []).find((w) => w[0] === weapon)?.[1] ?? 0;
    /** Tab held until the inventory is shown and drawn — its rows' places known —, then `ready(state)`; it stays held:
     * closeInventory lets it go */
    async function openInventory(c, ready = () => true) {
      let r = { ok: false };
      for (let i = 0; i < 5 && !r.ok; i++) {
        await c.page.keyboard.up('Tab'); await c.page.keyboard.down('Tab');
        r = await until(c, 8000, (s) => invOf(s)?.open === true && invOf(s).weapons?.[0]?.[6] > 0 && ready(s));
      }
      return r;
    }
    async function closeInventory(c) { await c.page.keyboard.up('Tab'); return until(c, 20000, (s) => invOf(s)?.open === false); }
    /** the garage's state in the engine's (orthros_garage.cpp's debug key); a card shown ([model, left, top, right, bottom]) */
    const garageOf = (s) => s?.garage ?? null;
    /** a grid's cards shown with their pictures made (orthros_cards.cpp's state, `of` the grid's key), then photographed:
     * the pictures as made, before any hover (a picture drawn wrong stays so — 2026-11-29, the depth writes lost) */
    async function picturesPhoto(c, of, label) {
      const r = await until(c, 60000, (s) => of(s)?.pictures?.shown > 0 && of(s).pictures.shownReady === of(s).pictures.shown);
      await sleep(500); await photo(label);
      return r;
    }
    /** the dressing's state in the engine's (orthros_dressing.cpp's debug key: its cards as the garage's) */
    const dressOf = (s) => s?.dressing ?? null;
    const cardOf = (s, model) => (garageOf(s)?.cards ?? []).find((c) => c[0] === model) ?? null;
    /** the arsenal's state (orthros_arsenal.cpp's debug key); a card shown ([weapon, left, top, right, bottom]) */
    const arsenalOf = (s) => s?.arsenal ?? null;
    const arsenalCard = (s, weapon) => (arsenalOf(s)?.cards ?? []).find((c) => c[0] === weapon) ?? null;
    /** the notes under a garage's card shown as last drawn ("rhino" → "cannon,proof,rams,…", "" none), null if not shown */
    const noteOf = (s, model) => (garageOf(s)?.notes ?? []).find((n) => n[0] === model)?.[1] ?? null;
    /**
     * something turning: its place (`box(state)`, [l, t, r, b] in the engine's pixels) photographed, and its angle
     * (`angle(state)`) read, a second and a half apart: { ok — the angle moved more than 5° and more than 2 % of its
     * pixels by more than 40 —, detail }
     */
    async function changesOver(c, of, box, angle) {
      const s0 = await c.read(), b = box(s0), g0 = of(s0);
      if (!b || !(b[2] > b[0])) return { ok: false, detail: { why: 'no place' } };
      const page = await c.page.locator('#canvas').boundingBox(), sx = page.width / g0.screen[0], sy = page.height / g0.screen[1];
      const clip = { x: page.x + b[0] * sx, y: page.y + b[1] * sy, width: (b[2] - b[0]) * sx, height: (b[3] - b[1]) * sy };
      const shot = async () => decodePng(new Uint8Array(await c.page.screenshot({ clip, timeout: 20000 })));
      const p0 = await shot(), a0 = angle(await c.read());
      await sleep(1500); // (the paused game's frames go on: a few a second here)
      const p1 = await shot(), a1 = angle(await c.read());
      let changed = 0;
      for (let i = 0; i < p0.data.length; i += 4)
        if (Math.abs(p0.data[i] - p1.data[i]) > 40 || Math.abs(p0.data[i + 1] - p1.data[i + 1]) > 40 || Math.abs(p0.data[i + 2] - p1.data[i + 2]) > 40) changed++;
      const share = +(changed / Math.max(1, p0.data.length / 4)).toFixed(4), turned = ((a1 - a0) % 360 + 360) % 360;
      return { ok: turned > 5 && share > 0.02, detail: { angles: [a0, a1], pixelsChanged: share } };
    }
    /** a kind's state in the arsenal's (its tab: 1 + its index): { tab, slot, carried, tabNote, heading } — the weapon the
     * player carries of it ("" none) and its tab's and heading's notes as last drawn ("" a dash, null not drawn) */
    const kindOf = (s, tab) => (arsenalOf(s)?.kinds ?? []).find((k) => k.tab === tab) ?? null;
    /** every kind's tab note the weapon carried of it, every heading drawn too (one at least) */
    const kindsTold = (s) => {
      const kinds = arsenalOf(s)?.kinds ?? [], headings = kinds.filter((k) => k.heading !== null);
      const ok = kinds.length === 9 && kinds.every((k) => k.tabNote === k.carried) && headings.length > 0 && headings.every((k) => k.heading === k.carried);
      return { ok, detail: { kinds } };
    };
    /** the share of a photograph's pixels of the cards' pink (orthros_cards.cpp's PINK: 255, 150, 225 — the selection's frame) */
    const pinkShare = (p) => {
      let n = 0;
      for (let i = 0; i < p.data.length; i += 4) if (p.data[i] > 200 && p.data[i + 1] > 100 && p.data[i + 1] < 200 && p.data[i + 2] > 170) n++;
      return n / Math.max(1, p.data.length / 4);
    };
    /**
     * the mouse put over a card — its lower part: the cursor clear of its picture's top —: that card selected, lit and
     * framed, still. Strips across its left and right edges photographed before and after (the frame: pink after, not
     * before unless it was selected already); the top of its picture photographed once it is lit and again after a second
     * and a half of the engine's frames (pixels: the share of them changed by more than 40 in a channel, under 1 % — a
     * model turning there changes far more —); no picture made nor on its way meanwhile (the pictures around made first:
     * no model asked for the hover) and `extra(before, after)`, the caller's
     */
    async function hoverLit(c, of, card, extra = () => true) {
      if (!card) return { ok: false, detail: { why: 'no card' } };
      // (the pictures of the cards shown and around them made first: none on its way while the mouse is over the card;
      // the grid still — a notch of the wheel read late, a frame a second here, moves it —, the card where it is now)
      const idle = await until(c, 60000, (s) => of(s)?.pictures?.loading === 0 && of(s).pictures.shownReady === of(s).pictures.shown &&
        of(s)?.scroll?.at === of(s)?.scroll?.target);
      const before = idle.state ?? await c.read(), g0 = of(before), now = (g0?.cards ?? []).find((x) => x[0] === card[0]);
      if (!now) return { ok: false, detail: { why: 'the card not shown any more', card: card[0] } };
      const box = await c.page.locator('#canvas').boundingBox(), sx = box.width / g0.screen[0], sy = box.height / g0.screen[1];
      const [l, t, r, b] = now.slice(1), h = b - t;
      const clip = (x0, y0, x1, y1) => ({ x: box.x + x0 * sx, y: box.y + y0 * sy, width: (x1 - x0) * sx, height: (y1 - y0) * sy });
      const picture = clip(l + (r - l) * 0.06, t + h * 0.04, r - (r - l) * 0.06, t + h * 0.38);
      const sides = [clip(l - 1, t + h * 0.3, l + 3, t + h * 0.7), clip(r - 3, t + h * 0.3, r + 1, t + h * 0.7)];
      const meter = (hidden) => c.page.evaluate((h) => { for (const m of document.querySelectorAll('body > canvas[aria-hidden="true"]')) m.style.visibility = h ? 'hidden' : ''; }, hidden).catch(() => {});
      const shot = async (area) => { await meter(true); try { return decodePng(new Uint8Array(await c.page.screenshot({ clip: area, timeout: 20000 }))); } finally { await meter(false); } };
      const framed = async () => { let least = 1; for (const side of sides) least = Math.min(least, pinkShare(await shot(side))); return +least.toFixed(2); };
      const frame0 = await framed();
      await mouseOn(c, g0, [l, t + h * 0.8, r, t + h * 0.9]);
      const lit = await until(c, 20000, (s) => of(s)?.selected === card[0] && of(s)?.placeOf === card[0]);
      // (drawn lit — half a second of the engine's frames since —, then a second and a half more)
      const stamp = of(lit.state ?? await c.read())?.scroll?.stamp ?? 0;
      const drawn = await until(c, 20000, (s) => (of(s)?.scroll?.stamp ?? 0) > stamp + 500);
      const frame1 = await framed(), p0 = await shot(picture), stamp0 = of(await c.read())?.scroll?.stamp ?? 0;
      const later = await until(c, 20000, (s) => (of(s)?.scroll?.stamp ?? 0) > stamp0 + 1500);
      const p1 = await shot(picture);
      const g1 = of(later.state ?? await c.read());
      let changed = 0;
      for (let i = 0; i < p0.data.length; i += 4)
        if (Math.abs(p0.data[i] - p1.data[i]) > 40 || Math.abs(p0.data[i + 1] - p1.data[i + 1]) > 40 || Math.abs(p0.data[i + 2] - p1.data[i + 2]) > 40) changed++;
      const share = +(changed / Math.max(1, p0.data.length / 4)).toFixed(4);
      const ok = lit.ok && drawn.ok && later.ok && g1?.selected === card[0] && frame1 >= 0.2 && (g0.selected === card[0] || frame0 < 0.05) &&
        g1?.pictures?.made === g0.pictures?.made && g1?.pictures?.loading === 0 && share < 0.01 && !!extra(g0, g1);
      return { ok, detail: { card: card[0], selected: [g0.selected, g1?.selected], framed: [frame0, frame1], made: [g0.pictures?.made, g1?.pictures?.made],
        pixelsChanged: share, framesDrawn: drawn.ok && later.ok } };
    }
    /** the mouse moved onto the middle of a place the engine drew ([left, top, right, bottom] in its pixels) */
    async function mouseOn(c, g, place) {
      if (!place) return;
      const box = await c.page.locator('#canvas').boundingBox();
      const [x, y] = [box.x + (place[0] + place[2]) / 2 * box.width / g.screen[0], box.y + (place[1] + place[3]) / 2 * box.height / g.screen[1]];
      await c.page.mouse.move(x - 20, y - 2); await c.page.mouse.move(x, y, { steps: 3 });
    }
    /** a grid an earlier scenario left open (the garage, the dressing, the arsenal) closed: Esc, its search emptied first */
    async function closeGrids(c) {
      for (let i = 0; i < 4; i++) {
        const s0 = await c.read();
        if (!(s0?.garage?.open || s0?.dressing?.open || s0?.arsenal?.open)) return;
        await c.cmd('key ESC');
        await until(c, 20000, (s) => !(s?.garage?.open || s?.dressing?.open || s?.arsenal?.open));
      }
    }
    /** a click at the middle of a place the engine drew */
    async function clickOn(c, g, place) { await mouseOn(c, g, place); await c.page.mouse.down(); await sleep(150); await c.page.mouse.up(); }
    /** a grid (orthros_cards.h; `of` its state) still, its cards' pictures made */
    const gridReady = (of) => (s) => of(s)?.pictures?.shown > 0 && of(s).pictures.shownReady === of(s).pictures.shown && of(s)?.scroll?.at === of(s)?.scroll?.target;
    /** a grid's extension filter (API 6) set to `value` ("all", "native" or an extension's id): its button clicked, then
     * that option's row; done when the grid shows it (nothing done when the filter is not shown: true) */
    async function pickFilter(c, of, value) {
      const s0 = await c.read();
      if (!of(s0)?.filter?.shown) return { ok: value === 'all', state: s0 };
      if (of(s0).filter.value === value) return { ok: true, state: s0 };
      await clickOn(c, of(s0), of(s0).filter.button);
      const open = await until(c, 20000, (s) => of(s)?.filter?.open === true && (of(s).filter.options ?? []).some((o) => o[0] === value && o[4] > 0));
      const row = (of(open.state)?.filter?.options ?? []).find((o) => o[0] === value);
      if (row) await clickOn(c, of(open.state), row.slice(2));
      return until(c, 90000, (s) => of(s)?.filter?.value === value && of(s)?.filter?.open === false && (gridReady(of)(s) || (of(s)?.cards ?? []).length === 0));
    }
    /** a grid's stars taken off (API 6; the QA account's profile keeps them from run to run): each picked — `pick`, the
     * grid's test command —, Space; true when none is left */
    async function clearStars(c, of, pick) {
      for (let i = 0; i < 12; i++) {
        const left = of(await c.read())?.favourites ?? [];
        if (!left.length) return true;
        await c.cmd(`${pick} ${left[0]}`);
        await until(c, 10000, (s) => of(s)?.selected === left[0]);
        await c.cmd('key SPACE');
        await until(c, 10000, (s) => !(of(s)?.favourites ?? []).includes(left[0]));
      }
      return !(of(await c.read())?.favourites ?? []).length;
    }
    /** every player alive and healed (the health cheat: all are administrators of the test server) */
    async function healedAll() {
      for (const c of clients) {
        await until(c, RESPAWN_MS, (s) => !dead(s) && Number.isFinite(s?.health) && s.health > 0 && s?.inWorld !== false);
        await c.cmd('cheat ASPIRINE');
      }
      await untilAll(30000, (st) => st.every((s) => s?.health >= 99));
    }
    for (const name of o.scenarios) {
      if (left() < 30000) { await check(name, 'run', false, { why: 'out of time (--seconds)' }); continue; }
      console.log('SCENARIO', name);
      try { await scenarios[name](); } catch (error) { await check(name, 'run', false, { error: error.message }); }
    }
    // (each page's link over the run: what a player's connection carried, in bytes a second)
    const secs = Math.max(1, (Date.now() - started) / 1000);
    const links = await Promise.all(clients.map((c) => c.read().then((s) => s?._page?.stats ?? null).catch(() => null)));
    console.log('BANDWIDTH', JSON.stringify(Object.fromEntries(clients.map((c, i) => [c.tag, links[i] && {
      upBs: Math.round(links[i].sentBytes / secs), downBs: Math.round(links[i].receivedBytes / secs), connections: links[i].connections }]))));
    for (const c of clients) await c.cmd('leave').catch(() => {});
    await sleep(2000);
  } catch (error) {
    await check('setup', 'run', false, { error: error.message });
  } finally {
    clearInterval(heartbeat);
    const summary = { manifest: o.manifest, url: o.url, seconds: Math.round((Date.now() - started) / 1000), out, ...summarize(checks) };
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ summary, checks }, null, 1));
    console.log('RESULTS', JSON.stringify(summary));
    await browser.close().catch(() => {});
    process.exitCode = summary.passed ? 0 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error('FAILED', error?.stack ?? error); process.exitCode = 1; });
}
