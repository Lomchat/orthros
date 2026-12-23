// A Space Squid player (a browser world's) as the pinned server reads one, by the game's own DataFixer. Its file
// mixes two ages: the envelope says 1343 (its UUID, its attributes), its stacks, effects, respawn and ender chest are
// 1.21.4's (4189). Each part is upgraded from its own version: the envelope alone up to 4189, then the whole player —
// the fixer itself moves the armour and the off hand from the inventory to `equipment` — up to the server's.
import java.nio.file.*;
import java.util.*;
import net.minecraft.nbt.*;
import net.minecraft.util.datafix.*;
import net.minecraft.world.ItemStackWithSlot;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.entity.EntityEquipment;

class WorldImportPlayerFix {
  static final int ENVELOPE = 1343;
  /** Written in 1.21.4's format: kept out of the envelope's upgrade. */
  static final List<String> MODERN = List.of("active_effects", "SpawnX", "SpawnY", "SpawnZ", "SpawnDimension", "SpawnAngle", "SpawnForced", "recipeBook", "RootVehicle");
  /** Whatever the upgrades do, the same before and after. */
  static final List<String> KEPT = List.of("Pos", "Rotation", "Motion", "Health", "OnGround", "Air", "AbsorptionAmount", "foodLevel", "foodSaturationLevel",
    "foodExhaustionLevel", "foodTickTimer", "XpTotal", "SelectedItemSlot", "playerGameType", "abilities");
  /** Player.getXpNeededForNextLevel: the points from `level` to the next. */
  static int pointsOf(int level) { return level >= 30 ? 112 + (level - 30) * 9 : level >= 15 ? 37 + (level - 15) * 5 : 7 + level * 2; }

  private static final Map<String, String> DIMENSIONS = Map.of("0", "overworld", "-1", "the_nether", "1", "the_end");
  /** The dimension they are in — a number in a player's first save, its name in the next ones —, or null for another world. */
  static String dimension(CompoundTag player) {
    String said = player.get("Dimension") instanceof NumericTag number ? DIMENSIONS.get(String.valueOf(number.intValue())) : player.getStringOr("Dimension", "").replace("minecraft:", "");
    return DIMENSIONS.containsValue(said == null ? "" : said) ? said : null;
  }
  static void need(boolean condition, String what) { WorldImportItems.need(condition, "source-player", what); }
  static int count(CompoundTag player) { return player.getListOrEmpty("Inventory").size() + player.getCompoundOrEmpty("equipment").size(); }

