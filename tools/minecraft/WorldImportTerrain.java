// The terrain of a browser world made by the game itself, with what the player changed in it. Space Squid saves every
// chunk it made, without what only the game's generator gives: the structures' records (a fortress' mobs, /locate, the
// eyes of ender), the villagers, animals, shulkers, elytras and crystals, the blocks newer than 1.21.4 — and a tree cut
// at the edge of the explored land. So the copy's chunks are generated here by the pinned server's own classes, in
// the staged world, from the same seed and settings; then every block that is not the one the browser showed of that
// chunk — built, dug, grown, burnt — is put in it, with its block entity. No network, no tick: the world's own levels
// only, saved as the server saves them.
import java.net.Proxy;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import com.google.gson.*;
import com.mojang.serialization.Dynamic;
import net.minecraft.SystemReport;
import net.minecraft.commands.Commands;
import net.minecraft.core.*;
import net.minecraft.core.registries.*;
import net.minecraft.nbt.*;
import net.minecraft.resources.*;
import net.minecraft.server.*;
import net.minecraft.server.level.*;
import net.minecraft.server.level.progress.LoggingLevelLoadListener;
import net.minecraft.server.notifications.*;
import net.minecraft.server.packs.repository.*;
import net.minecraft.server.permissions.*;
import net.minecraft.server.players.*;
import net.minecraft.tags.*;
import net.minecraft.util.Util;
import net.minecraft.util.datafix.*;
import net.minecraft.util.debugchart.*;
import net.minecraft.world.Container;
import net.minecraft.world.entity.*;
import net.minecraft.world.entity.boss.enderdragon.EndCrystal;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.vehicle.minecart.MinecartChest;
import net.minecraft.world.level.*;
import net.minecraft.world.level.biome.*;
import net.minecraft.world.level.block.*;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.*;
import net.minecraft.world.level.chunk.storage.*;
import net.minecraft.world.level.dimension.end.EnderDragonFight;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.feature.EndSpikeFeature;
import net.minecraft.world.level.storage.*;
import net.minecraft.world.phys.AABB;

final class WorldImportTerrain extends MinecraftServer {
  /** LevelChunk.setBlockState: no drop, no side effect of a block entity gone, no onPlace (a portal, a fluid, a fire as they are). */
  static final int QUIET = Block.UPDATE_SUPPRESS_DROPS | Block.UPDATE_SKIP_BLOCK_ENTITY_SIDEEFFECTS | Block.UPDATE_SKIP_ON_PLACE;
  /** Chunks asked at a time: what a 1.5 GB heap holds with their unfinished neighbours. */
  static final int BATCH = 128;
  /** What tells a chunk that is not the game's land — a worldgen data pack's — from the game's own, which its player may have
   * built and dug in and a later version of the game makes with other ores and caves (26.4's frozen land: 27,163 blocks of a
   * chunk otherwise than 26.3's, and the ores elsewhere everywhere): cells of 4 × 4 × 4 blocks whose biome is another — none in 9
   * of 10 chunks of the game's, 90 of 1,536 once; 16 at least in Terralith's, 1,206 in half of them — ... */
  static final int OTHER_BIOMES = 8;
  /** ... or the land's shape, its ores and stones aside (land()): 1 to 163 blocks in half of the chunks, 1,041 at most, of the
   * game's; 2,304 to 10,421 in half of Terralith's (its oceans: from 5). Where most chunks of a batch are so, those are
   * the pack's; a chunk alone is from FOREIGN on: under it, it is what a player built or dug. */
  static final int FOREIGN_AROUND = 3000, FOREIGN = 16384;
  private final LocalSampleLogger samples = new LocalSampleLogger(4);

