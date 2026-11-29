/**
 * `ngNative()`: the Vite plugin that lets Vitest run Angular Native code in Node, with no DOM.
 *
 * Eight things, each of which Vitest would otherwise get wrong on its own:
 *
 * - It compiles. Every decorated `.ts` goes through `@ng-native/metro`'s AOT transform and every
 *   partial-compiled package through the linker (see `compile.mjs`), before Vite strips types.
 * - It inlines. Vitest hands `node_modules` straight to Node by default, which would mean an
 *   `@ng-native/*` package's `.ts` source reaching a runtime that refuses to strip types under
 *   `node_modules`, `@angular/*` reaching it unlinked, and an Angular library loading a second
 *   `@angular/core` of its own. Inlined, all of them come through the plugin.
 * - It adds a setup file with the globals Angular reads as it is first evaluated, and one that
 *   leaves `Intl` with only the constructors Hermes has (`hermes-intl.mjs`, unless `intl: 'node'`),
 *   and runs ES modules without the CommonJS variables Vitest otherwise injects into them.
 * - It stubs assets. With no `require`, an app's `require('./logo.png')` would throw; it becomes
 *   `{ testUri }` instead. And it stands in for the gesture and animation entry points, whose
 *   React Native source Node cannot load (`STAND_INS`).
 * - It imports a DOM component's file as native code does under Metro: as a reference to its
 *   page (`domComponentReference`), so no test loads the page.
 * - It imports a `.md` file as Metro does, as `{ attributes, content, tokens }`, unless a plugin
 *   ahead of it already made the file a module.
 * - It resolves as Metro does. A workspace library's copy of a package at the app's version
 *   resolves to the app's copy (`appCopy`), so a test has one `@ng-native/components`, as the
 *   bundle does.
 * - It cleans up. Vitest leaves a copy of every module it ran in the system temp directory; the
 *   plugin removes it as Vitest closes (`removeModuleCopies`).
 *
 * The environment is Vitest's default, `node`. There is no DOM to emulate: the renderer talks to
 * a fake Fabric, and jsdom would only give Angular a `document` to misread.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import {
  compileAngular,
  compileMarkdown,
  domComponentReference,
  needsAngular,
  stubAssets,
} from './compile.mjs';

const SETUP = fileURLToPath(new URL('./setup.mjs', import.meta.url));

/**
 * What a compiled module depends on beside its own text: the compiler's sources, as Metro's cache
 * keys a transform by (`compilerFingerprint`), and the libraries and directories web-compat has
 * read as a browser's. A change to either compiles every module again, where Vitest's cache
 * kept the output of the compiler before it.
 */
function compilerKey() {
  const require = createRequire(import.meta.url);
  const metro = path.dirname(require.resolve('@ng-native/metro/config.cjs'));
  compilerKey.fingerprint ??= require('@ng-native/metro/config.cjs').compilerFingerprint(metro);
  return [
    compilerKey.fingerprint,
    process.env['ANGULAR_NATIVE_LIBRARY_BROWSER'] ?? '',
    process.env['ANGULAR_NATIVE_SOURCE_BROWSER'] ?? '',
  ].join('|');
}
const HERMES_INTL = fileURLToPath(new URL('./hermes-intl.mjs', import.meta.url));

/**
 * Entry points a test gets a stand-in for, because what they import is React Native source that
 * Node cannot load: the gestures, animations and reanimated entry points of `@ng-native/components`, the
 * gesture library itself, which an app imports for `Gesture`, and Reanimated and worklets, which
 * an app imports for `withTiming` and `scheduleOnRN`. See each stand-in for what it does and does
 * not do.
 */
const STAND_INS = Object.fromEntries(
  Object.entries({
    '@ng-native/components/gestures': 'gestures',
    'react-native-gesture-handler': 'gesture-handler',
    '@ng-native/components/animations': 'animations',
    '@ng-native/components/reanimated': 'reanimated',
    'react-native-reanimated': 'reanimated-library',
    'react-native-worklets': 'worklets-library',
  }).map(([source, name]) => [source, standIn(name)]),
);

