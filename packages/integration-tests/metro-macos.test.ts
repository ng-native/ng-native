/**
 * The parts of `macos` as a Metro platform that `macos-export.test.ts` reaches only through a whole
 * export: which of React Native's files the Babel plugin rewrites, what it leaves alone, which
 * requests the preset empties, and the error for an app that asks for macOS without Expo's flag.
 */
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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
const { checkOutOfTreePlatforms, expoConfig, requestedPlatforms, withMacosPlugins } =
  require('@ng-native/metro/macos.cjs') as {
    checkOutOfTreePlatforms(expo: object | undefined, argv?: readonly string[]): void;
    expoConfig(projectRoot: string | undefined): object | undefined;
    requestedPlatforms(argv: readonly string[]): string[];
    withMacosPlugins<
      P extends {
        options?: { platform?: string; customTransformOptions?: Record<string, unknown> };
        plugins?: unknown[];
      },
    >(
      params: P,
    ): P;
  };

const reactNative = path.dirname(require.resolve('react-native/package.json'));
const IN_REACT_NATIVE = path.join(reactNative, 'Libraries/Alert/Alert.js');

/** `code` through the plugin alone, as a file at `filename`. */
function transform(code: string, filename = IN_REACT_NATIVE): string {
  return babel.transformSync(code, {
    filename,
    babelrc: false,
    configFile: false,
    plugins: [plugin],
  })!.code!;
}

describe("the macOS Babel plugin, on React Native's own files", () => {
  it("makes a check for 'ios' match 'macos' too", () => {
    assert.equal(
      transform("if (Platform.OS === 'ios') a();"),
      `if (Platform.OS === 'ios' || Platform.OS === "macos") a();`,
    );
  });

  it("makes a check against 'ios' fail on 'macos' too", () => {
    assert.equal(
      transform("const b = Platform.OS !== 'ios';"),
      `const b = Platform.OS !== 'ios' && Platform.OS !== "macos";`,
    );
  });

  it('reads a check written the other way round, and loose equality', () => {
    assert.equal(
      transform("x = 'ios' == _Platform.default.OS;"),
      `x = 'ios' == _Platform.default.OS || _Platform.default.OS == "macos";`,
    );
  });

  it('leaves a check for another OS alone', () => {
    const code = "if (Platform.OS === 'android') a();";
    assert.equal(transform(code), code);
  });

  it("leaves the app's own checks alone, so app code sees 'macos'", () => {
    const code = "if (Platform.OS === 'ios') a();";
    assert.equal(transform(code, '/app/src/main.ts'), code);
  });
});

