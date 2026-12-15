import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.*;
import net.minecraft.commands.Commands;
import net.minecraft.server.WorldLoader;
import net.minecraft.server.packs.repository.ServerPacksSource;
import net.minecraft.server.permissions.LevelBasedPermissionSet;
import net.minecraft.util.Util;
import net.minecraft.world.level.WorldDataConfiguration;

/**
 * What the game's item tooltips are made from that is built into its code rather than sent to the client, as JSON on
 * stdout, read from the official server jar by reflection (no game code copied; its registries bootstrapped and read):
 * the potions (in their registry's order: an item's potion_contents names its potion by that index) with their effects,
 * the mob effects (registry order) with their category and the attribute modifiers each applies (an amplifier's amount
 * at amplifiers 0 and 1), the attributes (registry order: an attribute_modifiers entry names its attribute by that
 * index) with their sentiment, the dye colours' firework colours, the equipment slot groups' order, the player's base
 * attack damage and speed; the entity types (allowed in peaceful, data only an operator may set) and block entity types
 * (registry order, data only an operator may set); the tropical fish's patterns (network ids), common variants and default
 * variant; each item's default value of the data components named as arguments (a spear's attack_range,
 * kinetic_weapon, piercing_weapon…), field by field. tools/minecraft/item-tooltip-data.mjs runs it and writes the client's
 * table from it.
 * Run: java -cp <server jar>:<its libraries> DumpItemTooltipData.java [<component>…] (Java 25+).
 */
public class DumpItemTooltipData {
  static Object call(Object o, String name, Object... args) throws Exception {
    for (Method m : o.getClass().getMethods()) {
      if (m.getName().equals(name) && m.getParameterCount() == args.length) {
        m.setAccessible(true);
        return m.invoke(o, args);
      }
    }
    for (Class<?> c = o.getClass(); c != null; c = c.getSuperclass()) {
      for (Method m : c.getDeclaredMethods()) {
        if (m.getName().equals(name) && m.getParameterCount() == args.length) {
          m.setAccessible(true);
          return m.invoke(o, args);
        }
      }
    }
    throw new NoSuchMethodException(o.getClass() + "." + name);
  }

  static Object get(Object o, String field) throws Exception {
    for (Class<?> c = o.getClass(); c != null; c = c.getSuperclass()) {
      try {
        Field f = c.getDeclaredField(field);
        f.setAccessible(true);
        return f.get(o);
      } catch (NoSuchFieldException e) { /* the superclass's */ }
    }
    throw new NoSuchFieldException(o.getClass() + "." + field);
  }

  static Object staticField(String cls, String field) throws Exception {
    Field f = Class.forName(cls).getDeclaredField(field);
    f.setAccessible(true);
    return f.get(null);
  }

  static String q(Object s) {
    return '"' + String.valueOf(s).replace("\\", "\\\\").replace("\"", "\\\"") + '"';
  }

  static String num(double v) {
    if (v == (long) v) return Long.toString((long) v);
    // (the amounts are floats widened to doubles: their shortest float form)
    float f = (float) v;
    if ((double) f == v) return Float.toString(f);
    return Double.toString(v);
  }

  /** A registry entry's key path (minecraft:speed → speed), from the registry or the holder. */
  static String keyOf(Object registry, Object value) throws Exception {
    Object id = call(registry, "getKey", value);
    return String.valueOf(call(id, "getPath"));
  }

