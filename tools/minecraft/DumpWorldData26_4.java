// Read the game data that is absent from the official block/registry reports.
import com.google.gson.Gson;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.SharedConstants;
import net.minecraft.commands.Commands;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.server.Bootstrap;
import net.minecraft.server.WorldLoader;
import net.minecraft.server.packs.repository.ServerPacksSource;
import net.minecraft.server.permissions.LevelBasedPermissionSet;
import net.minecraft.util.Util;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.WorldDataConfiguration;
import net.minecraft.world.level.block.Block;

class DumpWorldData26_4 {
    public static void main(String[] args) throws Exception {
        var out = System.out;
        SharedConstants.tryDetectVersion();
        Bootstrap.bootStrap();
        var packs = ServerPacksSource.createVanillaTrustedRepository();
        var config = new WorldLoader.PackConfig(packs, WorldDataConfiguration.DEFAULT, false, true);
        var init = new WorldLoader.InitConfig(config, Commands.CommandSelection.DEDICATED, LevelBasedPermissionSet.GAMEMASTER);
        var access = Util.blockUntilDone(executor -> WorldLoader.load(init,
            context -> new WorldLoader.DataLoadOutput<Void>(null, context.datapackDimensions()),
            (resources, serverResources, layers, cookie) -> {
                serverResources.updateComponentsAndStaticRegistryTags();
                resources.close();
                return layers.compositeAccess();
            }, Util.backgroundExecutor(), executor)).get();
        var biomeRegistry = access.lookupOrThrow(Registries.BIOME);
        var biomes = new ArrayList<String>();
        for (int id = 0; id < biomeRegistry.size(); id++) biomes.add(biomeRegistry.getKey(biomeRegistry.byId(id)).getPath());
        var level = EmptyBlockGetter.INSTANCE;
        var pos = BlockPos.ZERO;

        var items = new LinkedHashMap<String, List<Integer>>();
        for (var item : BuiltInRegistries.ITEM) {
            items.put(BuiltInRegistries.ITEM.getKey(item).getPath(),
                List.of(item.getDefaultMaxStackSize(), item.getDefaultInstance().getMaxDamage()));
        }
        var entities = new LinkedHashMap<String, List<Float>>();
        for (var type : BuiltInRegistries.ENTITY_TYPE) {
            entities.put(BuiltInRegistries.ENTITY_TYPE.getKey(type).getPath(), List.of(type.getWidth(), type.getHeight()));
        }
        var blocks = new LinkedHashMap<String, Map<String, Object>>();
        for (var name : args) {
            var block = BuiltInRegistries.BLOCK.getValue(Identifier.withDefaultNamespace(name));
            var state = block.defaultBlockState();
            var states = new ArrayList<>(block.getStateDefinition().getPossibleStates());
            states.sort(Comparator.comparingInt(Block::getId));
            var shapes = states.stream().map(s -> s.getCollisionShape(level, pos).toAabbs().stream()
                .map(b -> List.of(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ)).toList()).toList();
            blocks.put(name, Map.of(
                "hardness", state.getDestroySpeed(level, pos),
                "resistance", block.getExplosionResistance(),
                "emitLight", state.getLightEmission(),
                "filterLight", state.getLightDampening(),
                "transparent", !state.canOcclude(),
                "requiresTool", state.requiresCorrectToolForDrops(),
                "shapes", shapes
            ));
        }
        out.println(new Gson().toJson(Map.of("items", items, "entities", entities, "blocks", blocks, "biomes", biomes)));
        out.flush();
        System.exit(0);
    }
}
