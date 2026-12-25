// The outline of every block of a Minecraft server, for tools/minecraft/outline-shapes.mjs (its header says how it is run):
// BlockState.getShape with no entity looking, at two places, so that a block moved by its place (BlockState.getOffset: a
// flower, a bamboo) is given where it would be without, and named; its collision shape beside, to leave out what is the same.
// Printed as lines: @block <name> <moves: 0 or 1> <its properties, separated by commas>, then for each of its states
// @state <its values, in that order> <outline boxes, in 1/16> <collision boxes>.
import java.util.*;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.phys.Vec3;
import net.minecraft.world.phys.shapes.*;

public class DumpOutlineShapes {
  static final BlockPos A = BlockPos.ZERO, B = new BlockPos(3, 0, 5);

  static String boxes(VoxelShape shape, Vec3 back) {
    StringJoiner all = new StringJoiner(";", "[", "]");
    for (var b : shape.move(back.scale(-1)).toAabbs()) {
      StringJoiner one = new StringJoiner(",");
      for (double v : new double[] { b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ }) one.add(String.valueOf(Math.round(v * 16 * 10000) / 10000.0));
      all.add(one.toString());
    }
    return all.toString();
  }

  public static void main(String[] args) {
    net.minecraft.SharedConstants.tryDetectVersion();
    net.minecraft.server.Bootstrap.bootStrap();
    var level = EmptyBlockGetter.INSTANCE;
    var context = CollisionContext.empty();
    for (Block block : BuiltInRegistries.BLOCK) {
      var properties = List.copyOf(block.getStateDefinition().getProperties());
      boolean moves = false;
      for (BlockState s : block.getStateDefinition().getPossibleStates())
        moves |= !boxes(s.getShape(level, A, context), Vec3.ZERO).equals(boxes(s.getShape(level, B, context), Vec3.ZERO));
      StringJoiner names = new StringJoiner(",");
      for (Property<?> p : properties) names.add(p.getName());
      System.out.println("@block " + BuiltInRegistries.BLOCK.getKey(block).getPath() + " " + (moves ? 1 : 0) + " " + (properties.isEmpty() ? "-" : names));
      for (BlockState s : block.getStateDefinition().getPossibleStates()) {
        StringJoiner values = new StringJoiner(",");
        for (Property<?> p : properties) values.add(value(s, p));
        System.out.println("@state " + (properties.isEmpty() ? "-" : values) + " " + boxes(s.getShape(level, A, context), moves ? s.getOffset(A) : Vec3.ZERO) + " " + boxes(s.getCollisionShape(level, A, context), moves ? s.getOffset(A) : Vec3.ZERO));
      }
    }
  }

  static <T extends Comparable<T>> String value(BlockState s, Property<T> p) { return p.getName(s.getValue(p)); }
}
