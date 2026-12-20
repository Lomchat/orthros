import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/**
 * What the browser's single player (Space Squid, the client's dependency @zardoy/flying-squid) needs to know of each
 * block to run redstone as the game does, as JSON, read from the game's own server classes (no game code copied; its
 * registries built by its own bootstrap, read by reflection). The server of a version before 26.1 is obfuscated: each
 * class, field and method is found by its Mojang name in the version's ProGuard mappings (server.txt).
 * Output (tools/minecraft/lock.json client.redstoneTables), for the version's global block state ids:
 *   { "version",
 *     "states": the bits below for each state id, as runs "<bits in base 36>*<count in base 36>" joined by ",",
 *       1 BlockState.isRedstoneConductor, 2..64 isFaceSturdy (SupportType.FULL) of DOWN UP NORTH SOUTH WEST EAST,
 *       128 isFaceSturdy(UP, CENTER), 256 isFaceSturdy(UP, RIGID), 512 isSignalSource, 1024 hasAnalogOutputSignal,
 *       2048 isCollisionShapeFullBlock, 4096 canBeReplaced(), 8192 isFaceSturdy(DOWN, CENTER), 16384
 *       propagatesSkylightDown, 32768 getLightBlock of 15 (no light through it) — these two of the state without its water
 *       (waterlogged false), so that a block's runs stay whole
 *     "instruments": BlockState.instrument() of each state id, runs of the instrument's index in "instrumentList",
 *     "instrumentList": [ { "name", "sound", "tunable", "aboveNoteBlock", "custom" } ],
 *     "blockClasses": { <class' simple name>: its blocks' names joined by " " } (but Block's), "classes": { <class>:
 *       <its superclass> } up to Block,
 *     "setTypes": { <BlockSetType name>: { "byHand", "byWindCharge", "arrows", "plate": "everything"|"mobs", sounds } },
 *     "woodTypes": { <WoodType name>: { "gateOpen", "gateClose" } },
 *     "blockTypes": { <block>: { "setType" | "woodType", "ticks" (a button's), "maxWeight" (a weighted plate's) } },
 *     "pistons": what PistonBaseBlock.isPushable reads of each block (the same for all its states, checked):
 *       { "destroy" | "block" | "pushOnly" | "ignore": the blocks of that getPistonPushReaction (the others NORMAL),
 *         "unbreakable": those of getDestroySpeed -1, "blockEntity": those of hasBlockEntity — their names joined by " " } }
 * Run (Java 21+, the vanilla server's class path; the game's log goes to the console, the table to the file named):
 *   java -cp <server jar>:<its libraries> tools/minecraft/DumpRedstoneTables.java <server.txt> <out.json>
 */
public class DumpRedstoneTables {
  // ------------------------------------------------------------------ Mojang's names over the obfuscated classes
  static final Map<String, String> classes = new HashMap<>();
  static final Map<String, String> classesBack = new HashMap<>();
  /** "<named class>.<field>" -> obfuscated field */
  static final Map<String, String> fields = new HashMap<>();
  /** "<named class>.<method>(<named parameter types>)" -> obfuscated method */
  static final Map<String, String> methods = new HashMap<>();

