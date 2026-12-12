# Importing a browser world

On a named Orthros account, open **Singleplayer → In this browser**, select a supported
world, then choose **Edit → Copy to Orthros**. The private copy opens with Minecraft 26.3.
The browser's copy stays playable in the local tab. Uploads are limited to 32 MiB and the
exact uploaded archive remains in the private copy's storage as `browser-source.zip`.

The importer accepts a subset of Space Squid 1.21.4 superflat Overworld saves. It verifies
the default flat layer layout from terrain that has not been edited and uses the save's
seed, biome, game mode, difficulty, rules and spawn. It copies edited chunks, the supported
single-player inventory, position, health, experience and statistics to the reserved
Minecraft name of the signed-in account. Supported block entities are ordinary chests
with plain vanilla stacks validated against the official item registry and stack limits. Enchanted or damaged items, extra players, visited
dimensions, custom terrain and other entity data require their own conversion. The import
refuses unsupported data before publishing a world.

The manager runs `world-import-materialize.mjs` and `WorldImportMaterialize.java` in a
bounded subprocess. Mojang's 26.3 DataFixer writes the vanilla world, moves its regions
into `dimensions/minecraft/overworld/region` and separates game rules and generation
settings into `data/minecraft`. The source archive and complete copy are published
together under the account, within its world count and storage quotas.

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
4,096 entries, 2 MiB per NBT document, 64 MiB total decoded NBT and 8,192 chunks. It also checks
NBT depth, exact termination, Anvil sector ownership, chunk positions and compression.
Dimension entries are limited to the empty directories the current exporter creates.

## Region repair

The current Anvil writer emits `isLightOn` with a zero type byte. NBT interprets that byte as
the end of the compound, leaving 72 bytes unread. The staging tool matches the exact suffix
from this writer, checks the prefix independently and restores the tag as `TAG_Byte(0)`.
It checks the resulting NBT again and repacks the repaired records. The region timestamps
and bytes of valid records are retained. The source copy keeps every original record.

## Player conversion

`WorldImportPlayerFix.java` uses the official 26.3 DataFixer with the installed server's
classpath and Java 25. Run it from the Orthros project root, pointing it at the staged
player data and a new output file.

```sh
server_dir="$PWD/data/engines/minecraft-server-26.3"
classpath=$(jq -r --arg dir "$server_dir" '.classpath | map($dir + "/" + .) | join(":")' "$server_dir/release.json")
nice -n 15 timeout 70 /usr/lib/jvm/java-25-openjdk-amd64/bin/java -Xmx1500m -cp "$classpath" \
  tools/minecraft/WorldImportPlayerFix.java SOURCE/source-player.dat NEW-player.dat
```

The player export carries DataVersion 1343 and legacy item counts. Its chunk data carries
DataVersion 4189. Squid writes modern 1.21.4 item identifiers even inside the legacy
player structure. The converter removes the inventory before fixing the player from
1343, upgrades plain item stacks separately from 4189 with the official ITEM_STACK
DataFixer, then stamps target 5023. This avoids applying pre-flattening item renames to
modern names. It checks UUID, position, rotation, motion, health, food, XP, abilities,
stack identifiers, counts and slots after conversion.

Both player and chest stacks use the official 26.3 ITEM registry, vanilla feature flags
and default maximum stack size. Identifiers must remain stable through migration;
renamed or unknown identifiers are refused in this subset. 26.3's DATA_COMPONENT_INITIALIZERS are applied against
VanillaRegistries.createWorldLookup before reading defaults. The converted stack must
retain its exact identifier/count, add no nonempty component patch and decode through
the official ItemStack codec. Source components and custom tags remain unsupported;
only the player's legacy Damage=0 tag on a damageable item is accepted. Nonzero damage
is refused rather than discarded. Chest chunks stay byte-identical before vanilla load;
every distinct plain chest stack is checked through the same item upgrader.

The offline JVM fixture covers oak log, iron ingot, bread, torch, cooked beef, water bucket,
snowball, iron pickaxe, shield and netherite ingot. It checks limits 1/16/64, unknown/air
identifiers, damaged and customized stacks, and source immutability. Run it explicitly
against the installed server classpath after the memory/disk checks (the regular fast
Node suite does not require Java):

```sh
scratch_dir=/tmp/orthros-scratch/import-stacks-check
mkdir -p "$scratch_dir"
nice -n 15 timeout 30 /usr/lib/jvm/java-25-openjdk-amd64/bin/java -Xmx256m -XX:ActiveProcessorCount=2 \
  -m jdk.compiler/com.sun.tools.javac.Main -cp "$classpath" -d "$scratch_dir" \
  tools/minecraft/WorldImportPlayerFix.java tests/fixtures/WorldImportStacksCheck.java
nice -n 15 timeout 60 /usr/lib/jvm/java-25-openjdk-amd64/bin/java -Xmx1500m -XX:ActiveProcessorCount=2 \
  -cp "$scratch_dir:$classpath" WorldImportStacksCheck
```

It requires an Overworld player with empty effects, ender inventory and saved recipes.
The output uses exclusive creation, with cleanup of an incomplete file on write failure.

## Validation

Run `node --test tests/minecraft-world-import.test.js`. The real export fixture used
`squid-check.mjs` and the client's `addFolderToZip`/JSZip exporter. It contained four
regions, 625 chunks and seven player inventory stacks.

On a scratch 26.3 server, a fresh flat world opened one repaired region. The chest at
`2 5 0` still held ten dirt after save and restart. The browser joined as the fixture's
offline player at `0 5 0` and received all seven inventory stacks. The server generated
the scratch world's own world-generation settings.

An authenticated API test rejected a truncated ZIP, copied the original 625-chunk export
into its owner's private list in about 11 seconds and returned 404 when a different
account attempted to play it. The private copy retained the source archive byte for byte.