  private WorldImportTerrain(Thread thread, LevelStorageSource.LevelStorageAccess access, PackRepository packs, WorldStem stem, Services services) {
    super(thread, access, packs, stem, Optional.empty(), Proxy.NO_PROXY, DataFixers.getDataFixer(), services, LoggingLevelLoadListener.forDedicatedServer(), false, new NotificationManager(), DEFAULT_MIN_REKEY_TIME_MS);
  }
  @Override protected boolean initServer() {
    setPlayerList(new PlayerList(this, registries(), playerDataStorage, new EmptyNotificationService()) {});
    loadLevel();
    return true;
  }
  @Override protected SampleLogger getTickTimeLogger() { return samples; }
  @Override public boolean isTickTimeLoggingEnabled() { return false; }
  @Override public SystemReport fillServerSystemReport(SystemReport report) { return report; }
  @Override public LevelBasedPermissionSet operatorUserPermissions() { return LevelBasedPermissionSet.OWNER; }
  @Override public PermissionSet getFunctionCompilationPermissions() { return LevelBasedPermissionSet.OWNER; }
  @Override public boolean shouldRconBroadcast() { return false; }
  @Override public boolean isDedicatedServer() { return false; }
  @Override public int getRateLimitPacketsPerSecond() { return 0; }
  @Override public int getCommandSpamThresholdSeconds() { return 0; }
  @Override public int getChatSpamThresholdSeconds() { return 0; }
  @Override public boolean useNativeTransport() { return false; }
  @Override public boolean isPublished() { return false; }
  @Override public boolean shouldInformAdmins() { return false; }
  @Override public int getMaxPlayers() { return 0; }
  @Override public boolean isSingleplayerOwner(NameAndId player) { return false; }

  /** The staged world (already the server's layout) opened as the server's Main does, its levels made, nothing ticking. */
  static WorldImportTerrain open(Path world) throws Exception {
    Util.startTimerHackThread();
    var access = LevelStorageSource.createDefault(world.getParent()).createAccess(world.getFileName().toString());
    Dynamic<?> level = DataFixers.getFileFixer().fix(access, access.getUnfixedDataTagWithFallback(), new net.minecraft.util.worldupdate.UpgradeProgress());
    PackRepository packs = net.minecraft.server.packs.repository.ServerPacksSource.createPackRepository(access);
    var config = new WorldLoader.InitConfig(new WorldLoader.PackConfig(packs, LevelStorageSource.readDataConfig(level), false, false), Commands.CommandSelection.DEDICATED, LevelBasedPermissionSet.OWNER);
    WorldStem stem = Util.<WorldStem>blockUntilDone(executor -> WorldLoader.load(config, context -> {
      var dimensions = context.datapackDimensions().lookupOrThrow(Registries.LEVEL_STEM);
      var data = LevelStorageSource.getLevelDataAndDimensions(access, level, context.dataConfiguration(), dimensions, context.datapackWorldRegistries());
      return new WorldLoader.DataLoadOutput<>(data.worldDataAndGenSettings(), data.dimensions().dimensionsRegistryAccess());
    }, WorldStem::new, Util.backgroundExecutor(), executor)).get();
    var services = new Services(null, com.mojang.authlib.services.ServicesKeySet.EMPTY, null, null, null);
    var server = new WorldImportTerrain(Thread.currentThread(), access, packs, stem, services);
    server.initServer();
    return server;
  }

  private final Map<String, String> shown = new HashMap<>();
  /** The biomes newer than 1.21.4, which the browser named as another; those its generator did not make (of a later version than its data). */
  private final Set<String> newerBiomes = new HashSet<>(), laterBiomes = new HashSet<>();
  /** The chunks whose generator's entities — a mineshaft's chest minecarts — Space Squid put in its world, by dimension: what
   * its records have of them is all there is; the carts those records have, by their UUID. */
  private final Map<String, List<ChunkPos>> generated = new HashMap<>();
  private final Set<UUID> carts = new HashSet<>();
  /** Those of them whose animals are the browser world's too (since r24): what its records have of them is all there is. */
  private final Map<String, Set<ChunkPos>> born = new HashMap<>();
  private long blocks, stored;

  /** Whether the browser showed the game's own block `made` as `saved`: a block newer than 1.21.4, another in its place. */
  private boolean shownAs(BlockState made, BlockState saved) {
    String as = shown.get(BuiltInRegistries.BLOCK.getKey(made.getBlock()).getPath());
    return as != null && (as.equals("air") ? saved.isAir() : BuiltInRegistries.BLOCK.getKey(saved.getBlock()).getPath().equals(as));
  }

