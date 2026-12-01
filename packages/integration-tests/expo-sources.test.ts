/**
 * The default factories behind `@ng-native/expo`'s `SOURCE` tokens.
 *
 * Same argument as `device-sources.test.ts`: every test of these services provides a fake source,
 * so the services are covered and the translation between Expo's API and this one is not. That
 * translation is where the silent failures live. Expo reports orientation and battery state as
 * *numbers*, and this maps them onto names through a table built from the module's own enum - one
 * wrong key there and a charging phone reports `unknown` forever, with nothing to say so.
 *
 * `optional()` reaches its module through a bare `require`, which in an ES module resolves to a
 * global if there is one. Defining that global is the same seam Metro gives it on a device, and
 * needs no hook in the production code.
 *
 * What is here is the services whose translation is worth pinning, plus the ones whose factory a
 * class-level fake can never reach at all: a service that takes its source through `inject()` never
 * runs its own default, only whatever a test provides in its place. The rest follow the same shape,
 * and a test per Expo module would be a test of Expo.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Battery } from '@ng-native/expo/battery';
import { Clipboard } from '@ng-native/expo/clipboard';
import { FileSystem, type NativeFile } from '@ng-native/expo/file-system';
import { Foldable } from '@ng-native/expo/foldable';
import { LanguageModel } from '@ng-native/expo/language-model';
import { Network } from '@ng-native/expo/network';
import { AppleSignIn } from '@ng-native/expo/apple-sign-in';
import { Notifications } from '@ng-native/expo/notifications';
import { Calendar } from '@ng-native/expo/calendar';
import { MediaLibrary } from '@ng-native/expo/media-library';
import { ImageEditor } from '@ng-native/expo/image-editor';
import { ScreenCapture } from '@ng-native/expo/screen-capture';
import { BackgroundTask } from '@ng-native/expo/background-task';
import { Crypto } from '@ng-native/expo/crypto';
import { DocumentPicker } from '@ng-native/expo/document-picker';
import { Tracking } from '@ng-native/expo/tracking';
import { StoreReview } from '@ng-native/expo/store-review';
import { DeviceOrientation } from '@ng-native/expo/orientation';
import { Locale } from '@ng-native/expo/locale';
import { SecureStorage } from '@ng-native/expo/secure-store';
import { Storage } from '@ng-native/expo/async-storage';
import { Updates } from '@ng-native/expo/updates';
import { Brightness, type NativeBrightness } from '@ng-native/expo/brightness';
import { Camera, cameraPermission, microphonePermission } from '@ng-native/expo/camera';
import { DomComponent } from '@ng-native/expo/dom-component';
import { Haptics } from '@ng-native/expo/haptics';
import { MapView } from '@ng-native/expo/map-view';
import { SearchField } from '@ng-native/expo/search-field';
import { ExpoLivePhoto, ExpoVideo, UiBottomSheet } from '@ng-native/expo';
import { recordingPermission } from '@ng-native/expo/audio';
import { nativePlatform, registerPlatformComponents } from '@ng-native/fabric';
import type { InjectionToken } from '@angular/core';
import { inAppWith } from './injected.ts';

/** Modules by specifier, for one call. Anything not listed throws, which reads as "not installed". */
function withModules<T>(modules: Record<string, unknown>, run: () => T): T {
  const host = globalThis as Record<string, unknown>;
  host['require'] = (id: string) => {
    if (id in modules) return modules[id];
    throw new Error(`Cannot find module '${id}'`);
  };
  try {
    return run();
  } finally {
    delete host['require'];
  }
}

/**
 * The token's own default factory, run directly.
 *
 * That factory is the whole subject here, and every other route to it goes around it: `inject()`
 * needs a root injector, and every existing test of these services provides a fake source in its
 * place. Angular stores it on `ɵprov`, which is internal - acceptable in a test whose entire point
 * is the thing behind the token, and it fails loudly rather than silently if Angular moves it.
 */
function defaultSource<T>(token: InjectionToken<T>): T {
  const provider = (token as unknown as { ɵprov?: { factory(): T } }).ɵprov;
  assert.ok(provider?.factory, 'the token still carries its default factory');
  return provider.factory();
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>)['require'];
});

describe('an Expo service with the module missing', () => {
  /*
   * The ordinary case for this package: the modules are optional peer dependencies, so an app that
   * never installed `expo-battery` still imports `Battery` through the barrel. Going inert is the
   * contract - throwing here would break an import rather than a feature.
   */
  it('goes inert rather than throwing', () => {
    assert.deepEqual(
      withModules({}, () => defaultSource(Battery.SOURCE)),
      {
        level: null,
        state: null,
        saving: null,
      },
    );
  });
});

describe('the battery source', () => {
  const expoBattery = () => ({
    BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3, NOT_CHARGING: 4 },
    getBatteryLevelAsync: () => Promise.resolve(0.42),
    getBatteryStateAsync: () => Promise.resolve(state),
    isLowPowerModeEnabledAsync: () => Promise.resolve(true),
    addBatteryLevelListener: (handler: (e: { batteryLevel: number }) => void) => {
      listeners.level = handler;
      return { remove: () => (removed += 1) };
    },
    addBatteryStateListener: (handler: (e: { batteryState: number }) => void) => {
      listeners.state = handler;
      return { remove: () => (removed += 1) };
    },
    addLowPowerModeListener: (handler: (e: { lowPowerMode: boolean }) => void) => {
      listeners.saving = handler;
      return { remove: () => (removed += 1) };
    },
  });
  let state = 2;
  let removed = 0;
  let listeners: Record<string, ((event: never) => void) | undefined> = {};

  afterEach(() => {
    state = 2;
    removed = 0;
    listeners = {};
  });

  const build = () =>
    withModules({ 'expo-battery': expoBattery() }, () =>
      defaultSource(Battery.SOURCE),
    ) as unknown as {
      level: { current(): Promise<number>; subscribe(fn: (v: number) => void): () => void };
      state: { current(): Promise<string>; subscribe(fn: (v: string) => void): () => void };
      saving: { current(): Promise<boolean> };
    };

  it('reads the level, the state and low power mode', async () => {
    const source = build();
    assert.equal(await source.level.current(), 0.42);
    assert.equal(await source.state.current(), 'charging');
    assert.equal(await source.saving.current(), true);
  });

  it("calls Android's NOT_CHARGING full, because the battery is not going down", async () => {
    /*
     * `NOT_CHARGING` is plugged in and holding, and it exists only on Android. Left out of the
     * table it would fall through to `unknown`, so the same phone would report a different state
     * on each platform for the same physical situation.
     */
    state = 4;
    assert.equal(await build().state.current(), 'full');
  });

  it('reports a state Expo does not have as unknown rather than undefined', async () => {
    // The table is keyed by Expo's own enum, so an unlisted number is a version of Expo this was
    // not written against. `unknown` is a value the rest of the app already handles.
    state = 99;
    assert.equal(await build().state.current(), 'unknown');
  });

  it('unwraps each listener payload to the value the service wants', () => {
    const source = build();
    const levels: number[] = [];
    const states: string[] = [];
    const stopLevel = source.level.subscribe((v) => levels.push(v));
    const stopState = source.state.subscribe((v) => states.push(v));

    (listeners['level'] as (e: { batteryLevel: number }) => void)({ batteryLevel: 0.1 });
    (listeners['state'] as (e: { batteryState: number }) => void)({ batteryState: 1 });
    (listeners['state'] as (e: { batteryState: number }) => void)({ batteryState: 99 });

    assert.deepEqual(levels, [0.1]);
    assert.deepEqual(states, ['unplugged', 'unknown']);

    stopLevel();
    stopState();
    assert.equal(removed, 2, 'each subscription is given back');
  });
});

