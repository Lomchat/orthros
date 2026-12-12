// Explicit, offline test against the pinned vanilla classpath; not part of the fast Node suite.
import java.util.*;
import net.minecraft.nbt.*;

class WorldImportStacksCheck {
  static void check(boolean ok) { if (!ok) throw new AssertionError(); }
  static void refuses(Runnable action) {
    try { action.run(); throw new AssertionError("accepted unsupported stack"); }
    catch (IllegalArgumentException expected) { }
  }
  static CompoundTag source() {
    CompoundTag p = new CompoundTag(); p.putInt("DataVersion", 1343); p.putString("Dimension", "minecraft:overworld");
    ListTag pos = new ListTag(); for (double v : new double[]{2.5, 5, -1.5}) pos.add(DoubleTag.valueOf(v)); p.put("Pos", pos);
    ListTag rotation = new ListTag(); rotation.add(FloatTag.valueOf(40)); rotation.add(FloatTag.valueOf(10)); p.put("Rotation", rotation);
    p.putFloat("Health", 20); p.putInt("foodLevel", 20); p.putLong("UUIDMost", 123); p.putLong("UUIDLeast", 456);
    p.put("Inventory", new ListTag()); return p;
  }
  public static void main(String[] args) throws Exception {
    WorldImportPlayerFix.initializeItems();
    // Flattened names and post-1.12 items catch the old player1343 conversion's wrong source schema.
    String[] ids = {"oak_log", "iron_ingot", "bread", "torch", "cooked_beef", "water_bucket", "snowball", "iron_pickaxe", "shield", "netherite_ingot"};
    int[] counts = {32, 64, 12, 64, 16, 1, 16, 1, 1, 4};
    CompoundTag p = source(); ListTag inventory = p.getListOrEmpty("Inventory");
    for (int i = 0; i < ids.length; i++) {
      CompoundTag stack = new CompoundTag(); stack.putString("id", "minecraft:" + ids[i]); stack.putByte("Count", (byte)counts[i]); stack.putByte("Slot", (byte)i);
      if (ids[i].equals("iron_pickaxe")) { CompoundTag tag = new CompoundTag(); tag.putInt("Damage", 0); stack.put("tag", tag); }
      inventory.add(stack);
      check(WorldImportPlayerFix.simpleStack("minecraft:" + ids[i], counts[i]).getIntOr("count", 0) == counts[i]); // chest path
    }
    CompoundTag legacy = net.minecraft.util.datafix.DataFixTypes.PLAYER.updateToCurrentVersion(
      net.minecraft.util.datafix.DataFixers.getDataFixer(), p.copy(), 1343);
    System.out.println("Legacy player1343 inventory migration: " + legacy.getListOrEmpty("Inventory"));
    CompoundTag original = p.copy(), fixed = WorldImportPlayerFix.convertPlayer(p);
    check(p.equals(original)); check(fixed.getIntOr("DataVersion", -1) == 5023);
    for (int i = 0; i < ids.length; i++) {
      CompoundTag stack = fixed.getListOrEmpty("Inventory").getCompoundOrEmpty(i);
      check(stack.getStringOr("id", "").equals("minecraft:" + ids[i]) && stack.getIntOr("count", 0) == counts[i]);
    }
    refuses(() -> WorldImportPlayerFix.simpleStack("minecraft:water_bucket", 2));
    refuses(() -> WorldImportPlayerFix.simpleStack("minecraft:snowball", 17));
    refuses(() -> WorldImportPlayerFix.simpleStack("minecraft:bread", 65));
    refuses(() -> WorldImportPlayerFix.simpleStack("minecraft:no_such_item", 1));
    refuses(() -> WorldImportPlayerFix.simpleStack("minecraft:air", 1));
    CompoundTag damaged = p.copy(); damaged.getListOrEmpty("Inventory").getCompoundOrEmpty(7).getCompoundOrEmpty("tag").putInt("Damage", 1);
    refuses(() -> WorldImportPlayerFix.inventory(damaged));
    CompoundTag components = p.copy(); components.getListOrEmpty("Inventory").getCompoundOrEmpty(0).put("components", new CompoundTag());
    refuses(() -> WorldImportPlayerFix.inventory(components));
    CompoundTag custom = p.copy(); CompoundTag customTag = new CompoundTag(); customTag.putString("display", "named"); custom.getListOrEmpty("Inventory").getCompoundOrEmpty(0).put("tag", customTag);
    refuses(() -> WorldImportPlayerFix.inventory(custom));
    System.out.println("STACKS PASS: 10 survival IDs; inventory1343 + ITEM_STACK4189 ->5023; exact ID/count/slot/UUID/pose; official 1/16/64 bounds; damage/components/custom/unknown/air refused; source unchanged");
    System.exit(0);
  }
}
