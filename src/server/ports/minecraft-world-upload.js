// The public server admits one upload at a time; the manager enforces the same
// size limit independently on its loopback endpoint.
export const WORLD_IMPORT_ZIP_MAX = 32 * 1024 * 1024;
const UPLOAD_MS = 60_000;

/** Read a bounded ZIP before giving it to the converter. */
export async function readWorldUpload(req, signal) {
  const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  const encoding = req.headers['content-encoding'];
  if (type !== 'application/zip' || (encoding && encoding !== 'identity')) return { status: 415, error: 'importType' };
  const capacity = Number(req.headers['content-length'] ?? WORLD_IMPORT_ZIP_MAX);
  if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > WORLD_IMPORT_ZIP_MAX) return { status: 413, error: 'importSize' };
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let length = 0, bytes;
    const finish = (result) => {
      clearTimeout(timer);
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
    const timer = setTimeout(() => finish({ status: 408, error: 'importTimeout' }), UPLOAD_MS);
    req.once('error', fail);
    req.once('aborted', fail);
    req.once('end', end);
    signal?.addEventListener('abort', abort, { once: true });
    req.on('data', data);
  });
}
