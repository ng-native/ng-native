import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { crossOptions } from '../native/scripts/build-hermes.mjs';
import { checkRuntimeLibraries } from '../native/scripts/build.mjs';

describe('checkRuntimeLibraries', () => {
  const lib = ['C:\\VS\\VC\\Tools\\MSVC\\14.44\\lib\\arm64', 'C:\\Kits\\10\\Lib\\um\\arm64'].join(
    ';',
  );

  it('passes when a library folder has the C runtime', () => {
    const crt = path.join('C:\\VS\\VC\\Tools\\MSVC\\14.44\\lib\\arm64', 'libcmt.lib');
    assert.doesNotThrow(() => checkRuntimeLibraries({ LIB: lib }, 'arm64', (file) => file === crt));
  });

  it('names the ARM64 build tools when an arm64 cross-build has no C runtime', () => {
    assert.throws(
      () => checkRuntimeLibraries({ LIB: lib }, 'arm64', () => false),
      /no MSVC libraries for arm64.*Microsoft\.VisualStudio\.Component\.VC\.Tools\.ARM64/,
    );
  });

  it('names the x64 build tools for an x64 build, and takes no LIB as none', () => {
    assert.throws(
      () => checkRuntimeLibraries({}, 'x64', () => true),
      /no MSVC libraries for x64.*VC\.Tools\.x86\.x64/,
    );
  });
});

describe('crossOptions', () => {
  it('adds nothing when Hermes builds for this machine', () => {
    assert.deepEqual(crossOptions('x64', 'x64'), []);
    assert.deepEqual(crossOptions('arm64', 'arm64'), []);
  });

  it('names the arm64 target and leaves Boost.Context out on an x64 machine', () => {
    assert.deepEqual(crossOptions('arm64', 'x64'), [
      '-DCMAKE_SYSTEM_NAME=Windows',
      '-DCMAKE_SYSTEM_PROCESSOR=ARM64',
      '-DHERMES_ALLOW_BOOST_CONTEXT=0',
    ]);
  });

  it('names the x64 target on an arm64 machine, keeping Boost.Context', () => {
    assert.deepEqual(crossOptions('x64', 'arm64'), [
      '-DCMAKE_SYSTEM_NAME=Windows',
      '-DCMAKE_SYSTEM_PROCESSOR=AMD64',
    ]);
  });
});
