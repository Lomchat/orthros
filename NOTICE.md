# Notices

## Orthros

Copyright (C) 2026 Lomchat and the Orthros contributors.

Orthros is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public
License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later
version ([LICENSE](LICENSE)). It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even
the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

This covers every file of this repository except the ones listed under
[Files under other terms](#files-under-other-terms).

## No game files

This repository contains no game: no executable, data archive, map, model, texture, sound or video of any commercial
game. An Orthros server runs the games whose files its operator installs (`data/games/`, outside the repository). The
Minecraft files its Minecraft port downloads from Mojang are listed
[below](#minecrafts-own-files-mojang-not-in-this-repository).

Names of games, publishers, characters and their logos are the trademarks of their owners, cited only to say what
Orthros runs or was tested with. Orthros is not affiliated with or endorsed by Electronic Arts, Rockstar Games,
Take-Two Interactive, Valve, Bethesda Softworks, Mojang, Microsoft, Nintendo, The Pokémon Company or any other
publisher.

## Third-party engines (not in this repository)

The browser ports (`src/ports/`, [docs/browser-ports.md](docs/browser-ports.md)) run engines of other projects. The
scripts in `tools/<port>/` build or download them from the pinned sources named in `tools/<port>/lock.json`, apply the
patches of `tools/<port>/patches/`, and install them in `data/engines/`, outside the repository. Each release keeps its
upstream notices in its `notices/` folder.

| Project | Upstream | Licence | Used by |
|---|---|---|---|
| OpenMW, as packaged by openmw-web | [Virtastic/openmw-web](https://github.com/Virtastic/openmw-web) | GPL-3.0 | Morrowind (`openmw`) |
| OpenMW's dependencies (OpenSceneGraph, MyGUI, Bullet, Boost, FFmpeg, yaml-cpp, lz4…) | `tools/openmw/lock.json` | their own | Morrowind |
| Xash3D FWGS | [FWGS/xash3d-fwgs](https://github.com/FWGS/xash3d-fwgs) | GPL-3.0-or-later | Half-Life, Counter-Strike (`goldsrc`) |
| webxash3d-fwgs | [sealdev224/webxash3d-fwgs-cstrike](https://github.com/sealdev224/webxash3d-fwgs-cstrike) (yohimik) | MIT | GoldSrc in the browser |
| cs16-client, mainui_cpp | [Velaron/cs16-client](https://github.com/Velaron/cs16-client) | GPL-2.0-or-later, with the Half-Life engine exception | Counter-Strike client |
| ReGameDLL_CS | Velaron/ReGameDLL_CS (submodule of cs16-client) | MIT | Counter-Strike game logic |
| Half-Life 1 SDK | [FWGS/hlsdk-portable](https://github.com/FWGS/hlsdk-portable) | Half-Life 1 SDK License (Valve) | reference for the Half-Life Arsenal |
| reVC | [mrxenginner/reVC](https://github.com/mrxenginner/reVC), Orthros' fork [Lomchat/reVC](https://github.com/Lomchat/reVC) | MIT with an additional "proof of usage" condition (its `LICENSE.md`) | Vice City (`re3`) |
| librw | aap, Orthros' fork [Lomchat/librw](https://github.com/Lomchat/librw) | MIT | Vice City's renderer |
| minecraft-web-client | [zardoy/minecraft-web-client](https://github.com/zardoy/minecraft-web-client) | MIT | Minecraft (`minecraft`) |
| minecraft-renderer | [zardoy/minecraft-renderer](https://github.com/zardoy/minecraft-renderer) | MIT | the Minecraft client's renderer (its worker bundles rebuilt with Orthros' patch) |
| minecraft-data with 26.2 through 26.4 | [PrismarineJS/minecraft-data](https://github.com/PrismarineJS/minecraft-data) 3.117.0, contributions for 26.2 and 26.3 named in `tools/minecraft/lock.json` and the 26.4 overlay built from Mojang's official registry reports and protocol layouts by `tools/minecraft/minecraft-data.mjs` | MIT | the Minecraft client's game data (`3.117.0-orthros.4`, built by `tools/minecraft/minecraft-data.mjs` and kept in `data/engines/src/`) |
| mc-assets 0.2.96 | [zardoy/mc-assets](https://github.com/zardoy/mc-assets), pinned in `src-patches/0153-26-4-assets.patch` | MIT | the Minecraft client's texture atlases, models and GUI sprites, including 26.4 content |
| The Minecraft client's other dependencies Orthros patches (mineflayer, mineflayer-mouse, minecraft-protocol, minecraft-worldgen, net-browserify, prismarine-*, minecraft-inventory, mc-assets, `@zardoy/flying-squid`, `@nxg-org/mineflayer-physics-util`, mcraft-fun-mineflayer, browserfs…) | the client's `pnpm-lock.yaml` | their own (each package's licence file) | the Minecraft client, its single player |
| Emscripten ports linked into the builds: SDL2, mpg123; OpenAL Soft headers | | zlib, LGPL-2.1, LGPL-2.0 | the ports' WebAssembly builds |

The source of an engine build an Orthros server serves is its pinned upstream source, plus the patches and the build
script of `tools/<port>/`: both are public, in this repository and upstream.

## Minecraft's own files (Mojang; not in this repository)

The Minecraft port (`tools/minecraft/`, [docs/browser-ports.md](docs/browser-ports.md) "Minecraft ports") uses files
of Minecraft: Java Edition, © Mojang AB and Microsoft, under the [Minecraft EULA](https://aka.ms/MinecraftEULA) and
Mojang's [usage guidelines](https://www.minecraft.net/usage-guidelines). Orthros does not redistribute them in this
repository: the scripts of `tools/minecraft/` download each one from Mojang's own servers (piston-meta.mojang.com,
piston-data.mojang.com, resources.download.minecraft.net) when a client release is built or installed, check it
against the digests of `tools/minecraft/lock.json`, and keep it on the machine that runs Orthros, outside Git.

| What | From (`lock.json` `client.…` / `server`) | Where it goes | Who gets it |
|---|---|---|---|
| The game's sounds: `sounds.json` and the `.ogg` files of the pack's version (26.1, 26.3 or 26.4), plus the files and sound maps of the other supported versions. The sound maps record events, variants and closed caption keys | the versions' asset indexes and objects (`sounds`), `tools/minecraft/sounds.mjs install` | `data/engines/minecraft-sounds-<version>/`, with shared files linked between packs, and the map in a client release's `sounds.js` | served by the Orthros server to the players of a Minecraft version |
| Language files (`fr_fr.json` of 26.1, 26.3 and 26.4), with the English texts of ViaBackwards' `translation-mappings.json` (ViaBackwards, GPL-3.0, the servers' plugin) mapped back to their keys | the versions' asset indexes and objects (`languages`), `tools/minecraft/lang.mjs` | a client release's `app/lang/` | served to its players |
| The bitmap fonts of text components (`font/alt.json`, `font/illageralt.json`, `font/include/space.json`, `textures/font/ascii_sga.png`, `textures/font/asciillager.png`); the win screen's texts (`texts/end.txt`, the End Poem by Julian Gough, which he dedicated to the public domain (CC0) in 2022; `texts/postcredits.txt`; `texts/credits.json`, the game's credits); the title screen's splash texts (`texts/splashes.txt`) and its edition logo (`textures/gui/title/edition.png`); the game's own pack icon (`pack.png`, the jar's root: the Default pack of the resource packs screen); the jukebox before 26.4 (`textures/block/jukebox_side.png`, `jukebox_top.png`) | the 26.1 client jar, or 26.3's (`vanillaAssets`), `tools/minecraft/install-engine.mjs` with `vanilla-assets.mjs` | a client release's `app/vanilla-assets/` | served to its players |
| The game's default font, made into TrueType fonts (glyph by glyph as the game draws it): its definitions (`font/default.json`, `font/include/default.json`, `font/include/space.json`) and bitmap sheets (`textures/font/ascii.png`, `accented.png`, `nonlatin_european.png`); GNU Unifont 17.0.01 as the game ships it (`font/include/unifont.json`, `font/unifont.zip`, `font/unifont_jp.zip`: © Roman Czyborra, Paul Hardy and the Unifont contributors, SIL Open Font License 1.1, or GPL-2.0-or-later with the GNU font embedding exception — the fonts made from it are a modified version under the same terms, its `LICENSE.txt` beside them) | the 26.1 or 26.3 client jar and the version's asset index and objects (`fonts`), `tools/minecraft/fonts.mjs` (install-engine.mjs, dev.sh serve) | a client release's `app/fonts/` | served to its players |
| The title screen's panorama: the six faces `textures/gui/title/background/panorama_0.png` … `panorama_5.png` of 26.3, encoded as WebP | the version's asset index and objects (`panorama`), `tools/minecraft/panorama.mjs` (install-engine.mjs, dev.sh serve) | a client release's `app/vanilla-assets/minecraft/textures/gui/title/background/` | served to its players |
| The game's built-in resource packs, Programmer Art and High Contrast (`resourcepacks/programmer_art.zip` of 26.4, `resourcepacks/high_contrast.zip` of 26.3, as they are, with their `pack.png` and their `pack.mcmeta`'s `pack` in an index) | the version's asset index and objects (`builtInPacks`), `tools/minecraft/builtin-packs.mjs` (install-engine.mjs, dev.sh serve) | a client release's `app/vanilla-assets/resourcepacks/` | served to its players who select one |
| Complete climate colormaps (`textures/colormap/grass.png`, `foliage.png`, `dry_foliage.png`) | read from the pinned 26.3 client jar at build time (`biomeColormaps`), `tools/minecraft/biome-colormaps.mjs` | the build tree's `generated/biomeColormaps.json`, RGB data, a client release's `biome-colormaps.json` | served to its players |
| Block textures larger than the client's assets package has them: the thirteen shelves', dried ghasts' tentacles', shelf mushrooms' and the straw bed's (`textures/block/*.png`) | read from the pinned 26.3 client jar at build time (`blockTextures`), `tools/minecraft/block-textures.mjs` | the build tree's `generated/block-textures/`, a client release's `app/textures/block/` | the browsers of the players who play the Minecraft port |
| Entity models: model layers (the elder guardian's among them, for its curse; the mobs' variant and baby models and the babies' armour; 26.3's sulfur cube and cushion; the warden and its glowing layers, the frog, sniffer, bat and rabbit; the other animals, aquatic creatures and monsters, their babies and the ender dragon; the mounts' and their equipment layers', the elytra's, the bogged's and the parched's), every keyframe animation of the client, paintings' sizes, the entity types' sizes and eye heights | read from the 26.3 client jar and its libraries at each client build (`entityModels`), `tools/minecraft/entity-models.mjs` with `DumpModelLayers.java` | the build tree's `generated/vanillaModels.json`, `generated/vanillaLaterModels.json` and `generated/vanillaAnimations.json`, bundled into a client release (the later models in the chunk a join loads, the animations a chunk of their own) | served to its players |
| The dedicated server `server.jar` 26.4 and the libraries it bundles (closed source) | piston-data (`server`), `tools/minecraft/install-server.mjs` | `data/engines/minecraft-server-26.4/` | run on the Orthros machine for the private worlds (`tools/minecraft/worlds.mjs`: each world's `eula.txt` accepting the EULA; a world of an older release upgraded by it, Optimize World by its `--forceUpgrade`). Its data fixers also convert compatible browser exports to the private-world format. Never served. |
| The dedicated servers `server.jar` 26.3 and 26.1.2 and the libraries they bundle (closed source) | piston-data (`server.earlier`), `tools/minecraft/install-server.mjs --version <v>` | `data/engines/minecraft-server-26.3/`, `data/engines/minecraft-server-26.1.2/` | the private worlds' servers before it (26.1.2 until 2026-12-11), 26.3's kept as the way back; their own classes run on the Orthros machine to read the tables below; never served |
| The dedicated server `server.jar` 26.3 and the libraries it bundles (closed source) | piston-data (`client.creativeTabs.versions`, `client.useTables`), `tools/minecraft/official-server.mjs` (for `creative-tabs.mjs` and `use-tables.mjs`) | the builds' cache (`/tmp/orthros-scratch/mcbuild/cache/official-servers/`) | its own classes run on the Orthros machine to read the creative inventory's tabs and the use tables (below); never served |
| The dedicated server `server.jar` 26.4 and its libraries | piston-data (`client.creativeTabs.versions` and the pin in `tools/minecraft/experiments/login-26.4/`), `tools/minecraft/official-server.mjs` | the builds' cache (`/tmp/orthros-scratch/mcbuild/cache/official-servers/`) | run in isolated tests and used to read the native 26.4 registry, collision, item and creative inventory tables |
| The dedicated server `server.jar` 1.21.4, its libraries and its ProGuard mappings (`server.txt`: the version is obfuscated) | piston-data (`client.redstoneTables`, `client.itemComponents`, `client.ridingTables`; 1.20.4's jar too: `client.creatureTables`), `tools/minecraft/redstone-tables.mjs` with `official-server.mjs`, `tools/minecraft/riding-tables.mjs` with `DumpRidingTables.java`, `tools/minecraft/command-tables.mjs`, `tools/minecraft/item-components.mjs` with `RemapServer.java`, `ItemComponentCases.java` and `BlockEntityCases.java` | the builds' cache (`/tmp/orthros-scratch/mcbuild/cache/official-servers/`), and a copy of the jar renamed with Mojang's mappings, its classes and the cases they make in `/tmp/orthros-scratch/mcbuild/cache/item-components/1.21.4/` (`server-named.jar`) | its own classes run on the Orthros machine to read the redstone tables (below) and to make the game's save of item stacks and block entities that single player's is checked against (below), and the server run in isolated tests to record the redstone, minecart, boat, horse, command and jukebox traces single player is compared with (`tools/minecraft/squid-redstone-check.mjs`, `squid-minecart-check.mjs`, `squid-boat-check.mjs`, `squid-horse-check.mjs`, `squid-commands-check.mjs`, `squid-light-check.mjs`, `squid-creatures-check.mjs` and `squid-check.mjs`, each with `--vanilla`); never served, the mappings never redistributed |
| The client `client.jar` and the dedicated server `server.jar` 1.12.2 (closed source) | piston-data (`client.legacyRecipes12`), downloaded once by hand and checked against those digests; `scripts/orthros/legacyRecipes12.py` with `scripts/orthros/DumpRecipes12.java` (in `0183-older-1-12-2.patch`) | the Orthros machine, outside Git (`/tmp/orthros-scratch/`) | their own classes run on the Orthros machine to read 1.12.2's recipe book (below: `src/legacyRecipes12.ts`, its digest in the lock); never served |

The client's own build also reads a client jar for its worldgen data (its upstream's build step, kept in the build's
cache). The textures, default player skins, map decoration sprites and the Mojangles font that the client bundles come
with the client and its dependencies (mc-assets, the client's sources), as its upstream ships them; since
`0079-slow-link-startup.patch` the build re-encodes mc-assets' texture atlases as lossless WebP (the same pixels).
`tools/minecraft/src-patches/` carry tables of values read in the game's classes and data (DECISIONS.md D099) — facts
about the game that let the client behave as it does, no file of the game:

- the renderer's biome colours, computed by `tools/minecraft/biome-colors.mjs` from the 26.1 client jar's colormaps and
  biome definitions and the 26.3 server's biomes (`0022-mesher-liquids-tints.patch`);
- the map colours, items' default rarities and enchantment tags (the 26.1 server's reports), the lightmap's constants
  (r4's patches);
- the potions' effects, the mob effects' colours and the items with a default enchantment glint (the 26.1.2 server's
  registries and item components reports, its `MobEffects`: `0038-icon-glint-tints.patch`);
- the items' defaults shown in tooltips and their component counts, the potions' effects, the effects' categories and
  attribute modifiers, the attributes' sentiments, the dyes' firework colours and the renamed language keys
  (`lang/deprecated.json`), generated from the 26.1.2, 26.3 and 26.4 servers' reports and registries by
  `tools/minecraft/item-tooltip-data.mjs` with `DumpItemTooltipData.java` (`0033-item-tooltips-names.patch`, `0158-data-26-4-and-sounds.patch`), and each
  item's default combat components — a spear's attack range, kinetic and piercing weapon, swing, minimum attack charge
  and use effects — read the same way (`0090-spears-and-default-components.patch`);
- the blocks' sound types (each block's sound events, volume and pitch, and the block tags its steps read), generated
  from the 26.3 and 26.4 server jars by `tools/minecraft/block-sounds.mjs` with `DumpBlockSounds.java`, checked by `lock.json`
  `client.blockSounds` (`0028-gameplay-sounds.patch`, `0158-data-26-4-and-sounds.patch`);
- what a piston does to each block (moved, broken, only pushed, left where it is: the names of the blocks that are not
  simply moved), from the 26.4 server jar by `tools/minecraft/push-reactions.mjs` with `DumpPushReactions.java`, checked by
  `lock.json` `client.pushReactions` (`0168-pistons-push.patch`);
- the outline boxes of the blocks aimed at (`BlockState.getShape`), from the 26.4 server jar by
  `tools/minecraft/outline-shapes.mjs` with `DumpOutlineShapes.java` (`0216-evening-world-and-mobs.patch`);
- what single player's redstone needs of each block state of 1.21.4 (conducting, the faces' support, signal sources and
  comparator outputs, a whole-block collision shape, replaceable, sky light, the note block instrument it gives, each
  block's class), the materials' redstone values (`BlockSetType`, `WoodType`, buttons' times, weighted plates'
  weights) and what a piston does to each block (its push reaction, unbreakable, with a block entity), read from the
  1.21.4 server's classes by `tools/minecraft/redstone-tables.mjs` with
  `DumpRedstoneTables.java`, checked by `lock.json` `client.redstoneTables` (Space Squid's dependency patch,
  `patches/@zardoy__flying-squid@0.0.141.patch`: `dist/lib/redstone/blockTables.json`); its components' rules
  (`RedStoneWireBlock` and the other blocks', `CollectingNeighborUpdater`, `LevelTicks`, the pistons' `PistonBaseBlock`,
  `PistonStructureResolver`, `PistonMovingBlockEntity`, `MovingPistonBlock`, `PistonHeadBlock`) are ported from that
  server's classes read with `javap`;
- where a rider sits on each entity type (its attachment points) and what a fall does to it (its safe distance and share of
  the damage, the vanilla data pack's tag `fall_damage_immune`), read from the 1.21.4 server's classes by
  `tools/minecraft/riding-tables.mjs` with `DumpRidingTables.java`, checked by `lock.json` `client.ridingTables` (Space
  Squid's dependency patch in `0192-single-player-minecarts.patch`: `dist/lib/vehicles/entityTables.json`); the rules of its minecarts, rails and riding (`RailState`, the rail
  blocks, `AbstractMinecart`, `OldMinecartBehavior`, `VehicleEntity`, `Entity`'s move and riding, `DismountHelper`,
  `ServerEntity`), and of the carts that carry something (`0193-single-player-minecart-variants.patch`:
  `AbstractMinecartContainer`, `MinecartFurnace`, `MinecartTNT`, `BaseCommandBlock`, `BaseSpawner`, `HopperBlockEntity`), are
  ported from that server's classes, decompiled; so are the rules of its boats (`0201-single-player-boats.patch`: `AbstractBoat`, `BoatItem`,
  `ServerGamePacketListenerImpl`, `BlockGetter`, and `EntityBoat` and `ItemBoat` of the 1.8.8 server) and of its horses and leads
  (`0202-single-player-horses.patch`, `0204-single-player-r24-assembly.patch`: `AbstractHorse` and its kinds, `LivingEntity`, `Mob`, their goals and controls, `WalkNodeEvaluator`,
  `PathFinder`, `Leashable`, `LeashFenceKnotEntity`), without a table taken from the game;
- what light does in each block state of 1.21.4 (what it gives, what it takes away, the faces light does not cross between two
  blocks that are not whole cubes), read from the 1.21.4 server's classes by `tools/minecraft/light-tables.mjs` with
  `DumpLightTables.java`, checked by `lock.json` `client.lightTables` (Space Squid's dependency patch in
  `0200-single-player-light.patch`: `dist/lib/light/blockLight.json`); its light engine follows the rules of that server's
  (`LightEngine`, `BlockLightEngine`, `SkyLightEngine`, `ChunkSkyLightSources`);
- the animals born with single player's land: each biome's creatures (their weights and groups), how likely a chunk has some, the blocks
  each is born on and the biomes that give a coat, read from the vanilla data packs inside the 1.21.4 and 1.20.4 servers by
  `tools/minecraft/creature-tables.mjs`, checked by `lock.json` `client.creatureTables` (Space Squid's dependency patch in
  `0203-single-player-creatures.patch`: `dist/lib/creatures/tables.json`);
  the rules of their birth (`NaturalSpawner`, `SpawnPlacements`, `SpawnPlacementTypes`, `NoiseBasedChunkGenerator.spawnOriginalMobs`, each
  animal's own `checkSpawnRules` and `finalizeSpawn`) are ported from the 1.21.4 server's classes, decompiled, and compared with what that
  server makes and with its answers for each block state (`tools/minecraft/squid-creatures-check.mjs --vanilla`, `DumpSpawnStates.java`);
- what single player's commands need of 1.21.4 (the tags of the items, blocks, entity types and enchantments, each
  item's own data components and their values, the items' rarities, the names that are an item's and not its block's), read from the
  reports and the data pack the 1.21.4 server's own generator writes by `tools/minecraft/command-tables.mjs`, checked by
  `lock.json` `client.commandTables` (Space Squid's dependency patch in
  `0194-single-player-commands.patch`: `dist/lib/commands/tables.json`); the commands' rules
  (`GiveCommand`, `EnchantCommand` and the others, `EntitySelectorParser`, `ItemParser`, `ComponentPredicateParser`,
  `BlockStateParser`, `CommandSourceStack`, `CommandBlockEntity`, `BaseCommandBlock`) and its codecs (`DataComponents`,
  `ItemStack`, `ComponentSerialization`, `ItemSubPredicates`, `ParticleTypes`: `dist/lib/commands/codecs.js`, written after
  what that server answers) are ported from that server's classes;
  `tools/minecraft/squid-commands-traces.json` holds what that server answered to `squid-commands-list.txt`, and its
  enchantments' items, levels and exclusions;
- single player's jukeboxes (Space Squid's dependency patch in `0195-single-player-jukebox-notes.patch`: `dist/lib/modules/jukebox.js`): the note particle and the
  game events of a playing song and the allays that dance to them, ported from the 1.21.4 server's classes (and 1.19.2's,
  1.19.3's and 1.19.4's, to know from which version) read with `javap`, and the music discs' lengths before 1.21 (`RecordItem`),
  read from the 1.19.4 server's;
- the uses of blocks and items on blocks (the block transformers of axes, hoes and shovels in the game's own codec and
  the items naming one, honeycomb's waxing, the doors', trapdoors', buttons' and fence gates' sound events and whether a
  hand opens them, the buckets' fluids and sounds, the blocks fire burns, the tags those rules read), read from the 26.3
  server's classes and vanilla data pack by `tools/minecraft/use-tables.mjs` with `DumpUseTables.java`, checked by
  `lock.json` `client.useTables` (`0084-block-use-prediction.patch`: `src/mineflayer/useTables.json`);
- the level events' sounds, volumes and pitches (the 26.1 client's `LevelEventHandler`:
  `0041-level-events-explosions.patch`);
- the sound events and blocks older versions named otherwise (1.13's, 1.16's, 1.17's and 1.21.6's renames, compared
  with those versions' `sounds.json`; 1.12's blocks as minecraft-data's `legacy.json` flattens them) and the 1.12 and
  1.19.3 clients' hurt statuses and level event data (`0102-older-versions-audio-text.patch`: `src/sounds/olderVersions.ts`);
- the particle engine's numbers: each particle type's sprite list (the 26.1 client's `particles/*.json`), the
  lifetimes, motions, sizes and colours of its particle classes, the ambient particles of the Nether's biomes
  (`0037-particles.patch`; the particle textures are mc-assets' atlas, as the client's dependency ships it); the blocks'
  and fluids' `animateTick` of the 26.3 client (chances, offsets, particle types, the flammable blocks of
  `FireBlock.bootStrap`, the `impermeable` tag, the leaves' falling particles per kind, the 26.3 poplar leaves' and
  sulfur bubbles' providers, the block marker) and its `ClientLevel.tickWeatherEffects` Particles rule
  (`0091-particles-ambient-and-options.patch`);
- the statistics' tables (the custom statistics and their formatters, the blocks and items whose counterpart has another
  name), read from the 26.1.2 server by `tools/minecraft/StatsRegistry.java` (`0049-advancements-stats.patch`);
- the creative inventory's tabs (each tab's place, name key and icon, its items in order with the data components the
  game gives them, the registries' orders those components name), built by the 26.3 and 26.1.2 servers' own
  `CreativeModeTabs` over their vanilla data packs, read by `tools/minecraft/creative-tabs.mjs` with
  `DumpCreativeTabs.java`, checked by `lock.json` `client.creativeTabs` (`0067-creative-inventory.patch`:
  `src/react/inventory/creativeTabs/`);
- the dyes' sign text and pattern colours and the default font's character advances, read from the 26.3 client jar's
  glyph sheets for the signs' line widths (`0050-signs-banners.patch`);
- the entities' shadow radii (the 26.3 client's renderer registrations: `0051-entity-render-details.patch`), the models'
  poses and animations (the formulas and constants of their `setupAnim` and their renderers' `setupRotations`, read in
  the 26.3 client: `0052-animations-poses.patch`), the entity types' eye heights of the hitboxes (F3 + B: the 26.1
  client jar's `EntityType`, `0057-f3-debug.patch`);
- the block entities' animations (the constants and formulas of the 26.3 client's ChestLidController,
  ShulkerBoxBlockEntity, BellBlockEntity and BellModel, DecoratedPotBlockEntity and EnchantingTableBlockEntity), the
  beacon's beam (BeaconBlockEntity, BeaconRenderer) and its colours (the dyes' `DyeColor.getTextureDiffuseColor`), and
  the end portal's and end gateway's starfield: the 26.3 client's `rendertype_end_portal` shader (its layers' colours,
  scales and transforms) ported to WebGL 2 (`0071-block-entity-animations.patch`);
- the locator bar's geometry and the waypoint styles' sprites and distances (the 26.3 client's `LocatorBar` and its
  `waypoint_style/*.json`), its colours as `ARGB.setBrightness` computes them (`0068-contextual-bar.patch`; the sprites
  are mc-assets', as the client's dependency ships them);
- the display transforms of the item models the asset store lost (item/generated, the shield, the conduit, the dragon
  head: the 26.3 client jar's `models/item`), the first-person use poses' constants (`FirstPersonHandsAndItemsRenderer`,
  `SpearAnimations`), the shield's model (`ShieldModel`) and the armour's sizes (`HumanoidModel.createArmorMeshSet` and
  `createBaseArmorMesh`), read in the 26.3 client (`0072-held-items-armour.patch`; the armour trims' textures and
  palettes it draws are mc-assets', as the client's dependency ships them);
- what mobs wear: the equipment assets' layers (the 26.3 client jar's `equipment/*.json`: their textures, dyes and undyed
  colours by layer type), the wolf armour's cracks (`Crackiness`), the mounts' and humanoids' layers
  (`SimpleEquipmentLayer`, `WolfArmorLayer`, `LlamaDecorLayer`, `WingsLayer` and `ElytraModel`, `ItemInHandLayer`,
  `CustomHeadLayer`, `CopperGolemModel.translateToHand`), the horses', llamas', wolves' and striders' `setupAnim`
  (`AbstractEquineModel`, `EquineSaddleModel`, `LlamaModel`, `WolfModel`, `StriderModel`) with the horse's client
  animations (`AbstractHorse.tick`), read in the 26.3 client (`0089-mob-equipment-layers.patch`; its models are the game's
  own, read at each build as above);
- the banners' sway (`BannerRenderer`, `BannerFlagModel`), the banner and shield items' patterns
  (`BannerRenderer.submitPatterns`, `ShieldSpecialRenderer`) and the GUI's flat item lighting they are shown with
  (`Lighting`'s `ITEMS_FLAT` directions, `shaders/include/light.glsl`), the signs' glow outline distance
  (`AbstractSignRenderer.isOutlineVisible`) and the sign editors' pictures' places (`SignEditScreen`, `HangingSignEditScreen`),
  read in the 26.3 client (`0092-banners-shields-signs.patch`; the pattern masks and the editors'
  `textures/gui/signs` and `hanging_signs` pictures it draws are mc-assets', as the client's dependency ships them).
- the baby hoglin and zoglin headbutt and walking parameters from `HoglinModel` and `BabyHoglinModel` in the
  26.3 client. Source patch `0138-animal-poses.patch` also connects the existing creeper swell and sheep grazing logic
  to the corresponding model variants.
- the piston offsets and head geometry timing observed in `PistonMovingBlockEntity` and `PistonHeadRenderer` in
  26.3. Source patches `0139-moving-pistons.patch` and `0140-piston-block-events.patch` apply the timing to the
  renderer's block models.
- 26.4's Frostbite (its model's parts, its outer layer, its armour set: `FrostbiteModel`,
  `FrostbiteRenderer`, `LayerDefinitions`), ice ball, Freezing effect and particle, level events 1052 to 1058 and renamed
  command argument types, read in the 26.4 client and server (`0158-data-26-4-and-sounds.patch`);
- where riders sit: the entity types' and the babies' passenger and vehicle attachment points (`EntityType`,
  `EntityDimensions`), read by running the 26.3 and 26.4 servers' classes (`0159-entity-live-state.patch`:
  `src/mineflayer/riders.ts`);
- 1.12.2's recipe book: its recipes (ids, names, groups, shapes, ingredients and results, the creative tab of each result)
  as its `CraftingManager.REGISTRY` holds them, read by running the 1.12.2 client's classes on its official client and
  server jars (`scripts/orthros/DumpRecipes12.java`), and the recipe advancements of the server jar that unlock them
  (`scripts/orthros/legacyRecipes12.py`: `src/legacyRecipes12.ts`, `0183-older-1-12-2.patch`; the jars pinned in `lock.json`
  `client.legacyRecipes12`);
- 1.21.4's save of item stacks (`ItemStack.CODEC` and the data components' codecs, against their network form
  `OPTIONAL_STREAM_CODEC`) and the block entities a stack places and the items they drop (`BlockItem.place`, the loot
  tables' copy functions), read in the 1.21.4 server and checked by running its classes
  (`tools/minecraft/item-components.mjs`, `lock.json` `client.itemComponents`): Space Squid's `dist/lib/itemNbt.js` and
  `dist/lib/blockEntityItems.js` follow them (its dependency patch, `0186-single-player-texts-items.patch`);
- 26.4's debug screen groups (their titles, accent colours and columns, the boxes' colours and the columns' placement:
  `DebugGroups`, `DebugGroupContents`, `DebugColumn`, `DebugScreenOverlay`) and the facts its entries show, read in the
  26.4 client (`0184-ui-26-4.patch`: `src/debugScreenGroups.ts`, `src/debugScreenEntries264.ts`).

The patches also re-implement in the client's own TypeScript, and in its single player's JavaScript (Space Squid), the
behaviour of the game's classes, read in the 26.1, 26.3 and 26.4 client and server jars, the 1.21.4 server jar (single
player's redstone, pistons and item and block entity codecs) and the 1.12.2 client jar (its bed, camera and recipe book) (each patch names the classes it
follows: docs/browser-ports.md, "Minecraft ports") — for instance the chat screen's command line (CommandSuggestions,
SuggestionsList, ChatScreen, ClientSuggestionProvider, EntitySelectorParser: `0055-chat-completion.patch`), the
trading screen's prices (MerchantOffer: `0025-villager-trading.patch`), the survival rules of the single player
(FoodData, ServerPlayer, ServerExplosion…: `0063-squid-survival-basics.patch`) or the recipe book's matching and
placement (StackedItemContents, PlaceRecipeHelper: `0070-recipe-book.patch`).

## Files under other terms

Patches modify another project's files, so the code they add to a copyleft project follows that project's licence, and
the upstream code they quote in their context lines stays under its own licence.

| Path | Terms |
|---|---|
| `tools/openmw/patches/` | GPL-3.0 ([LICENSES/GPL-3.0.txt](LICENSES/GPL-3.0.txt)), the licence of OpenMW and openmw-web, which they modify. |
| `tools/goldsrc/patches/cs16-client.patch`, `tools/goldsrc/patches/hl-arsenal/cs16-client.patch` | GPL-2.0-or-later with cs16-client's Half-Life engine exception ([LICENSES/GPL-2.0.txt](LICENSES/GPL-2.0.txt)). |
| `tools/goldsrc/patches/hl-arsenal/` | The Half-Life Arsenal's weapons and events are ported from the Half-Life 1 SDK: those parts are © Valve Corporation, under the Half-Life 1 SDK License ([LICENSES/HalfLife1-SDK.txt](LICENSES/HalfLife1-SDK.txt)), which allows modified Valve games and the SDK's modifications to be distributed only for free. |
| `tools/re3/patches/revc-orthros-vext-*.patch` | Code and files of **Vice Extended**, a modification of reVC by **Cowboy69** ([Cowboy-69/gta-extended](https://github.com/Cowboy-69/gta-extended), as published in [x87/gta-extended-2025](https://github.com/x87/gta-extended-2025)), and of its reVC port by **AltronMaxX** ([AltronMaxX/reVC](https://github.com/AltronMaxX/reVC)). Vice Extended has no licence file; its author lets it be reused with credit and asks that derived work stays open. Those parts remain their authors'. Each patch adds its own credits (`notices/ViceExtended-*.md` in the engine's tree and release). |
| Binary game files carried by `tools/re3/patches/` (under `gamefiles/`) | `anim/orthros_para.ifp`: six parachute animations of Grand Theft Auto: San Andreas (© Rockstar North), as **ZAZ** converted them for Vice City in his "Vice City Parachute Mod"; its free-fall animations are Orthros' own (`tools/re3/anims/para.py`). `anim/orthros_move.ifp`, `anim/orthros_vext.ifp`: Vice Extended's animations. `models/radio.txd`: Vice Extended's radio station logos, re-encoded (`tools/re3/vext/radio_icons.py`). The headlight texture added to `models/particle.txd`: Vice Extended's. The other files are Orthros' own, made by the scripts of `tools/re3/` (`anim/orthros_jetpack.ifp`, `models/keyicons.txd` — its labels drawn with DejaVu Sans Bold, Bitstream Vera / DejaVu fonts licence —, `models/weaponsights.txd`, `models/orthros_vext.txd`). |
| The patch of @nxg-org/mineflayer-physics-util carried by `tools/minecraft/src-patches/0017-movement-physics.patch` (`patches/@nxg-org__mineflayer-physics-util@1.9.10.patch`), with the changes `0035-vehicles-26-1.patch`, `0060-world-border-collisions.patch`, `0066-use-movement-elytra-riptide.patch`, `0099-physics-leftovers.patch` and `0158-data-26-4-and-sounds.patch` add to it | GPL-3.0 ([LICENSES/GPL-3.0.txt](LICENSES/GPL-3.0.txt)), the licence of @nxg-org/mineflayer-physics-util, which it modifies. |
| `src/react/commandTree.ts`, added to the Minecraft client by `tools/minecraft/src-patches/0055-chat-completion.patch`, and `dist/lib/commands/brigadier.js`, added to its single player server (Space Squid) by its dependency patch `patches/@zardoy__flying-squid@0.0.141.patch` | Their parser and suggestion code (StringReader, SuggestionsBuilder, Suggestions.create/merge, CommandDispatcher.parseNodes, getCompletionSuggestions and getSmartUsage, CommandContextBuilder.findSuggestionContext) is ported from **Brigadier** ([Mojang/brigadier](https://github.com/Mojang/brigadier)), Copyright (c) Microsoft Corporation, under the MIT licence: "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE." |
| `tools/goldsrc/assets/pokemon/` | Orthros' own code (AGPL), which models Pokémon characters; the characters and their names belong to Nintendo, Creatures and GAME FREAK. |

The mods a release's recipe installs (`tools/re3/mods/*.json`, `tools/goldsrc/`) are not in this repository: each
release credits them in its `notices/`.
