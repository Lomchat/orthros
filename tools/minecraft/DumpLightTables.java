// What light does in each block of a vanilla server (tools/minecraft/light-tables.mjs, on the 1.21.4 server with its names
// given back), for the light engine of the browser's single player (Space Squid: dist/lib/light/): what a state gives
// (BlockState.getLightEmission) and takes away (getLightBlock), and the faces light does not cross between two blocks that
// are not whole cubes (LightEngine.getOcclusionShape: a slab, stairs, snow, a farmland…), as the game's own
// Shapes.faceShapeOccludes answers for every pair; as JSON:
//   { "version",
//     "occludes": one string a face shape (0: the empty one, 1: a whole face), a character "1" or "0" a face shape of the
//       other block: whether no light crosses the two together,
//     "shapes": [[down, up, north, south, west, east], …] a block's face shapes (0: no occlusion of its own),
//     "kinds": ["<light> <block> <shape>", …] what a state is, its shape's index in "shapes",
//     "blocks": { "<kind>": "names…" } the blocks whose states are all of one kind — their water apart: waterlogged, a
//       state takes at least 1; those it changes otherwise, or not at all (a copper grate), have "waterlogged" in "states" —,
//     "states": [{ "of": "names…", "props": [["name", "value", …], …], "kinds": "runs" }] the others: a kind for each
//       combination of these properties, the last one first to change, as runs "<kind>*<count>" joined by commas }
//   java -cp <the named server and its libraries> DumpLightTables.java <out.json>
import java.lang.reflect.Method;
import java.nio.file.*;
import java.util.*;
import net.minecraft.SharedConstants;
import net.minecraft.core.*;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.level.block.*;
import net.minecraft.world.level.block.state.*;
import net.minecraft.world.level.block.state.properties.*;
import net.minecraft.world.phys.shapes.*;

public class DumpLightTables {
  /** a method by its name, whatever it takes besides: the block's place and level before 1.21.2 */
  static Object call(Object target, Class<?> owner, String name, Object... more) throws Exception {
    for (Class<?> c = owner; c != null; c = c.getSuperclass())
      for (Method m : c.getDeclaredMethods()) {
        if (!m.getName().equals(name) || m.isBridge()) continue;
        List<Object> args = new ArrayList<>();
        Iterator<Object> given = Arrays.asList(more).iterator();
        for (Class<?> p : m.getParameterTypes())
          args.add(p.getSimpleName().equals("BlockGetter") ? net.minecraft.world.level.EmptyBlockGetter.INSTANCE : p == BlockPos.class ? BlockPos.ZERO : given.hasNext() ? given.next() : null);
        if (given.hasNext() || args.contains(null)) continue;
        m.setAccessible(true);
        return m.invoke(target, args.toArray());
      }
    throw new NoSuchMethodException(owner + "." + name);
  }

  static <T> int indexOf(List<T> list, T value) {
    int i = list.indexOf(value);
    if (i < 0) { i = list.size(); list.add(value); }
    return i;
  }

  static String runs(List<Integer> values) {
    StringJoiner out = new StringJoiner(",");
    for (int i = 0, j; i < values.size(); i = j) {
      for (j = i; j < values.size() && values.get(j).equals(values.get(i)); ) j++;
      out.add(values.get(i) + (j - i > 1 ? "*" + (j - i) : ""));
    }
    return out.toString();
  }

  static String quoted(String s) { return "\"" + s + "\""; }

  @SuppressWarnings({"unchecked", "rawtypes"})
  static String value(BlockState state, Property p) { return p.getName(state.getValue(p)); }

