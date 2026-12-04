/**
 * The layer between React Native's API and this package's `Source` interfaces.
 *
 * Every capability in `@ng-native/device` is a service reading a `SOURCE` token, and every
 * test of those services provides a fake source - which is what makes the services well covered
 * and left the *default* factories, the ones that actually talk to React Native, almost entirely
 * unrun. That is the wrong half to leave untested. A service's logic is ordinary TypeScript that
 * fails loudly; a source factory is a translation between two APIs, where a wrong property name or
 * a capability detected the wrong way does nothing at all and says nothing about it. The Android
 * dialog bugs lived here: `ActionSheetIOS` is exported on Android with a null module under it, so
 * "is the module there" answered yes and `choose` silently never resolved.
 *
 * `reactNative()` reaches `require('react-native')` through a bare `require` identifier, which in
 * an ES module resolves to a global if one exists. Defining one is therefore the same seam a
 * device gives it, with no production code aware of the test - the alternative would be an
 * override hook that exists only to be overridden.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Injector, type ProviderToken, ɵINJECTOR_SCOPE as INJECTOR_SCOPE } from '@angular/core';
import { registerPlatformComponents } from '@ng-native/fabric';
import {
  ColorScheme,
  OS,
  OS_VERSION,
  StatusBar,
  androidPermission,
  hardwareBackSource,
  onWindowFront,
  statusBarSource,
} from '@ng-native/device';
import { accessibilitySource } from '../device/src/accessibility.ts';
import { appStateSource } from '../device/src/app-state.ts';
import { colorSchemeSource } from '../device/src/color-scheme.ts';
import { deepLinkSource } from '../device/src/deep-links.ts';
import { directionSource } from '../device/src/direction.ts';
import { Keyboard, keyboardSource } from '../device/src/keyboard.ts';
import { screenSource } from '../device/src/screen.ts';
import { sharingSource } from '../device/src/sharing.ts';

type Native = Record<string, unknown>;

/**
 * Installs a fake `react-native` for one call, and takes it away again.
 *
 * Set rather than injected because that is exactly what a device does: Metro's CommonJS `require`
 * is in scope for the module, and `reactNative()` reads it as a free variable.
 */
function withNative<T>(native: Native, run: () => T): T {
  const host = globalThis as Record<string, unknown>;
  host['require'] = (id: string) => (id === 'react-native' ? native : undefined);
  host['nativeFabricUIManager'] = {};
  try {
    return run();
  } finally {
    delete host['require'];
    delete host['nativeFabricUIManager'];
  }
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>)['require'];
});

describe('a bundle with a require of its own and no Fabric', () => {
  /*
   * A browser build has one: Rolldown gives a `vite build` a `require` for an external module,
   * which throws when called. Only the engine says this is a device.
   */
  it('reaches for no react-native', () => {
    const host = globalThis as Record<string, unknown>;
    host['require'] = (id: string) => {
      throw new Error(`Calling require for "${id}" in an environment that has none`);
    };
    try {
      assert.doesNotThrow(() => keyboardSource().dismiss());
      assert.equal(sharingSource(), null);
      assert.equal(directionSource().current(), 'ltr');
    } finally {
      delete host['require'];
    }
  });
});

describe('a source factory with no react-native', () => {
  /*
   * Off a device every factory has to return something inert rather than throwing, because the
   * test suite and the web build both import this package and neither has React Native. A factory
   * that threw here would take down an import, not a feature.
   */
  it('gives every capability a working no-op', async () => {
    const accessibility = accessibilitySource();
    assert.deepEqual(await accessibility.current(), {
      screenReader: false,
      reduceMotion: false,
      boldText: false,
      fontScale: 1,
    });
    assert.doesNotThrow(() => accessibility.announce('ignored'));
    assert.doesNotThrow(() => accessibility.subscribe(() => {})());

    assert.doesNotThrow(() => keyboardSource().dismiss());
    assert.doesNotThrow(() => statusBarSource().setStyle('light'));
    assert.equal(statusBarSource().height, undefined);
    assert.equal(sharingSource(), null, 'nothing to share with');
    assert.equal(directionSource().current(), 'ltr');
    assert.doesNotThrow(() => hardwareBackSource().subscribe(() => false)());
  });
});