describe('the orientation source', () => {
  const expoOrientation = () => ({
    Orientation: {
      UNKNOWN: 0,
      PORTRAIT_UP: 1,
      PORTRAIT_DOWN: 2,
      LANDSCAPE_LEFT: 3,
      LANDSCAPE_RIGHT: 4,
    },
    OrientationLock: { DEFAULT: 0, ALL: 1, PORTRAIT: 2, LANDSCAPE: 3 },
    getOrientationAsync: () => Promise.resolve(reported),
    addOrientationChangeListener: (
      handler: (e: { orientationInfo: { orientation: number } }) => void,
    ) => {
      listener = handler;
      return { remove: () => (removed = true) };
    },
    lockAsync: (lock: number) => {
      locks.push(lock);
      return Promise.resolve();
    },
    unlockAsync: () => {
      locks.push('unlock');
      return Promise.resolve();
    },
  });
  let reported = 1;
  let removed = false;
  let locks: unknown[] = [];
  let listener: ((event: { orientationInfo: { orientation: number } }) => void) | null = null;

  afterEach(() => {
    reported = 1;
    removed = false;
    locks = [];
    listener = null;
  });

  const build = () =>
    withModules({ 'expo-screen-orientation': expoOrientation() }, () =>
      defaultSource(DeviceOrientation.SOURCE),
    ) as unknown as {
      reported: { current(): Promise<string>; subscribe(fn: (v: string) => void): () => void };
      lock(lock: string): Promise<void>;
      unlock(): Promise<void>;
    };

  it('names each of Expo numbered orientations', async () => {
    for (const [number, name] of [
      [0, 'unknown'],
      [1, 'portrait'],
      [2, 'portrait-upside-down'],
      [3, 'landscape-left'],
      [4, 'landscape-right'],
      [99, 'unknown'],
    ] as const) {
      reported = number;
      assert.equal(await build().reported.current(), name, `orientation ${number}`);
    }
  });

  it('translates a lock name into the enum member Expo expects', async () => {
    const source = build();
    await source.lock('portrait');
    await source.lock('landscape');
    await source.unlock();
    // Names rather than numbers at the call site, because a number here is meaningless and a wrong
    // one locks the app to the wrong axis without complaining.
    assert.deepEqual(locks, [2, 3, 'unlock']);
  });

  it('unwraps the change event, which nests the orientation two deep', () => {
    const source = build();
    const seen: string[] = [];
    const stop = source.reported.subscribe((v) => seen.push(v));
    listener!({ orientationInfo: { orientation: 4 } });
    assert.deepEqual(seen, ['landscape-right']);
    stop();
    assert.equal(removed, true);
  });
});

describe('the locale source', () => {
  it('re-reads when the app comes back to the front, and only then', () => {
    let emit: (state: string) => void = () => {};
    let removed = false;
    const modules = {
      'expo-localization': {
        getLocales: () => [{ languageTag: 'en-GB' }],
        getCalendars: () => [{ calendar: 'gregory' }],
      },
      'react-native': {
        AppState: {
          addEventListener: (_event: string, handler: typeof emit) => {
            emit = handler;
            return { remove: () => (removed = true) };
          },
        },
      },
    };

    const source = withModules(modules, () => defaultSource(Locale.SOURCE)) as unknown as {
      locales(): unknown;
      calendars(): unknown;
      onChange(fn: () => void): () => void;
    };

    assert.deepEqual(source.locales(), [{ languageTag: 'en-GB' }]);
    assert.deepEqual(source.calendars(), [{ calendar: 'gregory' }]);

    let changes = 0;
    const stop = source.onChange(() => (changes += 1));
    /*
     * Changing a language means going to Settings and coming back, so `active` is the only state
     * worth re-reading on. Firing on every transition would re-read on the way out as well, which
     * is a read of the old answer.
     */
    emit('background');
    emit('inactive');
    assert.equal(changes, 0);
    emit('active');
    assert.equal(changes, 1);

    stop();
    assert.equal(removed, true);
  });

  it('survives having localization but no react-native to listen through', () => {
    // The web build imports this package; `expo-localization` may resolve there while React Native
    // does not. A source that threw would take the import down.
    const source = withModules(
      { 'expo-localization': { getLocales: () => [], getCalendars: () => [] } },
      () => defaultSource(Locale.SOURCE),
    ) as unknown as { onChange(fn: () => void): () => void };
    assert.doesNotThrow(() => source.onChange(() => {})());
  });

  it('is null with no localization module at all', () => {
    assert.equal(
      withModules({}, () => defaultSource(Locale.SOURCE)),
      null,
    );
  });
});

