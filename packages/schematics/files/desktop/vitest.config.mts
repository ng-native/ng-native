import { ngNative } from '@ng-native/testing/vitest';
import { deviceTests } from '@ng-native/testing/device/vitest';
import { defineConfig } from 'vitest/config';

// Five projects. `node-macos`, `node-linux` and `node-windows` compile Angular for the tests the
// way Metro compiles it for the app and run them in Node against a fake of the native side: no app
// window. `macos` and `linux` run the `*.device.ts` files inside the running app, starting Metro
// and the app themselves: `macos` on this Mac, `linux` in GTK, on Linux or in the ngn-el9
// container on a Mac. Windows has no in-app project yet. `npm test` runs the Node projects alone.
export default defineConfig({
  test: {
    projects: [
      { plugins: [ngNative({ os: 'macos' })], test: { name: 'node-macos' } },
      { plugins: [ngNative({ os: 'linux' })], test: { name: 'node-linux' } },
      { plugins: [ngNative({ os: 'windows' })], test: { name: 'node-windows' } },
      { plugins: [deviceTests({ platform: 'macos' })] },
      { plugins: [deviceTests({ platform: 'linux' })] },
    ],
  },
});