  /** The chunks of `level` saved in `regions` (1.21.4's), generated and given what the browser world has in them. */
  private void merge(ServerLevel level, Path regions) throws Exception {
    List<ChunkPos> saved = new ArrayList<>(); Map<Path, RegionFile> open = new HashMap<>();
    var info = new RegionStorageInfo("import", level.dimension(), "chunk");
    try (var files = Files.newDirectoryStream(regions, "r.*.mca")) {
      for (Path file : files) {
        String[] name = file.getFileName().toString().split("\\."); int rx = Integer.parseInt(name[1]), rz = Integer.parseInt(name[2]);
        RegionFile region = new RegionFile(info, file, file.getParent(), false); open.put(file, region);
        for (int i = 0; i < 1024; i++) { ChunkPos pos = new ChunkPos(rx * 32 + (i & 31), rz * 32 + (i >> 5)); if (region.hasChunk(pos)) saved.add(pos); }
      }
      // (neighbours together: the unfinished chunks around a batch are the next one's)
      saved.sort(Comparator.<ChunkPos>comparingInt(p -> p.x() >> 3).thenComparingInt(p -> p.z() >> 3).thenComparingInt(ChunkPos::x).thenComparingInt(ChunkPos::z));
      for (int from = 0; from < saved.size(); from += BATCH) {
        List<ChunkPos> batch = saved.subList(from, Math.min(saved.size(), from + BATCH));
        loadLand(level, batch);
        List<Saved> read = new ArrayList<>();
        for (ChunkPos pos : batch) {
          CompoundTag tag; RegionFile region = open.get(regions.resolve("r." + pos.getRegionX() + "." + pos.getRegionZ() + ".mca"));
          try (var in = region.getChunkDataInputStream(pos)) { tag = NbtIo.read(in, NbtAccounter.create(16 * 1024 * 1024)); }
          WorldImportItems.blockEntities(tag);
          tag = DataFixTypes.CHUNK.update(getFixerUpper(), tag, WorldImportItems.SOURCE, WorldImportItems.TARGET);
          read.add(saved(level, level.getChunk(pos.x(), pos.z()), SerializableChunkData.parse(level, level.palettedContainerFactory(), tag)));
          WorldImportItems.loose.clear();
        }
        boolean pack = pack(level, read);
        Map<ChunkPos, NoiseBiomeChunk> biomes = new HashMap<>(); for (Saved chunk : read) if (chunk.biomes != null) biomes.put(chunk.chunk.getPos(), chunk.biomes);
        for (Saved chunk : read) {
          put(level, chunk, chunk.shape > FOREIGN || (pack && another(level, chunk)), biomes);
          // (after the game's own entities of a foreign chunk are gone)
          for (var stack : chunk.loose) {
            ItemEntity lying = new ItemEntity(level, stack.x(), stack.y(), stack.z(), WorldImportItems.read(stack.stack()).copyWithCount(stack.stack().getIntOr("count", 1)), 0, 0, 0);
            lying.setUnlimitedLifetime(); level.addFreshEntity(lying);
          }
        }
        settle(level, batch);
      }
      // (those of the land the archive leaves out, which the game would make again with their carts: src/untouchedLand.ts)
      List<ChunkPos> left = new ArrayList<>(generated.getOrDefault(level.dimension().identifier().getPath(), List.of())); left.removeAll(new HashSet<>(saved));
      for (int from = 0; from < left.size(); from += BATCH) {
        List<ChunkPos> batch = left.subList(from, Math.min(left.size(), from + BATCH));
        loadLand(level, batch); for (ChunkPos pos : batch) withoutCarts(level, pos); settle(level, batch);
      }
      stored += saved.size();
    } finally { for (RegionFile region : open.values()) region.close(); }
  }
  /** `chunks` whole, asked together (the game's workers take them side by side). */
  private void load(ServerLevel level, List<ChunkPos> chunks) {
    for (ChunkPos pos : chunks) level.getChunkSource().addTicketWithRadius(TicketType.UNKNOWN, pos, 0);
    for (ChunkPos pos : chunks) level.getChunk(pos.x(), pos.z());
    while (level.getChunkSource().pollTask()) { } // (a chunk's entities are found once the task that follows it has run)
  }
  /** The same, none of the game's own animals in those where the browser world has had its own: a chunk is given its animals as it is
   * finished, unless the rule says no (NaturalSpawner.spawnMobsForChunkGeneration) — not its structures' mobs. */
  private void loadLand(ServerLevel level, List<ChunkPos> chunks) {
    Set<ChunkPos> had = born.getOrDefault(level.dimension().identifier().getPath(), Set.of());
    load(level, chunks.stream().filter(pos -> !had.contains(pos)).toList());
    List<ChunkPos> without = chunks.stream().filter(had::contains).toList(); if (without.isEmpty()) return;
    var rules = level.getGameRules(); Boolean was = rules.get(GameRules.SPAWN_MOBS);
    rules.set(GameRules.SPAWN_MOBS, false, this);
    try { load(level, without); } finally { rules.set(GameRules.SPAWN_MOBS, was, this); }
  }
  /** Their light up to date; then out of memory, written. */
  private void settle(ServerLevel level, List<ChunkPos> chunks) {
    var light = level.getChunkSource().getLightEngine();
    var lit = CompletableFuture.allOf(chunks.stream().map(pos -> light.waitForPendingTasks(pos.x(), pos.z())).toArray(CompletableFuture[]::new));
    managedBlock(() -> { light.tryScheduleUpdate(); return lit.isDone(); });
    for (int i = 0; i < 3; i++) { level.getChunkSource().tick(() -> true, false); runAllTasks(); }
  }

