import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.*;

/**
 * The game's entity model layers as JSON on stdout, read from its client jar by reflection (no game code copied or run
 * beyond the layers' own definitions): LayerDefinitions.createRoots(), each layer's texture size and part tree — every
 * part's pose and its cubes as defined (origin, size, growth, mirror, texture offset and scale, visible faces) and as the
 * game bakes them (polygons: four vertices, position and texture coordinates), which tools/minecraft/entity-models.mjs
 * checks its own baking against. Arguments: the layers wanted ("<model>#<layer>" or "<model>"), all without any; or
 * --animations and classes of net.minecraft.client.animation.definitions: their keyframe animations; or
 * --sample-animations and such classes: their animations as the game plays them at a few times (the check of the
 * animations entity-models.mjs writes); or --dimensions: the entity types' sizes and eye heights (the game's registries,
 * built by its own bootstrap).
 * Run by entity-models.mjs: java -cp <client jar>:<its libraries> DumpModelLayers.java [layer...] (Java 25+).
 */
public class DumpModelLayers {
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

  static Object call(Object o, String name) throws Exception {
    Method m = o.getClass().getMethod(name);
    m.setAccessible(true);
    return m.invoke(o);
  }

  static float fl(Object o, String name) throws Exception { return (Float) call(o, name); }

  static String num(float v) {
    // (a layer without a texture size — the boat's water patch — has NaN texture coordinates)
    if (Float.isNaN(v) || Float.isInfinite(v)) return "null";
    if (v == (long) v) return Long.toString((long) v);
    return Float.toString(v);
  }

  static void nums(StringBuilder sb, float... vs) {
    sb.append('[');
    for (int i = 0; i < vs.length; i++) { if (i > 0) sb.append(','); sb.append(num(vs[i])); }
    sb.append(']');
  }

  /** A part's definition (pose, cubes) and its children, with the baked part of the same name beside it. */
  static void part(StringBuilder sb, Object def, Object baked) throws Exception {
    Object pose = get(def, "partPose");
    sb.append("{\"pose\":");
    nums(sb, fl(pose, "x"), fl(pose, "y"), fl(pose, "z"), fl(pose, "xRot"), fl(pose, "yRot"), fl(pose, "zRot"),
      fl(pose, "xScale"), fl(pose, "yScale"), fl(pose, "zScale"));
    sb.append(",\"cubes\":[");
    List<?> cubes = (List<?>) get(def, "cubes");
    List<?> bakedCubes = (List<?>) get(baked, "cubes");
    for (int i = 0; i < cubes.size(); i++) {
      if (i > 0) sb.append(',');
      Object c = cubes.get(i), o = get(c, "origin"), d = get(c, "dimensions"), g = get(c, "grow");
      Object uv = get(c, "texCoord"), ts = get(c, "texScale");
      sb.append("{\"origin\":");
      nums(sb, fl(o, "x"), fl(o, "y"), fl(o, "z"));
      sb.append(",\"size\":");
      nums(sb, fl(d, "x"), fl(d, "y"), fl(d, "z"));
      sb.append(",\"grow\":");
      nums(sb, (Float) get(g, "growX"), (Float) get(g, "growY"), (Float) get(g, "growZ"));
      sb.append(",\"uv\":");
      nums(sb, fl(uv, "u"), fl(uv, "v"));
      sb.append(",\"texScale\":");
      nums(sb, fl(ts, "u"), fl(ts, "v"));
      sb.append(",\"mirror\":").append((Boolean) get(c, "mirror")).append(",\"faces\":[");
      boolean first = true;
      for (Object face : (Set<?>) get(c, "visibleFaces")) {
        if (!first) sb.append(',');
        first = false;
        sb.append('"').append(face.toString().toLowerCase(Locale.ROOT)).append('"');
      }
      sb.append("],\"baked\":[");
      Object[] polygons = (Object[]) get(bakedCubes.get(i), "polygons");
      first = true;
      for (Object p : polygons) {
        if (p == null) continue;
        if (!first) sb.append(',');
        first = false;
        sb.append('[');
        Object[] vs = (Object[]) call(p, "vertices");
        for (int k = 0; k < vs.length; k++) {
          if (k > 0) sb.append(',');
          nums(sb, fl(vs[k], "x"), fl(vs[k], "y"), fl(vs[k], "z"), fl(vs[k], "u"), fl(vs[k], "v"));
        }
        sb.append(']');
      }
      sb.append("]}");
    }
    sb.append("],\"children\":{");
    Map<?, ?> children = (Map<?, ?>) get(def, "children");
    Map<?, ?> bakedChildren = (Map<?, ?>) get(baked, "children");
    boolean first = true;
    for (Object name : new TreeSet<Object>(children.keySet())) {
      if (!first) sb.append(',');
      first = false;
      sb.append('"').append(name).append("\":");
      part(sb, children.get(name), bakedChildren.get(name));
    }
    sb.append("}}");
  }

