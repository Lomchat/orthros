// The stacks, block states and block entities of a Space Squid 1.21.4 save, for the copy of a browser world
// (world-import.md): what its writers do differently from 1.21.4 brought to that version's format (4189), then each one
// taken through Mojang's own DataFixer and read by the pinned server's own codecs and block entities. Nothing is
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
import net.minecraft.world.level.block.entity.*;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.storage.TagValueInput;

class WorldImportItems {
  /** 1.21.4, the version of Space Squid's chunks and names; 1.20.4, the last version whose stacks had a `tag`; the last one
   * whose furnaces counted in BurnTime and CookTime (BlockEntityFurnaceBurnTimeFix is 4181's). */
  static final int SOURCE = 4189, TAGGED = 3700, BURN_TIME = 4180;
  /** The server's own version, which the copy is brought to. */
  static final int TARGET;
  static { SharedConstants.tryDetectVersion(); TARGET = SharedConstants.getCurrentVersion().dataVersion().version(); }

  /** The copy refused: `code` says what (world-import.mjs refusalReason), `detail` names it. */
  static final class Refused extends IllegalArgumentException {
    final String code, detail;
    Refused(String code, Object detail) { super(code + " " + detail); this.code = code; this.detail = String.valueOf(detail); }
  }
  static void need(boolean condition, String code, Object detail) { if (!condition) throw new Refused(code, detail); }

