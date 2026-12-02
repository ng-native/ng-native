/**
 * The platform capabilities, driven through their source tokens.
 *
 * Every service reads its platform through a token whose default reaches React Native, so a test
 * overrides the token and gets the real service over a fake device. Nothing here needs a screen,
 * and nothing here would work off one either: `reactNative()` returns null in Node, which is what
 * makes every capability inert rather than broken.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  ErrorHandler,
  Injector,
  runInInjectionContext,
  signal,
  type Provider,
  type Type,
} from '@angular/core';
import { Engine, HostEngine } from '@ng-native/fabric';
import {
  COMPACT_WIDTH,
  Accessibility,
  AppState,
  ColorScheme,
  DeepLinks,
  Direction,
  HardwareBack,
  Keyboard,
  SCREEN_IN_FRONT,
  SafeArea,
  Screen,
  type KeyboardMetrics,
  currentConditions,
  deviceTokens,
  pathOf,
  watchConditions,
} from '@ng-native/device';
import * as device from '@ng-native/device';
import { reactNative } from '../device/src/react-native.ts';
import { cleanup, createFakeFabric, injectService } from '@ng-native/testing';
import { appStateSource } from '../device/src/app-state.ts';
import { deepLinkSource } from '../device/src/deep-links.ts';
import { colorSchemeSource } from '../device/src/color-scheme.ts';
import { directionSource } from '../device/src/direction.ts';
import { keyboardSource } from '../device/src/keyboard.ts';
import { screenSource } from '../device/src/screen.ts';

/** A service over a fake device. `useClass` is what puts `inject()` in an injection context. */
function build<T>(service: Type<T>, providers: Provider[]): T {
  return Injector.create({
    providers: [...providers, { provide: service, useClass: service, deps: [] }],
  }).get(service);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('off a device', () => {
  it('has no react native to reach, so every source is inert rather than broken', () => {
    assert.equal(reactNative(), null, 'Node has no CommonJS require in an ES module');
  });

  it('keeps its React Native loader to itself: an app imports react-native directly', () => {
    assert.equal('reactNative' in device, false);

    const keyboard = keyboardSource();
    assert.doesNotThrow(() => keyboard.dismiss());
    assert.doesNotThrow(() => keyboard.subscribe(() => {})());
    assert.equal(colorSchemeSource().current(), 'light');
    assert.equal(directionSource().current(), 'ltr');
    assert.equal(appStateSource().current(), 'active');
    assert.equal(screenSource().current().window.width, 0);
  });
});

describe('the keyboard', () => {
  it('reports what the platform said, as signals', () => {
    let emit: (metrics: { height: number; screenY?: number }) => void = () => {};
    const keyboard = build(Keyboard, [
      {
        provide: Keyboard.SOURCE,
        useValue: { subscribe: (fn: typeof emit) => ((emit = fn), () => {}), dismiss: () => {} },
      },
    ]);

    assert.equal(keyboard.visible(), false);
    emit({ height: 300, screenY: 500 });
    assert.equal(keyboard.height(), 300);
    assert.equal(keyboard.visible(), true);
    assert.equal(keyboard.metrics().screenY, 500, 'the geometry a layout needs, not just a flag');

    emit({ height: 0 });
    assert.equal(keyboard.visible(), false);
  });

  it('is where the platform said, where the source reports no motion', () => {
    let emit: (metrics: { height: number; screenY?: number }) => void = () => {};
    const keyboard = build(Keyboard, [
      {
        provide: Keyboard.SOURCE,
        useValue: { subscribe: (fn: typeof emit) => ((emit = fn), () => {}), dismiss: () => {} },
      },
    ]);
    assert.equal(keyboard.followsMotion, false);
    emit({ height: 300, screenY: 500 });
    assert.deepEqual(keyboard.position(), { height: 300, screenY: 500 });
  });

  it('follows every frame of the motion where the source reports one, and lands where it said', () => {
    let emit: (metrics: KeyboardMetrics) => void = () => {};
    let move: (frame: KeyboardMetrics | null) => void = () => {};
    let stopped = false;
    const injector = Injector.create({
      providers: [
        {
          provide: Keyboard.SOURCE,
          useValue: {
            subscribe: (fn: typeof emit) => ((emit = fn), () => {}),
            subscribeMotion: (fn: typeof move) => ((move = fn), () => (stopped = true)),
            dismiss: () => {},
          },
        },
        { provide: Keyboard, useClass: Keyboard, deps: [] },
      ],
    });
    const keyboard = injector.get(Keyboard);
    assert.equal(keyboard.followsMotion, true);

    move({ height: 0 });
    emit({ height: 300, screenY: 500, duration: 250 });
    assert.equal(keyboard.height(), 300, 'the metrics are where it is going');
    assert.equal(keyboard.position().height, 0, 'the position is where it is');
    move({ height: 120, screenY: 680 });
    assert.deepEqual(keyboard.position(), { height: 120, screenY: 680 });
    move(null);
    assert.deepEqual(keyboard.position(), { height: 300, screenY: 500, duration: 250 });

    (injector as Injector & { destroy(): void }).destroy();
    assert.equal(stopped, true, 'and the motion is let go with the service');
  });

  /*
   * React Native's `Keyboard.dismiss()` blurs the field its own `TextInput` component recorded as
   * focused in `TextInputState`, and a `text-input` here is the native component with no
   * `TextInput.js` around it: nothing is ever recorded, so that call alone blurs nothing on a
   * device. The engine knows the focused field from native's own focus events.
   */
  describe('dismissed', () => {
    function scene() {
      const fabric = createFakeFabric();
      const engine = new Engine(fabric, 1);
      const field = engine.createElement('text-input');
      const box = engine.createElement('view');
      engine.setProp(box, 'focusable', true);
      engine.appendChild(engine.root, field);
      engine.appendChild(engine.root, box);
      engine.commit();
      let dismissed = 0;
      const keyboard = build(Keyboard, [
        { provide: HostEngine, useValue: engine },
        {
          provide: Keyboard.SOURCE,
          useValue: { subscribe: () => () => {}, dismiss: () => dismissed++ },
        },
      ]);
      const focus = (on = fabric.committed[0]!) => fabric.emit(on, 'topFocus', {});
      const remove = () => {
        engine.removeChild(engine.root, field);
        engine.commit();
      };
      return {
        fabric,
        keyboard,
        focus,
        remove,
        box: () => fabric.committed[1]!,
        dismissed: () => dismissed,
      };
    }

    it('blurs the field that has the keyboard', () => {
      const s = scene();
      s.focus();
      s.keyboard.dismiss();
      assert.deepEqual(s.fabric.commands, [{ viewName: 'TextInput', name: 'blur', args: [] }]);
      assert.equal(s.dismissed(), 1, 'and still tells the platform source');
    });

    it('sends nothing when no field has the keyboard', () => {
      const s = scene();
      s.keyboard.dismiss();
      assert.deepEqual(s.fabric.commands, []);
      assert.equal(s.dismissed(), 1);
    });

    // A view takes focus from a hardware keyboard or a D-pad, and has no `blur` command to take.
    it('sends nothing when what has the focus is not a text input', () => {
      const s = scene();
      s.focus(s.box());
      s.keyboard.dismiss();
      assert.deepEqual(s.fabric.commands, []);
      assert.equal(s.dismissed(), 1);
    });

    // The field is out of the tree before its view is gone, so there is nothing left to blur.
    // That is why the docs say to call it while the field is still on screen.
    it('sends nothing once the focused field has left the tree', () => {
      const s = scene();
      s.focus();
      s.remove();
      s.keyboard.dismiss();
      assert.deepEqual(s.fabric.commands, []);
      assert.equal(s.dismissed(), 1);
    });
  });
});

describe('the back button', () => {
  it('passes the handler through, and its unsubscribe back', () => {
    let handler: (() => boolean) | null = null;
    const back = build(HardwareBack, [
      {
        provide: HardwareBack.SOURCE,
        useValue: {
          subscribe: (fn: () => boolean) => ((handler = fn), () => (handler = null)),
        },
      },
    ]);

    const stop = back.handle(() => true);
    assert.equal(handler!(), true, 'the platform asks, and this answers');
    stop();
    assert.equal(handler, null, 'and lets go');
  });

  it("asks a handler only while the caller's screen is in front, as it is when pressed", () => {
    let handler: (() => boolean) | null = null;
    const back = build(HardwareBack, [
      {
        provide: HardwareBack.SOURCE,
        useValue: { subscribe: (fn: () => boolean) => ((handler = fn), () => {}) },
      },
    ]);
    const inFront = signal(true);
    let asked = 0;
    const screen = Injector.create({
      providers: [{ provide: SCREEN_IN_FRONT, useValue: inFront }],
    });
    runInInjectionContext(screen, () => back.handle(() => (asked++, true)));

    inFront.set(false);
    assert.equal(handler!(), false, 'a covered screen leaves the press to the platform');
    assert.equal(asked, 0);
    inFront.set(true);
    assert.equal(handler!(), true, 'and is asked again once it is in front');
    assert.equal(asked, 1);
  });

  it('asks a handler subscribed where no screen is provided, as an app root is', () => {
    let handler: (() => boolean) | null = null;
    const back = build(HardwareBack, [
      {
        provide: HardwareBack.SOURCE,
        useValue: { subscribe: (fn: () => boolean) => ((handler = fn), () => {}) },
      },
    ]);
    runInInjectionContext(Injector.create({ providers: [] }), () => back.handle(() => true));
    assert.equal(handler!(), true);
  });
});

describe('deep links', () => {
  it("ignores the development client's own launch url", () => {
    // `expo run:ios` launches through this, and it is an instruction to Expo's launcher rather
    // than a path. Routed, it matches nothing and the app is blank on every dev launch - which
    // is exactly what it looked like the first time the canary ran on a simulator.
    assert.equal(
      pathOf(
        'dev.angularnative.canary://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081',
      ),
      null,
    );
    assert.equal(pathOf('canary://expo-development-client'), null);
    assert.equal(pathOf('canary://expo-development-client/?url=x'), null);
  });

  it('still routes a path that merely starts with something similar', () => {
    assert.equal(pathOf('canary://expo-development-clientele'), '/expo-development-clientele');
    assert.equal(
      pathOf('canary://settings/expo-development-client'),
      '/settings/expo-development-client',
    );
  });

  const source = (launch: string | null) => {
    let listener: ((url: string) => void) | null = null;
    return {
      deliver: (url: string) => listener?.(url),
      value: {
        launchUrl: () => Promise.resolve(launch),
        subscribe: (fn: (url: string) => void) => ((listener = fn), () => (listener = null)),
        open: () => {},
      },
    };
  };

  it('exports the platform source from the package entry, for a url that is not stripped to a path', async () => {
    // DeepLinks.subscribe hands over paths. An app that needs the whole address, scheme and query
    // included, reads the source itself, so the source has to be reachable from '@ng-native/device'.
    assert.equal(typeof device.deepLinkSource, 'function');
    const links = device.deepLinkSource();
    assert.equal(await links.launchUrl(), null);
    assert.doesNotThrow(() => links.subscribe(() => {})());
  });

  it("opens the app's own page in the system settings", () => {
    let opened = 0;
    const platform = { ...source(null).value, openSettings: () => void opened++ };
    build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform }]).openSettings();
    assert.equal(opened, 1);
  });

  it('hands the settings page asked for to the platform', () => {
    const pages: (string | undefined)[] = [];
    const platform = {
      ...source(null).value,
      openSettings: (page?: string) => void pages.push(page),
    };
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform }]);
    links.openSettings('notifications');
    links.openSettings();
    assert.deepEqual(pages, ['notifications', undefined]);
  });

  it('does nothing for settings over a source that cannot open them', () => {
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: source(null).value }]);
    assert.doesNotThrow(() => links.openSettings());
  });

  it('does nothing for settings off a device', () => {
    const stood = deepLinkSource();
    assert.equal(typeof stood.openSettings, 'function', 'the stand-in has every method');
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: stood }]);
    assert.doesNotThrow(() => links.openSettings());
  });

  it('reduces a url to the path the router can navigate to', () => {
    assert.equal(pathOf('canary://primitives'), '/primitives');
    assert.equal(pathOf('https://example.com/primitives'), '/primitives');
    assert.equal(pathOf('canary://'), '/');
    assert.equal(pathOf(null), null);
  });

  it('keeps the query and fragment of a web link with no path', () => {
    // A universal link is often the bare domain with an invite code on it.
    assert.equal(pathOf('https://example.com?invite=abc'), '/?invite=abc');
    assert.equal(pathOf('https://example.com#top'), '/#top');
    assert.equal(pathOf('https://example.com/join?invite=abc'), '/join?invite=abc');
  });

  it('finds the app path inside an Expo Go development url', () => {
    assert.equal(pathOf('exp://127.0.0.1:8081/--/detail'), '/detail');
    assert.equal(
      pathOf('exp://192.168.1.4:8081'),
      '/',
      'a dev url with no app path is the root, not a route named after the machine',
    );
  });

  it("leaves a /--/ in a query or a fragment to the app, and finds Expo Go's in the path", () => {
    assert.equal(pathOf('https://example.com/search?q=/--/x'), '/search?q=/--/x');
    assert.equal(pathOf('canary://notes?q=a/--/b'), '/notes?q=a/--/b');
    assert.equal(pathOf('canary://notes#a/--/b'), '/notes#a/--/b');
    assert.equal(pathOf('exp://127.0.0.1:8081?q=/--/x'), '/?q=/--/x');
    assert.equal(pathOf('exp://127.0.0.1:8081/--/detail?q=/--/x'), '/detail?q=/--/x');
    // Expo Go on iOS answers to schemes of its own beside exp://, and writes the same prefix.
    assert.equal(pathOf('host.exp.exponent://192.168.1.4:8081/--/detail'), '/detail');
  });

  it('does not deliver a launch at the root, which is where the app starts anyway', async () => {
    const platform = source('canary://');
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform.value }]);
    const seen: string[] = [];
    links.subscribe((path) => seen.push(path));
    await settle();
    assert.deepEqual(seen, []);
  });

  it('holds the launch url when nothing is listening yet', async () => {
    const platform = source('canary://users/7');
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform.value }]);
    await settle();
    assert.equal(links.initialUrl(), '/users/7', 'history can start there');
  });

  it('delivers the launch url as a link when the router got in first', async () => {
    const platform = source('canary://users/7');
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform.value }]);

    const seen: string[] = [];
    links.subscribe((path) => seen.push(path));
    await settle();

    assert.deepEqual(seen, ['/users/7'], 'the promise lost the race, and nothing was dropped');
    assert.equal(links.initialUrl(), null);
  });

  it('delivers the launch url to every listener, not only the last to subscribe', async () => {
    const platform = source('canary://users/7');
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform.value }]);

    const router: string[] = [];
    const app: string[] = [];
    links.subscribe((path) => router.push(path));
    links.subscribe((path) => app.push(path));
    await settle();

    assert.deepEqual(router, ['/users/7']);
    assert.deepEqual(app, ['/users/7']);
  });

  it('still delivers the launch url to a listener after another one stops', async () => {
    const platform = source('canary://users/7');
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform.value }]);

    const router: string[] = [];
    links.subscribe((path) => router.push(path));
    const stop = links.subscribe(() => {});
    stop();
    await settle();

    assert.deepEqual(router, ['/users/7'], 'the router was still listening');
    assert.equal(links.initialUrl(), null);
  });

  it('delivers the launch url to a function subscribed twice after one of them stops', async () => {
    const platform = source('canary://users/7');
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform.value }]);

    const seen: string[] = [];
    const follow = (path: string) => seen.push(path);
    links.subscribe(follow);
    const stop = links.subscribe(follow);
    stop();
    await settle();

    assert.deepEqual(seen, ['/users/7'], 'the first subscription was still listening');
  });

  it('delivers the launch url to every listener when one of them throws', async () => {
    const platform = source('canary://users/7');
    const errors: unknown[] = [];
    const links = build(DeepLinks, [
      { provide: DeepLinks.SOURCE, useValue: platform.value },
      { provide: ErrorHandler, useValue: { handleError: (error: unknown) => errors.push(error) } },
    ]);

    const failure = new Error('the app could not handle it');
    const router: string[] = [];
    links.subscribe(() => {
      throw failure;
    });
    links.subscribe((path) => router.push(path));
    await settle();

    assert.deepEqual(router, ['/users/7'], 'the router was listening too');
    assert.deepEqual(errors, [failure], 'the error is reported, not swallowed');
  });

  it('delivers the launch url to every listener when the ErrorHandler rethrows', async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const platform = source('canary://users/7');
    const links = build(DeepLinks, [
      { provide: DeepLinks.SOURCE, useValue: platform.value },
      {
        provide: ErrorHandler,
        useValue: {
          handleError: (error: unknown) => {
            throw error;
          },
        },
      },
    ]);

    const failure = new Error('the app could not handle it');
    const router: string[] = [];
    links.subscribe(() => {
      throw failure;
    });
    links.subscribe((path) => router.push(path));
    await settle();

    assert.deepEqual(router, ['/users/7'], 'the router was listening too');
    assert.equal(logged.mock.callCount(), 1, 'the error is still reported');
    assert.equal(logged.mock.calls[0]?.arguments[0], failure);
  });

  it("does not need the app's ErrorHandler until a listener throws", () => {
    // An app's handler that injects the router reaches DeepLinks through the location, so
    // DeepLinks asking for the handler as it is made would be a cycle at boot.
    const platform = source(null);
    const injector = Injector.create({
      providers: [
        { provide: DeepLinks.SOURCE, useValue: platform.value },
        { provide: DeepLinks, useClass: DeepLinks, deps: [] },
        {
          provide: ErrorHandler,
          useFactory: (links: DeepLinks) => ({ links, handleError: () => {} }),
          deps: [DeepLinks],
        },
      ],
    });
    assert.doesNotThrow(() => injector.get(ErrorHandler));
  });

  it('passes a link that arrives later through as a path', async () => {
    const platform = source(null);
    const links = build(DeepLinks, [{ provide: DeepLinks.SOURCE, useValue: platform.value }]);

    const seen: string[] = [];
    const stop = links.subscribe((path) => seen.push(path));
    platform.deliver('canary://settings');
    stop();
    platform.deliver('canary://ignored');

    assert.deepEqual(seen, ['/settings']);
  });
});