describe('the storage sources', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('binds to @react-native-async-storage/async-storage, translating get, set and remove', async () => {
    const calls: string[] = [];
    const data: Record<string, string> = { theme: '"dark"' };
    const asyncStorage = {
      default: {
        getItem: async (key: string) => (calls.push(`get:${key}`), data[key] ?? null),
        setItem: async (key: string, value: string) => (
          calls.push(`set:${key}`),
          void (data[key] = value)
        ),
        removeItem: async (key: string) => (calls.push(`remove:${key}`), void delete data[key]),
      },
    };

    const store = withModules({ '@react-native-async-storage/async-storage': asyncStorage }, () =>
      defaultSource(Storage),
    );

    const theme = store.signal('theme', 'light');
    await settle();
    assert.equal(theme(), 'dark', 'read in through the module getItem faked above');

    theme.set('system');
    await settle();
    assert.equal(data['theme'], '"system"');
    assert.deepEqual(calls, ['get:theme', 'set:theme']);
  });

  it('is inert with no AsyncStorage installed, rather than throwing at startup', async () => {
    const store = withModules({}, () => defaultSource(Storage));
    const theme = store.signal('theme', 'light');
    await settle();
    assert.equal(theme(), 'light');
  });

  it('binds to expo-secure-store, and reads synchronously where the keychain can answer at once', () => {
    // SecureStore can answer without waiting; AsyncStorage cannot. A token bound through this
    // source should never flash its default while a real read is still in flight elsewhere.
    const data: Record<string, string> = { token: '"abc"' };
    const secureStore = {
      getItemAsync: async (key: string) => data[key] ?? null,
      setItemAsync: async (key: string, value: string) => void (data[key] = value),
      deleteItemAsync: async (key: string) => void delete data[key],
      getItem: (key: string) => data[key] ?? null,
    };

    const store = withModules({ 'expo-secure-store': secureStore }, () =>
      defaultSource(SecureStorage),
    );
    assert.equal(store.signal('token', '')(), 'abc');
  });

  it('is inert with no expo-secure-store installed', () => {
    const store = withModules({}, () => defaultSource(SecureStorage));
    assert.equal(store.signal('token', '')(), '');
  });
});

describe('the expo-hinge source', () => {
  function expoHingeModule() {
    const added: { event: string; remove: () => void }[] = [];
    const module = {
      isAvailable: true,
      getHinge: () => ({ angle: 120, status: 'partiallyOpen' }),
      addListener(event: string, listener: (event: unknown) => void) {
        listener({ hinge: null });
        const subscription = { event, remove: () => added.splice(added.indexOf(subscription), 1) };
        added.push(subscription);
        return subscription;
      },
    };
    const core = {
      requireOptionalNativeModule: (name: string) => (name === 'ExpoHinge' ? module : null),
    };
    return { core, added };
  }

  it("reads expo-hinge's native module, without loading expo-hinge itself", () => {
    const { core, added } = expoHingeModule();
    const hinge = withModules({ expo: core }, () => defaultSource(Foldable.HINGE));
    assert.deepEqual(hinge?.getHinge(), { angle: 120, status: 'partiallyOpen' });
    const events: unknown[] = [];
    const subscription = hinge?.addHingeListener((event) => events.push(event));
    assert.deepEqual(events, [{ hinge: null }]);
    assert.deepEqual(
      added.map(({ event }) => event),
      ['hingeChange'],
    );
    subscription?.remove();
    assert.equal(added.length, 0);
  });

  it('is null where the app has no expo-hinge, so expo-foldables answers', () => {
    const core = { requireOptionalNativeModule: () => null };
    assert.equal(
      withModules({ expo: core }, () => defaultSource(Foldable.HINGE)),
      null,
    );
    assert.equal(
      withModules({}, () => defaultSource(Foldable.HINGE)),
      null,
    );
  });

  it('answers no hinge from a module that lacks a method, rather than throwing', () => {
    const core = { requireOptionalNativeModule: () => ({}) };
    const hinge = withModules({ expo: core }, () => defaultSource(Foldable.HINGE));
    assert.equal(hinge?.getHinge(), null);
    assert.doesNotThrow(() => hinge?.addHingeListener(() => {}).remove());
  });
});

describe('the Sign in with Apple source', () => {
  it('is expo-apple-authentication itself', () => {
    const expoAppleAuthentication = { isAvailableAsync: async () => true };
    assert.equal(
      withModules({ 'expo-apple-authentication': expoAppleAuthentication }, () =>
        defaultSource(AppleSignIn.SOURCE),
      ),
      expoAppleAuthentication,
    );
  });

  it('is inert with no expo-apple-authentication installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(AppleSignIn.SOURCE)),
      null,
    );
  });
});

describe('the notifications source', () => {
  it('is expo-notifications itself, whose functions the service calls by their own names', () => {
    const expoNotifications = { scheduleNotificationAsync: async () => 'id' };
    assert.equal(
      withModules({ 'expo-notifications': expoNotifications }, () =>
        defaultSource(Notifications.SOURCE),
      ),
      expoNotifications,
    );
  });

  it('is inert with no expo-notifications installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(Notifications.SOURCE)),
      null,
    );
  });
});

describe('the store review source', () => {
  it('is expo-store-review itself, whose functions the service calls by their own names', () => {
    const expoStoreReview = { requestReview: async () => {} };
    assert.equal(
      withModules({ 'expo-store-review': expoStoreReview }, () =>
        defaultSource(StoreReview.SOURCE),
      ),
      expoStoreReview,
    );
  });

  it('is inert with no expo-store-review installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(StoreReview.SOURCE)),
      null,
    );
  });
});

describe('the tracking source', () => {
  it('is expo-tracking-transparency itself, whose functions the service calls by their own names', () => {
    const expoTracking = { getAdvertisingId: () => null };
    assert.equal(
      withModules({ 'expo-tracking-transparency': expoTracking }, () =>
        defaultSource(Tracking.SOURCE),
      ),
      expoTracking,
    );
  });

  it('is inert with no expo-tracking-transparency installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(Tracking.SOURCE)),
      null,
    );
  });
});

describe('the document picker source', () => {
  it("calls expo-document-picker's getDocumentAsync with the options it is given", async () => {
    const asked: unknown[] = [];
    const expoDocumentPicker = {
      getDocumentAsync: async (options: unknown) => (asked.push(options), { canceled: true }),
    };
    const source = withModules({ 'expo-document-picker': expoDocumentPicker }, () =>
      defaultSource(DocumentPicker.SOURCE),
    )!;
    assert.deepEqual(await source.getDocumentAsync({ type: 'text/csv' }), { canceled: true });
    assert.deepEqual(asked, [{ type: 'text/csv' }]);
  });

  it("adds expo-file-system's folder picker beside expo-document-picker's", async () => {
    const folder = { uri: 'file:///picked/' };
    const modules = {
      'expo-document-picker': {
        getDocumentAsync: async () => ({ canceled: true, assets: null }),
      },
      'expo-file-system': { Directory: { pickDirectoryAsync: async () => folder } },
    };
    const source = withModules(modules, () => defaultSource(DocumentPicker.SOURCE))!;
    assert.deepEqual(await source.getDocumentAsync(), { canceled: true, assets: null });
    // Loaded as a folder is asked for, not as the source is made.
    assert.equal(await withModules(modules, () => source.pickDirectoryAsync!()), folder);
  });

  it('answers no folder without expo-file-system', async () => {
    const modules = {
      'expo-document-picker': {
        getDocumentAsync: async () => ({ canceled: true, assets: null }),
      },
    };
    const source = withModules(modules, () => defaultSource(DocumentPicker.SOURCE))!;
    assert.equal(await withModules(modules, () => source.pickDirectoryAsync!()), null);
  });

  it('is inert with no expo-document-picker installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(DocumentPicker.SOURCE)),
      null,
    );
  });
});