describe('the macOS Babel plugin, on Platform.select', () => {
  const IMPORT = "import { Platform } from 'react-native';\n";
  /** `code` in an app file that imports React Native's Platform, without the import. */
  const select = (code: string): string =>
    transform(IMPORT + code, '/app/a.js').slice(IMPORT.length);

  it('answers from macos, then ios, then native, then default', () => {
    assert.equal(select('x = Platform.select({ ios: 1, macos: 2 });'), 'x = 2;');
    assert.equal(select('x = Platform.select({ android: 0, ios: 1 });'), 'x = 1;');
    assert.equal(select('x = Platform.select({ native: 3, default: 4 });'), 'x = 3;');
    assert.equal(select('x = Platform.select({ default: 4 });'), 'x = 4;');
    assert.equal(select('x = Platform.select({ android: 0 });'), 'x = undefined;');
  });

  it('leaves a select whose keys are not all written out to run', () => {
    const code = 'x = Platform.select({\n  ...more,\n  ios: 1\n});';
    assert.equal(select(code), code);
  });

  it("answers React Native's Platform however the file binds it", () => {
    for (const binding of [
      "import { Platform as P } from 'react-native';",
      "const { Platform: P } = require('react-native');",
      "const P = require('react-native').Platform;",
      "import P from '../Utilities/Platform';",
      "const P = require('../../Libraries/Utilities/Platform').default;",
    ]) {
      assert.match(transform(`${binding}\nx = P.select({ ios: 1 });`), /\nx = 1;$/, binding);
    }
  });

  it("leaves a Platform that is not React Native's alone", () => {
    for (const code of [
      'const Platform = {\n  select: s => s.default\n};\nx = Platform.select({\n  ios: 1,\n  default: 2\n});',
      'function f(Platform) {\n  return Platform.select({\n    ios: 1\n  });\n}',
      "import { Platform } from './platform';\nx = Platform.select({\n  ios: 1\n});",
      'x = Platform.select({\n  ios: 1\n});',
    ]) {
      assert.equal(transform(code, '/app/a.js'), code);
    }
    // Shadowed inside a function, while the module imports React Native's.
    const inner = 'function f(Platform) {\n  return Platform.select({\n    ios: 1\n  });\n}';
    assert.equal(select(inner), inner);
  });

  it('drops the options it does not pick only when reading them does nothing', () => {
    assert.equal(
      select(
        'x = Platform.select({ ios: f(), android: { elevation: 2, color: c }, web: () => g() });',
      ),
      'x = f();',
    );
    for (const code of [
      'x = Platform.select({\n  ios: 1,\n  android: f()\n});',
      'x = Platform.select({\n  ios: 1,\n  android: {\n    a: g()\n  }\n});',
      'x = Platform.select({\n  ios: 1,\n  android: y = 2\n});',
      // A conversion runs the object's valueOf or toString.
      'x = Platform.select({\n  ios: +side,\n  macos: n\n});',
      'x = Platform.select({\n  ios: `${side}`,\n  macos: n\n});',
      'x = Platform.select({\n  ios: +`${++n}`,\n  macos: n\n});',
      // A computed key runs as the object is made, a method's included.
      'x = Platform.select({\n  ios: {\n    [++n]() {}\n  },\n  macos: n\n});',
    ]) {
      assert.equal(select(code), code);
    }
  });
});