describe('the accessibility source', () => {
  const native = () => ({
    AccessibilityInfo: {
      isScreenReaderEnabled: () => Promise.resolve(true),
      isReduceMotionEnabled: () => Promise.resolve(false),
      isBoldTextEnabled: () => Promise.resolve(true),
      announceForAccessibility: (message: string) => announced.push(message),
      addEventListener: (event: string, handler: (value: boolean) => void) => {
        handlers.set(event, handler);
        return { remove: () => removed.push(event) };
      },
    },
    AppState: {
      currentState: 'active',
      addEventListener: (event: string, handler: (state: string) => void) => {
        appStateHandler = handler;
        return { remove: () => removed.push(event) };
      },
    },
    Dimensions: {
      addEventListener: (event: string, handler: () => void) => {
        dimensionsHandler = handler;
        return { remove: () => removed.push(`dimensions ${event}`) };
      },
    },
    PixelRatio: { getFontScale: () => fontScale },
  });
  let announced: string[] = [];
  let removed: string[] = [];
  let handlers = new Map<string, (value: boolean) => void>();
  let appStateHandler: (state: string) => void = () => {};
  let dimensionsHandler: () => void = () => {};
  let fontScale = 1.5;

  afterEach(() => {
    dimensionsHandler = () => {};
    announced = [];
    removed = [];
    handlers = new Map();
    appStateHandler = () => {};
    fontScale = 1.5;
  });

  it('reads all four settings, including the one that is not a boolean', async () => {
    // `fontScale` comes off `PixelRatio` rather than `AccessibilityInfo`, which is the detail a
    // translation layer gets wrong and nothing notices: text that never respects a size setting.
    const current = await withNative(native(), () => accessibilitySource().current());
    assert.deepEqual(current, {
      screenReader: true,
      reduceMotion: false,
      boldText: true,
      fontScale: 1.5,
    });
  });

  it('keeps the settings it did read when one read fails, or the method is missing', async () => {
    const rejecting = native();
    rejecting.AccessibilityInfo.isReduceMotionEnabled = () => Promise.reject(new Error('no'));
    assert.deepEqual(await withNative(rejecting, () => accessibilitySource().current()), {
      screenReader: true,
      reduceMotion: false,
      boldText: true,
      fontScale: 1.5,
    });

    const missing = native() as ReturnType<typeof native> & { AccessibilityInfo: object };
    delete (missing.AccessibilityInfo as Record<string, unknown>)['isScreenReaderEnabled'];
    assert.deepEqual(await withNative(missing, () => accessibilitySource().current()), {
      screenReader: false,
      reduceMotion: false,
      boldText: true,
      fontScale: 1.5,
    });
  });

  it('reports each change under the name the service reads', async () => {
    const seen: unknown[] = [];
    const stop = withNative(native(), () => accessibilitySource().subscribe((v) => seen.push(v)));

    handlers.get('screenReaderChanged')!(true);
    handlers.get('reduceMotionChanged')!(true);
    handlers.get('boldTextChanged')!(false);
    assert.deepEqual(seen, [{ screenReader: true }, { reduceMotion: true }, { boldText: false }]);

    // Four listeners, four removals: dropping one leaks a subscription onto a dead service.
    stop();
    assert.deepEqual(removed.sort(), [
      'boldTextChanged',
      'change',
      'reduceMotionChanged',
      'screenReaderChanged',
    ]);
  });

  it('re-reads fontScale when the app comes back, since changing it means leaving for Settings', () => {
    const seen: unknown[] = [];
    withNative(native(), () => accessibilitySource().subscribe((v) => seen.push(v)));

    fontScale = 2;
    appStateHandler('active');
    assert.deepEqual(seen, [{ fontScale: 2 }]);

    // Going to the background is not the moment that matters - only coming back is.
    fontScale = 3;
    appStateHandler('background');
    assert.deepEqual(seen, [{ fontScale: 2 }]);
  });

  it('re-reads fontScale on a Dimensions change on Linux, where the app never reports active', () => {
    const seen: unknown[] = [];
    const stop = withNative({ ...native(), Platform: { OS: 'linux' } }, () =>
      accessibilitySource().subscribe((v) => seen.push(v)),
    );

    fontScale = 2;
    dimensionsHandler();
    assert.deepEqual(seen, [{ fontScale: 2 }]);

    stop();
    assert.ok(removed.includes('dimensions change'), 'the Dimensions listener is removed');
  });

  it('does not listen to Dimensions off Linux', () => {
    const stop = withNative({ ...native(), Platform: { OS: 'android' } }, () =>
      accessibilitySource().subscribe(() => {}),
    );
    stop();
    assert.ok(!removed.includes('dimensions change'));
  });

  it('passes an announcement through', () => {
    withNative(native(), () => accessibilitySource().announce('Saved'));
    assert.deepEqual(announced, ['Saved']);
  });
});

