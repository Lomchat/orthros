// Entry point for Orthros's Direct3D 8/9 WebAssembly SIMD multi-threaded software renderer.
// Loaded on demand by render-worker.js (when GPU is software or absent, or ORTHROS_SOFT_RENDER=1)
// and by tools/bench/frame-corpus.mjs (`--cfg soft:soft`).
export { createSoftBackend, SoftDevice } from './d3d-soft.js';
export { defaultSoftThreads, defaultMaxSoftThreads, SoftThreadTuner } from './pool.js';