  /** A chunk the game made and what the browser world has of it: its sections (null: air), biomes (null: none), block
   * entities, the stacks its containers cannot hold. `empty`, `plain`: of the End and of the Nether plain() says; `shape`: how many of its blocks are
   * land in one and not in the other (the air of an empty End is none of the player's). */
  private record Saved(LevelChunk chunk, LevelChunkSection[] sections, NoiseBiomeChunk biomes, List<CompoundTag> blockEntities, List<WorldImportItems.Loose> loose, boolean empty, boolean plain, int shape) {}
  private Saved saved(ServerLevel level, LevelChunk chunk, SerializableChunkData data) {
    LevelChunkSection[] sections = new LevelChunkSection[level.getSectionsCount()];
    for (var section : data.sectionData()) if (section.chunkSection() != null) sections[level.getSectionIndexFromSectionY(section.y())] = section.chunkSection();
    boolean plain = plain(level, data), empty = plain && level.dimension() == Level.END;
    int[] shape = { 0 }; compare(chunk, sections, (pos, there, here) -> { if (!(empty && there.isAir()) && land(there) != land(here)) shape[0]++; });
    return new Saved(chunk, sections, data.noiseBiomeChunk(), data.blockEntities(), List.copyOf(WorldImportItems.loose), empty, plain && !empty, shape[0]);
  }
  /** What a block is of the land's shape: its ground (3), whatever stone, ore or soil it is, water (1), lava (2), or nothing — the air, the trees, the plants. */
  private static int land(BlockState state) {
    var fluid = state.getFluidState();
    return fluid.is(FluidTags.WATER) ? 1 : fluid.is(FluidTags.LAVA) ? 2 : state.isSolid() && !state.is(BlockTags.LEAVES) && !state.is(BlockTags.LOGS) ? 3 : 0;
  }
  /** Whether a chunk is another land than the one the game made there. */
  private boolean another(ServerLevel level, Saved saved) { return saved.shape > FOREIGN_AROUND || otherBiomes(level, saved) >= OTHER_BIOMES; }
  /** The cells of a chunk whose biome is not the game's there — not counted: one the browser could not name, and badlands,
   * which Space Squid writes where it says nothing. A dimension of one biome tells nothing. */
  private int otherBiomes(ServerLevel level, Saved saved) {
    var source = level.getChunkSource().getGenerator().getBiomeSource();
    if (saved.biomes == null || source.possibleBiomes().size() == 1) return 0;
    var made = source.createUncachedResolver(level.getChunkSource().randomState()); int others = 0, x0 = saved.chunk.getPos().x() * 4, z0 = saved.chunk.getPos().z() * 4;
    for (int index = 0; index < saved.sections.length; index++) if (saved.sections[index] != null) for (int i = 0; i < 64; i++) {
      int x = x0 + (i & 3), y = saved.chunk.getSectionYFromSectionIndex(index) * 4 + (i >> 4), z = z0 + (i >> 2 & 3); var there = saved.biomes.getNoiseBiome(x, y, z);
      if (!there.is(Biomes.BADLANDS) && !there.equals(made.getNoiseBiome(x, y, z)) && !in(newerBiomes, made.getNoiseBiome(x, y, z))) others++;
    }
    return others;
  }
  /** Whether most chunks of a batch are another land (32 of them looked at). */
  private boolean pack(ServerLevel level, List<Saved> batch) {
    int seen = 0, others = 0;
    for (int i = 0; i < batch.size(); i += Math.max(1, batch.size() / 32)) { seen++; if (another(level, batch.get(i))) others++; }
    return others * 2 > seen;
  }
  /** The chest minecarts the game made in a chunk gone, where the browser world has had its generator's. */
  private void withoutCarts(ServerLevel level, ChunkPos pos) {
    if (!generated.getOrDefault(level.dimension().identifier().getPath(), List.of()).contains(pos)) return;
    for (MinecartChest cart : level.getEntitiesOfClass(MinecartChest.class, box(level, pos))) if (cart.chunkPosition().equals(pos) && !carts.contains(cart.getUUID())) cart.setRemoved(Entity.RemovalReason.DISCARDED);
  }
  private static AABB box(ServerLevel level, ChunkPos pos) { return new AABB(pos.getMinBlockX(), level.getMinY(), pos.getMinBlockZ(), pos.getMaxBlockX() + 1, level.getMaxY() + 1, pos.getMaxBlockZ() + 1); }
  private interface Difference { void at(BlockPos pos, BlockState there, BlockState here); }
  /** Each block the browser world has (`there`) otherwise than the game made it (`here`), from the bottom up. */
  private static void compare(LevelChunk chunk, LevelChunkSection[] sections, Difference difference) {
    BlockState air = Blocks.AIR.defaultBlockState();
    for (int index = 0; index < sections.length; index++) {
      LevelChunkSection was = sections[index], made = chunk.getSection(index);
      if ((was == null || was.hasOnlyAir()) && made.hasOnlyAir()) continue;
      for (int y = 0; y < 16; y++) for (int z = 0; z < 16; z++) for (int x = 0; x < 16; x++) {
        BlockState there = was == null ? air : was.getBlockState(x, y, z), here = made.getBlockState(x, y, z);
        if (there != here) difference.at(chunk.getPos().getBlockAt(x, chunk.getSectionYFromSectionIndex(index) * 16 + y, z), there, here);
      }
    }
  }