  /** `loose`: the stacks that do not fit in the inventory once each is within its item's limit. */
  static CompoundTag convertPlayer(CompoundTag source, List<CompoundTag> loose) {
    WorldImportItems.initialize();
    need(source.getIntOr("DataVersion", -1) == ENVELOPE, "DataVersion");
    need(dimension(source) != null, "Dimension");
    ListTag pos = source.getListOrEmpty("Pos");
    need(pos.size() == 3 && source.getListOrEmpty("Rotation").size() == 2, "Pos");
    for (int i = 0; i < 3; i++) need(Double.isFinite(pos.getDouble(i).orElse(Double.NaN)), "Pos");
    float health = source.getFloatOr("Health", Float.NaN);
    need(Float.isFinite(health) && health >= 0, "Health");
    int food = source.getIntOr("foodLevel", -1);
    need(food >= 0 && food <= 20, "foodLevel");
    need(source.getList("Inventory").isPresent(), "Inventory");
    ListTag inventory = WorldImportItems.stacks(source.getListOrEmpty("Inventory"), slot -> slot >= 0 && slot <= 35 || slot >= 100 && slot <= 103 || slot == -106, 36, loose);
    ListTag ender = WorldImportItems.stacks(source.getListOrEmpty("EnderItems"), slot -> slot >= 0 && slot < 27, 27, loose);

    CompoundTag body = source.copy(), modern = new CompoundTag();
    body.remove("Inventory"); body.remove("EnderItems"); body.remove("Dimension");
    for (String key : MODERN) if (body.contains(key)) modern.put(key, body.remove(key));
    CompoundTag player = DataFixTypes.PLAYER.update(DataFixers.getDataFixer(), body, ENVELOPE, WorldImportItems.SOURCE);
    player.merge(modern); player.putString("Dimension", "minecraft:" + dimension(source)); player.put("Inventory", inventory); player.put("EnderItems", ender);
    // (Space Squid saved the points alone up to r16: the level and the bar are theirs, as it shows them)
    int points = player.getIntOr("XpTotal", 0);
    if (points > 0 && player.getIntOr("XpLevel", 0) == 0 && player.getFloatOr("XpP", 0) == 0) {
      int level = 0; while (points >= pointsOf(level)) points -= pointsOf(level++);
      player.putInt("XpLevel", level); player.putFloat("XpP", points / (float)pointsOf(level));
    }
    CompoundTag fixed = DataFixTypes.PLAYER.update(DataFixers.getDataFixer(), player, WorldImportItems.SOURCE, WorldImportItems.TARGET);
    // DataFixTypes does not stamp this field; the caller must stamp the version it actually converted to.
    fixed.putInt("DataVersion", WorldImportItems.TARGET);

    for (String key : KEPT) need(Objects.equals(source.get(key), fixed.get(key)), key);
    for (String key : List.of("XpLevel", "XpP")) need(Objects.equals(player.get(key), fixed.get(key)), key);
    long most = source.getLong("UUIDMost").orElseThrow(), least = source.getLong("UUIDLeast").orElseThrow();
    need(Arrays.equals(new int[]{(int)(most >>> 32), (int)most, (int)(least >>> 32), (int)least}, fixed.getIntArray("UUID").orElseThrow()), "UUID");
    need(fixed.getStringOr("Dimension", "").equals("minecraft:" + dimension(source)), "Dimension");
    need(source.contains("SpawnX") == fixed.contains("respawn"), "respawn");
    // what the server will read: every stack in a slot it has, the effects, the equipment
    var ops = WorldImportItems.ops();
    need(count(fixed) == inventory.size() && fixed.getListOrEmpty("EnderItems").size() == ender.size(), "Inventory");
    for (Tag stack : fixed.getListOrEmpty("Inventory")) need(ItemStackWithSlot.CODEC.parse(ops, stack).getOrThrow().isValidInContainer(36), "Inventory");
    for (Tag stack : fixed.getListOrEmpty("EnderItems")) need(ItemStackWithSlot.CODEC.parse(ops, stack).getOrThrow().isValidInContainer(27), "EnderItems");
    if (fixed.contains("equipment")) need(EntityEquipment.CODEC.parse(ops, fixed.get("equipment")).isSuccess(), "equipment");
    need(source.getListOrEmpty("active_effects").size() == fixed.getListOrEmpty("active_effects").size(), "active_effects");
    for (Tag effect : fixed.getListOrEmpty("active_effects")) need(MobEffectInstance.CODEC.parse(ops, effect).isSuccess(), "active_effects");
    return fixed;
  }

  public static void main(String[] args) throws Exception {
    need(args.length == 2, "usage: source-player.dat NEW-player.dat");
    Path input = Path.of(args[0]), output = Path.of(args[1]);
    need(Files.size(input) <= 2 * 1024 * 1024 && !Files.exists(output, LinkOption.NOFOLLOW_LINKS), "file size/output exists");
    byte[] original = Files.readAllBytes(input);
    CompoundTag source = NbtIo.readCompressed(input, NbtAccounter.create(2 * 1024 * 1024));
    List<CompoundTag> loose = new ArrayList<>(); CompoundTag fixed = convertPlayer(source, loose);
    for (CompoundTag stack : loose) System.out.println("DOES NOT FIT " + stack);
    need(Arrays.equals(original, Files.readAllBytes(input)), "source changed");
    boolean created = false;
    try (var stream = Files.newOutputStream(output, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
      created = true;
      NbtIo.writeCompressed(fixed, stream);
    } catch (Exception failure) {
      // CREATE_NEW must have succeeded here: never remove somebody else's existing output after a failed open.
      if (created) {
        try { Files.deleteIfExists(output); }
        catch (Exception cleanup) { failure.addSuppressed(cleanup); }
      }
      throw failure;
    }
    System.out.println("PLAYER_CONVERTED source=" + ENVELOPE + " target=" + fixed.getIntOr("DataVersion", -1) + " stacks=" + count(fixed) + " UUID/pose/health/food/XP preserved; NOT REGISTERED");
  }
}
