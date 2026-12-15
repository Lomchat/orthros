#!/usr/bin/env node
// The web client's entity poses against the game's own (docs/browser-ports.md, "Minecraft ports", "Every animal's and
// monster's own poses"): minecraft-renderer's patch ports the setupAnim of the animals, monsters and the ender dragon by
// hand (its animalModels.ts, monsterModels.ts, dragonModel.ts, mountModels.ts); this gives the game's own models
// (DumpModelPoses.java, from the client jar lock.json names) random render states and the same states to the ports, and
// compares every part's pose and the matrix each is drawn with. To run after a change of those poses, or for another
// version of the game:
//   node tools/minecraft/model-poses.mjs <client tree> (mcdev/<name>/tree, built: its generated/ models)
// writes <tree>/generated/gamePoses.json and runs the tree's src/gamePoses.test.ts, which a build without that file skips.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { classpath, runDumper } from './entity-models.mjs'

const tree = process.argv[2]
if (!tree || !fs.existsSync(path.join(tree, 'src/gamePoses.test.ts'))) { console.error('usage: model-poses.mjs <client tree>'); process.exit(2) }

// name in the renderer (and its layer of it when it has several): the game's layer, model, renderer, states tried
const CASES = [
  ['fox', 'animal.fox.AdultFoxModel', 'Fox', 60], ['fox_baby', 'animal.fox.BabyFoxModel', 'Fox', 60],
  ['panda', 'animal.panda.PandaModel', 'Panda', 120], ['panda_baby', 'animal.panda.BabyPandaModel', 'Panda', 120],
  ['polar_bear', 'animal.polarbear.PolarBearModel', 'PolarBear', 30], ['polar_bear_baby', 'animal.polarbear.BabyPolarBearModel', 'PolarBear', 30],
  ['bee', 'animal.bee.AdultBeeModel', 'Bee', 40], ['bee_baby', 'animal.bee.BabyBeeModel', 'Bee', 40],
  ['parrot', 'animal.parrot.ParrotModel', 'Parrot', 60], ['allay', 'animal.allay.AllayModel', 'Allay', 60],
  ['cat', 'animal.feline.AdultCatModel', 'Cat', 80], ['cat_baby', 'animal.feline.BabyCatModel', 'Cat', 80],
  ['ocelot', 'animal.feline.AdultOcelotModel', 'Ocelot', 40], ['ocelot_baby', 'animal.feline.BabyOcelotModel', 'Ocelot', 40],
  ['goat', 'animal.goat.GoatModel', 'Goat', 30], ['goat_baby', 'animal.goat.BabyGoatModel', 'Goat', 30],
  ['turtle', 'animal.turtle.AdultTurtleModel', 'Turtle', 40], ['turtle_baby', 'animal.turtle.BabyTurtleModel', 'Turtle', 40],
  ['dolphin', 'animal.dolphin.DolphinModel', 'Dolphin', 20], ['dolphin_baby', 'animal.dolphin.BabyDolphinModel', 'Dolphin', 20],
  ['squid', 'animal.squid.SquidModel', 'Squid', 30], ['squid_baby', 'animal.squid.BabySquidModel', 'Squid', 30],
  ['axolotl', 'animal.axolotl.AdultAxolotlModel', 'Axolotl', 80],
  ['cod', 'animal.fish.CodModel', 'Cod', 20], ['salmon', 'animal.fish.SalmonModel', 'Salmon', 20],
  ['tropical_fish@tropical_fish_small', 'animal.fish.TropicalFishSmallModel', 'TropicalFish', 20], ['tropical_fish@tropical_fish_large', 'animal.fish.TropicalFishLargeModel', 'TropicalFish', 20],
  ['pufferfish@pufferfish_small', 'animal.fish.PufferfishSmallModel', 'Pufferfish', 10], ['pufferfish@pufferfish_medium', 'animal.fish.PufferfishMidModel', 'Pufferfish', 10], ['pufferfish@pufferfish_big', 'animal.fish.PufferfishBigModel', 'Pufferfish', 10],
  ['tadpole', 'animal.frog.TadpoleModel', 'Tadpole', 10],
  ['horse', 'animal.equine.HorseModel', 'Horse', 40], ['horse_baby', 'animal.equine.BabyHorseModel', 'Horse', 40], ['donkey_baby', 'animal.equine.BabyDonkeyModel', 'Donkey', 40],
  ['wolf', 'animal.wolf.AdultWolfModel', 'Wolf', 40], ['wolf_baby', 'animal.wolf.BabyWolfModel', 'Wolf', 40], ['strider_baby', 'monster.strider.BabyStriderModel', 'Strider', 20],
  ['ravager', 'monster.ravager.RavagerModel', 'Ravager', 80], ['hoglin', 'monster.hoglin.HoglinModel', 'Hoglin', 20], ['hoglin_baby', 'monster.hoglin.BabyHoglinModel', 'Hoglin', 20], ['zoglin', 'monster.hoglin.HoglinModel', 'Zoglin', 10],
  ['slime', 'monster.slime.SlimeModel', 'Slime', 20], ['magma_cube', 'monster.slime.MagmaCubeModel', 'MagmaCube', 20],
  ['sulfur_cube@sulfur_cube', 'monster.slime.SulfurCubeModel', 'SulfurCube', 40], ['sulfur_cube@sulfur_cube_small', 'monster.slime.SmallSulfurCubeModel', 'SulfurCube', 40],
  ['guardian', 'monster.guardian.GuardianModel', 'Guardian', 20], ['elder_guardian', 'monster.guardian.GuardianModel', 'ElderGuardian', 10],
  ['shulker', 'monster.shulker.ShulkerModel', 'Shulker', 60], ['silverfish', 'monster.silverfish.SilverfishModel', 'Silverfish', 10], ['endermite', 'monster.endermite.EndermiteModel', 'Endermite', 10],
  ['snow_golem', 'animal.golem.SnowGolemModel', 'SnowGolem', 10], ['wither', 'monster.wither.WitherBossModel', 'WitherBoss', 20], 
  ['phantom', 'monster.phantom.PhantomModel', 'Phantom', 20], ['vex', 'monster.vex.VexModel', 'Vex', 30], ['ghast', 'monster.ghast.GhastModel', 'Ghast', 10], ['ender_dragon', 'monster.dragon.EnderDragonModel', 'EnderDragon', 60]
]

const args = CASES.map(([name, model, renderer, states]) => [name, `${name.split('@').at(-1)}#main`, model, `${renderer}Renderer`, /_baby$|_small$/.test(name) && !/fish/.test(name) ? 1 : 0, states].join('|'))
const text = runDumper(await classpath(), args, 'DumpModelPoses.java')
const line = text.split('\n').find(l => l.startsWith('@@poses'))
if (!line) throw new Error('DumpModelPoses.java wrote no poses')
fs.writeFileSync(path.join(tree, 'generated/gamePoses.json'), line.slice('@@poses'.length))
console.log(`${CASES.length} models, ${CASES.reduce((n, c) => n + c[3], 0)} states posed by the game`)
process.exit(spawnSync('npx', ['vitest', 'run', 'src/gamePoses.test.ts'], { cwd: tree, stdio: 'inherit' }).status ?? 1)