describe('the crypto source', () => {
  it('is expo-crypto itself, whose functions the service calls by their own names', () => {
    const expoCrypto = { randomUUID: () => 'id' };
    assert.equal(
      withModules({ 'expo-crypto': expoCrypto }, () => defaultSource(Crypto.SOURCE)),
      expoCrypto,
    );
  });

  it('is null with no expo-crypto installed, which the service refuses to answer without', () => {
    assert.equal(
      withModules({}, () => defaultSource(Crypto.SOURCE)),
      null,
    );
  });
});

describe('the background task source', () => {
  it('is expo-background-task itself, whose functions the service calls by their own names', () => {
    const expoBackgroundTask = { registerTaskAsync: async () => {} };
    assert.equal(
      withModules({ 'expo-background-task': expoBackgroundTask }, () =>
        defaultSource(BackgroundTask.SOURCE),
      ),
      expoBackgroundTask,
    );
  });

  it('is inert with no expo-background-task installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(BackgroundTask.SOURCE)),
      null,
    );
  });
});

describe('the screen capture source', () => {
  it("calls expo-screen-capture's own functions, and is one source for every app", () => {
    const expoScreenCapture = { addScreenshotListener: () => ({ remove() {} }) };
    const [first, second] = withModules({ 'expo-screen-capture': expoScreenCapture }, () => [
      defaultSource(ScreenCapture.SOURCE),
      defaultSource(ScreenCapture.SOURCE),
    ]);
    assert.equal(first?.addScreenshotListener, expoScreenCapture.addScreenshotListener);
    assert.equal(first, second);
  });

  it('is inert with no expo-screen-capture installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(ScreenCapture.SOURCE)),
      null,
    );
  });

  it('leaves an app given the module itself as its source a window of its own', async () => {
    const prevented: boolean[] = [];
    const expoScreenCapture = {
      addScreenshotListener: () => ({ remove() {} }),
      preventScreenCaptureAsync: async () => void prevented.push(true),
      allowScreenCaptureAsync: async () => void prevented.push(false),
    };
    // The default source, kept for this module.
    withModules({ 'expo-screen-capture': expoScreenCapture }, () =>
      defaultSource(ScreenCapture.SOURCE),
    );
    const app = inAppWith(
      ScreenCapture.SOURCE,
      expoScreenCapture as never,
      () => new ScreenCapture(),
    );
    try {
      await app.service.prevent();
      await app.service.allow();
    } finally {
      app.destroy();
    }
    assert.deepEqual(prevented, [true, false]);
  });
});

describe('the image editor source', () => {
  it('is expo-image-manipulator itself, whose functions the service calls by their own names', () => {
    const expoImageManipulator = { ImageManipulator: { manipulate: () => ({}) } };
    assert.equal(
      withModules({ 'expo-image-manipulator': expoImageManipulator }, () =>
        defaultSource(ImageEditor.SOURCE),
      ),
      expoImageManipulator,
    );
  });

  it('is inert with no expo-image-manipulator installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(ImageEditor.SOURCE)),
      null,
    );
  });
});

describe('the calendar source', () => {
  it('is expo-calendar itself, whose functions and classes the service calls by their own names', () => {
    const expoCalendar = { getCalendars: async () => [] };
    assert.equal(
      withModules({ 'expo-calendar': expoCalendar }, () => defaultSource(Calendar.SOURCE)),
      expoCalendar,
    );
  });

  it('is inert with no expo-calendar installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(Calendar.SOURCE)),
      null,
    );
  });
});

describe('the camera and recording permissions', () => {
  const ios = { Platform: { OS: 'ios' } };
  const answer = (status: string) => async () => ({
    status,
    granted: status === 'granted',
    canAskAgain: true,
  });

  it("are expo-camera's own functions on its native module, and expo-audio's", async () => {
    const expoCamera = {
      getCameraPermissionsAsync: answer('granted'),
      requestCameraPermissionsAsync: answer('granted'),
      getMicrophonePermissionsAsync: answer('undetermined'),
      requestMicrophonePermissionsAsync: answer('denied'),
    };
    const core = {
      requireOptionalNativeModule: (name: string) => (name === 'ExpoCamera' ? expoCamera : {}),
    };
    const expoAudio = {
      getRecordingPermissionsAsync: answer('denied'),
      requestRecordingPermissionsAsync: answer('granted'),
    };
    const [camera, microphone, recording] = withModules(
      { 'react-native': ios, expo: core, 'expo-audio': expoAudio },
      () => [cameraPermission(), microphonePermission(), recordingPermission()],
    );
    assert.equal(await camera.check(), true);
    assert.equal(await microphone.check(), false);
    assert.equal(microphone.status(), 'undetermined');
    assert.equal(await microphone.request(), false);
    assert.equal(microphone.status(), 'denied');
    assert.equal(await recording.check(), false);
    assert.equal(await recording.request(), true);
  });

  it('answer denied, never to be asked again, with neither module and no platform', async () => {
    const [camera, microphone, recording] = withModules({}, () => [
      cameraPermission(),
      microphonePermission(),
      recordingPermission(),
    ]);
    for (const permission of [camera, microphone, recording]) {
      assert.equal(await permission.ensure(), false);
      assert.equal(permission.status(), 'denied');
      assert.equal(permission.blocked(), true);
    }
  });
});

describe('the media library source', () => {
  it('is expo-media-library itself, whose functions the service calls by their own names', () => {
    const expoMediaLibrary = { getPermissionsAsync: async () => ({ granted: true }) };
    assert.equal(
      withModules({ 'expo-media-library': expoMediaLibrary }, () =>
        defaultSource(MediaLibrary.SOURCE),
      ),
      expoMediaLibrary,
    );
  });

  it('is inert with no expo-media-library installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(MediaLibrary.SOURCE)),
      null,
    );
  });
});

