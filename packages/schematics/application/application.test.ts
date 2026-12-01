/**
 * `ng add` and `ng generate application`, run against a workspace Angular's own schematics made.
 *
 * The scratch workspace is the one `ng new` writes, web app included, so what these check is the
 * real situation: a native app added beside a web app that has to keep working.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type {
  SchematicTestRunner as Runner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';

const require = createRequire(import.meta.url);
// A directory import, which only CommonJS resolution allows.
const { SchematicTestRunner } = require('@angular-devkit/schematics/testing') as {
  SchematicTestRunner: typeof Runner;
};
const collection = path.resolve(import.meta.dirname, '../collection.json');
// The framework packages are released in lockstep with this one, at its version.
const { version } = require('../package.json') as { version: string };
const template = path.resolve(import.meta.dirname, '../../../template');
const native = require('../native-app.cjs') as {
  ESLINT_CONFIG: string;
  lintDevDependencies: Record<string, string>;
  sourceFile(name: string, desktopOnly?: boolean): string;
};

// Through the manifest: the package's `exports` map would resolve `collection.json` to a `.js`.
const angular = new SchematicTestRunner(
  '@schematics/angular',
  path.join(path.dirname(require.resolve('@schematics/angular/package.json')), 'collection.json'),
);

async function webWorkspace(): Promise<UnitTestTree> {
  const tree = await angular.runSchematic('workspace', {
    name: 'shop',
    newProjectRoot: 'projects',
    version: '22.1.5',
  });
  return angular.runSchematic('application', { name: 'web', skipInstall: true }, tree);
}

const json = (tree: UnitTestTree, file: string) => JSON.parse(tree.readContent(file));

describe('ng add', () => {
  let runner: Runner;
  let tree: UnitTestTree;
  beforeEach(async () => {
    runner = new SchematicTestRunner('@ng-native/schematics', collection);
    tree = await runner.runSchematic('ng-add', {}, await webWorkspace());
  });

  it("writes the template's app under projects/native", () => {
    for (const file of [
      'src/app/app.ts',
      'src/main.ts',
      'src/app/app.test.ts',
      'src/app/app.device.ts',
      'metro.config.js',
      'vitest.config.mts',
      'tsconfig.json',
    ]) {
      assert.equal(
        tree.readContent(`projects/native/${file}`),
        readFileSync(path.join(template, file), 'utf8'),
        file,
      );
    }
    assert.equal(json(tree, 'projects/native/app.json').expo.slug, 'native');
  });

  it("imports expo in main.ts, so a release build runs Expo's runtime as debug does", () => {
    assert.match(tree.readContent('projects/native/src/main.ts'), /^import 'expo';$/m);
  });

  it('stops watching conditions in main.ts as the app is destroyed', () => {
    const main = tree.readContent('projects/native/src/main.ts');
    assert.match(main, /^ {4}const stopWatching = watchConditions\(app\.engine\);$/m);
    assert.match(main, /^ {4}app\.applicationRef\.onDestroy\(stopWatching\);$/m);
  });

  it('sets the app up for in-app tests on iOS and Android, and tests in Node alone', () => {
    const read = (file: string) => tree.readContent(`projects/native/${file}`);
    // Without withDeviceTests a dev bundle follows main.ts's dead branch into the test host, and
    // Vitest behind it.
    assert.match(read('metro.config.js'), /withDeviceTests\(withAngularNative\(/);
    assert.match(
      read('src/main.ts'),
      /startDeviceTests\(\{\s*mount: mountOptions,\s*\/\/[^\n]*\n\s*onMount: \(app\) => \{\s*const stopWatching = watchConditions\(app\.engine\);\s*app\.applicationRef\.onDestroy\(stopWatching\);/,
    );
    const config = read('vitest.config.mts');
    assert.match(config, /ngNative\(\)\], test: \{ name: 'node' \}/);
    assert.match(config, /deviceTests\(\{ platform: 'ios' \}\)/);
    assert.match(config, /deviceTests\(\{ platform: 'android' \}\)/);
    assert.match(read('src/app/app.device.ts'), /Platform\.OS/);
    assert.match(read('.gitignore'), /^\*\*\/__screenshots__\/\*\*\/\*-actual\.png$/m);
    assert.match(read('.gitignore'), /^\*\*\/__screenshots__\/\*\*\/\*-diff\.png$/m);
    // The ios and android projects build and open the app, so `ng test` names the Node one.
    const { architect } = json(tree, 'angular.json').projects.native;
    assert.deepEqual(architect.test, {
      builder: '@ng-native/schematics:vitest',
      options: { project: 'node' },
    });
    const { scripts } = JSON.parse(readFileSync(path.join(template, 'package.json'), 'utf8'));
    const { vitestArgs } = require('../builders/vitest.cjs');
    assert.equal(['vitest', ...vitestArgs(architect.test.options)].join(' '), scripts.test);
  });

  it('writes an AGENTS.md with the commands this workspace runs, and a CLAUDE.md that reads it', () => {
    const agents = tree.readContent('projects/native/AGENTS.md');
    assert.match(agents, /^ng run native:run-ios +# the iOS simulator$/m);
    assert.match(agents, /Run `ng test native` after a change/);
    assert.doesNotMatch(agents, /npm (start|test)/);
    assert.equal(tree.readContent('projects/native/CLAUDE.md'), '@AGENTS.md\n');
  });

  it('gives the project the package.json Expo reads, naming every native module it links', () => {
    // Expo links only the native modules this file names, and `expo run:ios` rewrites it and
    // offers to install into the project if expo, react or react-native is missing.
    const manifest = json(tree, 'projects/native/package.json');
    assert.equal(manifest.main, 'src/main.ts');
    assert.equal(manifest.dependencies['react-native'], '0.88.1');
    assert.equal(manifest.dependencies['react-native-safe-area-context'], '~5.11.1');
    assert.equal(manifest.dependencies['expo-status-bar'], '~58.0.3');
  });

  it('registers the project with targets that run Expo and the tests', () => {
    const project = json(tree, 'angular.json').projects.native;
    assert.equal(project.root, 'projects/native');
    assert.deepEqual(project.architect.serve, {
      builder: '@ng-native/schematics:expo',
      options: { command: 'start' },
    });
    assert.deepEqual(project.architect.build.options, {
      command: 'export',
      args: ['--output-dir', '../../dist/native'],
    });
    assert.equal(project.architect['run-ios'].options.command, 'run:ios');
    assert.equal(project.architect['run-android'].options.command, 'run:android');
    assert.equal(project.architect.test.builder, '@ng-native/schematics:vitest');
  });

  it('gives the project a typecheck target, which checks templates with ngc', () => {
    const project = json(tree, 'angular.json').projects.native;
    assert.deepEqual(project.architect.typecheck, {
      builder: '@ng-native/schematics:typecheck',
      options: {},
    });
  });

  it('adds no linting unless asked', () => {
    const project = json(tree, 'angular.json').projects.native;
    assert.equal(project.architect.lint, undefined);
    assert.equal(tree.exists('projects/native/eslint.config.mjs'), false);
    const { devDependencies } = json(tree, 'package.json');
    for (const name of Object.keys(native.lintDevDependencies)) {
      assert.equal(devDependencies[name], undefined, name);
    }
    const agents = tree.readContent('projects/native/AGENTS.md');
    assert.doesNotMatch(agents, /ng lint/);
    assert.match(agents, /Run `ng test native` after a change; it is fast/);
  });

  it("with --linter=eslint, lints on angular-eslint's builder with the project's own config", async () => {
    const linted = await runner.runSchematic('ng-add', { linter: 'eslint' }, await webWorkspace());
    const project = json(linted, 'angular.json').projects.native;
    assert.deepEqual(project.architect.lint, {
      builder: '@angular-eslint/builder:lint',
      options: {
        eslintConfig: 'projects/native/eslint.config.mjs',
        lintFilePatterns: ['projects/native/**/*.ts', 'projects/native/**/*.html'],
      },
    });
    assert.equal(linted.readContent('projects/native/eslint.config.mjs'), native.ESLINT_CONFIG);
    const { devDependencies } = json(linted, 'package.json');
    for (const [name, range] of Object.entries(native.lintDevDependencies)) {
      assert.equal(devDependencies[name], range, name);
    }
    const agents = linted.readContent('projects/native/AGENTS.md');
    assert.match(agents, /^ng lint native +# ESLint/m);
    assert.match(agents, /Run `ng test native` and `ng lint native` after a change/);
  });

  it("routes ng generate in the project to this collection first, then Angular's", () => {
    const project = json(tree, 'angular.json').projects.native;
    assert.deepEqual(project.cli.schematicCollections, [
      '@ng-native/schematics',
      '@schematics/angular',
    ]);
  });

  it("stops Angular's own schematics writing a spec the project cannot run", () => {
    const { schematics } = json(tree, 'angular.json').projects.native;
    assert.deepEqual(schematics['@schematics/angular:service'], { skipTests: true });
    assert.deepEqual(schematics['@schematics/angular:component'], { skipTests: true });
  });

  it('leaves the web project exactly as it was', async () => {
    const before = json(await webWorkspace(), 'angular.json').projects.web;
    assert.deepEqual(json(tree, 'angular.json').projects.web, before);
  });

  it("adds the app's dependencies and keeps every version the workspace already had", async () => {
    const manifest = json(tree, 'package.json');
    assert.equal(manifest.dependencies.expo, '~58.0.16');
    assert.equal(manifest.dependencies['react-native'], '0.88.1');
    assert.equal(manifest.dependencies['@ng-native/platform'], version);
    assert.equal(manifest.devDependencies['@ng-native/testing'], version);

    const before = json(await webWorkspace(), 'package.json');
    for (const field of ['dependencies', 'devDependencies'] as const) {
      for (const [name, range] of Object.entries(before[field])) {
        assert.equal(manifest[field][name], range, name);
      }
    }
  });

  it("ignores Expo's cache directory", () => {
    assert.match(tree.readContent('.gitignore'), /^\.expo\/$/m);
  });

  it('ignores the native projects prebuild writes and the Tailwind sheet, in the app as the template does', () => {
    // Without an app-level .gitignore, prebuild's ios/ and android/ and withTailwind's
    // .angular-native/ were offered for commit.
    const ignore = tree.readContent('projects/native/.gitignore');
    // ng new ignores /node_modules, at the root alone, and Vitest keeps its cache in the project's.
    assert.match(ignore, /^node_modules\/$/m);
    for (const line of ['/ios', '/android', '.angular-native/']) {
      assert.match(ignore, new RegExp(`^${line.replace(/[./]/g, '\\$&')}$`, 'm'), line);
    }
  });

  it('names the app for iOS and Android, where prebuild would make it com.anonymous', () => {
    // The workspace `ng new` writes has no npm scope, and Android refuses `native`, a Java keyword.
    const { expo } = json(tree, 'projects/native/app.json');
    assert.equal(expo.ios.bundleIdentifier, 'com.appnative');
    assert.equal(expo.android.package, 'com.appnative');
  });

  it('installs what it added', () => {
    assert.deepEqual(
      runner.tasks.map((task) => task.name),
      ['node-package'],
    );
  });
});

