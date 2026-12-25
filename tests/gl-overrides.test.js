// Remote WebGL kill-switch (/api/config glOverrides, no redeploy needed) and session telemetry counters
// (optFallbacks, glErrors, active GL flags in PerfRecorder / PerfWindow / sanitizePerfRecord / telemetry-report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALLOWED_GL_FLAGS, sanitizeGlOverrides, resolveGlOverrides } from '../src/gfx/gl-overrides.js';
import { HOST_ONLY_DBG } from '../src/gfx/gpu-probe.js';
import { PerfRecorder, sanitizePerfRecord } from '../src/shared/perf-record.js';
import { PerfWindow } from '../src/web/perf-summary.js';
import { createServer } from '../src/server/server.js';
import { perfSessions, perfReport, formatPerf } from '../tools/dev/telemetry-report.mjs';

test('gl-overrides: every allowed remote flag is host-only (never invalidates snapshots) and resolves by GPU family', () => {
  const hostOnly = new Set(HOST_ONLY_DBG);
  for (const k of ALLOWED_GL_FLAGS) assert.ok(hostOnly.has(k), `${k} must be in HOST_ONLY_DBG`);

  const cfg = {
    byClass: { integrated: { batch: false } },
    rules: [
      { id: 'intel-d3d11', match: 'Intel.*Direct3D11', shaderOpt: false },
      { id: 'bad-regex', match: '[unclosed', batch: false },
      { id: 'ignored-flag', match: '.*', flags: { ORTHROS_JIT_OFF: 1 } },
    ],
  };
  const clean = sanitizeGlOverrides(cfg);
  assert.equal(clean.rules.length, 1, 'invalid regex and non-allowlisted flags dropped');

  const iris = resolveGlOverrides(clean, {
    renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
    vendor: 'Google Inc. (Intel)',
    gpuClass: 'integrated',
    ua: 'Chrome/130',
  });
  assert.equal(iris.flags.batch, 0);
  assert.equal(iris.flags.shaderOpt, 0);
  assert.match(iris.dbg, /ORTHROS_GL_BATCH=0/);
  assert.match(iris.dbg, /ORTHROS_GL_SHADER_OPT=0/);
  assert.match(iris.dbg, /ORTHROS_GL_PRUNE_VARY=0/);
  assert.match(iris.dbg, /ORTHROS_GL_ZONLY=0/);
  assert.deepEqual(iris.matched, ['class:integrated', 'rule:intel-d3d11']);
  assert.match(iris.summary, /^b0o0.*\[class:integrated,rule:intel-d3d11\]$/);

  // Discrete RTX is untouched by integrated / Intel rules
  const rtx = resolveGlOverrides(clean, { renderer: 'ANGLE (NVIDIA, RTX 4050 Direct3D11)', gpuClass: 'discrete', ua: 'Chrome/130' });
  assert.equal(rtx.dbg, '');
  assert.equal(rtx.flags.batch, 1);
  assert.equal(rtx.flags.shaderOpt, 1);
  assert.deepEqual(rtx.matched, []);

  // Explicit ?dbg= URL overrides always win over remote kill-switch
  const forced = resolveGlOverrides({ all: { batch: false, shaderOpt: false } }, { gpuClass: 'discrete' }, 'ORTHROS_GL_BATCH=1');
  assert.equal(forced.flags.batch, 1);
  assert.equal(forced.flags.shaderOpt, 0);
  assert.ok(!forced.dbg.includes('ORTHROS_GL_BATCH='), 'explicit ?dbg= flag not overwritten');
  assert.match(forced.dbg, /ORTHROS_GL_SHADER_OPT=0/);
});

