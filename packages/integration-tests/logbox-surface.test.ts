/**
 * A full reload waits for LogBox's own surface to stop, on Android.
 *
 * In a debug build LogBox draws its errors on a surface of its own, started with
 * `RN$AppRegistry.runApplication('LogBox', { rootTag })`. React Native on Android forgets a surface
 * whose stop arrives after a reload has begun and before the reload stops its surfaces, and its
 * old instance then aborts with "Scheduler was destroyed with outstanding Surfaces". LogBox hides
 * itself a moment after the edit that fixes a compile error arrives, which is when the reload that
 * edit needs is asked for too (#2045).
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { Type } from '@angular/core';
import { cleanup, render } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

type RunApplication = (appKey: string, parameters: { rootTag?: number }) => void;

const scope = globalThis as Record<string, unknown> & {
  RN$AppRegistry?: { runApplication: RunApplication };
  RN$stopSurface?: (surfaceId: number) => void;
};
const KEYS = ['RN$AppRegistry', 'RN$stopSurface', '__ReactRefresh', 'require'] as const;

describe('a full reload with LogBox showing', () => {
  let Features: Type<unknown>;
  let calls: string[];
  const reloadHook = () => scope['__angularNativeReload'] as () => void;
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  /** LogBox starting its surface, as React Native does when it shows. */
  const showLogBox = (rootTag: number) =>
    scope.RN$AppRegistry!.runApplication('LogBox', { rootTag });

  /** Fabric stopping a surface: React Native calls this once the surface is unregistered. */
  const stopSurface = (rootTag: number) => scope.RN$stopSurface!(rootTag);

  before(async () => {
    Features = (await compileFixture('fixtures/features.ts'))['Features'] as Type<unknown>;
  });

  beforeEach(() => {
    calls = [];
    delete scope['__angularNativeReload'];
    scope['__DEV__'] = true;
    scope.RN$stopSurface = (surfaceId) => void calls.push(`React stops ${surfaceId}`);
    scope.RN$AppRegistry = {
      runApplication: (appKey, parameters) =>
        void calls.push(`run ${appKey} on ${parameters.rootTag}`),
    };
    scope['require'] = (id: string) => {
      if (id === 'react-native') {
        return {
          DevSettings: { reload: (reason?: string) => void calls.push(`reload: ${reason}`) },
          TurboModuleRegistry: {
            get: (name: string) =>
              name === 'LogBox' ? { hide: () => void calls.push('LogBox hides') } : null,
          },
        };
      }
      throw new Error(`Cannot find module '${id}'`);
    };
  });

  afterEach(() => {
    cleanup();
    for (const key of KEYS) delete scope[key];
  });

  after(() => {
    delete scope['__angularNativeReload'];
    delete scope['__DEV__'];
  });

  const reloads = () => calls.filter((call) => call.startsWith('reload'));

  it('hides LogBox and reloads only once its surface has stopped', async () => {
    await render(Features, { os: 'android' });
    const watched = scope.RN$AppRegistry!.runApplication;
    await render(Features, { os: 'android' });
    assert.equal(scope.RN$AppRegistry!.runApplication, watched, 'wrapped once, however many mount');
    showLogBox(21);

    reloadHook()();
    await flush();
    assert.deepEqual(reloads(), [], 'not while the LogBox surface is still registered');
    assert.ok(calls.includes('LogBox hides'), 'and LogBox is asked to hide');

    stopSurface(21);
    assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    assert.ok(calls.includes('React stops 21'), 'React is still told');
  });

  it("waits the same way for Metro's own full reload", async () => {
    const refresh = {
      performFullRefresh: (reason: string) => void calls.push(`reload: ${reason}`),
    };
    scope['__ReactRefresh'] = refresh;
    await render(Features, { os: 'android' });
    showLogBox(31);

    refresh.performFullRefresh('Fast Refresh - No root boundary');
    await flush();
    assert.deepEqual(reloads(), []);

    stopSurface(31);
    assert.deepEqual(reloads(), ['reload: Fast Refresh - No root boundary']);
  });

  it('hears the stop when React installs its own RN$stopSurface as LogBox first runs', async () => {
    // React's renderer loads with LogBox's first run, and sets the global as it does, replacing
    // the one an app's mount wrapped.
    const react = (surfaceId: number) => void calls.push(`React stops ${surfaceId}`);
    scope.RN$AppRegistry!.runApplication = () => void (scope.RN$stopSurface = react);
    await render(Features, { os: 'android' });
    showLogBox(41);
    assert.notEqual(scope.RN$stopSurface, react, 'wrapped again');

    reloadHook()();
    await flush();
    assert.deepEqual(reloads(), []);
    stopSurface(41);
    assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    assert.ok(calls.includes('React stops 41'), "and React's own runs");
  });

  it('waits once the router has parked its history, too', async () => {
    let parked!: () => void;
    scope['__angularNativePark'] = () => new Promise<void>((resolve) => (parked = resolve));
    try {
      await render(Features, { os: 'android' });
      showLogBox(91);
      reloadHook()();
      parked();
      await flush();
      assert.ok(calls.includes('LogBox hides'));
      assert.deepEqual(reloads(), []);
      stopSurface(91);
      assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    } finally {
      delete scope['__angularNativePark'];
    }
  });

  it("waits again before React Native's reload, when Expo's did nothing", async (t) => {
    // Expo Go on Android: `reloadAppAsync` resolves and the app goes on running. LogBox can show
    // again in the two seconds before React Native's reload is asked for instead.
    const require = scope['require'] as (id: string) => unknown;
    scope['require'] = (id: string) =>
      id === 'expo' ? { reloadAppAsync: async () => void calls.push('expo reload') } : require(id);
    await render(Features, { os: 'android' });
    const error = console.error;
    console.error = () => {};
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      reloadHook()();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      assert.ok(calls.includes('expo reload'));
      showLogBox(101);
      t.mock.timers.tick(2000);
      assert.deepEqual(reloads(), [], 'not while LogBox has shown again');
      stopSurface(101);
      assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    } finally {
      console.error = error;
      t.mock.timers.reset();
    }
  });

  it('waits for each LogBox surface, should more than one be running', async () => {
    await render(Features, { os: 'android' });
    showLogBox(111);
    showLogBox(121);

    reloadHook()();
    await flush();
    stopSurface(111);
    assert.deepEqual(reloads(), []);
    stopSurface(121);
    assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
  });

  it('reloads at once when LogBox has hidden already, or never showed', async () => {
    await render(Features, { os: 'android' });
    showLogBox(51);
    stopSurface(51);

    reloadHook()();
    await flush();
    assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    assert.ok(!calls.includes('LogBox hides'), 'with nothing to hide');
  });

  it('reloads anyway when the surface never stops, a second later', async (t) => {
    await render(Features, { os: 'android' });
    showLogBox(61);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      reloadHook()();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      t.mock.timers.tick(999);
      assert.deepEqual(reloads(), []);
      t.mock.timers.tick(1);
      assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    } finally {
      t.mock.timers.reset();
      stopSurface(61);
    }
    assert.equal(reloads().length, 1, 'and once, when the stop comes after all');
  });

  it("leaves another app's surface alone: only LogBox's is waited for", async () => {
    await render(Features, { os: 'android' });
    scope.RN$AppRegistry!.runApplication('main', { rootTag: 71 });

    reloadHook()();
    await flush();
    assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    stopSurface(71);
  });

  it('does not wait on iOS, whose host is not the one that drops the stop', async () => {
    const run = scope.RN$AppRegistry!.runApplication;
    await render(Features, { os: 'ios' });
    assert.equal(scope.RN$AppRegistry!.runApplication, run, 'nor follow LogBox there');
    showLogBox(81);

    reloadHook()();
    await flush();
    assert.deepEqual(reloads(), ['reload: angular-native: more than a template changed']);
    assert.ok(!calls.includes('LogBox hides'));
    stopSurface(81);
  });
});
