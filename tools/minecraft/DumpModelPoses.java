import java.lang.reflect.*;
import java.util.*;

/**
 * The poses the game's own entity models take, as JSON on stdout (after "@@poses": the bootstrap may log there), read from
 * its client jar by reflection: for each model asked for, its layer baked, render states of random fields given to its
 * setupAnim, every part's place, turn, scale and visibility after it, and the matrix its renderer draws it with
 * (setupRotations at a body turned to 180°, scale(-1, -1, 1), its scale(), translate(0, -1.501, 0)). What
 * tools/minecraft/model-poses.mjs checks the web client's own poses against.
 * Arguments, one a model: name|layer|model class under net.minecraft.client.model|renderer class under
 * net.minecraft.client.renderer.entity|1 for a baby|how many states.
 */
public class DumpModelPoses {
  static final Random RANDOM = new Random(7);

  static Field field(Class<?> c, String name) throws Exception {
    for (; c != null; c = c.getSuperclass()) {
      try {
        Field f = c.getDeclaredField(name);
        f.setAccessible(true);
        return f;
      } catch (NoSuchFieldException e) { /* the superclass's */ }
    }
    throw new NoSuchFieldException(name);
  }

  /** The most derived method of that name taking a state of that class first. */
  static Method method(Class<?> c, String name, int parameters, Class<?> state) {
    for (; c != null; c = c.getSuperclass()) {
      for (Method m : c.getDeclaredMethods()) {
        if (!m.getName().equals(name) || m.getParameterCount() != parameters || m.isBridge()) continue;
        if (parameters > 0 && !m.getParameterTypes()[0].isAssignableFrom(state)) continue;
        m.setAccessible(true);
        return m;
      }
    }
    throw new IllegalStateException("no " + name);
  }

  static float between(double from, double to) { return (float) (from + RANDOM.nextDouble() * (to - from)); }
  static float sometimes(double to) { return RANDOM.nextInt(3) == 0 ? 0 : between(0, to); }
  static String num(float v) { return Float.isNaN(v) || Float.isInfinite(v) ? "null" : Float.toString(v); }

  static void parts(StringBuilder sb, String name, Object part) throws Exception {
    Class<?> c = part.getClass();
    sb.append(name.equals("root") ? "" : ",").append('"').append(name).append("\":[");
    for (String n : new String[] { "x", "y", "z", "xRot", "yRot", "zRot", "xScale", "yScale", "zScale" }) sb.append(num((Float) field(c, n).get(part))).append(',');
    sb.append(field(c, "visible").get(part)).append(']');
    for (Map.Entry<?, ?> e : ((Map<?, ?>) field(c, "children").get(part)).entrySet()) parts(sb, e.getKey().toString(), e.getValue());
  }

  /** A field's random value: an amount (0 a third of the time), a time, an angle, by the name the game gives it. */
  static float value(String name, boolean baby, String model) {
    return switch (name) {
      case "ageInTicks" -> between(0, 3000);
      case "walkAnimationPos" -> between(0, 200);
      // (a baby fox's walk is a keyframe animation: entity-models.mjs checks those)
      case "walkAnimationSpeed" -> model.endsWith("BabyFoxModel") ? 0 : between(0, 1);
      case "xRot" -> between(-60, 60);
      case "yRot" -> between(-70, 70);
      case "ageScale" -> baby ? 0.5f : 1;
      case "scale" -> 1;
      case "crouchAmount", "headRollAngle", "tailAngle", "flapTime", "tailAnimation" -> between(0, 5);
      case "rollTime" -> sometimes(33);
      case "stunnedTicksRemaining" -> sometimes(40);
      case "attackTicksRemaining" -> sometimes(10);
      case "attackAnimationRemainingTicks" -> RANDOM.nextInt(11);
      case "xBodyRot", "zBodyRot" -> between(-180, 180);
      case "tentacleAngle", "flapAngle", "shakeAnim" -> between(0, 2);
      case "squish" -> between(-0.5, 1);
      case "size" -> 1 + RANDOM.nextInt(6);
      case "fuseRemainingTicks" -> sometimes(14);
      case "invulnerableTicks" -> sometimes(220);
      case "rammingXHeadRot" -> sometimes(0.9);
      // (a baby panda does not roll its head: PandaRenderer)
      case "rollAmount" -> baby && model.endsWith("PandaModel") ? 0 : sometimes(1);
      case "sitAmount", "lieOnBackAmount", "lieDownAmount", "lieDownAmountTail", "relaxStateOneAmount", "standScale", "eatAnimation", "standAnimation", "feedingAnimation",
           "roarAnimation", "spikesAnimation", "peekAmount", "playingDeadFactor", "inWaterFactor", "onGroundFactor", "movingFactor", "spinningProgress", "holdingAnimationProgress" -> sometimes(1);
      default -> 0;
    };
  }

