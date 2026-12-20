// What the game does with a stack's components when it places its block (BlockEntity.applyComponentsFromItemStack: the
// block entity's save) and what the block drops when broken (collectComponents, kept by its loot table's copy_components),
// for item-components.mjs: one line per case, the stack, the block entity and the item dropped (NBT, base64). Run on the
// official 1.21.4 server, its names given back (RemapServer).
//   java -cp <dir>:<the server's class path> BlockEntityCases <out.jsonl>
import java.io.*;
import java.nio.file.*;
import java.util.*;
import com.mojang.serialization.*;
import net.minecraft.SharedConstants;
import net.minecraft.core.*;
import net.minecraft.core.component.*;
import net.minecraft.core.registries.*;
import net.minecraft.data.registries.VanillaRegistries;
import net.minecraft.nbt.*;
import net.minecraft.resources.*;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.item.*;
import net.minecraft.world.level.block.*;
import net.minecraft.world.level.block.entity.*;
import net.minecraft.world.level.block.state.BlockState;

public class BlockEntityCases {
  static RegistryAccess.Frozen access;
  static RegistryOps<Tag> ops;
  static final BlockPos POS = new BlockPos(1, 2, 3);

  @SuppressWarnings({"unchecked", "rawtypes"})
  static void build() {
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();
    HolderLookup.Provider vanilla = VanillaRegistries.createLookup();
    List<Registry<?>> registries = new ArrayList<>();
    BuiltInRegistries.REGISTRY.forEach(registries::add);
    Set<ResourceLocation> builtIn = BuiltInRegistries.REGISTRY.keySet();
    for (ResourceKey<? extends Registry<?>> key : vanilla.listRegistryKeys().toList()) {
      if (builtIn.contains(key.location())) continue;
      MappedRegistry r = new MappedRegistry(key, Lifecycle.stable());
      vanilla.lookupOrThrow((ResourceKey)key).listElements().sorted(Comparator.comparing((Holder.Reference h) -> h.key().location().toString()))
        .forEach(h -> r.register(((Holder.Reference)h).key(), ((Holder.Reference)h).value(), RegistrationInfo.BUILT_IN));
      r.freeze();
      registries.add(r);
    }
    access = new RegistryAccess.ImmutableRegistryAccess(registries).freeze();
    ops = access.createSerializationContext(NbtOps.INSTANCE);
  }
  static String b64(CompoundTag tag) throws IOException {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    NbtIo.write(tag, new DataOutputStream(bytes));
    return Base64.getEncoder().encodeToString(bytes.toByteArray());
  }
  static Block block(String name) { return BuiltInRegistries.BLOCK.getValue(ResourceLocation.parse(name)); }
  /** the loot table's copy_components list of a block (its file in the jar) */
  static List<String> copied(Block block) throws IOException {
    // (a wall banner's, a wall head's: their standing block's, as the game drops them)
    String path = "/data/minecraft/loot_table/" + block.getLootTable().orElseThrow().location().getPath() + ".json";
    try (InputStream in = net.minecraft.server.Bootstrap.class.getResourceAsStream(path)) {
      if (in == null) return List.of();
      List<String> out = new ArrayList<>();
      String text = new String(in.readAllBytes());
      var m = java.util.regex.Pattern.compile("\"minecraft:copy_components\",\\s*\"include\":\\s*\\[([^\\]]*)\\]").matcher(text);
      while (m.find()) for (String s : m.group(1).split(",")) out.add(s.trim().replace("\"", ""));
      return out;
    }
  }