  static void readMappings(Path file) throws Exception {
    String current = null;
    for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
      if (line.startsWith("#") || line.isBlank()) continue;
      if (!line.startsWith(" ")) {
        String[] parts = line.substring(0, line.length() - 1).split(" -> ");
        current = parts[0];
        classes.put(parts[0], parts[1]);
        classesBack.put(parts[1], parts[0]);
        continue;
      }
      String s = line.trim();
      if (s.startsWith("#")) continue;
      String[] parts = s.split(" -> ");
      String left = parts[0].replaceFirst("^\\d+:\\d+:", "");
      String name = left.substring(left.indexOf(' ') + 1).replaceFirst(":\\d+:\\d+$", "");
      if (name.contains("(")) methods.put(current + "." + name, parts[1]);
      else fields.put(current + "." + name, parts[1]);
    }
  }

  static Class<?> cls(String named) throws Exception {
    return switch (named) {
      case "int" -> int.class;
      case "boolean" -> boolean.class;
      default -> Class.forName(classes.getOrDefault(named, named));
    };
  }

  static String named(Class<?> c) {
    return classesBack.getOrDefault(c.getName(), c.getName());
  }

  /** a method of `owner` or of one of its supertypes, by its Mojang name and parameter types */
  static Method method(String owner, String name, String... params) throws Exception {
    String key = owner + "." + name + "(" + String.join(",", params) + ")";
    String obf = methods.get(key);
    if (obf == null) throw new IllegalStateException("no mapping for " + key);
    Class<?>[] types = new Class<?>[params.length];
    for (int i = 0; i < params.length; i++) types[i] = cls(params[i]);
    Method m = cls(owner).getDeclaredMethod(obf, types);
    m.setAccessible(true);
    return m;
  }

  static Field field(String owner, String name) throws Exception {
    String obf = fields.get(owner + "." + name);
    if (obf == null) throw new IllegalStateException("no mapping for " + owner + "." + name);
    Field f = cls(owner).getDeclaredField(obf);
    f.setAccessible(true);
    return f;
  }

  static Object get(String owner, String name, Object target) throws Exception {
    return field(owner, name).get(target);
  }

  // ------------------------------------------------------------------ the table
  static final String STATE = "net.minecraft.world.level.block.state.BlockBehaviour$BlockStateBase";
  static final String GETTER = "net.minecraft.world.level.BlockGetter", POS = "net.minecraft.core.BlockPos";
  static final String DIRECTION = "net.minecraft.core.Direction", SUPPORT = "net.minecraft.world.level.block.SupportType";
  static final String SET_TYPE = "net.minecraft.world.level.block.state.properties.BlockSetType";
  static final String WOOD_TYPE = "net.minecraft.world.level.block.state.properties.WoodType";

  static String sound(Object event) throws Exception {
    return method("net.minecraft.sounds.SoundEvent", "location").invoke(event).toString().replaceFirst("^minecraft:", "");
  }

  static String quote(String s) {
    return '"' + s.replace("\\", "\\\\").replace("\"", "\\\"") + '"';
  }

  /** runs of equal values: "<value>*<count>" in base 36, joined by commas */
  static String runs(int[] values) {
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < values.length; ) {
      int j = i;
      while (j < values.length && values[j] == values[i]) j++;
      if (sb.length() > 0) sb.append(',');
      sb.append(Integer.toString(values[i], 36));
      if (j - i > 1) sb.append('*').append(Integer.toString(j - i, 36));
      i = j;
    }
    return sb.toString();
  }

  public static void main(String[] args) throws Exception {
    readMappings(Path.of(args[0]));
    method("net.minecraft.SharedConstants", "tryDetectVersion").invoke(null);
    method("net.minecraft.server.Bootstrap", "bootStrap").invoke(null);
    Object version = method("net.minecraft.SharedConstants", "getCurrentVersion").invoke(null);
    String versionName = (String) method("net.minecraft.WorldVersion", "getName").invoke(version);

    Iterable<?> registry = (Iterable<?>) get("net.minecraft.core.registries.BuiltInRegistries", "BLOCK", null);
    Method getKey = method("net.minecraft.core.Registry", "getKey", "java.lang.Object");
    Method stateDefinition = method("net.minecraft.world.level.block.Block", "getStateDefinition");
    Method possibleStates = method("net.minecraft.world.level.block.state.StateDefinition", "getPossibleStates");
    Method getId = method("net.minecraft.world.level.block.Block", "getId", "net.minecraft.world.level.block.state.BlockState");
    Method conductor = method(STATE, "isRedstoneConductor", GETTER, POS);
    Method sturdy = method(STATE, "isFaceSturdy", GETTER, POS, DIRECTION, SUPPORT);
    Method signalSource = method(STATE, "isSignalSource");
    Method analog = method(STATE, "hasAnalogOutputSignal");
    Method fullBlock = method(STATE, "isCollisionShapeFullBlock", GETTER, POS);
    Method replaceable = method(STATE, "canBeReplaced");
    Method instrument = method(STATE, "instrument");
    Method skylightDown = method(STATE, "propagatesSkylightDown");
    Method lightBlock = method(STATE, "getLightBlock");
    String stateHolder = "net.minecraft.world.level.block.state.StateHolder", property = "net.minecraft.world.level.block.state.properties.Property";
    Method trySetValue = method(stateHolder, "trySetValue", property, "java.lang.Comparable");
    Object waterlogged = get("net.minecraft.world.level.block.state.properties.BlockStateProperties", "WATERLOGGED", null);
    Object empty = get("net.minecraft.world.level.EmptyBlockGetter", "INSTANCE", null);
    Object zero = get(POS, "ZERO", null);
    Object[] directions = (Object[]) cls(DIRECTION).getMethod("values").invoke(null);
    Object full = get(SUPPORT, "FULL", null), center = get(SUPPORT, "CENTER", null), rigid = get(SUPPORT, "RIGID", null);
    Object up = get(DIRECTION, "UP", null), down = get(DIRECTION, "DOWN", null);
    // (what a piston does to a block: its push reaction, a block that cannot be broken, one with a block entity)
    Method pushReaction = method(STATE, "getPistonPushReaction");
    Method destroySpeed = method(STATE, "getDestroySpeed", GETTER, POS);
    Method hasBlockEntity = method(STATE, "hasBlockEntity");
    String reactionClass = "net.minecraft.world.level.material.PushReaction";
    Map<Object, String> reactions = new IdentityHashMap<>();
    for (String[] r : new String[][] { { "NORMAL", "normal" }, { "DESTROY", "destroy" }, { "BLOCK", "block" }, { "IGNORE", "ignore" }, { "PUSH_ONLY", "pushOnly" } })
      reactions.put(get(reactionClass, r[0], null), r[1]);
    Map<String, List<String>> pistons = new TreeMap<>();

    Class<?> blockClass = cls("net.minecraft.world.level.block.Block");
    Map<Integer, int[]> byId = new TreeMap<>();
    List<String> instrumentNames = new ArrayList<>();
    Map<String, String> instrumentInfo = new LinkedHashMap<>();
    Map<String, String> blockClasses = new TreeMap<>();
    Map<String, String> parents = new TreeMap<>();
    Map<String, String> blockTypes = new TreeMap<>();
    Map<String, Object> setTypes = new TreeMap<>(), woodTypes = new TreeMap<>();
    int maxId = 0;
    for (Object block : registry) {
      String name = getKey.invoke(registry, block).toString().replaceFirst("^minecraft:", "");
      // (its class and their parents up to Block, by Mojang's names)
      String own = named(block.getClass());
      blockClasses.put(name, own.substring(own.lastIndexOf('.') + 1));
      for (Class<?> c = block.getClass(); c != blockClass && blockClass.isAssignableFrom(c); c = c.getSuperclass()) {
        String n = named(c), p = named(c.getSuperclass());
        parents.put(n.substring(n.lastIndexOf('.') + 1), p.substring(p.lastIndexOf('.') + 1));
      }
      // (the material of a door, a trapdoor, a button, a plate; a gate's wood; a button's time, a weighted plate's weight)
      List<String> extra = new ArrayList<>();
      for (String[] f : new String[][] {
          { "net.minecraft.world.level.block.DoorBlock", "type" }, { "net.minecraft.world.level.block.TrapDoorBlock", "type" },
          { "net.minecraft.world.level.block.ButtonBlock", "type" }, { "net.minecraft.world.level.block.BasePressurePlateBlock", "type" } }) {
        if (!cls(f[0]).isInstance(block)) continue;
        Object type = get(f[0], f[1], block);
        String typeName = (String) method(SET_TYPE, "name").invoke(type);
        extra.add("\"setType\": " + quote(typeName));
        if (!setTypes.containsKey(typeName)) {
          String plate = get(SET_TYPE, "pressurePlateSensitivity", type).toString().toLowerCase(Locale.ROOT);
          StringBuilder sb = new StringBuilder("{ ");
          sb.append("\"byHand\": ").append(get(SET_TYPE, "canOpenByHand", type));
          sb.append(", \"byWindCharge\": ").append(get(SET_TYPE, "canOpenByWindCharge", type));
          sb.append(", \"arrows\": ").append(get(SET_TYPE, "canButtonBeActivatedByArrows", type));
          sb.append(", \"plate\": ").append(quote(plate));
          for (String s : new String[] { "doorClose", "doorOpen", "trapdoorClose", "trapdoorOpen", "pressurePlateClickOff", "pressurePlateClickOn", "buttonClickOff", "buttonClickOn" })
            sb.append(", ").append(quote(s)).append(": ").append(quote(sound(get(SET_TYPE, s, type))));
          setTypes.put(typeName, sb.append(" }").toString());
        }
      }
      if (cls("net.minecraft.world.level.block.FenceGateBlock").isInstance(block)) {
        Object wood = get("net.minecraft.world.level.block.FenceGateBlock", "type", block);
        String woodName = (String) method(WOOD_TYPE, "name").invoke(wood);
        extra.add("\"woodType\": " + quote(woodName));
        woodTypes.putIfAbsent(woodName, "{ \"gateOpen\": " + quote(sound(get(WOOD_TYPE, "fenceGateOpen", wood))) + ", \"gateClose\": " + quote(sound(get(WOOD_TYPE, "fenceGateClose", wood))) + " }");
      }
      if (cls("net.minecraft.world.level.block.ButtonBlock").isInstance(block))
        extra.add("\"ticks\": " + get("net.minecraft.world.level.block.ButtonBlock", "ticksToStayPressed", block));
      if (cls("net.minecraft.world.level.block.WeightedPressurePlateBlock").isInstance(block))
        extra.add("\"maxWeight\": " + get("net.minecraft.world.level.block.WeightedPressurePlateBlock", "maxWeight", block));
      if (!extra.isEmpty()) blockTypes.put(name, "{ " + String.join(", ", extra) + " }");

      String pistonInfo = null;
      for (Object state : (List<?>) possibleStates.invoke(stateDefinition.invoke(block))) {
        String reaction = reactions.get(pushReaction.invoke(state));
        if (reaction == null) throw new IllegalStateException(name + ": an unknown push reaction");
        boolean unbreakable = (Float) destroySpeed.invoke(state, empty, zero) == -1.0f, entity = (Boolean) hasBlockEntity.invoke(state);
        String info = reaction + " " + unbreakable + " " + entity;
        if (pistonInfo == null) {
          pistonInfo = info;
          if (!reaction.equals("normal")) pistons.computeIfAbsent(reaction, k -> new ArrayList<>()).add(name);
          if (unbreakable) pistons.computeIfAbsent("unbreakable", k -> new ArrayList<>()).add(name);
          if (entity) pistons.computeIfAbsent("blockEntity", k -> new ArrayList<>()).add(name);
        } else if (!pistonInfo.equals(info)) throw new IllegalStateException(name + ": its states differ for pistons (" + pistonInfo + ", " + info + ")");

        int id = (Integer) getId.invoke(null, state);
        int bits = 0;
        if ((Boolean) conductor.invoke(state, empty, zero)) bits |= 1;
        for (int d = 0; d < 6; d++) if ((Boolean) sturdy.invoke(state, empty, zero, directions[d], full)) bits |= 2 << d;
        if ((Boolean) sturdy.invoke(state, empty, zero, up, center)) bits |= 128;
        if ((Boolean) sturdy.invoke(state, empty, zero, up, rigid)) bits |= 256;
        if ((Boolean) signalSource.invoke(state)) bits |= 512;
        if ((Boolean) analog.invoke(state)) bits |= 1024;
        if ((Boolean) fullBlock.invoke(state, empty, zero)) bits |= 2048;
        if ((Boolean) replaceable.invoke(state)) bits |= 4096;
        if ((Boolean) sturdy.invoke(state, empty, zero, down, center)) bits |= 8192;
        Object dry = trySetValue.invoke(state, waterlogged, Boolean.FALSE);
        if ((Boolean) skylightDown.invoke(dry)) bits |= 16384;
        if ((Integer) lightBlock.invoke(dry) >= 15) bits |= 32768;
        Object inst = instrument.invoke(state);
        String instName = (String) method("net.minecraft.world.level.block.state.properties.NoteBlockInstrument", "getSerializedName").invoke(inst);
        if (!instrumentNames.contains(instName)) {
          instrumentNames.add(instName);
          String instClass = "net.minecraft.world.level.block.state.properties.NoteBlockInstrument";
          Object holder = method(instClass, "getSoundEvent").invoke(inst);
          Object event = method("net.minecraft.core.Holder", "value").invoke(holder);
          instrumentInfo.put(instName, "{ \"name\": " + quote(instName) + ", \"sound\": " + quote(sound(event))
              + ", \"tunable\": " + method(instClass, "isTunable").invoke(inst)
              + ", \"aboveNoteBlock\": " + method(instClass, "worksAboveNoteBlock").invoke(inst)
              + ", \"custom\": " + method(instClass, "hasCustomSound").invoke(inst) + " }");
        }
        byId.put(id, new int[] { bits, instrumentNames.indexOf(instName) });
        maxId = Math.max(maxId, id);
      }
    }
    if (byId.size() != maxId + 1) throw new IllegalStateException("state ids not contiguous: " + byId.size() + " states, last id " + maxId);
    int[] bits = new int[maxId + 1], instruments = new int[maxId + 1];
    for (Map.Entry<Integer, int[]> e : byId.entrySet()) { bits[e.getKey()] = e.getValue()[0]; instruments[e.getKey()] = e.getValue()[1]; }

    StringBuilder sb = new StringBuilder("{\n  \"version\": ").append(quote(versionName));
    sb.append(",\n  \"states\": ").append(quote(runs(bits)));
    sb.append(",\n  \"instruments\": ").append(quote(runs(instruments)));
    sb.append(",\n  \"instrumentList\": [\n    ").append(String.join(",\n    ", instrumentInfo.values())).append("\n  ]");
    sb.append(",\n  \"setTypes\": {\n");
    sb.append(String.join(",\n", setTypes.entrySet().stream().map(e -> "    " + quote(e.getKey()) + ": " + e.getValue()).toList())).append("\n  }");
    sb.append(",\n  \"woodTypes\": {\n");
    sb.append(String.join(",\n", woodTypes.entrySet().stream().map(e -> "    " + quote(e.getKey()) + ": " + e.getValue()).toList())).append("\n  }");
    sb.append(",\n  \"blockTypes\": {\n");
    sb.append(String.join(",\n", blockTypes.entrySet().stream().map(e -> "    " + quote(e.getKey()) + ": " + e.getValue()).toList())).append("\n  }");
    sb.append(",\n  \"classes\": {\n");
    sb.append(String.join(",\n", parents.entrySet().stream().map(e -> "    " + quote(e.getKey()) + ": " + quote(e.getValue())).toList())).append("\n  }");
    Map<String, List<String>> byClass = new TreeMap<>();
    for (Map.Entry<String, String> e : blockClasses.entrySet())
      if (!e.getValue().equals("Block")) byClass.computeIfAbsent(e.getValue(), k -> new ArrayList<>()).add(e.getKey());
    sb.append(",\n  \"blockClasses\": {\n");
    sb.append(String.join(",\n", byClass.entrySet().stream().map(e -> "    " + quote(e.getKey()) + ": " + quote(String.join(" ", e.getValue()))).toList())).append("\n  }");
    sb.append(",\n  \"pistons\": {\n");
    sb.append(String.join(",\n", pistons.entrySet().stream().map(e -> "    " + quote(e.getKey()) + ": " + quote(String.join(" ", e.getValue()))).toList())).append("\n  }\n}\n");
    Files.writeString(Path.of(args[1]), sb.toString(), StandardCharsets.UTF_8);
    // (the bootstrap leaves worker threads behind)
    System.exit(0);
  }
}
