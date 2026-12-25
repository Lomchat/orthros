// The hot pack's store (src/cpu/jit/hot-store.js) in a folder, for Node: a pack's module and metadata as files, and beside
// them the machine code V8 made of it (keepNative, at the end of a run that used it), given back at the next load — what
// Chrome does by itself for a module streamed from its Cache Storage.
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
v8.setFlagsFromString('--allow-natives-syntax');
const serialize = new Function('m', 'return %SerializeWasmModule(m)'), deserialize = new Function('b', 'w', 'return %DeserializeWasmModule(b, w)');
export function nodeHotStore(dir) {
  const f = (name, e) => path.join(dir, name + e);
  return {
    async load(name, key) {
      if (!fs.existsSync(f(name, '.json'))) return null;
      const meta = JSON.parse(fs.readFileSync(f(name, '.json'), 'utf8')); if (meta.key !== key) return null;
      const wasm = new Uint8Array(fs.readFileSync(f(name, '.wasm')));
      if (fs.existsSync(f(name, '.native'))) { const b = fs.readFileSync(f(name, '.native')), m = deserialize(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), wasm); if (m) return { module: m, meta: { ...meta, native: b.length } }; }
      return { module: new WebAssembly.Module(wasm), meta };
    },
    async save(name, { wasm, meta }) { fs.mkdirSync(dir, { recursive: true }); fs.rmSync(f(name, '.native'), { force: true }); fs.writeFileSync(f(name, '.wasm'), wasm); fs.writeFileSync(f(name, '.json'), JSON.stringify(meta)); },
  };
}
export function keepNative(dir, name, module) { const b = Buffer.from(serialize(module)); fs.writeFileSync(path.join(dir, name + '.native'), b); return b.length; }
