/**
 * A list scrolled in the handler that changes its items. Native makes the scroll before it has the
 * new rows, and the list is given them at the next render, so what it does there must leave the
 * list where the app's scroll puts it.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { Type, WritableSignal } from '@angular/core';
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
  hold: WritableSignal<
    { minIndexForVisible: number; autoscrollToTopThreshold?: number } | undefined
  >;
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
/** The end of a hundred rows. */
const NEW_END = 100 * ROW - VIEWPORT;

interface On {
  screen: Screen;
  host: () => FakeFabricNode;
  /** The scrolls sent since the last call: an offset or 'end', and whether each is animated. */
  sent: () => (readonly [unknown, unknown])[];
  texts: () => unknown[];
}

/** Run a test on a thousand rows, ten to the viewport, scrolled to `from`. */
async function withList(
  from: number,
  test: (on: On) => Promise<void>,
  viewport = VIEWPORT,
): Promise<void> {
  const rendered = await render(VirtualScrollEffect);
  try {
    const { fabric } = rendered;
    const host = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    if (viewport) await fireEvent(host(), 'layout', { layout: { height: viewport } });
    if (from) await fireEvent.scroll(host(), { contentOffset: { y: from } });
    await settle();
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
    const texts = () => flatten(fabric.committed).map((n) => n.props['text']);
    const screen = rendered.componentRef.instance as Screen;
    await test({ screen, host, sent, texts });
  } finally {
    rendered.unmount();
  }
}

const shorten = (screen: Screen) => screen.rows.update((rows) => rows.slice(0, 100));
const prepend = (screen: Screen) =>
  screen.rows.update((rows) => ['new 0', 'new 1', 'new 2', ...rows]);

describe('a list scrolled in the handler that makes its items shorter', () => {
  const FAR = 900 * ROW;

  for (const order of ['before', 'after'] as const) {
    const run = (screen: Screen, scroll: () => void) => {
      if (order === 'before') scroll();
      shorten(screen);
      if (order === 'after') scroll();
    };

    describe(`${order} the change`, () => {
      it('is left at the offset, with its rows rendered', () =>
        withList(FAR, async ({ screen, sent, texts }) => {
          run(screen, () => screen.list().scrollToOffset({ offset: 80, animated: false }));
          await settle();
          assert.deepEqual(sent(), [[80, false]]);
          assert.ok(texts().includes('row 2'));
        }));

      it('goes to the end of the new rows, not of the ones native had', () =>
        withList(FAR, async ({ screen, sent, texts }) => {
          run(screen, () => screen.list().scrollToEnd({ animated: false }));
          await settle();
          assert.deepEqual(sent(), [
            ['end', false],
            ['end', false],
          ]);
          assert.ok(texts().includes('row 99'));
        }));

      it('animates to the offset from the end of the new rows', () =>
        withList(FAR, async ({ screen, sent, texts }) => {
          run(screen, () => screen.list().scrollToOffset({ offset: 80 }));
          await settle();
          assert.deepEqual(sent(), [
            [80, true],
            [NEW_END, false],
            [80, true],
          ]);
          assert.ok(texts().includes('row 99'), 'what the animation starts from is rendered');
        }));

      it('animates to the end of the new rows', () =>
        withList(FAR, async ({ screen, sent }) => {
          run(screen, () => screen.list().scrollToEnd());
          await settle();
          assert.deepEqual(sent(), [
            ['end', true],
            [NEW_END, false],
            ['end', true],
          ]);
        }));
    });
  }

  it('does not pass the end of the new rows, in a scroll past it', () =>
    withList(0, async ({ screen, sent }) => {
      screen.list().scrollToEnd();
      shorten(screen);
      await settle();
      assert.deepEqual(sent(), [
        ['end', true],
        ['end', true],
      ]);
    }));

  for (const animated of [true, false]) {
    it(`repeats a scroll to an offset past the new end, animated: ${animated}`, () =>
      withList(0, async ({ screen, sent }) => {
        screen.list().scrollToOffset({ offset: FAR, animated });
        shorten(screen);
        await settle();
        assert.deepEqual(sent(), [
          [FAR, animated],
          [FAR, animated],
        ]);
      }));
  }

  it('makes only the last of two scrolls again', () =>
    withList(FAR, async ({ screen, sent }) => {
      screen.list().scrollToEnd();
      screen.list().scrollToIndex({ index: 2, animated: false });
      shorten(screen);
      await settle();
      assert.deepEqual(sent(), [
        ['end', true],
        [80, false],
      ]);
    }));

  it('does not take the list back from a drag', () =>
    withList(FAR, async ({ screen, host, sent }) => {
      screen.list().scrollToOffset({ offset: 80 });
      const drag = fireEvent(host(), 'scrollBeginDrag', {});
      shorten(screen);
      await drag;
      await settle();
      assert.deepEqual(sent(), [
        [80, true],
        [NEW_END, false],
      ]);
    }));
});

