// Package the web build into a release Electron .app at dist/ElectronBench.app.
import { packager } from '@electron/packager';
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const stage = path.join(here, 'out', 'stage');
const out = path.join(here, 'out', 'packaged');
const dist = path.join(here, 'dist');
const electronVersion = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8'))
  .devDependencies.electron;

rmSync(path.join(here, 'out'), { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify(
    { name: 'electron-bench', productName: 'ElectronBench', version: '1.0.0', main: 'main.cjs' },
    null,
    2,
  ),
);
cpSync(path.join(here, 'main.cjs'), path.join(stage, 'main.cjs'));
cpSync(path.join(here, '..', 'web', 'dist'), path.join(stage, 'web'), { recursive: true });

const [appDir] = await packager({
  dir: stage,
  out,
  name: 'ElectronBench',
  appBundleId: 'dev.ngnative.bench.electron',
  platform: 'darwin',
  arch: process.arch,
  electronVersion,
  asar: true,
  overwrite: true,
  prune: false,
  extendInfo: { NSAppTransportSecurity: { NSAllowsLocalNetworking: true } },
});

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
renameSync(path.join(appDir, 'ElectronBench.app'), path.join(dist, 'ElectronBench.app'));
rmSync(path.join(here, 'out'), { recursive: true, force: true });
console.log(`Built ${path.relative(process.cwd(), path.join(dist, 'ElectronBench.app'))}`);
