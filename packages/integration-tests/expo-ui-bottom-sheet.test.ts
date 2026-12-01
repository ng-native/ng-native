/**
 * `UiBottomSheet`: one element for SwiftUI's sheet and Compose's, which are driven differently.
 * SwiftUI's stays in the tree and is presented by a prop; Compose's shows for as long as it is in
 * the tree. What is pinned here is what each platform is committed, which is all either reads.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { InjectionToken, Type } from '@angular/core';
import { Engine, registerPlatformComponents } from '@ng-native/fabric';
import { mount } from '@ng-native/platform';
import { registerExpoUiViews } from '@ng-native/expo';
import { createFakeFabric, type FakeFabricNode } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

interface Writable<T> {
  (): T;
  set(value: T): void;
}

interface Fixture {
  readonly open: Writable<boolean>;
  readonly fit: Writable<boolean>;
  readonly grabber: Writable<boolean | null | undefined>;
  readonly detents: Writable<readonly unknown[] | undefined>;
  readonly second: Writable<string>;
  readonly background: Writable<string | undefined>;
  readonly scrim: Writable<string | undefined>;
  readonly undismissable: Writable<boolean>;
  readonly interaction: Writable<unknown>;
  readonly modifiers: Writable<readonly { $type: string; [key: string]: unknown }[] | undefined>;
  dismissed(): number;
  heard(): number;
}

const all = (n: readonly FakeFabricNode[]): FakeFabricNode[] =>
  n.flatMap((x) => [x, ...all(x.children)]);

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

let Sheet: Type<Fixture>;
/** The component as the fixture compiled it: the class whose token its sheets inject. */
let UiBottomSheet: {
  readonly SOURCE: InjectionToken<unknown>;
  readonly TOOLBAR: InjectionToken<boolean>;
};
let Defaults: Type<{ readonly open: Writable<boolean> }>;
let Styled: Type<StyledFixture>;

interface StyledFixture {
  readonly open: Writable<boolean>;
  readonly classes: Writable<string>;
  readonly inline: Writable<string | undefined>;
  readonly background: Writable<string | undefined>;
}

before(async () => {
  const mod = await compileFixture('fixtures/expo-ui-bottom-sheet.ts');
  Sheet = mod['ExpoUiBottomSheetFixture'] as Type<Fixture>;
  UiBottomSheet = mod['UiBottomSheet'] as typeof UiBottomSheet;
  Defaults = mod['ExpoUiBottomSheetDefaultsFixture'] as typeof Defaults;
  Styled = mod['ExpoUiBottomSheetStyledFixture'] as typeof Styled;
});

after(() => {
  registerPlatformComponents('ios');
  registerExpoUiViews('ios');
});

/** What the sheet's `hide` was called on, and the promises it answered with, to settle by hand. */
function fakeHide() {
  const tags: number[] = [];
  const pending: (() => void)[] = [];
  return {
    tags,
    /** Finish the oldest `hide()` still animating. */
    finish: () => pending.shift()!(),
    functions: {
      hide(this: { nativeTag: number }) {
        tags.push(this.nativeTag);
        return new Promise<void>((resolve) => pending.push(resolve));
      },
    },
  };
}

async function boot<T = Fixture>(
  platform: 'ios' | 'android' | 'macos',
  options: { fixture?: Type<T>; functions?: unknown; toolbar?: boolean } = {},
) {
  registerPlatformComponents(platform);
  registerExpoUiViews(platform as 'ios' | 'android');
  const fabric = createFakeFabric();
  const app = mount(1, (options.fixture ?? Sheet) as Type<T>, fabric, {
    conditions: { width: 390, height: 844, colorScheme: 'light' },
    providers: [
      { provide: UiBottomSheet.SOURCE, useValue: 'functions' in options ? options.functions : {} },
      // Whether the build has SwiftUI's toolbar; left out, the component asks as it does on a device.
      ...(options.toolbar === undefined
        ? []
        : [{ provide: UiBottomSheet.TOOLBAR, useValue: options.toolbar }]),
    ],
    // Marks what went through the engine's colour conversion, which is RN's `processColor`.
    processColor: (value) => `processed ${String(value)}`,
  });
  await settled();
  const every = (pattern: RegExp) => all(fabric.committed).filter((n) => pattern.test(n.viewName));
  const named = (pattern: RegExp) => every(pattern)[0];
  const byId = (id: string) => all(fabric.committed).find((n) => n.props['testID'] === id);
  const instance = app.componentRef.instance as T;
  const pass = async () => {
    app.applicationRef.tick();
    await settled();
  };
  return { fabric, app, named, every, byId, instance, pass };
}

/** The `$type` of each modifier a node was committed with, against the modifier itself. */
function modifiersOf(node: FakeFabricNode): Record<string, Record<string, unknown>> {
  const modifiers = (node.props['modifiers'] ?? []) as { $type: string }[];
  return Object.fromEntries(modifiers.map((modifier) => [modifier.$type, modifier]));
}

describe('a bottom sheet on macOS, which the desktop host draws in SwiftUI as on iOS', () => {
  it('is the SwiftUI sheet, presented when the model opens, and no Compose sheet', async () => {
    const { named, every, instance, pass } = await boot('macos');
    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_BottomSheetView$/)?.props['isPresented'], true);
    assert.deepEqual(every(/ModalBottomSheetView$/), []);
  });
});

