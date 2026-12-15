# Importing a browser world

On a named Orthros account, open **Singleplayer → In this browser**, select a superflat
world, then choose **Edit → Copy to Orthros**. The private copy opens with Minecraft 26.3.
The browser's copy stays playable in the local tab. The client deflates the archive (2.5 MB
of a flat world are 200 KB); uploads are limited to 32 MiB and the exact uploaded archive
remains in the private copy's storage as `browser-source.zip`.

The importer takes Space Squid 1.21.4 superflat Overworld saves (the other terrains, the
Nether and the End, and creatures are not converted yet). A world made since r18 says its own
superflat settings (level.dat's `generatorOptions`: layers, biome, features, lakes, structure
sets): the copy goes on with them. For an older one it verifies the flat layers from
terrain that has not been edited, reads the biome there, at the grass — the sections under
y 0 keep Space Squid's default biome —, and uses the save's seed, game mode, difficulty,
rules, time, weather and spawn. Edited chunks are copied as they are, with their block
entities: chests, barrels, furnaces, shulker boxes, signs and the others.

The owner's copy is the player of `level.dat`, under the reserved Minecraft name of the
signed-in account: inventory, armour, off hand, ender chest, position, bed, health, hunger,
effects, experience and statistics. The other files of `playerdata/` (an earlier name, the
guests of a world open to LAN) keep their own names when they convert; one that does not is
left out, the source archive keeps it.

Nothing is refused for its kind. Each stack, block state and block entity goes through
Mojang's DataFixer and is read by the 26.3 server's own code: it is refused only when the
game would drop or change it. The refusal names it: the answer is `422 { error:
"importUnsupported", reason, detail }` (`refusalReason` in `world-import.mjs`), the client
shows a text per reason (`worldImportRefusal.ts`). `413 importSize` is a world over the
limits below, `408 importUpload` an upload that stalled for 30 s or took over 10 minutes,
`504 importTimeout` a conversion over its 90 s.

The manager runs `world-import-materialize.mjs` and `WorldImportMaterialize.java` in a
bounded subprocess. Mojang's 26.3 DataFixer writes the vanilla world, moves its regions
into `dimensions/minecraft/overworld/region` and separates game rules and generation
settings into `data/minecraft`. The source archive and complete copy are published
together under the account, within its world count and storage quotas. Up to three uploads
are received at once; conversions run one at a time, in turn. A world of 7,921 chunks takes
21 s, the 625 of the test export 11 s.

## Inspecting a source offline

`world-import.mjs` validates the current Space Squid 1.21.4 Overworld export. It accepts full
Anvil chunks at DataVersion 4189 and worlds using the normal, noise or flat generator.
Both inspection and diagnostic staging run offline. The private importer applies the
additional superflat and content checks described above.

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
CRC and expanded size. Limits are 32 MiB for the ZIP or a single file, 128 MiB extracted,
4,096 entries, 2 MiB per NBT document, 448 MiB total decoded NBT (a Space Squid chunk is
38 KB) and 8,192 chunks. It also checks
NBT depth, exact termination, Anvil sector ownership, chunk positions and compression.
Dimension entries are limited to the empty directories the current exporter creates.

## Region repair

The current Anvil writer emits `isLightOn` with a zero type byte. NBT interprets that byte as
the end of the compound, leaving 72 bytes unread. The staging tool matches the exact suffix
from this writer, checks the prefix independently and restores the tag as `TAG_Byte(0)`.
It checks the resulting NBT again and repacks the repaired records. The region timestamps
and bytes of valid records are retained. The source copy keeps every original record.

## Strings

prismarine-nbt writes plain UTF-8, Java reads its modified UTF-8: one emoji in a world's or
an item's name and the game reads nothing of the document. `javaNbt` writes the strings of
`level.dat`, of the players and of the chunks again as Java does.

## Players, items and block entities

`WorldImportPlayerFix.java` converts a player, `WorldImportItems.java` the stacks, block
states and block entities, both with the installed 26.3 server's classes and Java 25.

The player file carries DataVersion 1343, but only its envelope (its UUID, its attributes)
is that old. Its stacks, effects, respawn and ender chest are 1.21.4's (4189). The envelope
is upgraded alone from 1343 to 4189, then the whole player from 4189 to 5023: the fixer
itself moves the slots 100-103 and -106 from `Inventory` to `equipment`. Space Squid saved
the experience points alone until r16: the level and the bar are computed from them. UUID,
position, rotation, motion, health, hunger, XP and abilities are checked after it, every
stack, the equipment and the effects read by the game's codecs.

A stack saved as before 1.20.5 (`Count`, `tag`) goes through the game's componentization
from 3700, the last version of that format, so its names are not migrated twice; one with
`components` is 1.21.4's already. Renamed items and blocks (`chain`, `iron_chain` since
1.21.9) are the same ones. A count above the item's limit, an unknown item or component is
refused.

A block entity gets the type its block has in the game (Space Squid names a white shulker
box's after the block), a furnace's `BurnTime` and `CookTime` the names 1.21.4 gives them,
and its leftover experience (`flyingsquidXp`) the recipes of its result (`RecipesUsed`). It
is then upgraded and loaded by the game: no problem reported, every stack there. One whose
block is gone is dropped, as the game does. Only the chunks with one to correct are written
again, still at 4189: the game upgrades the chunks as it loads them.

To convert a player alone, from the project root (a new output file, created exclusively):

```sh
server_dir="$PWD/data/engines/minecraft-server-26.3" scratch_dir=/tmp/orthros-scratch/import-player
classpath=$(jq -r --arg dir "$server_dir" '.classpath | map($dir + "/" + .) | join(":")' "$server_dir/release.json")
mkdir -p "$scratch_dir"
java=/usr/lib/jvm/java-25-openjdk-amd64/bin/java
nice -n 15 $java -Xmx256m -m jdk.compiler/com.sun.tools.javac.Main -cp "$classpath" -d "$scratch_dir" tools/minecraft/WorldImport*.java
nice -n 15 timeout 70 $java -Xmx1500m -cp "$scratch_dir:$classpath" WorldImportPlayerFix SOURCE/source-player.dat NEW-player.dat
```

## Validation

Run `node --test tests/minecraft-world-import*.test.js`. The conversion by the real server's
code — a player with armour, an off hand, worn and enchanted tools, experience, a furnace, a
shulker box — runs at full depth only (two JVMs, 20 s), where the server is installed or
`ORTHROS_MC_SERVER_DIR` names it:

```sh
ORTHROS_TEST_FULL=1 node --test tests/minecraft-world-import-materialize.test.js
```

What Space Squid writes is checked by `squid-check.mjs` (a stack's components and the level
kept by a save, in the inventory and in a chest).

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
