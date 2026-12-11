import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.serialization.JsonOps;
import java.io.PrintStream;
import net.minecraft.SharedConstants;
import net.minecraft.commands.Commands;
import net.minecraft.core.Registry;
import net.minecraft.core.RegistryAccess;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.minecraft.resources.RegistryOps;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.Bootstrap;
import net.minecraft.server.WorldLoader;
import net.minecraft.server.packs.repository.PackRepository;
import net.minecraft.server.packs.repository.ServerPacksSource;
import net.minecraft.server.permissions.LevelBasedPermissionSet;
import net.minecraft.util.Util;
import net.minecraft.world.flag.FeatureFlags;
import net.minecraft.world.item.CreativeModeTab;
import net.minecraft.world.item.CreativeModeTabs;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.WorldDataConfiguration;

/**
 * The game's creative inventory tabs as its client builds them (CreativeModeTabs.tryRebuildTabContents), as JSON on
 * stdout: each tab's place, look and name key, its icon, its items (getDisplayItems) and the items it gives the search
 * tab (getSearchTabDisplayItems), each stack in the game's own item codec (ItemStack.CODEC: id, count, components). The
 * tabs are built over the vanilla data pack's registries and tags, loaded as a dedicated server loads them (WorldLoader:
 * enchantments, paintings, goat horns and their tags are data driven), for a world with the default features, by an
 * operator (the Operator Utilities tab filled). Also the registries' orders a stack's components name entries by:
 * potions and mob effects (static), and the data-driven ones as the server sends them (registry_data).
 * tools/minecraft/creative-tabs.mjs runs it and writes the client's table from it. No game code copied: the game's own
 * classes are called (compiled against the server's jar by the source launcher).
 * Run: java -cp <server jar>:<its libraries> DumpCreativeTabs.java (Java 25+).
 */
public class DumpCreativeTabs {
  static <T> JsonArray keysOf(RegistryAccess access, ResourceKey<? extends Registry<T>> key) {
    JsonArray out = new JsonArray();
    Registry<T> registry = access.lookupOrThrow(key);
    for (int id = 0; id < registry.size(); id++) out.add(registry.getKey(registry.byId(id)).toString());
    return out;
  }

  public static void main(String[] args) throws Exception {
    // (the game's bootstrap sends System.out to its log: the JSON goes to the real stdout)
    PrintStream out = System.out;
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();

    // ---- the vanilla data pack's registries and tags, loaded as a dedicated server loads a world's
    PackRepository packs = ServerPacksSource.createVanillaTrustedRepository();
    WorldLoader.PackConfig packConfig = new WorldLoader.PackConfig(packs, WorldDataConfiguration.DEFAULT, false, true);
    WorldLoader.InitConfig init = new WorldLoader.InitConfig(packConfig, Commands.CommandSelection.DEDICATED, LevelBasedPermissionSet.GAMEMASTER);
    RegistryAccess.Frozen access = Util.blockUntilDone(executor -> WorldLoader.load(init,
      context -> new WorldLoader.DataLoadOutput<Void>(null, context.datapackDimensions()),
      (resources, serverResources, layers, cookie) -> {
        serverResources.updateComponentsAndStaticRegistryTags();
        resources.close();
        return layers.compositeAccess();
      }, Util.backgroundExecutor(), executor)).get();

    // ---- the tabs as the client builds them: default features, an operator
    CreativeModeTabs.tryRebuildTabContents(FeatureFlags.DEFAULT_FLAGS, true, access);
    RegistryOps<JsonElement> ops = RegistryOps.create(JsonOps.INSTANCE, access);
    JsonObject root = new JsonObject();
    root.addProperty("version", SharedConstants.getCurrentVersion().name());
    JsonArray tabs = new JsonArray();
    for (CreativeModeTab tab : CreativeModeTabs.allTabs()) {
      JsonObject t = new JsonObject();
      t.addProperty("id", BuiltInRegistries.CREATIVE_MODE_TAB.getKey(tab).getPath());
      t.addProperty("name", tab.getDisplayName().getContents() instanceof TranslatableContents tr ? tr.getKey() : tab.getDisplayName().getString());
      t.addProperty("row", tab.row().name().toLowerCase());
      t.addProperty("column", tab.column());
      t.addProperty("alignedRight", tab.isAlignedRight());
      t.addProperty("type", tab.getType().name().toLowerCase());
      t.addProperty("background", tab.getBackgroundTexture().toString());
      t.addProperty("showTitle", tab.showTitle());
      t.addProperty("canScroll", tab.canScroll());
      t.add("icon", ItemStack.CODEC.encodeStart(ops, tab.getIconItem()).getOrThrow());
      JsonArray items = new JsonArray();
      for (ItemStack stack : tab.getDisplayItems()) items.add(ItemStack.CODEC.encodeStart(ops, stack).getOrThrow());
      t.add("items", items);
      JsonArray search = new JsonArray();
      for (ItemStack stack : tab.getSearchTabDisplayItems()) search.add(ItemStack.CODEC.encodeStart(ops, stack).getOrThrow());
      t.add("search", search);
      tabs.add(t);
    }
    root.add("tabs", tabs);

    // ---- the registries a stack's components name entries of, in their ids' order
    JsonObject registries = new JsonObject();
    registries.add("potion", keysOf(access, Registries.POTION));
    registries.add("mob_effect", keysOf(access, Registries.MOB_EFFECT));
    registries.add("enchantment", keysOf(access, Registries.ENCHANTMENT));
    registries.add("painting_variant", keysOf(access, Registries.PAINTING_VARIANT));
    registries.add("instrument", keysOf(access, Registries.INSTRUMENT));
    registries.add("banner_pattern", keysOf(access, Registries.BANNER_PATTERN));
    root.add("registries", registries);
    out.println(root);
    out.flush();
    System.exit(0);
  }
}