  /**
   * The keyframe animations (AnimationDefinition) of classes of net.minecraft.client.animation.definitions, by
   * "Class.FIELD": length (seconds), looping, and each part's channels — target (position, rotation, scale: the
   * vectors as the game adds them to the part, radians and pixels) and keyframes [time, pre, post, interpolation].
   */
  @SuppressWarnings("unchecked")
  static void animations(List<String> classes) throws Exception {
    Class<?> definition = Class.forName("net.minecraft.client.animation.AnimationDefinition");
    Class<?> targets = Class.forName("net.minecraft.client.animation.AnimationChannel$Targets");
    Class<?> interpolations = Class.forName("net.minecraft.client.animation.AnimationChannel$Interpolations");
    Map<Object, String> names = new IdentityHashMap<>();
    for (String t : new String[] { "POSITION", "ROTATION", "SCALE" }) names.put(targets.getField(t).get(null), t.toLowerCase(Locale.ROOT));
    for (String t : new String[] { "LINEAR", "CATMULLROM" }) names.put(interpolations.getField(t).get(null), t.toLowerCase(Locale.ROOT));
    StringBuilder sb = new StringBuilder("{");
    boolean first = true;
    for (String className : classes) {
      Class<?> c = Class.forName("net.minecraft.client.animation.definitions." + className);
      for (Field f : c.getDeclaredFields()) {
        if (!java.lang.reflect.Modifier.isStatic(f.getModifiers()) || f.getType() != definition) continue;
        f.setAccessible(true);
        Object def = f.get(null);
        if (!first) sb.append(",\n");
        first = false;
        sb.append('"').append(className).append('.').append(f.getName()).append("\":{\"length\":").append(num((Float) call(def, "lengthInSeconds")))
          .append(",\"looping\":").append(call(def, "looping")).append(",\"bones\":{");
        boolean firstBone = true;
        for (Map.Entry<?, ?> bone : new TreeMap<String, Object>((Map<String, Object>) call(def, "boneAnimations")).entrySet()) {
          if (!firstBone) sb.append(',');
          firstBone = false;
          sb.append('"').append(bone.getKey()).append("\":[");
          boolean firstChannel = true;
          for (Object channel : (List<?>) bone.getValue()) {
            if (!firstChannel) sb.append(',');
            firstChannel = false;
            sb.append("{\"target\":\"").append(names.get(call(channel, "target"))).append("\",\"keyframes\":[");
            Object[] keyframes = (Object[]) call(channel, "keyframes");
            for (int k = 0; k < keyframes.length; k++) {
              if (k > 0) sb.append(',');
              Object kf = keyframes[k], pre = call(kf, "preTarget"), post = call(kf, "postTarget");
              sb.append('[').append(num((Float) call(kf, "timestamp"))).append(',');
              nums(sb, (Float) pre.getClass().getMethod("x").invoke(pre), (Float) pre.getClass().getMethod("y").invoke(pre), (Float) pre.getClass().getMethod("z").invoke(pre));
              sb.append(',');
              nums(sb, (Float) post.getClass().getMethod("x").invoke(post), (Float) post.getClass().getMethod("y").invoke(post), (Float) post.getClass().getMethod("z").invoke(post));
              sb.append(",\"").append(names.get(call(kf, "interpolation"))).append("\"]");
            }
            sb.append("]}");
          }
          sb.append(']');
        }
        sb.append("}}");
      }
    }
    System.out.print(sb.append("}\n"));
  }

  /** The times (ms) each animation is sampled at by --sample-animations: through its length and past it. */
  static long[] sampleTimes(float length) {
    long[] times = new long[12];
    for (int i = 0; i < times.length; i++) times[i] = (long) (length * 1000 * i / 8) + i * 7;
    return times;
  }

