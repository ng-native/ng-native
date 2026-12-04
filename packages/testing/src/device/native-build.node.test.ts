/**
 * Where a device run's development build is kept, and when one is used again: by the native
 * fingerprint, which leaves out an `ios` or `android` folder the run generated.
 */
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { nativeBuild } from './native-build.ts';

/** A project whose `expo` has a stand-in `@expo/fingerprint`, which records what it was asked. */
function project(): { root: string; asked: () => object[]; done: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), 'native-build-'));
  writeFileSync(path.join(root, 'package.json'), '{}');
  const expo = path.join(root, 'node_modules/expo');
  mkdirSync(path.join(expo, 'node_modules/@expo/fingerprint'), { recursive: true });
  writeFileSync(path.join(expo, 'package.json'), '{"name":"expo"}');
  const log = path.join(root, 'asked.json');
  writeFileSync(log, '[]');
  writeFileSync(
    path.join(expo, 'node_modules/@expo/fingerprint/index.js'),
    `const fs = require('fs');
     exports.createProjectHashAsync = async (root, options) => {
       fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify([...JSON.parse(fs.readFileSync(${JSON.stringify(log)}, 'utf8')), options]));
       return process.env.FINGERPRINT || 'abc123';
     };`,
  );
  return {
    root,
    asked: () => JSON.parse(readFileSync(log, 'utf8')) as object[],
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe('the development build a device run uses', () => {
  it('is the one kept under its OS and fingerprint, with nothing built', async () => {
    const { root, done } = project();
    try {
      const kept = path.join(root, 'node_modules/.cache/ng-native-device-tests/ios-abc123');
      mkdirSync(path.join(kept, 'App.app'), { recursive: true });
      assert.equal((await nativeBuild(root, 'ios')).path, path.join(kept, 'App.app'));
      const apk = path.join(
        root,
        'node_modules/.cache/ng-native-device-tests/android-abc123-x86_64',
      );
      mkdirSync(apk, { recursive: true });
      writeFileSync(path.join(apk, 'app-debug.apk'), '');
      assert.equal(
        (await nativeBuild(root, 'android', { abi: 'x86_64' })).path,
        path.join(apk, 'app-debug.apk'),
        'kept for its ABI too',
      );
    } finally {
      done();
    }
  });

  it('is fingerprinted without a native folder the run generated, and with one of the project', async () => {
    const { root, asked, done } = project();
    try {
      const kept = path.join(root, 'node_modules/.cache/ng-native-device-tests/ios-abc123');
      mkdirSync(path.join(kept, 'App.app'), { recursive: true });
      mkdirSync(path.join(root, 'ios'));
      await nativeBuild(root, 'ios');
      writeFileSync(path.join(root, 'ios/.ng-native-generated'), '');
      await nativeBuild(root, 'ios');
      assert.deepEqual(asked(), [
        { platforms: ['ios'] },
        { platforms: ['ios'], ignorePaths: ['ios/**'] },
      ]);
    } finally {
      done();
    }
  });

  it('puts back the app config and scripts that prebuild rewrites, even when the build fails', async () => {
    const { root, done } = project();
    try {
      const pkg = path.join(root, 'package.json');
      writeFileSync(pkg, '{"scripts":{"ios":"expo start --ios"}}');
      mkdirSync(path.join(root, 'node_modules/expo/bin'), { recursive: true });
      writeFileSync(
        path.join(root, 'node_modules/expo/bin/cli.js'),
        `const fs = require('fs');
         fs.writeFileSync('package.json', '{"scripts":{"ios":"expo run:ios"}}');
         fs.writeFileSync('app.json', '{"expo":{"ios":{"bundleIdentifier":"com.someone.app"}}}');
         fs.mkdirSync('ios');
         process.exit(1);`,
      );
      await assert.rejects(nativeBuild(root, 'ios'), /build for device tests failed/);
      assert.equal(readFileSync(pkg, 'utf8'), '{"scripts":{"ios":"expo start --ios"}}');
      assert.equal(existsSync(path.join(root, 'ios')), false, 'the half-made ios folder is gone');
      assert.equal(existsSync(path.join(root, 'app.json')), false, 'one it made is removed');
    } finally {
      done();
    }
  });

  it("prebuilds one OS at a time, so neither puts back the other's rewrite as the original", async () => {
    const { root, done } = project();
    try {
      const pkg = path.join(root, 'package.json');
      const original = '{"scripts":{"ios":"expo start --ios"}}';
      writeFileSync(pkg, original);
      mkdirSync(path.join(root, 'node_modules/expo/bin'), { recursive: true });
      // Rewrites package.json, says it started, then holds until the test releases it.
      writeFileSync(
        path.join(root, 'node_modules/expo/bin/cli.js'),
        `const fs = require('fs');
         const os = process.argv[process.argv.indexOf('-p') + 1];
         fs.writeFileSync('package.json', '{"scripts":{"ios":"expo run:ios"}}');
         fs.writeFileSync('started-' + os, '');
         const wait = setInterval(() => {
           if (fs.existsSync('release-' + os)) { clearInterval(wait); process.exit(1); }
         }, 10);`,
      );
      const seen = async (file: string, limit: number) => {
        for (let waited = 0; waited < limit && !existsSync(file); waited += 10) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return existsSync(file);
      };
      const ios = nativeBuild(root, 'ios');
      assert.ok(await seen(path.join(root, 'started-ios'), 5000), "iOS's prebuild started");
      assert.notEqual(readFileSync(pkg, 'utf8'), original, 'iOS has rewritten package.json');
      const android = nativeBuild(root, 'android', { abi: 'x86_64' });
      // Without the lock Android's prebuild starts now, its snapshot already taken of the rewrite;
      // with it, Android waits, and the bounded wait only delays this case.
      await seen(path.join(root, 'started-android'), 500);
      // iOS first and to its end, so a restore Android does without the lock comes last.
      writeFileSync(path.join(root, 'release-ios'), '');
      await ios.catch(() => {});
      writeFileSync(path.join(root, 'release-android'), '');
      await android.catch(() => {});
      assert.equal(readFileSync(pkg, 'utf8'), original);
    } finally {
      done();
    }
  });

  // ccache keys a compile by its command line, which carries the derived data path: one with the
  // fingerprint in it never hits, and a build is only made for a fingerprint that has none kept.
  it(
    'builds iOS in the same derived data folder for every fingerprint, so a compiler cache hits',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, done } = project();
      const bin = mkdtempSync(path.join(tmpdir(), 'native-build-bin-'));
      const { PATH, FINGERPRINT } = process.env;
      try {
        mkdirSync(path.join(root, 'ios/canary.xcworkspace'), { recursive: true });
        const tool = (name: string, body: string) => {
          writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
          chmodSync(path.join(bin, name), 0o755);
        };
        tool('pod', 'exit 0');
        // Records the folder it was told to build in, leaves a stale file there, makes the app.
        tool(
          'xcodebuild',
          `while [ $# -gt 0 ]; do [ "$1" = -derivedDataPath ] && d=$2; shift; done
           echo "$d" >> "${path.join(root, 'derived.txt')}"
           [ -e "$d/stale" ] && echo stale >> "${path.join(root, 'derived.txt')}"
           mkdir -p "$d/Build/Products/Debug-iphonesimulator/canary.app" && touch "$d/stale"`,
        );
        process.env['PATH'] = `${bin}${path.delimiter}${PATH ?? ''}`;
        const paths: string[] = [];
        for (const fingerprint of ['first', 'second']) {
          process.env['FINGERPRINT'] = fingerprint;
          const built = await nativeBuild(root, 'ios');
          assert.ok(built.path.includes(`ios-${fingerprint}`), 'the app is kept per fingerprint');
          paths.push(...readFileSync(path.join(root, 'derived.txt'), 'utf8').trim().split('\n'));
          rmSync(path.join(root, 'derived.txt'));
        }
        assert.equal(paths.length, 2, 'no stale intermediates were left to build on');
        assert.equal(paths[0], paths[1]);
        assert.ok(!paths[0]?.includes('first'), 'the folder does not carry the fingerprint');
      } finally {
        if (PATH === undefined) delete process.env['PATH'];
        else process.env['PATH'] = PATH;
        if (FINGERPRINT === undefined) delete process.env['FINGERPRINT'];
        else process.env['FINGERPRINT'] = FINGERPRINT;
        rmSync(bin, { recursive: true, force: true });
        done();
      }
    },
  );
});