describe('the file system source', () => {
  it('names a file through Paths and File, the classes expo-file-system actually publishes', () => {
    const created: { directory: unknown; name: string }[] = [];
    class FakeFile {
      readonly directory: unknown;
      readonly name: string;
      constructor(directory: unknown, name: string) {
        this.directory = directory;
        this.name = name;
        created.push({ directory, name });
      }
    }
    const directory = (kind: string) => ({
      kind,
      uri: `file:///${kind}/`,
      createFile: () => ({}) as NativeFile,
    });
    const cache = directory('cache');
    const document = directory('documents');
    const expoFileSystem = {
      Paths: {
        get cache() {
          return cache;
        },
        get document() {
          return document;
        },
      },
      File: FakeFile,
      Directory: { pickDirectoryAsync: () => Promise.resolve(document) },
    };

    const files = withModules({ 'expo-file-system': expoFileSystem }, () =>
      defaultSource(FileSystem.SOURCE),
    )!;

    assert.equal(files.cacheDirectory, cache);
    assert.equal(files.documentDirectory, document);

    const file = files.file(cache, 'a.txt');
    assert.deepEqual(created, [{ directory: cache, name: 'a.txt' }]);
    assert.ok(file instanceof FakeFile);
    return files.pickDirectoryAsync!().then((picked) => assert.equal(picked, document));
  });

  /**
   * expo-file-system as it behaves on a device: a folder's uri ends in a slash, `list()` answers in
   * the OS's order, Android's `list()` answers nothing for a folder or file that is not one, a folder's
   * `info().size` adds up what is in it, and Android's `Paths.info` throws on a space in a uri.
   */
  function deviceFiles(tree: Record<string, 'file' | 'folder'>) {
    const key = (uri: string) => uri.replace(/\/$/, '');
    const kind = (uri: string) => tree[key(uri)];
    const asked: string[] = [];
    const made: string[] = [];
    const watched: string[] = [];
    let removed = 0;
    let emit: (event: unknown) => void = () => {};
    class Entry {
      readonly uri: string;
      constructor(uri: string) {
        this.uri = uri;
        made.push(uri);
      }
      get name() {
        return decodeURIComponent(key(this.uri).split('/').at(-1)!);
      }
      watch = (listener: (event: unknown) => void) => {
        watched.push(this.uri);
        emit = listener;
        return { remove: () => removed++ };
      };
    }
    class FakeDirectory extends Entry {
      constructor(uri: string) {
        super(uri.endsWith('/') ? uri : `${uri}/`);
      }
      list = () =>
        Object.keys(tree)
          .filter((uri) => uri.slice(0, uri.lastIndexOf('/')) === key(this.uri))
          .map((uri) => (tree[uri] === 'folder' ? new FakeDirectory(uri) : new FakeFile(uri)));
      info = () =>
        kind(this.uri) === 'folder'
          ? { exists: true, size: 10, modificationTime: 5 }
          : { exists: false };
    }
    class FakeFile extends Entry {
      info = () => ({ exists: true, size: 3, modificationTime: 7, creationTime: 6 });
    }
    const expoFileSystem = {
      Paths: {
        cache: { uri: 'file:///cache/' },
        document: { uri: 'file:///docs/' },
        info: (uri: string) => {
          if (uri.includes(' ')) throw new Error(`Illegal character in path: ${uri}`);
          asked.push(uri);
          const found = kind(uri);
          return { exists: found !== undefined, isDirectory: found ? found === 'folder' : null };
        },
      },
      File: FakeFile,
      Directory: FakeDirectory,
    };
    const files = withModules({ 'expo-file-system': expoFileSystem }, () =>
      defaultSource(FileSystem.SOURCE),
    )!;
    return {
      files,
      asked,
      made,
      watched,
      removed: () => removed,
      emit: (event: unknown) => emit(event),
      entry: (uri: string) => (kind(uri) === 'folder' ? new FakeDirectory(uri) : new FakeFile(uri)),
    };
  }

  const tree = {
    'file:///docs': 'folder',
    'file:///docs/b.txt': 'file',
    'file:///docs/a%20b.txt': 'file',
    'file:///docs/Zed': 'folder',
    'file:///docs/Zed/inner.txt': 'file',
  } as const;

  it("lists a folder by name, as the desktop host does, with a folder's uri unslashed", async () => {
    const { files } = deviceFiles(tree);
    const listing = [
      { name: 'Zed', uri: 'file:///docs/Zed', directory: true },
      { name: 'a b.txt', uri: 'file:///docs/a%20b.txt', directory: false },
      { name: 'b.txt', uri: 'file:///docs/b.txt', directory: false },
    ];
    assert.deepEqual(await files.readdir!('file:///docs/'), listing);
    assert.deepEqual(await files.readdir!('file:///docs'), listing);
    assert.deepEqual(await files.readdir!('file:///docs/Zed'), [
      { name: 'inner.txt', uri: 'file:///docs/Zed/inner.txt', directory: false },
    ]);
  });

  it('lists an empty folder, and rejects one that is not there or a file, as iOS and the desktop host do', async () => {
    const { files } = deviceFiles({ ...tree, 'file:///empty': 'folder' });
    assert.deepEqual(await files.readdir!('file:///empty/'), []);
    await assert.rejects(
      async () => files.readdir!('file:///docs/gone/'),
      /^Error: Not a folder: file:\/\/\/docs\/gone\/$/,
    );
    await assert.rejects(async () => files.readdir!('file:///docs/b.txt'), /Not a folder/);
  });

  it('describes a file, and a folder with no size of its own, as the desktop host does', async () => {
    const { files } = deviceFiles(tree);
    assert.deepEqual(await files.stat!('file:///docs/b.txt'), {
      uri: 'file:///docs/b.txt',
      directory: false,
      size: 3,
      modified: 7,
      created: 6,
    });
    assert.deepEqual(await files.stat!('file:///docs/Zed/'), {
      uri: 'file:///docs/Zed/',
      directory: true,
      size: 0,
      modified: 5,
      created: null,
    });
    assert.equal(await files.stat!('file:///docs/gone.txt'), null);
  });

  it('reaches a path written with a space, which Android will not parse, and answers it as given', async () => {
    const { files, asked } = deviceFiles(tree);
    assert.equal((await files.stat!('file:///docs/a b.txt'))?.uri, 'file:///docs/a b.txt');
    assert.equal((await files.stat!('file:///docs/a%20b.txt'))?.size, 3);
    assert.deepEqual(asked, ['file:///docs/a%20b.txt', 'file:///docs/a%20b.txt']);
  });

  it('makes the entry it describes or watches from the escaped uri, keeping a trailing space', async () => {
    const { files, made, watched } = deviceFiles({ ...tree, 'file:///docs/note%20': 'file' });
    assert.equal((await files.stat!('file:///docs/note '))?.uri, 'file:///docs/note ');
    files.watch!('file:///docs/note ', () => {});
    assert.deepEqual(made, ['file:///docs/note%20', 'file:///docs/note%20']);
    assert.deepEqual(watched, ['file:///docs/note%20']);
  });

  it("watches through expo-file-system, a folder's uri unslashed in what it reports", () => {
    const fake = deviceFiles(tree);
    const changes: unknown[] = [];
    const stop = fake.files.watch!('file:///docs', (change) => changes.push(change));
    fake.emit({ type: 'created', target: fake.entry('file:///docs/b.txt') });
    fake.emit({ type: 'modified', target: fake.entry('file:///docs/Zed') });
    fake.emit({
      type: 'renamed',
      target: fake.entry('file:///docs/Zed'),
      newTarget: fake.entry('file:///docs/Zed'),
    });
    stop();
    assert.deepEqual(changes, [
      { type: 'created', uri: 'file:///docs/b.txt' },
      { type: 'modified', uri: 'file:///docs/Zed' },
      { type: 'renamed', uri: 'file:///docs/Zed', newUri: 'file:///docs/Zed' },
    ]);
    assert.deepEqual([fake.watched, fake.removed()], [['file:///docs/'], 1]);
    assert.doesNotThrow(() => fake.files.watch!('file:///docs/gone', () => {})());
  });

  it('is inert with no expo-file-system installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(FileSystem.SOURCE)),
      null,
    );
  });
});

