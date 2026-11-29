/**
 * `nx g @ng-native/nx:app apps/mobile`: an Angular Native app as a project of this workspace.
 *
 * The app is an Expo project, built by Metro. `@nx/expo`'s plugin, which `init` registers, infers
 * its Expo targets from the files written here; `project.json` adds the two it cannot infer:
 * `typecheck`, since Expo's `tsconfig` sets `noEmit` and `@nx/js` disables its own for that, and
 * `test`, which runs Vitest once rather than watching. It also replaces the inferred `start`,
 * which is `@nx/expo:start`, an executor Nx deprecates and warns about on every run, with the
 * `expo start` that executor runs, as the plugin already infers `run-ios` and `export`. Once the
 * plugin infers `start` as a command too, this one can go. And it replaces the inferred `serve`,
 * `expo start --web`, which the plugin adds to every Expo app, with `expo start` too: the app has
 * no web platform.
 *
 * A desktop-only app is left out of the plugin, in `nx.json`: it infers `run-ios` and `run-android`
 * from every Expo app, whatever platforms its `app.json` lists. Of the rest, the two that apply on
 * macOS, `export` and `install`, go in its `project.json` as the plugin writes them; `prebuild` and
 * EAS's `build` and `submit` are for iOS and Android.
 *
 * Where the dependencies go depends on the workspace. With package-manager workspaces, the Nx
 * default since 20, the app is a workspace package and lists them itself, which pnpm needs in
 * order to link them. In an integrated workspace, with one root `package.json`, they go there.
 */
const path = require('node:path').posix;
const {
  formatFiles,
  getProjects,
  joinPathFragments,
  logger,
  offsetFromRoot,
  readJson,
  runTasksInSerial,
  addProjectConfiguration,
  installPackagesTask,
  addDependenciesToPackageJson,
} = require('@nx/devkit');
const native = require('../native-app.cjs');
const { init, excludeFromExpoPlugin } = require('../init/index.cjs');
const { usesWorkspaces, includeInWorkspaces } = require('./workspaces.cjs');
const { asSaved } = require('../save-exact.cjs');
const { registerSyncGenerator } = require('../sync/index.cjs');
const { desktopTargets } = require('../desktop/index.cjs');

function names(tree, options) {
  const directory = path.normalize(options.directory).replace(/\/$/, '');
  const name = options.name ?? path.basename(directory);
  const scope = readJson(tree, 'package.json').name?.match(/^@[^/]+/)?.[0];
  const workspaces = usesWorkspaces(tree);
  // A workspace package is named for the workspace's scope, as Nx names its own.
  const projectName = workspaces && scope ? `${scope}/${name}` : name;
  const bundleIdentifier = options.bundleIdentifier ?? native.bundleIdentifier(name, scope);
  const lint = options.linter === 'eslint';
  const desktopOnly = options.desktopOnly === true;
  return { directory, name, projectName, workspaces, bundleIdentifier, lint, desktopOnly };
}

/** The app's dependencies: a desktop-only app's are the desktop template's. */
const dependenciesFor = (desktopOnly) =>
  desktopOnly ? native.desktopOnlyDependencies : native.dependencies;

/** The app's dev dependencies: with `--linter=eslint`, ESLint and the plugin as well. */
const devDependencies = (lint) =>
  lint ? { ...native.devDependencies, ...native.lintDevDependencies } : native.devDependencies;

/**
 * Whether the workspace's `tsconfig.base.json` is where its libraries' path aliases live, or will.
 * With package-manager workspaces, only when it has a `paths` list, as the `angular-monorepo`
 * preset's does: the TypeScript preset's has none, and its libraries are packages linked instead.
 */
function hasPathAliases(tree, workspaces) {
  if (!tree.exists('tsconfig.base.json')) return false;
  return !workspaces || 'paths' in baseCompilerOptions(tree);
}

/**
 * The compiler options `file` ends up with, those it inherits through `extends` included, as
 * TypeScript merges them: each option from the last config that sets it.
 */
/**
 * Whether the app reaches its libraries through the package manager's links alone, where a
 * library can have a copy of its own of a package the app has too. With path aliases the
 * workspace has one `node_modules`, and a `paths` list of the app's would replace the aliases.
 */
function linksLibraries(tree, workspaces) {
  return workspaces && !hasPathAliases(tree, workspaces);
}

