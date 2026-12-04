// Move the release .app to dist/ and delete Cargo's target directory, which is gigabytes.
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(here, 'src-tauri', 'target');
const dist = path.join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
renameSync(
  path.join(target, 'release', 'bundle', 'macos', 'TauriBench.app'),
  path.join(dist, 'TauriBench.app'),
);
if (!process.env.KEEP_TARGET) rmSync(target, { recursive: true, force: true });
console.log('Built dist/TauriBench.app');