describe('the network source', () => {
  it('translates the state and the connection-type table from expo-network', async () => {
    let listener: ((event: unknown) => void) | null = null;
    let removed = false;
    const expoNetwork = {
      getNetworkStateAsync: async () => ({
        isConnected: true,
        type: 'WIFI',
        isInternetReachable: false,
      }),
      addNetworkStateListener: (fn: (e: unknown) => void) => (
        (listener = fn),
        { remove: () => (removed = true) }
      ),
    };

    const source = withModules({ 'expo-network': expoNetwork }, () =>
      defaultSource(Network.SOURCE),
    )!;

    assert.deepEqual(await source.current(), { connected: true, type: 'wifi', reachable: false });

    const seen: unknown[] = [];
    const stop = source.subscribe((status) => seen.push(status));
    listener!({ isConnected: false, type: 'NONE' });
    assert.deepEqual(seen, [{ connected: false, type: 'none', reachable: null }]);

    stop();
    assert.equal(removed, true);
  });

  it('reports a connection type Expo does not have as unknown rather than undefined', async () => {
    const source = withModules(
      {
        'expo-network': {
          getNetworkStateAsync: async () => ({ isConnected: true, type: 'SOMETHING_NEW' }),
          addNetworkStateListener: () => ({ remove: () => {} }),
        },
      },
      () => defaultSource(Network.SOURCE),
    )!;
    assert.equal((await source.current()).type, 'unknown');
  });

  it('is inert with no expo-network installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(Network.SOURCE)),
      null,
    );
  });
});

describe('the clipboard source', () => {
  it("binds to expo-clipboard's own JavaScript, which is why haptics does not need this shape", async () => {
    const written: string[] = [];
    let listener: (() => void) | null = null;
    const expoClipboard = {
      getStringAsync: async () => 'hello',
      setStringAsync: async (text: string) => (written.push(text), true),
      addClipboardListener: (fn: () => void) => ((listener = fn), { remove: () => {} }),
    };

    const native = withModules({ 'expo-clipboard': expoClipboard }, () =>
      defaultSource(Clipboard.SOURCE),
    )!;

    assert.equal(await native.getStringAsync(), 'hello');
    await native.setStringAsync('copied');
    assert.deepEqual(written, ['copied']);

    let notified = false;
    native.addClipboardListener(() => (notified = true));
    listener!();
    assert.equal(notified, true);
  });

  it('is inert with no expo-clipboard installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(Clipboard.SOURCE)),
      null,
    );
  });
});

describe('the updates source', () => {
  it('translates checking, fetching and reloading through expo-updates', async () => {
    const reloads: number[] = [];
    const expoUpdates = {
      isEnabled: true,
      checkForUpdateAsync: async () => ({ isAvailable: true }),
      fetchUpdateAsync: async () => ({ isNew: true }),
      reloadAsync: async () => void reloads.push(1),
    };

    const native = withModules({ 'expo-updates': expoUpdates }, () =>
      defaultSource(Updates.SOURCE),
    )!;

    assert.equal(native.enabled, true);
    assert.deepEqual(await native.check(), { isAvailable: true });
    assert.deepEqual(await native.fetch(), { isNew: true });
    await native.reload();
    assert.deepEqual(reloads, [1]);
  });

  describe('the store page, as the whole-app updater on iOS and Android', () => {
    function onPhone(os: string, storeUrl: string | null, withStoreReview = true) {
      const opened: string[] = [];
      const modules: Record<string, unknown> = {
        'react-native': {
          Platform: { OS: os },
          Linking: { openURL: async (url: string) => void opened.push(url) },
        },
        'expo-updates': {
          isEnabled: true,
          checkForUpdateAsync: async () => ({ isAvailable: false }),
          fetchUpdateAsync: async () => ({ isNew: false }),
          reloadAsync: async () => {},
        },
      };
      if (withStoreReview) modules['expo-store-review'] = { storeUrl: () => storeUrl };
      // Left installed for the check, which runs after the source is made; afterEach removes it.
      (globalThis as Record<string, unknown>)['require'] = (id: string) => {
        if (id in modules) return modules[id];
        throw new Error(`Cannot find module '${id}'`);
      };
      const native = defaultSource(Updates.SOURCE)!;
      return { native, opened };
    }

    for (const os of ['ios', 'android']) {
      it(`opens the app's store page on ${os} and resolves true`, async () => {
        const { native, opened } = onPhone(os, 'https://store.example/app');
        assert.equal(await native.appUpdater?.check(), true);
        assert.deepEqual(opened, ['https://store.example/app']);
      });
    }

    it('resolves false and opens nothing with no store URL in the app config', async () => {
      const { native, opened } = onPhone('ios', null);
      assert.equal(await native.appUpdater?.check(), false);
      assert.deepEqual(opened, []);
    });

    it('resolves false with no expo-store-review installed', async () => {
      const { native, opened } = onPhone('android', null, false);
      assert.equal(await native.appUpdater?.check(), false);
      assert.deepEqual(opened, []);
    });

    it('never claims a newer version it cannot know of', () => {
      const { native } = onPhone('ios', 'https://store.example/app');
      assert.equal(native.appUpdater?.available(), false);
    });
  });

  it('is inert with no expo-updates installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(Updates.SOURCE)),
      null,
    );
  });
});