function baseCompilerOptions(tree, file = 'tsconfig.base.json', ancestors = []) {
  if (ancestors.includes(file) || !tree.exists(file)) return {};
  const config = readJson(tree, file);
  const inherited = [config.extends ?? []]
    .flat()
    .map((parent) => extendedFile(tree, path.dirname(file), parent))
    .filter(Boolean)
    .map((parent) => baseCompilerOptions(tree, parent, [...ancestors, file]));
  return Object.assign({}, ...inherited, config.compilerOptions);
}

/**
 * The file an `extends` entry in `directory` names: a path, or a package in a `node_modules` from
 * `directory` up, where a workspace's own shared-config package is linked. A bare package name
 * means its `tsconfig.json`.
 */
function extendedFile(tree, directory, parent) {
  const withJson = (file) => (tree.exists(file) || file.endsWith('.json') ? file : `${file}.json`);
  if (/^\.\.?\//.test(parent)) return withJson(path.join(directory, parent));
  const bare = /^(@[^/]+\/)?[^/]+$/.test(parent);
  for (let dir = directory; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'node_modules', parent);
    const found = bare ? path.join(file, 'tsconfig.json') : withJson(file);
    if (tree.exists(found)) return found;
    if (dir === '.' || dir === '/') return undefined;
  }
}

/** Expo's own, which `expo start` listens on unless given `--port`. */
const DEFAULT_PORT = 8081;

/**
 * The lowest Metro port no other Expo app in the workspace listens on, so that
 * `nx run-many -t start` can run them together: two on Expo's default raced for it, and the second
 * died with `EADDRINUSE`. Each `expo start` a target runs, as `command` or in `commands`, takes the
 * port its `--port` names, or Expo's default without one. An app with an `app.json` and no such
 * command has the default too: its `start` is inferred.
 */
function metroPort(tree) {
  const taken = new Set();
  for (const [, project] of getProjects(tree)) {
    const starts = Object.values(project.targets ?? {})
      .flatMap(({ options }) => [options?.command, ...(options?.commands ?? [])])
      .map((entry) => (typeof entry === 'string' ? entry : entry?.command))
      .filter((command) => typeof command === 'string' && /\bexpo start\b/.test(command));
    for (const command of starts) {
      taken.add(Number(command.match(/--port[= ](\d+)/)?.[1] ?? DEFAULT_PORT));
    }
    if (!starts.length && tree.exists(joinPathFragments(project.root, 'app.json'))) {
      taken.add(DEFAULT_PORT);
    }
  }
  let port = DEFAULT_PORT;
  while (taken.has(port)) port++;
  return port;
}

/**
 * The targets `@nx/expo`'s plugin infers that a desktop-only app, which the plugin is kept off,
 * still uses, as the plugin writes them.
 */
function expoTargets(directory) {
  const run = (command) => ({ executor: 'nx:run-commands', options: { cwd: directory, command } });
  return {
    export: {
      ...run('expo export --clear'),
      cache: true,
      dependsOn: ['^export'],
      inputs: ['default', '^production', { externalDependencies: ['expo'] }],
      outputs: ['{projectRoot}/dist'],
    },
    install: run('expo install'),
  };
}

function targets(directory, port, oneCopy, lint, desktopOnly) {
  const run = (command) => ({ executor: 'nx:run-commands', options: { cwd: directory, command } });
  const own = port === DEFAULT_PORT ? '' : ` --port ${port}`;
  // `expo run:ios` and `expo run:android` build the port into the app, so a later app's has to be
  // its own too. The first app's are @nx/expo's inferred ones, on Expo's default. A desktop-only
  // app runs with `ng-native-desktop` instead.
  const runs = desktopOnly
    ? { ...expoTargets(directory), ...desktopTargets(directory, port) }
    : own && {
        'run-ios': { ...run(`expo run:ios${own}`), continuous: true },
        'run-android': { ...run(`expo run:android${own}`), continuous: true },
      };
  return {
    typecheck: {
      ...run(oneCopy ? native.TYPECHECK_ONE_COPY : native.TYPECHECK),
      cache: true,
      inputs: ['default', '^production'],
      // The Tailwind sheet the command builds, which a cache hit restores rather than rebuilds.
      outputs: ['{projectRoot}/.angular-native'],
    },
    test: {
      ...run(desktopOnly ? native.DESKTOP_TEST : native.TEST),
      cache: true,
      inputs: ['default', '^production'],
    },
    ...(lint && { lint: { ...run('eslint .'), cache: true, inputs: ['default', '^production'] } }),
    start: { ...run(`expo start${own}`), continuous: true },
    serve: { ...run(`expo start${own}`), continuous: true },
    ...runs,
  };
}

