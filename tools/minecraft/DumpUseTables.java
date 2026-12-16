import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.serialization.JsonOps;
import java.io.PrintStream;
import java.lang.reflect.Field;
import java.util.*;
import net.minecraft.SharedConstants;
import net.minecraft.commands.Commands;
import net.minecraft.core.Holder;
import net.minecraft.core.Registry;
import net.minecraft.core.RegistryAccess;
import net.minecraft.core.component.BlockTransformer;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.RegistryOps;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.Bootstrap;
import net.minecraft.server.WorldLoader;
import net.minecraft.server.packs.repository.PackRepository;
import net.minecraft.server.packs.repository.ServerPacksSource;
import net.minecraft.server.permissions.LevelBasedPermissionSet;
import net.minecraft.sounds.SoundEvent;
import net.minecraft.tags.TagKey;
import net.minecraft.util.Util;
import net.minecraft.world.item.BucketItem;
import net.minecraft.world.item.HoneycombItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.MobBucketItem;
import net.minecraft.world.item.SolidBucketItem;
import net.minecraft.world.level.WorldDataConfiguration;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.BucketPickup;
import net.minecraft.world.level.block.ButtonBlock;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.FenceGateBlock;
import net.minecraft.world.level.block.FireBlock;
import net.minecraft.world.level.block.SimpleWaterloggedBlock;
import net.minecraft.world.level.block.TrapDoorBlock;
import net.minecraft.world.level.block.state.properties.BlockSetType;
import net.minecraft.world.level.block.state.properties.WoodType;
import net.minecraft.world.level.levelgen.feature.stateproviders.BlockStateProvider;
import net.minecraft.world.level.material.Fluids;

/**
 * What the game's client runs when its player uses a block or an item on a block (MultiPlayerGameMode.performUseItemOn,
 * useItem), as data, as JSON on stdout — the tables the web client predicts those uses from, with their sounds:
 * - the block transformers (axes stripping, scraping and waxing off; hoes tilling; shovels flattening): the
 *   minecraft:block_transformer registry of the vanilla data pack, each entry in the game's own codec
 *   (BlockTransformer.DIRECT_CODEC, as its server sends it in registry_data), the block_state_provider registry's entries
 *   likewise, and the items whose default components name one (the block_transformer component);
 * - honeycomb's waxing (HoneycombItem.WAXABLES);
 * - the doors', trapdoors' and buttons' block set types (whether a hand opens them, their sound events), the fence gates'
 *   wood types (their sound events);
 * - the buckets: each bucket item's fluid and its emptying sound (BucketItem, MobBucketItem), the solid buckets' block and
 *   place sound (SolidBucketItem), the blocks a bucket picks up and their pickup sound (BucketPickup; the waterloggable
 *   blocks: one entry, "waterlogged");
 * - the blocks fire burns (FireBlock's ignite odds above 0: a fire placed takes its sides from them);
 * - the block and item tags those rules read.
 * The registries and tags are the vanilla data pack's, loaded as a dedicated server loads a world's (WorldLoader); the
 * rest is read from the game's own objects, by reflection where a field is private. No game code copied.
 * tools/minecraft/use-tables.mjs runs it and writes the client's table from it.
 * Run: java -cp <server jar>:<its libraries> DumpUseTables.java (Java 25+).
 */
public class DumpUseTables {
  static final String[] BLOCK_TAGS = {
    "air", "turns_into_farmland", "turns_into_dirt_path", "soul_fire_base_blocks", "candles", "candle_cakes", "campfires"
  };
  static final String[] ITEM_TAGS = { "douses_campfires" };

  static String id(Object key) {
    String s = key.toString();
    return s.startsWith("minecraft:") ? s.substring("minecraft:".length()) : s;
  }

  static String sound(SoundEvent event) {
    return id(event.location());
  }

  static String sound(Holder<SoundEvent> event) {
    return sound(event.value());
  }

  /** a field that holds a sound event (up to 26.3) or its holder (26.4) */
  static String soundField(Object o, String name) throws Exception {
    Object value = field(o, name);
    return sound(value instanceof Holder<?> holder ? (SoundEvent) holder.value() : (SoundEvent) value);
  }

