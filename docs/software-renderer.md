# The software renderer (`src/gfx/soft/`, 2026-12-25)

A Direct3D 8/9 device in WebAssembly SIMD, drawing on the CPU's own threads: the render worker uses it in place of the WebGL
backend when the machine has no GPU (the browser's WebGL is a software rasterizer: `gpuClass` 'software') or no WebGL2 at all.
Chrome through SwiftShader drew the Battle for Middle-earth games at 2-4 fps at full quality; it is also to remove that
fallback (announced), after which such a machine would show nothing. `?dbg=ORTHROS_SOFT_RENDER=1` forces it, `=0` keeps WebGL.

- **Place.** `createSoftBackend(canvas, log, dump, opts)` (index.js) gives what `createWebGLBackend` gives, `gl` null; the
  replayer (d3d-mirror.js) drives either. Selected in render-worker.js; a creation that fails keeps WebGL2, and a page that can
  draw with neither tells the player (`norender`).
- **A frame.** Draws are recorded per pass (a render target until it changes, is read or presented). geometry.js: indexed
  vertices shaded in SIMD batches (compiler-vs.js: one module per vertex shader or fixed-function state), clipped, set up and
  binned into 32x32 tiles. tile-engine.js: the tiles shared between threads, each in a thread's own small color / depth /
  stencil buffers with a coarse depth (Hi-Z). compiler-ps.js: one module per pixel shader or stage state, with its alpha
  test, fog, blending and target format; constants folded, 8-bit arithmetic where exact. sampler-wasm.js: bilinear,
  trilinear and anisotropic sampling. textures.js: DXT decoded once, in the threads.
- **Overlap.** After 2 ms of binning with every helper out of work, what is binned goes to them as a pass of its own,
  while the calling thread transforms the next draws' vertices into the other frame arena (`kickIdleHelpers`;
  `ORTHROS_SOFT_EARLY_PASS=0` turns it off). Each such cut loads and stores its tiles again.
- **Exactness.** Direct3D's fill rules; depth and stencil written back at the end of a pass; stencil after the discard. A
  scene cut into any number of passes gives the same bits (tests/d3d-soft.test.js).
- **Memory.** One arena (`SoftArena`), at most 1 GiB, least recently used textures evicted; at most 4 096 pipelines, recycled.
- **Threads.** `SoftThreadTuner` (pool.js): on 4 cores 2 threads while the emulator is what the frame waits for (a map load), 4
  while the emulator waits for the picture (in play, 85 % of the time); beyond 4 cores, all but one, 8 at most.
  `ORTHROS_SOFT_THREADS` fixes the number. A parked helper sleeps, none busy-waits; one that dies or stalls is left out, then
  started again.
- **Modules ahead.** The learned and predicted programs are compiled in the background; a draw whose module is not ready
  compiles it on the spot: no draw is skipped.

## Measured (2026-12-24, 4 pinned cores, 1024x768 High; mean fps drawing 30 recorded frames of a real game)

| scene | WebGL on SwiftShader, full quality | the site before (scale 0.5-0.75) | software renderer |
|---|---|---|---|
| BFME1 play / later / menu | 4.1 / 3.5 / 2.5 | 7.5 / 3.4 / 7.0 | 11.5 / 6.5 / 8.6 |
| BFME2 play / later / menu | 2.1 / 2.8 / 1.6 | 3.4 / 7.3 / 3.7 | 6.7 / 7.7 / 6.4 |
| RotWK play / later / menu | 3.0 / 2.9 / 21 | 5.4 / 5.8 / 34.6 | 9.2 / 9.1 / 45.3 |
| Age of the Ring play / later / menu | 1.8 / 1.9 / 19.5 | 2.4 / 2.6 / 34.2 | 6.3 / 6.4 / 45.9 |

Pictures against WebGL at full quality: at most 0.46 % of the pixels more than 16/255 away (the site before: 0.2-84 %).
In a real game the machine is shared with the emulator: data/proof/bfme-perf-2026-12-24/vraies-parties.md.

Tools: real frames recorded in Node (`startbench --gfx corpus`, tools/bench/corpus-capture.mjs), replayed, timed and compared
pixel by pixel through either backend (`tools/bench/frame-corpus.mjs`).
