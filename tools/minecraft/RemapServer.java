// An official Minecraft server of the years its classes were obfuscated (1.21.4) with their names given back, from
// Mojang's own mappings (ProGuard's text, downloads.server_mappings of its version): for the tools that read the game's
// codecs in its classes (item-components.mjs). Read, never served, never run as a server. The JDK's own copy of ASM does the
// renaming (JDK 21: java.base exports it on request), each member named after the class that declares it, through the
// class's parents.
//   java --add-exports java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED \
//        --add-exports java.base/jdk.internal.org.objectweb.asm.commons=ALL-UNNAMED RemapServer <mappings> <in.jar> <out.jar>
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;
import jdk.internal.org.objectweb.asm.*;
import jdk.internal.org.objectweb.asm.commons.*;

public class RemapServer {
  static final Map<String, String> classes = new HashMap<>(), namedToObf = new HashMap<>();
  /** obfOwner.obfName → name; obfOwner.obfName(obfDescriptor) → name */
  static final Map<String, String> fields = new HashMap<>(), methods = new HashMap<>();
  static final Map<String, List<String>> parents = new HashMap<>();

  static String descriptor(String type) {
    int dims = 0;
    while (type.endsWith("[]")) { dims++; type = type.substring(0, type.length() - 2); }
    String d = switch (type) {
      case "void" -> "V"; case "boolean" -> "Z"; case "byte" -> "B"; case "char" -> "C"; case "short" -> "S";
      case "int" -> "I"; case "long" -> "J"; case "float" -> "F"; case "double" -> "D";
      default -> { String internal = type.replace('.', '/'); yield "L" + namedToObf.getOrDefault(internal, internal) + ";"; }
    };
    return "[".repeat(dims) + d;
  }

  public static void main(String[] args) throws Exception {
    List<String> lines = Files.readAllLines(Path.of(args[0]));
    for (String line : lines) {
      if (line.startsWith("#") || line.startsWith(" ") || line.isBlank()) continue;
      String[] p = line.substring(0, line.length() - 1).split(" -> ");
      classes.put(p[1].replace('.', '/'), p[0].replace('.', '/'));
      namedToObf.put(p[0].replace('.', '/'), p[1].replace('.', '/'));
    }
    String owner = null;
    for (String line : lines) {
      if (line.startsWith("#") || line.isBlank()) continue;
      if (!line.startsWith(" ")) { owner = line.substring(0, line.length() - 1).split(" -> ")[1].replace('.', '/'); continue; }
      String entry = line.trim();
      if (entry.startsWith("#")) continue;
      String[] p = entry.split(" -> ");
      if (p[0].contains("(")) {
        String signature = p[0].replaceAll("^[0-9]+:[0-9]+:", "").replaceAll(":[0-9]+:[0-9]+$", "");
        int space = signature.indexOf(' '), open = signature.indexOf('(');
        String params = signature.substring(open + 1, signature.length() - 1);
        StringBuilder desc = new StringBuilder("(");
        if (!params.isEmpty()) for (String t : params.split(",")) desc.append(descriptor(t));
        desc.append(")").append(descriptor(signature.substring(0, space)));
        methods.put(owner + "." + p[1] + desc, signature.substring(space + 1, open));
      } else fields.put(owner + "." + p[1], p[0].substring(p[0].indexOf(' ') + 1));
    }
    Map<String, byte[]> entries = new LinkedHashMap<>();
    try (ZipInputStream in = new ZipInputStream(new FileInputStream(args[1]))) {
      for (ZipEntry e; (e = in.getNextEntry()) != null; ) if (!e.isDirectory()) entries.put(e.getName(), in.readAllBytes());
    }
    for (var e : entries.entrySet()) {
      if (!e.getKey().endsWith(".class")) continue;
      ClassReader r = new ClassReader(e.getValue());
      List<String> up = new ArrayList<>();
      if (r.getSuperName() != null) up.add(r.getSuperName());
      up.addAll(Arrays.asList(r.getInterfaces()));
      parents.put(r.getClassName(), up);
    }
    Remapper remapper = new Remapper() {
      @Override public String map(String name) { return classes.getOrDefault(name, name); }
      /** a member of `owner` or of the class it inherits it from */
      String find(String owner, String member, Map<String, String> table, Set<String> seen) {
        if (owner == null || !seen.add(owner)) return null;
        String found = table.get(owner + member);
        if (found != null) return found;
        for (String parent : parents.getOrDefault(owner, List.of())) if ((found = find(parent, member, table, seen)) != null) return found;
        return null;
      }
      @Override public String mapMethodName(String owner, String name, String desc) {
        if (name.startsWith("<")) return name;
        String found = find(owner, "." + name + desc, methods, new HashSet<>());
        return found != null ? found : name;
      }
      @Override public String mapFieldName(String owner, String name, String desc) {
        String found = find(owner, "." + name, fields, new HashSet<>());
        return found != null ? found : name;
      }
      @Override public String mapRecordComponentName(String owner, String name, String desc) { return mapFieldName(owner, name, desc); }
      @Override public String mapInvokeDynamicMethodName(String name, String desc) { return name; }
    };
    try (ZipOutputStream out = new ZipOutputStream(new FileOutputStream(args[2]))) {
      for (var e : entries.entrySet()) {
        String name = e.getKey();
        // (its signature: of the classes it had)
        if (name.startsWith("META-INF/") && (name.endsWith(".SF") || name.endsWith(".RSA") || name.endsWith(".DSA") || name.equals("META-INF/MANIFEST.MF"))) continue;
        byte[] data = e.getValue();
        if (name.endsWith(".class")) {
          ClassReader r = new ClassReader(data);
          ClassWriter w = new ClassWriter(0);
          r.accept(new ClassRemapper(w, remapper), 0);
          data = w.toByteArray();
          name = remapper.map(r.getClassName()) + ".class";
        }
        out.putNextEntry(new ZipEntry(name));
        out.write(data);
        out.closeEntry();
      }
    }
  }
}