/**
 * Where a stand-in is: the source beside this file in the repository, and the compiled file in
 * the published package, which ships `dist` and no `src`.
 *
 * @param {string} name
 * @param {string | URL} [from] the runner's own directory
 */
export function standIn(name, from = import.meta.url) {
  const source = fileURLToPath(new URL(`../src/${name}.ts`, from));
  return existsSync(source) ? source : fileURLToPath(new URL(`../dist/${name}.js`, from));
}

/** @type {Map<string, boolean>} */
const angularDirs = new Map();

/**
 * Whether the package a directory is in lists `@angular/core` as a dependency or a peer: the
 * nearest `package.json` with a `name`, since a package's dist can hold one with only a `type`.
 *
 * @param {string} dir
 * @returns {boolean}
 */
function dependsOnAngular(dir) {
  let found = angularDirs.get(dir);
  if (found === undefined) {
    const own = manifest(dir);
    const parent = path.dirname(dir);
    found = own?.name
      ? ['dependencies', 'peerDependencies'].some((field) =>
          Object.hasOwn(own[field] ?? {}, '@angular/core'),
        )
      : parent !== dir && !dir.endsWith('/node_modules') && dependsOnAngular(parent);
    angularDirs.set(dir, found);
  }
  return found;
}

/**
 * Every file of an installed package that depends on `@angular/core`, as a pattern for Vitest's
 * `server.deps.inline`, which only calls `test` on it.
 *
 * Handed to Node, such a package imports Node's own instance of `@angular/core`, a second one
 * beside the instance the test loads through this plugin: its `inject()` then sees no injection
 * context (NG0203) and its tokens match no provider. Inlined, it shares the test's instance and
 * goes through the linker if it ships partial-compiled.
 *
 * The pattern itself matches nothing, so a copy of it that lost `test` inlines nothing more.
 */
class AngularLibraries extends RegExp {
  constructor() {
    super('(?!)');
  }

  /** @param {string} id */
  test(id) {
    const file = id.split('?')[0];
    return file.includes('/node_modules/') && dependsOnAngular(path.dirname(file));
  }
}

/**
 * Inlined by name as well, whatever their manifests say: `@angular/core` lists no dependency on
 * itself.
 */
const INLINE = [
  /\/node_modules\/@angular\//,
  /\/node_modules\/@ng-native\//,
  /\/node_modules\/@ng-icons\//,
  new AngularLibraries(),
];

/**
 * `compilerOptions.customConditions` from the project's `tsconfig.json`, less `react-native`,
 * which would send a test to React Native's Flow source.
 *
 * @param {string} root
 * @returns {string[]}
 */
function tsconfigConditions(root) {
  try {
    const conditions = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'))
      .compilerOptions?.customConditions;
    return Array.isArray(conditions) ? conditions.filter((c) => c !== 'react-native') : [];
  } catch {
    return [];
  }
}

/** @param {string[]} conditions */
function withConditions(conditions) {
  if (conditions.length === 0) return {};
  return {
    resolve: { conditions: [...conditions, ...defaultClientConditions] },
    ssr: { resolve: { conditions: [...conditions, ...defaultServerConditions] } },
  };
}

/**
 * `injectCjsGlobals: false` again, for Vitest 4, which has no such option and hands every module
 * a `require` regardless. A module that probes for one then requires React Native's Flow source.
 * A `var` of the same name shadows the one Vitest passes in, and is harmless where there is none.
 * On the first line, so every other line keeps its number. ES modules only: a CommonJS file needs
 * the real thing. A `.js` file is one when its package says `"type": "module"`, as every published
 * `@ng-native/*` package does.
 *
 * @param {string} code
 * @param {string} file
 */
function hideRequire(code, file) {
  if (!/\brequire\b/.test(code) || !isModule(file)) return code;
  // A module that makes its own, with `createRequire`, already sees the one it means.
  if (/\b(?:const|let|var|function|class)\s+require\b/.test(code)) return code;
  return `var require = undefined; ${code}`;
}

