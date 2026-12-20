// The game's own encodings of item stacks, for item-components.mjs: each case a stack, its save (ItemStack.CODEC: NBT,
// base64) and its network form (ItemStack.OPTIONAL_STREAM_CODEC: hex), the data-driven registries in the order a server
// sends them (its data pack's files by name), then one line per stack: every item's own components put on another item
// (a stick, else paper) and taken away from it, the creative tabs' stacks, and values for what no item has of itself
// (HAND: SNBT read by each component's own codec). Run on the official 1.21.4 server, its names given back (RemapServer).
//   java -cp <dir>:<the server's class path> ItemComponentCases <out.jsonl>
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.stream.*;
import com.mojang.serialization.*;
import io.netty.buffer.*;
import net.minecraft.SharedConstants;
import net.minecraft.core.*;
import net.minecraft.core.component.*;
import net.minecraft.core.registries.*;
import net.minecraft.data.registries.VanillaRegistries;
import net.minecraft.nbt.*;
import net.minecraft.network.RegistryFriendlyByteBuf;
import net.minecraft.resources.*;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.flag.FeatureFlags;
import net.minecraft.world.item.*;

public class ItemComponentCases {
  static RegistryAccess.Frozen access;
  static RegistryOps<Tag> ops;
  static PrintWriter out;
  static Set<String> seen = new HashSet<>();
  static int count;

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
      // (a server's: its data pack's files, in their names' order)
      vanilla.lookupOrThrow((ResourceKey)key).listElements().sorted(Comparator.comparing((Holder.Reference h) -> h.key().location().toString()))
        .forEach(h -> r.register(((Holder.Reference)h).key(), ((Holder.Reference)h).value(), RegistrationInfo.BUILT_IN));
      r.freeze();
      registries.add(r);
    }
    access = new RegistryAccess.ImmutableRegistryAccess(registries).freeze();
    ops = access.createSerializationContext(NbtOps.INSTANCE);
  }

  static String hex(ByteBuf b) { byte[] a = new byte[b.readableBytes()]; b.getBytes(b.readerIndex(), a); return HexFormat.of().formatHex(a); }
  static String b64(CompoundTag tag) throws IOException {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    NbtIo.write(tag, new DataOutputStream(bytes));
    return Base64.getEncoder().encodeToString(bytes.toByteArray());
  }
  static String esc(String s) { return s.replace("\\", "\\\\").replace("\"", "\\\""); }

  static void emit(String source, ItemStack stack) throws IOException {
    if (stack.isEmpty()) return;
    Tag saved = ItemStack.CODEC.encodeStart(ops, stack).getOrThrow();
    String key = saved.toString();
    if (!seen.add(key)) return;
    ByteBuf buf = Unpooled.buffer();
    ItemStack.OPTIONAL_STREAM_CODEC.encode(new RegistryFriendlyByteBuf(buf, access), stack);
    // (the network form read back: the same stack)
    ItemStack back = ItemStack.OPTIONAL_STREAM_CODEC.decode(new RegistryFriendlyByteBuf(Unpooled.wrappedBuffer(buf.copy()), access));
    if (!ItemStack.matches(back, stack)) throw new IllegalStateException("network round trip " + key);
    String types = stack.getComponentsPatch().entrySet().stream().map(e -> (e.getValue().isPresent() ? "" : "!") + BuiltInRegistries.DATA_COMPONENT_TYPE.getKey(e.getKey()).getPath()).sorted().collect(Collectors.joining(","));
    out.println("{\"source\":\"" + esc(source) + "\",\"components\":\"" + types + "\",\"nbt\":\"" + b64((CompoundTag)saved) + "\",\"net\":\"" + hex(buf) + "\"}");
    count++;
  }

  /** `item` with component `type` = the SNBT `value` (its codec's reading of it) */
  @SuppressWarnings({"unchecked", "rawtypes"})
  static void hand(String item, String type, String snbt) throws Exception {
    DataComponentType t = BuiltInRegistries.DATA_COMPONENT_TYPE.getValue(ResourceLocation.parse(type));
    Tag tag = TagParser.parseTag("{v:" + snbt + "}").get("v");
    DataResult r = t.codecOrThrow().parse(ops, tag); if (r.error().isPresent()) throw new IllegalArgumentException(type + " " + snbt + ": " + r.error().get()); Object value = r.getOrThrow();
    ItemStack stack = new ItemStack(BuiltInRegistries.ITEM.getValue(ResourceLocation.parse(item)));
    stack.set(t, value);
    if (stack.getComponentsPatch().isEmpty()) throw new IllegalStateException("no patch: " + item + " " + type + " " + snbt);
    emit("hand " + type, stack);
  }

  @SuppressWarnings({"unchecked", "rawtypes"})
  public static void main(String[] args) throws Exception {
    build();
    out = new PrintWriter(Files.newBufferedWriter(Path.of(args[0])));
    // the data-driven registries' orders, as a server sends them
    StringBuilder orders = new StringBuilder("{");
    for (String name : List.of("enchantment", "trim_material", "trim_pattern", "banner_pattern", "jukebox_song", "instrument", "painting_variant", "wolf_variant", "damage_type")) {
      Registry r = (Registry)access.lookupOrThrow(ResourceKey.createRegistryKey(ResourceLocation.withDefaultNamespace(name)));
      List<String> names = new ArrayList<>(); for (int i = 0; i < r.size(); i++) names.add("\"" + r.getKey(r.byId(i)) + "\"");
      orders.append(orders.length() > 1 ? "," : "").append("\"").append(name).append("\":[").append(String.join(",", names)).append("]");
    }
    out.println("{\"orders\":" + orders.append("}") + "}");
    // every item's own components, on other items (a stick, else paper)
    Item[] bases = { Items.STICK, Items.PAPER };
    for (Item item : BuiltInRegistries.ITEM) {
      for (TypedDataComponent<?> c : item.components()) {
        if (c.type().isTransient()) continue;
        for (Item base : bases) {
          ItemStack stack = new ItemStack(base);
          stack.set((DataComponentType)c.type(), c.value());
          if (stack.getComponentsPatch().isEmpty()) continue;
          emit("default " + BuiltInRegistries.ITEM.getKey(item), stack);
          break;
        }
      }
      // (and taken away: the item without it)
      ItemStack bare = new ItemStack(item);
      for (TypedDataComponent<?> c : item.components()) if (!c.type().isTransient()) { ItemStack s = bare.copy(); s.remove(c.type()); emit("removed " + BuiltInRegistries.ITEM.getKey(item), s); }
    }
    // the creative tabs
    CreativeModeTabs.tryRebuildTabContents(FeatureFlags.DEFAULT_FLAGS, true, access);
    for (CreativeModeTab tab : CreativeModeTabs.allTabs()) for (ItemStack stack : tab.getDisplayItems()) emit("creative", stack);
    // hand-made
    for (String[] h : HAND) {
      try { hand(h[0], h[1], h[2]); }
      catch (Exception e) { System.err.println("HAND FAILED " + String.join(" ", h) + ": " + e.getMessage()); }
    }
    out.close();
    System.err.println(count + " cases");
  }

  static final String[][] HAND = {
    { "minecraft:stone", "custom_data", "{a:1b,b:\"x\",c:[1,2],d:{e:1.5d}}" },
    { "minecraft:stone", "custom_name", "'{\"text\":\"Nom\",\"color\":\"red\",\"bold\":true}'" },
    { "minecraft:stone", "custom_name", "'\"Plain\"'" },
    { "minecraft:stone", "item_name", "'{\"translate\":\"item.minecraft.diamond\"}'" },
    { "minecraft:stone", "item_model", "\"minecraft:diamond\"" },
    { "minecraft:stone", "lore", "['{\"text\":\"Ligne\",\"italic\":false}','\"deux\"']" },
    { "minecraft:stone", "rarity", "\"epic\"" },
    { "minecraft:diamond_sword", "enchantments", "{levels:{\"minecraft:sharpness\":5,\"minecraft:looting\":3},show_in_tooltip:false}" },
    { "minecraft:diamond_sword", "enchantments", "{levels:{\"minecraft:mending\":1}}" },
    { "minecraft:stone", "can_place_on", "{predicates:[{blocks:\"minecraft:dirt\"},{blocks:[\"minecraft:stone\",\"minecraft:granite\"],state:{}}],show_in_tooltip:false}" },
    { "minecraft:diamond_pickaxe", "can_break", "{predicates:[{blocks:\"minecraft:oak_log\",state:{axis:\"y\"}},{blocks:\"minecraft:furnace\",nbt:{Items:[]}}]}" },
    { "minecraft:diamond_pickaxe", "can_break", "{blocks:\"minecraft:dirt\"}" },
    { "minecraft:stone", "attribute_modifiers", "{modifiers:[{type:\"minecraft:max_health\",id:\"minecraft:extra\",amount:4.0d,operation:\"add_value\",slot:\"head\"},{type:\"minecraft:movement_speed\",id:\"minecraft:fast\",amount:0.1d,operation:\"add_multiplied_total\"}],show_in_tooltip:false}" },
    { "minecraft:stone", "custom_model_data", "{floats:[1.0f,2.5f],flags:[1b,0b],strings:[\"a\"],colors:[16711680]}" },
    { "minecraft:stone", "hide_additional_tooltip", "{}" },
    { "minecraft:stone", "hide_tooltip", "{}" },
    { "minecraft:stone", "repair_cost", "7" },
    { "minecraft:stone", "enchantment_glint_override", "true" },
    { "minecraft:stone", "enchantment_glint_override", "false" },
    { "minecraft:arrow", "intangible_projectile", "{}" },
    { "minecraft:stone", "food", "{nutrition:3,saturation:1.5f,can_always_eat:true}" },
    { "minecraft:stone", "consumable", "{consume_seconds:2.0f,animation:\"drink\",sound:\"minecraft:entity.generic.drink\",has_consume_particles:false,on_consume_effects:[{type:\"minecraft:apply_effects\",effects:[{id:\"minecraft:speed\",amplifier:1b,duration:200,show_icon:true}],probability:0.5f},{type:\"minecraft:remove_effects\",effects:\"minecraft:poison\"},{type:\"minecraft:clear_all_effects\"},{type:\"minecraft:teleport_randomly\",diameter:8.0f},{type:\"minecraft:play_sound\",sound:{sound_id:\"minecraft:block.note_block.bell\",range:4.0f}}]}" },
    { "minecraft:stone", "use_remainder", "{id:\"minecraft:bowl\",count:2}" },
    { "minecraft:stone", "use_cooldown", "{seconds:3.0f,cooldown_group:\"minecraft:shared\"}" },
    { "minecraft:stone", "use_cooldown", "{seconds:1.0f}" },
    { "minecraft:stone", "damage_resistant", "{types:\"#minecraft:is_fire\"}" },
    { "minecraft:stone", "tool", "{rules:[{blocks:\"minecraft:stone\",speed:4.0f,correct_for_drops:true},{blocks:[\"minecraft:dirt\"]}],default_mining_speed:2.0f,damage_per_block:2}" },
    { "minecraft:stone", "enchantable", "{value:10}" },
    { "minecraft:stone", "equippable", "{slot:\"head\",equip_sound:\"minecraft:item.armor.equip_gold\",asset_id:\"minecraft:gold\",camera_overlay:\"minecraft:misc/pumpkinblur\",allowed_entities:\"minecraft:zombie\",dispensable:false,swappable:false,damage_on_hurt:false}" },
    { "minecraft:stone", "repairable", "{items:\"minecraft:diamond\"}" },
    { "minecraft:stone", "glider", "{}" },
    { "minecraft:stone", "tooltip_style", "\"minecraft:fancy\"" },
    { "minecraft:stone", "death_protection", "{death_effects:[{type:\"minecraft:clear_all_effects\"}]}" },
    { "minecraft:enchanted_book", "stored_enchantments", "{levels:{\"minecraft:efficiency\":4}}" },
    { "minecraft:leather_helmet", "dyed_color", "{rgb:16711680,show_in_tooltip:false}" },
    { "minecraft:leather_boots", "dyed_color", "255" },
    { "minecraft:filled_map", "map_color", "65280" },
    { "minecraft:filled_map", "map_id", "12" },
    { "minecraft:filled_map", "map_decorations", "{\"x\":{type:\"minecraft:target_x\",x:10.0d,z:20.0d,rotation:180.0f}}" },
    { "minecraft:crossbow", "charged_projectiles", "[{id:\"minecraft:arrow\",count:1},{id:\"minecraft:firework_rocket\",count:1,components:{\"minecraft:fireworks\":{flight_duration:2b}}}]" },
    { "minecraft:bundle", "bundle_contents", "[{id:\"minecraft:dirt\",count:12},{id:\"minecraft:diamond_sword\",count:1,components:{\"minecraft:damage\":5}}]" },
    { "minecraft:potion", "potion_contents", "{potion:\"minecraft:strong_healing\"}" },
    { "minecraft:potion", "potion_contents", "{custom_color:16711680,custom_effects:[{id:\"minecraft:jump_boost\",amplifier:2b,duration:600,ambient:true,show_particles:false,show_icon:false,hidden_effect:{id:\"minecraft:jump_boost\",amplifier:0b,duration:1200}}],custom_name:\"weird\"}" },
    { "minecraft:suspicious_stew", "suspicious_stew_effects", "[{id:\"minecraft:night_vision\",duration:100},{id:\"minecraft:blindness\"}]" },
    { "minecraft:writable_book", "writable_book_content", "{pages:[\"Page une\",\"\",\"Trois \\\"quoted\\\" <>&='\\\\ é 🎮\"]}" },
    { "minecraft:writable_book", "writable_book_content", "{pages:[{raw:\"Deux\",filtered:\"D...\"},{raw:\"x\"}]}" },
    { "minecraft:stone", "custom_name", "'{\"text\":\"<>&=\\\\u0027 \\\\\\\\ \\\\\" é\\\\n\"}'" },
    { "minecraft:stone", "custom_name", "'{\"translate\":\"chat.type.text\",\"with\":[\"Bob\",{\"text\":\"hi\",\"color\":\"gold\"}],\"extra\":[\"a\",{\"text\":\"b\",\"italic\":true}],\"hoverEvent\":{\"action\":\"show_text\",\"contents\":\"tip\"},\"clickEvent\":{\"action\":\"open_url\",\"value\":\"https://example.org\"},\"insertion\":\"ins\",\"font\":\"minecraft:uniform\",\"color\":\"#12ABef\"}'" },
    { "minecraft:stone", "custom_name", "'{\"text\":\"\",\"extra\":[{\"keybind\":\"key.jump\"},{\"score\":{\"name\":\"@p\",\"objective\":\"o\"}},{\"selector\":\"@e\",\"separator\":\", \"},{\"nbt\":\"Pos\",\"entity\":\"@s\",\"interpret\":true}]}'" },
    { "minecraft:written_book", "written_book_content", "{title:\"Titre\",author:\"Testeur\",generation:1,pages:['\"Bonjour\"','{\"text\":\"Rouge\",\"color\":\"red\"}'],resolved:true}" },
    { "minecraft:written_book", "written_book_content", "{title:{raw:\"T\",filtered:\"t\"},author:\"A\",pages:[{raw:'\"x\"',filtered:'\"y\"'}]}" },
    { "minecraft:diamond_chestplate", "trim", "{material:\"minecraft:gold\",pattern:\"minecraft:sentry\",show_in_tooltip:false}" },
    { "minecraft:diamond_chestplate", "trim", "{material:{asset_name:\"mine\",ingredient:\"minecraft:dirt\",description:'\"Mine\"'},pattern:{asset_id:\"minecraft:mine\",template_item:\"minecraft:dirt\",description:'\"Pat\"',decal:true}}" },
    { "minecraft:debug_stick", "debug_stick_state", "{\"minecraft:oak_stairs\":\"facing\"}" },
    { "minecraft:painting", "entity_data", "{id:\"minecraft:painting\",variant:\"minecraft:kebab\"}" },
    { "minecraft:axolotl_bucket", "bucket_entity_data", "{Variant:2,Age:-1000,Health:12.0f}" },
    { "minecraft:chest", "block_entity_data", "{id:\"minecraft:chest\",LootTable:\"minecraft:chests/simple_dungeon\"}" },
    { "minecraft:goat_horn", "instrument", "\"minecraft:dream_goat_horn\"" },
    { "minecraft:goat_horn", "instrument", "{sound_event:\"minecraft:item.goat_horn.sound.0\",use_duration:7.0f,range:256.0f,description:'\"Horn\"'}" },
    { "minecraft:ominous_bottle", "ominous_bottle_amplifier", "3" },
    { "minecraft:stone", "jukebox_playable", "{song:\"minecraft:pigstep\",show_in_tooltip:false}" },
    { "minecraft:stone", "jukebox_playable", "{song:{sound_event:\"minecraft:music_disc.cat\",description:'\"Mine\"',length_in_seconds:10.0f,comparator_output:3}}" },
    { "minecraft:knowledge_book", "recipes", "[\"minecraft:oak_planks\",\"minecraft:stick\"]" },
    { "minecraft:compass", "lodestone_tracker", "{target:{dimension:\"minecraft:overworld\",pos:[I;10,64,-20]},tracked:false}" },
    { "minecraft:compass", "lodestone_tracker", "{}" },
    { "minecraft:firework_star", "firework_explosion", "{shape:\"creeper\",colors:[I;255,65280],fade_colors:[I;16711680],has_trail:true,has_twinkle:true}" },
    { "minecraft:firework_rocket", "fireworks", "{flight_duration:3b,explosions:[{shape:\"star\",colors:[I;1]},{shape:\"burst\"}]}" },
    { "minecraft:player_head", "profile", "{name:\"Testeur\"}" },
    { "minecraft:player_head", "profile", "{name:\"Notch\",id:[I;1,2,3,4],properties:[{name:\"textures\",value:\"abc\",signature:\"sig\"},{name:\"other\",value:\"v\"}]}" },
    { "minecraft:player_head", "note_block_sound", "\"minecraft:block.note_block.harp\"" },
    { "minecraft:white_banner", "banner_patterns", "[{pattern:\"minecraft:creeper\",color:\"red\"},{pattern:\"minecraft:border\",color:\"black\"}]" },
    { "minecraft:white_banner", "banner_patterns", "[{pattern:{asset_id:\"minecraft:mine\",translation_key:\"block.minecraft.banner.mine\"},color:\"blue\"}]" },
    { "minecraft:shield", "base_color", "\"lime\"" },
    { "minecraft:decorated_pot", "pot_decorations", "[\"minecraft:angler_pottery_sherd\",\"minecraft:brick\",\"minecraft:heart_pottery_sherd\",\"minecraft:brick\"]" },
    { "minecraft:shulker_box", "container", "[{slot:0,item:{id:\"minecraft:dirt\",count:64}},{slot:26,item:{id:\"minecraft:written_book\",count:1,components:{\"minecraft:written_book_content\":{title:\"In\",author:\"A\",pages:['\"p\"']}}}}]" },
    { "minecraft:light", "block_state", "{level:\"5\"}" },
    { "minecraft:beehive", "bees", "[{entity_data:{id:\"minecraft:bee\",CustomName:'\"Buzz\"'},ticks_in_hive:100,min_ticks_in_hive:600}]" },
    { "minecraft:chest", "lock", "{components:{\"minecraft:custom_name\":'\"Key\"'}}" },
    { "minecraft:chest", "container_loot", "{loot_table:\"minecraft:chests/village/village_weaponsmith\",seed:12345L}" },
    { "minecraft:stone", "max_stack_size", "16" },
    { "minecraft:stone", "max_damage", "100" },
    { "minecraft:diamond_sword", "damage", "42" },
    { "minecraft:diamond_sword", "unbreakable", "{show_in_tooltip:false}" },
    { "minecraft:diamond_sword", "unbreakable", "{}" },
    { "minecraft:filled_map", "map_post_processing", "1" },
    { "minecraft:diamond_sword", "enchantments", "{levels:{\"minecraft:sharpness\":5,\"minecraft:looting\":3,\"minecraft:unbreaking\":3,\"minecraft:mending\":1,\"minecraft:fire_aspect\":2,\"minecraft:knockback\":2,\"minecraft:sweeping_edge\":3,\"minecraft:smite\":5,\"minecraft:bane_of_arthropods\":5,\"minecraft:vanishing_curse\":1}}" },
    { "minecraft:stone", "can_place_on", "{predicates:[{blocks:\"#minecraft:logs\"},{blocks:\"minecraft:repeater\",state:{delay:{min:\"2\",max:\"3\"},facing:\"north\"}},{blocks:\"minecraft:note_block\",state:{note:{min:\"5\"}}}]}" },
    { "minecraft:stone", "attribute_modifiers", "{modifiers:[{type:\"minecraft:armor\",id:\"a\",amount:1.0d,operation:\"add_multiplied_base\",slot:\"any\"},{type:\"minecraft:scale\",id:\"b\",amount:-0.5d,operation:\"add_multiplied_total\",slot:\"mainhand\"},{type:\"minecraft:luck\",id:\"c\",amount:2.0d,operation:\"add_value\",slot:\"offhand\"},{type:\"minecraft:gravity\",id:\"d\",amount:0.1d,operation:\"add_value\",slot:\"hand\"},{type:\"minecraft:step_height\",id:\"e\",amount:0.1d,operation:\"add_value\",slot:\"armor\"},{type:\"minecraft:jump_strength\",id:\"f\",amount:0.1d,operation:\"add_value\",slot:\"body\"}]}" },
    { "minecraft:stone", "equippable", "{slot:\"mainhand\"}" },
    { "minecraft:stone", "equippable", "{slot:\"offhand\",equip_sound:{sound_id:\"minecraft:custom.sound\",range:5.0f},allowed_entities:[\"minecraft:zombie\",\"minecraft:skeleton\"]}" },
    { "minecraft:stone", "consumable", "{animation:\"none\",consume_seconds:0.5f}" },
    { "minecraft:stone", "consumable", "{animation:\"brush\"}" },
    { "minecraft:stone", "consumable", "{animation:\"spear\",on_consume_effects:[{type:\"minecraft:remove_effects\",effects:[\"minecraft:poison\",\"minecraft:wither\"]}]}" },
    { "minecraft:potion", "potion_contents", "{potion:\"minecraft:long_turtle_master\",custom_effects:[{id:\"minecraft:luck\",amplifier:-1b,duration:-1},{id:\"minecraft:bad_omen\",duration:100,hidden_effect:{amplifier:1b,duration:200,hidden_effect:{duration:300}}}]}" },
    { "minecraft:tipped_arrow", "potion_contents", "{potion:\"minecraft:infested\"}" },
    { "minecraft:player_head", "profile", "{id:[I;-1,0,123,-456]}" },
    { "minecraft:compass", "lodestone_tracker", "{tracked:false}" },
    { "minecraft:compass", "lodestone_tracker", "{target:{dimension:\"minecraft:the_nether\",pos:[I;-1,-64,2]}}" },
    { "minecraft:chest", "container", "[{slot:3,item:{id:\"minecraft:shulker_box\",count:1,components:{\"minecraft:container\":[{slot:0,item:{id:\"minecraft:diamond\",count:5}}],\"minecraft:custom_name\":'\"Boîte\"'}}},{slot:7,item:{id:\"minecraft:bundle\",count:1,components:{\"minecraft:bundle_contents\":[{id:\"minecraft:arrow\",count:30}]}}}]" },
    { "minecraft:light", "block_state", "{level:\"5\",waterlogged:\"true\"}" },
    { "minecraft:beehive", "bees", "[{entity_data:{id:\"minecraft:bee\"},ticks_in_hive:1,min_ticks_in_hive:2},{entity_data:{id:\"minecraft:bee\",HasNectar:1b},ticks_in_hive:3,min_ticks_in_hive:4}]" },
    { "minecraft:stone", "use_remainder", "{id:\"minecraft:potion\",count:3,components:{\"minecraft:potion_contents\":{potion:\"minecraft:healing\"}}}" },
    { "minecraft:firework_rocket", "fireworks", "{flight_duration:-1b,explosions:[{shape:\"small_ball\",colors:[I;1,2,3],fade_colors:[I;4],has_trail:true},{shape:\"large_ball\",has_twinkle:true},{shape:\"star\"},{shape:\"creeper\"},{shape:\"burst\"}]}" },
    { "minecraft:diamond_chestplate", "trim", "{material:\"minecraft:netherite\",pattern:\"minecraft:wild\"}" },
    { "minecraft:diamond_chestplate", "trim", "{material:{asset_name:\"m2\",ingredient:\"minecraft:stone\",override_armor_assets:{\"minecraft:diamond\":\"m2_darker\"},description:{text:\"Rich\",color:\"red\"}},pattern:\"minecraft:coast\"}" },
    { "minecraft:goat_horn", "instrument", "{sound_event:{sound_id:\"minecraft:my.horn\",range:32.0f},use_duration:2.5f,range:64.0f,description:{translate:\"x\"}}" },
    { "minecraft:stone", "max_stack_size", "99" },
    { "minecraft:stick", "damage", "0" },
    { "minecraft:stone", "custom_data", "{list:[{a:1},{b:2}],longs:[L;1L,-2L],bytes:[B;1b,2b],empty:[],deep:{x:{y:{z:\"w\"}}},big:123456789012345L,f:0.1f,s:3s}" },
    { "minecraft:stone", "rarity", "\"rare\"" },
    { "minecraft:diamond_sword", "unbreakable", "{show_in_tooltip:true}" },
  };
}
