# Importing a browser world

On an Orthros account (a guest one too), open **Singleplayer → In this browser**, select a world
of Minecraft 1.21.4 — the version browser worlds have by default —, then choose **Edit → Copy to
Orthros**. The private copy opens with Minecraft 26.4. The browser's copy stays playable in the
local tab. The client deflates the archive (2.5 MB of a flat world are 200 KB, 1,000 chunks of
ordinary land 6 MB); uploads are limited to 64 MiB and the exact uploaded archive remains in the
private copy's storage as `browser-source.zip`.

Every world type of the browser's Create New World is taken (Default, Superflat, Large Biomes,
AMPLIFIED, Single Biome; with or without structures), with its Nether and its End, its creatures
and what lies on the ground — but the debug world, whose blocks the game never lets anyone change,
and a world that holds others made with `/mv create`.

## The land

A **superflat** Overworld of Space Squid's own generator is copied as it is. The layers of its generator are read
from the chunks nobody built in (every layer one block): the ones most of them have, with the
biome at the top layer — the sections under y 0 keep Space Squid's default one. A block that needs
a block entity and was saved without one (Space Squid writes a chest's once it is opened) gets
the one the game makes with it.

A superflat world with settings of its own (`generatorOptions`: layers, biome, features, structures,
in the game's form) is made by the game's flat generator with them, as the others.

**Every other land** is generated again by the game: `WorldImportTerrain.java` opens the staged
world with the private worlds' server's own classes (26.4) — a server without network, players nor
ticks —, from the same seed and settings, asks it for each saved chunk whole, and puts in it every
block that differs from the browser's, quietly (no drop, no neighbour told; light, heightmaps and
points of interest follow). Space Squid's generator, a port of the game's with 26.3's data, gives the
same land: what differs is the player's doing, plus ores, trees and cave plants — the game itself
makes ~400 blocks of a chunk otherwise from one run to the next; the browser's chunks differed by
~1,000 of 98,304 from 26.3's, and by 1,200 to 5,700 in half of them from 26.4's, which places its ores and
clay elsewhere, up to 27,000 where it has its ice caves (packed ice and calcite in the place of the stone). So
every block is the one the browser showed — no ice cave under the land explored there, nor its biome, as in a
world of 26.3 the game upgrades —, but the 192 blocks newer than 1.21.4 its generator knows, which it
showed as another (`world-import-blocks.json`: leaf litter as air, cinnabar as stone): there the game's
own stays — but a plant the browser showed as air, where what bears it (the block under it, behind it
for a shelf mushroom) is the browser's: no litter floats over a hole nor lies on a house's floor. And the copy has what the browser could not give:

- the structures' records (`/locate`, the eyes of ender, a fortress' and a monument's mobs), their
  villagers, golems, shulkers, elytras, the animals of the land, trial spawners, vaults, pots;
- no tree cut at the edge of the explored land: the game made the chunks around as well.

The container of a structure keeps what the browser world has in it once it was opened there; one
never opened keeps the game's loot. A mob the game put where the player built is taken out.

**Land that is not the game's** is kept whole, without the game's structures and mobs (`/locate`
would lead to a village that is not there), its biomes with it where the dimension has them; the
land around it is the game's, with a hard border:

- a superflat world's *plain Nether* (Space Squid makes one of netherrack alone): known by its biome,
  the first of `prismarine-chunk`'s list (badlands), which the Nether does not have — the game's own
  biomes stay, with their mobs to come. Its empty *End* is known the same way: the game's island is
  there, the air is not the player's.
- a *worldgen data pack's* (Create World → More → Data Packs):
  nothing in the save says it, its land does. Two measures, which neither what a player builds nor the
  ores 26.4 moved reach (8 worlds made by Space Squid, 2026-12-16, against 26.4's land):

  | a chunk | the game's, 6 worlds (1,393 chunks) | Terralith 2.6.5's (393) |
  |---|---|---|
  | cells of 4 x 4 x 4 whose biome is not the game's, of 1,536 | 0 in 9 of 10, 90 at most | 16 at least, 1,206 in half |
  | blocks of the land's shape (ground, water, lava or nothing, whatever stone or ore, trees aside) | 1 to 163 in half, 1,041 at most | 5 to 22,523, 2,304 to 10,421 in half |
  | all blocks (the measure until 26.3: from 5,000 on) | 334 to 27,163 | 7,709 to 39,241 |

  Where most chunks of a batch (128 neighbours, 32 looked at) have 8 such cells or 3,000 such blocks, those
  that do are the pack's; a chunk alone is from 16,384 blocks of shape on — under it, it is a quarry or a castle
  on the game's land. Biomes newer than 1.21.4, which the browser names as another, do not count, nor
  does a world of one biome. Its biomes are kept block by block, drawn from the saved cells as
  the game draws them (26.4 keeps a biome for each block, the versions before one for 64). The pack
  itself is not copied: land not explored yet is the standard game's (Edit World says so), and a chest
  of the pack's structures never opened is empty, as it is in the browser, whose loot tables are the
  game's alone.

The End of a world whose dragon is dead (`flyingsquid-end.json`) has no crystal left and its first
gateway open, as the kill leaves it. The spawn, when the world never set one, is found by the game.

2,126 chunks take 90 s (9 s of validation, 5 s of the server's data, 36 ms a chunk with three
workers: the unit's four processors are shared with the worlds being played; 88 s with 26.3's server
the same day), 2.2 GB of memory at most.

### A world too large to send

Space Squid saves a chunk it just made with `LastUpdate` 0, until a block or a container of it
changes (since r18). When the archive passes 64 MiB the client leaves out the chunks so marked —
first those further than four chunks from any that was touched, then all of them —: the game makes
them again when the player comes there (`src/untouchedLand.ts`). A data pack's land and the plain
Nether, which the game would not make again, are never marked; the chunks a browser saved before
r18 neither: a world of more than some 10,000 of them is refused.

## What is checked

The owner's copy is the player of `level.dat`, under the reserved Minecraft name of the
signed-in account: inventory, armour, off hand, ender chest, position and dimension, bed, health,
hunger, effects, experience and statistics. The other files of `playerdata/` (an earlier name, the
guests of a world open to LAN) keep their own names when they convert; one that does not is
left out — the manager's log says so, the source archive keeps it.

Nothing is refused for its kind. Each stack, block state, block entity and creature goes through
Mojang's DataFixer and is read by the server's own code: it is refused only when the
game would drop or change it. The refusal names it: the answer is `422 { error:
"importUnsupported", reason, detail }` (`refusalReason` in `world-import.mjs`), the client
shows a text per reason (`worldImportRefusal.ts`). `413 importSize` is a world over the
limits below, `408 importUpload` an upload that stalled for 30 s or took over 10 minutes,
`504 importTimeout` a conversion over its 8 minutes.

The manager runs `world-import-materialize.mjs` and `WorldImportMaterialize.java` in a
bounded subprocess, after the worlds being played (`nice`). The server's DataFixer writes the
vanilla world, moves its regions into `dimensions/minecraft/overworld/region` and separates game
rules and generation settings into `data/minecraft`. The source archive and complete copy are
published together under the account, within its world count and storage quotas. Up to three
uploads are received at once; conversions run one at a time, in turn.

A copy that lasts more than 45 s is answered `202 { importing: true }` — a proxy on the way gives a
request up after 100 s — and goes on; the client asks `GET …/worlds/import` until its answer.

## Inspecting a source offline

`world-import.mjs` validates the current Space Squid 1.21.4 export: full Anvil chunks and
entity chunks at DataVersion 4189, in the three dimensions. Both inspection and diagnostic
staging run offline. The private importer applies the content checks described above.

```sh
node tools/minecraft/world-import.mjs browser-world.zip
node tools/minecraft/world-import.mjs browser-world.zip --stage /tmp/orthros-scratch/my-import/NEW-directory
```

Create the parent of the staging directory first. The tool validates the input, then creates
the new destination and writes these files.

- `original.zip` retains the exact archive bytes.
- `source/` retains every original file, including the player files and statistics.
- `converted-regions/region/` contains the separate region files after the targeted repair.
- `source-player.dat` contains the embedded player compound in its original tag types.
- `REVIEW_REQUIRED.json` records versions, file hashes, chunk positions, repairs and
  `playable: false`. Private-world registration is a separate step.

The accepted archive format is single-disk ZIP32 with STORE or DEFLATE records and
matching local and central headers. The validator checks recognized paths, record ranges,
CRC and expanded size. Limits are 64 MiB for the ZIP, 32 MiB for a single file, 192 MiB extracted,
4,096 entries, 2 MiB per NBT document, 2 GiB total decoded NBT (a Space Squid chunk is
38 KB on flat land, 150-190 KB elsewhere; one at a time) and 10,240 chunks. It also checks
NBT depth, exact termination, Anvil sector ownership, chunk positions and compression.

## Region repair

The current Anvil writer emits `isLightOn` with a zero type byte. NBT interprets that byte as
the end of the compound, leaving 72 bytes unread. The staging tool matches the exact suffix
from this writer, checks the prefix independently and restores the tag as `TAG_Byte(0)`.
It checks the resulting NBT again and repacks the repaired records. The region timestamps
and bytes of valid records are retained. The source copy keeps every original record.

A section loaded from its file whose palette then grows past 32 blocks was saved in one long too many
(411 for 410): the game refuses the chunk for it — the copy failed, and a world exported to the game lost it. `javaNbt`
drops the empty longs past those the palette asks; the client writes them right since its prismarine-chunk
patch of 2026-12-16 (`squid-check.mjs` checks it).

A section that had held more than 256 block states was saved, before client r19, as one block without a name
(`minecraft:`): its blocks are lost (more than 8 biomes: `minecraft:undefined`, its biomes are). Such a world is refused, `source-lost-section` (reason `lost`), with the section's centre
(`8 72 24`, and the dimension when it is not the Overworld). Played in r19 and visited there once, the world
has its land again and can be copied (docs/browser-ports.md, "Minecraft client r19").

## Strings

Since client r18 prismarine-nbt writes Java's modified UTF-8 itself, so new worlds need no
rewriting; worlds saved before wrote plain UTF-8, and one emoji in a world's or an item's name
made the game read nothing of the document. `javaNbt` writes the strings of `level.dat`, of the
players and of the chunks that are still plain again as Java does, and every reader here
(`readNbt`, `decodeModifiedUtf8`) accepts both encodings.

## Players, items and block entities

`WorldImportPlayerFix.java` converts a player, `WorldImportItems.java` the stacks, block
states and block entities, both with the installed server's classes and Java 25, up to its own data
version (26.4: 5136).

The player file carries DataVersion 1343, but only its envelope (its UUID, its attributes)
is that old. Its stacks, effects, respawn and ender chest are 1.21.4's (4189). The envelope
is upgraded alone from 1343 to 4189, then the whole player from 4189 to the server's: the fixer
itself moves the slots 100-103 and -106 from `Inventory` to `equipment`. Space Squid saved
the experience points alone until r16: the level and the bar are computed from them. UUID,
position, rotation, motion, health, hunger, XP and abilities are checked after it, every
stack, the equipment and the effects read by the game's codecs.

A stack saved as before 1.20.5 (`Count`, `tag`) goes through the game's componentization
from 3700, the last version of that format, so its names are not migrated twice; one with
`components` is 1.21.4's already. Renamed items and blocks (`chain`, `iron_chain` since
1.21.9) are the same ones. A count above the item's limit — Space Squid's `/give` has none — is
split: the rest goes to the free slots of the inventory or of the chest, what does not fit lies on
the ground beside it, never to despawn. An unknown item or component is refused.

A block entity gets the type its block has in the game (Space Squid names a white shulker
box's after the block), a furnace's `BurnTime` and `CookTime` the names 1.21.4 gives them,
and its leftover experience (`flyingsquidXp`) the recipes of its result (`RecipesUsed`; the server's
recipes read once). It
is then upgraded and loaded by the game: no problem reported, every stack there. One whose
block is gone is dropped, as the game does. Only the chunks with one to correct are written
again, still at 4189: the game upgrades the chunks as it loads them.

The creatures, the stacks on the ground and the experience orbs are in `entities/` beside each
dimension's `region/`, as the game keeps them: Space Squid writes them there since r18 (they were
in memory only, a world left lost them). Each is checked — a type the game has, a position in the
world, its stack read —, the files copied; the game adds them to its own mobs of the chunk. One in the file of a
chunk it has just left (a page closed while Space Squid was saving, before r18's `entityStore.js`
took them all at once) is copied too: the game puts an entity by its position.

Since r22 those entities have the **minecarts**, with what they hold, and Space Squid puts a mineshaft's chest
minecarts in its world itself, once, marking the record of their chunk (`flyingsquidGenerated`, even when the record is empty). The
game makes the same ones with the land: in a marked chunk they are taken out (`WorldImportTerrain.java`
`withoutCarts`), so that each is there once, where the browser world has it, or not at all when it was
broken there. The land left out of a large archive is made at once where such a record is. A chunk without
the mark (explored before r22, when no such cart was there) gets the game's.

Since r24 Space Squid gives its new land its **animals** too, the game's own (`docs/browser-ports.md`, "Single player: the animals born
with the land"), and marks the record 2. Those chunks are asked of the game with its rule `spawn_mobs` off (`loadLand`; the
rule is the world's own again after): each animal is there once, where it had walked to, or not at all when it was killed. A chunk
marked 1, or not marked, gets the game's animals as before. A client before r24 that saves such a world writes its marks back as 1:
the animals say it too (`flyingsquidBorn`: the chunk each was born with and how many were; the game drops it as it reads them),
and the chunks they name are asked for without a herd, wherever they are now. A chunk marked so again whose animals are all dead gets the game's.

What it costs: a chunk with a record is made even when the archive left it out, about 0.18 s each, far apart as they are (190 of them over 64 x 64 chunks: 50 s for 16.5, with
4 processors). One chunk in 23 has a herd, so the client leaves out with the land the records with nothing but animals as they were born
(`flyingsquidAsBorn`, `src/untouchedLand.ts`), each herd whole and all of it on land left out: the game makes them with it. What is left — a
mineshaft's chunk, a herd somebody hurt, tamed or thinned — comes on top of the 36 ms of each chunk kept, within the 8 minutes: some 1,400 of them beside 6,000 chunks kept would end in `importTimeout`.

What the player was on (`RootVehicle`, since r22) is 1.21.4's and checked as the other entities; they are on it when they join. One saved more than 8
blocks from them was left long ago (the clients before r22 kept it at every save): it is put where it was, in the Overworld.

## Game rules

Those of `level.dat`, by the game's own `GameRuleRegistryFix`; each must be there after it, with a value the server reads, else
the copy is refused (`source-rules`). Not counted: the ones that fix takes away (`spawnChunkRadius`,
`entitiesWithPassengersCanUsePortals`, `gameLoopFunction`) and the fire's, of which it makes one —
`doFireTick` and `allowFireTicksAwayFromPlayer`, which `fireSpreadRadiusAroundPlayer` stands for when
Space Squid has saved it.

`world-import-blocks.json` is made by `world-import-blocks.mjs` from the client's `minecraft-data` and the substitutions of Space
Squid's generator (`worldGenerations/noise.js` `mapState`): for each block of the generator's version (26.3) that 1.21.4
lacks, the one put in its place; the biomes 1.21.4 lacks, and those the generator's version lacks; and the server the copies are made for (`target`, from
`lock.json` `server`): with another one installed, the manager offers no copy. The 25 blocks 26.4 adds are not in it: no
browser world ever showed one as another.

