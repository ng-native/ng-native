/**
 * `linux` and `windows` as Metro platforms, in the parts `linux-export.test.ts` reaches only
 * through a whole export: the Babel plugin and `Platform` answering for each, the preset's
 * resolution, the out-of-tree flag, and `registerLinux` and `registerWindows` teaching the installed
 * Expo platforms it does not bundle for.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const babel = require('@babel/core') as {
  transformSync(code: string, options: object): { code?: string | null } | null;
};
const plugin = require('@ng-native/metro/macos-babel.cjs');
const { withAngularNative } = require('@ng-native/metro/config.cjs');
const { checkOutOfTreePlatforms, withMacosPlugins } = require('@ng-native/metro/macos.cjs') as {
  checkOutOfTreePlatforms(expo: object | undefined, argv?: readonly string[]): void;
  withMacosPlugins<P extends { options?: { platform?: string }; plugins?: unknown[] }>(
    params: P,
  ): P;
};

/** The desktop OSes Expo does not know, with what each is called and its registration. */
const OUT_OF_TREE = [
  // What Expo answers for each unregistered: nothing for linux, and for windows the
  // react-native-windows package, which the desktop host does not build from.
  {
    os: 'linux',
    name: 'Linux',
    register: 'registerLinux',
    unregistered: {
      host: null,
      support: 'throws: No support package is known for platform "linux"',
    },
  },
  {
    os: 'windows',
    name: 'Windows',
    register: 'registerWindows',
    unregistered: { host: 'react-native-windows', support: 'react-native-windows' },
  },
] as const;

const reactNative = path.dirname(require.resolve('react-native/package.json'));
const IN_REACT_NATIVE = path.join(reactNative, 'Libraries/Alert/Alert.js');

/** `code` through the plugin alone, for a `linux` bundle, as a file at `filename`. */
function transform(code: string, filename = IN_REACT_NATIVE): string {
  return babel.transformSync(code, {
    filename,
    babelrc: false,
    configFile: false,
    plugins: [[plugin, { platform: 'linux' }]],
  })!.code!;
}

describe("the desktop Babel plugin for Linux, on React Native's own files", () => {
  it("makes a check for 'ios' match 'linux' too, and one against 'ios' fail on it", () => {
    assert.equal(
      transform("if (Platform.OS === 'ios') a();"),
      `if (Platform.OS === 'ios' || Platform.OS === "linux") a();`,
    );
    assert.equal(
      transform("const b = Platform.OS !== 'ios';"),
      `const b = Platform.OS !== 'ios' && Platform.OS !== "linux";`,
    );
  });

  it("leaves the app's own checks alone, so app code sees 'linux'", () => {
    const code = "if (Platform.OS === 'ios') a();";
    assert.equal(transform(code, '/app/src/main.ts'), code);
  });
});

describe('the desktop Babel plugin for Linux, on Platform.select', () => {
  const IMPORT = "import { Platform } from 'react-native';\n";
  const select = (code: string): string =>
    transform(IMPORT + code, '/app/a.js').slice(IMPORT.length);

  it('answers from linux, then ios, then native, then default, and never from macos', () => {
    assert.equal(select('x = Platform.select({ ios: 1, linux: 5 });'), 'x = 5;');
    assert.equal(select('x = Platform.select({ macos: 4, ios: 1 });'), 'x = 1;');
    assert.equal(select('x = Platform.select({ native: 3, default: 4 });'), 'x = 3;');
    assert.equal(select('x = Platform.select({ macos: 4 });'), 'x = undefined;');
  });
});

describe("React Native's Platform on a desktop OS", () => {
  it('reports the OS, and selects from it, then ios, native and default', () => {
    // An ES module in a CommonJS package, as Metro reads it: its one export, evaluated alone.
    const source = readFileSync(
      require.resolve('@ng-native/metro/macos/desktop-platform.js'),
      'utf8',
    );
    const desktopPlatform = new Function(
      source.replace('export function', 'return function'),
    )() as (
      ios: object,
      os: string,
    ) => { OS: string; Version: string; select(spec: object): unknown };
    const linux = desktopPlatform({ OS: 'ios', Version: '26.0' }, 'linux');
    assert.equal(linux.OS, 'linux');
    assert.equal(linux.Version, '26.0');
    assert.equal(linux.select({ linux: 5, ios: 1 }), 5);
    assert.equal(linux.select({ macos: 4, ios: 1 }), 1);
    assert.equal(linux.select({ native: 3, default: 4 }), 3);
    assert.equal(linux.select({ macos: 4, default: 6 }), 6);
  });

  for (const { os, name } of OUT_OF_TREE) {
    it(`is ${name}'s own in its Platform file, reporting '${os}'`, () => {
      // The two modules it imports, evaluated as one: React Native's iOS Platform stood in for.
      const module = (file: string) =>
        readFileSync(require.resolve(`@ng-native/metro/macos/${file}`), 'utf8');
      const code =
        module('desktop-platform.js').replace('export function', 'function') +
        module(`Platform.${os}.js`)
          .replace(/^import .*$/gm, '')
          .replace('export default', 'return');
      const platform = new Function('IOSPlatform', code)({ OS: 'ios', Version: '26.0' }) as {
        OS: string;
        Version: string;
        select(spec: object): unknown;
      };
      assert.equal(platform.OS, os);
      assert.equal(platform.Version, '26.0');
      assert.equal(platform.select({ [os]: 5, ios: 1 }), 5);
    });
  }
});