  /**
   * A component's value as JSON, field by field in its record's order (its network form's order): a record → an array of
   * its fields, an Optional → its value or null, a holder → its value, an enum → its serialized name, an identifier → its
   * string, a number or a boolean as such.
   */
  static String value(Object v) throws Exception {
    if (v == null) return "null";
    if (v instanceof Optional<?> o) return o.isPresent() ? value(o.get()) : "null";
    if (v instanceof Boolean || v instanceof Integer || v instanceof Long) return v.toString();
    if (v instanceof Float f) return num(f);
    if (v instanceof Double d) return num(d);
    if (v instanceof String s) return q(s);
    if (v instanceof Enum<?> e) {
      try {
        return q(call(e, "getSerializedName"));
      } catch (NoSuchMethodException none) {
        return q(e.name().toLowerCase(Locale.ROOT));
      }
    }
    if (Class.forName("net.minecraft.core.Holder").isInstance(v)) return value(call(v, "value"));
    if (v instanceof Record r) {
      StringBuilder sb = new StringBuilder("[");
      boolean first = true;
      for (java.lang.reflect.RecordComponent c : r.getClass().getRecordComponents()) {
        if (!first) sb.append(',');
        first = false;
        Method accessor = c.getAccessor();
        accessor.setAccessible(true);
        sb.append(value(accessor.invoke(r)));
      }
      return sb.append(']').toString();
    }
    if (v.getClass().getName().endsWith(".Identifier") || v.getClass().getName().endsWith(".ResourceLocation")) return q(v);
    throw new IllegalArgumentException("no JSON form for " + v.getClass());
  }

  /** A dye's firework colour: the dye's own, from 26.4 the firework explosion's table of them */
  static Object fireworkColor(Object dye) throws Exception {
    try {
      return call(dye, "getFireworkColor");
    } catch (NoSuchMethodException from26_4) {
      return Class.forName("net.minecraft.world.item.component.FireworkExplosion").getMethod("defaultFireworkTint", dye.getClass()).invoke(null, dye);
    }
  }

  /** A tropical fish variant: [pattern, base colour, pattern colour] */
  static String fishVariant(Object variant) throws Exception {
    return "[" + q(call(call(variant, "pattern"), "getSerializedName")) + "," + q(call(call(variant, "baseColor"), "getName")) + ","
      + q(call(call(variant, "patternColor"), "getName")) + "]";
  }