describe('the screen', () => {
  const sizes = (width: number, height: number) => ({
    window: { width, height },
    screen: { width, height },
  });

  /*
   * `Screen.window` reads the safe-area provider's measured frame, because on Android 15 an app
   * draws behind the system bars and `Dimensions` reports the area between them. Nothing reports
   * a frame in these tests, so `window` stays on its `Dimensions` fallback - which is what these
   * two are about. `screen-drawable.test.ts` covers the measured case.
   */
  const withoutAProvider = { provide: SafeArea, useFactory: () => new SafeArea() };

  it('is the size a test gives the engine as its conditions, and follows it', () => {
    // No React Native to ask under test: the engine was told the screen, for media queries.
    const app = injectService(Injector);
    const engine = app.get(HostEngine) as Engine;
    engine.updateConditions({ width: 390, height: 844, colorScheme: 'light' });
    const screen = app.get(Screen);
    assert.deepEqual(screen.window(), { width: 390, height: 844 });
    assert.equal(screen.orientation(), 'portrait');
    engine.updateConditions({ width: 844, height: 390, colorScheme: 'light' });
    assert.deepEqual(screen.window(), { width: 844, height: 390 });
    assert.equal(screen.orientation(), 'landscape');
  });

  it('calls a square window portrait, as a media query does', () => {
    const screen = build(Screen, [
      withoutAProvider,
      {
        provide: Screen.SOURCE,
        useValue: { current: () => sizes(500, 500), subscribe: () => () => {} },
      },
    ]);
    assert.equal(screen.orientation(), 'portrait');
  });

  it('derives orientation, and follows a rotation', () => {
    let emit: (value: ReturnType<typeof sizes>) => void = () => {};
    const screen = build(Screen, [
      withoutAProvider,
      {
        provide: Screen.SOURCE,
        useValue: {
          current: () => sizes(400, 800),
          subscribe: (fn: typeof emit) => ((emit = fn), () => {}),
        },
      },
    ]);

    assert.equal(screen.orientation(), 'portrait');
    assert.equal(screen.window().width, 400);

    emit(sizes(800, 400));
    assert.equal(screen.orientation(), 'landscape');
    assert.equal(screen.window().width, 800);
  });

  it('calls a phone compact and a tablet not, and changes its mind on a rotation', () => {
    // The branch a sidebar reads to decide whether it is a rail or a sheet. An iPad turned to
    // portrait is still a tablet, so this has to be about width rather than orientation - and it
    // has to follow, because on iPadOS a window can be resized without the device moving at all.
    let emit: (value: ReturnType<typeof sizes>) => void = () => {};
    const screen = build(Screen, [
      withoutAProvider,
      {
        provide: Screen.SOURCE,
        useValue: {
          current: () => sizes(402, 874),
          subscribe: (fn: typeof emit) => ((emit = fn), () => {}),
        },
      },
    ]);

    assert.equal(screen.compact(), true, 'a phone in portrait');

    emit(sizes(874, 402));
    assert.equal(screen.compact(), false, 'and the same phone on its side is not');

    emit(sizes(820, 1180));
    assert.equal(screen.compact(), false, 'an iPad in portrait, which is the case that matters');

    emit(sizes(COMPACT_WIDTH, 1024));
    assert.equal(screen.compact(), false, 'the boundary belongs to the roomy side');
  });
});