  /** Whether a chunk is of Space Squid's plain Nether or empty End, the ones it makes with a superflat Overworld: it says no
   * biome, so each is prismarine-chunk's first one, which neither dimension has. */
  private static boolean plain(ServerLevel level, SerializableChunkData saved) {
    if (level.dimension() == Level.OVERWORLD || saved.noiseBiomeChunk() == null) return false;
    for (var data : saved.sectionData()) if (data.chunkSection() != null && saved.noiseBiomeChunk().getSection(data.y()).maybeHas(biome -> !biome.is(Biomes.BADLANDS))) return false;
    return true;
  }
  /** The biomes a chunk was saved with — a cell of 4 × 4 × 4 blocks each, as the game's until 26.4 —, block by block as the
   * game draws them from those cells, the ones around it among them (`around`; a chunk that is not there: its own nearest). */
  private static BiomeResolver biomes(ServerLevel level, Saved saved, Map<ChunkPos, NoiseBiomeChunk> around) {
    ChunkPos pos = saved.chunk.getPos(); int x0 = pos.x() * 4, z0 = pos.z() * 4;
    return new CachedChunkBiomeResolver(saved.chunk, (x, y, z) -> {
      NoiseBiomeChunk there = around.get(new ChunkPos(x >> 2, z >> 2));
      return there != null ? there.getNoiseBiome(x, y, z) : saved.biomes.getNoiseBiome(Math.clamp(x, x0, x0 + 3), y, Math.clamp(z, z0, z0 + 3));
    }, BiomeManager.obfuscateSeed(level.getSeed()));
  }
  /** Whether a block newer than 1.21.4 stays, `changed` put around it: one the browser showed as air, unless what bears it —
   * the block under it, behind it for a shelf mushroom — is the browser's (a litter over a hole, on a floor; another
   * chunk's: not known); any, if the game lets it stand there. */
  private static boolean stays(ServerLevel level, BlockPos pos, BlockState made, BlockState shown, Set<BlockPos> changed) {
    BlockPos bears = made.getBlock() instanceof ShelfMushroomBlock ? pos.relative(made.getValue(ShelfMushroomBlock.FACING).getOpposite()) : pos.below();
    return !(shown.isAir() && (changed.contains(bears) || !ChunkPos.containing(bears).equals(ChunkPos.containing(pos)))) && made.canSurvive(level, pos);
  }
  private static void set(ServerLevel level, LevelChunk chunk, BlockPos pos, BlockState state) {
    BlockState before = chunk.setBlockState(pos, state, QUIET); if (before != null) level.updatePOIOnBlockStateChange(pos, before, state);
  }

