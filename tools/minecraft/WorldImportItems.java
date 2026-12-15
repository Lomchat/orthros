// The stacks, block states and block entities of a Space Squid 1.21.4 save, for the copy of a browser world
// (world-import.md): what its writers do differently from 1.21.4 brought to that version's format (4189), then each one
// taken through Mojang's own DataFixer and read by the pinned 26.3 server's own codecs and block entities. Nothing is
// refused for its kind: only what the game itself would drop or change on reading it, with its name in the refusal.
import java.nio.file.*;
import java.util.*;
import com.google.gson.*;
import com.mojang.datafixers.DSL;
import com.mojang.serialization.Dynamic;
import com.mojang.serialization.DynamicOps;
import net.minecraft.SharedConstants;
import net.minecraft.core.BlockPos;
import net.minecraft.core.HolderLookup;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.*;
import net.minecraft.resources.Identifier;
import net.minecraft.util.ProblemReporter;
import net.minecraft.util.datafix.DataFixers;
import net.minecraft.util.datafix.fixes.References;
import net.minecraft.world.Container;
import net.minecraft.world.flag.FeatureFlags;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.EntityBlock;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.storage.TagValueInput;

class WorldImportItems {
  /** 1.21.4, the version of Space Squid's chunks and names; 26.3; 1.20.4, the last version whose stacks had a `tag`;
   * the last one whose furnaces counted in BurnTime and CookTime (BlockEntityFurnaceBurnTimeFix is 4181's). */
  static final int SOURCE = 4189, TARGET = 5023, TAGGED = 3700, BURN_TIME = 4180;

  /** The copy refused: `code` says what (world-import.mjs refusalReason), `detail` names it. */
  static final class Refused extends IllegalArgumentException {
    final String code, detail;
    Refused(String code, Object detail) { super(code + " " + detail); this.code = code; this.detail = String.valueOf(detail); }
  }
  static void need(boolean condition, String code, Object detail) { if (!condition) throw new Refused(code, detail); }

  private static HolderLookup.Provider lookup;
  static void initialize() {
    if (lookup != null) return;
    SharedConstants.tryDetectVersion(); net.minecraft.server.Bootstrap.bootStrap();
    need(SharedConstants.getCurrentVersion().dataVersion().version() == TARGET, "source-target-version", "");
    lookup = net.minecraft.data.registries.VanillaRegistries.createWorldLookup();
    if (!BuiltInRegistries.ITEM.getOptional(Identifier.parse("minecraft:stone")).orElseThrow().builtInRegistryHolder().areComponentsBound())
      BuiltInRegistries.DATA_COMPONENT_INITIALIZERS.build(lookup).forEach(pending -> pending.apply());
  }
  static DynamicOps<Tag> ops() { return lookup.createSerializationContext(NbtOps.INSTANCE); }
  static CompoundTag fix(DSL.TypeReference type, CompoundTag tag, int from, int to) {
    return (CompoundTag)DataFixers.getDataFixer().update(type, new Dynamic<Tag>(NbtOps.INSTANCE, tag.copy()), from, to).getValue();
  }

