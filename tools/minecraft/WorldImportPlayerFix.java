// Conversion of the validated Space Squid player subset against the pinned 26.3 server's classpath.
// The private-world import process reuses the same converter as the standalone diagnostic command.
import java.nio.file.*;
import java.util.*;
import net.minecraft.SharedConstants;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.nbt.*;
import net.minecraft.util.datafix.*;
import net.minecraft.util.datafix.fixes.References;

class WorldImportPlayerFix {
  static void need(boolean condition, String reason) {
    if (!condition) throw new IllegalArgumentException("unsupported browser player: " + reason);
  }
  static void initializeItems() {
    SharedConstants.tryDetectVersion(); net.minecraft.server.Bootstrap.bootStrap();
    if (!BuiltInRegistries.ITEM.getOptional(Identifier.parse("minecraft:stone")).orElseThrow().builtInRegistryHolder().areComponentsBound()) {
      var lookup = net.minecraft.data.registries.VanillaRegistries.createWorldLookup();
      BuiltInRegistries.DATA_COMPONENT_INITIALIZERS.build(lookup).forEach(pending -> pending.apply());
    }
  }
  // Squid labels the player 1343 but writes 1.21.4 item identifiers. Upgrade these stacks separately
  // from 4189 so item migration uses the actual identifier schema, independently of the player envelope.
  static CompoundTag simpleStack(String id, int count) {
    need(id.matches("minecraft:[a-z0-9_]+"), "item identifier");
    var item = BuiltInRegistries.ITEM.getOptional(Identifier.parse(id)).orElseThrow(() -> new IllegalArgumentException("unsupported browser player: unknown item " + id));
    need(item.isEnabled(net.minecraft.world.flag.FeatureFlags.DEFAULT_FLAGS), "disabled item " + id);
    var defaults = item.getDefaultInstance();
    need(!defaults.isEmpty() && count > 0 && count <= defaults.getMaxStackSize(), "item/count " + id);
    CompoundTag input = new CompoundTag(); input.putString("id", id); input.putInt("count", count);
    CompoundTag fixed = (CompoundTag)DataFixers.getDataFixer().update(References.ITEM_STACK, new com.mojang.serialization.Dynamic<Tag>(NbtOps.INSTANCE, input), 4189, 5023).getValue();
    need(id.equals(fixed.getStringOr("id", "")) && count == fixed.getIntOr("count", 0), "changed item/count " + id);
    need(Set.of("id", "count", "components").containsAll(fixed.keySet()), "extra converted item fields");
    need(!fixed.contains("components") || fixed.getCompound("components").orElseThrow().isEmpty(), "converted item components");
    var ops = net.minecraft.resources.RegistryOps.create(NbtOps.INSTANCE,
      net.minecraft.core.RegistryAccess.fromRegistryOfRegistries(BuiltInRegistries.REGISTRY));
    var decoded = net.minecraft.world.item.ItemStack.CODEC.parse(ops, fixed).getOrThrow();
    need(decoded.getItem() == item && decoded.getCount() == count && decoded.getCount() <= decoded.getMaxStackSize(), "decoded item/count");
    return fixed;
  }
  static ListTag inventory(CompoundTag source) {
    ListTag converted = new ListTag();
    need(source.getList("Inventory").isPresent(), "inventory type");
    ListTag inventory = source.getListOrEmpty("Inventory");
    need(inventory.size() <= 37, "inventory size");
    Set<Byte> slots = new HashSet<>();
    for (Tag tag : inventory) {
      need(tag instanceof CompoundTag, "inventory entry");
      CompoundTag item = (CompoundTag)tag;
      need(Set.of("id", "Count", "Slot", "tag").containsAll(item.keySet()), "extra item fields/components");
      need(item.get("id") instanceof StringTag && item.get("Count") instanceof ByteTag && item.get("Slot") instanceof ByteTag, "item field types");
      String id = item.getStringOr("id", "");
      byte slot = item.getByteOr("Slot", (byte)-1), count = item.getByteOr("Count", (byte)0);
      CompoundTag fixed = simpleStack(id, count);
      need((slot >= 0 && slot <= 35 || slot == -106) && slots.add(slot), "slot");
      if (item.contains("tag")) {
        CompoundTag data = item.getCompound("tag").orElseThrow();
        need(data.keySet().equals(Set.of("Damage")) && data.get("Damage") instanceof IntTag && data.getIntOr("Damage", -1) == 0 &&
          BuiltInRegistries.ITEM.getOptional(Identifier.parse(id)).orElseThrow().getDefaultInstance().isDamageableItem(), "item NBT");
      }
      fixed.putByte("Slot", slot); converted.add(fixed);
    }
    need(source.getListOrEmpty("EnderItems").isEmpty(), "ender items");
    need(source.getListOrEmpty("active_effects").isEmpty() && source.getListOrEmpty("ActiveEffects").isEmpty(), "effects");
    CompoundTag recipes = source.getCompoundOrEmpty("recipeBook");
    need(recipes.getListOrEmpty("recipes").isEmpty() && recipes.getListOrEmpty("toBeDisplayed").isEmpty(), "recipes");
    return converted;
  }
  static CompoundTag convertPlayer(CompoundTag source) throws Exception {
    need(source.getIntOr("DataVersion", -1) == 1343, "source player DataVersion");
    need(source.getStringOr("Dimension", "").equals("minecraft:overworld"), "dimension");
    need(source.getListOrEmpty("Pos").size() == 3 && source.getListOrEmpty("Rotation").size() == 2, "pose");
    float health = source.getFloatOr("Health", Float.NaN);
    need(Float.isFinite(health) && health >= 0 && health <= 20, "health");
    int food = source.getIntOr("foodLevel", -1);
    need(food >= 0 && food <= 20, "food");
    ListTag pos = source.getListOrEmpty("Pos");
    for (int i = 0; i < 3; i++) need(Double.isFinite(pos.getDouble(i).orElse(Double.NaN)), "position");
    initializeItems();
    ListTag convertedInventory = inventory(source);
    int target = SharedConstants.getCurrentVersion().dataVersion().version();
    need(target == 5023, "requires pinned 26.3 DataFixer");
    CompoundTag body = source.copy(); body.put("Inventory", new ListTag());
    CompoundTag fixed = DataFixTypes.PLAYER.updateToCurrentVersion(DataFixers.getDataFixer(), body, 1343);
    fixed.put("Inventory", convertedInventory);
    for (String key : List.of("Pos", "Rotation", "Motion", "Dimension", "Health", "OnGround", "foodLevel", "foodSaturationLevel",
      "foodExhaustionLevel", "XpLevel", "XpP", "XpTotal", "SelectedItemSlot", "abilities")) {
      need(Objects.equals(source.get(key), fixed.get(key)), "changed " + key);
    }
    long most = source.getLong("UUIDMost").orElseThrow(), least = source.getLong("UUIDLeast").orElseThrow();
    int[] expectedUuid = {(int)(most >>> 32), (int)most, (int)(least >>> 32), (int)least};
    need(Arrays.equals(expectedUuid, fixed.getIntArray("UUID").orElseThrow()), "UUID");
    ListTag before = source.getListOrEmpty("Inventory"), after = fixed.getListOrEmpty("Inventory");
    need(before.size() == after.size(), "inventory length");
    for (int i = 0; i < before.size(); i++) {
      CompoundTag a = before.getCompoundOrEmpty(i), b = after.getCompoundOrEmpty(i);
      need(a.getStringOr("id", "").equals(b.getStringOr("id", "")) && Objects.equals(a.get("Slot"), b.get("Slot")) &&
        a.getByteOr("Count", (byte)0) == b.getIntOr("count", 0) && !b.contains("Count"), "inventory stack " + i);
    }
    // DataFixTypes does not stamp this field; the caller must stamp the version it actually converted to.
    fixed.putInt("DataVersion", target);
    return fixed;
  }
  public static void main(String[] args) throws Exception {
    need(args.length == 2, "usage: source-player.dat NEW-player.dat");
    Path input = Path.of(args[0]), output = Path.of(args[1]);
    need(Files.size(input) <= 2 * 1024 * 1024 && !Files.exists(output, LinkOption.NOFOLLOW_LINKS), "file size/output exists");
    byte[] original = Files.readAllBytes(input);
    CompoundTag source = NbtIo.readCompressed(input, NbtAccounter.create(2 * 1024 * 1024));
    CompoundTag fixed = convertPlayer(source);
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
    System.out.println("PLAYER_CONVERTED source=1343 target=" + fixed.getIntOr("DataVersion", -1) + " stacks=" + fixed.getListOrEmpty("Inventory").size() + " UUID/pose/health/food/XP preserved; NOT REGISTERED");
  }
}