describe('the macOS Babel plugin, against the React Native installed', () => {
  /** Every file of React Native's own JavaScript a `macos` bundle can take. */
  function* sources(dir: string): Generator<string> {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== '__mocks__') yield* sources(full);
      } else if (/\.js$/.test(entry.name) && !/\.(ios|android)\.js$/.test(entry.name)) {
        yield full;
      }
    }
  }
  const files = ['Libraries', 'src'].flatMap((dir) => [...sources(path.join(reactNative, dir))]);
  const mentions = files.filter((file) => /['"]ios['"]/.test(readFileSync(file, 'utf8')));
  const relative = (file: string) => path.relative(reactNative, file).split(path.sep).join('/');

  it("finds every mention of 'ios' to be a comparison with Platform.OS it rewrites", () => {
    const COMPARISON = /\.OS\s*[!=]==?\s*['"]ios['"]|['"]ios['"]\s*[!=]==?\s*[\w.]+\.OS\b/g;
    const other = mentions.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => /['"]ios['"]/.test(line.replace(COMPARISON, '')))
        .map((line) => `${relative(file)}: ${line.trim()}`),
    );
    // Types and their comments only: no code branches on them.
    assert.deepEqual(
      other.filter((line) => !line.startsWith('Libraries/Utilities/PlatformTypes.js:')),
      [],
      'React Native compares with ios in a form the plugin does not rewrite',
    );
  });

  // A React Native upgrade that adds an iOS branch shows up here: read it for whether iOS
  // behaviour is right for a Mac, and give it an override in macos.cjs if it is not.
  it('rewrites the files it was checked against', () => {
    const rewritten = mentions
      .filter((file) => {
        const code = readFileSync(file, 'utf8');
        return /\.OS\s*[!=]==?\s*['"]ios['"]/.test(code);
      })
      .map(relative)
      .sort();
    assert.deepEqual(rewritten, [
      'Libraries/Alert/Alert.js',
      'Libraries/Animated/shouldUseTurboAnimatedModule.js',
      'Libraries/AppState/AppState.js',
      'Libraries/Components/AccessibilityInfo/AccessibilityInfo.js',
      'Libraries/Components/ActivityIndicator/ActivityIndicator.js',
      'Libraries/Components/Button.js',
      'Libraries/Components/Keyboard/Keyboard.js',
      'Libraries/Components/Keyboard/KeyboardAvoidingView.js',
      'Libraries/Components/RefreshControl/RefreshControl.js',
      'Libraries/Components/ScrollView/ScrollView.js',
      'Libraries/Components/StatusBar/StatusBar.js',
      'Libraries/Components/TextInput/InputAccessoryView.js',
      'Libraries/Components/TextInput/TextInput.js',
      'Libraries/Components/TextInput/TextInputState.js',
      'Libraries/EventEmitter/NativeEventEmitter.js',
      'Libraries/Linking/Linking.js',
      'Libraries/Lists/SectionList.js',
      'Libraries/Lists/SectionListModern.js',
      'Libraries/Modal/Modal.js',
      'Libraries/NativeComponent/ViewConfigIgnore.js',
      'Libraries/Pressability/Pressability.js',
      'Libraries/PushNotificationIOS/PushNotificationIOS.js',
      'Libraries/ReactNative/PaperUIManager.js',
      'Libraries/Settings/Settings.js',
      'Libraries/Share/Share.js',
      'Libraries/Text/Text.js',
      'Libraries/Utilities/DevSettings.js',
      'Libraries/Utilities/HMRClient.js',
      'Libraries/Vibration/Vibration.js',
      'Libraries/WebSocket/WebSocket.js',
      'Libraries/WebSocket/WebSocketInterceptor.js',
      'src/private/animated/NativeAnimatedHelper.js',
      'src/private/specs_DEPRECATED/modules/NativeExceptionsManager.js',
    ]);
  });
});

describe('the transformer on macOS', () => {
  it('adds the plugin to a macos file only', () => {
    const ios = { options: { platform: 'ios' }, plugins: ['a'] };
    assert.equal(withMacosPlugins(ios), ios);
    assert.deepEqual(withMacosPlugins({ options: { platform: 'macos' }, plugins: ['a'] }).plugins, [
      'a',
      [plugin, { platform: 'macos' }],
    ]);
  });

  it('names Hermes as the engine of a desktop file, which no desktop request names', () => {
    type Params = {
      options: { platform: string; customTransformOptions?: Record<string, unknown> };
    };
    for (const platform of ['macos', 'linux']) {
      const bare: Params = { options: { platform } };
      const asked = { options: { platform, customTransformOptions: { dom: 'no' } } };
      assert.deepEqual(withMacosPlugins(asked).options?.customTransformOptions, {
        dom: 'no',
        engine: 'hermes',
      });
      assert.equal(withMacosPlugins(bare).options.customTransformOptions?.['engine'], 'hermes');
    }
    // An engine the request names is kept, and no other platform is given one.
    const named = { options: { platform: 'macos', customTransformOptions: { engine: 'jsc' } } };
    assert.equal(withMacosPlugins(named).options, named.options);
    const ios: Params = { options: { platform: 'ios' } };
    assert.equal(withMacosPlugins(ios).options.customTransformOptions, undefined);
  });

  it('keeps a named capture group for that engine, where the preset numbers it for any other', () => {
    // Two literals joined at run time, as marked builds its inline code pattern: numbered one
    // literal at a time, both groups become 1 and the second back-reference names the first.
    const source = 'export const a = /(?<a>x)\\k<a>/; export const b = /(?<b>y)\\k<b>/;';
    const compiled = (engine: string | undefined) =>
      babel.transformSync(source, {
        filename: '/app/patterns.js',
        babelrc: false,
        configFile: false,
        presets: [createRequire(require.resolve('expo/package.json')).resolve('babel-preset-expo')],
        caller: { name: 'metro', platform: 'macos', engine, supportsStaticESM: true },
      })?.code ?? '';
    assert.match(compiled('hermes'), /\(\?<b>y\)\\k<b>/);
    assert.doesNotMatch(compiled(undefined), /\(\?<b>y\)\\k<b>/);
  });
});

describe('the preset resolving for macOS', () => {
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
          filePath: `/resolved/${request}`,
        }),
      },
      name,
      platform,
    );

  it('empties expo/* and every expo- package', () => {
    assert.deepEqual(resolved('expo-crypto', 'macos'), { type: 'empty' });
    assert.deepEqual(resolved('expo/fetch', 'macos'), { type: 'empty' });
  });

  it('gives expo the runtime module', () => {
    const runtime = resolved('expo', 'macos') as { filePath: string };
    assert.equal(runtime.filePath, require.resolve('@ng-native/metro/macos/expo-runtime.js'));
  });

  it('keeps the module a lazy import() loads, and Expo files importing each other', () => {
    assert.deepEqual(resolved('expo/internal/async-require-module', 'macos'), {
      type: 'sourceFile',
      filePath: '/resolved/expo/internal/async-require-module',
    });
    const inExpo = '/app/node_modules/expo/src/async-require/hmr.ts';
    assert.deepEqual(resolved('expo-modules-core', 'macos', inExpo), {
      type: 'sourceFile',
      filePath: '/resolved/expo-modules-core',
    });
  });

  it('leaves Expo alone on iOS', () => {
    assert.deepEqual(resolved('expo-crypto', 'ios'), {
      type: 'sourceFile',
      filePath: '/resolved/expo-crypto',
    });
  });
});

