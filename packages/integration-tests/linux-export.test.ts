/**
 * `npx expo export -p linux` and `-p windows`, in release and in dev, of an app whose Metro config
 * is the preset and whose `app.config.js` calls `registerLinux` or `registerWindows`, which
 * `expo export` needs before it loads Metro.
 *
 * Expo SDK 58 knows neither; once registered, each bundle takes React Native's iOS files as a
 * `macos` one does. Each bundle is run in a bare V8 context with no `Intl`, as those hosts' Hermes
 * is built, and a recording stand-in for the native modules, so what is checked is what the code
 * does.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const expoCli = path.join(path.dirname(require.resolve('expo/package.json')), 'bin/cli');

type Os = 'linux' | 'windows';

const entry = (os: Os) => `import 'expo';
import { Alert, Platform } from 'react-native';
import crypto from 'expo-crypto';
import { picked as own } from './own-first';
import { picked as ios } from './ios-before-native';

globalThis.__probe = {
  os: Platform.OS,
  select: Platform.select({ ios: 1 }),
  selectOwn: Platform.select({ ${os}: 5, macos: 4, ios: 1 }),
  selectMacos: Platform.select({ macos: 4, ios: 1 }),
  chain: [own, ios],
  emptied: Object.keys(crypto ?? {}).length,
  alert: (title, message) => Alert.alert(title, message),
  url: () => new URL('https://example.com/a?b=c').searchParams.get('b'),
  number: () => new Intl.NumberFormat('en-US').format(1234.5),
  plural: () => new Intl.PluralRules('en').select(1),
  list: () => new Intl.ListFormat('en').format(['a', 'b']),
  date: () => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric' }).format(0),
  zone: () => new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone,
};
`;

const files = (os: Os): Record<string, string> => ({
  'package.json': `{ "name": "${os}-export", "private": true, "main": "index.js" }`,
  'app.json': JSON.stringify({
    expo: {
      name: `${os}-export`,
      slug: `${os}-export`,
      platforms: [os],
      experiments: { outOfTreePlatforms: true },
    },
  }),
  'app.config.js': `require('@ng-native/metro/${os}.cjs').register${os === 'linux' ? 'Linux' : 'Windows'}(__dirname);
module.exports = ({ config }) => config;
`,
  'metro.config.js': `const { getDefaultConfig } = require('expo/metro-config');
const { withAngularNative } = require('@ng-native/metro/config.cjs');
module.exports = withAngularNative(getDefaultConfig(__dirname));
`,
  'index.js': entry(os),
  [`own-first.${os}.js`]: `export const picked = '${os}';`,
  'own-first.ios.js': "export const picked = 'ios';",
  'own-first.js': "export const picked = 'plain';",
  'ios-before-native.ios.js': "export const picked = 'ios';",
  'ios-before-native.native.js': "export const picked = 'native';",
  'ios-before-native.js': "export const picked = 'plain';",
});

interface Probe {
  os: string;
  select: unknown;
  selectOwn: unknown;
  selectMacos: unknown;
  chain: string[];
  emptied: number;
  alert(title: string, message: string): void;
  url(): string;
  number(): string;
  plural(): string;
  list(): string;
  date(): string;
  zone(): string;
}

/** An app for `os`, in a temporary folder. */
function project(os: Os): string {
  // Real, because Metro watches the project under the path it is given and macOS links the temp
  // directory from somewhere else.
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), `${os}-export-`));
  for (const [name, text] of Object.entries(files(os))) writeFileSync(path.join(root, name), text);
  // This package's own dependencies, as the app's: expo, react-native and @ng-native/metro.
  symlinkSync(path.join(import.meta.dirname, 'node_modules'), path.join(root, 'node_modules'));
  return root;
}