  @SuppressWarnings("unchecked")
  public static void main(String[] args) throws Exception {
    try { SharedConstants.class.getMethod("tryDetectVersion").invoke(null); } catch (NoSuchMethodException before1_17) { }
    Bootstrap.bootStrap();
    Object version = SharedConstants.getCurrentVersion();
    List<VoxelShape> faces = new ArrayList<>(List.of(Shapes.empty(), Shapes.block()));
    List<List<Integer>> shapes = new ArrayList<>(List.of(List.of(0, 0, 0, 0, 0, 0)));
    List<String> all = new ArrayList<>(List.of("0 0 0"));
    // (those the output names, in the order it names them)
    List<String> kinds = new ArrayList<>(List.of("0 0 0"));
    Map<Integer, StringJoiner> uniform = new TreeMap<>();
    Map<String, StringJoiner> varied = new LinkedHashMap<>();
    Class<?> base = BlockBehaviour.BlockStateBase.class;
    Object registry;
    try { registry = Class.forName("net.minecraft.core.registries.BuiltInRegistries").getField("BLOCK").get(null); }
    catch (ClassNotFoundException e) { registry = Class.forName("net.minecraft.core.Registry").getField("BLOCK").get(null); }
    for (Block block : (Iterable<Block>) registry) {
      String name = call(registry, registry.getClass(), "getKey", block).toString().replace("minecraft:", "");
      Map<BlockState, Integer> of = new LinkedHashMap<>();
      BooleanProperty water = BlockStateProperties.WATERLOGGED;
      for (BlockState state : block.getStateDefinition().getPossibleStates()) {
        int light = (int) call(state, base, "getLightEmission"), takes = (int) call(state, base, "getLightBlock");
        int shape = 0;
        if (state.canOcclude() && state.useShapeForLightOcclusion()) {
          List<Integer> six = new ArrayList<>();
          for (Direction d : Direction.values()) {
            VoxelShape face = (VoxelShape) call(state, base, "getFaceOcclusionShape", d);
            int found = -1;
            for (int i = 0; i < faces.size() && found < 0; i++)
              if (face == faces.get(i) || face.isEmpty() == faces.get(i).isEmpty() && !Shapes.joinIsNotEmpty(face, faces.get(i), BooleanOp.NOT_SAME)) found = i;
            if (found < 0) { found = faces.size(); faces.add(face); }
            six.add(found);
          }
          shape = indexOf(shapes, six);
        }
        of.put(state, indexOf(all, light + " " + takes + " " + shape));
      }
      // (the water of a state: at least 1 taken away, nothing else — checked)
      boolean apart = false;
      if (block.defaultBlockState().hasProperty(water)) {
        apart = true;
        for (BlockState state : of.keySet()) {
          if (state.getValue(water)) continue;
          String[] dry = all.get(of.get(state)).split(" "), wet = all.get(of.get(state.setValue(water, true))).split(" ");
          apart &= dry[0].equals(wet[0]) && dry[2].equals(wet[2]) && Math.max(1, Integer.parseInt(dry[1])) == Integer.parseInt(wet[1]);
        }
      }
      List<Property<?>> props = new ArrayList<>(block.getStateDefinition().getProperties());
      if (apart) { props.remove(water); of.keySet().removeIf(s -> s.getValue(water)); }
      // (the properties that change nothing left out)
      for (Property<?> p : List.copyOf(props)) {
        Map<List<String>, Integer> without = new HashMap<>();
        boolean needed = false;
        for (Map.Entry<BlockState, Integer> e : of.entrySet()) {
          List<String> key = new ArrayList<>();
          for (Property<?> q : props) if (q != p) key.add(value(e.getKey(), q));
          Integer before = without.put(key, e.getValue());
          needed |= before != null && !before.equals(e.getValue());
        }
        if (needed || p == water) continue;
        props.remove(p);
        Set<List<String>> seen = new HashSet<>();
        of.keySet().removeIf(s -> { List<String> key = new ArrayList<>(); for (Property<?> q : props) key.add(value(s, q)); return !seen.add(key); });
      }
      if (props.isEmpty()) {
        uniform.computeIfAbsent(indexOf(kinds, all.get(of.values().iterator().next())), k -> new StringJoiner(" ")).add(name);
        continue;
      }
      StringJoiner list = new StringJoiner(",", "[", "]");
      for (Property<?> p : props) {
        StringJoiner values = new StringJoiner(",", "[", "]").add(quoted(p.getName()));
        for (Object v : p.getPossibleValues()) values.add(quoted(((Property) p).getName((Comparable) v)));
        list.add(values.toString());
      }
      varied.computeIfAbsent("\"props\":" + list + ",\"kinds\":" + quoted(runs(of.values().stream().map(k -> indexOf(kinds, all.get(k))).toList())), k -> new StringJoiner(" ")).add(name);
    }
    StringJoiner matrix = new StringJoiner(",", "[", "]"), six = new StringJoiner(",", "[", "]"), kindList = new StringJoiner(",", "[", "]"),
      blockList = new StringJoiner(",\n", "{\n", "\n}"), stateList = new StringJoiner(",\n", "[\n", "\n]");
    for (VoxelShape a : faces) {
      StringBuilder row = new StringBuilder();
      for (VoxelShape b : faces) row.append(Shapes.faceShapeOccludes(a, b) ? '1' : '0');
      matrix.add(quoted(row.toString()));
    }
    for (List<Integer> s : shapes) six.add(s.toString().replace(" ", ""));
    for (String k : kinds) kindList.add(quoted(k));
    uniform.forEach((k, names) -> blockList.add(quoted(k.toString()) + ":" + quoted(names.toString())));
    varied.forEach((k, names) -> stateList.add("{\"of\":" + quoted(names.toString()) + "," + k + "}"));
    Files.writeString(Path.of(args[0]), "{\"version\":" + quoted((String) call(version, version.getClass(), "getName")) + ",\"occludes\":" + matrix + ",\"shapes\":" + six + ",\n\"kinds\":" + kindList + ",\n\"blocks\":" + blockList + ",\n\"states\":" + stateList + "}\n");
    System.exit(0);
  }
}