describe("Expo's out-of-tree platforms flag", () => {
  const flag = { experiments: { outOfTreePlatforms: true } };

  it('is asked for when expo.platforms lists macos', () => {
    assert.throws(
      () => checkOutOfTreePlatforms({ platforms: ['ios', 'macos'] }, []),
      /"outOfTreePlatforms": true/,
    );
    assert.doesNotThrow(() => checkOutOfTreePlatforms({ platforms: ['macos'], ...flag }, []));
  });

  it('is asked for with the exact line to add, and where', () => {
    assert.throws(
      () => checkOutOfTreePlatforms({ platforms: ['macos'] }, []),
      (error: Error) => {
        assert.match(error.message, /Add this to app\.json:/);
        assert.ok(
          error.message.includes('"expo": { "experiments": { "outOfTreePlatforms": true } }'),
          error.message,
        );
        assert.match(error.message, /app\.config\.js|app\.config\.ts/);
        return true;
      },
    );
  });

  it('is asked for when the command names macos', () => {
    for (const argv of [
      ['export', '-p', 'macos'],
      ['export', '--platform=macos'],
    ]) {
      assert.throws(() => checkOutOfTreePlatforms({ platforms: ['ios'] }, argv));
    }
    assert.deepEqual(requestedPlatforms(['export', '-p', 'ios', '--platform', 'macos']), [
      'ios',
      'macos',
    ]);
  });

  it("is asked for when app.json lists macos, which Expo's config drops without the flag", () => {
    const root = mkdtempSync(path.join(tmpdir(), 'macos-platforms-'));
    try {
      const expo = path.dirname(require.resolve('expo/package.json'));
      mkdirSync(path.join(root, 'node_modules'));
      symlinkSync(expo, path.join(root, 'node_modules', 'expo'), 'dir');
      writeFileSync(path.join(root, 'package.json'), '{ "name": "app" }\n');
      const app = (extra: object) =>
        writeFileSync(
          path.join(root, 'app.json'),
          JSON.stringify({ expo: { name: 'app', platforms: ['ios', 'macos'], ...extra } }),
        );
      app({});
      assert.throws(
        () => checkOutOfTreePlatforms(expoConfig(root), []),
        /"outOfTreePlatforms": true/,
      );
      app({ experiments: { outOfTreePlatforms: true } });
      assert.doesNotThrow(() => checkOutOfTreePlatforms(expoConfig(root), []));

      // A dynamic config's platforms are kept beside the ones app.json declares.
      app({});
      writeFileSync(
        path.join(root, 'app.config.js'),
        'module.exports = ({ config }) => ({ ...config, platforms: [...(config.platforms ?? []), "web"] });\n',
      );
      const platforms = (expoConfig(root) as { platforms?: string[] } | undefined)?.platforms;
      assert.deepEqual([...(platforms ?? [])].sort(), ['ios', 'macos', 'web']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('is not asked for by an app that never mentions macos', () => {
    assert.doesNotThrow(() => checkOutOfTreePlatforms({ platforms: ['ios', 'android'] }, []));
    assert.doesNotThrow(() => checkOutOfTreePlatforms(undefined, ['-p', 'macos']));
  });
});
