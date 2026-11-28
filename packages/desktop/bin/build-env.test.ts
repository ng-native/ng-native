import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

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
