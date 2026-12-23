// Offline companion to world-import-materialize.mjs: use Mojang's NBT writer and file-layout upgrader, not a
// hand-written approximation of the game's split world storage (since 26.1). Only the manager's new staging world is writable.
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;
import net.minecraft.SharedConstants;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.nbt.*;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.flag.FeatureFlags;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.util.datafix.DataFixers;
import net.minecraft.util.worldupdate.UpgradeProgress;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.chunk.storage.RegionFile;
import net.minecraft.world.level.chunk.storage.RegionStorageInfo;
import net.minecraft.world.level.storage.LevelStorageSource;

class WorldImportMaterialize {
  /** (the game sends System.out to its log once it is started) */
  static final java.io.PrintStream OUT = System.out;
  static CompoundTag comp(String name, String value) { CompoundTag t = new CompoundTag(); t.putString(name, value); return t; }
  static ListTag strings(String... values) { ListTag l = new ListTag(); for(String v : values) l.add(StringTag.valueOf(v)); return l; }
  static CompoundTag dimension(String type, CompoundTag generator) {
    CompoundTag d = comp("type", type); d.put("generator", generator); return d;
  }
  static CompoundTag noise(String settings, String biomeType, String preset) {
    CompoundTag g = comp("type", "minecraft:noise"); g.putString("settings", settings);
    CompoundTag b = comp("type", biomeType); if (preset != null) b.putString("preset", preset); g.put("biome_source", b); return g;
  }
  /** The overworld's generator of the world's type, as the game's world presets have it (WorldPresets): `terrain` its name there. */
  static CompoundTag overworld(JsonObject config) {
    java.util.function.BiConsumer<ResourceKey<? extends net.minecraft.core.Registry<?>>, String> known = (registry, id) -> WorldImportItems.need(WorldImportItems.known(registry, id), "source-custom-generation", id);
    String terrain = config.get("terrain").getAsString();
    if (terrain.equals("flat")) {
      JsonObject made = config.getAsJsonObject("flat"); ListTag layers = new ListTag();
      CompoundTag flat = comp("biome", made.get("biome").getAsString()); flat.putBoolean("lakes", made.get("lakes").getAsBoolean()); flat.putBoolean("features", made.get("features").getAsBoolean());
      if (made.has("structures")) { // (none said: every structure set, as the game reads it; one with a #: a tag)
        List<String> sets = new ArrayList<>(); for (JsonElement set : made.getAsJsonArray("structures")) sets.add(set.getAsString());
        for (String set : sets) if (!set.startsWith("#")) known.accept(Registries.STRUCTURE_SET, set);
        if (sets.size() == 1 && sets.get(0).startsWith("#")) flat.putString("structure_overrides", sets.get(0)); else flat.put("structure_overrides", strings(sets.toArray(String[]::new)));
      }
      known.accept(Registries.BIOME, made.get("biome").getAsString());
      for (JsonElement layer : made.getAsJsonArray("layers")) {
        known.accept(Registries.BLOCK, layer.getAsJsonArray().get(1).getAsString());
        CompoundTag l = comp("block", layer.getAsJsonArray().get(1).getAsString()); l.putInt("height", layer.getAsJsonArray().get(0).getAsInt()); layers.add(l);
      }
      flat.put("layers", layers); CompoundTag generator = comp("type", "minecraft:flat"); generator.put("settings", flat);
      return generator;
    }
    String settings = Set.of("amplified", "large_biomes").contains(terrain) ? "minecraft:" + terrain : "minecraft:overworld";
    CompoundTag generator = noise(settings, "minecraft:multi_noise", "minecraft:overworld");
    if (terrain.equals("single_biome_surface")) { known.accept(Registries.BIOME, config.get("biome").getAsString()); CompoundTag one = comp("type", "minecraft:fixed"); one.putString("biome", config.get("biome").getAsString()); generator.put("biome_source", one); }
    return generator;
  }
  public static void main(String[] args) {
    try { convert(args); System.exit(0); }
    catch (WorldImportItems.Refused refused) { OUT.println("REFUSED " + refused.code + " " + refused.detail.replaceAll("\\p{C}", " ")); System.exit(3); }
    catch (Throwable failure) { failure.printStackTrace(); System.exit(1); }
  }
  static CompoundTag readNbt(Path file) throws Exception { return NbtIo.readCompressed(file, NbtAccounter.create(2 * 1024 * 1024)); }
  /** A player's file under `uuid` in the world's 1.21.4 folders (the file fixer moves them to the server's version's). */
  static void player(Path source, UUID uuid, Path world) throws Exception {
    CompoundTag saved = readNbt(source); List<CompoundTag> loose = new ArrayList<>();
    leftVehicle(saved, world);
    CompoundTag player = WorldImportPlayerFix.convertPlayer(saved, loose);
    player.putIntArray("UUID", WorldImportItems.uuid(uuid));
    ListTag at = saved.getListOrEmpty("Pos");
    drop(world, WorldImportPlayerFix.dimension(saved), loose.stream().map(stack -> new WorldImportItems.Loose(at.getDoubleOr(0, 0), at.getDoubleOr(1, 0), at.getDoubleOr(2, 0), stack).entity()).toList());
    Files.createDirectories(world.resolve("playerdata"));
    NbtIo.writeCompressed(player, world.resolve("playerdata").resolve(uuid + ".dat"));
  }
  /** How far from its rider a vehicle is saved, at most (Space Squid's modules/vehicles.js RIDER_REACH). */
  static final double RIDER_REACH = 8;
  /** What a player was saved on (RootVehicle), proved as the other entities are. One they left long ago — a client before r22
   * kept it at every save — would take them back to it: it stands where it was left, in the Overworld when nothing says where. */
  static void leftVehicle(CompoundTag player, Path world) throws Exception {
    CompoundTag vehicle = player.getCompoundOrEmpty("RootVehicle").getCompoundOrEmpty("Entity"), alone = new CompoundTag();
    if (vehicle.isEmpty()) { player.remove("RootVehicle"); return; }
    ListTag one = new ListTag(), from = vehicle.getListOrEmpty("Pos"), to = player.getListOrEmpty("Pos"); one.add(vehicle); alone.put("Entities", one); WorldImportItems.entities(alone);
    double far = 0; for (int i = 0; i < 3; i++) far += Math.pow(from.getDoubleOr(i, 0) - to.getDoubleOr(i, 0), 2);
    if (far <= RIDER_REACH * RIDER_REACH) return;
    player.remove("RootVehicle"); drop(world, "overworld", List.of(vehicle));
  }
  /** A 1.21.4 save's folder of each dimension. */
  static final Map<String, String> FOLDERS = Map.of("overworld", "", "the_nether", "DIM-1", "the_end", "DIM1");
  interface Change { boolean of(CompoundTag chunk); }
  /** The region files of `folder`, each of `chunks` (null: all there are) read, given to `change` and written again when it says so. */
  static void rewrite(Path folder, String dimension, List<ChunkPos> chunks, Change change) throws Exception {
    if (!Files.isDirectory(folder)) return;
    var info = new RegionStorageInfo("import", ResourceKey.create(Registries.DIMENSION, Identifier.withDefaultNamespace(dimension)), "chunk");
    try (var files = Files.newDirectoryStream(folder, "r.*.mca")) {
      for (Path file : files) {
        String[] name = file.getFileName().toString().split("\\."); int rx = Integer.parseInt(name[1]), rz = Integer.parseInt(name[2]);
        List<ChunkPos> here = new ArrayList<>();
        if (chunks == null) for (int i = 0; i < 1024; i++) here.add(new ChunkPos(rx * 32 + (i & 31), rz * 32 + (i >> 5)));
        else for (ChunkPos pos : chunks) if (pos.getRegionX() == rx && pos.getRegionZ() == rz) here.add(pos);
        try (RegionFile region = new RegionFile(info, file, folder, false)) {
          for (ChunkPos pos : here) {
            if (!region.hasChunk(pos)) continue;
            CompoundTag chunk;
            try (var in = region.getChunkDataInputStream(pos)) { chunk = NbtIo.read(in, NbtAccounter.create(16 * 1024 * 1024)); }
            if (change.of(chunk)) try (var out = region.getChunkDataOutputStream(pos)) { NbtIo.write(chunk, out); }
          }
        }
      }
    }
  }
  /** Entities (stacks on the ground, a vehicle) put in a dimension, in its chunks' records (still 1.21.4's). */
  static void drop(Path world, String dimension, List<CompoundTag> entities) throws Exception {
    if (entities.isEmpty()) return;
    Path folder = world.resolve(FOLDERS.get(dimension)).resolve("entities"); Files.createDirectories(folder);
    var info = new RegionStorageInfo("import", ResourceKey.create(Registries.DIMENSION, Identifier.withDefaultNamespace(dimension)), "entities");
    for (CompoundTag entity : entities) {
      ListTag at = entity.getListOrEmpty("Pos"); ChunkPos pos = new ChunkPos((int)Math.floor(at.getDoubleOr(0, 0) / 16), (int)Math.floor(at.getDoubleOr(2, 0) / 16));
      try (RegionFile region = new RegionFile(info, folder.resolve("r." + pos.getRegionX() + "." + pos.getRegionZ() + ".mca"), folder, false)) {
        CompoundTag chunk = new CompoundTag();
        if (region.hasChunk(pos)) try (var in = region.getChunkDataInputStream(pos)) { chunk = NbtIo.read(in, NbtAccounter.create(16 * 1024 * 1024)); }
        else { chunk.putInt("DataVersion", WorldImportItems.SOURCE); chunk.putIntArray("Position", new int[]{ pos.x(), pos.z() }); }
        ListTag there = chunk.getListOrEmpty("Entities"); there.add(entity); chunk.put("Entities", there);
        try (var out = region.getChunkDataOutputStream(pos)) { NbtIo.write(chunk, out); }
      }
    }
  }
  /** The rules of a level.dat without those the game's GameRuleRegistryFix takes away, so that each one left must be there
   * after it: how many. The fire's two are one with fireSpreadRadiusAroundPlayer, which Space Squid saves beside doFireTick
   * (what 1.21.4 reads) and which stands for both when it is there. */
  static int rules(CompoundTag saved) {
    if (!saved.contains("fireSpreadRadiusAroundPlayer") && (saved.contains("doFireTick") || saved.contains("allowFireTicksAwayFromPlayer")))
      saved.putString("fireSpreadRadiusAroundPlayer", !saved.getStringOr("doFireTick", "true").equals("true") ? "0" : saved.getStringOr("allowFireTicksAwayFromPlayer", "false").equals("true") ? "-1" : "128");
    for (String gone : List.of("doFireTick", "allowFireTicksAwayFromPlayer", "spawnChunkRadius", "entitiesWithPassengersCanUsePortals", "gameLoopFunction")) saved.remove(gone);
    return saved.size();
  }
  /** work/ has config.json, source-level.dat, source-player.dat and the other players' <uuid>.dat; world/ its region files. */
  static void convert(String[] args) throws Exception {
    Path work = Path.of(args[0]), world = Path.of(args[1]);
    JsonObject config = JsonParser.parseString(Files.readString(work.resolve("config.json"))).getAsJsonObject();
    WorldImportItems.initialize();
    for (JsonElement state : config.getAsJsonArray("states")) {
      JsonObject saved = state.getAsJsonObject(); CompoundTag tag = comp("Name", saved.get("Name").getAsString());
      if (saved.has("Properties")) { CompoundTag properties = new CompoundTag(); for (var entry : saved.getAsJsonObject("Properties").entrySet()) properties.putString(entry.getKey(), entry.getValue().getAsString()); tag.put("Properties", properties); }
      WorldImportItems.state(tag);
    }
    UUID uuid = UUID.fromString(config.get("uuid").getAsString());
    CompoundTag source = readNbt(work.resolve("source-level.dat")).getCompoundOrEmpty("Data");
    for (var folder : FOLDERS.entrySet()) rewrite(world.resolve(folder.getValue()).resolve("entities"), folder.getKey(), null, WorldImportItems::entities);
    player(work.resolve("source-player.dat"), uuid, world);
    for (JsonElement other : config.getAsJsonArray("others")) {
      // (who came as a guest, or an earlier name: theirs kept when it can be, never in the way of the owner's copy)
      UUID guest = UUID.fromString(other.getAsString());
      try { player(work.resolve(guest + ".dat"), guest, world); }
      catch (Exception left) { Files.deleteIfExists(world.resolve("playerdata").resolve(guest + ".dat")); OUT.println("LEFT OUT player " + guest + ": " + String.valueOf(left.getMessage()).replaceAll("\\p{C}", " ")); }
    }
    List<ChunkPos> chunks = new ArrayList<>(); for (JsonElement at : config.getAsJsonArray("chunks")) chunks.add(new ChunkPos(at.getAsJsonArray().get(0).getAsInt(), at.getAsJsonArray().get(1).getAsInt()));
    rewrite(world.resolve("region"), "overworld", chunks, chunk -> WorldImportItems.blockEntities(chunk) | WorldImportItems.missingBlockEntities(chunk));
    drop(world, "overworld", WorldImportItems.loose.stream().map(WorldImportItems.Loose::entity).toList()); WorldImportItems.loose.clear();
    CompoundTag data = source.copy(); data.remove("Player");
    data.putInt("DataVersion", 4189); data.putInt("version", 19133);
    CompoundTag version = comp("Name", "1.21.4"); version.putInt("Id", 4189); version.putBoolean("Snapshot", false); data.put("Version", version);
    data.putString("LevelName", config.get("name").getAsString());
    // (the spawn of Space Squid's own superflat world is where it is; another world's, when it has not been set, is the game's to find: the
    // same place, from the same climate)
    boolean flat = config.get("squidFlat").getAsBoolean();
    if (flat || source.contains("SpawnX")) { data.putInt("SpawnX", source.getIntOr("SpawnX", 0)); data.putInt("SpawnY", source.getIntOr("SpawnY", 5)); data.putInt("SpawnZ", source.getIntOr("SpawnZ", 0)); data.putFloat("SpawnAngle", source.getFloatOr("SpawnAngle", 0)); }
    data.putBoolean("initialized", flat || source.contains("SpawnX"));
    // (what an older save does not say, as the import settled it; a hardcore world is hard, as the game makes it)
    data.putInt("GameType", config.get("gameType").getAsInt()); data.putByte("Difficulty", (byte)List.of("peaceful", "easy", "normal", "hard").indexOf(config.get("difficulty").getAsString())); data.putBoolean("allowCommands", config.get("cheats").getAsBoolean());
    data.put("DataPacks", new CompoundTag()); data.getCompoundOrEmpty("DataPacks").put("Enabled", strings("vanilla")); data.getCompoundOrEmpty("DataPacks").put("Disabled", new ListTag());
    data.put("enabled_features", strings("minecraft:vanilla"));
    CompoundTag generator = overworld(config);
    CompoundTag dimensions = new CompoundTag(); dimensions.put("minecraft:overworld", dimension("minecraft:overworld", generator));
    dimensions.put("minecraft:the_nether", dimension("minecraft:the_nether", noise("minecraft:nether", "minecraft:multi_noise", "minecraft:nether")));
    dimensions.put("minecraft:the_end", dimension("minecraft:the_end", noise("minecraft:end", "minecraft:the_end", null)));
    CompoundTag gen = new CompoundTag(); gen.putLong("seed", source.getLong("RandomSeed").orElseThrow());
    gen.putBoolean("generate_features", config.get("structures").getAsBoolean()); gen.putBoolean("bonus_chest", source.getBooleanOr("BonusChest", false)); gen.put("dimensions", dimensions); data.put("WorldGenSettings", gen);
    int rulesSaved = rules(data.getCompoundOrEmpty("GameRules"));
    CompoundTag root = new CompoundTag(); root.put("Data", data); NbtIo.writeCompressed(root, world.resolve("level.dat"));
    try (var access = LevelStorageSource.createDefault(world.getParent()).createAccess(world.getFileName().toString())) {
      var old = access.getUnfixedDataTagWithFallback();
      var fixed = DataFixers.getFileFixer().fix(access, old, new UpgradeProgress());
      access.saveLevelData(fixed);
    }
    Path rulesPath = world.resolve("data/minecraft/game_rules.dat");
    CompoundTag rulesFile = NbtIo.readCompressed(rulesPath, NbtAccounter.create(2 * 1024 * 1024));
    CompoundTag rules = rulesFile.getCompoundOrEmpty("data");
    // Squid writes this post-1.21.4 legacy alias although the chunk version remains 4189; the official old-version
    // registry fix has no such old rule. Translate this one explicit alias and validate every resulting key/value.
    if (rules.contains("fireSpreadRadiusAroundPlayer")) {
      int radius = Integer.parseInt(rules.getString("fireSpreadRadiusAroundPlayer").orElseThrow());
      if (radius < -1) throw new WorldImportItems.Refused("source-rules", "fireSpreadRadiusAroundPlayer");
      rules.remove("fireSpreadRadiusAroundPlayer"); rules.putInt("minecraft:fire_spread_radius_around_player", radius);
    }
    Set<String> known = new HashSet<>(); BuiltInRegistries.GAME_RULE.keySet().forEach(k -> known.add(k.toString()));
    for (String key : rules.keySet()) if (!known.contains(key)) throw new WorldImportItems.Refused("source-rules", key);
    if (rules.size() != rulesSaved) throw new WorldImportItems.Refused("source-rules", "");
    try { GameRules.codec(FeatureFlags.DEFAULT_FLAGS).parse(NbtOps.INSTANCE, rules).getOrThrow(); }
    catch (Exception failure) { throw new WorldImportItems.Refused("source-rules", ""); }
    NbtIo.writeCompressed(rulesFile, rulesPath);
    boolean generated = !flat || Files.isDirectory(work.resolve("regions"));
    if (generated) WorldImportTerrain.merge(world, work.resolve("regions"), config);
    if ((!generated && !Files.isDirectory(world.resolve("dimensions/minecraft/overworld/region"))) || !Files.isRegularFile(world.resolve("players/data").resolve(uuid + ".dat"))) {
      throw new IllegalStateException("official file fixer did not produce the layout of " + SharedConstants.getCurrentVersion().name());
    }
    OUT.println("WORLD_MATERIALIZED uuid=" + uuid + " target=" + WorldImportItems.TARGET);
  }
}