/** @param {string} dir */
function manifest(dir) {
  try {
    return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

/** @type {Map<string, boolean>} */
const moduleDirs = new Map();

/**
 * Whether `.js` files in a directory are ES modules: the `type` of the nearest `package.json`, as
 * Node decides it. A package's dist can hold a `package.json` of its own with only a `type` in it.
 *
 * @param {string} dir
 * @returns {boolean}
 */
function jsIsModule(dir) {
  let found = moduleDirs.get(dir);
  if (found === undefined) {
    const own = manifest(dir);
    const parent = path.dirname(dir);
    found = own ? own.type === 'module' : parent !== dir && jsIsModule(parent);
    moduleDirs.set(dir, found);
  }
  return found;
}

/** @param {string} file */
function isModule(file) {
  if (/\.(ts|mts|mjs)$/.test(file)) return true;
  return file.endsWith('.js') && jsIsModule(path.dirname(file));
}

/**
 * The directory of the `name` package a resolved file is in, or nothing: installed, or a linked
 * workspace package, whose real path has no `node_modules` in it.
 *
 * @param {string} id
 * @param {string} name
 */
function packageRoot(id, name) {
  const file = id.split('?')[0];
  const marker = `/node_modules/${name}/`;
  const at = file.lastIndexOf(marker);
  if (at !== -1) return file.slice(0, at + marker.length - 1);
  if (!path.isAbsolute(file)) return undefined;
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    // A package's dist can hold a package.json of its own with only a `type` in it.
    const found = manifest(dir)?.name;
    if (found) return found === name ? dir : undefined;
  }
  return undefined;
}

/**
 * The app's copy of a package, when a bare import resolved to another copy at the same version:
 * the rule the Metro preset applies to a bundle, so a test loads what the device does.
 *
 * pnpm installs a package once per set of peers it resolves, so a workspace library that lists
 * `@ng-native/components` gets a copy of its own at the app's version when it was installed after
 * the app. Loaded from the library, that is a second component registry. A copy at another
 * version is the library's own choice, and stays.
 *
 * @param {import('vite').Rollup.PluginContext} context
 * @param {string} source
 * @param {string} importer
 * @param {object} options what Vite passed to `resolveId`
 * @param {string} root the app's directory
 */
async function appCopy(context, source, importer, options, root) {
  const resolution = await context.resolve(source, importer, { ...options, skipSelf: true });
  const pkg = /^(?![./\0])(@[^/]+\/[^/]+|[^/]+)/.exec(source)?.[1];
  const own = pkg && resolution && !resolution.external && packageRoot(resolution.id, pkg);
  if (!own) return resolution;
  // The app's copy can fail where the library's resolved: another version that does not export
  // the subpath. The library's copy is then its own choice.
  const app = await context
    .resolve(source, path.join(root, 'package.json'), { ...options, skipSelf: true })
    .catch(() => null);
  const appRoot = app && !app.external && packageRoot(app.id, pkg);
  const version = (/** @type {string} */ dir) => manifest(dir)?.version;
  return appRoot && appRoot !== own && version(appRoot) && version(appRoot) === version(own)
    ? app
    : resolution;
}

/**
 * Whether `source` is still the file as written, or a file Vite only has in memory. A plugin ahead
 * of this one that made the `.md` a module of its own, as the documentation site's does, keeps it.
 *
 * @param {string} source
 * @param {string} file
 */
function asWritten(source, file) {
  try {
    return readFileSync(file, 'utf8') === source;
  } catch {
    return true;
  }
}

/**
 * A script as a test runs it: assets stubbed, Angular compiled, `require` hidden.
 *
 * @param {import('vite').Rollup.TransformPluginContext} context
 * @param {string} source
 * @param {string} file
 * @param {{ platform?: string, libraryStyles?: string[] | false, projectRoot: string }} options
 */
function compiled(context, source, file, options) {
  const code = file.includes('/node_modules/') ? source : stubAssets(source);
  if (!needsAngular(code, file)) {
    const hidden = hideRequire(code, file);
    return hidden === source ? null : { code: hidden, map: null };
  }
  const result = compileAngular(code, file, options);
  for (const dependency of result.dependencies) context.addWatchFile(dependency);
  return { code: hideRequire(result.code, file), map: result.map ?? null };
}

/**
 * Removes, as Vitest closes, the directory in the system temp directory it copies each transformed
 * module into for the forks pool, which it leaves behind when the config has no `projects`: a
 * project removes the directory it made itself, but the modules go to the one Vitest made, and
 * nothing removes that. One is left by every run, a hundred megabytes for an app's suite.
 *
 * ponytail: `_tmpDir` is Vitest 5's own, unexported; on a Vitest without it this does nothing.
 *
 * @param {{ _tmpDir?: unknown, onClose(fn: () => void): void }} vitest
 */
function removeModuleCopies(vitest) {
  const dir = vitest._tmpDir;
  // Vitest builds `_tmpDir` with `/` even on Windows; resolve it before comparing.
  if (typeof dir !== 'string' || path.dirname(path.resolve(dir)) !== path.resolve(tmpdir())) return;
  vitest.onClose(() => rmSync(dir, { recursive: true, force: true }));
}

/** @type {WeakSet<object>} */
const cleaned = new WeakSet();

/**
 * The project's directory, as the config gives it: Vite's `root`, or Vitest's.
 *
 * @param {{ root?: string, test?: { root?: string } } | undefined} config
 */
function rootOf(config) {
  return config?.root ?? config?.test?.root ?? process.cwd();
}

/**
 * The file extensions each OS resolves ahead of the plain ones, in order, as Metro and Expo SDK 58
 * do: a Mac takes a `.macos` file, then an `.ios` one, then a `.native` one, and Linux and Windows
 * the same with `.linux` or `.windows` first. One entry for each of
 * `OS_NAMES` in `@ng-native/device`, so its keys are the OSes a project can test as.
 *
 * @type {Readonly<Record<import('@ng-native/device').OsName, readonly string[]>>}
 */
export const PLATFORM_EXTENSIONS = {
  ios: ['ios', 'native'],
  android: ['android', 'native'],
  macos: ['macos', 'ios', 'native'],
  linux: ['linux', 'ios', 'native'],
  windows: ['windows', 'ios', 'native'],
  web: ['web'],
};

/**
 * The OSes a component's sheet is compiled for alone, as Metro compiles it for the platform it
 * bundles, so a test drops what that OS does not draw and keeps what it does. A `web` project's
 * sheets are compiled as before, for iOS and Android together: Metro's `web` is a DOM component's
 * page, whose CSS a browser reads instead.
 */
const NATIVE_BUILDS = new Set(['ios', 'android', 'macos', 'linux', 'windows']);

/** Vite's own extensions, which follow the platform ones. */
const EXTENSIONS = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'];

/**
 * What an extensionless import tries, in order, for `os`: each platform extension before each
 * plain one, so `./storage` is `storage.macos.ts`, then `storage.ios.ts`, then `storage.native.ts`,
 * then `storage.ts` on a Mac.
 *
 * @param {import('@ng-native/device').OsName} os
 */
export function extensionsFor(os) {
  const code = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx'];
  return [
    ...PLATFORM_EXTENSIONS[os].flatMap((platform) => code.map((ext) => `.${platform}${ext}`)),
    ...EXTENSIONS,
  ];
}

/**
 * Put the platform extensions for `os` ahead of the extensions the config already has, or of Vite's
 * own where it has none.
 *
 * @param {import('vitest/config').UserConfig} config
 * @param {import('@ng-native/device').OsName} os
 */
function withExtensions(config, os) {
  const own = config.resolve?.extensions;
  const platform = extensionsFor(os);
  const extensions = own
    ? [...platform.filter((ext) => !EXTENSIONS.includes(ext)), ...own]
    : platform;
  config.resolve = { ...config.resolve, extensions: [...new Set(extensions)] };
}

/**
 * The OS a project's tests run as when its options name none: what `expo.platforms` in its
 * `app.json` lists, so a desktop-only app (`['macos']`) tests as macOS and an Android-only one as
 * Android. iOS for every other project, as before.
 *
 * @param {string} root
 * @returns {import('@ng-native/device').OsName}
 */
export function defaultOs(root) {
  let platforms;
  try {
    platforms = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8'))?.expo?.platforms;
  } catch {
    return 'ios';
  }
  if (!Array.isArray(platforms) || platforms.includes('ios')) return 'ios';
  for (const os of /** @type {const} */ (['macos', 'linux', 'windows', 'android', 'web'])) {
    if (platforms.includes(os)) return os;
  }
  return 'ios';
}

/**
 * @param {{ inline?: (string | RegExp)[], libraryStyles?: string[] | false, intl?: 'hermes' | 'node', os?: import('@ng-native/device').OsName }} [options]
 * @returns {import('vitest/config').Plugin}
 */
export function ngNative(options = {}) {
  let root = process.cwd();
  let os = options.os;
  return {
    name: 'ng-native',
    enforce: 'pre',
    config: (config) => {
      const projectRoot = rootOf(config);
      os = options.os ?? defaultOs(projectRoot);
      if (!Object.hasOwn(PLATFORM_EXTENSIONS, os)) {
        throw new Error(
          `[angular-native] ngNative({ os: '${os}' }) names no OS tests can run as: ` +
            `${Object.keys(PLATFORM_EXTENSIONS).join(', ')}.`,
        );
      }
      const conditions = withConditions(tsconfigConditions(projectRoot));
      // An extensionless import resolves a platform file first, as Metro does for the OS. Vite
      // appends a list a plugin returns to the app's own, which would put the app's first, so the
      // app's list is changed in place instead.
      if (config) withExtensions(config, os);
      return {
        // The conditions the project's tsconfig resolves packages with, ahead of Vite's own, so a
        // test takes the same entry tsc does: Nx's TypeScript preset exports a library's source
        // only under one.
        ...conditions,
        test: {
          setupFiles: [SETUP],
          // What the setup file renders as, and what `OS` answers unprovided.
          env: { NG_NATIVE_TEST_OS: os },
          // Vitest hands every ES module a CommonJS `require` by default, for compatibility with an
          // older runner. Code here checks for one to tell a device from Node: given one, it
          // requires `react-native`, whose Flow source nothing in a test can parse. Off, a module
          // sees what it sees under Node itself.
          injectCjsGlobals: false,
          // Added to the app's own list. An app that inlines everything already has these, and a
          // list merged into its `true` would no longer mean everything.
          ...(config?.test?.server?.deps?.inline === true
            ? {}
            : { server: { deps: { inline: [...INLINE, ...(options.inline ?? [])] } } }),
        },
      };
    },
    configResolved(config) {
      root = config.root;
    },
    // Once for each project; the directory is the Vitest instance's, so it is removed once.
    configureVitest({
      vitest,
      project,
      defineCacheKeyGenerator,
      experimental_defineCacheKeyGenerator,
    }) {
      // Ahead of the app's own setup files, which `config` can only add after: a polyfill there
      // that installs only what `Intl` lacks then sees it lacking, as it does on a device.
      if (options.intl !== 'node') project.config.setupFiles.unshift(HERMES_INTL);
      // A module Vitest keeps in `node_modules/.vitest-cache` is what this compiled, which the
      // file's own text does not say: the compiler, and what web-compat reads as a browser's.
      // Vitest 4 names the hook as experimental, and 5 warns where that name is called.
      (defineCacheKeyGenerator ?? experimental_defineCacheKeyGenerator)?.(compilerKey);
      if (cleaned.has(vitest)) return;
      cleaned.add(vitest);
      removeModuleCopies(vitest);
    },
    resolveId(source, importer, resolveOptions) {
      if (Object.hasOwn(STAND_INS, source)) return STAND_INS[source];
      return importer ? appCopy(this, source, importer, resolveOptions, root) : null;
    },
    transform(source, id) {
      const file = id.split('?')[0];
      if (!file.startsWith('\0') && file.endsWith('.md') && id === file) {
        return asWritten(source, file) ? { code: compileMarkdown(source, file), map: null } : null;
      }
      if (file.startsWith('\0') || !/\.m?[jt]s$/.test(file)) return null;
      const reference = domComponentReference(source, file);
      if (reference) return { code: reference, map: null };
      return compiled(this, source, file, {
        platform: NATIVE_BUILDS.has(os) ? os : undefined,
        libraryStyles: options.libraryStyles,
        projectRoot: root,
      });
    },
  };
}