  /**
   * The keyframe animations of these classes as the game plays them (AnimationDefinition.bake, KeyframeAnimation.apply
   * at full weight), on parts of their bones' names at rest, at sampleTimes: by "Class.FIELD", [time, { part: [x, y, z,
   * xRot, yRot, zRot, xScale, yScale, zScale] }] — what entity-models.mjs checks its written animations against.
   */
  static void sampleAnimations(List<String> classes) throws Exception {
    Class<?> definition = Class.forName("net.minecraft.client.animation.AnimationDefinition");
    Class<?> modelPart = Class.forName("net.minecraft.client.model.geom.ModelPart");
    java.lang.reflect.Constructor<?> newPart = modelPart.getConstructor(List.class, Map.class);
    Method bake = definition.getMethod("bake", modelPart);
    StringBuilder sb = new StringBuilder("{");
    boolean first = true;
    for (String className : classes) {
      Class<?> c = Class.forName("net.minecraft.client.animation.definitions." + className);
      for (Field f : c.getDeclaredFields()) {
        if (!java.lang.reflect.Modifier.isStatic(f.getModifiers()) || f.getType() != definition) continue;
        f.setAccessible(true);
        Object def = f.get(null);
        @SuppressWarnings("unchecked")
        TreeSet<String> bones = new TreeSet<>(((Map<String, Object>) call(def, "boneAnimations")).keySet());
        // ("root" is the model's root: ModelPart.createPartLookup)
        Map<String, Object> children = new TreeMap<>();
        for (String bone : bones) if (!bone.equals("root")) children.put(bone, newPart.newInstance(List.of(), Map.of()));
        Object root = newPart.newInstance(List.of(), children);
        Map<String, Object> parts = new TreeMap<>(children);
        if (bones.contains("root")) parts.put("root", root);
        Object anim = bake.invoke(def, root);
        Method apply = anim.getClass().getMethod("apply", long.class, float.class);
        if (!first) sb.append(",\n");
        first = false;
        sb.append('"').append(className).append('.').append(f.getName()).append("\":[");
        boolean firstTime = true;
        for (long t : sampleTimes((Float) call(def, "lengthInSeconds"))) {
          for (Object part : parts.values()) part.getClass().getMethod("resetPose").invoke(part);
          apply.invoke(anim, t, 1f);
          if (!firstTime) sb.append(',');
          firstTime = false;
          sb.append('[').append(t).append(",{");
          boolean firstPart = true;
          for (Map.Entry<String, Object> e : parts.entrySet()) {
            if (!firstPart) sb.append(',');
            firstPart = false;
            Object p = e.getValue();
            sb.append('"').append(e.getKey()).append("\":");
            nums(sb, (Float) get(p, "x"), (Float) get(p, "y"), (Float) get(p, "z"), (Float) get(p, "xRot"), (Float) get(p, "yRot"),
              (Float) get(p, "zRot"), (Float) get(p, "xScale"), (Float) get(p, "yScale"), (Float) get(p, "zScale"));
          }
          sb.append("}]");
        }
        sb.append(']');
      }
    }
    System.out.print(sb.append("}\n"));
  }

