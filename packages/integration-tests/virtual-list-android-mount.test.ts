/**
 * A list scrolled just after it grows, on Android. Native runs the commands it has waiting before
 * it mounts the views it has waiting, so a scroll sent after a render can run on the rows before
 * it, and stop at their end. The list makes such a scroll again once the new rows are mounted.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { Type, WritableSignal } from '@angular/core';
import { registerPlatformComponents } from '@ng-native/fabric';
import { fireEvent, render, settle, type FakeFabricNode } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

interface List {
  scrollToOffset(options: { offset: number; animated?: boolean }): void;
  scrollToIndex(options: { index: number; animated?: boolean }): void;
  scrollToEnd(options?: { animated?: boolean }): void;
}
interface Screen {
  list(): List;
  rows: WritableSignal<string[]>;
  hold: WritableSignal<{ minIndexForVisible: number } | undefined>;
  lead: WritableSignal<number>;
  scroll: WritableSignal<((list: List) => void) | null>;
}

const flatten = (nodes: FakeFabricNode[]): FakeFabricNode[] =>
  nodes.flatMap((node) => [node, ...flatten(node.children)]);

let VirtualScrollEffect: Type<unknown>;
before(async () => {
  const mod = await compileFixture('fixtures/virtual-scroll-effect.ts');
  VirtualScrollEffect = mod['VirtualScrollEffect'] as Type<unknown>;
});

const ROW = 40;
const VIEWPORT = 400;
const OLD_END = 1000 * ROW - VIEWPORT;

interface On {
  screen: Screen;
  host: () => FakeFabricNode;
  /** The scrolls sent since the last call: an offset or 'end', and whether each is animated. */
  sent: () => (readonly [unknown, unknown])[];
  /** Run one frame, and what it starts. */
  frame: () => Promise<void>;
  unmount: () => void;
  texts: () => unknown[];
}

/** Run a test on a thousand rows, mounted, ten to the viewport, scrolled to `from`. */
async function withList(
  test: (on: On) => Promise<void>,
  { from = OLD_END - 100, platform = 'android', viewport = VIEWPORT } = {},
): Promise<void> {
  const host = globalThis as { requestAnimationFrame?: unknown };
  const original = Object.getOwnPropertyDescriptor(host, 'requestAnimationFrame');
  let frames: (() => void)[] = [];
  host.requestAnimationFrame = (callback: () => void) => frames.push(callback);
  const frame = async () => {
    const due = frames;
    frames = [];
    for (const callback of due) callback();
    await settle();
  };
  registerPlatformComponents(platform);
  let unmount = () => {};
  try {
    const rendered = await render(VirtualScrollEffect);
    let mounted = true;
    unmount = () => {
      if (mounted) rendered.unmount();
      mounted = false;
    };
    const { fabric } = rendered;
    const list = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    if (viewport) await fireEvent(list(), 'layout', { layout: { height: viewport } });
    await fireEvent.scroll(list(), { contentOffset: { y: from } });
    for (let i = 0; i < 4; i++) await frame();
    let seen = fabric.commands.length;
    const sent = () => {
      const made = fabric.commands.slice(seen);
      seen = fabric.commands.length;
      return made.flatMap((c) =>
        c.name === 'scrollTo'
          ? [[c.args[1], c.args[2]] as const]
          : c.name === 'scrollToEnd'
            ? [['end', c.args[0]] as const]
            : [],
      );
    };
    const screen = rendered.componentRef.instance as Screen;
    const texts = () => flatten(fabric.committed).map((n) => n.props['text']);
    await test({ screen, host: list, sent, frame, unmount, texts });
  } finally {
    unmount();
    registerPlatformComponents('ios');
    if (original) Object.defineProperty(host, 'requestAnimationFrame', original);
    else delete host.requestAnimationFrame;
  }
}

const append = (screen: Screen, count = 3) =>
  screen.rows.update((rows) => [...rows, ...Array.from({ length: count }, (_, i) => 'new ' + i)]);

