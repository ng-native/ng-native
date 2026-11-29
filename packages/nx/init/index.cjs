/**
 * `nx add @ng-native/nx`, and the first step of every app generated here.
 *
 * An Angular Native app is an Expo app, so its targets are Expo's, and `@nx/expo`'s plugin already
 * infers them from any project with an `app.json`, a `metro.config.js` and a `package.json`:
 * `start`, `run-ios`, `run-android`, `export`, `prebuild`, and EAS `build` and `submit`. This adds
 * `@nx/expo` at the workspace's own Nx version and registers that plugin.
 *
 * It does not run `@nx/expo:init`, which installs Expo itself at the SDK `@nx/expo` was released
 * against. On Nx 23.2 that is SDK 56, with `@expo/cli` 56 and a `react-dom` that asks for React
 * 19.3, and an Angular Native app needs SDK 57 and React 19.2.3: npm refuses the install.
 *
 * Two things `init` would have added, it adds itself at the versions the app needs. `react-dom`,
 * because `@nx/expo` depends on `@nx/react`, whose `react-dom` peer npm otherwise takes at the
 * newest React and then refuses every later install beside React 19.2.3. And `@expo/cli`, which
 * `@nx/expo`'s prebuild executor loads from the root, where npm does not put it on its own.
 *
 * It also adds Babel 7's `@babel/runtime`, the one Expo's Babel preset writes imports of. In an
 * Angular workspace `@angular-devkit/build-angular` hoists Babel 8's to the root, which has no
 * `regenerator`, and every `nx start` warned that Metro fell back to file-based resolution. And
 * Babel 7's `@babel/core`, which every plugin in that preset peers on, and which the same hoisted
 * Babel 8 otherwise answers.
 *
 * And `@expo/metro`, which `withNxMetro` in the app's `metro.config.js` loads from the app's
 * directory up. It is a dependency of `expo`, which pnpm keeps out of the root's `node_modules`, and
 * loading the config threw "Unable to load Metro config" without it.
 */
const {
  addDependenciesToPackageJson,
  formatFiles,
  logger,
  readJson,
  readNxJson,
  updateNxJson,
  NX_VERSION,
} = require('@nx/devkit');
const { minimatch } = require('minimatch');
const semver = require('semver');
const native = require('../native-app.cjs');
const { usesWorkspaces } = require('../application/workspaces.cjs');
const { asSaved, savesExact } = require('../save-exact.cjs');

/** The plugin entry `@nx/expo:init` itself writes, so the target names are the ones Nx documents. */
const EXPO_PLUGIN = {
  plugin: '@nx/expo/plugin',
  options: {
    startTargetName: 'start',
    buildTargetName: 'build',
    prebuildTargetName: 'prebuild',
    serveTargetName: 'serve',
    installTargetName: 'install',
    exportTargetName: 'export',
    submitTargetName: 'submit',
    runIosTargetName: 'run-ios',
    runAndroidTargetName: 'run-android',
    buildDepsTargetName: 'build-deps',
    watchDepsTargetName: 'watch-deps',
  },
};

/**
 * The Nx this workspace installed, which every `@nx/*` package in it has to match: the version
 * running now when the workspace saves exact versions and lists Nx at a range, rather than the
 * newest the range allows, which may not be the one installed.
 *
 * Also the version running now when Nx is listed as anything but a version or a range, such as
 * pnpm's `catalog:`: that names an entry of the workspace's own, and there is none for `@nx/expo`,
 * so copying it gives an install that stops at `ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC`.
 */
function workspaceNxVersion(tree) {
  const manifest = readJson(tree, 'package.json');
  const nx = manifest.devDependencies?.nx ?? manifest.dependencies?.nx ?? NX_VERSION;
  if (semver.validRange(nx) === null) return NX_VERSION;
  const running = !semver.valid(nx) && savesExact(tree) && semver.satisfies(NX_VERSION, nx);
  return running ? NX_VERSION : nx;
}

function registerExpoPlugin(tree) {
  const nxJson = readNxJson(tree) ?? {};
  const plugins = nxJson.plugins ?? [];
  const registered = plugins.some(
    (entry) => (typeof entry === 'string' ? entry : entry.plugin) === EXPO_PLUGIN.plugin,
  );
  if (registered) return;
  updateNxJson(tree, { ...nxJson, plugins: [...plugins, EXPO_PLUGIN] });
}

/**
 * Applies `update` to each registration of `@nx/expo`'s plugin in `nx.json`, given as an object
 * whether it is written as one or as the plugin's name. A registration `update` returns unchanged
 * keeps its form, and one left with nothing but the plugin's name is written as the name again.
 */
