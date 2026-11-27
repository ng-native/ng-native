/**
 * A desktop OS (`linux`, `windows`) as a platform Expo's tooling knows.
 *
 * Expo SDK 58 has a closed list of platforms, in `@expo/platforms`: `expo export -p linux` is
 * refused, and the first resolver of Expo's Metro config throws on a `platform=linux` request
 * (`getSupportPackageForPlatform` in `expo-modules-autolinking` has no `linux` case).
 * `registerPlatform` adds the platform to that data, in memory, as an out-of-tree platform whose
 * files resolve `.<platform>`, then `.ios`, then `.native`, with React Native itself as its host
 * package: Linux and Windows take React Native's iOS files, as macOS does. No file in
 * `node_modules` changes. `linux.cjs` and `windows.cjs` register one each.
 */
const path = require('node:path');

/**
 * What `expo-modules-autolinking resolve --platform <platform>` needs of a platform: the module's
 * root and its entry for the platform from `expo-module.config.json`. The desktop host links native
 * code with its own `autolink.mjs`, so this answers only Expo's commands.
 *
 * @param {string} platform
 */
const linkingFor = (platform) => ({
  resolveModuleAsync: async (packageName, revision) => ({
    packageName,
    packageRoot: revision.path,
    [platform]: revision.config?.rawConfig?.[platform] ?? null,
  }),
  resolveExtraBuildDependenciesAsync: async () => null,
});

/** Marks an autolinking module's exports as answering the platforms in its set. */
const PATCHED = Symbol.for('ng-native.desktop-platforms');

/**
 * The copies of Expo's modules the CLI the app runs reads, resolved from the app's own `expo`, so
 * under pnpm the ones changed are the ones in use.
 *
 * @param {string} projectRoot
 * @param {NodeJS.Require} load
 */
function expoModules(projectRoot, load) {
  const expoDir = path.dirname(load.resolve('expo/package.json', { paths: [projectRoot] }));
  const near = { paths: [expoDir] };
  const cliDir = path.dirname(load.resolve('@expo/cli/package.json', near));
  return {
    platforms: load.resolve('@expo/platforms', { paths: [cliDir] }),
    autolinking: ['platforms/index', 'exports'].map((file) =>
      load.resolve(`expo-modules-autolinking/build/${file}`, near),
    ),
    outer: load.resolve('expo-modules-autolinking/exports', near),
  };
}

/**
 * `@expo/platforms`, checked to have the lists Expo SDK 58 has.
 *
 * @param {string} file
 * @param {NodeJS.Require} load
 */
function platformLists(file, load) {
  const platforms = load(file);
  const lists = [platforms.KNOWN_PLATFORMS, platforms.OUT_OF_TREE_PLATFORMS];
  const maps = [platforms.PLATFORM_EXTENSIONS, platforms.REACT_NATIVE_HOST_PACKAGES];
  if (!lists.every(Array.isArray) || !maps.every((map) => typeof map === 'object' && map)) {
    throw new Error(
      `[angular-native] @expo/platforms (${file}) does not have the platform lists Expo SDK 58 ` +
        'has, so a desktop platform cannot be added to them. Check that @ng-native/metro supports the Expo SDK ' +
        'the app is on.',
    );
  }
  return platforms;
}

/**
 * Replaces the cached exports of one of `expo-modules-autolinking`'s modules with a copy whose
 * `getSupportPackageForPlatform` and `getLinkingImplementationForPlatform` answer `platform`, and
 * every platform registered before it. Both are closed switches behind getters that cannot be
 * redefined.
 *
 * @param {string} file
 * @param {string} platform
 * @param {NodeJS.Require} load
 */
function answerPlatform(file, platform, load) {
  const original = load(file);
  if (original[PATCHED]) {
    original[PATCHED].add(platform);
    return;
  }
  const support = original.getSupportPackageForPlatform;
  if (typeof support !== 'function') {
    throw new Error(
      `[angular-native] ${file} has no getSupportPackageForPlatform, which Expo SDK 58's Metro ` +
        'config calls for every platform. Check that @ng-native/metro supports the Expo SDK the ' +
        'app is on.',
    );
  }
  const added = new Set([platform]);
  const patched = { ...original, __esModule: original.__esModule, [PATCHED]: added };
  patched.getSupportPackageForPlatform = (name) =>
    added.has(name) ? 'react-native' : support(name);
  const linking = original.getLinkingImplementationForPlatform;
  if (typeof linking === 'function') {
    patched.getLinkingImplementationForPlatform = (name) =>
      added.has(name) ? linkingFor(name) : linking(name);
  }
  // Loaded on the first line, so it is in the cache.
  /** @type {NodeJS.Module} */ (load.cache[file]).exports = patched;
}

/**
 * Teaches the Expo tooling the app uses a desktop `platform`. Idempotent. Throws when Expo's data is
 * not laid out as Expo SDK 58 lays it out, since the platform would then be refused, or bundled with
 * the wrong files, somewhere later and less clearly.
 *
 * @param {string} platform `linux` or `windows`
 * @param {string} projectRoot the app's root, where its `expo` resolves from
 * @param {NodeJS.Require} [load] the `require` to read Expo's modules with
 */
function registerPlatform(platform, projectRoot, load = require) {
  const files = expoModules(projectRoot, load);
  const platforms = platformLists(files.platforms, load);
  for (const list of [platforms.KNOWN_PLATFORMS, platforms.OUT_OF_TREE_PLATFORMS]) {
    if (!list.includes(platform)) list.push(platform);
  }
  platforms.PLATFORM_EXTENSIONS[platform] = [platform, 'ios', 'native'];
  platforms.REACT_NATIVE_HOST_PACKAGES[platform] = 'react-native';
  // Autolinking's own resolver reads the answers through `./platforms`, Expo's Metro config through
  // the exports file.
  for (const file of files.autolinking) answerPlatform(file, platform, load);
  // The package's entry re-exports the build's, and was read before the line above if anything
  // had loaded it already.
  const outer = load.cache[files.outer];
  if (outer) outer.exports = load(files.autolinking[1]);
}

/**
 * Whether the app asks for `platform`: its `expo.platforms` lists it, or the command names it.
 *
 * @param {string} platform
 * @param {{ platforms?: string[] } | undefined} expo the app's `expo` config
 * @param {readonly string[]} asked the platforms the command was given
 */
const asksForPlatform = (platform, expo, asked) =>
  (Array.isArray(expo?.platforms) && expo.platforms.includes(platform)) || asked.includes(platform);

module.exports = { registerPlatform, asksForPlatform };
