// Offline companion to world-import-materialize.mjs: use Mojang's NBT writer and file-layout upgrader, not a
// hand-written approximation of 26.3's split world storage. Only the manager's new staging world is writable.
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;
import net.minecraft.SharedConstants;
import net.minecraft.resources.Identifier;
import net.minecraft.nbt.*;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.flag.FeatureFlags;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.util.datafix.DataFixers;
import net.minecraft.util.worldupdate.UpgradeProgress;
import net.minecraft.world.level.storage.LevelStorageSource;

class WorldImportMaterialize {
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
    catch (Throwable failure) { failure.printStackTrace(); System.exit(1); }
  }
  static void convert(String[] args) throws Exception {
    SharedConstants.tryDetectVersion();
    net.minecraft.server.Bootstrap.bootStrap();
    Path sourceLevel = Path.of(args[0]), sourcePlayer = Path.of(args[1]), configPath = Path.of(args[2]), world = Path.of(args[3]);
    JsonObject config = JsonParser.parseString(Files.readString(configPath)).getAsJsonObject();
    for (JsonElement element : config.getAsJsonArray("states")) {
      try {
        JsonObject state = element.getAsJsonObject();
        var block = BuiltInRegistries.BLOCK.getOptional(Identifier.parse(state.get("Name").getAsString())).orElseThrow();
        if (state.has("Properties")) for (var entry : state.getAsJsonObject("Properties").entrySet()) {
          var property = block.getStateDefinition().getProperty(entry.getKey());
          if (property == null || property.getValue(entry.getValue().getAsString()).isEmpty()) throw new IllegalArgumentException("property");
        }
      } catch (Exception failure) { throw new IllegalArgumentException("unsupported browser block state: " + element, failure); }
    }
    WorldImportPlayerFix.initializeItems();
    for (JsonElement element : config.getAsJsonArray("stacks")) {
      JsonObject stack = element.getAsJsonObject();
      WorldImportPlayerFix.simpleStack(stack.get("id").getAsString(), stack.get("count").getAsInt());
    }
    UUID uuid = UUID.fromString(config.get("uuid").getAsString());
    CompoundTag source = NbtIo.readCompressed(sourceLevel, NbtAccounter.create(2 * 1024 * 1024)).getCompoundOrEmpty("Data");
    CompoundTag player = WorldImportPlayerFix.convertPlayer(NbtIo.readCompressed(sourcePlayer, NbtAccounter.create(2 * 1024 * 1024)));
    player.putIntArray("UUID", new int[]{(int)(uuid.getMostSignificantBits() >>> 32), (int)uuid.getMostSignificantBits(), (int)(uuid.getLeastSignificantBits() >>> 32), (int)uuid.getLeastSignificantBits()});
    Files.createDirectories(world.resolve("playerdata"));
    NbtIo.writeCompressed(player, world.resolve("playerdata").resolve(uuid + ".dat"));
    CompoundTag data = source.copy(); data.remove("Player");
    data.putInt("DataVersion", 4189); data.putInt("version", 19133);
    CompoundTag version = comp("Name", "1.21.4"); version.putInt("Id", 4189); version.putBoolean("Snapshot", false); data.put("Version", version);
    data.putString("LevelName", config.get("name").getAsString());
    data.putInt("SpawnX", source.getIntOr("SpawnX", 0)); data.putInt("SpawnY", source.getIntOr("SpawnY", 5)); data.putInt("SpawnZ", source.getIntOr("SpawnZ", 0)); data.putFloat("SpawnAngle", source.getFloatOr("SpawnAngle", 0)); data.putBoolean("initialized", true);
    data.put("DataPacks", new CompoundTag()); data.getCompoundOrEmpty("DataPacks").put("Enabled", strings("vanilla")); data.getCompoundOrEmpty("DataPacks").put("Disabled", new ListTag());
    data.put("enabled_features", strings("minecraft:vanilla"));
    CompoundTag flat = comp("biome", config.get("biome").getAsString()); flat.putBoolean("lakes", false); flat.putBoolean("features", false);
    flat.put("structure_overrides", new ListTag()); ListTag layers = new ListTag();
    for (String[] layer : new String[][]{{"64","air"},{"1","bedrock"},{"3","dirt"},{"1","grass_block"}}) {
      CompoundTag l = comp("block", "minecraft:" + layer[1]); l.putInt("height", Integer.parseInt(layer[0])); layers.add(l);
    }
    flat.put("layers", layers); CompoundTag generator = comp("type", "minecraft:flat"); generator.put("settings", flat);
    CompoundTag dimensions = new CompoundTag(); dimensions.put("minecraft:overworld", dimension("minecraft:overworld", generator));
    dimensions.put("minecraft:the_nether", dimension("minecraft:the_nether", noise("minecraft:nether", "minecraft:multi_noise", "minecraft:nether")));
    dimensions.put("minecraft:the_end", dimension("minecraft:the_end", noise("minecraft:end", "minecraft:the_end", null)));
    CompoundTag gen = new CompoundTag(); gen.putLong("seed", source.getLong("RandomSeed").orElseThrow());
    gen.putBoolean("generate_features", source.getByteOr("MapFeatures", (byte)1) != 0); gen.putBoolean("bonus_chest", false); gen.put("dimensions", dimensions); data.put("WorldGenSettings", gen);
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
      if (radius < -1) throw new IllegalArgumentException("unsupported browser rules: fire radius");
      rules.remove("fireSpreadRadiusAroundPlayer"); rules.putInt("minecraft:fire_spread_radius_around_player", radius);
    }
    Set<String> known = new HashSet<>(); BuiltInRegistries.GAME_RULE.keySet().forEach(k -> known.add(k.toString()));
    for (String key : rules.keySet()) if (!known.contains(key)) throw new IllegalArgumentException("unsupported browser rules: " + key);
    if (rules.size() != source.getCompoundOrEmpty("GameRules").size()) throw new IllegalArgumentException("unsupported browser rules: rule count changed");
    try { GameRules.codec(FeatureFlags.DEFAULT_FLAGS).parse(NbtOps.INSTANCE, rules).getOrThrow(); }
    catch (Exception failure) { throw new IllegalArgumentException("unsupported browser rules: invalid value", failure); }
    NbtIo.writeCompressed(rulesFile, rulesPath);
    if (!Files.isDirectory(world.resolve("dimensions/minecraft/overworld/region")) || !Files.isRegularFile(world.resolve("players/data").resolve(uuid + ".dat"))) {
      throw new IllegalStateException("official file fixer did not produce the 26.3 layout");
    }
    System.out.println("WORLD_MATERIALIZED uuid=" + uuid + " target=5023");
  }
}