function updateExpoRegistrations(tree, update) {
  const nxJson = readNxJson(tree);
  if (!nxJson?.plugins) return;
  let changed = false;
  const plugins = nxJson.plugins.map((entry) => {
    const object = typeof entry === 'string' ? { plugin: entry } : entry;
    if (object.plugin !== EXPO_PLUGIN.plugin) return entry;
    const updated = update(object);
    if (updated === object) return entry;
    changed = true;
    return Object.keys(updated).length === 1 ? updated.plugin : updated;
  });
  if (changed) updateNxJson(tree, { ...nxJson, plugins });
}

/** The glob that matches an app's Expo config, which is what `@nx/expo`'s plugin infers from. */
const appGlob = (root) => `${root}/**`;

/**
 * Keeps `@nx/expo`'s plugin off the app at `root`, through each registration's `exclude`, the way
 * Nx documents leaving a project out of a plugin. The plugin infers `run-ios` and `run-android`
 * from any Expo app, whatever its `expo.platforms`, and a desktop-only app runs on neither.
 */
function excludeFromExpoPlugin(tree, root) {
  const glob = appGlob(root);
  const config = appConfig(root);
  updateExpoRegistrations(tree, (entry) => {
    if (matchesInOrder(entry.exclude, config, false)) return entry;
    // Last, so no later negation lets the app back in, and once.
    const others = (entry.exclude ?? []).filter((pattern) => pattern !== glob);
    return { ...entry, exclude: [...others, glob] };
  });
}

/** The Expo config the plugin infers an app's targets from. */
const appConfig = (root) => `${root}/app.json`;

/**
 * Whether `file` matches `patterns` the way Nx reads a plugin's `include` and `exclude`: in order,
 * a later pattern overriding an earlier one, `!` negating, and a list that starts with a negation
 * starting from a match. `empty` is the answer for no patterns.
 */
function matchesInOrder(patterns, file, empty) {
  if (!patterns?.length) return empty;
  if (!patterns.some((pattern) => pattern.startsWith('!'))) {
    return patterns.some((pattern) => minimatch(file, pattern, { dot: true }));
  }
  let matched = patterns[0].startsWith('!');
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (minimatch(file, negated ? pattern.slice(1) : pattern, { dot: true })) matched = !negated;
  }
  return matched;
}

/** Whether any registration of `@nx/expo`'s plugin infers the Expo targets of the app at `root`. */
function expoPluginInfers(tree, root) {
  const config = appConfig(root);
  return (readNxJson(tree)?.plugins ?? []).some((entry) => {
    const object = typeof entry === 'string' ? { plugin: entry } : entry;
    const named = object.options ?? {};
    return (
      object.plugin === EXPO_PLUGIN.plugin &&
      // A registration that renames them infers the app's run targets under other names.
      (named.runIosTargetName ?? 'run-ios') === 'run-ios' &&
      (named.runAndroidTargetName ?? 'run-android') === 'run-android' &&
      matchesInOrder(object.include, config, true) &&
      !matchesInOrder(object.exclude, config, false)
    );
  });
}

/** Undoes `excludeFromExpoPlugin`: the plugin infers the app's Expo targets again. */
function includeInExpoPlugin(tree, root) {
  const glob = appGlob(root);
  updateExpoRegistrations(tree, (entry) => {
    if (!entry.exclude?.includes(glob)) return entry;
    const { exclude, ...rest } = entry;
    const kept = exclude.filter((pattern) => pattern !== glob);
    return kept.length ? { ...rest, exclude: kept } : rest;
  });
}

/**
 * What goes beside `@nx/expo` at the root. With package-manager workspaces the app's own
 * `package.json` lists Expo, React and React Native, and the root lists none of them, so pnpm
 * resolves `@nx/expo`'s `expo` peer, and that Expo's own peers, in the root's context at the
 * newest versions there are: a second React Native and React in the lockfile. Pinning them here
 * at the app's versions makes the root's copies the app's. `react-dom` stays for `@nx/react`'s
 * peer, which needs a React beside it. `@expo/cli` is left out: `@nx/expo` runs the CLI through
 * `expo/bin/cli`, and `@expo/cli` peers on Expo and React Native too.
 */
function rootDependencies(tree) {
  if (!usesWorkspaces(tree)) return native.expoCompanions;
  const { '@expo/cli': _cli, ...companions } = native.expoCompanions;
  const { expo, react, 'react-native': reactNative } = native.dependencies;
  return { ...companions, expo, react, 'react-native': reactNative };
}

/**
 * The dependencies of `@nx/expo` with an install script, through `@nx/jest`. Both ship prebuilt
 * binaries for every platform, and the script only builds from source when one is missing, so
 * they are declined rather than allowed. pnpm 11 refuses to install until each one is decided,
 * with `ERR_PNPM_IGNORED_BUILDS`.
 */
const DECLINED_BUILDS = ['@parcel/watcher', 'unrs-resolver'];

const PNPM = 'pnpm-workspace.yaml';

/**
 * `allowBuilds`' entries with `name` declined, unless it is already `true` or `false`.
 *
 * @param {string} entries
 * @param {string} name
 */