To convert a player alone, from the project root (a new output file, created exclusively):

```sh
server_dir="$PWD/data/engines/minecraft-server-26.4" scratch_dir=/tmp/orthros-scratch/import-player
classpath=$(jq -r --arg dir "$server_dir" '.classpath | map($dir + "/" + .) | join(":")' "$server_dir/release.json")
mkdir -p "$scratch_dir"
java=/usr/lib/jvm/java-25-openjdk-amd64/bin/java
nice -n 15 $java -Xmx256m -m jdk.compiler/com.sun.tools.javac.Main -cp "$classpath" -d "$scratch_dir" tools/minecraft/WorldImport*.java
nice -n 15 timeout 70 $java -Xmx1500m -cp "$scratch_dir:$classpath" WorldImportPlayerFix SOURCE/source-player.dat NEW-player.dat
```

## Validation

Run `node --test tests/minecraft-world-import*.test.js`. The conversion by the real server's
code — a player with armour, an off hand, worn and enchanted tools, experience, a furnace, a
shulker box, a sign written on both sides, dyed, glowing and waxed, a lectern with a signed book,
a banner's patterns, a cow; then a forest dug and floored, a chest of the plain Nether with too large
stacks; every rule Space Squid saves, the cart a player is on and one left behind, a mineshaft's carts moved, broken, never seen and in land left out, a herd had by the browser world, one it never had and one r23 forgot — runs at full depth only (25-70 s), where the server is installed or `ORTHROS_MC_SERVER_DIR` names it:

```sh
ORTHROS_TEST_FULL=1 node --test tests/minecraft-world-import-materialize.test.js
```

What Space Squid writes is checked by `squid-check.mjs` (a stack's components and the level
kept by a save, in the inventory and in a chest; the creatures; `LastUpdate`; since r21 signs,
books, a lectern and block entities, and a stack of each kind of component patch) and by
`item-components.mjs`: every data component 1.21.4 saves, and the block entities placed from a
stack, against Mojang's 1.21.4 server's own codecs. Since r21 Space Squid saves every component
in the game's form, so nothing of a stack is refused for that; a browser world with signs of
every kind, books, a lectern, banners, a jukebox's disc, a chiseled bookshelf, a decorated pot
and a stack of each kind of component patch was copied for the 26.4 server whole.

The real export fixture used
`squid-check.mjs` and the client's `addFolderToZip`/JSZip exporter. It contained four
regions, 625 chunks and seven player inventory stacks.

On a scratch 26.3 server, a fresh flat world opened one repaired region. The chest at
`2 5 0` still held ten dirt after save and restart. The browser joined as the fixture's
offline player at `0 5 0` and received all seven inventory stacks. The server generated
the scratch world's own world-generation settings.

An authenticated API test rejected a truncated ZIP, copied the original 625-chunk export
into its owner's private list in about 11 seconds and returned 404 when a different
account attempted to play it. The private copy retained the source archive byte for byte.

On 2026-12-15 the client copied a world named `Monde 🎮` with all of the above to a scratch
manager, then joined it: the equipment, the enchanted sword, level 30, the ender chest, the
bed and the effect read by the server's console, the furnace still burning with its
experience, the chunks at 1600 1600 generated as plains. A stack of 17 snowballs was refused
by its French name.

On 2026-12-16 the importer moved to the 26.4 server. Worlds made by Space Squid in Node, copied, then every
saved chunk compared with the copy: default (seeds 12345, 4242, 777: 215, 220 and 2,025 chunks; around ice caves, 326;
around a dappled forest, 292), large biomes (184), amplified (156), a dappled forest as a single biome (134), with their
Nether and End: no block lost, the structures' records there. Two made with Terralith (393 chunks): every block and
biome kept, no structure record nor mob of the game's. The others of wave 5b again: litter over dug and floored ground,
shelf mushrooms without their log, a superflat world's plain Nether (2,592 pearls in its chests, 5,184 beside them), 100 cows of which 36
in a neighbour's file, the End of a dead dragon (no crystal, a gateway), a portal found by `/locate poi` — read by the real
26.4 server.