describe('the keyboard source', () => {
  /** A fake `react-native` on one platform, keeping every keyboard handler it is given. */
  function keyboardOn(os: string, up?: { height: number; screenY: number }) {
    const handlers = new Map<string, (event: unknown) => void>();
    const removed: string[] = [];
    const native = {
      Platform: { OS: os },
      Keyboard: {
        // React Native's own record of the last show or hide it heard, from `Keyboard.js`.
        metrics: () => up,
        dismiss: () => {},
        addListener: (event: string, handler: (e: unknown) => void) => {
          handlers.set(event, handler);
          return { remove: () => removed.push(event) };
        },
      },
    };
    const seen: unknown[] = [];
    const stop = withNative(native, () => keyboardSource().subscribe((v) => seen.push(v)));
    const fire = (event: string, payload: unknown) => handlers.get(event)!(payload);
    return { handlers, removed, seen, stop, fire };
  }

  const frame = (height: number, screenY: number) => ({
    endCoordinates: { height, screenY },
    duration: 250,
    easing: 'keyboard',
  });

  it('on iOS, reports the keyboard as it starts to move, with its timing', () => {
    // RN's own KeyboardAvoidingView listens for the Will events on iOS: the Did events arrive
    // once the keyboard has landed, and a layout that waits for them moves after it, not with it.
    const { handlers, removed, seen, stop, fire } = keyboardOn('ios');
    const all = [
      'keyboardDidHide',
      'keyboardDidShow',
      'keyboardWillChangeFrame',
      'keyboardWillHide',
      'keyboardWillShow',
    ];
    // The Did events only until the first Will event, for a keyboard already moving.
    assert.deepEqual([...handlers.keys()].sort(), all);

    fire('keyboardWillShow', {
      endCoordinates: { height: 291, screenY: 500 },
      duration: 250,
      easing: 'easeOut',
    });
    // The predictive bar appearing grows the keyboard that is already up.
    fire('keyboardWillChangeFrame', {
      endCoordinates: { height: 335, screenY: 456 },
      duration: 0,
      easing: 'easeInEaseOut',
    });
    // A hide carries its timing too, so a layout can ease back down with the keyboard.
    fire('keyboardWillHide', {
      endCoordinates: { height: 335, screenY: 791 },
      duration: 250,
      easing: 'easeIn',
    });
    fire('keyboardDidHide', frame(335, 791));

    assert.deepEqual(seen, [
      { height: 291, screenY: 500, duration: 250, easing: 'easeOut' },
      { height: 335, screenY: 456, duration: 0, easing: 'easeInEaseOut' },
      { height: 0, duration: 250, easing: 'easeIn' },
    ]);
    stop();
    assert.deepEqual(removed.sort(), all);
  });

  it('on iOS, ignores a frame change while the keyboard is down', () => {
    // UIKit posts WillChangeFrame beside WillShow and WillHide as well as on its own, and the one
    // beside a hide is the frame the keyboard leaves by, off the bottom of the screen.
    const { seen, stop, fire } = keyboardOn('ios');

    fire('keyboardWillChangeFrame', frame(335, 456));
    fire('keyboardWillShow', frame(335, 456));
    fire('keyboardWillHide', frame(335, 791));
    fire('keyboardWillChangeFrame', frame(335, 791));

    assert.deepEqual(seen, [
      { height: 335, screenY: 456, duration: 250, easing: 'keyboard' },
      { height: 0, duration: 250, easing: 'keyboard' },
    ]);
    stop();
  });

  it('on Android, keeps to the Did events, which are the only ones it sends', () => {
    const { handlers, removed, seen, stop, fire } = keyboardOn('android');
    assert.deepEqual([...handlers.keys()].sort(), ['keyboardDidHide', 'keyboardDidShow']);

    fire('keyboardDidShow', {
      endCoordinates: { height: 291, screenY: 500 },
      duration: 0,
      easing: 'keyboard',
    });
    // A hide reports zero rather than the last height, so a layout reading it moves back down.
    fire('keyboardDidHide', {});

    assert.deepEqual(seen, [
      { height: 291, screenY: 500, duration: 0, easing: 'keyboard' },
      { height: 0 },
    ]);
    stop();
    assert.deepEqual(removed.sort(), ['keyboardDidHide', 'keyboardDidShow']);
  });

  it('on iOS, reports a keyboard already up when it starts listening', () => {
    // React Native's `Keyboard.js` has kept the last show it heard, and nothing else will say
    // the keyboard is up until it next moves.
    const { seen, stop, fire } = keyboardOn('ios', { height: 335, screenY: 456 });
    assert.deepEqual(seen, [{ height: 335, screenY: 456 }], 'no motion, so no timing');

    // Up, so a frame change while it stays up is the keyboard changing size.
    fire('keyboardWillChangeFrame', frame(291, 500));
    assert.deepEqual(seen.at(-1), { height: 291, screenY: 500, duration: 250, easing: 'keyboard' });
    stop();
  });

  it('on Android, reports a keyboard already up when it starts listening', () => {
    const { seen, stop } = keyboardOn('android', { height: 291, screenY: 500 });
    assert.deepEqual(seen, [{ height: 291, screenY: 500 }]);
    stop();
  });

  it('gives a Keyboard service started over a keyboard already up its height at once', () => {
    const native = {
      Platform: { OS: 'ios' },
      Keyboard: {
        metrics: () => ({ height: 335, screenY: 456 }),
        dismiss: () => {},
        addListener: () => ({ remove: () => {} }),
      },
    };
    const keyboard = withNative(native, () =>
      Injector.create({
        providers: [
          { provide: Keyboard.SOURCE, useFactory: keyboardSource, deps: [] },
          { provide: Keyboard, deps: [] },
        ],
      }).get(Keyboard),
    );
    assert.equal(keyboard.height(), 335);
    assert.equal(keyboard.visible(), true);
    assert.deepEqual(keyboard.metrics(), { height: 335, screenY: 456 });
  });

  it('reports nothing at the start while the keyboard is down', () => {
    for (const os of ['ios', 'android']) {
      const { seen, stop, fire } = keyboardOn(os);
      assert.deepEqual(seen, [], os);
      if (os === 'ios') {
        fire('keyboardWillChangeFrame', frame(335, 791));
        assert.deepEqual(seen, [], 'a frame change while down is still ignored');
      }
      stop();
    }
  });

  it('on iOS, reports a keyboard hiding as it starts listening once the hide lands', () => {
    // Started after keyboardWillHide: `Keyboard.js` keeps the show until keyboardDidHide.
    const { seen, stop, fire } = keyboardOn('ios', { height: 335, screenY: 456 });
    assert.deepEqual(seen, [{ height: 335, screenY: 456 }]);
    fire('keyboardDidHide', frame(335, 791));
    assert.deepEqual(seen.at(-1), { height: 0 });
    fire('keyboardWillChangeFrame', frame(335, 791));
    assert.equal(seen.length, 2, 'down, so a frame change is ignored');
    stop();
  });

  it('on iOS, reports a keyboard showing as it starts listening once the show lands', () => {
    // Started after keyboardWillShow: `Keyboard.js` records nothing until keyboardDidShow.
    const { seen, stop, fire } = keyboardOn('ios');
    fire('keyboardDidShow', frame(335, 456));
    assert.deepEqual(seen, [{ height: 335, screenY: 456 }], 'landed, so no timing');
    fire('keyboardWillChangeFrame', frame(291, 500));
    assert.deepEqual(seen.at(-1), { height: 291, screenY: 500, duration: 250, easing: 'keyboard' });
    stop();
  });

  it('on iOS, leaves the Did events to the Will events once one is heard', () => {
    // A hide that interrupts a show can land the show after the hide began, and the other way
    // round, so a Did event after a Will event is stale.
    const hiding = keyboardOn('ios', { height: 335, screenY: 456 });
    hiding.fire('keyboardWillHide', frame(335, 791));
    hiding.fire('keyboardDidShow', frame(335, 456));
    hiding.fire('keyboardDidHide', frame(335, 791));
    assert.deepEqual(hiding.seen, [
      { height: 335, screenY: 456 },
      { height: 0, duration: 250, easing: 'keyboard' },
    ]);
    hiding.stop();

    const showing = keyboardOn('ios');
    showing.fire('keyboardWillShow', frame(291, 500));
    showing.fire('keyboardDidHide', frame(291, 791));
    showing.fire('keyboardDidShow', frame(291, 500));
    assert.deepEqual(showing.seen, [
      { height: 291, screenY: 500, duration: 250, easing: 'keyboard' },
    ]);
    showing.stop();
  });

  it('says where the window views are measured in starts, below the top of the screen', () => {
    // React Native reports the keyboard's screenY from the top of the screen, and on Android
    // measures a view from below the status bar unless its edge-to-edge flag is on, which Expo Go
    // leaves off while drawing under the bar.
    const windowTop = (os: string, isEdgeToEdge: boolean) => {
      const native = {
        Platform: { OS: os },
        TurboModuleRegistry: {
          get: (name: string) =>
            name === 'DeviceInfo' ? { getConstants: () => ({ isEdgeToEdge }) } : null,
        },
        StatusBar: { currentHeight: 33.8 },
        Keyboard: { dismiss: () => {}, addListener: () => ({ remove: () => {} }) },
      };
      return withNative(native, () => keyboardSource()).windowTop;
    };

    assert.equal(windowTop('android', false), 33.8, 'a status bar below the top of the screen');
    assert.equal(windowTop('android', true), 0, 'at the top of the screen, edge to edge');
    assert.equal(windowTop('ios', false), 0, 'iOS measures from where it reports the keyboard');
  });

  it('reads the status bar inset again each time, as React Native measures with the current one', () => {
    // StatusBar.currentHeight is the height at startup; the module's constant follows the bar
    // being hidden or shown, and a rotation.
    let height: number | undefined = 33.8;
    const native = {
      Platform: { OS: 'android' },
      TurboModuleRegistry: {
        get: (name: string) =>
          name === 'StatusBarManager' ? { getConstants: () => ({ HEIGHT: height }) } : null,
      },
      StatusBar: { currentHeight: 33.8 },
      Keyboard: { dismiss: () => {}, addListener: () => ({ remove: () => {} }) },
    };
    const source = withNative(native, () => keyboardSource());
    assert.equal(source.windowTop, 33.8);
    height = 0;
    assert.equal(source.windowTop, 0, 'the bar hidden since');
    height = 24;
    assert.equal(source.windowTop, 24, 'rotated, with a shorter bar');
  });
});