describe('the transformer on a desktop OS', () => {
  for (const { os } of OUT_OF_TREE) {
    it(`adds the plugin, told the OS, to a ${os} file`, () => {
      assert.deepEqual(withMacosPlugins({ options: { platform: os }, plugins: ['a'] }).plugins, [
        'a',
        [plugin, { platform: os }],
      ]);
    });
  }
});

describe('the preset resolving for Linux and Windows', () => {
  type Resolve = (context: object, name: string, platform: string) => unknown;
  const config = withAngularNative({
    projectRoot: '/app',
    transformer: { asyncRequireModulePath: 'expo/internal/async-require-module' },
    resolver: { sourceExts: ['ts', 'js'] },
    serializer: { getPolyfills: () => [] },
  }) as { resolver: { resolveRequest: Resolve } };
  const resolved = (name: string, platform: string, from = '/app/src/main.ts') =>
    config.resolver.resolveRequest(
      {
        originModulePath: from,
        resolveRequest: (_: object, request: string) => ({
          type: 'sourceFile',
          filePath: request.startsWith('/') ? request : `/resolved/${request}`,
        }),
      },
      name,
      platform,
    );

  for (const { os, name } of OUT_OF_TREE) {
    it(`empties expo/* and every expo- package on ${name}`, () => {
      assert.deepEqual(resolved('expo-crypto', os), { type: 'empty' });
      assert.deepEqual(resolved('expo/fetch', os), { type: 'empty' });
    });

    it(`gives expo the runtime which installs the Intl polyfills on ${name}, and macOS its own`, () => {
      const here = resolved('expo', os) as { filePath: string };
      // Windows takes Linux's: neither host's Hermes has Intl.
      assert.equal(here.filePath, require.resolve('@ng-native/metro/macos/expo-runtime.linux.js'));
      const macos = resolved('expo', 'macos') as { filePath: string };
      assert.equal(macos.filePath, require.resolve('@ng-native/metro/macos/expo-runtime.js'));
    });

    it(`takes ${name}'s Platform in place of React Native's iOS one`, () => {
      const ios = path.join(reactNative, 'Libraries/Utilities/Platform.ios.js');
      assert.equal(
        (resolved(ios, os) as { filePath: string }).filePath,
        require.resolve(`@ng-native/metro/macos/Platform.${os}.js`),
      );
      assert.equal(
        (resolved(ios, 'macos') as { filePath: string }).filePath,
        require.resolve('@ng-native/metro/macos/Platform.macos.js'),
      );
    });
  }
});

describe('the Intl polyfills a Linux or Windows bundle installs', () => {
  it('are each a file @ng-native/metro can resolve', () => {
    const intl = require.resolve('@ng-native/metro/macos/intl.js');
    const fromMetro = createRequire(intl);
    const source = readFileSync(intl, 'utf8');
    const imports = [...source.matchAll(/^import '([^']+)';$/gm)].map((match) => match[1]!);
    assert.ok(imports.length >= 8, imports.join(', '));
    for (const name of imports) assert.ok(fromMetro.resolve(name), name);
  });
});

describe("Expo's out-of-tree platforms flag", () => {
  for (const { os, name } of OUT_OF_TREE) {
    it(`is asked for, naming ${name}, when expo.platforms lists ${os} or the command names it`, () => {
      assert.throws(
        () => checkOutOfTreePlatforms({ platforms: [os] }, []),
        new RegExp(`${name} needs "experiments".*\\n?.*leaves ${os} out`),
      );
      assert.throws(() => checkOutOfTreePlatforms({ platforms: ['ios'] }, ['export', '-p', os]));
      assert.doesNotThrow(() =>
        checkOutOfTreePlatforms({ platforms: [os], experiments: { outOfTreePlatforms: true } }, []),
      );
    });
  }
});

/**
 * Runs `script` in a Node process of its own, from this package, so the Expo modules it changes
 * are never this process's. Answers what it prints, as JSON.
 */