describe('ng generate application', () => {
  it('ignores the Expo cache once, however many apps are added', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    let tree = await runner.runSchematic('ng-add', {}, await webWorkspace());
    tree = await runner.runSchematic('application', { name: 'second', skipInstall: true }, tree);
    assert.equal(tree.readContent('.gitignore').match(/^\.expo\/$/gm)?.length, 1);
  });

  it('takes a name and a directory', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const tree = await runner.runSchematic(
      'application',
      { name: 'field', directory: 'apps/field', skipInstall: true },
      await webWorkspace(),
    );
    assert.ok(tree.exists('apps/field/src/main.ts'));
    const project = json(tree, 'angular.json').projects.field;
    assert.equal(project.root, 'apps/field');
    assert.deepEqual(project.architect.build.options.args, ['--output-dir', '../../dist/field']);
    assert.deepEqual(runner.tasks, []);
  });

  it('keeps the Vitest an Angular CLI 22.1 workspace starts with, and says nothing', async () => {
    // `ng new` on 22.1 writes vitest ^4, and 22.2 writes ^5. The Vitest plugin runs on both.
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const workspace = await webWorkspace();
    const warnings: string[] = [];
    runner.logger.subscribe((entry) => {
      if (entry.level === 'warn') warnings.push(entry.message);
    });
    const tree = await runner.runSchematic(
      'application',
      { name: 'native', skipInstall: true },
      workspace,
    );
    assert.equal(json(tree, 'package.json').devDependencies.vitest, '^4.0.8');
    assert.deepEqual(warnings, []);
  });

  it('refuses a name angular.json already has', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    await assert.rejects(
      runner.runSchematic('application', { name: 'web' }, await webWorkspace()),
      /already has a project called "web"/,
    );
  });

  it('refuses a directory that is not an Angular CLI workspace, and says what to use instead', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const empty = await angular.runSchematic('workspace', { name: 'x', version: '22.1.5' });
    empty.delete('angular.json');
    await assert.rejects(
      runner.runSchematic('application', { name: 'native' }, empty),
      /create-expo-app@latest my-app --template @ng-native\/template/,
    );
  });

  it('warns about a dependency npm would refuse to install beside it', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const workspace = await webWorkspace();
    const manifest = json(workspace, 'package.json');
    manifest.dependencies['@angular/core'] = '21.2.0';
    manifest.devDependencies.vitest = '^5.0.0';
    workspace.overwrite('package.json', JSON.stringify(manifest));

    const warnings: string[] = [];
    runner.logger.subscribe((entry) => {
      if (entry.level === 'warn') warnings.push(entry.message);
    });
    await runner.runSchematic('application', { name: 'native', skipInstall: true }, workspace);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /@angular\/core is 21\.2\.0 here/);
  });
  it("sets the bundle identifier, from the workspace's scope and the app's name", async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const workspace = await webWorkspace();
    workspace.overwrite(
      'package.json',
      JSON.stringify({ ...json(workspace, 'package.json'), name: '@acme/shop' }),
    );
    const tree = await runner.runSchematic(
      'application',
      { name: 'field-notes', skipInstall: true },
      workspace,
    );
    const { expo } = json(tree, 'projects/field-notes/app.json');
    assert.equal(expo.ios.bundleIdentifier, 'com.acme.fieldnotes');
    assert.equal(expo.android.package, 'com.acme.fieldnotes');
  });

  it('takes the bundle identifier from --bundleIdentifier', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const tree = await runner.runSchematic(
      'application',
      { name: 'mobile', bundleIdentifier: 'dev.acme.Mobile2', skipInstall: true },
      await webWorkspace(),
    );
    const { expo } = json(tree, 'projects/mobile/app.json');
    assert.equal(expo.ios.bundleIdentifier, 'dev.acme.Mobile2');
    assert.equal(expo.android.package, 'dev.acme.Mobile2');
  });

  it('takes --bundleIdentifier through ng add too', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const tree = await runner.runSchematic(
      'ng-add',
      { bundleIdentifier: 'dev.acme.shop', skipInstall: true },
      await webWorkspace(),
    );
    assert.equal(json(tree, 'projects/native/app.json').expo.android.package, 'dev.acme.shop');
  });

  it('refuses a bundle identifier iOS or Android would', async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    for (const id of [
      'mobile',
      'com.acme.field-notes',
      'com.acme.field_notes',
      'com.2acme.app',
      'com.acme.native',
      'com..app',
    ]) {
      await assert.rejects(
        runner.runSchematic(
          'application',
          { name: 'mobile', bundleIdentifier: id, skipInstall: true },
          await webWorkspace(),
        ),
        /is not a bundle identifier both iOS and Android accept/,
        id,
      );
    }
  });
});