describe('a bottom sheet on iOS, which SwiftUI presents by a prop', () => {
  it('is in the tree while closed, not presented, with its content left out', async () => {
    const { named, byId } = await boot('ios');
    const sheet = named(/ExpoUI_BottomSheetView$/)!;
    assert.equal(sheet.props['isPresented'], false);
    assert.deepEqual(sheet.children, [], 'the content is mounted when it is presented');
    assert.equal(byId('first'), undefined);
  });

  it('is presented when the model opens, and stays in the tree when it closes', async () => {
    const { named, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['isPresented'], true);

    instance.open.set(false);
    await pass();
    const sheet = named(/ExpoUI_BottomSheetView$/);
    assert.ok(sheet, 'SwiftUI dismisses a sheet it still has');
    assert.equal(sheet.props['isPresented'], false);
  });

  it('wraps the content as @expo/ui does: a host, the sheet, a group and a view host', async () => {
    const { fabric, named, byId, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();

    const host = named(/ExpoUI_HostView$/)!;
    assert.equal(host.props['position'], 'absolute', 'so it takes no room where it is written');
    assert.equal(host.props['width'], 390);
    assert.equal(host.props['pointerEvents'], 'none');

    const element = all(fabric.committed).find((n) => n.children.includes(host))!;
    assert.equal(element.viewName, 'View', 'the element is a plain view around the wrapping');
    assert.equal(element.props['position'], 'absolute');

    const sheet = host.children[0]!;
    assert.match(sheet.viewName, /ExpoUI_BottomSheetView$/);
    const group = sheet.children[0]!;
    assert.match(group.viewName, /ExpoUI_GroupView$/);
    const hosted = group.children[0]!;
    assert.match(hosted.viewName, /ExpoUI_RNHostView$/);
    assert.equal(hosted.props['layoutRoot'], true, 'a sheet is a window of its own');
    assert.equal(hosted.children.length, 1, 'a view host holds one element');

    const body = hosted.children[0]!;
    assert.equal(body.viewName, 'View');
    assert.deepEqual(
      body.children.map((child) => [child.viewName, child.props['testID']]),
      [
        ['View', 'first'],
        ['View', 'second'],
      ],
      'the content is the components written inside the element',
    );
    assert.equal(byId('second')!.children[0]!.viewName, 'Paragraph');
    assert.equal(
      all([hosted]).some((n) => 'pointerEvents' in n.props),
      false,
      'the host takes no touch where it is written; the sheet, a window of its own, takes them',
    );
    assert.equal(
      all(fabric.committed).filter((n) => /BottomSheetView$/.test(n.viewName)).length,
      1,
      'the element itself is a plain view, not a second sheet',
    );
  });

  it('keeps the content the app s own: a change inside it is committed', async () => {
    const { fabric, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    instance.second.set('Deux');
    await pass();
    assert.ok(all(fabric.committed).some((n) => n.props['text'] === 'Deux'));
  });

  it('takes a native dismissal back into the model', async () => {
    const { fabric, app, named, instance } = await boot('ios');
    instance.open.set(true);
    app.applicationRef.tick();
    await settled();

    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topIsPresentedChange', { isPresented: false });
    app.applicationRef.tick();
    await settled();

    assert.equal(instance.open(), false);
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['isPresented'], false);
  });

  it('keeps the content until SwiftUI has dismissed it, then says so once', async () => {
    const { fabric, named, byId, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topIsPresentedChange', { isPresented: false });
    await pass();
    assert.ok(byId('first'), 'the sheet is still sliding away, with its content in it');
    assert.equal(instance.dismissed(), 0);

    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
    await pass();
    assert.equal(byId('first'), undefined);
    assert.equal(instance.dismissed(), 1);
    assert.ok(named(/ExpoUI_BottomSheetView$/), 'the sheet itself stays');
  });

  it('takes a swipe as SwiftUI reports one: dismissed first, then no longer presented', async () => {
    const { fabric, named, byId, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();

    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topIsPresentedChange', { isPresented: false });
    await pass();
    assert.equal(instance.open(), false);
    assert.equal(byId('first'), undefined, 'the sheet has gone, and its content with it');
    assert.equal(instance.dismissed(), 1);
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['isPresented'], false);

    instance.open.set(true);
    await pass();
    assert.ok(byId('first'), 'and it opens again');
  });

  it('says it was dismissed when the model closed it too', async () => {
    const { fabric, named, byId, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    instance.open.set(false);
    await pass();
    assert.ok(byId('first'));

    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
    await pass();
    assert.equal(byId('first'), undefined);
    assert.equal(instance.dismissed(), 1);
  });

  it('opens again after a dismissal, with its content back', async () => {
    const { fabric, named, byId, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    instance.open.set(false);
    await pass();
    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
    await pass();

    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['isPresented'], true);
    assert.ok(byId('first'));
    assert.ok(byId('second'));
  });

  it('keeps the content of a sheet opened again before SwiftUI finished dismissing it', async () => {
    const { fabric, named, byId, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    instance.open.set(false);
    await pass();
    instance.open.set(true);
    await pass();

    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
    await pass();
    assert.ok(byId('first'), 'it is presented again, so it keeps what it presents');
    assert.equal(instance.dismissed(), 0);
  });

  it('rests at half and full height, or at the height of its content', async () => {
    const { fabric, named, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();

    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], false);
    assert.deepEqual(modifiersOf(named(/ExpoUI_GroupView$/)!)['presentationDetents'], {
      $type: 'presentationDetents',
      detents: ['medium', 'large'],
    });
    const filling = named(/ExpoUI_RNHostView$/)!;
    assert.ok(!filling.props['matchContents'], 'it fills the height SwiftUI gives it');
    assert.ok(!filling.props['matchContentsHorizontal']);
    assert.ok(!filling.props['matchContentsVertical']);
    assert.ok(!filling.props['expoInternalSizeFromChildren']);
    assert.equal(filling.children[0]!.props['flexGrow'], 1);
    assert.equal(filling.children[0]!.props['height'], 0);

    instance.fit.set(true);
    await pass();
    assert.equal(
      named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'],
      false,
      'a view host takes its sizing as it mounts, so the sheet on screen keeps its own',
    );
    assert.ok(!named(/ExpoUI_RNHostView$/)!.props['matchContents']);

    instance.open.set(false);
    await pass();
    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
    await pass();
    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], true);
    const modifiers = modifiersOf(named(/ExpoUI_GroupView$/)!);
    assert.equal('presentationDetents' in modifiers, false, 'SwiftUI s sheet measures the detent');
    assert.equal(modifiers['presentationSizing']?.['sizing'], 'fitted', 'for an iPad');
    const fitted = named(/ExpoUI_RNHostView$/)!;
    assert.equal(fitted.props['matchContents'], true);
    assert.equal(fitted.props['matchContentsHorizontal'], true);
    assert.equal(fitted.props['matchContentsVertical'], true);
    assert.equal(fitted.props['expoInternalSizeFromChildren'], true);
    assert.equal(fitted.children[0]!.props['width'], 390, 'as wide as the window');
    assert.ok(!fitted.children[0]!.props['flexGrow']);
  });

  it('follows the window when it turns', async () => {
    const { app, named, instance, pass } = await boot('ios', { fixture: Defaults });
    assert.equal(instance.open(), true);
    app.engine.updateConditions({ width: 844, height: 390, colorScheme: 'light' });
    await pass();
    assert.equal(named(/ExpoUI_HostView$/)!.props['width'], 844);
    assert.equal(named(/ExpoUI_RNHostView$/)!.children[0]!.props['width'], 844);
  });

  it('leaves an event from its content alone, and keeps its own from a listener around it', async () => {
    const { fabric, named, byId, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();

    // As a modal in the content sends when it closes.
    fabric.emit(byId('first')!, 'topDismiss', {});
    fabric.emit(byId('first')!, 'topIsPresentedChange', { isPresented: false });
    await pass();
    assert.equal(instance.open(), true);
    assert.ok(byId('first'), 'the sheet was not dismissed');
    // `topDismiss` is a modal's own, delivered to it alone, so only the other one travels on.
    assert.equal(instance.heard(), 1, 'and the event went on its way');

    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topIsPresentedChange', { isPresented: false });
    fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
    await pass();
    assert.equal(instance.open(), false);
    assert.equal(instance.heard(), 1, 'the sheet s own events are not the app s to hear');
  });

  const detentsOf = (group: FakeFabricNode) =>
    modifiersOf(group)['presentationDetents']?.['detents'];

  for (const detents of [
    ['medium'],
    [{ fraction: 0.4 }, 'large'],
    [{ height: 320 }, { fraction: 0.8 }],
  ] as const) {
    it(`rests at the detents it is given: ${JSON.stringify(detents)}`, async () => {
      const { named, instance, pass } = await boot('ios');
      instance.detents.set(detents);
      instance.open.set(true);
      await pass();
      assert.deepEqual(modifiersOf(named(/ExpoUI_GroupView$/)!)['presentationDetents'], {
        $type: 'presentationDetents',
        detents,
      });
      assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], false);
      const hosted = named(/ExpoUI_RNHostView$/)!;
      assert.ok(!hosted.props['matchContents'], 'the content fills the detent');
      assert.equal(hosted.children[0]!.props['flexGrow'], 1);
    });
  }

  it('rests at its detents rather than fitting its content, where it is given both', async () => {
    const { named, instance, pass } = await boot('ios');
    instance.fit.set(true);
    instance.detents.set(['medium']);
    instance.open.set(true);
    await pass();
    const modifiers = modifiersOf(named(/ExpoUI_GroupView$/)!);
    assert.deepEqual(modifiers['presentationDetents']?.['detents'], ['medium']);
    assert.equal('presentationSizing' in modifiers, false);
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], false);
    assert.ok(!named(/ExpoUI_RNHostView$/)!.props['matchContents']);
  });

  it('follows its detents while it is open, back to half and full when they go', async () => {
    const { named, instance, pass } = await boot('ios');
    instance.detents.set(['medium']);
    instance.open.set(true);
    await pass();
    const host = named(/ExpoUI_RNHostView$/)!.reactTag;

    instance.detents.set([{ fraction: 0.3 }, 'large']);
    await pass();
    assert.deepEqual(detentsOf(named(/ExpoUI_GroupView$/)!), [{ fraction: 0.3 }, 'large']);
    assert.equal(named(/ExpoUI_RNHostView$/)!.reactTag, host, 'the content stays as it is');

    instance.detents.set(undefined);
    await pass();
    assert.deepEqual(detentsOf(named(/ExpoUI_GroupView$/)!), ['medium', 'large']);

    instance.detents.set(['large']);
    await pass();
    assert.deepEqual(detentsOf(named(/ExpoUI_GroupView$/)!), ['large']);

    instance.detents.set([]);
    await pass();
    assert.deepEqual(detentsOf(named(/ExpoUI_GroupView$/)!), ['medium', 'large'], 'none is unset');
  });

  it('decides between its content and its detents as it opens, not while open', async () => {
    const { fabric, named, instance, pass } = await boot('ios');
    const reopen = async () => {
      instance.open.set(false);
      await pass();
      fabric.emit(named(/ExpoUI_BottomSheetView$/)!, 'topDismiss', {});
      await pass();
      instance.open.set(true);
      await pass();
    };
    instance.fit.set(true);
    instance.open.set(true);
    await pass();

    instance.detents.set(['medium']);
    await pass();
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], true);
    assert.equal(detentsOf(named(/ExpoUI_GroupView$/)!), undefined, 'still sized to its content');
    assert.equal(named(/ExpoUI_RNHostView$/)!.props['matchContents'], true);

    await reopen();
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], false);
    assert.deepEqual(detentsOf(named(/ExpoUI_GroupView$/)!), ['medium']);

    instance.detents.set(undefined);
    await pass();
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], false);
    assert.deepEqual(detentsOf(named(/ExpoUI_GroupView$/)!), ['medium', 'large']);

    await reopen();
    assert.equal(named(/ExpoUI_BottomSheetView$/)!.props['fitToContents'], true, 'fitted again');
    assert.equal(detentsOf(named(/ExpoUI_GroupView$/)!), undefined);
  });

  it('shows the grabber unless told not to', async () => {
    const { named, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    const indicator = () => modifiersOf(named(/ExpoUI_GroupView$/)!)['presentationDragIndicator'];
    assert.deepEqual(indicator(), { $type: 'presentationDragIndicator', visibility: 'visible' });

    instance.grabber.set(false);
    await pass();
    assert.deepEqual(indicator(), { $type: 'presentationDragIndicator', visibility: 'hidden' });
  });

  it('sends SwiftUI none of Compose s props', async () => {
    const { named, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    const sheet = named(/ExpoUI_BottomSheetView$/)!;
    assert.equal('showDragHandle' in sheet.props, false);
    assert.equal('skipPartiallyExpanded' in sheet.props, false);
    assert.equal('sheetGesturesEnabled' in sheet.props, false);
    assert.equal('properties' in sheet.props, false);
  });

  it('gives the sheet its background colour as a presentation background, converted as any colour', async () => {
    // Below the large detent iOS 26 draws a sheet as glass; an app wanting it opaque needs this.
    const { named, every, instance, pass } = await boot('ios');
    instance.background.set('#1c1c1e');
    instance.open.set(true);
    await pass();
    const [group] = every(/ExpoUI_GroupView$/);
    assert.deepEqual(modifiersOf(group!)['presentationBackground'], {
      $type: 'presentationBackground',
      style: { type: 'color', color: 'processed #1c1c1e' },
      // The shape `@expo/ui` before 57.0.17 reads, Expo Go's among them.
      color: 'processed #1c1c1e',
    });
    assert.equal(
      'containerColor' in named(/ExpoUI_BottomSheetView$/)!.props,
      false,
      'Compose only',
    );
  });

  it('sends SwiftUI no scrim colour, which it has no prop or modifier for', async () => {
    const { named, every, instance, pass } = await boot('ios');
    instance.scrim.set('rgba(0, 0, 0, 0.8)');
    instance.open.set(true);
    await pass();
    assert.equal('scrimColor' in named(/ExpoUI_BottomSheetView$/)!.props, false);
    const [group] = every(/ExpoUI_GroupView$/);
    assert.equal(JSON.stringify(group!.props).includes('0.8'), false);
  });

  it('follows a background colour changed while it is open, and drops it once it is cleared', async () => {
    const { every, instance, pass } = await boot('ios');
    instance.background.set('#1c1c1e');
    instance.open.set(true);
    await pass();
    instance.background.set('rebeccapurple');
    await pass();
    const background = () => modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationBackground'];
    assert.deepEqual(background()?.['style'], { type: 'color', color: 'processed rebeccapurple' });

    instance.background.set(undefined);
    await pass();
    assert.equal(background(), undefined, 'the sheet is drawn as the system draws it again');
    assert.ok(
      modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationDetents'],
      'and kept the rest',
    );

    // An attribute written with no value: no colour, rather than one native cannot read.
    instance.background.set('');
    await pass();
    assert.equal(background(), undefined, 'an empty colour is none');
  });
});