describe('a list that holds its position, scrolled in the handler that adds rows above', () => {
  const hold = (screen: Screen) => screen.hold.set({ minIndexForVisible: 0 });

  for (const from of [0, 500 * ROW]) {
    it(`is left at the offset, scrolled from ${from}`, () =>
      withList(from, async ({ screen, sent, texts }) => {
        hold(screen);
        await settle();
        prepend(screen);
        screen.list().scrollToOffset({ offset: 0, animated: false });
        await settle();
        assert.deepEqual(sent(), [[0, false]]);
        assert.ok(texts().includes('new 0'));
      }));

    it(`is held, then animates to the offset, from ${from}`, () =>
      withList(from, async ({ screen, sent }) => {
        hold(screen);
        await settle();
        prepend(screen);
        screen.list().scrollToOffset({ offset: 0 });
        await settle();
        assert.deepEqual(sent(), [
          [0, true],
          [from + 3 * ROW, false],
          [0, true],
        ]);
      }));
  }

  for (const animated of [true, false]) {
    it(`goes to the end of the new rows, animated: ${animated}`, () =>
      withList(500 * ROW, async ({ screen, sent }) => {
        hold(screen);
        await settle();
        prepend(screen);
        screen.list().scrollToEnd({ animated });
        await settle();
        const end = ['end', animated];
        const held = [503 * ROW, false];
        assert.deepEqual(sent(), animated ? [end, held, end] : [end, end]);
      }));
  }

  for (const asked of [true, false]) {
    const title = asked ? 'jumps to the start, then animates from it' : 'animates to the start';
    it(`${title}, within its autoscroll threshold, scrolled by the app: ${asked}`, () =>
      withList(80, async ({ screen, sent }) => {
        screen.hold.set({ minIndexForVisible: 0, autoscrollToTopThreshold: 200 });
        await settle();
        prepend(screen);
        if (asked) screen.list().scrollToOffset({ offset: 400 });
        await settle();
        const app = [400, true];
        assert.deepEqual(sent(), asked ? [app, [0, false], app] : [[0, true]]);
      }));
  }

  it('holds again for rows added later, when the scroll neither moved it nor rendered', () =>
    withList(0, async ({ screen, sent }) => {
      hold(screen);
      await settle();
      screen.list().scrollToOffset({ offset: 0, animated: false });
      await new Promise((resolve) => setTimeout(resolve, 100));
      sent();
      prepend(screen);
      await settle();
      assert.deepEqual(sent(), [[3 * ROW, false]]);
    }));
});

describe('a list that holds its position, given rows above after a jump', () => {
  // No scroll event is sent here, so what it holds is where the jump left it.
  const jumps: [string, number, number, number][] = [
    ['the row it jumped to', 0, 2000, 2000 + 3 * ROW],
    ['the row it jumped to after a header', 100, 2100, 2100 + 3 * ROW],
    ['an inset before the rows', 0, -50, 3 * ROW - 50],
  ];
  for (const [name, header, offset, held] of jumps) {
    it(`holds ${name}`, () =>
      withList(0, async ({ screen, host, sent }) => {
        const view = host().children[0]!.children[0]!;
        await fireEvent(view, 'layout', { layout: { height: header } });
        screen.hold.set({ minIndexForVisible: 0 });
        await settle();
        screen.list().scrollToOffset({ offset, animated: false });
        await new Promise((resolve) => setTimeout(resolve, 100));
        sent();
        prepend(screen);
        await settle();
        assert.deepEqual(sent(), [[held, false]]);
      }));
  }
});

describe('a list scrolled in a handler that does not cut it short', () => {
  it('is not scrolled to the end of its footer again by a render', () =>
    withList(0, async ({ screen, host, sent }) => {
      await fireEvent(host().children[0]!, 'layout', {
        layout: { width: 300, height: 1000 * ROW + 100 },
      });
      screen.list().scrollToEnd();
      screen.hold.set({ minIndexForVisible: 0 });
      await settle();
      assert.deepEqual(sent(), [['end', true]]);
    }));

  it('stays at its start when it is scrolled before it is laid out', () =>
    withList(
      0,
      async ({ screen, texts }) => {
        screen.list().scrollToOffset({ offset: 500 * ROW, animated: false });
        screen.rows.update((rows) => rows.map((row) => row + '!'));
        await settle();
        assert.ok(texts().includes('row 0!'));
      },
      0,
    ));

  it('keeps the rows on screen while it animates away from them', () =>
    withList(500 * ROW, async ({ screen, sent, texts }) => {
      screen.rows.update((rows) => rows.map((row) => row + '!'));
      screen.list().scrollToOffset({ offset: 0 });
      await settle();
      assert.deepEqual(sent(), [[0, true]]);
      assert.ok(texts().includes('row 500!'));
    }));

  it('is not scrolled again by rows added at the end', () =>
    withList(500 * ROW, async ({ screen, sent }) => {
      screen.rows.update((rows) => [...rows, 'another']);
      screen.list().scrollToEnd();
      await settle();
      assert.deepEqual(sent(), [['end', true]]);
    }));

  it('is brought back to the end of rows cut short after a render', () =>
    withList(0, async ({ screen, host, sent }) => {
      screen.list().scrollToOffset({ offset: 900 * ROW, animated: false });
      await fireEvent.scroll(host(), { contentOffset: { y: 900 * ROW } });
      await settle();
      sent();
      shorten(screen);
      await settle();
      assert.deepEqual(sent(), [[NEW_END, false]]);
    }));
});