  static Object field(Object o, String name) throws Exception {
    for (Class<?> c = o.getClass(); c != null; c = c.getSuperclass()) {
      try {
        Field f = c.getDeclaredField(name);
        f.setAccessible(true);
        return f.get(o);
      } catch (NoSuchFieldException e) {
        // (a superclass's)
      }
    }
    throw new NoSuchFieldException(o.getClass() + "." + name);
  }

  static JsonArray array(Object... values) {
    JsonArray a = new JsonArray();
    for (Object v : values) {
      if (v instanceof Boolean b) a.add(b);
      else a.add(String.valueOf(v));
    }
    return a;
  }

  static <T> JsonObject registry(RegistryAccess access, ResourceKey<? extends Registry<T>> key,
      com.mojang.serialization.Codec<T> codec, RegistryOps<JsonElement> ops) {
    JsonObject out = new JsonObject();
    Registry<T> registry = access.lookupOrThrow(key);
    // (in the registry's order: the order its server sends it in)
    for (int i = 0; i < registry.size(); i++) {
      T value = registry.byId(i);
      out.add(id(registry.getKey(value)), codec.encodeStart(ops, value).getOrThrow());
    }
    return out;
  }

  public static void main(String[] args) throws Exception {
    // (the game's bootstrap sends System.out to its log: the JSON goes to the real stdout)
    PrintStream out = System.out;
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();

    // ---- the vanilla data pack's registries and tags, loaded as a dedicated server loads a world's
    PackRepository packs = ServerPacksSource.createVanillaTrustedRepository();
    WorldLoader.PackConfig packConfig = new WorldLoader.PackConfig(packs, WorldDataConfiguration.DEFAULT, false, true);
    WorldLoader.InitConfig init = new WorldLoader.InitConfig(packConfig, Commands.CommandSelection.DEDICATED, LevelBasedPermissionSet.GAMEMASTER);
    RegistryAccess.Frozen access = Util.blockUntilDone(executor -> WorldLoader.load(init,
      context -> new WorldLoader.DataLoadOutput<Void>(null, context.datapackDimensions()),
      (resources, serverResources, layers, cookie) -> {
        serverResources.updateComponentsAndStaticRegistryTags();
        resources.close();
        return layers.compositeAccess();
      }, Util.backgroundExecutor(), executor)).get();
    RegistryOps<JsonElement> ops = RegistryOps.create(JsonOps.INSTANCE, access);

    JsonObject root = new JsonObject();
    root.addProperty("version", SharedConstants.getCurrentVersion().name());
    root.add("transformers", registry(access, Registries.BLOCK_TRANSFORMER, BlockTransformer.DIRECT_CODEC, ops));
    root.add("providers", registry(access, Registries.BLOCK_STATE_PROVIDER, BlockStateProvider.DIRECT_CODEC, ops));

    // ---- the items whose default components name a block transformer
    JsonObject items = new JsonObject();
    JsonObject buckets = new JsonObject();
    JsonObject solidBuckets = new JsonObject();
    for (Item item : BuiltInRegistries.ITEM) {
      String name = id(BuiltInRegistries.ITEM.getKey(item));
      Holder<BlockTransformer> transformer = item.components().get(DataComponents.BLOCK_TRANSFORMER);
      if (transformer != null) {
        items.addProperty(name, transformer.unwrapKey().map(k -> id(k.identifier())).orElseThrow(
          () -> new IllegalStateException(name + ": an inline block transformer")));
      }
      if (item instanceof SolidBucketItem solid) {
        solidBuckets.add(name, array(id(BuiltInRegistries.BLOCK.getKey(solid.getBlock())), soundField(solid, "placeSound")));
      } else if (item instanceof BucketItem bucket) {
        Object content = field(bucket, "content");
        if (content == Fluids.EMPTY) continue;
        String fluid = id(BuiltInRegistries.FLUID.getKey((net.minecraft.world.level.material.Fluid) content));
        // (BucketItem.playEmptySound: lava's or the bucket's; a mob's bucket: its own, NEUTRAL)
        String empty = item instanceof MobBucketItem mob ? soundField(mob, "emptySound")
          : fluid.equals("lava") ? "item.bucket.empty_lava" : "item.bucket.empty";
        buckets.add(name, array(fluid, empty, item instanceof MobBucketItem));
      }
    }
    root.add("items", items);
    root.add("buckets", buckets);
    root.add("solidBuckets", solidBuckets);

    // ---- honeycomb
    JsonObject waxables = new JsonObject();
    for (Map.Entry<Block, Block> e : new TreeMap<String, Map.Entry<Block, Block>>() {{
      for (Map.Entry<Block, Block> x : HoneycombItem.WAXABLES.get().entrySet()) put(id(BuiltInRegistries.BLOCK.getKey(x.getKey())), x);
    }}.values()) {
      waxables.addProperty(id(BuiltInRegistries.BLOCK.getKey(e.getKey())), id(BuiltInRegistries.BLOCK.getKey(e.getValue())));
    }
    root.add("waxables", waxables);

    // ---- doors, trapdoors, buttons, fence gates; bucket pickups; fire
    JsonObject doors = new JsonObject(), trapdoors = new JsonObject(), buttons = new JsonObject(), gates = new JsonObject();
    JsonObject pickups = new JsonObject();
    JsonArray flammable = new JsonArray();
    FireBlock fire = (FireBlock) net.minecraft.world.level.block.Blocks.FIRE;
    @SuppressWarnings("unchecked")
    Map<Block, Integer> igniteOdds = (Map<Block, Integer>) field(fire, "igniteOdds");
    String waterlogged = null;
    for (Block block : BuiltInRegistries.BLOCK) {
      String name = id(BuiltInRegistries.BLOCK.getKey(block));
      if (block instanceof DoorBlock door) {
        BlockSetType t = door.type();
        doors.add(name, array(sound(t.doorOpen()), sound(t.doorClose()), t.canOpenByHand()));
      } else if (block instanceof TrapDoorBlock) {
        BlockSetType t = (BlockSetType) field(block, "type");
        trapdoors.add(name, array(sound(t.trapdoorOpen()), sound(t.trapdoorClose()), t.canOpenByHand()));
      } else if (block instanceof ButtonBlock) {
        BlockSetType t = (BlockSetType) field(block, "type");
        buttons.add(name, array(sound(t.buttonClickOn()), sound(t.buttonClickOff())));
      } else if (block instanceof FenceGateBlock) {
        WoodType t = (WoodType) field(block, "type");
        gates.add(name, array(sound(t.fenceGateOpen()), sound(t.fenceGateClose())));
      }
      if (block instanceof BucketPickup pickup) {
        String s = pickup.getPickupSound().map(DumpUseTables::sound).orElse("");
        if (block instanceof SimpleWaterloggedBlock) {
          // (every waterloggable block: the interface's sound, unless a block has its own)
          if (waterlogged == null) waterlogged = s;
          if (!s.equals(waterlogged)) pickups.addProperty(name, s);
        } else {
          pickups.addProperty(name, s);
        }
      }
      if (igniteOdds.getOrDefault(block, 0) > 0) flammable.add(name);
    }
    pickups.addProperty("waterlogged", waterlogged);
    root.add("doors", doors);
    root.add("trapdoors", trapdoors);
    root.add("buttons", buttons);
    root.add("fenceGates", gates);
    root.add("pickups", pickups);
    root.add("flammable", flammable);

    // ---- the tags those rules read (a server that sends none of them: single player, older versions)
    JsonObject tags = new JsonObject(), blockTags = new JsonObject(), itemTags = new JsonObject();
    for (String t : BLOCK_TAGS) {
      JsonArray a = new JsonArray();
      BuiltInRegistries.BLOCK.getTagOrEmpty(TagKey.create(Registries.BLOCK, net.minecraft.resources.Identifier.withDefaultNamespace(t)))
        .forEach(h -> a.add(id(h.unwrapKey().orElseThrow().identifier())));
      blockTags.add(t, a);
    }
    for (String t : ITEM_TAGS) {
      JsonArray a = new JsonArray();
      BuiltInRegistries.ITEM.getTagOrEmpty(TagKey.create(Registries.ITEM, net.minecraft.resources.Identifier.withDefaultNamespace(t)))
        .forEach(h -> a.add(id(h.unwrapKey().orElseThrow().identifier())));
      itemTags.add(t, a);
    }
    tags.add("block", blockTags);
    tags.add("item", itemTags);
    root.add("tags", tags);

    out.println(root);
    out.flush();
    System.exit(0);
  }
}