/** The Commands section of the app's `AGENTS.md`, as this workspace runs them. */
function commands(name, lint, desktopOnly) {
  const runs = desktopOnly
    ? [
        [`nx start ${name}`, 'Metro, the dev server the app loads from'],
        [`nx run ${name}:macos`, 'on a Mac: builds the desktop host and opens the app from Metro'],
        [`nx run ${name}:linux`, 'on Linux: the same, in GTK'],
        [`nx run ${name}:windows`, 'on Windows: the same, in WinUI 3 (alpha)'],
      ]
    : [
        [
          `nx start ${name}`,
          'Metro; press i or a for a simulator, or scan the QR code with Expo Go',
        ],
        [`nx run ${name}:run-ios`, 'the iOS simulator'],
        [`nx run ${name}:run-android`, 'the Android emulator'],
      ];
  const rows = [
    ...runs,
    [`nx test ${name}`, 'Vitest, in Node against a fake native layer: no simulator needed'],
    [`nx typecheck ${name}`, 'TypeScript, without emitting'],
    ...(lint ? [[`nx lint ${name}`, 'ESLint: what compiles but does nothing on a device']] : []),
    ...(desktopOnly
      ? [
          [
            `nx run ${name}:package`,
            'the .app, or the app folder on Linux; --format dmg, mas, deb, rpm or flatpak to ship it',
          ],
        ]
      : []),
  ];
  const width = Math.max(...rows.map(([command]) => command.length)) + 2;
  return [
    '```sh',
    ...rows.map(([command, what]) => `${command.padEnd(width)}# ${what}`),
    '```',
    '',
    '`src/main.ts` mounts the root component, `src/app/app.ts`. ' +
      (lint
        ? `Run \`nx test ${name}\`, \`nx typecheck ${name}\` and \`nx lint ${name}\` after a change; ` +
          'all three are fast.'
        : `Run \`nx test ${name}\` and \`nx typecheck ${name}\` after a change; both are fast.`),
  ].join('\n');
}

/**
 * What a workspace package's app lists: the root's version of a package the root already has,
 * where the app can use it, and its own otherwise, exact if the workspace saves exact versions.
 */
async function appDependencies(tree, root, wanted) {
  const pinned = native.reuseRootRanges(wanted, root);
  // By what the root lists, not by what changed: the root's range can be the app's own text.
  const installed = { ...root.devDependencies, ...root.dependencies };
  const settled = Object.keys(wanted).filter((pkg) => pinned[pkg] === installed[pkg]);
  return asSaved(tree, pinned, settled);
}

/** The packages a manifest lists, which adding a dependency leaves at the version they have. */
function listed(manifest) {
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
}

async function writeFiles(tree, resolved) {
  const { directory, projectName, workspaces, bundleIdentifier, lint, desktopOnly } = resolved;
  const file = (name, content) => tree.write(joinPathFragments(directory, name), content);
  for (const name of native.SOURCE_FILES) file(name, native.sourceFile(name, desktopOnly));
  const platforms = desktopOnly ? native.DESKTOP_OSES : undefined;
  file('app.json', native.appJson(projectName, bundleIdentifier, platforms));
  file('AGENTS.md', native.agentsFile(commands(projectName, lint, desktopOnly), desktopOnly));
  file('CLAUDE.md', '@AGENTS.md\n');
  file('metro.config.js', native.METRO_CONFIG);
  file(
    '.gitignore',
    desktopOnly ? `${native.GITIGNORE}\n${native.DESKTOP_GITIGNORE}` : native.GITIGNORE,
  );
  if (lint) {
    const root = native.ROOT_ESLINT_CONFIGS.find((config) => tree.exists(config));
    file('eslint.config.mjs', native.eslintConfig(root && `${offsetFromRoot(directory)}${root}`));
  }

  const base = hasPathAliases(tree, workspaces);
  const workspaceBase = base ? `${offsetFromRoot(directory)}tsconfig.base.json` : undefined;
  const conditions = baseCompilerOptions(tree).customConditions ?? [];
  file('tsconfig.json', JSON.stringify(native.tsconfig(workspaceBase, conditions), null, 2) + '\n');
  if (linksLibraries(tree, workspaces)) {
    file('tsconfig.typecheck.json', JSON.stringify(native.typecheckTsconfig(), null, 2) + '\n');
  }
  const viaVite = native.viteResolvesPaths(readJson(tree, 'package.json'));
  file(
    'vitest.config.mts',
    native.vitestConfig(Boolean(base), desktopOnly ? 'desktop' : 'app', viaVite),
  );

  const manifest = { name: projectName, version: '0.0.1', private: true, main: 'src/main.ts' };
  const root = readJson(tree, 'package.json');
  if (workspaces) {
    const root = readJson(tree, 'package.json');
    Object.assign(manifest, {
      dependencies: await appDependencies(tree, root, dependenciesFor(desktopOnly)),
      devDependencies: await appDependencies(tree, root, devDependencies(lint)),
    });
  } else {
    manifest.dependencies = native.prebuildPins(root, dependenciesFor(desktopOnly));
  }
  file('package.json', JSON.stringify(manifest, null, 2) + '\n');
}

