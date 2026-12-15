import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * What a piston does to each block, as JSON, read from the game's server jar (no game code copied; its registries built
 * by its own bootstrap, read by reflection): BlockState.getPistonPushReaction, with the two other things
 * PistonBaseBlock.isPushable reads of a state — a destroy speed of -1 and a block entity, both of which keep a block where
 * it is. The client resolves the blocks a piston moves with it (its src/pistonStructure.ts), as the game's client does.
 * Output (tools/minecraft/lock.json client.pushReactions), each list a string of names between spaces, sorted:
 *   { "version", "immoveable": blocks no piston moves, "popped": blocks a piston breaks, "push": blocks it pushes, never
 *     pulls } — any other block is pushed and pulled.
 * A block whose states differ, or one popped or pushed only that could not be moved anyway, stops it: the table has no
 * place for them (none up to 26.4).
 * Run (Java 25+, the vanilla server's class path; the game's log goes to the console, the table to the file named):
 *   java -cp <server jar>:<its libraries> tools/minecraft/DumpPushReactions.java <out.json>
 */
public class DumpPushReactions {
  static Object call(Object o, String name) throws Exception {
    Method m = o.getClass().getMethod(name);
    m.setAccessible(true);
    return m.invoke(o);
  }

  public static void main(String[] args) throws Exception {
    Class.forName("net.minecraft.SharedConstants").getMethod("tryDetectVersion").invoke(null);
    Class.forName("net.minecraft.server.Bootstrap").getMethod("bootStrap").invoke(null);
    Object version = Class.forName("net.minecraft.SharedConstants").getMethod("getCurrentVersion").invoke(null);
    Iterable<?> blocks = (Iterable<?>) Class.forName("net.minecraft.core.registries.BuiltInRegistries").getField("BLOCK").get(null);
    Method getKey = blocks.getClass().getMethod("getKey", Object.class);
    Class<?> getter = Class.forName("net.minecraft.world.level.BlockGetter"), blockPos = Class.forName("net.minecraft.core.BlockPos");
    Object empty = Class.forName("net.minecraft.world.level.EmptyBlockGetter").getField("INSTANCE").get(null);
    Object zero = blockPos.getField("ZERO").get(null);

    Map<String, TreeSet<String>> lists = new LinkedHashMap<>();
    for (String list : new String[] { "immoveable", "popped", "push" }) lists.put(list, new TreeSet<>());
    for (Object block : blocks) {
      String name = getKey.invoke(blocks, block).toString().replaceFirst("^minecraft:", "");
      Set<String> kinds = new TreeSet<>();
      for (Object state : (List<?>) call(call(block, "getStateDefinition"), "getPossibleStates")) {
        String reaction = call(state, "getPistonPushReaction").toString();
        boolean fixed = (Float) state.getClass().getMethod("getDestroySpeed", getter, blockPos).invoke(state, empty, zero) == -1;
        // (an extended piston stays where it is: the client reads its state)
        String kind = switch (reaction) {
          case "IMMOVEABLE" -> "immoveable";
          case "POPPED" -> "popped";
          case "PUSH" -> "push";
          case "PUSH_PULL" -> fixed || (Boolean) call(state, "hasBlockEntity") ? "immoveable" : "normal";
          default -> throw new IllegalStateException(name + ": push reaction " + reaction);
        };
        if (kind.equals("push") && (Boolean) call(state, "hasBlockEntity")) throw new IllegalStateException(name + ": pushed only, with a block entity");
        if (fixed && !kind.equals("immoveable")) {
          if (!(Boolean) call(state, "isAir")) throw new IllegalStateException(name + ": " + reaction + ", unbreakable");
        }
        kinds.add(kind);
      }
      if (kinds.size() != 1) throw new IllegalStateException(name + ": its states differ " + kinds);
      String kind = kinds.iterator().next();
      if (!kind.equals("normal")) lists.get(kind).add(name);
    }

    StringBuilder sb = new StringBuilder("{\n  \"version\": \"").append(call(version, "name")).append('"');
    for (Map.Entry<String, TreeSet<String>> e : lists.entrySet())
      sb.append(",\n  \"").append(e.getKey()).append("\": \"").append(String.join(" ", e.getValue())).append('"');
    java.nio.file.Files.writeString(java.nio.file.Path.of(args[0]), sb.append("\n}\n").toString(), StandardCharsets.UTF_8);
    // (the bootstrap leaves worker threads behind)
    System.exit(0);
  }
}