  /**
   * What the browser world has in a chunk put in the one the game made of it: each block that differs — the player's, and
   * the trees, ores and caves' plants where the two made them otherwise (the game itself never makes them twice the
   * same: it depends on the order of the chunks) —, then the block entities of those, and what a container of the land
   * holds once it has been opened. The rest stays the game's: its structures, mobs, loot not seen yet, newer blocks.
   * A chunk that is not the game's land (the plain Nether, a data pack's: `another`) is the browser's whole, without those.
   */
  private void put(ServerLevel level, Saved saved, boolean another, Map<ChunkPos, NoiseBiomeChunk> around) {
    LevelChunk chunk = saved.chunk; LevelChunkSection[] sections = saved.sections;
    for (BlockPos pos : chunk.getBlockEntitiesPos()) chunk.getBlockEntity(pos); // (out of their tags before one is replaced)
    boolean foreign = saved.plain || another;
    Map<BlockPos, BlockState> changed = new LinkedHashMap<>(), newer = new LinkedHashMap<>();
    compare(chunk, sections, (pos, there, here) -> { if (!(saved.empty && there.isAir())) (shownAs(here, there) ? newer : changed).put(pos, there); });
    if (foreign) changed.putAll(newer);
    changed.forEach((pos, state) -> set(level, chunk, pos, state));
    if (!foreign) newer.forEach((pos, shown) -> { if (!stays(level, pos, chunk.getBlockState(pos), shown, changed.keySet())) { set(level, chunk, pos, shown); blocks++; } });
    blocks += changed.size();
    for (CompoundTag tag : saved.blockEntities) {
      BlockPos pos = new BlockPos(tag.getIntOr("x", 0), tag.getIntOr("y", 0), tag.getIntOr("z", 0)); BlockState state = chunk.getBlockState(pos);
      if (!state.hasBlockEntity()) continue;
      if (!changed.containsKey(pos) && chunk.getBlockEntity(pos) instanceof BlockEntity own && (!(own instanceof Container) || tag.contains("LootTable"))) continue;
      BlockEntity entity = BlockEntity.loadStatic(pos, state, tag, registryAccess());
      WorldImportItems.need(entity != null, "source-block-entity", tag.getStringOr("id", ""));
      chunk.addAndRegisterBlockEntity(entity);
    }
    if (foreign) { chunk.setAllStarts(Map.of()); chunk.setAllReferences(Map.of()); }
    if (saved.biomes != null) keepBiomes(level, saved, foreign, around);
    // (a mob the game put where a block of the browser world is now)
    for (Entity entity : level.getEntitiesOfClass(Entity.class, box(level, chunk.getPos()))) if (foreign || (entity instanceof Mob && !level.noCollision(entity))) entity.setRemoved(Entity.RemovalReason.DISCARDED); // (not discard(): a chest minecart would drop what it holds)
    withoutCarts(level, chunk.getPos());
    chunk.markUnsaved();
  }