/** Expo's cache directory, once. */
function ignoreExpo(tree) {
  if (!tree.exists('.gitignore')) return;
  const ignore = tree.read('.gitignore', 'utf-8') ?? '';
  if (/^\.expo\/?$/m.test(ignore)) return;
  tree.write('.gitignore', ignore.replace(/\n*$/, '\n\n# Expo\n.expo/\n'));
}

/**
 * @param {import('@nx/devkit').Tree} tree
 * @param {{ directory: string, name?: string, bundleIdentifier?: string, tags?: string, linter?: 'eslint' | 'none', desktopOnly?: boolean, skipInstall?: boolean, skipFormat?: boolean }} options
 */
async function application(tree, options) {
  const resolved = names(tree, options);
  const { directory, projectName, workspaces, lint, desktopOnly } = resolved;
  const problem = native.bundleIdentifierProblem(resolved.bundleIdentifier);
  if (problem) throw new Error(problem);
  if (tree.exists(joinPathFragments(directory, 'package.json'))) {
    throw new Error(`${directory} already has a package.json. Choose another directory.`);
  }
  const initTask = await init(tree, { skipInstall: true, skipFormat: true });
  const port = metroPort(tree);

  if (workspaces) {
    includeInWorkspaces(tree, directory);
  } else {
    const linter = options.linter;
    for (const problem of native.conflicts(readJson(tree, 'package.json'), { linter })) {
      logger.warn(problem);
    }
    const existing = listed(readJson(tree, 'package.json'));
    addDependenciesToPackageJson(
      tree,
      await asSaved(tree, dependenciesFor(desktopOnly), existing),
      await asSaved(tree, devDependencies(lint), existing),
      'package.json',
      true,
    );
  }
  // What the app's Vitest config uses to reach the workspace's libraries. Added now rather than
  // only when present, because a library generated later is the ordinary case and nothing would
  // come back to add it then.
  if (hasPathAliases(tree, workspaces)) native.addVitestPathsDependencies(tree);
  await writeFiles(tree, resolved);
  addProjectConfiguration(tree, projectName, {
    root: directory,
    sourceRoot: directory,
    projectType: 'application',
    tags: (options.tags ?? '')
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    targets: targets(directory, port, linksLibraries(tree, workspaces), lint, desktopOnly),
  });

  ignoreExpo(tree);
  if (desktopOnly) {
    excludeFromExpoPlugin(tree, directory);
    registerSyncGenerator(tree, projectName, ['start', 'export']);
  } else {
    registerSyncGenerator(tree, projectName);
  }

  if (!options.skipFormat) await formatFiles(tree);
  logger.info(
    `Created ${directory}. nx start ${projectName} runs Metro; ` +
      `nx run ${projectName}:${desktopOnly ? 'macos, nx run ' + projectName + ':linux or nx run ' + projectName + ':windows' : 'run-ios'}, ` +
      `nx test ${projectName}, nx typecheck ${projectName}, ` +
      (lint ? `nx lint ${projectName}, ` : '') +
      `nx export ${projectName}.`,
  );
  if (options.skipInstall) return initTask;
  return runTasksInSerial(initTask, () => installPackagesTask(tree, true));
}

module.exports = { application, hasPathAliases };