test('/api/config hot-reloads learnDir/gl-overrides.json without restarting the server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-gl-ov-'));
  const manDir = path.join(dir, 'man'), learnDir = path.join(dir, 'learn');
  fs.mkdirSync(manDir); fs.mkdirSync(learnDir);
  fs.writeFileSync(path.join(manDir, 'g.json'), JSON.stringify({ name: 'g', folder: dir, exe: 'x.exe' }));
  const server = createServer({ manifests: manDir, learnDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/api/config`;
  const ovFile = path.join(learnDir, 'gl-overrides.json');
  try {
    let res = await fetch(url);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal((await res.json()).glOverrides, undefined);

    // Activate global batch kill-switch live on disk
    fs.writeFileSync(ovFile, JSON.stringify({ all: { batch: false } }));
    res = await fetch(url);
    assert.deepEqual((await res.json()).glOverrides, { all: { ORTHROS_GL_BATCH: 0 } });

    // Edit live to target only Intel D3D11
    fs.writeFileSync(ovFile, JSON.stringify({ rules: [{ id: 'intel', match: 'Intel', batch: false, shaderOpt: false }] }));
    res = await fetch(url);
    const body = await res.json();
    assert.equal(body.glOverrides.rules[0].id, 'intel');
    assert.equal(body.glOverrides.rules[0].flags.ORTHROS_GL_BATCH, 0);
    assert.equal(body.glOverrides.rules[0].flags.ORTHROS_GL_SHADER_OPT, 0);

    // Delete file live -> overrides cleared
    fs.rmSync(ovFile);
    res = await fetch(url);
    assert.equal((await res.json()).glOverrides, undefined);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('session telemetry preserves optFallbacks, glErrors, lastGlError, and env.gl through validation and reports', () => {
  const rec = new PerfRecorder({ header: { session: 'sess1234', game: 'bfme1-108', runtime: 'win32', version: '1.08', build: 'b1' }, minuteMs: 10000, recordMs: 20000 });
  rec.counters({ gpu: { state: 'unavailable', optFallbacks: 0, glErrors: 0, lastGlError: 0 } });
  rec.clock(0, true, 'running');
  rec.interval({ frames: 300, max: 25, s40: 0, s100: 0, w: 12 }, 10000);
  rec.counters({ gpu: { state: 'unavailable', optFallbacks: 2, glErrors: 3, lastGlError: 0x502 } });
  rec.clock(65000, true, 'running');
  rec.interval({ frames: 1500, max: 30, s40: 0, s100: 0, w: 12 }, 55000);
  const raw = rec.take(65000, true);
  raw.env = { gpu: 'ANGLE (Intel, Iris Xe Direct3D11)', gpuClass: 'integrated', gl: 'b0o1u1s1t1i1 [class:integrated]' };
  const checked = sanitizePerfRecord(raw);
  assert.equal(checked.ok, true, checked.error);
  assert.equal(checked.rec.tot.gpu.optFallbacks, 2);
  assert.equal(checked.rec.tot.gpu.glErrors, 3);
  assert.equal(checked.rec.tot.gpu.lastGlError, 0x502);
  assert.equal(checked.rec.env.gl, 'b0o1u1s1t1i1 [class:integrated]');

  // PerfWindow summary carries optFallbacks and glErrors too
  const w = new PerfWindow();
  w.add({ dt: 1, d3d: { frames: 1, draws: 10, gpu: { state: 'unavailable', optFallbacks: 0, glErrors: 0, lastGlError: 0 } } });
  w.add({ dt: 1, d3d: { frames: 2, draws: 20, gpu: { state: 'unavailable', optFallbacks: 1, glErrors: 2, lastGlError: 0x501 } } });
  const sum = w.take();
  assert.equal(sum.gpu.optFallbacks, 1);
  assert.equal(sum.gpu.glErrors, 2);
  assert.equal(sum.gpu.lastGlError, 0x501);

  // telemetry-report --perf surfaces optFB, glErr, and GL flags
  const groups = perfReport(perfSessions([{ ...checked.rec, at: '2026-12-25T00:00:00Z' }]), { minSeconds: 10 });
  const txt = formatPerf(groups);
  assert.match(txt, /optFB 2/);
  assert.match(txt, /glErr 3\(0x502\)/);
  assert.match(txt, /GL b0o1u1s1t1i1 \[class:integrated\]/);
});

test('gl-overrides: `legacy` turns every new path off and keeps plain merges; a broken file keeps the last good one', async () => {
  const f = resolveGlOverrides({ legacy: 'on' }, {}).flags;
  assert.deepEqual(f, { batch: 1, shaderOpt: 0, ubo: 0, staticPool: 0, texArray: 0, inst: 0, quadOpt: 0 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-glov-')), manifests = path.join(dir, 'man'), file = path.join(dir, 'gl-overrides.json');
  fs.mkdirSync(manifests); fs.writeFileSync(path.join(manifests, 'g.json'), JSON.stringify({ name: 'g', folder: dir, exe: 'x.exe' }));
  const server = createServer({ manifests, learnDir: dir }), quiet = console.error;
  console.error = () => {};
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const get = async () => (await (await fetch(`http://127.0.0.1:${server.address().port}/api/config`)).json()).glOverrides ?? null;
    fs.writeFileSync(file, '{"legacy": true}'); const good = await get();
    assert.equal(good.all.ORTHROS_GL_INST, 0);
    fs.writeFileSync(file, '{"legacy": true,}  '); assert.deepEqual(await get(), good, 'a stray comma does not turn the new paths back on');
    fs.unlinkSync(file); assert.equal(await get(), null);
  } finally { console.error = quiet; server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