describe('the language model source', () => {
  function expoLocalLlm() {
    const calls: unknown[] = [];
    const moduleListeners: Record<string, (event: never) => void> = {};
    const sessionListeners: Record<string, (event: never) => void> = {};
    let removed = 0;
    const session = {
      respond: async (prompt: string) => (calls.push(['respond', prompt]), 'An answer'),
      streamResponse: async (prompt: string) => {
        calls.push(['streamResponse', prompt]);
        sessionListeners['token']!({ token: 'The', accumulated: 'The' } as never);
        sessionListeners['token']!({ token: ' sea', accumulated: 'The sea' } as never);
        return 'The sea.';
      },
      cancelStream: async () => void calls.push('cancelStream'),
      release: () => void calls.push('release'),
      addListener: (event: string, listener: (event: never) => void) => {
        sessionListeners[event] = listener;
        return { remove: () => void (removed += 1) };
      },
    };
    const module = {
      getAvailability: () => 'notEnabled',
      downloadModel: async () => void calls.push('downloadModel'),
      addListener: (event: string, listener: (event: never) => void) => {
        moduleListeners[event] = listener;
        return { remove: () => {} };
      },
    };
    return {
      calls,
      moduleListeners,
      removed: () => removed,
      llm: {
        ExpoLocalLlmModule: module,
        createLLMSession: (config: unknown) => (calls.push(['createLLMSession', config]), session),
      },
    };
  }

  it("reads the availability, and unwraps the module's two events", async () => {
    const fake = expoLocalLlm();
    const source = withModules({ 'expo-local-llm': fake.llm }, () =>
      defaultSource(LanguageModel.SOURCE),
    )!;
    assert.equal(source.availability(), 'notEnabled');

    const seen: unknown[] = [];
    source.onAvailabilityChange((availability) => seen.push(availability));
    source.onDownloadProgress((progress) => seen.push(progress));
    fake.moduleListeners['availabilityChange']!({ availability: 'available' } as never);
    fake.moduleListeners['downloadProgress']!({ progress: 0.5 } as never);
    assert.deepEqual(seen, ['available', 0.5]);

    await source.download();
    assert.deepEqual(fake.calls, ['downloadModel']);
  });

  it('streams through the session, reading the accumulated text, and unsubscribes after', async () => {
    const fake = expoLocalLlm();
    const source = withModules({ 'expo-local-llm': fake.llm }, () =>
      defaultSource(LanguageModel.SOURCE),
    )!;
    const session = source.session({ instructions: 'Be brief.' });
    const seen: string[] = [];
    assert.equal(await session.stream('the sea', (text) => seen.push(text)), 'The sea.');
    assert.deepEqual(seen, ['The', 'The sea']);
    assert.equal(fake.removed(), 1, 'the token listener is removed once the stream ends');

    assert.equal(await session.respond('again'), 'An answer');
    await session.cancel();
    session.release();
    assert.deepEqual(fake.calls, [
      ['createLLMSession', { instructions: 'Be brief.' }],
      ['streamResponse', 'the sea'],
      ['respond', 'again'],
      'cancelStream',
      'release',
    ]);
  });

  it("answers the turn's tool calls through the session, and ignores another turn's", async () => {
    const calls: unknown[] = [];
    const listeners: Record<string, ((event: never) => void)[]> = {};
    let removed = 0;
    const session = {
      streamResponse: async (prompt: string, requestId: string) => {
        calls.push(['streamResponse', prompt, typeof requestId]);
        const emit = (event: object) => listeners['toolCall']!.forEach((l) => l(event as never));
        emit({ requestId: 'someone-else', callId: 'x', toolName: 'lookUp', arguments: {} });
        emit({ requestId, callId: 'c1', toolName: 'lookUp', arguments: { query: 'tide' } });
        emit({ requestId, callId: 'c2', toolName: 'broken', arguments: {} });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return 'High tide at six.';
      },
      resolveToolCall: (id: string, output: string) => calls.push(['resolve', id, output]),
      rejectToolCall: (id: string, error: string) => {
        calls.push(['reject', id, error]);
        throw new Error('The call has already timed out');
      },
      addListener: (event: string, listener: (event: never) => void) => {
        (listeners[event] ??= []).push(listener);
        return { remove: () => void (removed += 1) };
      },
    };
    const llm = {
      ExpoLocalLlmModule: { getAvailability: () => 'available', addListener: () => ({}) },
      createLLMSession: (config: unknown) => (calls.push(['createLLMSession', config]), session),
    };
    const source = withModules({ 'expo-local-llm': llm }, () =>
      defaultSource(LanguageModel.SOURCE),
    )!;
    const tools = [{ name: 'lookUp', description: 'Look up', parameters: {} }];
    const seen: unknown[] = [];
    const text = await source.session({ tools }).stream(
      'When is high tide?',
      () => {},
      async (call) => {
        seen.push(call);
        if (call.tool === 'broken') throw new Error('No such table');
        return 'six';
      },
    );
    assert.equal(text, 'High tide at six.');
    assert.deepEqual(seen, [
      { id: 'c1', tool: 'lookUp', arguments: { query: 'tide' } },
      { id: 'c2', tool: 'broken', arguments: {} },
    ]);
    assert.deepEqual(calls, [
      ['createLLMSession', { tools }],
      ['streamResponse', 'When is high tide?', 'string'],
      ['resolve', 'c1', 'six'],
      ['reject', 'c2', 'No such table'],
    ]);
    assert.equal(removed, 2, 'the token and tool call listeners are removed once the turn ends');
  });

  it('is inert with expo-local-llm installed but its native module not linked', () => {
    // The package catches `requireNativeModule` itself and exports null: Expo Go, or an app that
    // installed it without rebuilding.
    const fake = expoLocalLlm();
    assert.equal(
      withModules({ 'expo-local-llm': { ...fake.llm, ExpoLocalLlmModule: null } }, () =>
        defaultSource(LanguageModel.SOURCE),
      ),
      null,
    );
  });

  it('is inert with no expo-local-llm installed', () => {
    assert.equal(
      withModules({}, () => defaultSource(LanguageModel.SOURCE)),
      null,
    );
  });
});

