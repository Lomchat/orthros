// Where the game seats a rider, of each entity type of a vanilla server (tools/minecraft/riding-tables.mjs, on the 1.21.4
// server with its names given back): its attachments (EntityAttachments) where they are not what its size gives — the
// point a rider holds on to its vehicle by (VEHICLE: at its feet by default), the seats it offers (PASSENGER: one, at its
// height by default) —, as JSON: { "vehicle": { type: y }, "passenger": { type: [[x, y, z], …] } }.
//   java -cp <the named server and its libraries> DumpRidingTables.java <out.json>
import java.nio.file.*;
import java.util.*;
import net.minecraft.SharedConstants;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.entity.*;
import net.minecraft.world.phys.Vec3;

public class DumpRidingTables {
  /** a float's own decimals: 0.1875F as 0.1875, 0.6F as the double the game has */
  static String number(double v) { return v == Math.rint(v) ? Long.toString((long) v) : Double.toString(v); }

  public static void main(String[] args) throws Exception {
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();
    Map<String, String> vehicle = new TreeMap<>(), passenger = new TreeMap<>();
    for (EntityType<?> type : BuiltInRegistries.ENTITY_TYPE) {
      String name = BuiltInRegistries.ENTITY_TYPE.getKey(type).getPath();
      EntityDimensions size = type.getDimensions();
      Vec3 own = size.attachments().get(EntityAttachment.VEHICLE, 0, 0);
      if (own.y != 0 && !name.equals("player")) vehicle.put(name, number(own.y));
      List<String> seats = new ArrayList<>();
      for (int i = 0; ; i++) {
        Vec3 seat = size.attachments().getNullable(EntityAttachment.PASSENGER, i, 0);
        if (seat == null) break;
        seats.add("[" + number(seat.x) + "," + number(seat.y) + "," + number(seat.z) + "]");
      }
      if (seats.size() != 1 || !seats.get(0).equals("[0," + number(size.height()) + ",0]")) passenger.put(name, "[" + String.join(",", seats) + "]");
    }
    Files.writeString(Path.of(args[0]), "{\"vehicle\":" + object(vehicle) + ",\"passenger\":" + object(passenger) + "}\n");
  }

  static String object(Map<String, String> map) {
    StringJoiner out = new StringJoiner(",", "{", "}");
    map.forEach((k, v) -> out.add("\"" + k + "\":" + v));
    return out.toString();
  }
}
