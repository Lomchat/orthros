// What a player asks for in words, as something to build in the game: a request goes to Claude Code (its command line,
// with no tool at all and its own login: the account of who runs this server), which answers with a small program;
// the program runs in a process of its own (minecraft-builder-sandbox.mjs) while it is still being written, and the
// blocks it lays go to the game server's plugin, which shows them as a blueprint and builds them where the player says.
// tools/minecraft/builder.mjs serves this on 127.0.0.1; docs/browser-ports.md, "The builder".
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { Preview } from './minecraft-builder-boxes.js';

const SANDBOX = fileURLToPath(new URL('./minecraft-builder-sandbox.mjs', import.meta.url));
export const MAX = { width: 64, depth: 64, height: 80, below: -8, request: 500 };

/** Blocks no build may have: they hurt, run commands, or cannot be taken back by hand. */
const FORBIDDEN = /^(tnt|lava|lava_cauldron|fire|soul_fire|\w*command_block|structure_block|structure_void|jigsaw|test_block|test_instance_block|barrier|light|bedrock|\w*spawner|end_portal\w*|nether_portal|end_gateway|moving_piston|piston_head|infested_\w+|budding_amethyst|reinforced_deepslate)$/;
/** Names of other versions, or that a model is quick to make up. */
const OTHER_NAMES = { grass: 'short_grass', chain: 'iron_chain', sign: 'oak_sign', wall_sign: 'oak_wall_sign', planks: 'oak_planks', log: 'oak_log', wool: 'white_wool', carpet: 'white_carpet', bed: 'red_bed', terracotta_block: 'terracotta', brick: 'bricks', stone_brick: 'stone_bricks', scute: 'air' };

/**
 * A program's blocks as the game takes them. `known`: the server's blocks, { name: { property: [values] } } — null, all
 * is taken. A property the block has not is left out, a name it has not is replaced or left out and told in `problems`.
 */
export function checkBuild({ plan, blocks }, known) {
  const problems = new Map(), palette = [], index = new Map(), list = [];
  const tell = (m) => problems.set(m, (problems.get(m) ?? 0) + 1);
  if (!plan) return { problems: ['plan(name, width, height, depth) was never called'], lost: Infinity };
  const { width, height, depth } = plan;
  if (!(width >= 1 && depth >= 1 && height >= 1 && width <= MAX.width && depth <= MAX.depth && height <= MAX.height)) return { problems: [`the size ${width} x ${height} x ${depth} is not allowed: ${MAX.width} x ${MAX.height} x ${MAX.depth} at most`], lost: Infinity };
  let lost = 0;
  const state = (text) => {
    const m = /^(?:minecraft:)?([a-z0-9_]+)(?:\[([^\]]*)\])?$/.exec(text.replace(/\s+/g, ''));
    if (!m) { tell(`"${text.slice(0, 60)}" is not a block`); return null; }
    let name = m[1];
    if (known && !Object.hasOwn(known, name)) { if (!Object.hasOwn(OTHER_NAMES, name) || !Object.hasOwn(known, OTHER_NAMES[name])) { tell(`unknown block: ${name}`); return null; } name = OTHER_NAMES[name]; }
    if (FORBIDDEN.test(name)) { tell(`forbidden block: ${name}`); return null; }
    const own = known?.[name], kept = [];
    for (const pair of (m[2] ?? '').split(',').filter(Boolean)) {
      const [k, v] = pair.split('=');
      if (!/^[a-z0-9_]+$/.test(k) || !/^[a-z0-9_]+$/.test(v ?? '')) continue;
      if (own && !own[k]?.includes(v)) { problems.set(`${name} has no ${k}=${v}`, 0); continue; }
      kept.push(`${k}=${v}`);
    }
    return kept.length ? `${name}[${kept.join(',')}]` : name;
  };
  const states = new Map();
  for (const [x, y, z, text] of blocks) {
    if (x < 0 || z < 0 || x >= width || z >= depth || y < MAX.below || y >= height) { tell('blocks outside the announced size'); lost++; continue; }
    if (!states.has(text)) states.set(text, state(text));
    const s = states.get(text); if (s === null) { lost++; continue; }
    if (!index.has(s)) { index.set(s, palette.length); palette.push(s); }
    list.push([x, y, z, index.get(s)]);
  }
  return { plan, palette, blocks: list, lost, problems: [...problems].map(([m, n]) => (n > 1 ? `${m} (${n} times)` : m)) };
}