describe('the brightness source', () => {
  /*
   * expo-brightness sets the app's own level on Android, which `restoreSystemBrightnessAsync`
   * releases. On iOS there is no such level: `setBrightnessAsync` sets the screen's, which stays
   * after the app until the device locks, and `restoreSystemBrightnessAsync` returns without doing
   * anything. The fake answers as the real module does on the platform each test runs as.
   */
  let level = 0.4;
  let released = 0;
  // A turn of the event loop before each call lands, as a call across to native takes.
  const later = () => new Promise((resolve) => setTimeout(resolve));
  /** Long enough for a few queued calls across to native to land. */
  const settle = async () => {
    for (let turn = 0; turn < 10; turn += 1) await later();
  };
  const expoBrightness = () => ({
    getBrightnessAsync: async () => (await later(), level),
    // Slower than a read, so a read asked for after a set can answer before the set lands.
    setBrightnessAsync: async (next: number) => {
      await later();
      await later();
      level = next;
    },
    restoreSystemBrightnessAsync: () => {
      if (nativePlatform() === 'android') {
        released += 1;
        level = 0.4;
      }
      return Promise.resolve();
    },
  });

  afterEach(() => {
    level = 0.4;
    released = 0;
    registerPlatformComponents('ios');
  });

  const build = (changes: Partial<ReturnType<typeof expoBrightness>> = {}) =>
    withModules({ 'expo-brightness': { ...expoBrightness(), ...changes } }, () =>
      defaultSource(Brightness.SOURCE),
    ) as NativeBrightness;

  it('puts back the level the screen had before the first set, on iOS', async () => {
    const source = build();
    await source.set(1);
    await source.set(0.8);
    assert.equal(level, 0.8);

    await source.restore();
    assert.equal(level, 0.4, 'the level before the app set one, not the first one it set');
  });

  it('reads the level again for a set after a restore, on iOS', async () => {
    const source = build();
    await source.set(1);
    await source.restore();
    level = 0.6; // changed in Control Center while no screen held a level

    await source.set(1);
    await source.restore();
    assert.equal(level, 0.6);
  });

  it('keeps the level to put back for a set that comes while a restore is running, on iOS', async () => {
    // One screen holding a level gives way to the next: the restore and the set are asked for
    // together, and the level before the first set is still the one to go back to.
    const source = build();
    await source.set(1);
    void source.restore();
    await source.set(0.9);
    assert.equal(level, 0.9);

    await source.restore();
    assert.equal(level, 0.4);
  });

  it('leaves the level alone on a restore with nothing set, on iOS', async () => {
    // `Brightness.restore()` restores the screen whenever no level is held, already put back or not.
    const source = build();
    await source.set(1);
    await source.restore();
    level = 0.7; // changed in Control Center after the level was put back

    await source.restore();
    assert.equal(level, 0.7);
  });

  it('shows the level set after a restore it was asked for together with, on iOS', async () => {
    const brightness = inAppWith(Brightness.SOURCE, build(), () => new Brightness()).service;
    const restoreFirst = brightness.set(1);
    await settle();
    restoreFirst();
    const restoreNext = brightness.set(0.9);
    await settle();
    assert.equal(level, 0.9);
    assert.equal(brightness.level(), 0.9, 'not the level the restore read back');

    restoreNext();
    await settle();
    assert.equal(level, 0.4);
    assert.equal(brightness.level(), 0.4);
  });

  it('sets the level, and puts nothing back, when the level cannot be read, on iOS', async () => {
    const source = build({ getBrightnessAsync: () => Promise.reject(new Error('no screen')) });
    await source.set(1);
    assert.equal(level, 1);

    await source.restore();
    assert.equal(level, 1);
  });

  it('sets the next level after a set fails, on iOS', async () => {
    const working = expoBrightness();
    let failures = 1;
    const source = build({
      setBrightnessAsync: (next: number) =>
        failures-- > 0 ? Promise.reject(new Error('busy')) : working.setBrightnessAsync(next),
    });
    await assert.rejects(source.set(1));

    await source.set(0.8);
    assert.equal(level, 0.8);
    await source.restore();
    assert.equal(level, 0.4);
  });

  it('leaves no unhandled rejection when putting the level back fails, on iOS', async () => {
    const working = expoBrightness();
    const source = build({
      setBrightnessAsync: (next: number) =>
        next === 0.4 ? Promise.reject(new Error('busy')) : working.setBrightnessAsync(next),
    });
    const brightness = inAppWith(Brightness.SOURCE, source, () => new Brightness()).service;
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', record);
    try {
      const release = brightness.set(1);
      await settle();
      release();
      await settle();
    } finally {
      process.off('unhandledRejection', record);
    }
    assert.deepEqual(unhandled, []);
    assert.equal(brightness.level(), 1, 'the level that is still showing');
  });

  it("releases the app's level on Android, without setting one", async () => {
    registerPlatformComponents('android');
    try {
      const source = build();
      await source.set(1);

      await source.restore();
      assert.equal(released, 1);
      assert.equal(level, 0.4);
    } finally {
      registerPlatformComponents('ios');
    }
  });
});

describe('what asks Expo for a native module, in a browser', () => {
  // The web host makes `expo` and `react-native` modules with nothing in them, not missing ones.
  const browser = { 'react-native': {}, expo: {} };

  for (const [name, token] of Object.entries({
    Camera: Camera.SOURCE,
    Foldable: Foldable.HINGE,
    Haptics: Haptics.SOURCE,
    MapView: MapView.SOURCE,
    SearchField: SearchField.SOURCE,
    UiBottomSheet: UiBottomSheet.SOURCE,
  })) {
    it(`leaves ${name} without one`, () => {
      assert.equal(
        withModules(browser, () => defaultSource<unknown>(token as InjectionToken<unknown>)),
        null,
      );
    });
  }

  it('leaves DomComponent without its functions', () => {
    const source = withModules(browser, () => defaultSource(DomComponent.SOURCE));
    assert.deepEqual(source, { baseUrl: null, functions: null });
  });
});

describe("the video and live photo views' functions", () => {
  const prototypes = {
    ExpoVideo_VideoView: { name: 'ios video' },
    ExpoVideo_SurfaceVideoView: { name: 'android video' },
    ExpoLivePhoto_LivePhotoView: { name: 'live photo' },
  };
  const core = { requireOptionalNativeModule: () => ({ ViewPrototypes: prototypes }) };
  const on = (OS: string) => ({ 'react-native': { Platform: { OS } }, expo: core });

  it('are the prototypes of the view each element commits as, per platform', () => {
    assert.equal(
      withModules(on('ios'), () => defaultSource(ExpoVideo.SOURCE)),
      prototypes.ExpoVideo_VideoView,
    );
    assert.equal(
      withModules(on('android'), () => defaultSource(ExpoVideo.SOURCE)),
      prototypes.ExpoVideo_SurfaceVideoView,
    );
    assert.equal(
      withModules(on('ios'), () => defaultSource(ExpoLivePhoto.SOURCE)),
      prototypes.ExpoLivePhoto_LivePhotoView,
    );
  });

  it('are none in Node, and none for the live photo on Android, where it has no view', () => {
    assert.equal(
      withModules({}, () => defaultSource(ExpoVideo.SOURCE)),
      null,
    );
    const empty = {
      'react-native': { Platform: { OS: 'android' } },
      expo: { requireOptionalNativeModule: () => null },
    };
    assert.equal(
      withModules(empty, () => defaultSource(ExpoLivePhoto.SOURCE)),
      null,
    );
  });
});