  static final Set<String> FALSE = Set.of("isUpsideDown", "isAutoSpinAttack", "isFullyFrozen", "isInvisible", "isInvisibleToPlayer", "hasRedOverlay", "isDiscrete", "isConverting", "isSuffocating");

  public static void main(String[] args) throws Exception {
    java.io.PrintStream out = System.out;
    Class.forName("net.minecraft.SharedConstants").getMethod("tryDetectVersion").invoke(null);
    Class.forName("net.minecraft.server.Bootstrap").getMethod("bootStrap").invoke(null);
    Map<String, Object> layers = new HashMap<>();
    for (Map.Entry<?, ?> e : ((Map<?, ?>) Class.forName("net.minecraft.client.model.geom.LayerDefinitions").getMethod("createRoots").invoke(null)).entrySet()) {
      Object l = e.getKey();
      layers.put(l.getClass().getMethod("model").invoke(l).toString().replaceFirst("^minecraft:", "") + "#" + l.getClass().getMethod("layer").invoke(l), e.getValue());
    }
    Class<?> partClass = Class.forName("net.minecraft.client.model.geom.ModelPart"), stackClass = Class.forName("com.mojang.blaze3d.vertex.PoseStack");
    Field theUnsafe = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe");
    theUnsafe.setAccessible(true);
    sun.misc.Unsafe unsafe = (sun.misc.Unsafe) theUnsafe.get(null);
    StringBuilder sb = new StringBuilder("@@poses[");
    for (String line : args) {
      String[] a = line.split("\\|");
      String name = a[0];
      boolean baby = a[4].equals("1"), dragon = name.equals("ender_dragon");
      Object layer = layers.get(a[1]);
      if (layer == null) throw new IllegalStateException("no layer " + a[1]);
      Class<?> modelClass = Class.forName("net.minecraft.client.model." + a[2]);
      Constructor<?> make = modelClass.getDeclaredConstructor(partClass);
      make.setAccessible(true);
      Object model = make.newInstance(layer.getClass().getMethod("bakeRoot").invoke(layer));
      // (its renderer without its constructor, which asks for the game's window: only its own arithmetic is called)
      Object renderer = unsafe.allocateInstance(Class.forName("net.minecraft.client.renderer.entity." + a[3]));
      Class<?> stateClass = method(renderer.getClass(), "createRenderState", 0, null).invoke(renderer).getClass();
      for (int n = Integer.parseInt(a[5]); n > 0; n--) {
        Object state = stateClass.getDeclaredConstructor().newInstance();
        StringBuilder written = new StringBuilder("{");
        for (Class<?> c = stateClass; c != Object.class; c = c.getSuperclass()) {
          for (Field f : c.getDeclaredFields()) {
            if (Modifier.isStatic(f.getModifiers()) || Modifier.isFinal(f.getModifiers())) continue;
            f.setAccessible(true);
            String key = f.getName();
            Class<?> type = f.getType();
            if (type == float.class) {
              float v = value(key, baby, a[2]);
              f.setFloat(state, v);
              written.append('"').append(key).append("\":").append(num(v)).append(',');
            } else if (type == int.class) {
              int v = key.equals("sneezeTime") ? RANDOM.nextInt(22) : key.equals("size") ? 1 + RANDOM.nextInt(6) : 0;
              f.setInt(state, v);
              written.append('"').append(key).append("\":").append(v).append(',');
            } else if (type == boolean.class) {
              boolean v = key.equals("isBaby") ? baby : !FALSE.contains(key) && (key.equals("isFaceplanted") ? RANDOM.nextInt(5) == 0 : RANDOM.nextBoolean());
              f.setBoolean(state, v);
              written.append('"').append(key).append("\":").append(v).append(',');
            } else if (type.isEnum() && (key.equals("attachFace") || type.getName().contains("ParrotModel"))) {
              // (a parrot on a shoulder aside: its last pose)
              Object[] values = type.getEnumConstants();
              Object v = values[RANDOM.nextInt(key.equals("attachFace") ? values.length : 4)];
              f.set(state, v);
              written.append('"').append(key).append("\":\"").append(((Enum<?>) v).name()).append("\",");
            }
          }
        }
        // (a shulker's head turns from its body, here at 0)
        if (name.equals("shulker")) field(stateClass, "yHeadRot").setFloat(state, field(stateClass, "yRot").getFloat(state));
        // (a guardian's eye: its look from a body turned at random, who it looks at from its eyes — no one now and then)
        if (name.endsWith("guardian") && RANDOM.nextInt(4) > 0) {
          Class<?> vec = Class.forName("net.minecraft.world.phys.Vec3");
          Constructor<?> at = vec.getConstructor(double.class, double.class, double.class);
          float body = between(-180, 180), x = between(-15, 15), y = between(-8, 8), z = between(-15, 15);
          float head = body + field(stateClass, "yRot").getFloat(state);
          field(stateClass, "lookDirection").set(state, vec.getMethod("directionFromRotation", float.class, float.class).invoke(null, field(stateClass, "xRot").getFloat(state), head));
          field(stateClass, "eyePosition").set(state, at.newInstance(100, 60, -50));
          field(stateClass, "lookAtPosition").set(state, at.newInstance(100.0 + x, 60.0 + y, -50.0 + z));
          written.append("\"facing\":").append(Math.toRadians(180 - body)).append(",\"look\":{\"x\":").append(x).append(",\"y\":").append(y).append(",\"z\":").append(z).append("},");
        }
        if (dragon) {
          Object history = field(stateClass, "flightHistory").get(state);
          Method record = history.getClass().getMethod("record", double.class, float.class);
          double y = 70, egg = between(0, 400);
          float yaw = between(0, 360), partial = between(0, 1);
          written.append("\"samples\":[");
          for (int i = 0, count = 30 + RANDOM.nextInt(80); i < count; i++) {
            y += between(-0.5, 0.5);
            yaw += between(-6, 6);
            float wrapped = ((yaw + 180) % 360 + 360) % 360 - 180;
            record.invoke(history, y, wrapped);
            written.append(i > 0 ? "," : "").append('[').append(y).append(',').append(wrapped).append(']');
          }
          field(stateClass, "partialTicks").setFloat(state, partial);
          field(stateClass, "distanceToEgg").setDouble(state, egg);
          written.append("],\"partialTick\":").append(partial).append(",\"distanceToEgg\":").append(egg).append(',');
        }
        method(modelClass, "setupAnim", 1, stateClass).invoke(model, state);
        if (sb.charAt(sb.length() - 1) != '[') sb.append(',');
        sb.append("{\"name\":\"").append(name).append("\",\"state\":").append(written, 0, written.length() - 1).append("},\"parts\":{");
        parts(sb, "root", model.getClass().getMethod("root").invoke(model));
        sb.append('}');
        if (!dragon) {
          Object stack = stackClass.getConstructor().newInstance();
          method(renderer.getClass(), "setupRotations", 4, stateClass).invoke(renderer, state, stack, 180f, 1f);
          stackClass.getMethod("scale", float.class, float.class, float.class).invoke(stack, -1f, -1f, 1f);
          method(renderer.getClass(), "scale", 2, stateClass).invoke(renderer, state, stack);
          stackClass.getMethod("translate", float.class, float.class, float.class).invoke(stack, 0f, -1.501f, 0f);
          Object last = stackClass.getMethod("last").invoke(stack), matrix = last.getClass().getMethod("pose").invoke(last);
          float[] m = (float[]) matrix.getClass().getMethod("get", float[].class).invoke(matrix, (Object) new float[16]);
          sb.append(",\"matrix\":[");
          for (int i = 0; i < 16; i++) sb.append(i > 0 ? "," : "").append(num(m[i]));
          sb.append(']');
        }
        sb.append('}');
      }
    }
    out.println(sb.append(']'));
  }
}