describe('a list scrolled after it grows, on Android', () => {
  const cut: [string, (list: List) => void, readonly [unknown, unknown], number][] = [
    ['a jump to the end', (l) => l.scrollToEnd({ animated: false }), ['end', false], 3],
    [
      'a jump to an offset past the old end',
      (l) => l.scrollToOffset({ offset: OLD_END + 40, animated: false }),
      [OLD_END + 40, false],
      3,
    ],
    [
      'a jump to a row past the old end',
      (l) => l.scrollToIndex({ index: 1002, animated: false }),
      [1002 * ROW, false],
      3,
    ],
    // It is sent to the bottom of the old rows, a viewport past where native stops.
    ['an animation to an end over a viewport away', (l) => l.scrollToEnd(), ['end', true], 11],
  ];
  for (const [name, scroll, command, rows] of cut) {
    it(`makes ${name} again, two frames later`, () =>
      withList(async ({ screen, sent, frame }) => {
        append(screen, rows);
        await settle();
        scroll(screen.list());
        assert.deepEqual(sent(), [command]);
        await frame();
        assert.deepEqual(sent(), []);
        await frame();
        assert.deepEqual(sent(), [command]);
        for (let i = 0; i < 4; i++) await frame();
        assert.deepEqual(sent(), []);
      }));
  }

  it('makes one again that an effect made in the render', () =>
    withList(async ({ screen, sent, frame }) => {
      append(screen);
      screen.scroll.set((list) => list.scrollToEnd({ animated: false }));
      await settle();
      assert.deepEqual(sent(), [['end', false]]);
      for (let i = 0; i < 2; i++) await frame();
      assert.deepEqual(sent(), [['end', false]]);
    }));

  it('makes its own again, to hold its position at the end', () =>
    withList(
      async ({ screen, sent, frame }) => {
        screen.hold.set({ minIndexForVisible: 0 });
        await settle();
        screen.rows.update((rows) => ['a', 'b', 'c', ...rows]);
        await settle();
        const held = [OLD_END + 3 * ROW, false];
        assert.deepEqual(sent(), [held]);
        for (let i = 0; i < 2; i++) await frame();
        assert.deepEqual(sent(), [held]);
      },
      { from: OLD_END },
    ));

  const whole: [string, (list: List) => void, number][] = [
    ['a jump before the old end', (l) => l.scrollToOffset({ offset: 80, animated: false }), 3],
    ['a jump to the old end', (l) => l.scrollToOffset({ offset: OLD_END, animated: false }), 3],
    ['an animation to an offset', (l) => l.scrollToOffset({ offset: OLD_END + 40 }), 3],
    ['an animation to an end a viewport away', (l) => l.scrollToEnd(), 10],
    ['a jump to the end of rows that did not grow', (l) => l.scrollToEnd({ animated: false }), 0],
  ];
  for (const [name, scroll, rows] of whole) {
    it(`makes ${name} once`, () =>
      withList(async ({ screen, sent, frame }) => {
        append(screen, rows);
        await settle();
        scroll(screen.list());
        for (let i = 0; i < 4; i++) await frame();
        assert.equal(sent().length, 1);
      }));
  }

  it('makes a scroll once when the rows have been mounted', () =>
    withList(async ({ screen, sent, frame }) => {
      append(screen);
      await settle();
      for (let i = 0; i < 2; i++) await frame();
      screen.list().scrollToEnd({ animated: false });
      for (let i = 0; i < 4; i++) await frame();
      assert.deepEqual(sent(), [['end', false]]);
    }));

  it('makes a scroll again when rows were removed and others added since', () =>
    withList(async ({ screen, sent, frame }) => {
      screen.rows.update((rows) => rows.slice(0, 100));
      await settle();
      append(screen, 50);
      await settle();
      sent();
      screen.list().scrollToEnd({ animated: false });
      for (let i = 0; i < 2; i++) await frame();
      assert.deepEqual(sent(), [
        ['end', false],
        ['end', false],
      ]);
    }));

  it('does not count rows as mounted that were removed while it waited', () =>
    withList(async ({ screen, sent, frame }) => {
      append(screen, 50);
      await settle();
      await frame();
      screen.rows.update((rows) => rows.slice(0, 100));
      await settle();
      // The first rows' frames are done, and the fewer rows' are not.
      await frame();
      append(screen);
      await settle();
      sent();
      screen.list().scrollToEnd({ animated: false });
      for (let i = 0; i < 2; i++) await frame();
      assert.equal(sent().length, 2);
    }));

  it('does not count rows as mounted that were removed and added again while it waited', () =>
    withList(async ({ screen, sent, frame }) => {
      append(screen, 50);
      await settle();
      await frame();
      screen.rows.update((rows) => rows.slice(0, 100));
      await settle();
      append(screen, 950);
      await settle();
      // The first rows' frames are done, and these rows', as many, are not.
      await frame();
      sent();
      screen.list().scrollToEnd({ animated: false });
      for (let i = 0; i < 2; i++) await frame();
      assert.equal(sent().length, 2);
    }));

  it('counts rows as mounted while more keep being added', () =>
    withList(async ({ screen, sent, frame }) => {
      for (let i = 0; i < 2; i++) {
        append(screen);
        await settle();
        await frame();
      }
      // The first three are mounted, and the next three are not.
      screen.list().scrollToOffset({ offset: OLD_END + 3 * ROW, animated: false });
      for (let i = 0; i < 2; i++) await frame();
      assert.equal(sent().length, 1);
    }));

  const header = (host: () => FakeFabricNode, height: number) =>
    fireEvent(host().children[0]!.children[0]!, 'layout', { layout: { height } });

  it('makes a jump to the end of rows after a header again', () =>
    withList(async ({ screen, host, sent, frame }) => {
      await header(host, 200);
      append(screen);
      await settle();
      screen.list().scrollToEnd({ animated: false });
      for (let i = 0; i < 2; i++) await frame();
      assert.equal(sent().length, 2);
    }));

  it('makes a jump to the old end of rows after a header once', () =>
    withList(async ({ screen, host, sent, frame }) => {
      await header(host, 200);
      append(screen);
      await settle();
      screen.list().scrollToOffset({ offset: OLD_END + 200, animated: false });
      for (let i = 0; i < 2; i++) await frame();
      assert.equal(sent().length, 1);
    }));

  it('makes a scroll once in rows that still fit the viewport', () =>
    withList(async ({ screen, sent, frame }) => {
      screen.rows.set(['a', 'b', 'c', 'd', 'e']);
      await settle();
      for (let i = 0; i < 2; i++) await frame();
      append(screen, 2);
      await settle();
      sent();
      screen.list().scrollToEnd({ animated: false });
      for (let i = 0; i < 2; i++) await frame();
      assert.equal(sent().length, 1);
    }));

  it('makes a scroll once before the list is laid out', () =>
    withList(
      async ({ screen, sent, frame }) => {
        append(screen);
        await settle();
        screen.list().scrollToEnd({ animated: false });
        for (let i = 0; i < 2; i++) await frame();
        assert.equal(sent().length, 1);
      },
      { viewport: 0, from: 0 },
    ));

  it('does not take the second scroll for a fling', () =>
    withList(async ({ screen, host, sent, frame, texts }) => {
      screen.lead.set(500);
      append(screen, 100);
      await settle();
      const y = OLD_END + 400;
      screen.list().scrollToOffset({ offset: y, animated: false });
      await fireEvent.scroll(host(), { contentOffset: { y: OLD_END }, timestamp: 1000 });
      for (let i = 0; i < 2; i++) await frame();
      assert.equal(sent().length, 2);
      await fireEvent.scroll(host(), { contentOffset: { y }, timestamp: 1016 });
      assert.ok(texts().includes('new 9'));
      assert.ok(!texts().includes('new 20'));
    }));

  const instead: [string, (on: On) => unknown, number][] = [
    ['another scroll', ({ screen }) => screen.list().scrollToOffset({ offset: 0 }), 1],
    ['a drag', ({ host }) => fireEvent(host(), 'scrollBeginDrag', {}), 0],
    ['the list going away', ({ unmount }) => unmount(), 0],
  ];
  for (const [name, act, more] of instead) {
    it(`gives way to ${name}`, () =>
      withList(async (on) => {
        append(on.screen);
        await settle();
        on.screen.list().scrollToEnd({ animated: false });
        await on.frame();
        on.sent();
        await act(on);
        for (let i = 0; i < 4; i++) await on.frame();
        assert.equal(on.sent().length, more);
      }));
  }
});

it('makes a scroll once after a list grows, on iOS, which keeps the two in order', () =>
  withList(
    async ({ screen, sent, frame }) => {
      append(screen);
      await settle();
      screen.list().scrollToEnd({ animated: false });
      for (let i = 0; i < 4; i++) await frame();
      assert.deepEqual(sent(), [['end', false]]);
    },
    { platform: 'ios' },
  ));
