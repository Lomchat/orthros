# Browser-world import: offline preparation, not enabled for players

`world-import.mjs` accepts a deliberately narrow subset of the existing client ZIP export:
1.21.4, Overworld region files, normal/default/noise or flat source generation, full chunks
with the provider's explicit `DataVersion: 4189`. It never invents a chunk version, starts a
server, registers a world or changes an existing world. No HTTP route or client UI uses it.

```sh
node tools/minecraft/world-import.mjs browser-world.zip
node tools/minecraft/world-import.mjs browser-world.zip --stage /tmp/orthros-scratch/my-import/NEW-directory
```

The parent of the staging directory must already exist. The destination must be new.
Validation finishes before any write. The original input is untouched. Staging contains:

- `original.zip`: the exact original bytes, with a SHA-256 in the report;
- `source/`: all original files unchanged, including player files and statistics;
- `converted-regions/region/`: separate Anvil files, with only the exact known malformed
  `isLightOn` tag repaired; no source palette, section or block-entity data is altered;
- `source-player.dat`: the embedded `level.dat` player compound extracted without changing
  its tags or their types. **This is not yet a vanilla-ready player**;
- `REVIEW_REQUIRED.json`: versions, file hashes, every chunk's coordinates/hashes, repairs,
  explicit `playable: false`, and the remaining activation requirements.

There is no `world/` or `orthros-world.json`, so the existing manager cannot discover or
start this preparation. A failed stage is removed where the filesystem permits it; an
incomplete staging directory must never be treated as an import.

## Bounds and rejected input

ZIP32 STORE/DEFLATE only; no encryption, descriptors, ZIP64, links, duplicate names,
extra records, unknown files, path traversal, backslashes, local/central header disagreements, overlapping
records or hidden local data. CRC and actual expanded size are checked. Limits: 32 MiB ZIP,
128 MiB extracted, 32 MiB/file, 4096 entries, 2 MiB/NBT document, 64 MiB total decoded NBT,
8192 chunks. NBT depth/nodes/list counts and exact termination are checked. Anvil sector
ownership, chunk positions, source version and compression are checked before staging.

Only empty dimension directory records from the current exporter are accepted; dimension
files and extra worlds are refused. The current recursive export function duplicates its
prefix for deeper folders (for example `DIM-1/DIM-1/region/`). No repair of dimension paths
is guessed here. The original ZIP retains even these empty directories.

## A real chunk defect, not a guessed format conversion

The installed `prismarine-provider-anvil` 1.18 writer calls `nbt.bool(false)` for `isLightOn`.
The current encoder writes a zero type byte, its name with no value, and three empty lists.
That prematurely terminates the root compound and leaves 72 bytes. The browser's permissive
reader ignores them; a strict NBT document reader rejects the record.

The repair accepts **only** that exact suffix after a separately valid complete root
compound: `isLightOn`, then the empty `block_ticks`, `PostProcessing`, `fluid_ticks` lists
and the final terminator. It restores `isLightOn` as `TAG_Byte(0)`. Unknown trailing data is
refused. Changed records are recompressed and repacked into separate regions; timestamps
and unchanged compressed records are retained. The corrected file is checked again by the
same strict reader. The original regions remain byte-identical in `source/` and the ZIP.

## Proved player conversion subset

`WorldImportPlayerFix.java` is an explicit offline bridge to Mojang's pinned 26.3 DataFixer.
It is not a new JVM runtime or a service. Run it with the installed server's `release.json`
classpath and Java 25, in a scratch directory, with a bounded heap and a timeout:

```sh
# CP = every release.json classpath entry resolved against minecraft-server-26.3
nice -n 15 timeout 70 java -Xmx1500m -cp "$CP" tools/minecraft/WorldImportPlayerFix.java \
  SOURCE/source-player.dat NEW-player.dat
```

The bridge requires source player `DataVersion: 1343`, Overworld, no effects, no ender
inventory or saved recipes, and only the plain stacks verified in the real fixture:
stone, stick, crafting table, cobblestone, oak planks, undamaged diamond pickaxe, emerald.
Unknown components, item NBT or slots are refused. It uses `DataFixTypes.PLAYER` from 1343
to the pinned target 5023, verifies UUID, position/rotation/motion, health, food, XP,
abilities, stack IDs/counts/slots, then explicitly stamps the target DataVersion (the
DataFixer API does not stamp it itself). The source is checked unchanged. Output uses
CREATE_NEW; it cannot overwrite an existing player or change account ownership. If writing fails after opening its new output, only that invocation’s incomplete output is removed so it can be retried.

This source is hybrid: level/chunks say 1.21.4/4189, but the saved player says 1343 and
still uses legacy `Count` and `Attributes`. Feeding the whole player to the fixer as 4189
leaves these fields unchanged. Merely copying or stamping the player would be wrong.
Components never written into the original save cannot be reconstructed by this bridge.

## Still required before activation

- Complete vanilla `level.dat` world-generation settings, seed, game rules, spawn and
  source-generation handling (including the visible seam for non-vanilla generation).
- A broader proved player/item conversion and explicit authenticated owner/UUID binding.
- Separate block-entity item conversion: chunk version 4189 must not be used to guess the
  version of legacy inventory stacks inside a chest.
- Quotas including originals and staging, serialized upload/admission, cancellation and
  crash recovery, authenticated manager/server routes and client export/import UI.
- A real vanilla upgrade/load/save/reload test proving placed blocks, chest contents,
  inventory and position, before any source copy can be offered for deletion. This tool
  never deletes that copy.

Critical tests: `node --test tests/minecraft-world-import.test.js`. The real saved fixture
was made with Orthros' existing `squid-check.mjs`, then zipped by the client's actual
`addFolderToZip`/JSZip implementation: 4 regions, 625 chunks, 7 saved player stacks.
