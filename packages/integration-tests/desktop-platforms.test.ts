/**
 * The desktop OSes the Expo-backed services read as the desktop host's: every desktop OS in
 * `OS_NAMES`, Windows included. A list of its own in `@ng-native/expo` once left Windows on Expo's
 * modules, so a Windows app's database and the rest never reached the host and lived in memory.
 */
import { OS_NAMES, isDesktopOs } from '@ng-native/device';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isDesktopPlatform } from '../expo/src/native.ts';

describe('desktop platforms', () => {
  it('reads macOS, Linux and Windows as desktop OSes, and nothing else', () => {
    assert.deepEqual(
      OS_NAMES.filter((os) => isDesktopOs(os)),
      ['macos', 'linux', 'windows'],
    );
  });

  it('routes every desktop OS to the host modules in @ng-native/expo, the same OSes as isDesktopOs', () => {
    for (const os of OS_NAMES) {
      assert.equal(isDesktopPlatform(os), isDesktopOs(os), os);
    }
    assert.equal(isDesktopPlatform('windows'), true);
    assert.equal(isDesktopPlatform(null), false);
  });
});
