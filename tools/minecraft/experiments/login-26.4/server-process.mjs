// Bound only the child this CLI spawned, including a server that ignores graceful stop and SIGTERM.
export function supervise(child, { stdin = process.stdin, stopAfterMs, graceMs = 10000, termMs = 5000 }) {
  let stopping = false, term, kill
  const forward = data => { if (!stopping && child.stdin.writable) child.stdin.write(data) }
  const stop = () => {
    if (stopping) return
    stopping = true
    if (child.stdin.writable) child.stdin.write('stop\n')
    term = setTimeout(() => child.kill('SIGTERM'), graceMs)
    kill = setTimeout(() => child.kill('SIGKILL'), graceMs + termMs)
  }
  child.stdin.on('error', () => {}) // EPIPE while Java exits must not strand the supervisor.
  stdin.on('data', forward)
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  const timer = setTimeout(stop, stopAfterMs)
  const done = new Promise((resolve, reject) => {
    let spawnError
    child.once('error', error => { spawnError = error })
    child.once('close', (code, signal) => {
      clearTimeout(timer); clearTimeout(term); clearTimeout(kill)
      stdin.off('data', forward)
      stdin.pause() // A resumed terminal would otherwise keep the CLI alive after Java exits.
      process.off('SIGINT', stop); process.off('SIGTERM', stop)
      if (spawnError) reject(spawnError)
      else resolve({ code, signal })
    })
  })
  return { stop, done }
}