/** The bundle `expo export -p <os>` writes, as JavaScript rather than Hermes bytecode. */
function exportBundle(root: string, os: Os, mode: 'dev' | 'release'): string {
  const out = path.join(root, `out-${mode}`);
  execFileSync(
    process.execPath,
    [
      expoCli,
      'export',
      '--platform',
      os,
      '--output-dir',
      out,
      '--no-bytecode',
      ...(mode === 'dev' ? ['--dev'] : []),
    ],
    { cwd: root, stdio: 'pipe', env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' } },
  );
  const dir = path.join(out, `_expo/static/js/${os}`);
  const [bundle] = readdirSync(dir).filter((name) => name.endsWith('.js'));
  assert.ok(bundle, `no ${os} bundle in ${dir}`);
  return readFileSync(path.join(dir, bundle), 'utf8');
}

/**
 * Runs the app's own module and nothing Metro runs before it (React Native's setup, which needs a
 * device), with no `Intl`, and answers every native module with a recorder.
 */
function run(bundle: string): { probe: Probe; calls: string[] } {
  const lines = bundle.split('\n');
  const starts = lines.filter((line) => /^__r\(\d+\);$/.test(line));
  const entry = starts.at(-1);
  assert.ok(entry, 'the bundle starts no module');
  const code =
    'delete globalThis.Intl;\n' +
    lines.filter((line) => !/^__r\(\d+\);$/.test(line)).join('\n') +
    `\n${entry}`;
  const calls: string[] = [];
  const constants = {
    osVersion: '6.8',
    interfaceIdiom: 'pad',
    reactNativeVersion: { major: 0, minor: 88, patch: 0 },
    Dimensions: {
      window: { width: 800, height: 600, scale: 1, fontScale: 1 },
      screen: { width: 1920, height: 1080, scale: 1, fontScale: 1 },
    },
  };
  // What Hermes has built in and a bare V8 context does not.
  const context: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    atob,
    btoa,
    TextEncoder,
    TextDecoder,
    Headers,
    ReadableStream,
    __fbBatchedBridgeConfig: { remoteModuleConfig: [] },
    __turboModuleProxy: (name: string) =>
      new Proxy(
        {},
        {
          get: (_, method) =>
            method === 'getConstants'
              ? () => constants
              : name === 'NgNativeLocalization' && method === 'getCalendars'
                ? () => [{ timeZone: 'Europe/Berlin' }]
                : () => void calls.push(`${name}.${String(method)}`),
        },
      ),
  };
  context['global'] = context;
  context['globalThis'] = context;
  vm.runInNewContext(code, context);
  return { probe: context['__probe'] as Probe, calls };
}

for (const os of ['linux', 'windows'] as const) {
  describe(`expo export -p ${os}`, () => {
    let root = '';
    before(() => (root = project(os)));
    after(() => rmSync(root, { recursive: true, force: true }));

    for (const mode of ['release', 'dev'] as const) {
      describe(mode, () => {
        let app: { probe: Probe; calls: string[] };
        before(() => {
          app = run(exportBundle(root, os, mode));
        });

        it(`shows the app Platform.OS as '${os}'`, () => {
          assert.equal(app.probe.os, os);
        });

        it(`answers Platform.select from ${os}, then ios, and never from macos`, () => {
          assert.equal(app.probe.select, 1);
          assert.equal(app.probe.selectOwn, 5);
          assert.equal(app.probe.selectMacos, 1);
        });

        it("keeps Alert.alert's iOS body, so it reaches the alert module", () => {
          app.probe.alert('Title', 'Message');
          assert.deepEqual(app.calls, ['AlertManager.alertWithArgs']);
        });

        it(`resolves a file .${os} first, then .ios`, () => {
          assert.deepEqual([...app.probe.chain], [os, 'ios']);
        });

        it('empties every expo- package, and gives expo its runtime', () => {
          assert.equal(app.probe.emptied, 0);
          assert.equal(app.probe.url(), 'c');
        });

        it('installs Intl where the engine has none, with English data', () => {
          assert.equal(app.probe.number(), '1,234.5');
          assert.equal(app.probe.plural(), 'one');
          assert.equal(app.probe.list(), 'a and b');
          assert.equal(app.probe.date(), '1970');
        });

        it("sets Intl's time zone to the one the desktop host's localization module reports", () => {
          assert.equal(app.probe.zone(), 'Europe/Berlin');
        });
      });
    }
  });
}