  private static HolderLookup.Provider lookup;
  static void initialize() {
    if (lookup != null) return;
    net.minecraft.server.Bootstrap.bootStrap();
    lookup = net.minecraft.data.registries.VanillaRegistries.createWorldLookup();
    if (!BuiltInRegistries.ITEM.getOptional(Identifier.parse("minecraft:stone")).orElseThrow().builtInRegistryHolder().areComponentsBound())
      BuiltInRegistries.DATA_COMPONENT_INITIALIZERS.build(lookup).forEach(pending -> pending.apply());
  }
  /** Whether the game has `id` in a registry of its data (a biome, a structure set) or of its blocks. */
  static boolean known(net.minecraft.resources.ResourceKey<? extends net.minecraft.core.Registry<?>> registry, String id) {
    Identifier name = Identifier.tryParse(id);
    return name != null && (registry == net.minecraft.core.registries.Registries.BLOCK ? BuiltInRegistries.BLOCK.containsKey(name)
      : lookup.lookupOrThrow(registry).listElementIds().anyMatch(key -> key.identifier().equals(name)));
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
  /** A 1.21.4 stack as the server reads it once upgraded, or the copy refused: its id kept (a renamed item is the same one). */
  static ItemStack read(CompoundTag stack) {
    CompoundTag alone = stack.copy(); alone.remove("Slot"); alone.putInt("count", 1);
    String id = stack.getStringOr("id", "");
    var item = ItemStack.CODEC.parse(ops(), fix(References.ITEM_STACK, alone, SOURCE, TARGET)).result().orElse(ItemStack.EMPTY);
    need(!item.isEmpty() && item.getItem().isEnabled(FeatureFlags.DEFAULT_FLAGS), "source-item", id);
    return item;
  }
  static CompoundTag counted(CompoundTag stack, int count) { CompoundTag out = stack.copy(); out.putInt("count", count); return out; }
  /** A stack above its item's limit — Space Squid's /give has none — as stacks of it, the first in its slot. */
  static List<CompoundTag> split(CompoundTag stack) {
    int count = stack.getIntOr("count", 0), most = read(stack).getMaxStackSize(); List<CompoundTag> out = new ArrayList<>();
    need(count <= 64 * 4096, "source-item", stack.getStringOr("id", "") + " x" + count);
    for (int left = count; left > 0; left -= most) out.add(counted(stack, Math.min(left, most)));
    return out;
  }
  /** The stacks of a list, in 1.21.4's format, each one proved. What is above a stack's limit goes to the free slots of
   * `slots` below `room`, in order, the rest to `loose` (to lie on the ground: loose(), drop()). */
  static ListTag stacks(ListTag saved, java.util.function.IntPredicate slots, int room, List<CompoundTag> loose) {
    ListTag out = new ListTag(); Set<Integer> used = new HashSet<>(); List<CompoundTag> more = new ArrayList<>();
    for (Tag entry : saved) {
      CompoundTag stack = stack(entry); List<CompoundTag> parts = split(stack);
      int slot = stack.getByteOr("Slot", (byte)-1);
      need(stack.contains("Slot") && slots.test(slot) && used.add(slot), "source-item", stack.getStringOr("id", "") + " slot " + slot);
      if (parts.isEmpty()) continue; // (a count of 0: no stack)
      out.add(parts.get(0)); more.addAll(parts.subList(1, parts.size()));
    }
    for (int slot = 0; slot < room && !more.isEmpty(); slot++) if (used.add(slot)) { CompoundTag part = more.remove(0); part.putByte("Slot", (byte)slot); out.add(part); }
    for (CompoundTag part : more) { part.remove("Slot"); loose.add(part); }
    return out;
  }

  /** A UUID as the game saves one: four ints. */
  static int[] uuid(UUID id) { return new int[]{ (int)(id.getMostSignificantBits() >>> 32), (int)id.getMostSignificantBits(), (int)(id.getLeastSignificantBits() >>> 32), (int)id.getLeastSignificantBits() }; }
  /** A stack on the ground at (x, y, z), in 1.21.4's format; one that never despawns (ItemEntity's unlimited lifetime). */
  record Loose(double x, double y, double z, CompoundTag stack) {
    CompoundTag entity() {
      CompoundTag out = new CompoundTag(); out.putString("id", "minecraft:item"); out.put("Item", stack.copy());
      ListTag pos = new ListTag(), none = new ListTag(), still = new ListTag();
      for (double at : new double[]{ x, y, z }) { pos.add(DoubleTag.valueOf(at)); still.add(DoubleTag.valueOf(0)); } none.add(FloatTag.valueOf(0)); none.add(FloatTag.valueOf(0));
      out.put("Pos", pos); out.put("Motion", still); out.put("Rotation", none); out.putShort("Age", (short)-32768); out.putShort("Health", (short)5); out.putShort("PickupDelay", (short)0);
      out.putIntArray("UUID", uuid(UUID.randomUUID()));
      return out;
    }
  }
  /** What a container of the chunks read since the last drop() could not hold, over it. */
  static final List<Loose> loose = new ArrayList<>();

  /** The entities of a chunk of 1.21.4's EntityStorage: each of a type the game has, where it says, its stack proved;
   * true when one changed (a dropped stack above its limit, split). */
  static boolean entities(CompoundTag chunk) {
    ListTag saved = chunk.getListOrEmpty("Entities"), out = new ListTag();
    for (Tag entry : saved) {
      CompoundTag entity = (CompoundTag)entry; String id = entity.getStringOr("id", ""); ListTag pos = entity.getListOrEmpty("Pos");
      need(pos.size() == 3 && pos.stream().allMatch(at -> at instanceof NumericTag n && Math.abs(n.doubleValue()) <= 30_000_000), "source-entities", id);
      CompoundTag fixed = fix(References.ENTITY, entity, SOURCE, TARGET);
      var type = BuiltInRegistries.ENTITY_TYPE.getOptional(Objects.requireNonNullElse(Identifier.tryParse(fixed.getStringOr("id", "")), Identifier.withDefaultNamespace("")));
      need(type.isPresent() && type.get().canSerialize() && type.get().isEnabled(FeatureFlags.DEFAULT_FLAGS), "source-entities", id);
      if (!id.equals("minecraft:item")) { out.add(entity); continue; }
      boolean first = true;
      for (CompoundTag part : split(stack(entity.get("Item")))) {
        CompoundTag one = entity.copy(); one.put("Item", part); if (!first) one.putIntArray("UUID", uuid(UUID.randomUUID())); first = false; out.add(one);
      }
    }
    if (out.equals(saved)) return false;
    chunk.put("Entities", out);
    return true;
  }

  private static final Map<CompoundTag, BlockState> states = new HashMap<>();
  /** A 1.21.4 block state in the server's version (a renamed block is the same one): every property it was saved with kept, or refused. */
  static BlockState state(CompoundTag saved) {
    BlockState known = states.get(saved);
    if (known == null) states.put(saved.copy(), known = fixedState(saved));
    return known;
  }
  private static BlockState fixedState(CompoundTag saved) {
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

  /** A block entity of `state` at `pos` in 1.21.4's format, read without a loss by the server — or null: the one left by a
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
      // (a furnace's slots and a crafter's are not for any stack)
      boolean any = entity instanceof ChestBlockEntity || entity instanceof BarrelBlockEntity || entity instanceof ShulkerBoxBlockEntity || entity instanceof HopperBlockEntity || entity instanceof DispenserBlockEntity;
      List<CompoundTag> more = new ArrayList<>(); out.put("Items", stacks(shown, slot -> slot >= 0 && slot < size, any ? size : 0, more));
      for (CompoundTag part : more) loose.add(new Loose(pos.getX() + 0.5, pos.getY() + 1, pos.getZ() + 0.5, part));
    }
    if (experience instanceof NumericTag left) recipesUsed(out, type, left.floatValue());
    // the game's own reading of it, upgraded: no problem reported, every stack there
    var problems = new ProblemReporter.Collector();
    CompoundTag fixed = fix(References.BLOCK_ENTITY, out, SOURCE, TARGET);
    entity.loadWithComponents(TagValueInput.create(problems, lookup, fixed));
    need(!problems.hasAnyProblems(), "source-block-entity", type);
    if (entity instanceof Container container && out.contains("Items") && !out.contains("LootTable")) {
      int there = 0; for (ItemStack stack : container) if (!stack.isEmpty()) there++;
      need(there == out.getListOrEmpty("Items").size(), "source-block-entity", type);
    }
    return out;
  }

  /** A recipe of a furnace that gives experience. */
  private record Cooked(String id, String kind, String result, double experience) {}
  private static List<Cooked> cooked;
  /** The server's own, read once from its jar. */
  private static List<Cooked> cooked() {
    if (cooked != null) return cooked;
    List<Cooked> read = new ArrayList<>();
    try (FileSystem jar = FileSystems.newFileSystem(Path.of(net.minecraft.server.MinecraftServer.class.getProtectionDomain().getCodeSource().getLocation().toURI()));
      DirectoryStream<Path> files = Files.newDirectoryStream(jar.getPath("data/minecraft/recipe"), "*.json")) {
      for (Path file : files) {
        JsonObject recipe = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
        if (!recipe.has("experience") || !(recipe.get("experience").getAsDouble() > 0)) continue;
        read.add(new Cooked("minecraft:" + file.getFileName().toString().replace(".json", ""), recipe.get("type").getAsString(), recipe.getAsJsonObject("result").get("id").getAsString(), recipe.get("experience").getAsDouble()));
      }
    } catch (java.io.IOException | java.net.URISyntaxException failure) { throw new IllegalStateException("the server's recipes", failure); }
    return cooked = read;
  }

  /** The experience left in a furnace: Space Squid keeps points, the game the recipes cooked since it was emptied
   * (RecipesUsed, paid when the result is taken) — the one of the result that gives those points. */
  static void recipesUsed(CompoundTag furnace, String type, float points) {
    String kind = Map.of("minecraft:furnace", "minecraft:smelting", "minecraft:blast_furnace", "minecraft:blasting", "minecraft:smoker", "minecraft:smoking").get(type), result = null;
    for (Tag item : furnace.getListOrEmpty("Items")) if (item instanceof CompoundTag c && c.getByteOr("Slot", (byte)0) == 2) result = c.getStringOr("id", "");
    if (kind == null || result == null || !(points > 0)) return;
    String best = null; int count = 0; double off = Double.MAX_VALUE;
    for (Cooked recipe : cooked()) {
      if (!recipe.kind.equals(kind) || !recipe.result.equals(result)) continue;
      int times = (int)Math.max(1, Math.min(100_000, Math.round(points / recipe.experience)));
      double miss = Math.abs(points - times * recipe.experience);
      if (miss < off - 1e-4 || (miss < off + 1e-4 && recipe.id.compareTo(best) < 0)) { best = recipe.id; count = times; off = miss; }
    }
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
  /** The block entities a chunk's blocks need and were saved without — Space Squid writes a chest's once it is opened —,
   * as the game makes them with the block: without one, its client draws no chest, its End sees no exit portal. */
  static boolean missingBlockEntities(CompoundTag chunk) {
    ListTag entities = chunk.getListOrEmpty("block_entities"); Set<BlockPos> there = new HashSet<>(); int before = entities.size();
    for (Tag entry : entities) { CompoundTag entity = (CompoundTag)entry; there.add(new BlockPos(entity.getIntOr("x", 0), entity.getIntOr("y", 0), entity.getIntOr("z", 0))); }
    int cx = chunk.getIntOr("xPos", 0) * 16, cz = chunk.getIntOr("zPos", 0) * 16;
    for (Tag entry : chunk.getListOrEmpty("sections")) {
      CompoundTag section = (CompoundTag)entry; int floor = section.getByteOr("Y", (byte)0) * 16;
      boolean some = false;
      for (Tag saved : section.getCompoundOrEmpty("block_states").getListOrEmpty("palette")) some |= state((CompoundTag)saved).hasBlockEntity();
      if (some) for (int i = 0; i < 4096; i++) {
        BlockPos pos = new BlockPos(cx + (i & 15), floor + (i >> 8), cz + (i >> 4 & 15));
        BlockState state = there.contains(pos) ? null : state(stateAt(chunk, pos.getX(), pos.getY(), pos.getZ()));
        if (state == null || !state.hasBlockEntity() || ((EntityBlock)state.getBlock()).newBlockEntity(pos, state) == null) continue;
        CompoundTag entity = new CompoundTag(); entity.putString("id", BuiltInRegistries.BLOCK_ENTITY_TYPE.getKey(((EntityBlock)state.getBlock()).newBlockEntity(pos, state).getType()).toString());
        entity.putInt("x", pos.getX()); entity.putInt("y", pos.getY()); entity.putInt("z", pos.getZ()); entities.add(entity);
      }
    }
    if (entities.size() > before) chunk.put("block_entities", entities);
    return entities.size() > before;
  }
}
