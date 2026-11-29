/**
 * A list scrolled from an effect: the effect depends on what the app reads in it, and not on the
 * list's own state, which the scroll reads and writes.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { ErrorHandler, type Type, type WritableSignal } from '@angular/core';
import {
  fireEvent,
  render,
  settle,
  type FakeFabric,
  type FakeFabricNode,
} from '@ng-native/testing';
import { compileFixture } from './compile.ts';

interface List {
  scrollToOffset(options: { offset: number; animated?: boolean }): void;
  scrollToIndex(options: { index: number; animated?: boolean }): void;
  scrollToEnd(options?: { animated?: boolean }): void;
}
interface Screen {
  runs: number;
  list(): List;
  rows: WritableSignal<string[]>;
  scroll: WritableSignal<((list: List) => void) | null>;
}

const flatten = (nodes: FakeFabricNode[]): FakeFabricNode[] =>
  nodes.flatMap((node) => [node, ...flatten(node.children)]);

let VirtualScrollEffect: Type<unknown>;
let SectionScrollEffect: Type<unknown>;
before(async () => {
  const mod = await compileFixture('fixtures/virtual-scroll-effect.ts');
  VirtualScrollEffect = mod['VirtualScrollEffect'] as Type<unknown>;
  SectionScrollEffect = mod['SectionScrollEffect'] as Type<unknown>;
});

/** Run a test on the screen, laid out at ten rows, and fail it on anything Angular reported. */
async function withScreen(
  test: (on: { screen: Screen; fabric: FakeFabric; host: () => FakeFabricNode }) => Promise<void>,
  component = VirtualScrollEffect,
): Promise<void> {
  const errors: unknown[] = [];
  const rendered = await render(component, {
    providers: [
      { provide: ErrorHandler, useValue: { handleError: (e: unknown) => errors.push(e) } },
    ],
  });
  try {
    const { fabric } = rendered;
    const host = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(host(), 'layout', { layout: { height: 400 } });
    await test({ screen: rendered.componentRef.instance as Screen, fabric, host });
    assert.deepEqual(errors.map(String), []);
  } finally {
    rendered.unmount();
  }
}

const scrolls = (fabric: FakeFabric) =>
  fabric.commands.filter((c) => c.name === 'scrollTo' || c.name === 'scrollToEnd');

describe('a list scrolled from an effect', () => {
  const ways: [string, (list: List) => void][] = [
    ['scrollToOffset', (list) => list.scrollToOffset({ offset: 500 * 40, animated: false })],
    ['scrollToIndex', (list) => list.scrollToIndex({ index: 500, animated: false })],
    ['scrollToEnd', (list) => list.scrollToEnd({ animated: false })],
  ];
  for (const [name, scroll] of ways) {
    it(`scrolls once with ${name} to rows that are not rendered`, () =>
      withScreen(async ({ screen, fabric }) => {
        screen.scroll.set(scroll);
        await settle();
        assert.equal(screen.runs, 1);
        assert.equal(scrolls(fabric).length, 1);
      }));

    it(`does not scroll again with ${name} when the user scrolls or the list changes`, () =>
      withScreen(async ({ screen, fabric, host }) => {
        screen.scroll.set(scroll);
        await settle();
        await fireEvent.scroll(host(), { contentOffset: { y: 200 * 40 } });
        await fireEvent(host(), 'layout', { layout: { height: 600 } });
        screen.rows.update((rows) => [...rows, 'another']);
        await settle();
        assert.equal(screen.runs, 1);
        assert.equal(scrolls(fabric).length, 1);
      }));
  }

  it('scrolls once with scrollToLocation, and not again when the sections change', () =>
    withScreen(async ({ screen, fabric, host }) => {
      const sections = screen.rows as unknown as WritableSignal<
        { title: string; data: string[] }[]
      >;
      screen.scroll.set((list) =>
        (
          list as unknown as {
            scrollToLocation(to: {
              sectionIndex: number;
              itemIndex: number;
              animated?: boolean;
            }): void;
          }
        ).scrollToLocation({ sectionIndex: 10, itemIndex: 5, animated: false }),
      );
      await settle();
      assert.equal(screen.runs, 1);
      assert.equal(scrolls(fabric).length, 1);
      await fireEvent.scroll(host(), { contentOffset: { y: 200 * 40 } });
      sections.update((all) => [...all, { title: 'another', data: ['row'] }]);
      await settle();
      assert.equal(screen.runs, 1);
      assert.equal(scrolls(fabric).length, 1);
    }, SectionScrollEffect));

  // Shorter items leave the list past their end, so it queues a scroll back to it for after the
  // render. A scroll the app makes meanwhile is where it wants to be.
  const replaced: [string, (list: List) => void, string, number | undefined][] = [
    [
      'scrollToOffset',
      (list) => list.scrollToOffset({ offset: 80, animated: false }),
      'scrollTo',
      80,
    ],
    ['scrollToIndex', (list) => list.scrollToIndex({ index: 2, animated: false }), 'scrollTo', 80],
    ['scrollToEnd', (list) => list.scrollToEnd({ animated: false }), 'scrollToEnd', undefined],
  ];
  for (const [name, scroll, command, offset] of replaced) {
    it(`is left where ${name} puts it, when the items get shorter`, () =>
      withScreen(async ({ screen, fabric, host }) => {
        await fireEvent.scroll(host(), { contentOffset: { y: 900 * 40 } });
        const before = scrolls(fabric).length;
        screen.rows.update((rows) => rows.slice(0, 100));
        screen.scroll.set(scroll);
        await settle();
        const made = scrolls(fabric).slice(before);
        assert.deepEqual(
          made.map((c) => [c.name, c.name === 'scrollTo' ? c.args[1] : undefined]),
          [[command, offset]],
        );
      }));
  }

  it('is left where scrollToIndex puts it, called where the items are made shorter', () =>
    withScreen(async ({ screen, fabric, host }) => {
      await fireEvent.scroll(host(), { contentOffset: { y: 900 * 40 } });
      const before = scrolls(fabric).length;
      screen.rows.update((rows) => rows.slice(0, 100));
      screen.list().scrollToIndex({ index: 2, animated: false });
      await settle();
      assert.deepEqual(
        scrolls(fabric)
          .slice(before)
          .map((c) => c.args[1]),
        [80],
      );
    }));

  it('is still scrolled back to the end of shorter items when the app does not scroll', () =>
    withScreen(async ({ screen, fabric, host }) => {
      await fireEvent.scroll(host(), { contentOffset: { y: 900 * 40 } });
      const before = scrolls(fabric).length;
      screen.rows.update((rows) => rows.slice(0, 100));
      await settle();
      assert.deepEqual(
        scrolls(fabric)
          .slice(before)
          .map((c) => c.args[1]),
        [100 * 40 - 400],
      );
    }));

  it('scrolls again when what the app reads in the effect changes', () =>
    withScreen(async ({ screen, fabric }) => {
      screen.scroll.set((list) => list.scrollToOffset({ offset: 500 * 40, animated: false }));
      await settle();
      screen.scroll.set((list) => list.scrollToOffset({ offset: 300 * 40, animated: false }));
      await settle();
      assert.equal(screen.runs, 2);
      assert.deepEqual(
        scrolls(fabric).map((c) => c.args[1]),
        [500 * 40, 300 * 40],
      );
    }));
});
