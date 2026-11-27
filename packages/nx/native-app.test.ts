/**
 * The generated app is the template's app, apart from the three files Nx needs changed.
 *
 * `template/` is what this project verifies before every release, by publishing it and bundling an
 * app made from it. A file here that differs from the template's, or a version that does, is an
 * app nobody has verified.
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const native = require('./native-app.cjs');
const semver = require('semver');

const template = path.resolve(import.meta.dirname, '../../template');
const manifest = JSON.parse(readFileSync(path.join(template, 'package.json'), 'utf8'));
const templateFile = (file: string) => readFileSync(path.join(template, file), 'utf8');

describe('the generated app', () => {
  for (const file of native.SOURCE_FILES) {
    it(`copies the template's ${file} as it is`, () => {
      assert.equal(native.sourceFile(file), templateFile(file));
    });
  }

  it("gives the app the template's AGENTS.md, with its own commands in place of npm's", () => {
    const agents = native.agentsFile('COMMANDS');
    const theirs = readFileSync(path.join(template, 'AGENTS.md'), 'utf8');
    assert.equal(native.sourceFile('AGENTS.md'), theirs);
    const around = (text: string) => [
      text.slice(0, text.indexOf('## Commands')),
      text.slice(text.indexOf('## Rules')),
    ];
    assert.deepEqual(around(agents), around(theirs));
    assert.match(agents, /## Commands\n\nCOMMANDS\n\n## Rules/);
  });

  it("keeps the template's vitest.config.mts when there are no path aliases to resolve", () => {
    assert.equal(native.vitestConfig(false), templateFile('vitest.config.mts'));
  });

  it("adds Vite at the range @ng-native/testing peers on, as the tests' config imports it", () => {
    const testing = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, '../testing/package.json'), 'utf8'),
    );
    assert.equal(native.vitestPathsDependencies.vite, testing.peerDependencies.vite);
    // Where Vite resolves the aliases itself, the range is the part of it that does.
    assert.ok(semver.subset(native.vitestViaViteDependencies.vite, testing.peerDependencies.vite));
  });

  it("leaves the aliases to Vite's own resolve.tsconfigPaths in each project that compiles Angular", () => {
    const config = native.vitestConfig(true, 'app', true);
    assert.match(config, /\{ resolve: \{ tsconfigPaths: true \}, plugins: \[ngNative\(\)\],/);
    assert.doesNotMatch(config, /vite-tsconfig-paths|tsconfigPaths\(\)/);
    // Not in the device projects, which compile nothing of the app's.
    assert.equal(config.match(/tsconfigPaths/g)?.length, 1);
    const desktop = native.vitestConfig(true, 'desktop', true);
    assert.equal(desktop.match(/resolve: \{ tsconfigPaths: true \}/g)?.length, 3);
  });

  it('leaves the aliases to Vite from Vite 8, or a Vitest that takes it where Vite is not listed', () => {
    const resolves = (devDependencies: Record<string, string>) =>
      native.viteResolvesPaths({ devDependencies });
    assert.equal(resolves({}), true);
    assert.equal(resolves({ vite: '^8.0.0' }), true);
    assert.equal(resolves({ vite: '8.3.5' }), true);
    assert.equal(resolves({ vite: '^7.3.0' }), false);
    assert.equal(resolves({ vite: '^7.0.0 || ^8.0.0' }), false);
    assert.equal(resolves({ vite: 'latest' }), false);
    assert.equal(resolves({ vitest: '~4.1.0' }), true);
    assert.equal(resolves({ vitest: '^5.0.0' }), true);
    assert.equal(resolves({ vitest: '~4.0.8' }), false);
    // A Vite it lists decides, unless the Vitest it lists is one that takes an older Vite of its
    // own (4.0 depends on Vite 6 or 7), which is the Vite that loads the config.
    assert.equal(resolves({ vite: '^8.0.0', vitest: '~4.0.8' }), false);
    assert.equal(resolves({ vite: '^8.0.0', vitest: '^4.0.8 || ^5.0.0' }), false);
    assert.equal(resolves({ vite: '^8.0.0', vitest: '~4.1.0' }), true);
    assert.equal(resolves({ vite: '^8.0.0', vitest: 'latest' }), true);
    // A Vitest it lists whose version cannot be read is not known to take Vite 8, so it keeps the
    // plugin; an npm alias is read through, and `latest` is the newest release.
    assert.equal(resolves({ vite: '^8.0.0', vitest: 'npm:vitest@4.0.8' }), false);
    assert.equal(resolves({ vite: '^8.0.0', vitest: 'npm:vitest@^4.1.0' }), true);
    assert.equal(resolves({ vitest: 'npm:vitest@~4.1.0' }), true);
    for (const vitest of ['workspace:*', 'catalog:', 'next', 'github:vitest-dev/vitest']) {
      assert.equal(resolves({ vite: '^8.0.0', vitest }), false, vitest);
      assert.equal(resolves({ vitest }), false, vitest);
    }
    assert.equal(resolves({ vitest: 'latest' }), true);
    assert.equal(resolves({ vite: '^7.3.0', vitest: '~4.1.0' }), false);
  });

  it('adds vite-tsconfig-paths to it when there are, as Nx 24 writes its own Vite configs', () => {
    // nxViteTsPaths from @nx/vite is an inert stub from Nx 24: an app's test importing a library
    // failed with "Cannot find package '@org/ui'".
    const config = native.vitestConfig(true);
    assert.match(config, /import tsconfigPaths from 'vite-tsconfig-paths';/);
    assert.match(config, /plugins: \[tsconfigPaths\(\), ngNative\(\)\],/);
  });

  it("resolves the aliases in each of the desktop template's Node projects, one for each OS", () => {
    const config = native.vitestConfig(true, 'desktop');
    for (const os of ['macos', 'linux', 'windows']) {
      assert.match(
        config,
        new RegExp(`plugins: \\[tsconfigPaths\\(\\), ngNative\\(\\{ os: '${os}' \\}\\)\\]`),
        os,
      );
    }
    assert.doesNotMatch(config, /plugins: \[ngNative\(/);
  });

  it("applies the template's Metro config around withNxMetro, so it can wrap Nx's resolver", () => {
    assert.match(
      native.METRO_CONFIG,
      /module\.exports = withDeviceTests\(withAngularNative\(withNxMetro\(getDefaultConfig\(__dirname\)\)\)\);/,
    );
    // The two differ only by Nx's resolver.
    const code = (text: string) =>
      text.split('\n').filter((line: string) => line && !line.startsWith('//'));
    const withoutNx = native.METRO_CONFIG.replace(
      "const { withNxMetro } = require('@nx/expo');\n",
      '',
    ).replace('withNxMetro(getDefaultConfig(__dirname))', 'getDefaultConfig(__dirname)');
    assert.deepEqual(code(withoutNx), code(templateFile('metro.config.js')));
  });

  it("names the template's Node Vitest project for the test target, which runs it alone", () => {
    assert.equal(native.TEST, manifest.scripts.test);
    assert.match(templateFile('vitest.config.mts'), /test: \{ name: 'node' \}/);
  });

  it('finds the options mount is given, in an object of their own or in the call', () => {
    const own = native.MOUNT_OPTIONS.exec(templateFile('src/main.ts'));
    assert.equal(own?.[1], 'mountOptions = () => ({\n');
    assert.equal(own?.[2], '  ');
    const inline = native.MOUNT_OPTIONS.exec('mount(1, App, fabric, {\n    processColor,\n});');
    assert.equal(inline?.[2], '    ');
  });

  it("uses the template's tsconfig when there is no workspace base to extend", () => {
    assert.deepEqual(native.tsconfig(undefined), JSON.parse(templateFile('tsconfig.json')));
  });

  it("extends the workspace base after Expo's, and puts Expo's settings back", () => {
    const config = native.tsconfig('../../tsconfig.base.json');
    assert.deepEqual(config.extends, ['expo/tsconfig.base.json', '../../tsconfig.base.json']);
    assert.deepEqual(config.compilerOptions.lib, ['DOM', 'ESNext']);
    assert.equal(config.compilerOptions.allowImportingTsExtensions, true);
    assert.equal(config.compilerOptions.noEmit, true);
  });

  it("does not inherit the workspace's noPropertyAccessFromIndexSignature, which main.ts breaks", () => {
    // src/main.ts reads process.env.EXPO_PUBLIC_DEVICE_TESTS with a dot, which Expo's Babel preset
    // inlines and a bracket does not, so the flag Nx's Angular presets set fails the typecheck
    // with TS4111. Read the options TypeScript ends up with, as `ngc -p tsconfig.json` does.
    const ts = require('typescript');
    const dir = mkdtempSync(path.join(tmpdir(), 'ng-native-tsconfig-'));
    try {
      const write = (file: string, json: object) => {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), JSON.stringify(json));
      };
      write('node_modules/expo/tsconfig.base.json', { compilerOptions: {} });
      write('tsconfig.base.json', {
        compilerOptions: { noPropertyAccessFromIndexSignature: true },
      });
      write('apps/mobile/tsconfig.json', native.tsconfig('../../tsconfig.base.json'));
      const { options } = ts.getParsedCommandLineOfConfigFile(
        path.join(dir, 'apps/mobile/tsconfig.json'),
        {},
        { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
      );
      assert.equal(options.noPropertyAccessFromIndexSignature, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("installs the template's dependencies, at the template's versions", () => {
    for (const field of ['dependencies', 'devDependencies'] as const) {
      assert.deepEqual(Object.keys(native[field]).sort(), Object.keys(manifest[field]).sort());
      for (const [name, range] of Object.entries(manifest[field])) {
        if (range !== 'workspace:*') assert.equal(native[field][name], range, name);
      }
    }
  });

  it("typechecks as the template's script does, building the Tailwind sheet first", () => {
    assert.equal(native.TYPECHECK, manifest.scripts.typecheck);
    assert.equal(native.TYPECHECK, 'node metro.config.js && ngc -p tsconfig.json --noEmit');
  });

  it('maps the entry points of every package that publishes them in dist, and of no other', () => {
    const packages = path.resolve(import.meta.dirname, '..');
    const inDist = readdirSync(packages).filter((name) => {
      const file = path.join(packages, name, 'package.json');
      if (!existsSync(file)) return false;
      const published = JSON.parse(readFileSync(file, 'utf8')).publishConfig?.exports ?? {};
      const entries = Object.entries(published).filter(
        ([key, to]) => key !== '.' && typeof to === 'object' && to !== null && 'types' in to,
      ) as [string, { types: string }][];
      // An entry point published elsewhere, a Vite plugin or the test runner, is not mapped, and
      // resolves as it would with no mapping.
      return entries.some(([key, to]) => to.types === `./dist/${key.slice(2)}.d.ts`);
    });
    assert.deepEqual(inDist.sort(), [...native.WITH_ENTRY_POINTS].sort());
  });

  it("ignores what the template's gitignore does in the app's own directory", () => {
    const ignored = (text: string) =>
      text.split('\n').filter((line: string) => line && !line.startsWith('#'));
    for (const line of ignored(native.GITIGNORE)) {
      assert.ok(ignored(templateFile('gitignore')).includes(line), line);
    }
    assert.ok(ignored(native.GITIGNORE).includes('.angular-native/'));
  });

  it("puts Expo's own ranges of what it depends on at the root", () => {
    const expo = require(require.resolve('expo/package.json', { paths: [template] }));
    for (const name of ['@expo/cli', '@expo/metro', '@babel/runtime']) {
      assert.equal(native.expoCompanions[name], expo.dependencies[name], name);
    }
  });

  it('pins the framework packages to its own version, since they are released together', () => {
    const { version } = require('./package.json');
    assert.equal(native.dependencies['@ng-native/components'], version);
    assert.equal(native.devDependencies['@ng-native/testing'], version);
  });

  it('derives a bundle identifier iOS and Android both accept', () => {
    assert.equal(native.bundleIdentifier('field-notes', '@acme'), 'com.acme.fieldnotes');
    assert.equal(native.bundleIdentifier('mobile', undefined), 'com.mobile');
    // Android refuses a segment that is a Java keyword or starts with a digit.
    assert.equal(native.bundleIdentifier('native', '@ng-native'), 'com.ngnative.appnative');
    assert.equal(native.bundleIdentifier('mobile', '@1password'), 'com.mobile');
    assert.equal(native.bundleIdentifier('Mobile_App', '@new'), 'com.mobileapp');
    for (const id of ['com.acme.fieldnotes', 'com.ngnative.appnative', 'com.mobileapp']) {
      assert.ok(native.isBundleIdentifier(id), id);
    }
  });

  it('refuses a segment that is a Kotlin keyword, which Expo writes into Kotlin packages', () => {
    for (const id of ['com.acme.object', 'com.fun.notes', 'com.acme.when', 'com.val.app']) {
      assert.equal(native.isBundleIdentifier(id), false, id);
      assert.match(native.bundleIdentifierProblem(id), /Kotlin keyword/);
    }
    assert.equal(native.bundleIdentifier('object', '@acme'), 'com.acme.appobject');
    assert.equal(native.bundleIdentifier('notes', '@fun'), 'com.notes');
  });

  it("names app.json for the project without its scope, keeping the template's settings", () => {
    const { expo } = JSON.parse(native.appJson('@org/field-notes'));
    const theirs = JSON.parse(templateFile('app.json')).expo;
    assert.equal(expo.slug, 'field-notes');
    assert.equal(expo.scheme, 'fieldnotes');
    for (const key of ['orientation', 'userInterfaceStyle', 'version', 'platforms', 'extra']) {
      assert.deepEqual(expo[key], theirs[key], key);
    }
  });

  it('names the platforms, so the react-dom Nx installs does not add web to a bare nx export', () => {
    // Expo adds `web` whenever `react-dom` resolves, and @nx/expo's @nx/react dependency puts one at
    // the root. `nx export mobile` then stopped to ask for react-native-web.
    assert.deepEqual(JSON.parse(native.appJson('mobile')).expo.platforms, ['ios', 'android']);
  });

  it("turns on Expo's out-of-tree platforms for macos, without which Expo drops it unsaid", () => {
    const { expo } = JSON.parse(native.appJson('mobile', undefined, ['ios', 'android', 'macos']));
    assert.deepEqual(expo.platforms, ['ios', 'android', 'macos']);
    assert.deepEqual(expo.experiments, { outOfTreePlatforms: true });
    assert.equal(JSON.parse(native.appJson('mobile')).expo.experiments, undefined);
  });

  it('lists the desktop config plugin beside macos, and only there', () => {
    const { expo } = JSON.parse(native.appJson('mobile', undefined, ['ios', 'android', 'macos']));
    assert.deepEqual(expo.plugins, ['@ng-native/metro', '@ng-native/desktop']);
    assert.deepEqual(JSON.parse(native.appJson('mobile')).expo.plugins, ['@ng-native/metro']);
  });

  for (const os of ['linux', 'windows']) {
    it(`turns on the same flag and plugin for ${os} alone, which is a desktop OS as macos is`, () => {
      const { expo } = JSON.parse(native.appJson('mobile', undefined, ['ios', 'android', os]));
      assert.deepEqual(expo.platforms, ['ios', 'android', os]);
      assert.deepEqual(expo.experiments, { outOfTreePlatforms: true });
      assert.deepEqual(expo.plugins, ['@ng-native/metro', '@ng-native/desktop']);
    });
  }

  it('writes a desktop-only app.json with no phone settings, keeping the bundle identifier', () => {
    const { expo } = JSON.parse(native.appJson('@org/notes', 'com.org.notes', ['macos', 'linux']));
    assert.deepEqual(expo.platforms, ['macos', 'linux']);
    assert.deepEqual(expo.experiments, { outOfTreePlatforms: true });
    assert.deepEqual(expo.ios, { bundleIdentifier: 'com.org.notes' });
    for (const key of ['android', 'orientation']) assert.equal(expo[key], undefined, key);
    assert.deepEqual(expo.plugins, ['@ng-native/metro', '@ng-native/desktop']);
  });
});

describe('the generated desktop-only app', () => {
  const desktop = path.resolve(import.meta.dirname, '../../template-desktop');
  const desktopFile = (file: string) => readFileSync(path.join(desktop, file), 'utf8');

  for (const file of [...native.DESKTOP_SOURCE_FILES, 'AGENTS.md']) {
    it(`copies the desktop template's ${file} as it is`, () => {
      assert.equal(native.sourceFile(file, true), desktopFile(file));
    });
  }

  it("bundles with the template's Metro config, which the desktop template shares", () => {
    assert.equal(desktopFile('metro.config.js'), templateFile('metro.config.js'));
  });

  it("names the desktop template's Node Vitest project for the test target", () => {
    assert.equal(native.DESKTOP_TEST, JSON.parse(desktopFile('package.json')).scripts.test);
  });

  it("installs the desktop template's dependencies, at its versions", () => {
    const theirs = JSON.parse(desktopFile('package.json')).dependencies;
    assert.deepEqual(
      Object.keys(native.desktopOnlyDependencies).sort(),
      Object.keys(theirs).sort(),
    );
    for (const [name, range] of Object.entries(theirs)) {
      if (range !== 'workspace:*') assert.equal(native.desktopOnlyDependencies[name], range, name);
    }
  });

  it("writes the desktop template's app.json, with the app's name and bundle identifier", () => {
    const { expo } = JSON.parse(native.appJson('notes', 'com.acme.notes', native.DESKTOP_OSES));
    const theirs = JSON.parse(desktopFile('app.json')).expo;
    for (const key of ['version', 'platforms', 'experiments', 'userInterfaceStyle', 'extra']) {
      assert.deepEqual(expo[key], theirs[key], key);
    }
    assert.deepEqual(expo.plugins, theirs.plugins);
  });
});

describe('withDesktop', () => {
  it('adds macos, the out-of-tree platforms flag and the plugin, keeping what is there', () => {
    const expo = native.withDesktop({
      platforms: ['ios', 'android'],
      experiments: { typedRoutes: true },
      plugins: ['@ng-native/metro', ['expo-camera', {}]],
    });
    assert.deepEqual(expo.platforms, ['ios', 'android', 'macos', 'linux', 'windows']);
    assert.deepEqual(expo.experiments, { typedRoutes: true, outOfTreePlatforms: true });
    assert.deepEqual(expo.plugins, ['@ng-native/metro', ['expo-camera', {}], '@ng-native/desktop']);
  });

  it("keeps Expo's default iOS and Android where the config names no platforms", () => {
    assert.deepEqual(native.withDesktop({}).platforms, [
      'ios',
      'android',
      'macos',
      'linux',
      'windows',
    ]);
  });

  it('adds linux and windows to a config that has macos alone, and only the OSes asked for', () => {
    const mac = native.withDesktop({ platforms: ['macos'] }, ['macos']);
    assert.deepEqual(mac.platforms, ['macos']);
    assert.deepEqual(native.withDesktop(mac).platforms, ['macos', 'linux', 'windows']);
  });

  it('changes nothing the second time, and keeps the options of a plugin entry', () => {
    const entry = ['@ng-native/desktop', { deny: ['x'] }];
    const once = native.withDesktop({ platforms: ['macos', 'linux', 'windows'], plugins: [entry] });
    assert.deepEqual(native.withDesktop(once), once);
    assert.deepEqual(once.plugins, [entry]);
  });

  it('adds the desktop package at the version the framework is released at', () => {
    const { version } = require('./package.json');
    assert.deepEqual(native.desktopDependencies, { '@ng-native/desktop': version });
    assert.deepEqual(native.DESKTOP_SCRIPTS, {
      macos: 'ng-native-desktop run',
      linux: 'ng-native-desktop run --os linux',
      windows: 'ng-native-desktop run --os windows',
      package: 'ng-native-desktop package',
    });
    assert.match(native.DESKTOP_GITIGNORE, /^\/dist\/macos$\n^\/dist\/linux$/m);
    // Nothing packages for Windows yet, so there is nothing of its to ignore.
    assert.doesNotMatch(native.DESKTOP_GITIGNORE, /windows/);
  });
});

describe('conflicts', () => {
  it("says nothing about the workspace's own pins of the framework packages", () => {
    const workspace = { dependencies: { '@ng-native/platform': '0.0.1' } };
    assert.deepEqual(native.conflicts(workspace), []);
  });

  it('says nothing about ranges that can resolve to what the app needs', () => {
    assert.deepEqual(
      native.conflicts({
        dependencies: { '@angular/core': '~22.2.0' },
        devDependencies: { typescript: '~6.0.2' },
      }),
      [],
    );
  });

  it("accepts the Angular and Vitest @nx/angular's workspace pins today", () => {
    const problems = native.conflicts({
      dependencies: { '@angular/core': '22.1.4' },
      devDependencies: { vitest: '~4.1.0' },
    });
    assert.deepEqual(problems, []);
  });

  it('accepts the ESLint range @ng-native/eslint-plugin does with a linter, and names one older', () => {
    const plugin = JSON.parse(
      readFileSync(new URL('../eslint-plugin/package.json', import.meta.url), 'utf8'),
    );
    assert.equal(native.accepted.eslint, plugin.peerDependencies.eslint);
    const linter = 'eslint';
    assert.deepEqual(native.conflicts({ devDependencies: { eslint: '^9.8.0' } }, { linter }), []);
    // A workspace's own ESLint is its business unless the app is to be linted.
    assert.deepEqual(native.conflicts({ devDependencies: { eslint: '^8.57.0' } }), []);
    const [problem] = native.conflicts({ devDependencies: { eslint: '^8.57.0' } }, { linter });
    assert.match(
      problem,
      /eslint is \^8\.57\.0 here, and Angular Native needs \^9\.0\.0 \|\| \^10\.0\.0/,
    );
  });

  it("accepts the Vitest range @ng-native/testing's plugin does, and names one older", () => {
    const testing = JSON.parse(
      readFileSync(new URL('../testing/package.json', import.meta.url), 'utf8'),
    );
    assert.equal(native.accepted.vitest, testing.peerDependencies.vitest);
    const [problem] = native.conflicts({ devDependencies: { vitest: '^3.2.0' } });
    assert.match(
      problem,
      /vitest is \^3\.2\.0 here, and Angular Native needs \^4\.0\.8 \|\| \^5\.0\.0/,
    );
  });
});

describe('the app shape both generators share', () => {
  it("is @ng-native/migrate's, which @ng-native/schematics builds its apps from too", () => {
    const shared = require('@ng-native/migrate/native-app.cjs');
    for (const [name, value] of Object.entries(shared)) assert.equal(native[name], value, name);
  });
});

describe('nx migrate', () => {
  const packages = path.resolve(import.meta.dirname, '..');
  const published = readdirSync(packages)
    .map((dir) => path.join(packages, dir, 'package.json'))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')) as { name: string; private?: boolean })
    .filter((pkg) => !pkg.private)
    .map((pkg) => pkg.name);

  it('moves every published @ng-native package with this one, since they are released together', () => {
    // `nx migrate @ng-native/nx@latest` moved only @ng-native/nx, and the other packages stayed on
    // the old version beside it. Nx moves a package's packageGroup to the version it migrates to.
    // The group names this package too, as @ng-native/schematics' does for ng update, which needs
    // it there; Nx skips a package it is already moving.
    const own = require('./package.json');
    const group = own['nx-migrations'].packageGroup as string[];
    assert.deepEqual([...group].sort(), [...published].sort());
  });
});