describe('the direction', () => {
  it('reports which way round the world is, as a signal and as a boolean', () => {
    // The one capability the cascade cannot answer for. `direction: rtl` mirrors the paint and
    // tells no one, so every decision made in TypeScript - which edge `align: 'start'` means,
    // which way a drag adds to a value - reads it from here instead. See `anchor.test.ts`.
    let emit: (value: 'ltr' | 'rtl') => void = () => {};
    const direction = build(Direction, [
      {
        provide: Direction.SOURCE,
        useValue: {
          current: () => 'rtl',
          subscribe: (fn: typeof emit) => ((emit = fn), () => {}),
        },
      },
    ]);
    assert.equal(direction.current(), 'rtl');
    assert.equal(direction.rtl(), true);

    // React Native cannot change its mind without a restart, but the browser source can - so the
    // signal follows the source rather than being read once.
    emit('ltr');
    assert.equal(direction.current(), 'ltr');
    assert.equal(direction.rtl(), false);
  });
});

describe('the colour scheme and the app state', () => {
  it('start where the platform is and follow it', () => {
    let scheme: (value: 'light' | 'dark') => void = () => {};
    const colors = build(ColorScheme, [
      {
        provide: ColorScheme.SOURCE,
        useValue: {
          current: () => 'dark',
          subscribe: (fn: typeof scheme) => ((scheme = fn), () => {}),
        },
      },
    ]);
    assert.equal(colors.current(), 'dark');
    scheme('light');
    assert.equal(colors.current(), 'light');

    let state: (value: 'active' | 'background') => void = () => {};
    const app = build(AppState, [
      {
        provide: AppState.SOURCE,
        useValue: {
          current: () => 'active',
          subscribe: (fn: typeof state) => ((state = fn), () => {}),
        },
      },
    ]);
    assert.equal(app.active(), true);
    state('background');
    assert.equal(app.active(), false);
    assert.equal(app.current(), 'background');
  });
});

