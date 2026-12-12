# Preparing a browser world for import

`world-import.mjs` validates the current Space Squid 1.21.4 Overworld export. It accepts full
Anvil chunks at DataVersion 4189 and worlds using the normal, noise or flat generator.
Both inspection and staging run offline. Opening the world on the private server requires
the remaining conversions and checks below.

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
DataVersion 4189. The converter starts from the player version and stamps the target 5023
after checking UUID, position, rotation, motion, health, food, XP, abilities and stack IDs,
counts and slots. It handles the seven plain stack types exercised by the fixture:
stone, stick, crafting table, cobblestone, oak planks, undamaged diamond pickaxe and emerald.
It requires an Overworld player with empty effects, ender inventory and saved recipes.
The output uses exclusive creation, with cleanup of an incomplete file on write failure.

## Validation and activation

Run `node --test tests/minecraft-world-import.test.js`. The real export fixture used
`squid-check.mjs` and the client's `addFolderToZip`/JSZip exporter. It contained four
regions, 625 chunks and seven player inventory stacks.

On a scratch 26.3 server, a fresh flat world opened one repaired region. The chest at
`2 5 0` still held ten dirt after save and restart. The browser joined as the fixture's
offline player at `0 5 0` and received all seven inventory stacks. The server generated
the scratch world's own world-generation settings.

Activation requires complete vanilla world-generation settings, spawn and rules, support for
more player and block-entity items, authenticated ownership, upload and disk quotas, and a
vanilla upgrade and reload check that verifies blocks, chest contents, inventory and player
position.
