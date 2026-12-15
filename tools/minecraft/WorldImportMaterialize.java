// Offline companion to world-import-materialize.mjs: use Mojang's NBT writer and file-layout upgrader, not a
// hand-written approximation of 26.3's split world storage. Only the manager's new staging world is writable.
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;
import com.mojang.serialization.JsonOps;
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
  public static void main(String[] args) {
    try { convert(args); System.exit(0); }
    catch (WorldImportItems.Refused refused) { OUT.println("REFUSED " + refused.code + " " + refused.detail.replaceAll("\\p{C}", " ")); System.exit(3); }
    catch (Throwable failure) { failure.printStackTrace(); System.exit(1); }
  }
  static CompoundTag readNbt(Path file) throws Exception { return NbtIo.readCompressed(file, NbtAccounter.create(2 * 1024 * 1024)); }
  /** A player's file under `uuid` in the world's 1.21.4 folders (the file fixer moves them to 26.3's). */
  static void player(Path source, UUID uuid, Path world) throws Exception {
    CompoundTag player = WorldImportPlayerFix.convertPlayer(readNbt(source));
    player.putIntArray("UUID", new int[]{(int)(uuid.getMostSignificantBits() >>> 32), (int)uuid.getMostSignificantBits(), (int)(uuid.getLeastSignificantBits() >>> 32), (int)uuid.getLeastSignificantBits()});
    Files.createDirectories(world.resolve("playerdata"));
    NbtIo.writeCompressed(player, world.resolve("playerdata").resolve(uuid + ".dat"));
  }
  /** The block entities of the chunks that have some, proved and corrected in their region files (still 1.21.4's). */
  static void blockEntities(JsonArray chunks, Path world) throws Exception {
    Map<Path, RegionFile> regions = new HashMap<>();
    var info = new RegionStorageInfo("import", ResourceKey.create(Registries.DIMENSION, Identifier.withDefaultNamespace("overworld")), "chunk");
    try {
      for (JsonElement element : chunks) {
        ChunkPos pos = new ChunkPos(element.getAsJsonArray().get(0).getAsInt(), element.getAsJsonArray().get(1).getAsInt());
        Path file = world.resolve("region").resolve("r." + pos.getRegionX() + "." + pos.getRegionZ() + ".mca");
        RegionFile region = regions.get(file);
        if (region == null) regions.put(file, region = new RegionFile(info, file, file.getParent(), false));
        CompoundTag chunk;
        try (var in = region.getChunkDataInputStream(pos)) { chunk = NbtIo.read(in, NbtAccounter.create(16 * 1024 * 1024)); }
        if (WorldImportItems.blockEntities(chunk)) try (var out = region.getChunkDataOutputStream(pos)) { NbtIo.write(chunk, out); }
      }
    } finally { for (RegionFile region : regions.values()) region.close(); }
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
    player(work.resolve("source-player.dat"), uuid, world);
    for (JsonElement other : config.getAsJsonArray("others")) {
      // (who came as a guest, or an earlier name: theirs kept when it can be, never in the way of the owner's copy)
      UUID guest = UUID.fromString(other.getAsString());
      try { player(work.resolve(guest + ".dat"), guest, world); }
      catch (Exception left) { Files.deleteIfExists(world.resolve("playerdata").resolve(guest + ".dat")); OUT.println("player " + guest + " left out: " + left.getMessage()); }
    }
    blockEntities(config.getAsJsonArray("chunks"), world);
    CompoundTag data = source.copy(); data.remove("Player");
    data.putInt("DataVersion", 4189); data.putInt("version", 19133);
    CompoundTag version = comp("Name", "1.21.4"); version.putInt("Id", 4189); version.putBoolean("Snapshot", false); data.put("Version", version);
    data.putString("LevelName", config.get("name").getAsString());
    data.putInt("SpawnX", source.getIntOr("SpawnX", 0)); data.putInt("SpawnY", source.getIntOr("SpawnY", 5)); data.putInt("SpawnZ", source.getIntOr("SpawnZ", 0)); data.putFloat("SpawnAngle", source.getFloatOr("SpawnAngle", 0)); data.putBoolean("initialized", true);
    // (what an older save does not say, as the import settled it; a hardcore world is hard, as the game makes it)
    data.putInt("GameType", config.get("gameType").getAsInt()); data.putByte("Difficulty", (byte)List.of("peaceful", "easy", "normal", "hard").indexOf(config.get("difficulty").getAsString())); data.putBoolean("allowCommands", config.get("cheats").getAsBoolean());
    data.put("DataPacks", new CompoundTag()); data.getCompoundOrEmpty("DataPacks").put("Enabled", strings("vanilla")); data.getCompoundOrEmpty("DataPacks").put("Disabled", new ListTag());
    data.put("enabled_features", strings("minecraft:vanilla"));
    CompoundTag flat = comp("biome", config.get("biome").getAsString()); flat.putBoolean("lakes", false); flat.putBoolean("features", false);
    flat.put("structure_overrides", new ListTag()); ListTag layers = new ListTag();
    for (String[] layer : new String[][]{{"64","air"},{"1","bedrock"},{"3","dirt"},{"1","grass_block"}}) {
      CompoundTag l = comp("block", "minecraft:" + layer[1]); l.putInt("height", Integer.parseInt(layer[0])); layers.add(l);
    }
    flat.put("layers", layers);
    // (a world with its own superflat settings, since r18: those)
    if (config.has("flat")) flat = (CompoundTag)JsonOps.INSTANCE.convertTo(NbtOps.INSTANCE, config.get("flat"));
    CompoundTag generator = comp("type", "minecraft:flat"); generator.put("settings", flat);
    CompoundTag dimensions = new CompoundTag(); dimensions.put("minecraft:overworld", dimension("minecraft:overworld", generator));
    dimensions.put("minecraft:the_nether", dimension("minecraft:the_nether", noise("minecraft:nether", "minecraft:multi_noise", "minecraft:nether")));
    dimensions.put("minecraft:the_end", dimension("minecraft:the_end", noise("minecraft:end", "minecraft:the_end", null)));
    CompoundTag gen = new CompoundTag(); gen.putLong("seed", source.getLong("RandomSeed").orElseThrow());
    gen.putBoolean("generate_features", config.get("structures").getAsBoolean()); gen.putBoolean("bonus_chest", source.getBooleanOr("BonusChest", false)); gen.put("dimensions", dimensions); data.put("WorldGenSettings", gen);
    CompoundTag root = new CompoundTag(); root.put("Data", data); NbtIo.writeCompressed(root, world.resolve("level.dat"));
    SharedConstants.tryDetectVersion();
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
    if (rules.size() != source.getCompoundOrEmpty("GameRules").size()) throw new WorldImportItems.Refused("source-rules", "");
    try { GameRules.codec(FeatureFlags.DEFAULT_FLAGS).parse(NbtOps.INSTANCE, rules).getOrThrow(); }
    catch (Exception failure) { throw new WorldImportItems.Refused("source-rules", ""); }
    NbtIo.writeCompressed(rulesFile, rulesPath);
    if (!Files.isDirectory(world.resolve("dimensions/minecraft/overworld/region")) || !Files.isRegularFile(world.resolve("players/data").resolve(uuid + ".dat"))) {
      throw new IllegalStateException("official file fixer did not produce the 26.3 layout");
    }
    OUT.println("WORLD_MATERIALIZED uuid=" + uuid + " target=5023");
  }
}
