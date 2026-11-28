import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const ngc = path.join(
  path.dirname(createRequire(import.meta.url).resolve('@angular/compiler-cli/package.json')),
  'bundles/src/bin/ngc.js',
);

/**
 * Runs `ngc` in `cwd`, and throws with its output on an error, as `execFileSync` does.
 *
 * A child process inherits `NODE_V8_COVERAGE`, which would measure the Angular compiler and take
 * nearly three times as long. Set to empty rather than removed: Node puts a removed one back.
 */
export function runNgc(args: string[], cwd: string): Buffer {
  return execFileSync(process.execPath, [ngc, ...args], {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, NODE_V8_COVERAGE: '' },
  });
}