  /** A saved stack in 1.21.4's format ({ Slot, id, count, components }). Space Squid writes a player's stacks as before
   * 1.20.5 ({ Count, tag }) under 1.21.4's item names: the game's own componentization reads the tag. */
  static CompoundTag stack(Tag entry) {
    need(entry instanceof CompoundTag, "source-item", "");
    CompoundTag saved = (CompoundTag)entry;
    String id = saved.getStringOr("id", "");
    need(id.matches("[a-z0-9_.:/-]{1,128}"), "source-item", "");
    need(Set.of("id", "Count", "count", "Slot", "tag", "components").containsAll(saved.keySet()), "source-item", id);
    Tag count = saved.contains("count") ? saved.get("count") : saved.get("Count");
    need(count instanceof NumericTag, "source-item", id);
    CompoundTag out = new CompoundTag(); out.putString("id", id); out.putInt("count", ((NumericTag)count).intValue());
    if (saved.contains("tag")) {
      need(saved.get("tag") instanceof CompoundTag, "source-item", id);
      CompoundTag old = new CompoundTag(); old.putString("id", id); old.putByte("Count", (byte)1); old.put("tag", saved.get("tag"));
      CompoundTag components = fix(References.ITEM_STACK, old, TAGGED, SOURCE).getCompoundOrEmpty("components");
      if (!components.isEmpty()) out.put("components", components);
    }
    if (saved.contains("components")) {
      need(saved.get("components") instanceof CompoundTag, "source-item", id);
      CompoundTag components = out.getCompoundOrEmpty("components"); components.merge(saved.getCompoundOrEmpty("components")); out.put("components", components);
    }
    if (saved.contains("Slot")) { need(saved.get("Slot") instanceof NumericTag, "source-item", id); out.putByte("Slot", saved.getByteOr("Slot", (byte)0)); }
    return out;
  }
  /** A 1.21.4 stack as 26.3 reads it once upgraded, or the copy refused: its id and count kept (a renamed item is the same one). */
  static ItemStack read(CompoundTag stack) {
    CompoundTag alone = stack.copy(); alone.remove("Slot");
    String id = stack.getStringOr("id", ""); int count = stack.getIntOr("count", 0);
    var item = ItemStack.CODEC.parse(ops(), fix(References.ITEM_STACK, alone, SOURCE, TARGET)).result().orElse(ItemStack.EMPTY);
    need(!item.isEmpty() && item.getItem().isEnabled(FeatureFlags.DEFAULT_FLAGS), "source-item", id);
    need(count > 0 && item.getCount() == count && count <= item.getMaxStackSize(), "source-item", id + " x" + count);
    return item;
  }
  /** The stacks of a list that has `size` slots, in 1.21.4's format, each one proved. */
  static ListTag stacks(ListTag saved, java.util.function.IntPredicate slots) {
    ListTag out = new ListTag(); Set<Integer> used = new HashSet<>();
    for (Tag entry : saved) {
      CompoundTag stack = stack(entry); read(stack);
      int slot = stack.getByteOr("Slot", (byte)-1);
      need(stack.contains("Slot") && slots.test(slot) && used.add(slot), "source-item", stack.getStringOr("id", "") + " slot " + slot);
      out.add(stack);
    }
    return out;
  }

  /** A 1.21.4 block state in 26.3 (a renamed block is the same one): every property it was saved with kept, or refused. */
  static BlockState state(CompoundTag saved) {
    String name = saved.getStringOr("Name", "");
    CompoundTag fixed = fix(References.BLOCK_STATE, saved, SOURCE, TARGET);
    BlockState state = BlockState.CODEC.parse(ops(), fixed).result().orElse(null);
    need(state != null && state.getBlock() == BuiltInRegistries.BLOCK.getOptional(Identifier.parse(fixed.getStringOr("id", ""))).orElse(null), "source-block-state", name);
    for (var entry : fixed.getCompoundOrEmpty("properties").entrySet()) {
      var property = state.getBlock().getStateDefinition().getProperty(entry.getKey());
      need(property != null && property.getValue(entry.getValue().asString().orElse("")).map(state.getValue(property)::equals).orElse(false), "source-block-state", name + " " + entry.getKey());
    }
    return state;
  }

  /** A block entity of `state` at `pos` in 1.21.4's format, read without a loss by 26.3 — or null: the one left by a
   * block that is gone (the browser world never shows it, the game drops it). */
  static CompoundTag blockEntity(CompoundTag saved, BlockState state, BlockPos pos) {
    if (!(state.getBlock() instanceof EntityBlock block)) return null;
    BlockEntity entity = block.newBlockEntity(pos, state);
    if (entity == null) return null;
    // (Space Squid names it after its block: a white shulker box's is the game's minecraft:shulker_box)
    String type = BuiltInRegistries.BLOCK_ENTITY_TYPE.getKey(entity.getType()).toString();
    CompoundTag out = saved.copy(); out.putString("id", type);
    Tag experience = out.remove("flyingsquidXp");
    if (out.contains("BurnTime") || out.contains("CookTime")) out = fix(References.BLOCK_ENTITY, out, BURN_TIME, SOURCE);
    ListTag items = out.getListOrEmpty("Items");
    if (entity instanceof Container container && !items.isEmpty()) {
      // (slots the container does not have: never shown in the browser world either)
      ListTag shown = new ListTag(); int size = container.getContainerSize();
      for (Tag item : items) if (!(item instanceof CompoundTag c) || (c.getByteOr("Slot", (byte)-1) >= 0 && c.getByteOr("Slot", (byte)-1) < size)) shown.add(item);
      out.put("Items", stacks(shown, slot -> slot >= 0 && slot < size));
    }
    if (experience instanceof NumericTag left) recipesUsed(out, type, left.floatValue());
    // the game's own reading of it, upgraded: no problem reported, every stack there
    var problems = new ProblemReporter.Collector();
    CompoundTag fixed = fix(References.BLOCK_ENTITY, out, SOURCE, TARGET);
    entity.loadWithComponents(TagValueInput.create(problems, lookup, fixed));
    need(problems.isEmpty(), "source-block-entity", type);
    if (entity instanceof Container container && out.contains("Items") && !out.contains("LootTable")) {
      int there = 0; for (ItemStack stack : container) if (!stack.isEmpty()) there++;
      need(there == out.getListOrEmpty("Items").size(), "source-block-entity", type);
    }
    return out;
  }