describe("the Device page's test of a service on its own", () => {
  afterEach(cleanup);

  it('reads the scheme the source reports, through injectService', () => {
    const scheme = injectService(ColorScheme, {
      providers: [
        {
          provide: ColorScheme.SOURCE,
          useValue: { current: () => 'dark', subscribe: () => () => {} },
        },
      ],
    });

    assert.equal(scheme.current(), 'dark');
  });
});

describe('accessibility settings', () => {
  const platform = () => {
    let listener: (change: Record<string, boolean>) => void = () => {};
    const announced: string[] = [];
    return {
      announced,
      change: (value: Record<string, boolean>) => listener(value),
      value: {
        current: () =>
          Promise.resolve({ screenReader: true, reduceMotion: false, boldText: false }),
        subscribe: (fn: typeof listener) => ((listener = fn), () => {}),
        announce: (message: string) => announced.push(message),
      },
    };
  };

  it('assumes nothing is on until the platform answers', async () => {
    const fake = platform();
    const settings = build(Accessibility, [
      { provide: Accessibility.SOURCE, useValue: fake.value },
    ]);

    assert.equal(settings.screenReader(), false, 'the first paint cannot wait for a promise');
    await settle();
    assert.equal(settings.screenReader(), true);
  });

  it('changes one setting without disturbing the others', async () => {
    const fake = platform();
    const settings = build(Accessibility, [
      { provide: Accessibility.SOURCE, useValue: fake.value },
    ]);
    await settle();

    fake.change({ reduceMotion: true });
    assert.equal(settings.reduceMotion(), true);
    assert.equal(settings.screenReader(), true, 'still on; the event carried one key');

    settings.announce('nothing matched');
    assert.deepEqual(fake.announced, ['nothing matched']);
  });
});