function decline(entries, name) {
  const key = name.startsWith('@') ? `'${name}'` : name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`^([ \\t]+)['"]?${escaped}['"]?:[ \\t]*(.*)$`, 'm');
  const found = line.exec(entries);
  if (!found) return `${entries && entries.replace(/\n?$/, '\n')}  ${key}: false\n`;
  if (/^(true|false)\b/.test(found[2])) return entries;
  return entries.replace(line, `$1${key}: false`);
}

/**
 * `allowBuilds` as a block mapping, the form pnpm writes: the key alone on its line, with a comment
 * after it at most, then its entries, indented, with blank and comment lines among them. The
 * entries end at their last indented line, before any blank lines that lead to the next key. Null
 * when there is no such block.
 *
 * @param {string} yaml
 * @returns {{ head: string, entries: string, start: number, end: number } | null}
 */
function allowBuildsBlock(yaml) {
  const key = /^allowBuilds:[ \t]*(?:#.*)?(?:\n|$)/m.exec(yaml);
  if (!key) return null;
  const head = key[0].endsWith('\n') ? key[0] : `${key[0]}\n`;
  const from = key.index + key[0].length;
  let end = from;
  for (let at = from; at < yaml.length;) {
    const next = yaml.indexOf('\n', at);
    const lineEnd = next === -1 ? yaml.length : next + 1;
    const line = yaml.slice(at, lineEnd);
    if (/^[ \t]+\S/.test(line)) end = lineEnd;
    else if (!/^[ \t]*\n?$/.test(line)) break;
    at = lineEnd;
  }
  return { head, entries: yaml.slice(from, end), start: key.index, end };
}

/**
 * Decides the builds above in `pnpm-workspace.yaml`'s `allowBuilds`, which pnpm 10.26 and later
 * read. A decision the workspace already made stays, and the placeholder pnpm writes after refusing
 * an install is settled. A workspace without pnpm is left alone.
 *
 * Edited as text, so the file keeps its comments and layout. An `allowBuilds` in any form other than
 * a block mapping, such as a flow mapping, is left as it is with a warning: a second key beside it
 * would make the file invalid YAML, which pnpm refuses to read.
 */
function declineBuilds(tree) {
  if (!tree.exists(PNPM) && !tree.exists('pnpm-lock.yaml')) return;
  const yaml = tree.read(PNPM, 'utf-8') ?? '';
  const block = allowBuildsBlock(yaml);
  if (!block && /^allowBuilds:/m.test(yaml)) {
    logger.warn(
      `${PNPM} sets allowBuilds in a form this cannot add to. Add ` +
        `${DECLINED_BUILDS.map((name) => `${name}: false`).join(' and ')} to it, ` +
        'or pnpm 11 stops the install until they are decided.',
    );
    return;
  }
  const entries = DECLINED_BUILDS.reduce(decline, block?.entries ?? '');
  const allowBuilds = `${block?.head ?? 'allowBuilds:\n'}${entries}`;
  if (block) {
    tree.write(PNPM, yaml.slice(0, block.start) + allowBuilds + yaml.slice(block.end));
  } else {
    tree.write(PNPM, yaml ? `${yaml.replace(/\n*$/, '\n')}\n${allowBuilds}` : allowBuilds);
  }
}

/**
 * With `desktopOnly`, makes it the default of the `application` generator in `nx.json`, so every
 * app generated here starts from the desktop template: macOS alone, with no phone settings.
 */
function defaultToDesktopOnly(tree) {
  const nxJson = readNxJson(tree) ?? {};
  const key = '@ng-native/nx:application';
  const current = nxJson.generators?.[key] ?? {};
  if (current.desktopOnly === true) return;
  updateNxJson(tree, {
    ...nxJson,
    generators: { ...nxJson.generators, [key]: { ...current, desktopOnly: true } },
  });
}

/**
 * @param {import('@nx/devkit').Tree} tree
 * @param {{ skipInstall?: boolean, skipFormat?: boolean, desktopOnly?: boolean }} options
 */
async function init(tree, options = {}) {
  registerExpoPlugin(tree);
  if (options.desktopOnly) defaultToDesktopOnly(tree);
  declineBuilds(tree);
  const { dependencies, devDependencies } = readJson(tree, 'package.json');
  const existing = Object.keys({ ...dependencies, ...devDependencies });
  const companions = await asSaved(tree, rootDependencies(tree), existing);
  const install = addDependenciesToPackageJson(
    tree,
    {},
    { '@nx/expo': workspaceNxVersion(tree), ...companions },
    'package.json',
    true,
  );
  if (!options.skipFormat) await formatFiles(tree);
  return options.skipInstall ? () => {} : install;
}

module.exports = {
  init,
  workspaceNxVersion,
  excludeFromExpoPlugin,
  includeInExpoPlugin,
  expoPluginInfers,
  EXPO_PLUGIN,
};