describe('the status bar source', () => {
  it("maps this package's style names onto React Native's", () => {
    const calls: unknown[][] = [];
    const native = {
      Platform: { OS: 'android' },
      StatusBar: {
        currentHeight: 51.8,
        setBarStyle: (...args: unknown[]) => calls.push(['setBarStyle', ...args]),
        setHidden: (...args: unknown[]) => calls.push(['setHidden', ...args]),
        setBackgroundColor: (...args: unknown[]) => calls.push(['setBackgroundColor', ...args]),
        setTranslucent: (...args: unknown[]) => calls.push(['setTranslucent', ...args]),
      },
    };

    withNative(native, () => {
      const source = statusBarSource();
      source.setStyle('light', true);
      source.setHidden(true, 'fade');
      source.setBackgroundColor('#000000', false);
      source.setTranslucent(true);
      // A getter rather than a value: Android reports the height once the bar exists, and reading
      // it at factory time would capture whatever it was before layout.
      assert.equal(source.height, 51.8);
    });

    assert.deepEqual(calls, [
      ['setBarStyle', 'light-content', true],
      ['setHidden', true, 'fade'],
      ['setBackgroundColor', '#000000', false],
      ['setTranslucent', true],
    ]);
  });

  it('leaves the background and translucency alone on iOS, where React Native only warns', () => {
    // `StatusBar.setBackgroundColor` and `setTranslucent` print "only available on Android" on
    // iOS, so a shared claim naming either warned every time it was applied.
    const calls: unknown[][] = [];
    const native = {
      Platform: { OS: 'ios' },
      StatusBar: {
        setBarStyle: (...args: unknown[]) => calls.push(['setBarStyle', ...args]),
        setHidden: (...args: unknown[]) => calls.push(['setHidden', ...args]),
        setBackgroundColor: (...args: unknown[]) => calls.push(['setBackgroundColor', ...args]),
        setTranslucent: (...args: unknown[]) => calls.push(['setTranslucent', ...args]),
      },
    };

    withNative(native, () => {
      const bar = Injector.create({
        providers: [
          { provide: StatusBar.SOURCE, useFactory: statusBarSource },
          {
            provide: ColorScheme.SOURCE,
            useValue: { current: () => 'light', subscribe: () => () => {} },
          },
          { provide: ColorScheme, useClass: ColorScheme },
          { provide: StatusBar, useClass: StatusBar },
        ],
      }).get(StatusBar);
      bar.set({ style: 'light', backgroundColor: '#000000', translucent: true });
    });

    assert.deepEqual(calls, [['setBarStyle', 'light-content', undefined]]);
  });

  it('says nothing on Android 15 without edge-to-edge, where both still work', () => {
    // A theme that sets windowOptOutEdgeToEdgeEnforcement, on Android 15 and earlier.
    const warnings: unknown[] = [];
    const calls: unknown[][] = [];
    const warn = console.warn;
    console.warn = (message: unknown) => warnings.push(message);
    try {
      const native = {
        Platform: { OS: 'android', Version: 35 },
        TurboModuleRegistry: { get: () => ({ getConstants: () => ({ isEdgeToEdge: false }) }) },
        StatusBar: {
          setBackgroundColor: (...args: unknown[]) => calls.push(['setBackgroundColor', ...args]),
          setTranslucent: (...args: unknown[]) => calls.push(['setTranslucent', ...args]),
        },
      };
      withNative(native, () => {
        const source = statusBarSource();
        source.setBackgroundColor('#000000', false);
        source.setTranslucent(true);
      });
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(warnings, []);
    assert.deepEqual(calls, [
      ['setBackgroundColor', '#000000', false],
      ['setTranslucent', true],
    ]);
  });

  it('warns on Android 16, which ignores the opt-out, whatever React Native reports', () => {
    // Expo Go on Android 16 reports isEdgeToEdge false, and the bar's color still does not change.
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (message: unknown) => warnings.push(message);
    try {
      const native = {
        Platform: { OS: 'android', Version: 36 },
        TurboModuleRegistry: { get: () => ({ getConstants: () => ({ isEdgeToEdge: false }) }) },
        StatusBar: { setBackgroundColor: () => {}, setTranslucent: () => {} },
      };
      withNative(native, () => statusBarSource().setBackgroundColor('#000000', false));
    } finally {
      console.warn = warn;
    }
    assert.equal(warnings.length, 1);
  });

  it('reads a stand-in with no Platform as neither platform, without throwing', () => {
    const calls: unknown[][] = [];
    const native = {
      StatusBar: {
        setBackgroundColor: (...args: unknown[]) => calls.push(['setBackgroundColor', ...args]),
        setTranslucent: (...args: unknown[]) => calls.push(['setTranslucent', ...args]),
      },
    };
    withNative(native, () => {
      const source = statusBarSource();
      source.setBackgroundColor('#000000', false);
      source.setTranslucent(true);
    });
    assert.deepEqual(calls, []);
  });

  it('says once on Android that the background and translucency do nothing edge-to-edge', () => {
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (message: unknown) => warnings.push(message);
    try {
      const native = {
        Platform: { OS: 'android' },
        TurboModuleRegistry: { get: () => ({ getConstants: () => ({ isEdgeToEdge: true }) }) },
        StatusBar: {
          setBarStyle: () => {},
          setHidden: () => {},
          setBackgroundColor: () => {},
          setTranslucent: () => {},
        },
      };
      withNative(native, () => {
        const source = statusBarSource();
        source.setBackgroundColor('#000000', false);
        source.setBackgroundColor('#ffffff', false);
        source.setTranslucent(true);
        source.setTranslucent(false);
      });
    } finally {
      console.warn = warn;
    }

    assert.equal(warnings.length, 2);
    assert.match(String(warnings[0]), /backgroundColor has no effect/);
    assert.match(String(warnings[1]), /translucent has no effect/);
  });

  it('says once that they do nothing on React Native 0.88, which removed both, without throwing', () => {
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (message: unknown) => warnings.push(message);
    try {
      const native = {
        Platform: { OS: 'android', Version: 34 },
        TurboModuleRegistry: { get: () => ({ getConstants: () => ({ isEdgeToEdge: false }) }) },
        StatusBar: { setBarStyle: () => {}, setHidden: () => {} },
      };
      withNative(native, () => {
        const source = statusBarSource();
        source.setBackgroundColor('#000000', false);
        source.setBackgroundColor('#ffffff', false);
        source.setTranslucent(true);
      });
    } finally {
      console.warn = warn;
    }
    assert.equal(warnings.length, 2);
    assert.match(String(warnings[0]), /backgroundColor has no effect/);
    assert.match(String(warnings[1]), /translucent has no effect/);
  });

  it('says screens set the bar on Android only', () => {
    const bar = { StatusBar: {} };
    const on = (OS: string) =>
      withNative({ ...bar, Platform: { OS } }, () => statusBarSource().screensSetBar);
    assert.equal(on('android'), true);
    assert.equal(on('ios'), false);
    assert.equal(
      withNative(bar, () => statusBarSource().screensSetBar),
      false,
    );
  });
});

describe('the screen source', () => {
  it('reports both sizes and follows a change', () => {
    let emit: (sizes: unknown) => void = () => {};
    let removed = false;
    const native = {
      Dimensions: {
        get: (which: string) =>
          which === 'window' ? { width: 411, height: 838 } : { width: 411, height: 914 },
        addEventListener: (_event: string, handler: (sizes: unknown) => void) => {
          emit = handler;
          return { remove: () => (removed = true) };
        },
      },
    };

    withNative(native, () => {
      const source = screenSource();
      assert.deepEqual(source.current(), {
        window: { width: 411, height: 838 },
        screen: { width: 411, height: 914 },
      });

      const seen: unknown[] = [];
      const stop = source.subscribe((sizes) => seen.push(sizes));
      emit({ window: { width: 838, height: 411 }, screen: { width: 914, height: 411 } });
      assert.deepEqual(seen, [
        { window: { width: 838, height: 411 }, screen: { width: 914, height: 411 } },
      ]);
      stop();
      assert.equal(removed, true);
    });
  });
});

describe('the colour scheme and app state sources', () => {
  it('follows the appearance, treating no answer as light', () => {
    let emit: () => void = () => {};
    /*
     * `null` is what React Native returns when the system has no preference, and it has to mean
     * light rather than leaving the app unthemed.
     *
     * The fake changes what `getColorScheme()` answers rather than carrying a scheme in the event,
     * because that is what the source reads: it ignores the change payload and re-reads. Worth a
     * test of its own, since the payload is the obvious thing to trust and it is the wrong one -
     * React Native calls the listener for appearance changes that are not the colour scheme.
     */
    let scheme: string | null = null;
    const native = {
      Appearance: {
        getColorScheme: () => scheme,
        addChangeListener: (handler: () => void) => {
          emit = handler;
          return { remove: () => {} };
        },
      },
    };

    withNative(native, () => {
      const source = colorSchemeSource();
      assert.equal(source.current(), 'light');
      const seen: string[] = [];
      source.subscribe((value) => seen.push(value));
      scheme = 'dark';
      emit();
      scheme = null;
      emit();
      assert.deepEqual(seen, ['dark', 'light']);
    });
  });

  it('sets an app-wide scheme over the system one, and hands it back', () => {
    const asked: (string | null | undefined)[] = [];
    const native = {
      Appearance: {
        getColorScheme: () => 'light',
        addChangeListener: () => ({ remove: () => {} }),
        setColorScheme: (scheme: string | null | undefined) => void asked.push(scheme),
      },
    };
    withNative(native, () => {
      const source = colorSchemeSource();
      source.set?.('dark');
      source.set?.(null);
      assert.deepEqual(asked, ['dark', 'unspecified']);
    });
  });

  it("forwards each scheme to Android's night-mode module too, after React Native's", () => {
    // React Native's `setColorScheme` sets AppCompat's default night mode, which an activity
    // handling `uiMode` itself loses to the system's scheme within a second of launch (#1563).
    const asked: string[] = [];
    const native = {
      Appearance: {
        getColorScheme: () => 'light',
        addChangeListener: () => ({ remove: () => {} }),
        setColorScheme: (scheme: string) => void asked.push(`appearance ${scheme}`),
      },
    };
    const host = globalThis as Record<string, unknown>;
    host['expo'] = {
      modules: {
        NgNativeColorScheme: {
          setColorScheme: (scheme: string) => void asked.push(`night mode ${scheme}`),
        },
      },
    };
    try {
      withNative(native, () => {
        const source = colorSchemeSource();
        source.set?.('dark');
        source.set?.('light');
        source.set?.(null);
      });
    } finally {
      delete host['expo'];
    }
    assert.deepEqual(asked, [
      'appearance dark',
      'night mode dark',
      'appearance light',
      'night mode light',
      'appearance unspecified',
      'night mode unspecified',
    ]);
  });

  it('tells every source of a scheme the app sets, though the platform sends no change', () => {
    // On iOS a full-screen modal takes the root view out of the window, and React Native hears of
    // an appearance change only from that view, so `setColorScheme` emits nothing until the modal
    // closes. React Native's own state takes the scheme at once, which is what this reads.
    let scheme: string | null = 'light';
    const native = {
      Appearance: {
        getColorScheme: () => scheme,
        addChangeListener: () => ({ remove: () => {} }),
        setColorScheme: (next: string) => void (scheme = next === 'unspecified' ? 'light' : next),
      },
    };
    withNative(native, () => {
      // Two, as `ColorScheme` and `watchConditions` each make their own.
      const [service, conditions] = [colorSchemeSource(), colorSchemeSource()];
      const heard: string[] = [];
      const stop = service.subscribe((value) => heard.push(`service ${value}`));
      const stopToo = conditions.subscribe((value) => heard.push(`conditions ${value}`));
      service.set?.('dark');
      service.set?.('light');
      stop();
      stopToo();
      service.set?.('dark');
      assert.deepEqual(heard, [
        'service dark',
        'conditions dark',
        'service light',
        'conditions light',
      ]);
    });
  });

  it('says each scheme once, when the platform then reports the one the app set', () => {
    // Each repeat would cost a subscriber such as `watchConditions` a commit of its own.
    let scheme: string | null = 'light';
    let emit: () => void = () => {};
    const native = {
      Appearance: {
        getColorScheme: () => scheme,
        addChangeListener: (handler: () => void) => {
          emit = handler;
          return { remove: () => {} };
        },
        setColorScheme: (next: string) => void (scheme = next === 'unspecified' ? 'light' : next),
      },
    };
    withNative(native, () => {
      const source = colorSchemeSource();
      const heard: string[] = [];
      source.subscribe((value) => heard.push(value));
      source.set?.('dark');
      emit();
      emit();
      assert.deepEqual(heard, ['dark']);
    });
  });

  it('waits for the platform to say which scheme set(null) hands back', () => {
    // React Native resolves 'unspecified' from its native cache, which on iOS can still hold the
    // scheme from before a full-screen modal opened, so only its own report is to be trusted.
    let native = 'light';
    let scheme: string | null = native;
    let emit: () => void = () => {};
    const fake = {
      Appearance: {
        getColorScheme: () => scheme,
        addChangeListener: (handler: () => void) => {
          emit = handler;
          return { remove: () => {} };
        },
        setColorScheme: (next: string) => void (scheme = next === 'unspecified' ? native : next),
      },
    };
    withNative(fake, () => {
      const source = colorSchemeSource();
      const heard: string[] = [];
      source.subscribe((value) => heard.push(value));
      source.set?.('dark');
      source.set?.(null);
      assert.deepEqual(heard, ['dark'], 'nothing yet: the cache may be stale');
      native = 'light';
      scheme = native;
      emit();
      assert.deepEqual(heard, ['dark', 'light']);
    });
  });

  it('keeps inactive apart from active, as a call or the app switcher leaves it', () => {
    const native = {
      AppState: { currentState: 'inactive', addEventListener: () => ({ remove: () => {} }) },
    };
    withNative(native, () => assert.equal(appStateSource().current(), 'inactive'));
  });

  it('reports the app state, treating a missing one as active', () => {
    let emit: (state: string) => void = () => {};
    const native = {
      AppState: {
        currentState: null,
        addEventListener: (_event: string, handler: typeof emit) => {
          emit = handler;
          return { remove: () => {} };
        },
      },
    };

    withNative(native, () => {
      const source = appStateSource();
      assert.equal(source.current(), 'active');
      const seen: string[] = [];
      source.subscribe((state) => seen.push(state));
      emit('background');
      assert.deepEqual(seen, ['background']);
    });
  });
});

describe('the direction source', () => {
  it('reads the layout direction, which is fixed for the process', () => {
    assert.equal(
      withNative({ I18nManager: { isRTL: true } }, () => directionSource().current()),
      'rtl',
    );
    assert.equal(
      withNative({ I18nManager: { isRTL: false } }, () => directionSource().current()),
      'ltr',
    );
  });
});

describe('the hardware back source', () => {
  it('subscribes and unsubscribes through BackHandler', () => {
    let handler: (() => boolean) | null = null;
    let removed = false;
    const native = {
      BackHandler: {
        addEventListener: (_event: string, listener: () => boolean) => {
          handler = listener;
          return { remove: () => (removed = true) };
        },
      },
    };

    withNative(native, () => {
      const stop = hardwareBackSource().subscribe(() => true);
      assert.equal(handler!(), true, 'the handler reaches BackHandler unchanged');
      stop();
      assert.equal(removed, true);
    });
  });
});

describe('the deep link source', () => {
  it('reports the launch URL and every one after it', async () => {
    let emit: (event: { url: string }) => void = () => {};
    let removed = false;
    const opened: string[] = [];
    const native = {
      Linking: {
        getInitialURL: () => Promise.resolve('app://launch/path'),
        openURL: (url: string) => {
          opened.push(url);
          return Promise.resolve(true);
        },
        addEventListener: (_event: string, handler: typeof emit) => {
          emit = handler;
          return { remove: () => (removed = true) };
        },
      },
    };

    const source = withNative(native, () => deepLinkSource());
    assert.equal(await source.launchUrl(), 'app://launch/path');

    // The event carries `{ url }` and the listener takes the string, which is the shape a
    // subscriber would otherwise have to unwrap itself.
    const seen: string[] = [];
    const stop = source.subscribe((url) => seen.push(url));
    emit({ url: 'app://later' });
    assert.deepEqual(seen, ['app://later']);
    stop();
    assert.equal(removed, true);

    source.open('app://elsewhere');
    assert.deepEqual(opened, ['app://elsewhere']);
  });

  it('swallows a rejected open, because a dead link is not a crash', async () => {
    // `openURL` rejects when nothing can handle the scheme. An unhandled rejection would take the
    // app down for a link that simply had nowhere to go.
    const native = {
      Linking: {
        getInitialURL: () => Promise.resolve(null),
        openURL: () => Promise.reject(new Error('no handler')),
        addEventListener: () => ({ remove: () => {} }),
      },
    };
    const source = withNative(native, () => deepLinkSource());
    assert.doesNotThrow(() => source.open('nope://x'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("opens the app's own page in the system settings", () => {
    let opened = 0;
    const native = {
      Linking: {
        getInitialURL: () => Promise.resolve(null),
        openURL: () => Promise.resolve(true),
        openSettings: () => (opened++, Promise.resolve()),
        addEventListener: () => ({ remove: () => {} }),
      },
    };
    withNative(native, () => deepLinkSource()).openSettings?.();
    assert.equal(opened, 1);
  });

  it('swallows settings that would not open, as it does a dead link', async () => {
    let asked = false;
    const native = {
      Linking: {
        getInitialURL: () => Promise.resolve(null),
        openURL: () => Promise.resolve(true),
        openSettings: () => ((asked = true), Promise.reject(new Error('no settings activity'))),
        addEventListener: () => ({ remove: () => {} }),
      },
    };
    const source = withNative(native, () => deepLinkSource());
    assert.doesNotThrow(() => source.openSettings?.());
    assert.equal(asked, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  describe("the app's notification settings", () => {
    const NOTIFICATION_SETTINGS = 'android.settings.APP_NOTIFICATION_SETTINGS';
    const APP_PACKAGE = 'android.provider.extra.APP_PACKAGE';

    /** A platform that records what it was asked to open. */
    const platform = (
      os: string,
      answers: { intent?: () => Promise<void>; url?: () => Promise<unknown> } = {},
    ) => {
      const calls: unknown[][] = [];
      const native = {
        Platform: { OS: os },
        Linking: {
          getInitialURL: () => Promise.resolve(null),
          openURL: (url: string) => (
            calls.push(['openURL', url]),
            (answers.url ?? (() => Promise.resolve(true)))()
          ),
          openSettings: () => (calls.push(['openSettings']), Promise.resolve()),
          sendIntent: (action: string, extras?: unknown) => (
            calls.push(['sendIntent', action, extras]),
            (answers.intent ?? (() => Promise.resolve()))()
          ),
          addEventListener: () => ({ remove: () => {} }),
        },
      };
      return { native, calls };
    };

    /** Run with Expo's native module registry holding the application module, as an Expo app has. */
    const withApplicationId = async (id: string | null, run: () => Promise<void> | void) => {
      const host = globalThis as Record<string, unknown>;
      const before = host['expo'];
      host['expo'] = { modules: id === null ? {} : { ExpoApplication: { applicationId: id } } };
      try {
        await run();
      } finally {
        if (before === undefined) delete host['expo'];
        else host['expo'] = before;
      }
    };

    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it("opens the app's notification settings on Android, naming the app's package", async () => {
      const { native, calls } = platform('android');
      await withApplicationId('com.example.app', async () => {
        withNative(native, () => deepLinkSource()).openSettings?.('notifications');
        await settle();
      });
      assert.deepEqual(calls, [
        ['sendIntent', NOTIFICATION_SETTINGS, [{ key: APP_PACKAGE, value: 'com.example.app' }]],
      ]);
    });

    it("opens the app's own page on Android when the notification settings would not open", async () => {
      const { native, calls } = platform('android', {
        intent: () => Promise.reject(new Error('Could not launch Intent')),
      });
      await withApplicationId('com.example.app', async () => {
        withNative(native, () => deepLinkSource()).openSettings?.('notifications');
        await settle();
      });
      assert.deepEqual(
        calls.map(([name]) => name),
        ['sendIntent', 'openSettings'],
      );
    });

    it("opens the app's own page on Android when nothing names the app's package", async () => {
      for (const id of [null, '']) {
        const { native, calls } = platform('android');
        await withApplicationId(id, async () => {
          withNative(native, () => deepLinkSource()).openSettings?.('notifications');
          await settle();
        });
        assert.deepEqual(calls, [['openSettings']], JSON.stringify(id));
      }
    });

    it("opens the app's own page on Android when Linking cannot send an intent", async () => {
      const { native, calls } = platform('android');
      const linking = native.Linking as Partial<typeof native.Linking>;
      delete linking.sendIntent;
      await withApplicationId('com.example.app', async () => {
        withNative(native, () => deepLinkSource()).openSettings?.('notifications');
        await settle();
      });
      assert.deepEqual(calls, [['openSettings']]);
    });

    it("opens the app's notification settings on iOS by their url", async () => {
      const { native, calls } = platform('ios');
      withNative(native, () => deepLinkSource()).openSettings?.('notifications');
      await settle();
      assert.deepEqual(calls, [['openURL', 'app-settings:notifications']]);
    });

    it("opens the app's own page on iOS when the notification settings url would not open", async () => {
      const { native, calls } = platform('ios', {
        url: () => Promise.reject(new Error('no handler')),
      });
      withNative(native, () => deepLinkSource()).openSettings?.('notifications');
      await settle();
      assert.deepEqual(
        calls.map(([name]) => name),
        ['openURL', 'openSettings'],
      );
    });

    it("opens the app's own page elsewhere, and with no page named", async () => {
      for (const [os, page] of [
        ['macos', 'notifications'],
        ['android', undefined],
        ['ios', undefined],
      ] as const) {
        const { native, calls } = platform(os);
        await withApplicationId('com.example.app', async () => {
          withNative(native, () => deepLinkSource()).openSettings?.(page);
          await settle();
        });
        assert.deepEqual(calls, [['openSettings']], `${os}, ${page ?? 'no page'}`);
      }
    });
  });
});

describe('an Android permission on the wrong platform', () => {
  it('is granted outright on iOS, rather than reading PermissionsAndroid as denied', async () => {
    // `PermissionsAndroid` is the same module object on iOS - not absent, but a stub that warns
    // and resolves `false`/`'denied'` for every call. Reaching for it unguarded would read an iOS
    // permission the platform never asked about as refused rather than the granted this promises.
    const calls: string[] = [];
    const native = {
      Platform: { OS: 'ios' },
      PermissionsAndroid: {
        check: async (permission: string) => (calls.push(`check:${permission}`), false),
        request: async (permission: string) => (calls.push(`request:${permission}`), 'denied'),
      },
    };

    const [check, request] = withNative(native, () =>
      androidPermission('android.permission.POST_NOTIFICATIONS'),
    );

    assert.deepEqual(await check(), { status: 'granted', granted: true, canAskAgain: false });
    assert.deepEqual(await request(), { status: 'granted', granted: true, canAskAgain: false });
    assert.deepEqual(
      calls,
      [],
      'PermissionsAndroid was never asked on a platform that is not Android',
    );
  });

  it('reaches the real PermissionsAndroid on Android', async () => {
    const calls: string[] = [];
    const native = {
      Platform: { OS: 'android' },
      PermissionsAndroid: {
        check: async (permission: string) => (calls.push(`check:${permission}`), true),
        request: async (permission: string) => (calls.push(`request:${permission}`), 'granted'),
      },
    };

    const [check] = withNative(native, () =>
      androidPermission('android.permission.POST_NOTIFICATIONS'),
    );

    assert.deepEqual(await check(), { status: 'granted', granted: true, canAskAgain: false });
    assert.deepEqual(calls, ['check:android.permission.POST_NOTIFICATIONS']);
  });
});

describe('the sharing source', () => {
  const shareWith = (os: string) => {
    const shared: unknown[] = [];
    const native = {
      Platform: { OS: os },
      Share: {
        share: (content: unknown) => {
          shared.push(content);
          return Promise.resolve({ action: 'sharedAction', activityType: 'com.example' });
        },
      },
    };
    return { shared, native };
  };

  it('exists once there is a platform to share with', async () => {
    const { shared, native } = shareWith('ios');
    const source = withNative(native, () => sharingSource());
    assert.notEqual(source, null);
    const result = await source!.share({ message: 'Look at this' });
    assert.deepEqual(shared, [{ message: 'Look at this' }]);
    assert.equal(result.action, 'sharedAction');
  });

  it("is the desktop host's NgNativeSharing on macOS and Linux, and absent without it", async () => {
    for (const os of ['macos', 'linux']) {
      const asked: unknown[] = [];
      const host = {
        share: async (request: unknown) => (asked.push(request), { action: 'dismissedAction' }),
      };
      const desktop = (modules: Record<string, unknown>) => ({
        Platform: { OS: os },
        TurboModuleRegistry: { get: (name: string) => modules[name] ?? null },
        Share: {
          share: () => Promise.reject(new Error('Unsupported platform')),
        },
      });
      assert.equal(
        withNative(desktop({}) as never, () => sharingSource()),
        null,
        os,
      );
      const source = withNative(desktop({ NgNativeSharing: host }) as never, () => sharingSource());
      const result = await source!.share({ url: 'https://example.com' });
      assert.equal(result.action, 'dismissedAction', os);
      assert.deepEqual(asked, [{ url: 'https://example.com' }], os);
    }
  });

  it('passes a url straight through on iOS, which reads it itself', async () => {
    const { shared, native } = shareWith('ios');
    await withNative(native, () => sharingSource())!.share({
      url: 'https://example.com',
      title: 'A',
    });
    assert.deepEqual(shared, [{ url: 'https://example.com', title: 'A' }]);
  });

  it('folds a url into the message on Android, which has no url field of its own', async () => {
    // Android's own Share module reads only title and message - a url-only request would open a
    // sheet with an empty body and nothing to actually share.
    const { shared, native } = shareWith('android');
    await withNative(native, () => sharingSource())!.share({
      url: 'https://example.com',
      title: 'A',
    });
    assert.deepEqual(shared, [{ title: 'A', message: 'https://example.com' }]);
  });

  it('puts the url after an existing message on Android, rather than replacing it', async () => {
    const { shared, native } = shareWith('android');
    await withNative(native, () => sharingSource())!.share({
      message: 'Check this out',
      url: 'https://example.com',
    });
    assert.deepEqual(shared, [
      { title: undefined, message: 'Check this out\nhttps://example.com' },
    ]);
  });
});

describe('the window a status bar claims', () => {
  const bar = {
    setBarStyle: () => {},
    setHidden: () => {},
    setBackgroundColor: () => {},
    setTranslucent: () => {},
  };

  it('is one source for every app on a React Native, so they claim the same bar', () => {
    const native = { Platform: { OS: 'ios' }, StatusBar: bar };
    const [first, second] = withNative(native, () => [statusBarSource(), statusBarSource()]);
    assert.equal(first, second);
    const other = withNative({ Platform: { OS: 'ios' }, StatusBar: bar }, statusBarSource);
    assert.notEqual(other, first);
  });

  it('comes to the front on Android each time an activity resumes', () => {
    let changed: ((state: string) => void) | undefined;
    let removed = 0;
    const native = {
      Platform: { OS: 'android' },
      AppState: {
        currentState: 'active',
        addEventListener: (_: 'change', handler: (state: string) => void) => {
          changed = handler;
          return { remove: () => void removed++ };
        },
      },
    };
    let fronts = 0;
    const stop = withNative(native, () => onWindowFront(() => void fronts++));
    changed?.('background');
    assert.equal(fronts, 0);
    changed?.('active');
    assert.equal(fronts, 1);
    stop();
    assert.equal(removed, 1);
  });

  it('is not listened for on iOS, where a window keeps what it was given', () => {
    let listened = false;
    const native = {
      Platform: { OS: 'ios' },
      AppState: {
        currentState: 'active',
        addEventListener: () => ((listened = true), { remove() {} }),
      },
    };
    withNative(native, () => onWindowFront(() => {}))();
    assert.equal(listened, false);
  });
});

describe('the OS and its version', () => {
  /*
   * What a service gates a feature on, and what each reads by default: the factories rather than
   * a provider, from a root injector with nothing provided.
   */
  const fromRoot = <T>(token: ProviderToken<T>) =>
    Injector.create({ providers: [{ provide: INJECTOR_SCOPE, useValue: 'root' }] }).get(token);

  it('is iOS and its major version on iOS', () => {
    const native = { Platform: { OS: 'ios', Version: '26.5' } };
    assert.equal(
      withNative(native, () => fromRoot(OS)),
      'ios',
    );
    assert.equal(
      withNative(native, () => fromRoot(OS_VERSION)),
      26,
    );
  });

  it('is Android and its API level on Android, whatever platform the engine was told', () => {
    // The engine's platform is still iOS here: `Platform.OS` is what the device says it is.
    const native = { Platform: { OS: 'android', Version: 35 } };
    assert.equal(
      withNative(native, () => fromRoot(OS)),
      'android',
    );
    assert.equal(
      withNative(native, () => fromRoot(OS_VERSION)),
      35,
    );
  });

  it("is Linux and its distribution's major version on Linux, and no version on a rolling release", () => {
    // The GTK host's Platform.Version is os-release's VERSION_ID, and empty where it has none.
    const native = { Platform: { OS: 'linux', Version: '24.04' } };
    assert.equal(
      withNative(native, () => fromRoot(OS)),
      'linux',
    );
    assert.equal(
      withNative(native, () => fromRoot(OS_VERSION)),
      24,
    );
    assert.equal(
      withNative({ Platform: { OS: 'linux', Version: '' } }, () => fromRoot(OS_VERSION)),
      null,
    );
  });

  it('follows the platform the engine renders as off a device, with no version', () => {
    assert.equal(fromRoot(OS), 'ios');
    assert.equal(fromRoot(OS_VERSION), null);
    registerPlatformComponents('android');
    try {
      assert.equal(fromRoot(OS), 'android');
    } finally {
      registerPlatformComponents('ios');
    }
  });
});