function inProcess(script: string): unknown {
  const out = execFileSync(process.execPath, ['-e', script], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

/**
 * What the installed Expo answers about `os`, once each registration in `register` has run.
 */
const ASK_EXPO = (os: string, register: readonly string[]) => `
const path = require('node:path');
const root = ${JSON.stringify(import.meta.dirname)};
${register
  .map((name) => {
    const file = name === 'registerLinux' ? 'linux.cjs' : 'windows.cjs';
    return `require('@ng-native/metro/${file}').${name}(root);`;
  })
  .join('\n')}
const expoDir = path.dirname(require.resolve('expo/package.json', { paths: [root] }));
const near = { paths: [expoDir] };
const cliDir = path.dirname(require.resolve('@expo/cli/package.json', near));
const platforms = require(require.resolve('@expo/platforms', { paths: [cliDir] }));
const answer = (call) => { try { return call(); } catch (error) { return 'throws: ' + error.message; } };
const autolinking = require(require.resolve('expo-modules-autolinking/exports', near));
console.log(JSON.stringify({
  known: platforms.KNOWN_PLATFORMS.includes('${os}'),
  outOfTree: platforms.OUT_OF_TREE_PLATFORMS.includes('${os}'),
  extensions: platforms.PLATFORM_EXTENSIONS['${os}'] ?? null,
  host: platforms.REACT_NATIVE_HOST_PACKAGES['${os}'] ?? null,
  support: answer(() => autolinking.getSupportPackageForPlatform('${os}')),
  supportMacos: answer(() => autolinking.getSupportPackageForPlatform('macos')),
}));
`;

/** What a registered `os` answers. */
const registered = (os: string) => ({
  known: true,
  outOfTree: true,
  extensions: [os, 'ios', 'native'],
  host: 'react-native',
  support: 'react-native',
  supportMacos: 'react-native-macos',
});

for (const { os, register, unregistered } of OUT_OF_TREE) {
  describe(`${register}, against the Expo installed`, () => {
    it(`starts from an Expo that does not bundle ${os} as the host needs, so the registration is still needed`, () => {
      // When this fails, Expo has learnt the platform itself, or moved the data the registration
      // changes: look again at whether it is still needed, and what it must change.
      assert.deepEqual(inProcess(ASK_EXPO(os, [])), {
        known: false,
        outOfTree: false,
        extensions: null,
        ...unregistered,
        supportMacos: 'react-native-macos',
      });
    });

    it(`teaches Expo's platform list and autolinking ${os}, with React Native's iOS files`, () => {
      assert.deepEqual(inProcess(ASK_EXPO(os, [register])), registered(os));
    });

    it(`keeps answering ${os} beside the other, whichever is registered second`, () => {
      const both = OUT_OF_TREE.map((each) => each.register);
      assert.deepEqual(inProcess(ASK_EXPO(os, both)), registered(os));
      assert.deepEqual(inProcess(ASK_EXPO(os, [...both].reverse())), registered(os));
    });
  });
}

describe('the Metro preset, for an app whose expo.platforms lists linux or windows', () => {
  for (const { os } of OUT_OF_TREE) {
    it(`registers ${os} itself, and adds it to the lists getDefaultConfig built, as expo start needs`, () => {
      const root = mkdtempSync(path.join(realpathSync(tmpdir()), `${os}-preset-`));
      try {
        symlinkSync(
          path.join(import.meta.dirname, 'node_modules'),
          path.join(root, 'node_modules'),
        );
        writeFileSync(path.join(root, 'package.json'), '{ "name": "app", "main": "index.js" }\n');
        const app = (platforms: string[]) =>
          writeFileSync(
            path.join(root, 'app.json'),
            JSON.stringify({
              expo: { name: 'app', platforms, experiments: { outOfTreePlatforms: true } },
            }),
          );
        const preset = `
const { getDefaultConfig } = require('expo/metro-config');
const { withAngularNative } = require('@ng-native/metro/config.cjs');
const base = getDefaultConfig(process.cwd());
if (process.env.APP_CONDITIONS) {
  base.resolver.unstable_conditionsByPlatform = {
    ...base.resolver.unstable_conditionsByPlatform,
    ${os}: JSON.parse(process.env.APP_CONDITIONS),
  };
}
const config = withAngularNative(base);
const platforms = require(require.resolve('@expo/platforms', {
  paths: [require('node:path').dirname(require.resolve('@expo/cli/package.json', {
    paths: [require('node:path').dirname(require.resolve('expo/package.json'))],
  }))],
}));
console.log(JSON.stringify({
  served: config.resolver.platforms.includes('${os}'),
  conditions: config.resolver.unstable_conditionsByPlatform.${os} ?? null,
  known: platforms.KNOWN_PLATFORMS.includes('${os}'),
}));
`;
        const ask = (conditions?: string[]) =>
          JSON.parse(
            execFileSync(process.execPath, ['-e', preset], {
              cwd: root,
              encoding: 'utf8',
              env: conditions
                ? { ...process.env, APP_CONDITIONS: JSON.stringify(conditions) }
                : process.env,
            }),
          );
        app(['ios', os]);
        assert.deepEqual(ask(), { served: true, conditions: ['react-native'], known: true });
        // Conditions the app's config already gives it stay, ahead of React Native's.
        assert.deepEqual(ask(['app-source']).conditions, ['app-source', 'react-native']);
        assert.deepEqual(ask(['react-native', 'app-source']).conditions, [
          'react-native',
          'app-source',
        ]);
        app(['ios', 'macos']);
        assert.deepEqual(ask(), { served: false, conditions: null, known: false });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