  /**
   * The entity types' sizes, by registry name (the game's registries built by its own bootstrap): "types", each type's
   * EntityType.getDimensions() [width, height, eye height]; "own", the sizes its entity class (or a superclass) defines
   * for itself as static EntityDimensions fields — a baby's BABY_DIMENSIONS, a sitting camel's… — by field name;
   * "avatarPoses", a player's and a mannequin's by pose (Avatar.POSES). One line on stdout after "@@dimensions": the
   * bootstrap's log may write there.
   */
  static void dimensions() throws Exception {
    // (the bootstrap sends System.out to its log)
    java.io.PrintStream out = System.out;
    Class.forName("net.minecraft.SharedConstants").getMethod("tryDetectVersion").invoke(null);
    Class.forName("net.minecraft.server.Bootstrap").getMethod("bootStrap").invoke(null);
    Class<?> entityType = Class.forName("net.minecraft.world.entity.EntityType");
    Class<?> dimensionsClass = Class.forName("net.minecraft.world.entity.EntityDimensions");
    Method key = entityType.getMethod("getKey", entityType);
    // (the types' constants: EntityTypes since 26.3, EntityType before)
    Class<?> constants;
    try { constants = Class.forName("net.minecraft.world.entity.EntityTypes"); } catch (ClassNotFoundException e) { constants = entityType; }
    TreeMap<String, String> types = new TreeMap<>(), own = new TreeMap<>();
    for (Field f : constants.getFields()) {
      if (!java.lang.reflect.Modifier.isStatic(f.getModifiers()) || f.getType() != entityType) continue;
      Object type = f.get(null);
      String name = call(key.invoke(null, type), "getPath").toString();
      types.put(name, size(call(type, "getDimensions")));
      // (EntityType<Cow>: the entity's class, its own sizes and its superclasses')
      Class<?> c = (Class<?>) ((java.lang.reflect.ParameterizedType) f.getGenericType()).getActualTypeArguments()[0];
      TreeMap<String, String> fields = new TreeMap<>();
      for (; c != null; c = c.getSuperclass()) {
        for (Field d : c.getDeclaredFields()) {
          if (!java.lang.reflect.Modifier.isStatic(d.getModifiers()) || d.getType() != dimensionsClass) continue;
          d.setAccessible(true);
          fields.putIfAbsent(d.getName(), size(d.get(null)));
        }
      }
      if (!fields.isEmpty()) {
        StringBuilder sb = new StringBuilder("{");
        for (Map.Entry<String, String> e : fields.entrySet()) sb.append(sb.length() > 1 ? "," : "").append('"').append(e.getKey()).append("\":").append(e.getValue());
        own.put(name, sb.append('}').toString());
      }
    }
    Field posesField = Class.forName("net.minecraft.world.entity.Avatar").getDeclaredField("POSES");
    posesField.setAccessible(true);
    TreeMap<String, String> poses = new TreeMap<>();
    for (Map.Entry<?, ?> e : ((Map<?, ?>) posesField.get(null)).entrySet()) poses.put(e.getKey().toString(), size(e.getValue()));
    StringBuilder sb = new StringBuilder("@@dimensions{\"types\":");
    object(sb, types);
    sb.append(",\"own\":");
    object(sb, own);
    sb.append(",\"avatarPoses\":");
    object(sb, poses);
    out.println(sb.append('}'));
  }

  /** An EntityDimensions as [width, height, eye height] (and true when fixed: the scale does not change it). */
  static String size(Object d) throws Exception {
    StringBuilder sb = new StringBuilder();
    nums(sb, fl(d, "width"), fl(d, "height"), fl(d, "eyeHeight"));
    if ((Boolean) call(d, "fixed")) sb.insert(sb.length() - 1, ",true");
    return sb.toString();
  }

  static void object(StringBuilder sb, Map<String, String> values) {
    sb.append('{');
    boolean first = true;
    for (Map.Entry<String, String> e : values.entrySet()) {
      if (!first) sb.append(',');
      first = false;
      sb.append('"').append(e.getKey()).append("\":").append(e.getValue());
    }
    sb.append('}');
  }

  public static void main(String[] args) throws Exception {
    if (args.length > 0 && args[0].equals("--animations")) {
      animations(Arrays.asList(args).subList(1, args.length));
      return;
    }
    if (args.length > 0 && args[0].equals("--sample-animations")) {
      sampleAnimations(Arrays.asList(args).subList(1, args.length));
      return;
    }
    if (args.length > 0 && args[0].equals("--dimensions")) {
      dimensions();
      return;
    }
    Set<String> wanted = new HashSet<>(Arrays.asList(args));
    Class<?> layers = Class.forName("net.minecraft.client.model.geom.LayerDefinitions");
    Map<?, ?> roots = (Map<?, ?>) layers.getMethod("createRoots").invoke(null);
    TreeMap<String, Object> byName = new TreeMap<>();
    for (Map.Entry<?, ?> e : roots.entrySet()) {
      Object location = e.getKey();
      String model = call(location, "model").toString().replaceFirst("^minecraft:", "");
      byName.put(model + "#" + call(location, "layer"), e.getValue());
    }
    StringBuilder sb = new StringBuilder("{");
    boolean first = true;
    for (Map.Entry<String, Object> e : byName.entrySet()) {
      String key = e.getKey();
      if (!wanted.isEmpty() && !wanted.contains(key) && !wanted.contains(key.substring(0, key.indexOf('#')))) continue;
      if (!first) sb.append(",\n");
      first = false;
      Object definition = e.getValue(), material = get(definition, "material");
      Object root = call(get(definition, "mesh"), "getRoot");
      Object baked = call(definition, "bakeRoot");
      sb.append('"').append(key).append("\":{\"texture\":[").append(get(material, "xTexSize")).append(',')
        .append(get(material, "yTexSize")).append("],\"root\":");
      part(sb, root, baked);
      sb.append('}');
    }
    System.out.print(sb.append("}\n"));
  }
}
