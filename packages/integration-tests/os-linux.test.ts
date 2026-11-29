/**
 * Linux and Windows as OSes: the `OS` token says `'linux'` or `'windows'`, `DESKTOP` is true and
 * `APPLE` false, and the engine draws each with iOS's view names less the ones the desktop host has
 * none of, as on macOS.
 */
import assert from 'node:assert/strict';
import { after, afterEach, describe, it } from 'node:test';
import {
  Injector,
  type ProviderToken,
  signal,
  type StaticProvider,
  ɵINJECTOR_SCOPE as INJECTOR_SCOPE,
} from '@angular/core';
import {
  APPLE,
  DESKTOP,
  Dock,
  OS,
  Tray,
  Vibration,
  type NativeDock,
  type NativeTrayIcon,
} from '@ng-native/device';
import {
  isApplePlatform,
  nativePlatform,
  registerPlatformComponents,
  viewNameOf,
} from '@ng-native/fabric';
import { cleanup, injectService, settle } from '@ng-native/testing';

const element = (tag: string) => ({ nodeKind: 'element' as const, tag, parent: null });

/** What `token` answers in an app's root injector of its own, with `providers` in it. */
function read<T>(token: ProviderToken<T>, providers: StaticProvider[] = []): T {
  return Injector.create({
    providers: [{ provide: INJECTOR_SCOPE, useValue: 'root' }, ...providers],
  }).get(token);
}

for (const [os, name] of [
  ['linux', 'Linux'],
  ['windows', 'Windows'],
] as const) {
  describe(`the OS on ${name}`, () => {
    after(() => registerPlatformComponents('ios'));

    it(`is '${os}'`, () => {
      registerPlatformComponents(os);
      assert.equal(read(OS), os);
    });

    it('is a desktop, and not an Apple OS', () => {
      const providers = [{ provide: OS, useValue: os }];
      assert.equal(read(DESKTOP, providers), true);
      assert.equal(read(APPLE, providers), false);
      registerPlatformComponents(os);
      assert.equal(isApplePlatform(), false);
    });

    it('has nothing to vibrate, as on a Mac, where a phone does', () => {
      const motor = { vibrate: () => {}, cancel: () => {} };
      const on = (value: string) =>
        read(Vibration, [
          { provide: OS, useValue: value },
          { provide: Vibration.SOURCE, useValue: motor },
        ]).available();
      assert.equal(on(os), false);
      assert.equal(on('macos'), false);
      assert.equal(on('android'), true);
    });
  });

  describe(`the Dock and tray menus on ${name}`, () => {
    afterEach(cleanup);

    type Sent = { shortcut: { ctrl: boolean; meta: boolean } };
    const held = ({ shortcut }: Sent) => [shortcut.ctrl, shortcut.meta];

    it('reads mod as Ctrl in the Dock menu, where a Mac reads it as Cmd', () => {
      const sentOn = (value: string) => {
        let sent: unknown = null;
        const native: NativeDock = {
          setMenu: (entries) => void (sent = entries),
          bounce: () => 0,
          cancelBounce: () => {},
          subscribe: () => () => {},
        };
        read(Dock, [
          { provide: OS, useValue: value },
          { provide: Dock.SOURCE, useValue: native },
        ]).setMenu([{ label: 'Save', shortcut: 'mod+s', select: () => {} }]);
        return held((sent as Sent[])[0]!);
      };
      assert.deepEqual(sentOn(os), [true, false]);
      assert.deepEqual(sentOn('macos'), [false, true]);
    });

    it("reads mod as Ctrl in a tray icon's menu", async () => {
      let sent: readonly NativeTrayIcon[] = [];
      const tray = injectService(Tray, {
        providers: [
          { provide: OS, useValue: os },
          {
            provide: Tray.SOURCE,
            useValue: {
              setIcons: (icons: readonly NativeTrayIcon[]) => void (sent = icons),
              subscribe: () => () => {},
            },
          },
        ],
      });
      const menu = [{ label: 'Save', shortcut: 'mod+s', select: () => {} }];
      tray.add(signal({ menu, press: () => {} }));
      await settle();
      assert.deepEqual(held(sent[0]!.menu![0] as unknown as Sent), [true, false]);
    });
  });

  describe(`view names on ${name}`, () => {
    after(() => registerPlatformComponents('ios'));

    it("are iOS's, even after Android's, with the views only an iPhone has drawn as plain ones", () => {
      registerPlatformComponents('android');
      registerPlatformComponents(os);
      assert.equal(nativePlatform(), os);
      assert.equal(viewNameOf(element('switch')), 'Switch');
      assert.equal(viewNameOf(element('text-input')), 'TextInput');
      assert.equal(viewNameOf(element('refresh-control')), 'View');
      assert.equal(viewNameOf(element('input-accessory-view')), 'View');
      registerPlatformComponents('ios');
      assert.equal(viewNameOf(element('refresh-control')), 'PullToRefreshView');
    });
  });
}
