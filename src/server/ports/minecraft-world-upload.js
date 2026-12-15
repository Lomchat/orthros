// The public server admits a few uploads at a time (minecraft-worlds.js); the manager enforces the same
// size limit independently on its loopback endpoint.
export const WORLD_IMPORT_ZIP_MAX = 64 * 1024 * 1024;
// A slow line is not a lost one: the upload ends when nothing has come for IDLE_MS, or after TOTAL_MS whatever comes
// (64 MiB at 112 KB/s). server.js lets a request last that long (UPLOAD_TOTAL_MS).
const IDLE_MS = 30_000;
export const UPLOAD_TOTAL_MS = 10 * 60_000;
/** The longest a conversion may take: some 10,000 chunks generated and filled (world-import-materialize.mjs). */
export const WORLD_IMPORT_MS = 8 * 60_000;

/** Read a bounded ZIP before giving it to the converter. */
export async function readWorldUpload(req, signal, { idleMs = IDLE_MS, totalMs = UPLOAD_TOTAL_MS } = {}) {
  const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  const encoding = req.headers['content-encoding'];
  if (type !== 'application/zip' || (encoding && encoding !== 'identity')) return { status: 415, error: 'importType' };
  const capacity = Number(req.headers['content-length'] ?? WORLD_IMPORT_ZIP_MAX);
  if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > WORLD_IMPORT_ZIP_MAX) return { status: 413, error: 'importSize' };
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let length = 0, bytes;
    const finish = (result) => {
      clearTimeout(idle); clearTimeout(total);
      req.pause();
      req.removeListener('data', data);
      req.removeListener('end', end);
      req.removeListener('aborted', fail);
      signal?.removeEventListener('abort', abort);
      bytes = undefined;
      if (signal?.aborted) reject(signal.reason);
      else resolve(result);
    };
    const data = (chunk) => {
      idle.refresh();
      if (length + chunk.length > capacity) { finish({ status: 413, error: 'importSize' }); return; }
      bytes ??= Buffer.allocUnsafe(capacity);
      chunk.copy(bytes, length);
      length += chunk.length;
    };
    const end = () => finish(length >= 22
      ? { bytes: bytes.subarray(0, length) }
      : { status: 400, error: 'importUnsupported' });
    const fail = () => finish({ status: 400, error: 'importUnsupported' });
    const abort = () => finish();
    const late = () => finish({ status: 408, error: 'importUpload' });
    const idle = setTimeout(late, idleMs), total = setTimeout(late, totalMs);
    req.once('error', fail);
    req.once('aborted', fail);
    req.once('end', end);
    signal?.addEventListener('abort', abort, { once: true });
    req.on('data', data);
  });
}
