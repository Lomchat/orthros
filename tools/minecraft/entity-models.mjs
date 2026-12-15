#!/usr/bin/env node
// The entity models the web client's renderer lacks (docs/browser-ports.md, "Minecraft ports", "Entity models"), read
// from the game's own client jar: its model layers and keyframe animations (DumpModelLayers.java, by reflection — the
// jar and its libraries fetched from Mojang's servers, each checked by its SHA-1, lock.json client.entityModels) and its
// paintings (data/minecraft/painting_variant), written as the renderer's vanillaModels.json (read by the vanillaModel.ts
// of minecraft-renderer's patch, src-patches/0020-entity-models.patch; the elder guardian's for its curse,
// 0032-death-and-game-events.patch; the mobs' variant and baby models, 0040-mob-variants.patch; 26.3's mobs,
// 0065-native-26-3.patch; the keyframe-animated mobs, 0088-keyframe-animations.patch; the mounts, their equipment layers, the
// elytra's wings, the bogged and the parched, 0089-mob-equipment-layers.patch): each model's texture size and part tree,
// its cubes as the game defines them; the renderer bakes them the way the game does (bakeCube below, the same code as its
// bakeJavaCube), which this script checks against the game's own baked polygons for every cube. Also the entity sizes
// and eye heights the renderer attaches leads, fishing lines and beams by (entityDimensions below; the renderer's
// tetherPoints.ts, 0097-leads-and-beams.patch). And every keyframe animation of the client (AnimationDefinition: each class of
// net.minecraft.client.animation.definitions, every field) as the renderer's vanillaAnimations.json, a file of its own:
// the page loads it once the world shows (a chunk of its own, minecraft-renderer's loadVanillaAnimations), not with the
// first download. And the models of the animals and monsters that a join loads after it (LATER_MODELS below), the
// renderer's vanillaLaterModels.json.
// Run at each build of the client (lib.sh mc_entity_models, from build.sh and dev.sh build: nothing read from Mojang's
// jar is in Git): its outputs for the locked version, the same bytes at each run, are checked against lock.json
// client.entityModels.output.sha256, .later.sha256 and .animations.sha256 — the renderer's patch is written against
// them. For another version of the game: --version, then the lock's jar, version JSON and digests, and the patch, together.
//   node tools/minecraft/entity-models.mjs [--version 26.3] [--out <file>] [--later-out <file>] [--animations-out <file>]
//     --out   the models' file written (default: stdout)
//     --later-out  the later models' file written (default: none)
//     --animations-out  the animations' file written (default: none)
//     --list  every layer of the version's client (model#layer), nothing written
//     --tree <layer>...  those layers' parts and cubes, nothing written
// Needs Java 25 or newer (ORTHROS_JAVA, else /usr/lib/jvm/java-25-openjdk-amd64/bin/java, else java); its downloads
// (~110 MB) are kept in /tmp/orthros-scratch/mcbuild/cache/mc-models/.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def }
const version = opt('--version', '26.3')
const out = opt('--out')
const cache = '/tmp/orthros-scratch/mcbuild/cache/mc-models'