describe('a bottom sheet on iOS that the user cannot dismiss, or that lets the screen behind it be used', () => {
  it('stays up against a swipe where interactive dismissal is disabled, and goes again once it is not', async () => {
    const { every, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    const dismissal = () =>
      modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['interactiveDismissDisabled'];
    assert.equal(dismissal(), undefined, 'SwiftUI decides, as it does for any sheet');

    instance.undismissable.set(true);
    await pass();
    assert.deepEqual(dismissal(), { $type: 'interactiveDismissDisabled', isDisabled: true });
    assert.ok(modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationDetents'], 'and the rest');

    instance.undismissable.set(false);
    await pass();
    assert.equal(dismissal(), undefined, 'a swipe dismisses it again');
  });

  it('is undismissable as it opens, sized to its content or not', async () => {
    for (const fit of [false, true]) {
      const { every, instance, pass } = await boot('ios');
      instance.fit.set(fit);
      instance.undismissable.set(true);
      instance.open.set(true);
      await pass();
      assert.deepEqual(
        modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['interactiveDismissDisabled'],
        { $type: 'interactiveDismissDisabled', isDisabled: true },
        fit ? 'fitted' : 'at its detents',
      );
    }
  });

  for (const [given, expected] of [
    ['automatic', { interactionType: 'automatic' }],
    ['enabled', { interactionType: 'enabled' }],
    ['disabled', { interactionType: 'disabled' }],
    [{ upThrough: 'medium' }, { interactionType: 'enabledUpThrough', detent: 'medium' }],
    [
      { upThrough: { height: 200 } },
      { interactionType: 'enabledUpThrough', detent: { height: 200 } },
    ],
    [
      { upThrough: { fraction: 0.4 } },
      { interactionType: 'enabledUpThrough', detent: { fraction: 0.4 } },
    ],
  ] as const) {
    it(`lets the screen behind it take touches as @expo/ui says it: ${JSON.stringify(given)}`, async () => {
      const { every, instance, pass } = await boot('ios');
      instance.detents.set(['medium', 'large']);
      instance.interaction.set(given);
      instance.open.set(true);
      await pass();
      const interaction = () =>
        modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationBackgroundInteraction'];
      assert.deepEqual(interaction(), { $type: 'presentationBackgroundInteraction', ...expected });

      instance.interaction.set(undefined);
      await pass();
      assert.equal(interaction(), undefined, 'cleared, SwiftUI decides again');
    });
  }

  it('follows a background interaction changed while it is open', async () => {
    const { every, instance, pass } = await boot('ios');
    instance.open.set(true);
    await pass();
    const interaction = () =>
      modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationBackgroundInteraction'];
    assert.equal(interaction(), undefined);
    instance.interaction.set({ upThrough: 'medium' });
    await pass();
    assert.equal(interaction()?.['interactionType'], 'enabledUpThrough');
    instance.interaction.set('disabled');
    await pass();
    assert.deepEqual(interaction(), {
      $type: 'presentationBackgroundInteraction',
      interactionType: 'disabled',
    });
  });

  it('puts the modifiers it is given beside its own, on the group SwiftUI reads them from', async () => {
    const { every, instance, pass } = await boot('ios', { toolbar: false });
    instance.undismissable.set(true);
    instance.modifiers.set([{ $type: 'presentationCornerRadius', cornerRadius: 24 }]);
    instance.open.set(true);
    await pass();
    const types = () =>
      ((every(/ExpoUI_GroupView$/)[0]!.props['modifiers'] ?? []) as { $type: string }[]).map(
        (modifier) => modifier.$type,
      );
    assert.deepEqual(types(), [
      'presentationDetents',
      'presentationDragIndicator',
      'interactiveDismissDisabled',
      'presentationCornerRadius',
    ]);
    assert.deepEqual(modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationCornerRadius'], {
      $type: 'presentationCornerRadius',
      cornerRadius: 24,
    });

    instance.modifiers.set(undefined);
    await pass();
    assert.deepEqual(types(), [
      'presentationDetents',
      'presentationDragIndicator',
      'interactiveDismissDisabled',
    ]);
  });

  it('puts the modifiers it is given inside the navigation stack, which resets the safe area', async () => {
    const { every, instance, pass } = await boot('ios', { toolbar: true });
    const ignore = { $type: 'ignoreSafeArea', regions: 'all', edges: 'bottom' };
    const corner = { $type: 'presentationCornerRadius', cornerRadius: 0 };
    instance.modifiers.set([ignore, corner]);
    instance.open.set(true);
    await pass();
    const group = () => every(/ExpoUI_GroupView$/)[0]!;
    const layers = () => every(/ExpoUI_ZStackView$/)[0]!;
    const types = (node: FakeFabricNode) =>
      ((node.props['modifiers'] ?? []) as { $type: string }[]).map((modifier) => modifier.$type);
    assert.ok(
      every(/ExpoUI_NavigationStackView$/)[0],
      'a build with the toolbar stacks the content',
    );
    assert.ok(
      group().children.some((child) => /NavigationStackView$/.test(child.viewName)),
      'the group is outside the stack',
    );
    assert.deepEqual(
      types(group()),
      ['presentationDetents', 'presentationDragIndicator'],
      'the sheet s own stay on the group',
    );
    assert.deepEqual(
      layers().props['modifiers'],
      [ignore, corner],
      'and the given ones are inside',
    );

    instance.modifiers.set([corner]);
    await pass();
    assert.deepEqual(layers().props['modifiers'], [corner], 'a change is followed');

    instance.modifiers.set(undefined);
    await pass();
    assert.equal(layers().props['modifiers'], null, 'and none is left once they go');
    assert.deepEqual(types(group()), ['presentationDetents', 'presentationDragIndicator']);
  });

  it('puts the modifiers it is given on the group where it is sized to its content', async () => {
    const { every, instance, pass } = await boot('ios', { toolbar: true });
    const ignore = { $type: 'ignoreSafeArea', regions: 'all', edges: 'bottom' };
    instance.fit.set(true);
    instance.modifiers.set([ignore]);
    instance.open.set(true);
    await pass();
    assert.equal(every(/ExpoUI_NavigationStackView$/).length, 0, 'there is no stack to reset it');
    assert.deepEqual(modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['ignoreSafeArea'], ignore);
  });
});

describe('a bottom sheet on Android, which Compose shows while it is in the tree', () => {
  it('is not in the tree while closed', async () => {
    const { every, byId } = await boot('android');
    assert.deepEqual(every(/ExpoUI_/), []);
    assert.equal(byId('first'), undefined);
  });

  it('is in the tree while open, wrapped as @expo/ui wraps it, with no SwiftUI group', async () => {
    const { named, every, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();

    const host = named(/ExpoUI_HostView$/)!;
    assert.equal(host.props['position'], 'absolute');
    assert.equal(host.props['pointerEvents'], 'none');
    const sheet = host.children[0]!;
    assert.match(sheet.viewName, /ExpoUI_ModalBottomSheetView$/);
    assert.equal('isPresented' in sheet.props, false, 'Compose has no such prop');
    assert.equal('fitToContents' in sheet.props, false);
    assert.deepEqual(every(/GroupView$/), []);

    const hosted = sheet.children[0]!;
    assert.match(hosted.viewName, /ExpoUI_RNHostView$/);
    assert.equal(hosted.props['layoutRoot'], true);
    assert.equal(hosted.children.length, 1);
    assert.deepEqual(
      hosted.children[0]!.children.map((child) => child.props['testID']),
      ['first', 'second'],
    );
  });

  it('leaves the tree when the model closes it, and says it was dismissed', async () => {
    const { every, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();
    instance.open.set(false);
    await pass();
    await pass();
    assert.deepEqual(every(/ExpoUI_/), []);
    assert.equal(instance.dismissed(), 1);
  });

  it('takes a native dismissal back into the model, and leaves the tree', async () => {
    const { fabric, named, every, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();

    fabric.emit(named(/ExpoUI_ModalBottomSheetView$/)!, 'topDismissRequest', {});
    await pass();
    await pass();
    assert.equal(instance.open(), false);
    assert.deepEqual(every(/ExpoUI_/), []);
    assert.equal(instance.dismissed(), 1);
  });

  it('leaves an event from its content alone, and keeps its own from a listener around it', async () => {
    const { fabric, named, byId, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();

    fabric.emit(byId('first')!, 'topDismissRequest', {});
    await pass();
    assert.equal(instance.open(), true);
    assert.equal(instance.heard(), 1);

    fabric.emit(named(/ExpoUI_ModalBottomSheetView$/)!, 'topDismissRequest', {});
    await pass();
    assert.equal(instance.open(), false);
    assert.equal(instance.heard(), 1);
  });

  it('opens again after a dismissal, with its content back', async () => {
    const { fabric, named, byId, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();
    fabric.emit(named(/ExpoUI_ModalBottomSheetView$/)!, 'topDismissRequest', {});
    await pass();
    await pass();

    instance.open.set(true);
    await pass();
    assert.ok(named(/ExpoUI_ModalBottomSheetView$/));
    assert.ok(byId('first'));
    assert.ok(byId('second'));
  });

  it('slides a sheet the model closed away before taking it out of the tree', async () => {
    const hide = fakeHide();
    const { named, instance, pass } = await boot('android', { functions: hide.functions });
    instance.open.set(true);
    await pass();
    const tag = named(/ExpoUI_ModalBottomSheetView$/)!.reactTag;

    instance.open.set(false);
    await pass();
    assert.deepEqual(hide.tags, [tag], 'the sheet on screen is the one asked to hide');
    assert.ok(named(/ExpoUI_ModalBottomSheetView$/), 'in the tree while it slides away');
    assert.equal(instance.dismissed(), 0);

    hide.finish();
    await pass();
    await pass();
    assert.equal(named(/ExpoUI_ModalBottomSheetView$/), undefined);
    assert.equal(instance.dismissed(), 1);
  });

  it('shows a sheet opened again while it was sliding away', async () => {
    const hide = fakeHide();
    const { named, byId, instance, pass } = await boot('android', { functions: hide.functions });
    instance.open.set(true);
    await pass();
    const hidden = named(/ExpoUI_ModalBottomSheetView$/)!.reactTag;
    instance.open.set(false);
    await pass();
    instance.open.set(true);
    await pass();

    hide.finish();
    await pass();
    await pass();
    await pass();
    const shown = named(/ExpoUI_ModalBottomSheetView$/);
    assert.ok(shown, 'the model says open');
    assert.notEqual(shown.reactTag, hidden, 'a new sheet: Compose hid the one it was asked to');
    assert.ok(byId('first'));
    assert.equal(instance.dismissed(), 0, 'it never closed, as far as the app can tell');
  });

  it('leaves the tree when hiding fails, rather than staying on screen', async () => {
    const functions = { hide: () => Promise.reject(new Error('no such view')) };
    const { every, instance, pass } = await boot('android', { functions });
    instance.open.set(true);
    await pass();
    instance.open.set(false);
    await pass();
    await pass();
    assert.deepEqual(every(/ExpoUI_/), []);
    assert.equal(instance.dismissed(), 1);
  });

  for (const [what, functions] of [
    ['has no hide, as an older @expo/ui has none', {}],
    [
      'throws from hide',
      {
        hide: () => {
          throw new Error('no view with that tag');
        },
      },
    ],
  ] as const) {
    it(`leaves the tree at once where the module ${what}`, async () => {
      const { every, instance, pass } = await boot('android', { functions });
      instance.open.set(true);
      await pass();
      instance.open.set(false);
      await pass();
      assert.deepEqual(every(/ExpoUI_/), []);
      assert.equal(instance.dismissed(), 1);
    });
  }

  it('opens at half height and drags to full, or opens at the height of its content', async () => {
    const { named, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_ModalBottomSheetView$/)!.props['skipPartiallyExpanded'], false);
    const filling = named(/ExpoUI_RNHostView$/)!;
    assert.ok(!filling.props['matchContents']);
    assert.equal(filling.children[0]!.props['flexGrow'], 1);
    assert.equal(filling.children[0]!.props['height'], 0);

    instance.open.set(false);
    await pass();
    await pass();
    instance.fit.set(true);
    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_ModalBottomSheetView$/)!.props['skipPartiallyExpanded'], true);
    const fitted = named(/ExpoUI_RNHostView$/)!;
    assert.equal(fitted.props['matchContents'], true);
    assert.equal(fitted.props['expoInternalSizeFromChildren'], true);
    assert.equal(fitted.children[0]!.props['width'], 390);
  });

  for (const fit of [false, true]) {
    it(`takes detents and commits nothing for them, ${fit ? 'fitted' : 'at half height'}`, async () => {
      const committed = async (detents: readonly unknown[] | undefined) => {
        const { named, every, instance, pass } = await boot('android');
        instance.fit.set(fit);
        instance.detents.set(detents);
        instance.open.set(true);
        await pass();
        const sheet = () => {
          const hosted = named(/ExpoUI_RNHostView$/)!;
          return [
            named(/ExpoUI_HostView$/)!.props,
            named(/ExpoUI_ModalBottomSheetView$/)!.props,
            hosted.props,
            hosted.children[0]!.props,
            every(/ExpoUI_/).map((n) => n.viewName.replace(/^.*ExpoUI_/, '')),
          ];
        };
        return { sheet, instance, pass };
      };
      const without = await committed(undefined);
      const withDetents = await committed(['large', { fraction: 0.4 }]);
      assert.deepEqual(withDetents.sheet(), without.sheet());
      assert.equal(JSON.stringify(withDetents.sheet()).includes('etent'), false);

      const before = JSON.stringify(withDetents.sheet());
      withDetents.instance.detents.set(['medium']);
      await withDetents.pass();
      withDetents.instance.detents.set(undefined);
      await withDetents.pass();
      assert.equal(JSON.stringify(withDetents.sheet()), before, 'nor for a change while open');
    });
  }

  it('shows the drag handle unless told not to, under Compose s name for it', async () => {
    const { named, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_ModalBottomSheetView$/)!.props['showDragHandle'], true);
    assert.equal('modifiers' in named(/ExpoUI_ModalBottomSheetView$/)!.props, false);

    instance.grabber.set(false);
    await pass();
    assert.equal(named(/ExpoUI_ModalBottomSheetView$/)!.props['showDragHandle'], false);
  });

  for (const unset of [null, undefined]) {
    it(`shows the drag handle for a showDragIndicator bound to ${unset}, as an unbound one does`, async () => {
      const { named, instance, pass } = await boot('android');
      instance.grabber.set(false);
      instance.open.set(true);
      await pass();
      instance.grabber.set(unset);
      await pass();
      assert.equal(named(/ExpoUI_ModalBottomSheetView$/)!.props['showDragHandle'], true);
    });
  }

  it("gives the sheet its background colour as Compose's container colour, and drops it once cleared", async () => {
    const { named, instance, pass } = await boot('android');
    instance.background.set('#1c1c1e');
    instance.open.set(true);
    await pass();
    const sheet = () => named(/ExpoUI_ModalBottomSheetView$/)!;
    assert.equal(sheet().props['containerColor'], 'processed #1c1c1e');
    assert.equal('modifiers' in sheet().props, false, 'no SwiftUI modifier on Compose');

    instance.background.set('red');
    await pass();
    assert.equal(sheet().props['containerColor'], 'processed red');

    instance.background.set(undefined);
    await pass();
    assert.equal(
      sheet().props['containerColor'] ?? undefined,
      undefined,
      'Material colours it again',
    );
  });

  it("gives the sheet its scrim colour as Compose's, converted as any colour, and drops it once cleared", async () => {
    const { named, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();
    const sheet = () => named(/ExpoUI_ModalBottomSheetView$/)!;
    assert.equal(sheet().props['scrimColor'] ?? undefined, undefined, "Material's scrim");

    instance.scrim.set('rgba(0, 0, 0, 0.8)');
    await pass();
    assert.equal(sheet().props['scrimColor'], 'processed rgba(0, 0, 0, 0.8)');

    instance.scrim.set('#000000cc');
    await pass();
    assert.equal(sheet().props['scrimColor'], 'processed #000000cc');

    instance.scrim.set(undefined);
    await pass();
    assert.equal(sheet().props['scrimColor'], null, "Material's scrim again");
  });

  it('opens with the scrim colour it was given', async () => {
    const { named, instance, pass } = await boot('android');
    instance.scrim.set('#000000cc');
    instance.open.set(true);
    await pass();
    assert.equal(named(/ExpoUI_ModalBottomSheetView$/)!.props['scrimColor'], 'processed #000000cc');
  });
});

describe('a bottom sheet on Android that the user cannot dismiss', () => {
  it('turns off the swipe, the back button and a tap outside, and turns them on again', async () => {
    const { named, instance, pass } = await boot('android');
    instance.open.set(true);
    await pass();
    const sheet = () => named(/ExpoUI_ModalBottomSheetView$/)!.props;
    assert.equal(sheet()['sheetGesturesEnabled'], true);
    assert.deepEqual(sheet()['properties'], {
      shouldDismissOnBackPress: true,
      shouldDismissOnClickOutside: true,
    });

    instance.undismissable.set(true);
    await pass();
    assert.equal(sheet()['sheetGesturesEnabled'], false);
    assert.deepEqual(sheet()['properties'], {
      shouldDismissOnBackPress: false,
      shouldDismissOnClickOutside: false,
    });

    // Committed as true rather than left out: a prop left out keeps its old native value.
    instance.undismissable.set(false);
    await pass();
    assert.equal(sheet()['sheetGesturesEnabled'], true);
    assert.deepEqual(sheet()['properties'], {
      shouldDismissOnBackPress: true,
      shouldDismissOnClickOutside: true,
    });
  });

  it('is undismissable as it opens', async () => {
    const { named, instance, pass } = await boot('android');
    instance.undismissable.set(true);
    instance.open.set(true);
    await pass();
    const sheet = named(/ExpoUI_ModalBottomSheetView$/)!.props;
    assert.equal(sheet['sheetGesturesEnabled'], false);
    assert.deepEqual(sheet['properties'], {
      shouldDismissOnBackPress: false,
      shouldDismissOnClickOutside: false,
    });
  });

  it('commits nothing for a background interaction or for SwiftUI modifiers', async () => {
    const committed = async (set: boolean) => {
      const { every, instance, pass } = await boot('android');
      if (set) {
        instance.interaction.set({ upThrough: 'medium' });
        instance.modifiers.set([{ $type: 'presentationCornerRadius', cornerRadius: 24 }]);
      }
      instance.open.set(true);
      await pass();
      return JSON.stringify(every(/ExpoUI_/).map((n) => [n.viewName, n.props]));
    };
    const without = await committed(false);
    const given = await committed(true);
    assert.equal(given, without);
    assert.equal(given.includes('modifiers'), false);
  });
});

describe('a bottom sheet with its options left alone', () => {
  for (const platform of ['ios', 'android'] as const) {
    it(`opens from the first pass, with a grabber, on ${platform}`, async () => {
      const { named, instance } = await boot(platform, { fixture: Defaults });
      assert.equal(instance.open(), true);
      const sheet = named(/BottomSheetView$/)!;
      if (platform === 'ios') {
        assert.equal(sheet.props['isPresented'], true);
        assert.equal(sheet.props['fitToContents'], true, 'a bare attribute turns it on');
        assert.equal(
          modifiersOf(named(/ExpoUI_GroupView$/)!)['presentationDragIndicator']?.['visibility'],
          'visible',
        );
      } else {
        assert.equal(sheet.props['skipPartiallyExpanded'], true);
        assert.equal(sheet.props['showDragHandle'], true);
      }
      assert.equal(named(/ExpoUI_RNHostView$/)!.children[0]!.children.length, 1);
    });
  }
});

describe('a bottom sheet where @expo/ui is not installed', () => {
  it('closes on iOS without the dismissal no view is there to report', async () => {
    const { byId, instance, pass } = await boot('ios', { functions: null });
    instance.open.set(true);
    await pass();
    instance.open.set(false);
    await pass();
    await pass();
    assert.equal(byId('first'), undefined, 'the content does not stay in the tree');
    assert.equal(instance.dismissed(), 1);
  });

  it('has no way to hide a sheet to look for, and closes without one', async () => {
    registerPlatformComponents('android');
    registerExpoUiViews('android');
    const fabric = createFakeFabric();
    // No provider: the default source, which finds no native module in Node.
    const app = mount(1, Sheet, fabric);
    const instance = app.componentRef.instance as Fixture;
    instance.open.set(true);
    app.applicationRef.tick();
    await settled();
    instance.open.set(false);
    app.applicationRef.tick();
    await settled();
    app.applicationRef.tick();
    await settled();
    assert.deepEqual(
      all(fabric.committed).filter((n) => /ExpoUI_/.test(n.viewName)),
      [],
    );
    assert.equal(instance.dismissed(), 1);
  });
});

describe('a bottom sheet coloured by CSS, a background-color on the element', () => {
  /** The scheme the app is in, as a theme switch sets it. */
  function scheme(app: { componentRef: { injector: { get(token: unknown): unknown } } }) {
    return (colorScheme: 'light' | 'dark') =>
      (app.componentRef.injector.get(Engine) as Engine).updateConditions({
        width: 390,
        height: 844,
        colorScheme,
      });
  }

  it('is the presentation background on iOS, following a token through a theme change', async () => {
    const { app, every, instance, pass } = await boot('ios', { fixture: Styled });
    await pass();
    const background = () => modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationBackground'];
    assert.deepEqual(background(), {
      $type: 'presentationBackground',
      style: { type: 'color', color: 'processed rgb(255, 255, 255)' },
      color: 'processed rgb(255, 255, 255)',
    });

    scheme(app)('dark');
    await pass();
    assert.deepEqual(background()?.['style'], {
      type: 'color',
      color: 'processed rgb(28, 28, 30)',
    });

    instance.classes.set('warning');
    await pass();
    assert.deepEqual(background()?.['style'], {
      type: 'color',
      color: 'processed rgb(255, 165, 0)',
    });

    instance.classes.set('');
    await pass();
    assert.equal(background(), undefined, 'the class gone, the system draws the sheet again');
    assert.ok(modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationDetents']);
  });

  it('is taken from an inline style, and the input wins over both', async () => {
    const { every, instance, pass } = await boot('ios', { fixture: Styled });
    const background = () =>
      modifiersOf(every(/ExpoUI_GroupView$/)[0]!)['presentationBackground']?.['style'];
    instance.inline.set('rebeccapurple');
    await pass();
    assert.deepEqual(background(), { type: 'color', color: 'processed rebeccapurple' });

    instance.background.set('#ff0000');
    await pass();
    assert.deepEqual(background(), { type: 'color', color: 'processed #ff0000' });

    instance.background.set(undefined);
    await pass();
    assert.deepEqual(background(), { type: 'color', color: 'processed rebeccapurple' });

    instance.inline.set(undefined);
    await pass();
    assert.deepEqual(background(), { type: 'color', color: 'processed rgb(255, 255, 255)' });
  });

  it('paints nothing on the element itself, which the sheet draws instead', async () => {
    const { fabric, pass } = await boot('ios', { fixture: Styled });
    await pass();
    const painted = all(fabric.committed).filter(
      (n) =>
        n.props['backgroundColor'] != null ||
        (n.props['style'] != null &&
          (n.props['style'] as Record<string, unknown>)['backgroundColor'] != null),
    );
    assert.deepEqual(
      painted.map((n) => n.viewName),
      [],
    );
  });

  it("is Compose's container colour on Android, following a theme change and going with the class", async () => {
    const { app, named, instance, pass } = await boot('android', { fixture: Styled });
    await pass();
    const sheet = () => named(/ExpoUI_ModalBottomSheetView$/)!;
    assert.equal(sheet().props['containerColor'], 'processed rgb(255, 255, 255)');

    scheme(app)('dark');
    await pass();
    assert.equal(sheet().props['containerColor'], 'processed rgb(28, 28, 30)');

    instance.background.set('red');
    await pass();
    assert.equal(sheet().props['containerColor'], 'processed red', 'the input wins');

    instance.background.set(undefined);
    instance.classes.set('');
    await pass();
    assert.equal(sheet().props['containerColor'] ?? undefined, undefined);
  });
});