  /** The experience left in a furnace: Space Squid keeps points, the game the recipes cooked since it was emptied
   * (RecipesUsed, paid when the result is taken) — the one of the result that gives those points. */
  static void recipesUsed(CompoundTag furnace, String type, float points) {
    String kind = Map.of("minecraft:furnace", "minecraft:smelting", "minecraft:blast_furnace", "minecraft:blasting", "minecraft:smoker", "minecraft:smoking").get(type), result = null;
    for (Tag item : furnace.getListOrEmpty("Items")) if (item instanceof CompoundTag c && c.getByteOr("Slot", (byte)0) == 2) result = c.getStringOr("id", "");
    if (kind == null || result == null || !(points > 0)) return;
    String best = null; int count = 0; double off = Double.MAX_VALUE;
    try (FileSystem jar = FileSystems.newFileSystem(Path.of(net.minecraft.server.MinecraftServer.class.getProtectionDomain().getCodeSource().getLocation().toURI()));
      DirectoryStream<Path> files = Files.newDirectoryStream(jar.getPath("data/minecraft/recipe"), "*.json")) {
      for (Path file : files) {
        JsonObject recipe = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
        if (!recipe.get("type").getAsString().equals(kind) || !recipe.getAsJsonObject("result").get("id").getAsString().equals(result) || !recipe.has("experience")) continue;
        double each = recipe.get("experience").getAsDouble(); if (!(each > 0)) continue;
        int times = (int)Math.max(1, Math.min(100_000, Math.round(points / each)));
        String id = "minecraft:" + file.getFileName().toString().replace(".json", "");
        double miss = Math.abs(points - times * each);
        if (miss < off - 1e-4 || (miss < off + 1e-4 && id.compareTo(best) < 0)) { best = id; count = times; off = miss; }
      }
    } catch (java.io.IOException | java.net.URISyntaxException failure) { throw new IllegalStateException("the server's recipes", failure); }
    if (best == null) return;
    CompoundTag used = new CompoundTag(); used.putInt(best, count); furnace.put("RecipesUsed", used);
  }

  /** The block state a 1.21.4 chunk has at (x, y, z). */
  static CompoundTag stateAt(CompoundTag chunk, int x, int y, int z) {
    for (Tag entry : chunk.getListOrEmpty("sections")) {
      CompoundTag section = (CompoundTag)entry;
      if (section.getByteOr("Y", (byte)127) != y >> 4) continue;
      CompoundTag states = section.getCompoundOrEmpty("block_states"); ListTag palette = states.getListOrEmpty("palette");
      if (palette.size() <= 1) return palette.getCompoundOrEmpty(0);
      int bits = Math.max(4, 32 - Integer.numberOfLeadingZeros(palette.size() - 1)), each = 64 / bits, index = (y & 15) << 8 | (z & 15) << 4 | x & 15;
      long[] data = states.getLongArray("data").orElseThrow();
      return palette.getCompoundOrEmpty((int)(data[index / each] >>> index % each * bits & (1L << bits) - 1));
    }
    return new CompoundTag();
  }
  /** A 1.21.4 chunk's block entities, each as blockEntity says: true when one changed (the chunk to write again). */
  static boolean blockEntities(CompoundTag chunk) {
    ListTag saved = chunk.getListOrEmpty("block_entities"), kept = new ListTag();
    for (Tag entry : saved) {
      CompoundTag entity = (CompoundTag)entry;
      BlockPos pos = new BlockPos(entity.getIntOr("x", 0), entity.getIntOr("y", 0), entity.getIntOr("z", 0));
      CompoundTag there = stateAt(chunk, pos.getX(), pos.getY(), pos.getZ());
      CompoundTag out = there.isEmpty() ? null : blockEntity(entity, state(there), pos);
      if (out != null) kept.add(out);
    }
    if (kept.equals(saved)) return false;
    chunk.put("block_entities", kept);
    return true;
  }
}
