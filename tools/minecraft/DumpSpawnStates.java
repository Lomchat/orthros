// What the vanilla server says of each block state when an animal looks for a place to be born (NaturalSpawner,
// SpawnPlacements), for the check of the browser's single player (tools/minecraft/squid-creatures-check.mjs --vanilla, on the
// 1.21.4 server with its names given back: official-server.mjs namedServer): the bits below for each state id, as runs
// "<bits in base 36>*<count in base 36>" joined by ",".
//   1 it counts for the heightmap MOTION_BLOCKING, 2 leaves, 4 isPathfindable(LAND), 8 16 32 isValidSpawn for a cow, a
//   parrot, a polar bear, 64 128 256 NaturalSpawner.isValidEmptySpawnBlock for a cow, a fox, a polar bear
//   java -cp <the named server and its libraries> DumpSpawnStates.java <out.txt>
import java.nio.file.*;
import net.minecraft.SharedConstants;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.server.*;
import net.minecraft.server.packs.PackType;
import net.minecraft.server.packs.repository.ServerPacksSource;
import net.minecraft.server.packs.resources.MultiPackResourceManager;
import net.minecraft.tags.TagLoader;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.NaturalSpawner;
import net.minecraft.world.level.block.*;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.pathfinder.PathComputationType;

public class DumpSpawnStates {
  static int empty(BlockState state, EntityType<?> type, int bit) {
    return NaturalSpawner.isValidEmptySpawnBlock(EmptyBlockGetter.INSTANCE, BlockPos.ZERO, state, state.getFluidState(), type) ? bit : 0;
  }
  static int bits(BlockState state) {
    var level = EmptyBlockGetter.INSTANCE;
    return (Heightmap.Types.MOTION_BLOCKING.isOpaque().test(state) ? 1 : 0) | (state.getBlock() instanceof LeavesBlock ? 2 : 0) | (state.isPathfindable(PathComputationType.LAND) ? 4 : 0)
      | (state.isValidSpawn(level, BlockPos.ZERO, EntityType.COW) ? 8 : 0) | (state.isValidSpawn(level, BlockPos.ZERO, EntityType.PARROT) ? 16 : 0) | (state.isValidSpawn(level, BlockPos.ZERO, EntityType.POLAR_BEAR) ? 32 : 0)
      | empty(state, EntityType.COW, 64) | empty(state, EntityType.FOX, 128) | empty(state, EntityType.POLAR_BEAR, 256);
  }
  public static void main(String[] args) throws Exception {
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();
    // (the blocks' tags — the rails, the fires — are the vanilla data pack's)
    try (var data = new MultiPackResourceManager(PackType.SERVER_DATA, List.of(ServerPacksSource.createVanillaPackSource()))) {
      TagLoader.loadTagsForExistingRegistries(data, RegistryLayer.createRegistryAccess().getLayer(RegistryLayer.STATIC)).forEach(tags -> tags.apply());
    }
    StringBuilder out = new StringBuilder();
    int last = -1, count = 0;
    for (int id = 0; id <= Block.BLOCK_STATE_REGISTRY.size(); id++) {
      int bits = id < Block.BLOCK_STATE_REGISTRY.size() ? bits(Block.BLOCK_STATE_REGISTRY.byId(id)) : -1;
      if (bits == last) { count++; continue; }
      if (count > 0) out.append(out.isEmpty() ? "" : ",").append(Integer.toString(last, 36)).append(count > 1 ? "*" + Integer.toString(count, 36) : "");
      last = bits; count = 1;
    }
    Files.writeString(Path.of(args[0]), out);
  }
}
