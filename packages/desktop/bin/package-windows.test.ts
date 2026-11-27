import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { desktopAppConfig } from './app-config.mjs';
import { parsePackage } from './package.mjs';
import {
  icoFile,
  shipsWithApp,
  windowsArches,
  windowsFileName,
  windowsMetadata,
} from './package-windows.mjs';

describe('parsePackage --os windows', () => {
  it('defaults to Windows on Windows, as an app folder in dist/windows', () => {
    assert.deepEqual(parsePackage([], 'win32'), {
      command: 'package',
      os: 'windows',
      arch: 'all',
      output: 'dist/windows',
      format: 'app',
    });
  });

  it("refuses the other OSes' flags", () => {
    assert.throws(() => parsePackage(['--os', 'windows', '--license', 'MIT']), /--os linux only/);
    assert.throws(
      () => parsePackage(['--os', 'windows', '--feed-url', 'https://x.test/a.xml']),
      /--os macos only/,
    );
    assert.throws(() => parsePackage(['--os', 'windows', '--format', 'msix']), /--format takes/);
  });
});

describe('the Windows package', () => {
  it("leaves the build's own files out of the app folder", () => {
    for (const name of [
      'CMakeFiles',
      'cmake_install.cmake',
      'hermesc.exe',
      'ngn-windows.pdb',
      'ngn-windows.lib',
      'ngn-windows.manifest',
      'ngn-windows.rc',
    ]) {
      assert.equal(shipsWithApp(name), false, name);
    }
    for (const name of [
      'ngn-windows.exe',
      'Microsoft.ui.xaml.dll',
      'resources.pri',
      'en-us',
      'Microsoft.UI.Xaml',
    ]) {
      assert.equal(shipsWithApp(name), true, name);
    }
  });

  it('refuses an app name Windows cannot name a file', () => {
    assert.equal(windowsFileName('Notes'), 'Notes');
    for (const name of ['a:b', 'what?', 'trailing.', 'trailing ', 'CON', 'com1.txt']) {
      assert.throws(() => windowsFileName(name), /not a Windows file name/, name);
    }
  });

  it('packages each architecture asked for', () => {
    assert.deepEqual(windowsArches('all'), ['x64', 'arm64']);
    assert.deepEqual(windowsArches('arm64'), ['arm64']);
  });

  it('gives the host the bundle, its name and identifier in metadata.json', () => {
    const config = desktopAppConfig({ name: 'Notes', slug: 'notes', version: '1.2.0' });
    const metadata = JSON.parse(windowsMetadata(config, { appId: 'dev.example.notes' }));
    assert.equal(metadata.NGNBundleFile, 'main.jsbundle');
    assert.equal(metadata.CFBundleName, 'Notes');
    assert.equal(metadata.CFBundleIdentifier, 'dev.example.notes');
    assert.equal(metadata.CFBundleShortVersionString, '1.2.0');
    assert.equal(metadata.NGNDistribution, 'app');
    assert.equal(metadata.NGNUpdatesCodeSigningCertificate, undefined);
  });
});

describe('icoFile', () => {
  it('indexes each PNG frame by its size, with 256 written as 0, and its offset', () => {
    const small = new Uint8Array([1, 2, 3]);
    const large = new Uint8Array([4, 5]);
    const ico = icoFile([
      { size: 16, png: small },
      { size: 256, png: large },
    ]);
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), 2);
    assert.equal(ico[6], 16);
    assert.equal(ico.readUInt32LE(6 + 8), 3);
    assert.equal(ico.readUInt32LE(6 + 12), 38);
    assert.equal(ico[22], 0);
    assert.equal(ico.readUInt32LE(22 + 12), 41);
    assert.deepEqual([...ico.subarray(38)], [1, 2, 3, 4, 5]);
  });
});