/** The program in an answer, whole or still being written: what is inside its code fence. */
export function programOf(text) {
  const open = /```[a-z]*[ \t]*\r?\n/.exec(text); if (!open) return /```/.test(text) || text.length < 12 ? '' : text;
  const rest = text.slice(open.index + open[0].length), close = rest.search(/^```/m);
  return close < 0 ? rest.replace(/\n?`{1,2}$/, '') : rest.slice(0, close);
}

const lines = (stream, take) => { const r = readline.createInterface({ input: stream }); r.on('line', take); return r; };

/** The process that runs a program: `more(text)` as it comes, `end(program)` → { plan, blocks } or { error }. */
function sandbox(onLive) {
  const p = spawn(process.execPath, ['--permission', `--allow-fs-read=${SANDBOX}`, '--max-old-space-size=768', SANDBOX], { env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
  let last = null, timer = null; const answer = (r) => { clearTimeout(timer); const f = last; last = null; f?.(r); };
  p.stdin.on('error', () => {});
  lines(p.stdout, (line) => { let m; try { m = JSON.parse(line); } catch { return; } if (m.done) answer(m.done); else if (m.error) answer({ error: m.error }); else onLive(m); });
  p.on('error', () => answer({ error: 'the program could not be run' })); p.on('close', () => answer({ error: 'the program did not end, or used too much memory' }));
  return {
    more: (text) => p.stdin.write(`${JSON.stringify({ more: text })}\n`),
    end: (program) => new Promise((resolve) => { last = resolve; timer = setTimeout(() => p.kill('SIGKILL'), 25_000); if (p.exitCode !== null || p.signalCode) answer({ error: 'the program did not end' }); else p.stdin.write(`${JSON.stringify({ end: program })}\n`); }),
    stop: () => p.kill('SIGKILL'),
  };
}

/** What went wrong with Claude Code, for a player and for the journal. */
class ClaudeError extends Error {
  constructor(text, status) {
    super(/limit/i.test(text) && (status === 429 || /usage|session|week|hit your/i.test(text)) ? "La limite d'usage du compte Claude est atteinte pour l'instant."
      : status === 401 || status === 403 || /log ?in|auth|token|credential/i.test(text) ? 'La connexion au compte Claude ne marche plus.'
        : status === 429 || status >= 500 || /overload/i.test(text) ? 'Claude est surchargé, réessaie dans un instant.' : "Claude n'a pas répondu.");
    this.detail = String(text).slice(0, 500);
  }
}

/**
 * The builder. `claude`: Claude Code's program; `prompt`: the file of its instructions; `cwd`:
 * an empty folder; `env`: its environment, login included. `build({ request, player, model, effort }, tell, signal)` tells
 * { t: 'plan' }, { t: 'boxes', add, del, blocks } as the build is written, { t: 'again' } when it starts over, and returns
 * { plan, palette, blocks, boxes, seconds, tokens }.
 */
export function createBuilder({ claude, prompt, cwd, env, log = () => {}, spawnClaude = spawn }) {
  let known = null;
  const ask = (text, { model, effort }, onText, signal) => new Promise((resolve, reject) => {
    const p = spawnClaude(claude, ['-p', '--model', model, '--effort', effort, '--tools', '', '--system-prompt-file', prompt, '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
      '--output-format', 'stream-json', '--include-partial-messages', '--verbose'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const stop = () => p.kill('SIGTERM'), late = setTimeout(stop, 8 * 60_000);
    let answer = '', result = null, err = '';
    signal?.addEventListener('abort', stop); p.stdin.on('error', () => {}); p.stdin.end(text);
    p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    const reading = lines(p.stdout, (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta') { answer += m.event.delta.text; onText(m.event.delta.text, answer); } else if (m.type === 'result') result = m;
    });
    let code = null; const finish = () => {
      clearTimeout(late); signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new Error('aborted'));
      else if (!result || result.is_error) reject(new ClaudeError(result?.result || err || `exit ${code}`, result?.api_error_status));
      else resolve({ text: result.result || answer, tokens: result.usage?.output_tokens ?? 0 });
    };
    p.on('error', (e) => { err = e.message; }); p.on('close', (c) => { code = c; if (reading.closed) finish(); else reading.once('close', finish); });
  });

  return {
    setBlocks(blocks) { known = blocks; }, get ready() { return !!known; },
    async build({ request, player, model = 'sonnet', effort = 'low' }, tell, signal) {
      const t0 = Date.now(), asked = `The player ${player} asks for: ${request}`;
      let text = asked, tokens = 0;
      for (let attempt = 1; ; attempt++) {
        let preview = new Preview(), planned = false, waiting = [], timer = null, first = 0;
        const blocks = new Set();
        const flush = () => {
          timer = null; if (!waiting.length) return;
          for (const [x, y, z, b] of waiting) { const k = `${x},${y},${z}`; if (b && b !== 'air') blocks.add(k); else blocks.delete(k); }
          const { add, del } = preview.update(waiting); waiting = []; if (add.length || del.length) tell({ t: 'boxes', add, del, blocks: blocks.size });
        };
        const inside = ([x, y, z]) => x >= 0 && z >= 0 && x < MAX.width && z < MAX.depth && y < MAX.height;
        const box = sandbox((m) => {
          if (m.plan && !planned && m.plan.width <= MAX.width && m.plan.depth <= MAX.depth && m.plan.height <= MAX.height) { planned = true; tell({ t: 'plan', ...m.plan }); }
          // (a drawing every third of a second at most)
          if (m.changes && planned) { for (const c of m.changes) if (inside(c)) waiting.push(c); timer ??= setTimeout(flush, 330); }
        });
        try {
          let sent = 0;
          const a = await ask(text, { model, effort }, (_, whole) => { first ||= Date.now(); const program = programOf(whole); if (program.length > sent) { box.more(program.slice(sent)); sent = program.length; } }, signal);
          tokens += a.tokens;
          const program = programOf(a.text), made = await box.end(program); clearTimeout(timer); if (signal?.aborted) throw new Error('aborted');
          const build = made.error ? { problems: [made.error], lost: Infinity } : checkBuild(made, known);
          const seconds = Math.round((Date.now() - t0) / 1000);
          log({ player, request, model, effort, attempt, seconds, first: first && Math.round((first - t0) / 100) / 10, tokens, blocks: build.blocks?.length ?? 0, problems: build.problems.slice(0, 8) });
          if (build.lost <= (build.blocks?.length ?? 0) * 0.03 && build.blocks.length) {
            // (what counts is the program run whole: the preview is drawn from it)
            preview = new Preview(); preview.update(build.blocks.map(([x, y, z, i]) => [x, y, z, build.palette[i]]));
            return { plan: build.plan, palette: build.palette, blocks: build.blocks, boxes: preview.finish().add, seconds, tokens, program };
          }
          if (attempt >= 2) throw Object.assign(new Error("Claude n'a pas réussi à faire un plan correct. Essaie de le demander autrement."), { detail: build.problems.join('; ') });
          tell({ t: 'again' });
          text = `${asked}\n\nYou wrote this program:\n\`\`\`js\n${program}\n\`\`\`\nThe server refused it:\n- ${build.problems.slice(0, 20).join('\n- ')}\n\nWrite the whole program again, corrected.`;
        } finally { clearTimeout(timer); box.stop(); }
      }
    },
  };
}