  public static void main(String[] args) throws Exception {
    // (the game's bootstrap sends System.out to its log: the JSON goes to the real stdout)
    java.io.PrintStream out = System.out;
    Class.forName("net.minecraft.SharedConstants").getMethod("tryDetectVersion").invoke(null);
    Class.forName("net.minecraft.server.Bootstrap").getMethod("bootStrap").invoke(null);
    String reg = "net.minecraft.core.registries.BuiltInRegistries";
    Object potions = staticField(reg, "POTION"), effects = staticField(reg, "MOB_EFFECT"), attributes = staticField(reg, "ATTRIBUTE");
    StringBuilder sb = new StringBuilder("{");

    // ---- the potions, in id order: [registry name, its own name (an item's name key: long_swiftness is swiftness),
    // [[effect, duration, amplifier]...]]
    sb.append("\"potions\":[");
    boolean first = true;
    for (Object potion : (Iterable<?>) potions) {
      if (!first) sb.append(',');
      first = false;
      sb.append('[').append(q(keyOf(potions, potion))).append(',').append(q(call(potion, "name"))).append(",[");
      boolean f2 = true;
      for (Object instance : (List<?>) call(potion, "getEffects")) {
        if (!f2) sb.append(',');
        f2 = false;
        Object effect = call(call(instance, "getEffect"), "value");
        sb.append('[').append(q(keyOf(effects, effect))).append(',').append(call(instance, "getDuration"))
          .append(',').append(call(instance, "getAmplifier")).append(']');
      }
      sb.append("]]");
    }

    // ---- the effects, in id order: [name, category, [[attribute, amount at 0, amount at 1, operation]...]]
    sb.append("],\"effects\":[");
    first = true;
    for (Object effect : (Iterable<?>) effects) {
      if (!first) sb.append(',');
      first = false;
      sb.append('[').append(q(keyOf(effects, effect))).append(',')
        .append(q(String.valueOf(call(effect, "getCategory")).toLowerCase(Locale.ROOT))).append(",[");
      Map<String, double[]> amounts = new LinkedHashMap<>();
      Map<String, String> operations = new HashMap<>();
      for (int amplifier = 0; amplifier < 2; amplifier++) {
        final int a = amplifier;
        call(effect, "createModifiers", amplifier, (java.util.function.BiConsumer<Object, Object>) (holder, modifier) -> {
          try {
            String attribute = keyOf(attributes, call(holder, "value"));
            amounts.computeIfAbsent(attribute, k -> new double[2])[a] = (Double) call(modifier, "amount");
            operations.put(attribute, String.valueOf(call(call(modifier, "operation"), "getSerializedName")));
          } catch (Exception e) {
            throw new RuntimeException(e);
          }
        });
      }
      boolean f2 = true;
      for (Map.Entry<String, double[]> e : amounts.entrySet()) {
        if (!f2) sb.append(',');
        f2 = false;
        sb.append('[').append(q(e.getKey())).append(',').append(num(e.getValue()[0])).append(',')
          .append(num(e.getValue()[1])).append(',').append(q(operations.get(e.getKey()))).append(']');
      }
      sb.append("]]");
    }

    // ---- the attributes, in id order: [name, sentiment, description key]
    sb.append("],\"attributes\":[");
    first = true;
    for (Object attribute : (Iterable<?>) attributes) {
      if (!first) sb.append(',');
      first = false;
      sb.append('[').append(q(keyOf(attributes, attribute))).append(',')
        .append(q(String.valueOf(get(attribute, "sentiment")).toLowerCase(Locale.ROOT))).append(',')
        .append(q(call(attribute, "getDescriptionId"))).append(']');
    }

    // ---- the dye colours (their ids' order): [name, firework colour]
    sb.append("],\"dyes\":[");
    first = true;
    for (Object dye : (Object[]) Class.forName("net.minecraft.world.item.DyeColor").getMethod("values").invoke(null)) {
      if (!first) sb.append(',');
      first = false;
      sb.append('[').append(q(call(dye, "getName"))).append(',').append(fireworkColor(dye)).append(']');
    }

    // ---- the equipment slot groups, in the order the tooltip lists them
    sb.append("],\"slotGroups\":[");
    first = true;
    for (Object group : (Object[]) Class.forName("net.minecraft.world.entity.EquipmentSlotGroup").getMethod("values").invoke(null)) {
      if (!first) sb.append(',');
      first = false;
      sb.append(q(call(group, "getSerializedName")));
    }

    // ---- the player's base attack damage and speed (the tooltip adds them to the item's base modifiers)
    Object supplier = call(Class.forName("net.minecraft.world.entity.player.Player").getMethod("createAttributes").invoke(null), "build");
    String attrs = "net.minecraft.world.entity.ai.attributes.Attributes";
    sb.append("],\"playerBase\":{\"attack_damage\":")
      .append(num((Double) call(supplier, "getBaseValue", staticField(attrs, "ATTACK_DAMAGE"))))
      .append(",\"attack_speed\":")
      .append(num((Double) call(supplier, "getBaseValue", staticField(attrs, "ATTACK_SPEED"))))
      .append("},\"baseModifierIds\":[")
      .append(q(staticField("net.minecraft.world.item.Item", "BASE_ATTACK_DAMAGE_ID"))).append(',')
      .append(q(staticField("net.minecraft.world.item.Item", "BASE_ATTACK_SPEED_ID"))).append("]");

    // ---- the entity types (registry order): [name, allowed in peaceful (a spawn egg's "Disabled in Peaceful"), only an
    // operator may set its data (a spawn egg's operator warning)]
    Object entityTypes = staticField(reg, "ENTITY_TYPE");
    sb.append(",\"entityTypes\":[");
    first = true;
    for (Object type : (Iterable<?>) entityTypes) {
      if (!first) sb.append(',');
      first = false;
      sb.append('[').append(q(keyOf(entityTypes, type))).append(',').append(call(type, "isAllowedInPeaceful")).append(',')
        .append(call(type, "onlyOpCanSetNbt")).append(']');
    }

    // ---- the block entity types (registry order: a block_entity_data component names its type by that index): [name,
    // only an operator may set its data (a block item's operator warning)]
    Object blockEntityTypes = staticField(reg, "BLOCK_ENTITY_TYPE");
    sb.append("],\"blockEntityTypes\":[");
    first = true;
    for (Object type : (Iterable<?>) blockEntityTypes) {
      if (!first) sb.append(',');
      first = false;
      sb.append('[').append(q(keyOf(blockEntityTypes, type))).append(',').append(call(type, "onlyOpCanSetNbt")).append(']');
    }

    // ---- the tropical fish: its patterns [name, network id (packed: its size, its index << 8)], its common variants in
    // order [pattern, base colour, pattern colour] (a bucket of one is named entity.minecraft.tropical_fish.predefined.<index>),
    // its default variant
    String fish = "net.minecraft.world.entity.animal.fish.TropicalFish";
    sb.append("],\"tropicalFishPatterns\":[");
    first = true;
    for (Object pattern : (Object[]) Class.forName(fish + "$Pattern").getMethod("values").invoke(null)) {
      if (!first) sb.append(',');
      first = false;
      sb.append('[').append(q(call(pattern, "getSerializedName"))).append(',').append(call(pattern, "getPackedId")).append(']');
    }
    sb.append("],\"tropicalFishVariants\":[");
    first = true;
    for (Object variant : (List<?>) staticField(fish, "COMMON_VARIANTS")) {
      if (!first) sb.append(',');
      first = false;
      sb.append(fishVariant(variant));
    }
    sb.append("],\"tropicalFishDefault\":").append(fishVariant(staticField(fish, "DEFAULT_VARIANT")));

    // ---- each item's default value of the components named in args (those of them this version has), field by field:
    // {component: {item: value}}; the client acts on them (a spear's reach, stab, charge, swing, use) and a server never
    // sends a stack's defaults
    Object componentTypes = staticField(reg, "DATA_COMPONENT_TYPE"), items = staticField(reg, "ITEM");
    if (args.length > 0) {
      // (the items' components are bound to the registries once the vanilla data pack is loaded, as a dedicated server
      // loads a world's: DumpCreativeTabs.java)
      WorldLoader.PackConfig packConfig = new WorldLoader.PackConfig(ServerPacksSource.createVanillaTrustedRepository(), WorldDataConfiguration.DEFAULT, false, true);
      WorldLoader.InitConfig init = new WorldLoader.InitConfig(packConfig, Commands.CommandSelection.DEDICATED, LevelBasedPermissionSet.GAMEMASTER);
      Util.blockUntilDone(executor -> WorldLoader.load(init,
        context -> new WorldLoader.DataLoadOutput<Void>(null, context.datapackDimensions()),
        (resources, serverResources, layers, cookie) -> {
          serverResources.updateComponentsAndStaticRegistryTags();
          resources.close();
          return null;
        }, Util.backgroundExecutor(), executor)).get();
    }
    sb.append(",\"componentDefaults\":{");
    first = true;
    for (String name : args) {
      Object type = null;
      for (Object t : (Iterable<?>) componentTypes) if (keyOf(componentTypes, t).equals(name)) type = t;
      if (type == null) continue;
      if (!first) sb.append(',');
      first = false;
      sb.append(q(name)).append(":{");
      boolean f2 = true;
      for (Object item : (Iterable<?>) items) {
        Object v = call(call(item, "components"), "get", type);
        if (v == null) continue;
        if (!f2) sb.append(',');
        f2 = false;
        sb.append(q(keyOf(items, item))).append(':').append(value(v));
      }
      sb.append('}');
    }
    sb.append("}}");
    out.println(sb);
  }
}
