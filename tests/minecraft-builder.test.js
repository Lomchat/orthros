// The builder of a Minecraft server (src/server/ports/minecraft-builder.js): what a model writes at a player's request is
// run without reaching this machine, what the game would not take back is refused, and the blueprint is the build's shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checkBuild, createBuilder, programOf } from '../src/server/ports/minecraft-builder.js';
import { Preview } from '../src/server/ports/minecraft-builder-boxes.js';

const KNOWN = { air: {}, oak_planks: {}, short_grass: {}, tnt: { unstable: ['true', 'false'] }, oak_stairs: { facing: ['north', 'south', 'east', 'west'], half: ['top', 'bottom'] } };

/** a builder whose Claude Code is a script that writes the given answers, one per question, a few characters at a time */
const builderSaying = (dir, answers) => {
  const questions = [], file = path.join(dir, 'claude.mjs');
  fs.writeFileSync(file, `let q = ''; for await (const d of process.stdin) q += d;
    const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n'), text = process.argv[2];
    for (let i = 0; i < text.length; i += 40) { say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: text.slice(i, i + 40) } } }); await new Promise((r) => setTimeout(r, 80)); }
    say({ type: 'result', result: text, usage: { output_tokens: 7 } });`);
  let n = 0;
  const builder = createBuilder({ claude: file, prompt: file, cwd: dir, env: {}, spawnClaude: (_, args, options) => {
    const p = spawn(process.execPath, [file, answers[n++]], options), end = p.stdin.end.bind(p.stdin); p.stdin.end = (text) => { questions.push({ text, args }); return end(text); }; return p;
  } });
  builder.setBlocks(KNOWN); return { builder, questions };
};
const fence = (code) => `\`\`\`js\n${code}\n\`\`\``;

test('a build is told while it is written, and the one kept is the whole program\'s', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-test-'));
  const code = `plan('Mur', 6, 5, 2);\nconst wood = 'oak_planks';\nfor (let y = 0; y < 4; y++) {\n  fill(0, y, 0, 5, y, 0, wood);\n}\nset(2, 1, 0, 'air');\nset(3, 0, 1, 'oak_stairs[facing=north,shape=wrong]');\nset(4, 0, 1, 'grass');\nif (rnd() < 2) {\n  set(0, 4, 0, wood);\n}\nelse {\n  set(9, 9, 9, wood);\n}\n// the end\nset(5, 4, 0, wood);`;
  const { builder, questions } = builderSaying(dir, [fence(code)]), told = [];
  const build = await builder.build({ request: 'un mur', player: 'Steve' }, (m) => told.push(m));
  assert.equal(told[0].t, 'plan'); assert.equal(told[0].name, 'Mur');
  assert.ok(told.some((m) => m.t === 'boxes'), 'drawn before the end');
  assert.equal(build.blocks.length, 24 + 2 + 2); // (the hole is an air block)
  assert.deepEqual([...build.palette].sort(), ['air', 'oak_planks', 'oak_stairs[facing=north]', 'short_grass']);
  // the login's owner pays for words only: no tool is ever given
  assert.deepEqual(questions[0].args.slice(questions[0].args.indexOf('--tools')).slice(0, 2), ['--tools', '']);
  const shape = new Set(); for (const [, x, y, z, w, h, d] of build.boxes) for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) for (let l = 0; l < d; l++) shape.add(`${x + i},${y + j},${z + l}`);
  assert.deepEqual([...shape].sort(), build.blocks.filter((b) => /planks|stairs/.test(build.palette[b[3]])).map((b) => b.slice(0, 3).join()).sort());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a program reaches neither this process nor the machine', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-test-'));
  const tries = ["typeof process", "typeof require", "(() => { try { return typeof globalThis.constructor.constructor('return process')(); } catch { return 'refused'; } })()", "(() => { try { return typeof set.constructor('return process')(); } catch { return 'refused'; } })()", "(() => { try { return typeof plan.constructor.constructor('return process')(); } catch { return 'refused'; } })()"];
  const { builder } = builderSaying(dir, [fence(`plan([${tries.join(', ')}].join(' '), 2, 2, 2);\nset(0, 0, 0, 'oak_planks');`), fence('plan("a", 2, 2, 2);\nset(0, 0, 0, "oak_planks");\nimport("node:fs").then((fs) => set(1, 1, 1, "oak_planks"));'), fence('plan("a", 2, 2, 2);\nfill(0, 0, 0, 1, 1, 1, "tnt");'), fence('plan("b", 200, 2, 2);\nset(0, 0, 0, "oak_planks");')]);
  assert.equal((await builder.build({ request: 'x', player: 'Steve' }, () => {})).plan.name, 'undefined undefined refused refused refused');
  assert.equal((await builder.build({ request: 'x', player: 'Steve' }, () => {})).blocks.length, 1, 'no module');
  // refused twice (a forbidden block, then a size): the player is told, nothing is built
  const told = []; await assert.rejects(builder.build({ request: 'x', player: 'Steve' }, (m) => told.push(m.t)), /plan correct/); assert.ok(told.includes('again'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('blocks nobody may ask for are left out whatever their spelling', () => {
  const bad = ['tnt', 'minecraft:tnt', 'tnt[unstable=true]', ' tnt '].map((b, i) => [i, 0, 0, b]);
  const r = checkBuild({ plan: { name: 'a', width: 8, height: 8, depth: 8 }, blocks: [...bad, [0, 1, 0, 'oak_planks'], [9, 0, 0, 'oak_planks'], [0, -9, 0, 'oak_planks']] }, KNOWN);
  assert.deepEqual(r.blocks, [[0, 1, 0, 0]]); assert.equal(r.lost, 6);
  assert.equal(programOf('```js\nset(1)\n``'), 'set(1)');
});

test('a preview follows what is added and taken away, and a huge one is drawn coarser', () => {
  const p = new Preview(40), boxes = new Map(), apply = ({ add, del }) => { for (const id of del) assert.ok(boxes.delete(id)); for (const [id, ...b] of add) boxes.set(id, b); };
  const cells = () => { const s = new Set(); for (const [x, y, z, w, h, d] of boxes.values()) for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) for (let l = 0; l < d; l++) s.add(`${x + i},${y + j},${z + l}`); return s; };
  const wall = []; for (let x = 0; x < 10; x++) for (let y = 0; y < 10; y++) wall.push([x, y, 0, 'oak_planks']);
  apply(p.update(wall)); assert.equal(boxes.size, 1);
  apply(p.update([[4, 4, 0, 'air'], [5, 4, 0, null], [0, 0, 1, 'short_grass']])); assert.equal(cells().size, 98); assert.ok(!cells().has('4,4,0'));
  const dust = []; for (let x = 0; x < 20; x += 2) for (let z = 4; z < 24; z += 2) dust.push([x, 0, z, 'oak_planks'], [x + 1, 1, z, 'oak_planks'], [x, 1, z + 1, 'oak_planks']);
  apply(p.update(dust)); assert.ok(boxes.size <= 40, `${boxes.size} boxes`); assert.ok(cells().has('0,0,0') && cells().has('0,0,4'));
});