  /** The browser's biomes: a foreign chunk's, those the dimension has (the plain Nether's says nothing); another's, only where
   * the game has one its generator did not know yet (26.4's ice caves), whose blocks are not there either. */
  private void keepBiomes(ServerLevel level, Saved saved, boolean foreign, Map<ChunkPos, NoiseBiomeChunk> around) {
    var known = level.getChunkSource().getGenerator().getBiomeSource().possibleBiomes(); ChunkPos pos = saved.chunk.getPos(); BiomeResolver drawn = null;
    for (int index = 0; index < saved.sections.length; index++) {
      LevelChunkSection to = saved.chunk.getSection(index); var own = to.getBiomes();
      if (saved.sections[index] == null || (!foreign && !own.maybeHas(biome -> in(laterBiomes, biome)))) continue;
      if (drawn == null) drawn = biomes(level, saved, around);
      BiomeResolver was = drawn;
      to.fillBiome((x, y, z) -> {
        var made = own.get(x & 15, y & 15, z & 15); if (!foreign && !in(laterBiomes, made)) return made;
        var biome = was.getBiome(x, y, z); return known.contains(biome) && (foreign || !biome.is(Biomes.BADLANDS)) ? biome : made;
      }, pos.getMinBlockX(), saved.chunk.getSectionYFromSectionIndex(index) * 16, pos.getMinBlockZ());
    }
  }
  private static boolean in(Set<String> names, Holder<Biome> biome) { return names.contains(biome.unwrapKey().orElseThrow().identifier().getPath()); }

  /** The End of a world whose dragon is dead, as the kill leaves it: no crystal on the pillars, the first gateway open. */
  private void dragonKilled(ServerLevel level) throws Exception {
    List<ChunkPos> pillars = new ArrayList<>();
    for (var spike : EndSpikeFeature.getSpikesForLevel(level)) pillars.add(new ChunkPos(spike.getCenterX() >> 4, spike.getCenterZ() >> 4));
    for (int x = -7; x <= 6; x++) for (int z = -7; z <= 6; z++) if (Math.max(Math.abs(x * 2 + 1), Math.abs(z * 2 + 1)) >= 7) pillars.add(new ChunkPos(x, z)); // (the gateways' ring, 96 blocks out)
    load(level, pillars);
    for (EndCrystal crystal : level.getEntitiesOfClass(EndCrystal.class, new AABB(-128, 0, -128, 128, 256, 128))) crystal.discard();
    var open = EnderDragonFight.class.getDeclaredMethod("spawnNewGateway"); open.setAccessible(true); open.invoke(level.getDragonFight());
    settle(level, pillars);
  }

  /** `regions`: the saved chunks, a folder per dimension (overworld, the_nether, the_end). */
  static void merge(Path world, Path regions, JsonObject config) throws Exception {
    WorldImportTerrain server = open(world);
    try {
      for (var entry : config.getAsJsonObject("shown").entrySet()) server.shown.put(entry.getKey(), entry.getValue().getAsString());
      for (JsonElement biome : config.getAsJsonArray("newerBiomes")) server.newerBiomes.add(biome.getAsString());
      for (JsonElement biome : config.getAsJsonArray("laterBiomes")) server.laterBiomes.add(biome.getAsString());
      for (var entry : config.getAsJsonObject("generated").entrySet()) for (JsonElement at : entry.getValue().getAsJsonArray())
        server.generated.computeIfAbsent(entry.getKey(), dimension -> new ArrayList<>()).add(new ChunkPos(at.getAsJsonArray().get(0).getAsInt(), at.getAsJsonArray().get(1).getAsInt()));
      for (var entry : config.getAsJsonObject("born").entrySet()) for (JsonElement at : entry.getValue().getAsJsonArray())
        server.born.computeIfAbsent(entry.getKey(), dimension -> new HashSet<>()).add(new ChunkPos(at.getAsJsonArray().get(0).getAsInt(), at.getAsJsonArray().get(1).getAsInt()));
      for (JsonElement uuid : config.getAsJsonArray("carts")) { int[] ints = new Gson().fromJson(uuid, int[].class); server.carts.add(UUIDUtil.uuidFromIntArray(ints)); }
      for (ServerLevel level : server.getAllLevels()) {
        Path saved = regions.resolve(level.dimension().identifier().getPath());
        if (Files.isDirectory(saved)) server.merge(level, saved);
        if (level.getDragonFight() != null && config.get("dragonKilled").getAsBoolean()) server.dragonKilled(level);
      }
    } finally { server.stopServer(); }
    System.err.println("terrain: " + server.stored + " chunks generated, " + server.blocks + " blocks of the browser world put in them");
  }
}