// The models written: the renderer's name → the game's layer and the texture it is drawn with by default (the game's
// own, textures/entity/…: the client ships the same files, mc-assets' latest textures); `only`: the parts whose cubes
// are kept (the chest of a chest boat, drawn over the renderer's own boat). Part names are the game's: the renderer
// animates them by name, as the game's models do.
export const MODELS = {
  armadillo: { layer: 'armadillo#main', texture: 'textures/entity/armadillo/armadillo.png' },
  breeze: { layer: 'breeze#main', texture: 'textures/entity/breeze/breeze.png' },
  camel: { layer: 'camel#main', texture: 'textures/entity/camel/camel.png' },
  camel_saddle: { layer: 'camel#saddle', texture: 'textures/entity/equipment/camel_saddle/saddle.png' },
  camel_husk_saddle: { layer: 'camel_husk#saddle', texture: 'textures/entity/equipment/camel_husk_saddle/saddle.png' },
  breeze_eyes: { layer: 'breeze#eyes', texture: 'textures/entity/breeze/breeze_eyes.png' },
  breeze_wind: { layer: 'breeze#wind', texture: 'textures/entity/breeze/breeze_wind.png' },
  creaking: { layer: 'creaking#main', texture: 'textures/entity/creaking/creaking.png' },
  creaking_eyes: { layer: 'creaking#eyes', texture: 'textures/entity/creaking/creaking_eyes.png' },
  copper_golem: { layer: 'copper_golem#main', texture: 'textures/entity/copper_golem/copper_golem.png' },
  copper_golem_eyes: { layer: 'copper_golem#eyes', texture: 'textures/entity/copper_golem/copper_golem_eyes.png' },
  happy_ghast: { layer: 'happy_ghast#main', texture: 'textures/entity/ghast/happy_ghast.png' },
  happy_ghast_ropes: { layer: 'happy_ghast_ropes#main', texture: 'textures/entity/ghast/happy_ghast_ropes.png' },
  happy_ghast_harness: { layer: 'happy_ghast_harness#main', texture: 'textures/entity/equipment/happy_ghast_body/white_harness.png' },
  nautilus: { layer: 'nautilus#main', texture: 'textures/entity/nautilus/nautilus.png' },
  zombie_nautilus: { layer: 'zombie_nautilus#main', texture: 'textures/entity/nautilus/zombie_nautilus.png' },
  zombie_nautilus_coral: { layer: 'zombie_nautilus_coral#main', texture: 'textures/entity/nautilus/zombie_nautilus_coral.png' },
  wind_charge: { layer: 'wind_charge#main', texture: 'textures/entity/projectiles/wind_charge.png' },
  end_crystal: { layer: 'end_crystal#main', texture: 'textures/entity/end_crystal/end_crystal.png' },
  boat_chest: { layer: 'chest_boat/oak#main', texture: 'textures/entity/chest_boat/oak.png', only: ['chest_bottom', 'chest_lid', 'chest_lock'] },
  raft: { layer: 'boat/bamboo#main', texture: 'textures/entity/boat/bamboo.png' },
  chest_raft: { layer: 'chest_boat/bamboo#main', texture: 'textures/entity/chest_boat/bamboo.png' },
  // (the elder guardian's curse: the model the game sweeps past the camera, ElderGuardianParticle — the client's
  // gameEvents/ElderGuardianOverlay; the mob itself is still the renderer's own model)
  elder_guardian: { layer: 'elder_guardian#main', texture: 'textures/entity/guardian/guardian_elder.png' },
  // (mob variants and babies, minecraft-renderer's mobModels.ts: the farm animals whose variants have models of their
  // own — the cold and warm cows, the cold pig and chicken —, the sheep with its wool, the creeper with its charge, the
  // arrows and stingers stuck in players, and every mob's baby model; the texture of each is its variant's, chosen by
  // the renderer)
  cow: { layer: 'cow#main', texture: 'textures/entity/cow/cow_temperate.png' },
  cold_cow: { layer: 'cold_cow#main', texture: 'textures/entity/cow/cow_cold.png' },
  warm_cow: { layer: 'warm_cow#main', texture: 'textures/entity/cow/cow_warm.png' },
  pig: { layer: 'pig#main', texture: 'textures/entity/pig/pig_temperate.png' },
  cold_pig: { layer: 'cold_pig#main', texture: 'textures/entity/pig/pig_cold.png' },
  pig_saddle: { layer: 'pig#saddle', texture: 'textures/entity/equipment/pig_saddle/saddle.png' },
  chicken: { layer: 'chicken#main', texture: 'textures/entity/chicken/chicken_temperate.png' },
  cold_chicken: { layer: 'cold_chicken#main', texture: 'textures/entity/chicken/chicken_cold.png' },
  sheep: { layer: 'sheep#main', texture: 'textures/entity/sheep/sheep.png' },
  sheep_wool: { layer: 'sheep#wool', texture: 'textures/entity/sheep/sheep_wool.png' },
  creeper: { layer: 'creeper#main', texture: 'textures/entity/creeper/creeper.png' },
  creeper_armor: { layer: 'creeper#armor', texture: 'textures/entity/creeper/creeper_armor.png' },
  arrow: { layer: 'arrow#main', texture: 'textures/entity/projectiles/arrow.png' },
  bee_stinger: { layer: 'bee_stinger#main', texture: 'textures/entity/bee/bee_stinger.png' },
  armadillo_baby: { layer: 'armadillo_baby#main', texture: 'textures/entity/armadillo/armadillo_baby.png' },
  axolotl_baby: { layer: 'axolotl_baby#main', texture: 'textures/entity/axolotl/axolotl_lucy_baby.png' },
  camel_baby: { layer: 'camel_baby#main', texture: 'textures/entity/camel/camel_baby.png' },
  chicken_baby: { layer: 'chicken_baby#main', texture: 'textures/entity/chicken/chicken_temperate_baby.png' },
  cow_baby: { layer: 'cow_baby#main', texture: 'textures/entity/cow/cow_temperate_baby.png' },
  cold_cow_baby: { layer: 'cold_cow_baby#main', texture: 'textures/entity/cow/cow_cold_baby.png' },
  warm_cow_baby: { layer: 'warm_cow_baby#main', texture: 'textures/entity/cow/cow_warm_baby.png' },
  drowned_baby: { layer: 'drowned_baby#main', texture: 'textures/entity/zombie/drowned_baby.png' },
  drowned_baby_outer: { layer: 'drowned_baby#outer', texture: 'textures/entity/zombie/drowned_outer_layer_baby.png' },
  happy_ghast_baby: { layer: 'happy_ghast_baby#main', texture: 'textures/entity/ghast/happy_ghast_baby.png' },
  husk_baby: { layer: 'husk_baby#main', texture: 'textures/entity/zombie/husk_baby.png' },
  llama_baby: { layer: 'llama_baby#main', texture: 'textures/entity/llama/llama_creamy_baby.png' },
  llama_baby_decor: { layer: 'llama_baby#decor', texture: 'textures/entity/equipment/llama_body/trader_llama_baby.png' },
  mooshroom_baby: { layer: 'mooshroom_baby#main', texture: 'textures/entity/cow/mooshroom_red_baby.png' },
  nautilus_baby: { layer: 'nautilus_baby#main', texture: 'textures/entity/nautilus/nautilus_baby.png' },
  pig_baby: { layer: 'pig_baby#main', texture: 'textures/entity/pig/pig_temperate_baby.png' },
  piglin_baby: { layer: 'piglin_baby#main', texture: 'textures/entity/piglin/piglin_baby.png' },
  zombified_piglin_baby: { layer: 'zombified_piglin_baby#main', texture: 'textures/entity/piglin/zombified_piglin_baby.png' },
  rabbit_baby: { layer: 'rabbit_baby#main', texture: 'textures/entity/rabbit/rabbit_brown_baby.png' },
  sheep_baby: { layer: 'sheep_baby#main', texture: 'textures/entity/sheep/sheep_baby.png' },
  sheep_baby_wool: { layer: 'sheep_baby#wool', texture: 'textures/entity/sheep/sheep_wool_baby.png' },
  sniffer_baby: { layer: 'sniffer_baby#main', texture: 'textures/entity/sniffer/snifflet.png' },
  villager_baby: { layer: 'villager_baby#main', texture: 'textures/entity/villager/villager_baby.png' },
  zombie_baby: { layer: 'zombie_baby#main', texture: 'textures/entity/zombie/zombie_baby.png' },
  zombie_villager_baby: { layer: 'zombie_villager_baby#main', texture: 'textures/entity/zombie_villager/zombie_villager_baby.png' },
  // (the armour the humanoid babies wear, HumanoidArmorLayer's baby model set: one for the zombie, husk, drowned and
  // zombie villager — their layers are the same —, one for the piglins; drawn with the armour's humanoid_baby texture)
  zombie_baby_helmet: { layer: 'zombie_baby#helmet', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  zombie_baby_chestplate: { layer: 'zombie_baby#chestplate', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  zombie_baby_leggings: { layer: 'zombie_baby#leggings', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  zombie_baby_boots: { layer: 'zombie_baby#boots', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  piglin_baby_helmet: { layer: 'piglin_baby#helmet', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  piglin_baby_chestplate: { layer: 'piglin_baby#chestplate', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  piglin_baby_leggings: { layer: 'piglin_baby#leggings', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  piglin_baby_boots: { layer: 'piglin_baby#boots', texture: 'textures/entity/equipment/humanoid_baby/iron.png' },
  cushion: { layer: 'cushion#main', texture: 'textures/entity/cushion/white_cushion.png' },
  // (the block entities' models the renderer draws over their block — minecraft-renderer's blockEntityOverlays.ts: the
  // enchanting table's and the lectern's book)
  book: { layer: 'book#main', texture: 'textures/entity/enchantment/enchanting_table_book.png' },
  // (the conduit's parts, ConduitRenderer: its shell while inactive; its cage, its two winds and its eye while active —
  // blockEntityVisuals.ts)
  conduit_shell: { layer: 'conduit#shell', texture: 'textures/entity/conduit/base.png' },
  conduit_cage: { layer: 'conduit#cage', texture: 'textures/entity/conduit/cage.png' },
  conduit_wind: { layer: 'conduit#wind', texture: 'textures/entity/conduit/wind.png' },
  conduit_eye: { layer: 'conduit#eye', texture: 'textures/entity/conduit/closed_eye.png' },
  // (the mobs the game animates with keyframes that the renderer drew with models of its own, without the game's parts —
  // minecraft-renderer's keyframeAnimations.ts: the warden and its glowing layers (WardenRenderer's
  // LivingEntityEmissiveLayers: the same model's bioluminescent, pulsating spots, tendrils and heart parts), the frog, the
  // sniffer, the bat and the adult rabbit)
  warden: { layer: 'warden#main', texture: 'textures/entity/warden/warden.png' },
  warden_bioluminescent: { layer: 'warden#bioluminescent', texture: 'textures/entity/warden/warden_bioluminescent_layer.png' },
  warden_pulsating_spots: { layer: 'warden#pulsating_spots', texture: 'textures/entity/warden/warden_pulsating_spots_1.png' },
  warden_tendrils: { layer: 'warden#tendrils', texture: 'textures/entity/warden/warden.png' },
  warden_heart: { layer: 'warden#heart', texture: 'textures/entity/warden/warden_heart.png' },
  frog: { layer: 'frog#main', texture: 'textures/entity/frog/frog_temperate.png' },
  sniffer: { layer: 'sniffer#main', texture: 'textures/entity/sniffer/sniffer.png' },
  bat: { layer: 'bat#main', texture: 'textures/entity/bat/bat.png' },
  rabbit: { layer: 'rabbit#main', texture: 'textures/entity/rabbit/rabbit_brown.png' },
  // (mobs with what they wear — minecraft-renderer's mobEquipment.ts and mountModels.ts —: the mounts on the game's models
  // with their equipment layers (SimpleEquipmentLayer: body armour and saddles; WolfArmorLayer; LlamaDecorLayer), the
  // elytra's wings (WingsLayer), the bogged and the parched with their own model — the bogged's mushrooms, the parched's
  // clothes — and their armour model set; each equipment layer's texture is the item's, chosen by the renderer)
  horse: { layer: 'horse#main', texture: 'textures/entity/horse/horse_brown.png' },
  horse_armor: { layer: 'horse_armor#main', texture: 'textures/entity/equipment/horse_body/iron.png' },
  horse_saddle: { layer: 'horse#saddle', texture: 'textures/entity/equipment/horse_saddle/saddle.png' },
  donkey: { layer: 'donkey#main', texture: 'textures/entity/horse/donkey.png' },
  donkey_saddle: { layer: 'donkey#saddle', texture: 'textures/entity/equipment/donkey_saddle/saddle.png' },
  mule: { layer: 'mule#main', texture: 'textures/entity/horse/mule.png' },
  mule_saddle: { layer: 'mule#saddle', texture: 'textures/entity/equipment/mule_saddle/saddle.png' },
  skeleton_horse: { layer: 'skeleton_horse#main', texture: 'textures/entity/horse/horse_skeleton.png' },
  skeleton_horse_saddle: { layer: 'skeleton_horse#saddle', texture: 'textures/entity/equipment/skeleton_horse_saddle/saddle.png' },
  zombie_horse: { layer: 'zombie_horse#main', texture: 'textures/entity/horse/horse_zombie.png' },
  zombie_horse_saddle: { layer: 'zombie_horse#saddle', texture: 'textures/entity/equipment/zombie_horse_saddle/saddle.png' },
  undead_horse_armor: { layer: 'undead_horse_armor#main', texture: 'textures/entity/equipment/horse_body/iron.png' },
  llama: { layer: 'llama#main', texture: 'textures/entity/llama/llama_creamy.png' },
  llama_decor: { layer: 'llama#decor', texture: 'textures/entity/equipment/llama_body/trader_llama.png' },
  wolf: { layer: 'wolf#main', texture: 'textures/entity/wolf/wolf.png' },
  wolf_armor: { layer: 'wolf_armor#main', texture: 'textures/entity/equipment/wolf_body/armadillo_scute.png' },
  strider: { layer: 'strider#main', texture: 'textures/entity/strider/strider.png' },
  strider_saddle: { layer: 'strider#saddle', texture: 'textures/entity/equipment/strider_saddle/saddle.png' },
  nautilus_saddle: { layer: 'nautilus#saddle', texture: 'textures/entity/equipment/nautilus_saddle/saddle.png' },
  nautilus_armor: { layer: 'nautilus_armor#main', texture: 'textures/entity/equipment/nautilus_body/iron.png' },
  elytra: { layer: 'elytra#main', texture: 'textures/entity/equipment/wings/elytra.png' },
  elytra_baby: { layer: 'elytra_baby#main', texture: 'textures/entity/equipment/wings/elytra.png' },
  bogged: { layer: 'bogged#main', texture: 'textures/entity/skeleton/bogged.png' },
  bogged_outer: { layer: 'bogged#outer', texture: 'textures/entity/skeleton/bogged_overlay.png' },
  bogged_helmet: { layer: 'bogged#helmet', texture: 'textures/entity/equipment/humanoid/iron.png' },
  bogged_chestplate: { layer: 'bogged#chestplate', texture: 'textures/entity/equipment/humanoid/iron.png' },
  bogged_leggings: { layer: 'bogged#leggings', texture: 'textures/entity/equipment/humanoid_leggings/iron.png' },
  bogged_boots: { layer: 'bogged#boots', texture: 'textures/entity/equipment/humanoid/iron.png' },
  parched: { layer: 'parched#main', texture: 'textures/entity/skeleton/parched.png' },
  parched_helmet: { layer: 'parched#helmet', texture: 'textures/entity/equipment/humanoid/iron.png' },
  parched_chestplate: { layer: 'parched#chestplate', texture: 'textures/entity/equipment/humanoid/iron.png' },
  parched_leggings: { layer: 'parched#leggings', texture: 'textures/entity/equipment/humanoid_leggings/iron.png' },
  parched_boots: { layer: 'parched#boots', texture: 'textures/entity/equipment/humanoid/iron.png' }
}

// The models of a file of its own (--later-out), which the page loads with the chunk a join asks for after its first
// download (minecraft-renderer's legacyModels.ts): the animals and monsters whose models move each in their own way
// (its animalModels.ts, monsterModels.ts, dragonModel.ts: their setupAnim), and these animals' babies.
export const LATER_MODELS = {
  fox_baby: { layer: 'fox_baby#main', texture: 'textures/entity/fox/fox_baby.png' },
  panda_baby: { layer: 'panda_baby#main', texture: 'textures/entity/panda/panda_baby.png' },
  polar_bear_baby: { layer: 'polar_bear_baby#main', texture: 'textures/entity/bear/polarbear_baby.png' },
  bee_baby: { layer: 'bee_baby#main', texture: 'textures/entity/bee/bee_baby.png' },
  cat_baby: { layer: 'cat_baby#main', texture: 'textures/entity/cat/cat_tabby_baby.png' },
  ocelot_baby: { layer: 'ocelot_baby#main', texture: 'textures/entity/cat/ocelot_baby.png' },
  goat_baby: { layer: 'goat_baby#main', texture: 'textures/entity/goat/goat_baby.png' },
  turtle_baby: { layer: 'turtle_baby#main', texture: 'textures/entity/turtle/turtle_baby.png' },
  dolphin_baby: { layer: 'dolphin_baby#main', texture: 'textures/entity/dolphin/dolphin_baby.png' },
  squid_baby: { layer: 'squid_baby#main', texture: 'textures/entity/squid/squid_baby.png' },
  glow_squid_baby: { layer: 'glow_squid_baby#main', texture: 'textures/entity/squid/glow_squid_baby.png' },
  hoglin_baby: { layer: 'hoglin_baby#main', texture: 'textures/entity/hoglin/hoglin_baby.png' },
  zoglin_baby: { layer: 'zoglin_baby#main', texture: 'textures/entity/hoglin/zoglin_baby.png' },
  horse_baby: { layer: 'horse_baby#main', texture: 'textures/entity/horse/horse_brown_baby.png' },
  skeleton_horse_baby: { layer: 'skeleton_horse_baby#main', texture: 'textures/entity/horse/horse_skeleton_baby.png' },
  zombie_horse_baby: { layer: 'zombie_horse_baby#main', texture: 'textures/entity/horse/horse_zombie_baby.png' },
  donkey_baby: { layer: 'donkey_baby#main', texture: 'textures/entity/horse/donkey_baby.png' },
  mule_baby: { layer: 'mule_baby#main', texture: 'textures/entity/horse/mule_baby.png' },
  wolf_baby: { layer: 'wolf_baby#main', texture: 'textures/entity/wolf/wolf_baby.png' },
  strider_baby: { layer: 'strider_baby#main', texture: 'textures/entity/strider/strider_baby.png' },
  allay: { layer: 'allay#main', texture: 'textures/entity/allay/allay.png' },
  fox: { layer: 'fox#main', texture: 'textures/entity/fox/fox.png' },
  panda: { layer: 'panda#main', texture: 'textures/entity/panda/panda.png' },
  polar_bear: { layer: 'polar_bear#main', texture: 'textures/entity/bear/polarbear.png' },
  ravager: { layer: 'ravager#main', texture: 'textures/entity/illager/ravager.png' },
  hoglin: { layer: 'hoglin#main', texture: 'textures/entity/hoglin/hoglin.png' },
  zoglin: { layer: 'zoglin#main', texture: 'textures/entity/hoglin/zoglin.png' },
  bee: { layer: 'bee#main', texture: 'textures/entity/bee/bee.png' },
  parrot: { layer: 'parrot#main', texture: 'textures/entity/parrot/parrot_red_blue.png' },
  cat: { layer: 'cat#main', texture: 'textures/entity/cat/cat_black.png' },
  ocelot: { layer: 'ocelot#main', texture: 'textures/entity/cat/ocelot.png' },
  goat: { layer: 'goat#main', texture: 'textures/entity/goat/goat.png' },
  turtle: { layer: 'turtle#main', texture: 'textures/entity/turtle/turtle.png' },
  dolphin: { layer: 'dolphin#main', texture: 'textures/entity/dolphin/dolphin.png' },
  squid: { layer: 'squid#main', texture: 'textures/entity/squid/squid.png' },
  axolotl: { layer: 'axolotl#main', texture: 'textures/entity/axolotl/axolotl_lucy.png' },
  cod: { layer: 'cod#main', texture: 'textures/entity/fish/cod.png' },
  salmon: { layer: 'salmon#main', texture: 'textures/entity/fish/salmon.png' },
  tropical_fish_small: { layer: 'tropical_fish_small#main', texture: 'textures/entity/fish/tropical_a.png' },
  tropical_fish_large: { layer: 'tropical_fish_large#main', texture: 'textures/entity/fish/tropical_b.png' },
  pufferfish_small: { layer: 'pufferfish_small#main', texture: 'textures/entity/fish/pufferfish.png' },
  pufferfish_medium: { layer: 'pufferfish_medium#main', texture: 'textures/entity/fish/pufferfish.png' },
  pufferfish_big: { layer: 'pufferfish_big#main', texture: 'textures/entity/fish/pufferfish.png' },
  tadpole: { layer: 'tadpole#main', texture: 'textures/entity/tadpole/tadpole.png' },
  sulfur_cube: { layer: 'sulfur_cube#main', texture: 'textures/entity/sulfur_cube/sulfur_cube_outer.png' },
  sulfur_cube_inner: { layer: 'sulfur_cube#inner', texture: 'textures/entity/sulfur_cube/sulfur_cube_inner.png' },
  sulfur_cube_small: { layer: 'sulfur_cube_small#main', texture: 'textures/entity/sulfur_cube/sulfur_cube_outer_small.png' },
  sulfur_cube_small_inner: { layer: 'sulfur_cube_small#inner', texture: 'textures/entity/sulfur_cube/sulfur_cube_inner_small.png' },
  slime: { layer: 'slime#main', texture: 'textures/entity/slime/slime.png' },
  slime_outer: { layer: 'slime#outer', texture: 'textures/entity/slime/slime.png' },
  magma_cube: { layer: 'magma_cube#main', texture: 'textures/entity/slime/magmacube.png' },
  guardian: { layer: 'guardian#main', texture: 'textures/entity/guardian/guardian.png' },
  shulker: { layer: 'shulker#main', texture: 'textures/entity/shulker/shulker.png' },
  silverfish: { layer: 'silverfish#main', texture: 'textures/entity/silverfish/silverfish.png' },
  endermite: { layer: 'endermite#main', texture: 'textures/entity/endermite/endermite.png' },
  snow_golem: { layer: 'snow_golem#main', texture: 'textures/entity/snow_golem/snow_golem.png' },
  wither: { layer: 'wither#main', texture: 'textures/entity/wither/wither.png' },
  wither_armor: { layer: 'wither#armor', texture: 'textures/entity/wither/wither_armor.png' },
  phantom: { layer: 'phantom#main', texture: 'textures/entity/phantom/phantom.png' },
  vex: { layer: 'vex#main', texture: 'textures/entity/illager/vex.png' },
  ghast: { layer: 'ghast#main', texture: 'textures/entity/ghast/ghast.png' },
  ender_dragon: { layer: 'ender_dragon#main', texture: 'textures/entity/enderdragon/dragon.png' }
}

/** The classes holding the game's keyframe animations (net.minecraft.client.animation.definitions), from its jar. */
function animationClasses(jar) {
  return execFileSync('unzip', ['-Z1', jar, 'net/minecraft/client/animation/definitions/*'], { encoding: 'utf8' })
    .split('\n').map(n => /definitions\/([A-Za-z0-9]+)\.class$/.exec(n)?.[1]).filter(n => n && n !== 'package-info').sort()
}

async function fetchChecked(url, sha1, file) {
  // (a file without a digest — Mojang's list of versions — is fetched again each time)
  if (sha1 && fs.existsSync(file) && hash(fs.readFileSync(file), 'sha1') === sha1) return file
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  const body = Buffer.from(await res.arrayBuffer())
  if (sha1 && hash(body, 'sha1') !== sha1) throw new Error(`${url}: SHA-1 ${hash(body, 'sha1')}, expected ${sha1}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(`${file}.part`, body)
  fs.renameSync(`${file}.part`, file)
  return file
}
const hash = (buf, algo) => crypto.createHash(algo).update(buf).digest('hex')

/** The client jar and its libraries (natives aside), fetched from Mojang's servers: the classpath. */
export async function classpath() {
  // (the version the lock names: its version JSON, whatever Mojang's list of versions says — a build fetches nothing
  // without a digest; another version: from that list)
  const locked = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client.entityModels
  let entry = locked?.version === version && locked.versionJson ? { url: locked.versionJson, sha1: locked.versionJsonSha1 } : undefined
  if (!entry) {
    const manifest = JSON.parse(fs.readFileSync(await fetchChecked('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', undefined, `${cache}/version_manifest_v2.json`)))
    entry = manifest.versions.find(v => v.id === version)
    if (!entry) throw new Error(`no version ${version} in Mojang's manifest`)
  }
  const meta = JSON.parse(fs.readFileSync(await fetchChecked(entry.url, entry.sha1, `${cache}/${version}/${version}.json`)))
  if (locked?.version === version && locked.clientJarSha1 !== meta.downloads.client.sha1) {
    throw new Error(`${version}'s client jar is ${meta.downloads.client.sha1}, lock.json client.entityModels says ${locked.clientJarSha1}`)
  }
  const files = [await fetchChecked(meta.downloads.client.url, meta.downloads.client.sha1, `${cache}/${version}/client.jar`)]
  for (const lib of meta.libraries) {
    const a = lib.downloads?.artifact
    if (!a || /natives/.test(lib.name) || /natives/.test(a.path)) continue
    files.push(await fetchChecked(a.url, a.sha1, `${cache}/libraries/${a.path}`))
  }
  return { files, clientSha1: meta.downloads.client.sha1 }
}

function java() {
  if (process.env.ORTHROS_JAVA) return process.env.ORTHROS_JAVA
  const jdk25 = '/usr/lib/jvm/java-25-openjdk-amd64/bin/java'
  return fs.existsSync(jdk25) ? jdk25 : 'java'
}

/**
 * DumpModelLayers.java's output for those arguments (or another such program's: model-poses.mjs), run in a folder of its own, removed after: the game's code sets up its
 * logging, which writes logs/ (latest.log, the older ones gzipped) in the current folder — the builder's, often the
 * repository's.
 */
export function runDumper(cp, args, program = 'DumpModelLayers.java') {
  const cwd = fs.mkdtempSync(path.join(cache, 'dumper-'))
  try {
    return execFileSync(java(), ['-cp', cp.files.join(':'), path.join(here, program), ...args],
      { cwd, maxBuffer: 1 << 30, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}

function dump(cp, layers) {
  return JSON.parse(runDumper(cp, layers))
}

/**
 * Every keyframe animation of the client, by "Class.FIELD", in the renderer's form (vanillaModel.ts
 * loadVanillaAnimations): { length (s), looping, bones: { part: [{ target, keyframes }] } } — target position, rotation
 * or scale (the vectors as the game adds them to the part: pixels, radians, scale less 1), each keyframe [time, x, y, z,
 * interpolation (0 linear, 1 Catmull-Rom)] followed by its post target's three numbers when they differ from its pre
 * target's (none in 26.3) —, its numbers to a ten-thousandth.
 */
function animations(cp) {
  const all = dump(cp, ['--animations', ...animationClasses(cp.files[0])])
  const out = {}
  for (const name of Object.keys(all).sort()) {
    const def = all[name]
    const bones = {}
    for (const [part, channels] of Object.entries(def.bones)) {
      bones[part] = channels.map(c => ({
        target: c.target,
        keyframes: c.keyframes.map(([t, pre, post, interpolation]) => {
          const k = [r(t), ...pre.map(r), interpolation === 'catmullrom' ? 1 : 0]
          return post.some((v, i) => r(v) !== r(pre[i])) ? [...k, ...post.map(r)] : k
        })
      }))
    }
    out[name] = { length: r(def.length), looping: def.looping, bones }
  }
  checkAnimations(cp, out)
  return out
}

/**
 * The renderer's playing of an animation (vanillaModel.ts applyVanillaAnimation, the game's KeyframeAnimation.apply: the
 * same code): its parts' offsets at `millis`, at full weight — { part: [x, y, z, xRot, yRot, zRot, xScale, yScale,
 * zScale] } from a part at rest.
 */
export function playAnimation(def, millis) {
  let seconds = millis / 1000
  if (def.looping) seconds %= def.length
  const pre = (k, i) => k[1 + i], post = (k, i) => (k.length > 5 ? k[5 + i] : k[1 + i])
  const catmullrom = (t, p0, p1, p2, p3) => 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t)
  const out = {}
  for (const [part, channels] of Object.entries(def.bones)) {
    const pose = (out[part] = [0, 0, 0, 0, 0, 0, 1, 1, 1])
    for (const channel of channels) {
      const kfs = channel.keyframes
      let next = kfs.findIndex(k => seconds <= k[0])
      if (next < 0) next = kfs.length
      const i = Math.max(0, next - 1), j = Math.min(kfs.length - 1, i + 1)
      const a = kfs[i], b = kfs[j]
      const alpha = j === i ? 0 : Math.min(1, Math.max(0, (seconds - a[0]) / (b[0] - a[0])))
      const at = channel.target === 'position' ? 0 : channel.target === 'rotation' ? 3 : 6
      for (let k = 0; k < 3; k++) {
        pose[at + k] += b[4] === 1
          ? catmullrom(alpha, post(kfs[Math.max(0, i - 1)], k), post(a, k), post(b, k), post(kfs[Math.min(kfs.length - 1, j + 1)], k))
          : post(a, k) + (pre(b, k) - post(a, k)) * alpha
      }
    }
  }
  return out
}

/** The animations written, played as the renderer plays them, against the game's own playing of them (DumpModelLayers
 * --sample-animations: its KeyframeAnimation on parts of the same names) at a few times each: the same poses. */
function checkAnimations(cp, written) {
  const theirs = dump(cp, ['--sample-animations', ...animationClasses(cp.files[0])])
  const problems = []
  for (const [name, samples] of Object.entries(theirs)) {
    if (!written[name]) { problems.push(`${name}: not written`); continue }
    for (const [millis, parts] of samples) {
      const mine = playAnimation(written[name], millis)
      for (const [part, pose] of Object.entries(parts)) {
        // (the written numbers to a ten-thousandth: radians, pixels and scales within a few thousandths)
        const worst = Math.max(...pose.map((v, i) => Math.abs(v - (mine[part]?.[i] ?? (i < 6 ? 0 : 1)))))
        if (worst > 2e-3) problems.push(`${name} at ${millis} ms: ${part} differs by ${worst}`)
      }
    }
  }
  if (problems.length) throw new Error(`the animations written do not play as the game's:\n${problems.slice(0, 20).join('\n')}`)
  console.error(`${Object.keys(theirs).length} keyframe animations played as the game plays them`)
}

/**
 * The entity sizes the renderer attaches leads, fishing lines and beams by (minecraft-renderer's tetherPoints.ts: eye
 * heights), read from the game's registries (DumpModelLayers.java --dimensions), each [width, height, eye height] (and
 * true: a fixed size, the scale attribute not applied), numbers to a ten-thousandth: "types", the types whose eye height
 * is not the game's default 0.85 of their height (EntityDimensions.defaultEyeHeight); "own", the sizes a type's class
 * defines for itself (a baby's, a sitting camel's, a digging sniffer's, a small or marker armour stand's…); "sleeping",
 * LivingEntity's sleeping size, which every living type has; "avatarPoses", a player's by pose (Avatar.POSES).
 */
function entityDimensions(cp) {
  const text = runDumper(cp, ['--dimensions'])
  // (the game's bootstrap logs on stdout: the table is the line after its mark)
  const line = text.split('\n').find(l => l.startsWith('@@dimensions'))
  if (!line) throw new Error('DumpModelLayers.java --dimensions wrote no table')
  const all = JSON.parse(line.slice('@@dimensions'.length))
  const size = d => [...d.slice(0, 3).map(r), ...(d[3] ? [true] : [])]
  const f = Math.fround
  const types = {}
  for (const [name, d] of Object.entries(all.types)) if (f(f(0.85) * f(d[1])) !== f(d[2])) types[name] = size(d)
  const own = {}
  let sleeping
  for (const [name, fields] of Object.entries(all.own)) {
    const kept = {}
    for (const [field, d] of Object.entries(fields)) {
      if (field === 'SLEEPING_DIMENSIONS') sleeping = size(d)
      // (a player's STANDING_DIMENSIONS is its type's)
      else if (JSON.stringify(d) !== JSON.stringify(all.types[name])) kept[field] = size(d)
    }
    if (Object.keys(kept).length) own[name] = kept
  }
  const avatarPoses = Object.fromEntries(Object.entries(all.avatarPoses).map(([pose, d]) => [pose, size(d)]))
  // (what the renderer reads: a type of its own eye height, a baby's size, a player's crouching)
  if (JSON.stringify(avatarPoses.STANDING) !== '[0.6,1.8,1.62]' || !avatarPoses.CROUCHING || !sleeping || !own.cow?.BABY_DIMENSIONS || !types.guardian) {
    throw new Error(`${version}: the entity sizes are not where entity-models.mjs reads them (DumpModelLayers.java --dimensions)`)
  }
  return { types, own, sleeping, avatarPoses }
}

// The game's baking of a cube (ModelPart.Cube and Polygon): its polygons, each four vertices [x, y, z, u, v] in the
// part's space (pixels; u, v over the texture's size). The renderer has the same code (EntityMesh.ts bakeJavaCube).
export function bakeCube(c, texW, texH) {
  const [x, y, z] = c.origin, [w, h, d] = c.size, [gx, gy, gz] = c.grow ?? [0, 0, 0]
  const tw = texW * (c.texScale?.[0] ?? 1), th = texH * (c.texScale?.[1] ?? 1)
  let minX = x - gx, minY = y - gy, minZ = z - gz, maxX = x + w + gx, maxY = y + h + gy, maxZ = z + d + gz
  if (c.mirror) [minX, maxX] = [maxX, minX]
  const v0 = [minX, minY, minZ], v1 = [maxX, minY, minZ], v2 = [maxX, maxY, minZ], v3 = [minX, maxY, minZ]
  const v4 = [minX, minY, maxZ], v5 = [maxX, minY, maxZ], v6 = [maxX, maxY, maxZ], v7 = [minX, maxY, maxZ]
  const u = Math.trunc(c.uv[0]), v = Math.trunc(c.uv[1])
  const u0 = u, u1 = u + d, u2 = u + d + w, u3 = u + d + w + w, u4 = u + d + w + d, u5 = u + d + w + d + w
  const va = v, vb = v + d, vc = v + d + h
  const faces = new Set(c.faces ?? ['down', 'up', 'west', 'north', 'east', 'south'])
  const polygons = []
  const poly = (vs, ua, va_, ub, vb_) => {
    // (Polygon: the vertices take (ub, va), (ua, va), (ua, vb), (ub, vb); a mirrored cube's are in reverse order)
    const uvs = [[ub, va_], [ua, va_], [ua, vb_], [ub, vb_]]
    const p = vs.map((p3, i) => [p3[0], p3[1], p3[2], uvs[i][0] / tw, uvs[i][1] / th])
    if (c.mirror) p.reverse()
    polygons.push(p)
  }
  if (faces.has('down')) poly([v5, v4, v0, v1], u1, va, u2, vb)
  if (faces.has('up')) poly([v2, v3, v7, v6], u2, vb, u3, va)
  if (faces.has('west')) poly([v0, v4, v7, v3], u0, vb, u1, vc)
  if (faces.has('north')) poly([v1, v0, v3, v2], u1, vb, u2, vc)
  if (faces.has('east')) poly([v5, v1, v2, v6], u2, vb, u4, vc)
  if (faces.has('south')) poly([v4, v5, v6, v7], u4, vb, u5, vc)
  return polygons
}

const r = v => Math.round(v * 1e4) / 1e4
const isZero = a => a.every(v => v === 0)

/** A part as written: pose [x, y, z, xRot, yRot, zRot] (radians), scale, cubes, children; empty values left out. */
function convertPart(name, p, tex, only, problems, pathName = name) {
  const out = {}
  // (angles to a millionth of a radian, distances to a ten-thousandth of a pixel)
  const pose = p.pose.slice(0, 6).map((v, i) => (i < 3 ? r(v) : Math.round(v * 1e6) / 1e6))
  if (!isZero(pose)) out.pose = pose
  const scale = p.pose.slice(6, 9)
  if (scale.some(s => s !== 1)) out.scale = scale.map(r)
  const cubes = []
  for (const c of p.cubes) {
    const cube = { origin: c.origin.map(r), size: c.size.map(r), uv: c.uv }
    if (!isZero(c.grow)) cube.grow = c.grow.map(r)
    if (c.mirror) cube.mirror = true
    if (c.texScale.some(s => s !== 1)) cube.texScale = c.texScale
    if (c.faces.length !== 6) cube.faces = c.faces
    // (the check: the same polygons as the game's)
    const mine = bakeCube(c, tex[0], tex[1])
    const theirs = c.baked
    const same = mine.length === theirs.length && mine.every((poly, i) => poly.every((vx, k) => vx.every((n, j) => Math.abs(n - theirs[i][k][j]) < 1e-4)))
    if (!same) problems.push(`${pathName}: cube ${JSON.stringify(c.origin)} bakes differently`)
    cubes.push(cube)
  }
  if (cubes.length && (!only || only.includes(name))) out.cubes = cubes
  const children = {}
  for (const [n, child] of Object.entries(p.children)) {
    const c = convertPart(n, child, tex, only, problems, `${pathName}/${n}`)
    // (with `only`, the parts left without cubes are left out)
    if (!only || c.cubes || c.children) children[n] = c
  }
  if (Object.keys(children).length) out.children = children
  return out
}

/** The game's paintings (its data/minecraft/painting_variant/*.json): key → [width, height, asset id], by key. */
function paintings(jar) {
  const names = execFileSync('unzip', ['-Z1', jar, 'data/minecraft/painting_variant/*'], { encoding: 'utf8' })
    .split('\n').filter(n => n.endsWith('.json')).sort()
  const out = {}
  for (const n of names) {
    const v = JSON.parse(execFileSync('unzip', ['-p', jar, n], { encoding: 'utf8' }))
    out[path.basename(n, '.json')] = [v.width, v.height, v.asset_id.replace(/^minecraft:/, '')]
  }
  return out
}

async function main() {
  const cp = await classpath()
  if (args.includes('--list')) {
    console.log(Object.keys(dump(cp, [])).join('\n'))
    return
  }
  if (args.includes('--tree')) {
    // (a layer's parts: name, pose, cubes as defined)
    const show = (name, p, depth) => {
      console.log(`${'  '.repeat(depth)}${name} pose ${JSON.stringify(p.pose)} ${p.cubes.map(c => JSON.stringify([c.origin, c.size, c.uv, c.grow, c.mirror ? 'mirror' : ''])).join(' ')}`)
      for (const [n, child] of Object.entries(p.children)) show(n, child, depth + 1)
    }
    for (const [key, layer] of Object.entries(dump(cp, args.slice(args.indexOf('--tree') + 1)))) {
      console.log(`== ${key} ${layer.texture}`)
      show('root', layer.root, 0)
    }
    return
  }
  const layers = dump(cp, [...new Set([MODELS, LATER_MODELS].flatMap(Object.values).map(m => m.layer))])
  const problems = []
  const convert = (list) => {
    const models = {}
    for (const [name, m] of Object.entries(list)) {
      const layer = layers[m.layer]
      if (!layer) { problems.push(`${name}: no layer ${m.layer} in ${version}`); continue }
      models[name] = { layer: m.layer, texture: m.texture, textureSize: layer.texture, root: convertPart('', layer.root, layer.texture, m.only, problems) }
    }
    return models
  }
  const models = convert(MODELS)
  const later = convert(LATER_MODELS)
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  const about = `entity models and paintings of Minecraft ${version}'s client (client.jar SHA-1 ${cp.clientSha1}): tools/minecraft/entity-models.mjs`
  const text = `${JSON.stringify({ about, version, models, paintings: paintings(cp.files[0]), entityDimensions: entityDimensions(cp) })}\n`
  if (out) fs.writeFileSync(out, text)
  else process.stdout.write(text)
  console.error(`${Object.keys(models).length} models, ${text.length} bytes, every cube baked as the game does`)
  const laterOut = opt('--later-out')
  if (laterOut) {
    const about = `entity models of Minecraft ${version}'s client loaded after the first download (client.jar SHA-1 ${cp.clientSha1}): tools/minecraft/entity-models.mjs`
    const text = `${JSON.stringify({ about, version, models: later })}\n`
    fs.writeFileSync(laterOut, text)
    console.error(`${Object.keys(later).length} later models, ${text.length} bytes`)
  }
  const animationsOut = opt('--animations-out')
  if (animationsOut) {
    const all = animations(cp)
    const about = `keyframe animations of Minecraft ${version}'s client (client.jar SHA-1 ${cp.clientSha1}): tools/minecraft/entity-models.mjs`
    const text = `${JSON.stringify({ about, version, animations: all })}\n`
    fs.writeFileSync(animationsOut, text)
    console.error(`${Object.keys(all).length} keyframe animations, ${text.length} bytes`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