describe('ng add --desktop-only', () => {
  it("writes the desktop template's app, with macos, linux and package targets", async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const tree = await runner.runSchematic(
      'ng-add',
      { desktopOnly: true, skipInstall: true },
      await webWorkspace(),
    );
    assert.deepEqual(json(tree, 'projects/native/app.json').expo.platforms, ['macos', 'linux']);
    assert.match(tree.readContent('projects/native/src/app/app.ts'), /<split-view>/);
    const { architect } = json(tree, 'angular.json').projects.native;
    assert.deepEqual(architect.macos.options, { command: 'macos' });
    assert.deepEqual(architect.linux.options, { command: 'linux' });
    assert.deepEqual(architect.package.options, { command: 'package' });
    assert.equal(architect['run-ios'], undefined);
    const { dependencies } = json(tree, 'package.json');
    assert.ok(dependencies['@ng-native/desktop']);
    assert.ok(dependencies['@ng-native/expo']);
    assert.equal(dependencies['expo-status-bar'], undefined);
    const agents = tree.readContent('projects/native/AGENTS.md');
    assert.match(agents, /^ng run native:macos +# /m);
    assert.match(agents, /^ng run native:linux +# /m);
    assert.doesNotMatch(agents, /run-ios|Expo Go/);
    const ignore = tree.readContent('projects/native/.gitignore');
    // ng new ignores /node_modules, at the root alone, and Vitest keeps its cache in the project's.
    assert.match(ignore, /^node_modules\/$/m);
    assert.match(ignore, /^\/dist\/macos$/m);
    assert.match(ignore, /^\/dist\/linux$/m);
  });

  it("writes the desktop template's in-app test, and tests in Node alone as its npm test does", async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const tree = await runner.runSchematic(
      'ng-add',
      { desktopOnly: true, skipInstall: true },
      await webWorkspace(),
    );
    assert.equal(
      tree.readContent('projects/native/src/app/app.device.ts'),
      native.sourceFile('src/app/app.device.ts', true),
    );
    const { architect } = json(tree, 'angular.json').projects.native;
    assert.deepEqual(architect.test, {
      builder: '@ng-native/schematics:vitest',
      options: { project: ['node-macos', 'node-linux'] },
    });
    const { scripts } = JSON.parse(
      readFileSync(path.join(template, '../template-desktop/package.json'), 'utf8'),
    );
    const { vitestArgs } = require('../builders/vitest.cjs');
    assert.equal(['vitest', ...vitestArgs(architect.test.options)].join(' '), scripts.test);
  });

  it("says how a desktop-only app's package target makes a .dmg: with its args in angular.json", async () => {
    const runner = new SchematicTestRunner('@ng-native/schematics', collection);
    const tree = await runner.runSchematic(
      'ng-add',
      { desktopOnly: true, skipInstall: true },
      await webWorkspace(),
    );
    const agents = tree.readContent('projects/native/AGENTS.md');
    assert.doesNotMatch(agents, /--format dmg or mas/);
    assert.match(agents, /"args": \["--format", "dmg"\]/);
  });
});
