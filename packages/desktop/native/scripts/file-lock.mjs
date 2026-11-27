/**
 * A lock one process at a time holds, for the Node build scripts: a directory made atomically,
 * holding the owner's pid. The shell scripts lock with the kernel's flock, which ends with the
 * process; Node has no flock, so a lock whose owner is gone is taken over instead.
 */
import fs from 'node:fs';
import path from 'node:path';

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but is another user's.
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/**
 * Takes the lock at `dir`, waiting while another live process holds it, and returns its release.
 *
 * @param {string} dir
 * @param {(message: string) => void} [waiting] said once, when another process holds it
 * @returns {Promise<() => void>}
 */
export async function takeLock(dir, waiting) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const owner = path.join(dir, 'pid');
  let said = false;
  for (;;) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(owner, String(process.pid));
      break;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
    let pid = NaN;
    try {
      pid = Number(fs.readFileSync(owner, 'utf8'));
    } catch {
      // Made but not yet written: its owner is about to write it.
    }
    if (Number.isInteger(pid) && !alive(pid)) {
      fs.rmSync(dir, { recursive: true, force: true });
      continue;
    }
    if (!said && waiting) waiting(`waiting for another build holding ${dir}`);
    said = true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  process.once('exit', release);
  return release;
}