describe('the tokens the device settles at startup', () => {
  it('offers the platform hairline, and nothing off a device', () => {
    // `1px` is a fat line on a 3x screen: a native divider is one physical pixel, which is a
    // third of a point. React Native works the number out; nothing here should second-guess it.
    // Off a device there is no answer, and inventing one would be a line of the wrong weight.
    assert.deepEqual(deviceTokens(), {});
  });
});

describe('the engine conditions', () => {
  it('start from the device and keep up with it', async () => {
    const updates: unknown[] = [];
    const classes = new Set<string>();
    const engine = {
      root: 'root',
      updateConditions: (conditions: unknown) => updates.push(conditions),
      addClass: (_: string, name: string) => classes.add(name),
      removeClass: (_: string, name: string) => classes.delete(name),
    };

    // Off a device every source is inert, so these are the neutral values an app starts at.
    const initial = currentConditions();
    assert.deepEqual(initial, {
      width: 0,
      height: 0,
      colorScheme: 'light',
      reducedMotion: false,
      fontScale: 1,
      pixelRatio: 1,
      direction: 'ltr',
      hover: 'none',
      anyHover: 'none',
      pointer: 'coarse',
      anyPointer: 'coarse',
    });

    const stop = watchConditions(engine);
    await settle();
    stop();
    assert.deepEqual(updates, [], 'nothing changed, so the engine was not disturbed');
    assert.deepEqual([...classes], [], 'a light start puts no dark class on the root');
  });
});
