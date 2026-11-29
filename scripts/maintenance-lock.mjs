import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const LOCK_FILE = 'private/.maintenance.lock';

// Directory pushes and erasures both replace the whole KV document. Only one may run at a time,
// or a process that started from an older copy could restore a deleted entry or opt-out.
export function acquireMaintenanceLock(action) {
  mkdirSync('private', { recursive: true });
  let descriptor;
  try {
    descriptor = openSync(LOCK_FILE, 'wx', 0o600);
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      let owner = '';
      try { owner = readFileSync(LOCK_FILE, 'utf8').trim(); } catch { /* the lock still exists */ }
      throw new Error(`Another directory maintenance command is already running${owner ? ` (${owner})` : ''}. If it was killed, remove ${LOCK_FILE} and try again.`);
    }
    throw error;
  }

  writeFileSync(descriptor, `${action}; pid ${process.pid}; ${new Date().toISOString()}\n`);
  let released = false;
  const signalHandlers = new Map();
  const release = () => {
    if (released) return;
    released = true;
    process.off('exit', release);
    for (const [signal, handler] of signalHandlers) process.off(signal, handler);
    try { closeSync(descriptor); } catch { /* already closed */ }
    rmSync(LOCK_FILE, { force: true });
  };
  process.once('exit', release);
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    const handler = () => { release(); process.exit(code); };
    signalHandlers.set(signal, handler);
    process.once(signal, handler);
  }
  return release;
}
