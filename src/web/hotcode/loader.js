// Compiles a hot pack for the translator that asks (cpu/jit/hot-store.js), under the service worker of this folder (sw.js). It
// stays while the game runs: V8 hands the machine code it makes later to the context that compiled the module, to be kept.
onmessage = async (e) => {
  try {
    const r = await fetch(e.data);
    if (!r.ok) throw new Error(`no hot code at ${e.data} (HTTP ${r.status}: the service worker is not there yet?)`);
    postMessage({ module: await WebAssembly.compileStreaming(r) });
  } catch (err) { postMessage({ error: String(err?.message ?? err) }); }
};
