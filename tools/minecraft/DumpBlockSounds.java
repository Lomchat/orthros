import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * The game's block sound types as JSON, read from its server jar (no game code copied; the game's registries
 * built by its own bootstrap, read by reflection): for every block of the block registry, its SoundType (the step, break,
 * place, hit and fall sound events, volume and pitch) — the client plays a block's sounds from it as the game does
 * (Entity.playStepSound, LevelEventHandler 2001, BlockItem.place, MultiPlayerGameMode.continueDestroyBlock,
 * LivingEntity.playBlockFallSound) — and the block tags the game's step and fall sounds read (climbable,
 * inside_step_sound_blocks, combination_step_sound_blocks, crystal_sound_blocks, fences, walls), from the jar's own
 * data pack, with the fence gates (FenceGateBlock: getOnPosLegacy). Output (tools/minecraft/lock.json client.blockSounds):
 *   { "version", "types": [[step, break, place, hit, fall, volume, pitch]...], "blocks": { name: type index },
 *     "states": { name: { "property", "values": { value: type index } } } (a block whose states differ: the property that
 *     decides, its values whose type is not the default state's), "tags": { tag: [names] } }
 * A sound event is its name without "minecraft:"; the types are in order of first use (registry order).
 * Run (Java 25+, the vanilla server's class path, tools/minecraft/install-server.mjs's release.json; the game's log goes to
 * the console, the table to the file named):
 *   java -cp <server jar>:<its libraries> tools/minecraft/DumpBlockSounds.java <out.json>
 */
public class DumpBlockSounds {
  static final String[] TAGS = {
    "climbable", "inside_step_sound_blocks", "combination_step_sound_blocks", "crystal_sound_blocks", "fences", "walls"
  };

  static Object call(Object o, String name) throws Exception {
    Method m = o.getClass().getMethod(name);
    m.setAccessible(true);
    return m.invoke(o);
  }

  static String event(Object soundEvent) throws Exception {
    String id = call(soundEvent, "location").toString();
    return id.startsWith("minecraft:") ? id.substring("minecraft:".length()) : id;
  }

  static String str(String s) {
    StringBuilder sb = new StringBuilder("\"");
    for (char c : s.toCharArray()) {
      if (c == '"' || c == '\\') sb.append('\\');
      sb.append(c);
    }
    return sb.append('"').toString();
  }

  static String num(float v) {
    if (v == (long) v) return Long.toString((long) v);
    return Float.toString(v);
  }

  /** A block tag's blocks, from the jar's data pack: its values, a value "#tag" being that tag's (recursively). */
  static void tag(String name, Set<String> out, Set<String> seen) throws Exception {
    if (!seen.add(name)) return;
    String path = "data/minecraft/tags/block/" + name + ".json";
    try (InputStream in = DumpBlockSounds.class.getClassLoader().getResourceAsStream(path)) {
      if (in == null) throw new IllegalStateException("no " + path + " in the class path");
      Class<?> parser = Class.forName("com.google.gson.JsonParser");
      Object root = parser.getMethod("parseReader", java.io.Reader.class)
        .invoke(null, new InputStreamReader(in, StandardCharsets.UTF_8));
      Object values = root.getClass().getMethod("getAsJsonArray", String.class).invoke(root, "values");
      for (Object v : (Iterable<?>) values) {
        // (an entry is a name, or { "id": name, "required": false })
        String id = v.getClass().getSimpleName().equals("JsonObject")
          ? (String) call(v.getClass().getMethod("get", String.class).invoke(v, "id"), "getAsString")
          : (String) call(v, "getAsString");
        String bare = id.replaceFirst("^#?minecraft:", "");
        if (id.startsWith("#")) tag(bare, out, seen);
        else out.add(bare);
      }
    }
  }

  public static void main(String[] args) throws Exception {
    Class.forName("net.minecraft.SharedConstants").getMethod("tryDetectVersion").invoke(null);
    Class.forName("net.minecraft.server.Bootstrap").getMethod("bootStrap").invoke(null);
    Object version = Class.forName("net.minecraft.SharedConstants").getMethod("getCurrentVersion").invoke(null);
    String versionName = (String) call(version, "name");
    Iterable<?> blocks = (Iterable<?>) Class.forName("net.minecraft.core.registries.BuiltInRegistries").getField("BLOCK").get(null);
    Method getKey = blocks.getClass().getMethod("getKey", Object.class);
    Class<?> fenceGate = Class.forName("net.minecraft.world.level.block.FenceGateBlock");

    List<String> types = new ArrayList<>();
    Map<String, Integer> typeIndex = new HashMap<>();
    StringBuilder blockOut = new StringBuilder();
    StringBuilder stateOut = new StringBuilder();
    List<String> fenceGates = new ArrayList<>();
    int count = 0;
    for (Object block : blocks) {
      String name = getKey.invoke(blocks, block).toString().replaceFirst("^minecraft:", "");
      if (fenceGate.isInstance(block)) fenceGates.add(name);
      Object definition = call(block, "getStateDefinition");
      Object defaultState = call(block, "defaultBlockState");
      Map<Object, Integer> perState = new LinkedHashMap<>();
      for (Object state : (List<?>) call(definition, "getPossibleStates")) {
        Object type = call(state, "getSoundType");
        String key = "[" + str(event(call(type, "getStepSound"))) + "," + str(event(call(type, "getBreakSound"))) + "," +
          str(event(call(type, "getPlaceSound"))) + "," + str(event(call(type, "getHitSound"))) + "," +
          str(event(call(type, "getFallSound"))) + "," + num((Float) call(type, "getVolume")) + "," +
          num((Float) call(type, "getPitch")) + "]";
        Integer index = typeIndex.get(key);
        if (index == null) {
          index = types.size();
          types.add(key);
          typeIndex.put(key, index);
        }
        perState.put(state, index);
      }
      int defaultIndex = perState.get(defaultState);
      if (count++ > 0) blockOut.append(",\n");
      blockOut.append("    ").append(str(name)).append(": ").append(defaultIndex);
      if (new HashSet<>(perState.values()).size() > 1) {
        // (a block whose sound depends on its state: the one property that decides it, and its values whose sound is not
        // the default state's)
        List<Map<String, String>> props = new ArrayList<>();
        for (Object state : perState.keySet()) {
          Map<String, String> p = new LinkedHashMap<>();
          String s = state.toString().replaceFirst("^[^\\[]*\\[", "").replaceFirst("\\]$", "");
          for (String kv : s.split(",")) p.put(kv.substring(0, kv.indexOf('=')), kv.substring(kv.indexOf('=') + 1));
          props.add(p);
        }
        List<Integer> indexes = new ArrayList<>(perState.values());
        String decisive = null;
        Map<String, Integer> byValue = null;
        for (String property : props.get(0).keySet()) {
          Map<String, Integer> m = new TreeMap<>();
          boolean decides = true;
          for (int i = 0; i < props.size() && decides; i++) {
            Integer prev = m.putIfAbsent(props.get(i).get(property), indexes.get(i));
            decides = prev == null || prev.equals(indexes.get(i));
          }
          if (decides) {
            decisive = property;
            byValue = m;
            break;
          }
        }
        if (decisive == null) throw new IllegalStateException(name + ": no single property decides its sound type");
        if (stateOut.length() > 0) stateOut.append(",\n");
        stateOut.append("    ").append(str(name)).append(": {\"property\": ").append(str(decisive)).append(", \"values\": {");
        int n = 0;
        for (Map.Entry<String, Integer> e : byValue.entrySet()) {
          if (e.getValue() == defaultIndex) continue;
          stateOut.append(n++ > 0 ? ", " : "").append(str(e.getKey())).append(": ").append(e.getValue());
        }
        stateOut.append("}}");
      }
    }

    StringBuilder sb = new StringBuilder("{\n");
    sb.append("  \"version\": ").append(str(versionName)).append(",\n");
    sb.append("  \"types\": [\n");
    for (int i = 0; i < types.size(); i++) sb.append("    ").append(types.get(i)).append(i + 1 < types.size() ? ",\n" : "\n");
    sb.append("  ],\n  \"blocks\": {\n").append(blockOut).append("\n  },\n");
    sb.append("  \"states\": {").append(stateOut.length() > 0 ? "\n" + stateOut + "\n  " : "").append("},\n");
    sb.append("  \"tags\": {\n");
    for (String t : TAGS) {
      Set<String> names = new TreeSet<>();
      tag(t, names, new HashSet<>());
      sb.append("    ").append(str(t)).append(": [");
      int n = 0;
      for (String b : names) sb.append(n++ > 0 ? ", " : "").append(str(b));
      sb.append("],\n");
    }
    Collections.sort(fenceGates);
    sb.append("    \"fence_gates\": [");
    for (int i = 0; i < fenceGates.size(); i++) sb.append(i > 0 ? ", " : "").append(str(fenceGates.get(i)));
    sb.append("]\n  }\n}\n");
    java.nio.file.Files.writeString(java.nio.file.Path.of(args[0]), sb.toString(), StandardCharsets.UTF_8);
    // (the bootstrap leaves worker threads behind)
    System.exit(0);
  }
}