  @SuppressWarnings({"unchecked", "rawtypes"})
  public static void main(String[] args) throws Exception {
    build();
    PrintWriter out = new PrintWriter(Files.newBufferedWriter(Path.of(args[0])));
    // { block, item stack (SNBT, the save's form) }
    String[][] cases = {
      { "minecraft:red_banner", "{id:\"minecraft:red_banner\",count:1,components:{\"minecraft:banner_patterns\":[{pattern:\"minecraft:creeper\",color:\"black\"},{pattern:\"minecraft:border\",color:\"white\"}],\"minecraft:custom_name\":'\"Drapeau\"'}}" },
      { "minecraft:white_banner", "{id:\"minecraft:white_banner\",count:1,components:{\"minecraft:item_name\":'{\"translate\":\"block.minecraft.ominous_banner\"}',\"minecraft:rarity\":\"uncommon\",\"minecraft:hide_additional_tooltip\":{},\"minecraft:banner_patterns\":[{pattern:\"minecraft:rhombus\",color:\"cyan\"}]}}" },
      { "minecraft:blue_wall_banner", "{id:\"minecraft:blue_banner\",count:1,components:{\"minecraft:banner_patterns\":[{pattern:\"minecraft:globe\",color:\"yellow\"}]}}" },
      { "minecraft:shulker_box", "{id:\"minecraft:shulker_box\",count:1,components:{\"minecraft:container\":[{slot:0,item:{id:\"minecraft:dirt\",count:64}},{slot:26,item:{id:\"minecraft:diamond_sword\",count:1,components:{\"minecraft:damage\":3}}}],\"minecraft:custom_name\":'\"Boîte\"',\"minecraft:lock\":{items:\"minecraft:stick\"}}}" },
      { "minecraft:red_shulker_box", "{id:\"minecraft:red_shulker_box\",count:1,components:{\"minecraft:container_loot\":{loot_table:\"minecraft:chests/simple_dungeon\",seed:42L}}}" },
      { "minecraft:chest", "{id:\"minecraft:chest\",count:1,components:{\"minecraft:custom_name\":'{\"text\":\"Coffre\",\"color\":\"gold\"}',\"minecraft:container\":[{slot:3,item:{id:\"minecraft:apple\",count:2}}]}}" },
      { "minecraft:barrel", "{id:\"minecraft:barrel\",count:1,components:{\"minecraft:custom_name\":'\"Tonneau\"',\"minecraft:lore\":['\"ligne\"']}}" },
      { "minecraft:furnace", "{id:\"minecraft:furnace\",count:1,components:{\"minecraft:custom_name\":'\"Four\"'}}" },
      { "minecraft:hopper", "{id:\"minecraft:hopper\",count:1,components:{\"minecraft:container_loot\":{loot_table:\"minecraft:chests/igloo_chest\"}}}" },
      { "minecraft:decorated_pot", "{id:\"minecraft:decorated_pot\",count:1,components:{\"minecraft:pot_decorations\":[\"minecraft:angler_pottery_sherd\",\"minecraft:brick\",\"minecraft:heart_pottery_sherd\",\"minecraft:skull_pottery_sherd\"],\"minecraft:container\":[{slot:0,item:{id:\"minecraft:emerald\",count:12}}]}}" },
      { "minecraft:decorated_pot", "{id:\"minecraft:decorated_pot\",count:1}" },
      { "minecraft:beehive", "{id:\"minecraft:beehive\",count:1,components:{\"minecraft:bees\":[{entity_data:{id:\"minecraft:bee\"},ticks_in_hive:10,min_ticks_in_hive:600}],\"minecraft:block_state\":{honey_level:\"3\"}}}" },
      { "minecraft:player_head", "{id:\"minecraft:player_head\",count:1,components:{\"minecraft:profile\":{name:\"Testeur\"},\"minecraft:note_block_sound\":\"minecraft:block.note_block.bell\",\"minecraft:custom_name\":'\"Tête\"'}}" },
      { "minecraft:zombie_head", "{id:\"minecraft:zombie_head\",count:1,components:{\"minecraft:custom_name\":'\"Z\"'}}" },
      { "minecraft:chiseled_bookshelf", "{id:\"minecraft:chiseled_bookshelf\",count:1,components:{\"minecraft:container\":[{slot:1,item:{id:\"minecraft:book\",count:1}},{slot:5,item:{id:\"minecraft:written_book\",count:1,components:{\"minecraft:written_book_content\":{title:\"T\",author:\"A\",pages:['\"p\"']}}}}]}}" },
      { "minecraft:campfire", "{id:\"minecraft:campfire\",count:1,components:{\"minecraft:container\":[{slot:0,item:{id:\"minecraft:beef\",count:1}}]}}" },
      { "minecraft:beacon", "{id:\"minecraft:beacon\",count:1,components:{\"minecraft:custom_name\":'\"Phare\"',\"minecraft:lock\":{items:\"minecraft:diamond\"}}}" },
      { "minecraft:enchanting_table", "{id:\"minecraft:enchanting_table\",count:1,components:{\"minecraft:custom_name\":'\"Table\"'}}" },
      { "minecraft:oak_sign", "{id:\"minecraft:oak_sign\",count:1,components:{\"minecraft:custom_name\":'\"Panneau\"'}}" },
      { "minecraft:lectern", "{id:\"minecraft:lectern\",count:1,components:{\"minecraft:custom_name\":'\"Pupitre\"'}}" },
      { "minecraft:jukebox", "{id:\"minecraft:jukebox\",count:1,components:{\"minecraft:custom_name\":'\"Juke\"'}}" },
      { "minecraft:crafter", "{id:\"minecraft:crafter\",count:1,components:{\"minecraft:custom_name\":'\"Fabricant\"'}}" },
      { "minecraft:brewing_stand", "{id:\"minecraft:brewing_stand\",count:1,components:{\"minecraft:custom_name\":'\"Alambic\"',\"minecraft:container\":[{slot:3,item:{id:\"minecraft:nether_wart\",count:2}}]}}" },
      { "minecraft:dispenser", "{id:\"minecraft:dispenser\",count:1,components:{\"minecraft:custom_name\":'\"D\"',\"minecraft:enchantment_glint_override\":true}}" },
    };
    for (String[] c : cases) {
      Block block = block(c[0]);
      BlockState state = block.defaultBlockState();
      BlockEntity be = ((EntityBlock)block).newBlockEntity(POS, state);
      ItemStack stack = ItemStack.CODEC.parse(ops, TagParser.parseTag(c[1])).getOrThrow();
      be.applyComponentsFromItemStack(stack);
      CompoundTag saved = be.saveWithoutMetadata(access);
      ItemStack drop = new ItemStack(block.asItem());
      DataComponentMap collected = be.collectComponents();
      for (String type : copied(block)) {
        DataComponentType t = BuiltInRegistries.DATA_COMPONENT_TYPE.getValue(ResourceLocation.parse(type));
        if (collected.has(t)) drop.set(t, collected.get(t));
      }
      CompoundTag dropped = (CompoundTag)ItemStack.CODEC.encodeStart(ops, drop).getOrThrow();
      out.println("{\"block\":\"" + c[0] + "\",\"type\":\"" + BuiltInRegistries.BLOCK_ENTITY_TYPE.getKey(be.getType()).getPath() + "\",\"item\":\"" + b64((CompoundTag)ItemStack.CODEC.encodeStart(ops, stack).getOrThrow()) + "\",\"entity\":\"" + b64(saved) + "\",\"drop\":\"" + b64(dropped) + "\",\"copied\":\"" + String.join(",", copied(block)) + "\"}");
    }
    out.close();
  }
}
