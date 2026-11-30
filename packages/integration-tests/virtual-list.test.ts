/**
 * The windowed list. A thousand rows must not become a thousand native views.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import type { Type } from '@angular/core';
import {
  fireEvent,
  render,
  settle,
  type FakeFabric,
  type FakeFabricNode,
} from '@ng-native/testing';
import { compileFixture } from './compile.ts';
import { holdDelayedTimers } from './hold-delayed-timers.ts';
import { recorder } from './native-animated.ts';

const ITEM_HEIGHT = 40;
const VIEWPORT = 400;

function flatten(nodes: FakeFabricNode[]): FakeFabricNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

const labels = (fabric: FakeFabric): string[] =>
  flatten(fabric.committed)
    .filter((node) => typeof node.props['text'] === 'string')
    .map((node) => node.props['text'] as string);

describe('windowed list', () => {
  let Component: Type<unknown>;
  let fabric: FakeFabric;
  let host: FakeFabricNode;

  before(async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    Component = mod['Virtual'] as Type<unknown>;
  });

  beforeEach(async () => {
    const rendered = await render(Component);
    fabric = rendered.fabric;
    host = flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(host, 'layout', { layout: { height: VIEWPORT } });
  });

  it('commits the native scroll view, not a thousand rows', () => {
    assert.ok(host, 'virtual-list host is a real ScrollView');
    const rendered = labels(fabric);
    assert.ok(rendered.length < 30, `only a window is rendered, got ${rendered.length}`);
    assert.equal(rendered[0], 'row 0');
  });

  // Inside the content view the header slot comes first; the canvas is the child carrying the list's height.
  const canvasOf = (scroll: FakeFabricNode) => scroll.children[0]!.children[1]!;

  it('sizes the canvas to the full list so the scrollbar is honest', () => {
    const canvas = canvasOf(host);
    assert.equal(canvas.props['height'], 1000 * ITEM_HEIGHT);
  });

  it('keeps the canvas from being flattened away', () => {
    // A height is a layout-only prop, so Fabric would drop the view and drags over the gaps
    // between rows would land on the scroll view itself and not scroll.
    assert.equal(canvasOf(host).props['collapsable'], false);
  });

  it('positions each row absolutely at its own offset', () => {
    const slots = flatten(fabric.committed).filter((n) => n.props['position'] === 'absolute');
    assert.ok(slots.length > 0);
    assert.equal(slots[0]!.props['top'], 0);
    assert.equal(slots[1]!.props['top'], ITEM_HEIGHT);
    assert.equal(slots[0]!.props['height'], ITEM_HEIGHT);
  });

  it('moves the window on scroll without creating the whole list', async () => {
    fabric.reset();
    await fireEvent.scroll(host, { contentOffset: { y: 100 * ITEM_HEIGHT } });

    const rendered = labels(fabric);
    assert.ok(rendered.includes('row 100'), `window followed the offset: ${rendered[0]}`);
    assert.ok(!rendered.includes('row 0'), 'the top of the list is gone');
    assert.ok(
      fabric.calls.createNode < 60,
      `only the newly visible rows are created, got ${fabric.calls.createNode}`,
    );
  });

  it('reuses slot styles so a scroll does not re-clone stable rows', async () => {
    await fireEvent.scroll(host, { contentOffset: { y: 10 * ITEM_HEIGHT } });
    const before = flatten(fabric.committed).find((n) => n.props['text'] === 'row 12')!;

    await fireEvent.scroll(host, { contentOffset: { y: 10 * ITEM_HEIGHT + 4 } });
    const after = flatten(fabric.committed).find((n) => n.props['text'] === 'row 12')!;

    assert.equal(after, before, 'a row still in the window is reused by reference');
  });
});

describe('windowed list, when its items are replaced', () => {
  // A filter replaces the items wholesale. Native keeps the scroll offset it had, so the window
  // has to be worked out from that offset in the new items: kept as an index, or reset to the
  // start, it rendered rows at the top of the content while the viewport showed the middle, and
  // the screen went blank.
  let fabric: FakeFabric;
  let host: FakeFabricNode;
  let instance: { rows: { set(value: { id: number; label: string }[]): void } };
  const make = (count: number, prefix = 'row') =>
    Array.from({ length: count }, (_, i) => ({ id: i, label: `${prefix} ${i}` }));

  beforeEach(async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    const rendered = await render(mod['Virtual'] as Type<unknown>);
    fabric = rendered.fabric;
    instance = rendered.instance as typeof instance;
    host = flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(host, 'layout', { layout: { height: VIEWPORT } });
    await fireEvent.scroll(host, { contentOffset: { y: 400 * ITEM_HEIGHT } });
  });

  it('shows the new rows at the offset native is still at', async () => {
    instance.rows.set(make(1000, 'new'));
    await settle();
    const rendered = labels(fabric);
    assert.ok(rendered.includes('new 400'), `rows at the offset: ${rendered.slice(0, 3)}`);
    assert.ok(!rendered.includes('new 0'));
  });

  it('comes back to the offset after the items were empty for a moment', async () => {
    instance.rows.set([]);
    await settle();
    instance.rows.set(make(1000, 'back'));
    await settle();
    assert.ok(labels(fabric).includes('back 400'), labels(fabric).slice(0, 3).join());
  });

  it('scrolls back to the new end when the new items end before the offset', async () => {
    fabric.commands.length = 0;
    instance.rows.set(make(100, 'few'));
    await settle();
    const scroll = fabric.commands.find((c) => c.name === 'scrollTo');
    assert.deepEqual(scroll?.args, [0, 100 * ITEM_HEIGHT - VIEWPORT, false]);
    assert.ok(labels(fabric).includes('few 99'), labels(fabric).slice(0, 3).join());
  });
});

describe('windowed list, checking the end and what is on screen without a scroll', () => {
  // Both were only checked on a scroll, so a list shorter than its viewport never asked for a
  // second page, a page appended at the end did nothing until a drag, and rows that arrived or
  // were filtered away after the first layout were never reported.
  let Component: Type<unknown>;
  let fabric: FakeFabric;
  let instance: { rows: { set(value: string[]): void }; ended: number; viewable: string[] };
  const make = (count: number, prefix = 'row') =>
    Array.from({ length: count }, (_, i) => `${prefix} ${i}`);
  const scrollView = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;

  before(async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    Component = mod['VirtualFeed'] as Type<unknown>;
  });

  beforeEach(async () => {
    const rendered = await render(Component);
    fabric = rendered.fabric;
    instance = rendered.instance as typeof instance;
  });

  it('asks for more and reports the rows when they arrive after the first layout', async () => {
    await fireEvent(scrollView(), 'layout', { layout: { height: 800 } });
    instance.rows.set(['a', 'b', 'c']);
    await settle();
    assert.equal(instance.ended, 1);
    assert.deepEqual(instance.viewable, ['a', 'b', 'c']);
  });

  it('asks for more when the rows it mounted with fall short of the viewport', async () => {
    instance.rows.set(['a', 'b', 'c']);
    await settle();
    await fireEvent(scrollView(), 'layout', { layout: { height: 800 } });
    await fireEvent(scrollView().children[0]!, 'layout', { layout: { width: 300, height: 120 } });
    assert.equal(instance.ended, 1);
  });

  it('reports what is on screen after a filter leaves fewer rows', async () => {
    instance.rows.set(make(50));
    await settle();
    await fireEvent(scrollView(), 'layout', { layout: { height: VIEWPORT } });
    assert.equal(instance.viewable.length, 10);
    instance.rows.set(['row 7']);
    await settle();
    assert.deepEqual(instance.viewable, ['row 7']);
    instance.rows.set([]);
    await settle();
    assert.deepEqual(instance.viewable, []);
  });

  it('reports new rows that take the place of as many old ones', async () => {
    await fireEvent(scrollView(), 'layout', { layout: { height: VIEWPORT } });
    instance.rows.set(['a', 'b', 'c']);
    await settle();
    instance.rows.set(['x', 'y', 'z']);
    await settle();
    assert.deepEqual(instance.viewable, ['x', 'y', 'z']);
  });

  it('asks again for a page appended while at the end, and once per item count', async () => {
    instance.rows.set(make(40));
    await settle();
    await fireEvent(scrollView(), 'layout', { layout: { height: VIEWPORT } });
    await fireEvent(scrollView().children[0]!, 'layout', {
      layout: { width: 300, height: 40 * ITEM_HEIGHT },
    });
    assert.equal(instance.ended, 0, 'three viewports from the end');
    await fireEvent.scroll(scrollView(), { contentOffset: { y: 40 * ITEM_HEIGHT - VIEWPORT } });
    assert.equal(instance.ended, 1);

    instance.rows.set(make(50));
    await settle();
    assert.equal(instance.ended, 2, 'the new end is still within two viewports');
    await fireEvent(scrollView().children[0]!, 'layout', {
      layout: { width: 300, height: 50 * ITEM_HEIGHT },
    });
    instance.rows.set(make(50, 'same'));
    await settle();
    assert.equal(instance.ended, 2, 'not again for the same count');
  });

  it('does not ask for another page by the content size of the rows before', async () => {
    instance.rows.set(make(40));
    await settle();
    await fireEvent(scrollView(), 'layout', { layout: { height: VIEWPORT } });
    await fireEvent(scrollView().children[0]!, 'layout', {
      layout: { width: 300, height: 40 * ITEM_HEIGHT },
    });
    await fireEvent.scroll(scrollView(), { contentOffset: { y: 40 * ITEM_HEIGHT - VIEWPORT } });
    assert.equal(instance.ended, 1);
    instance.rows.set(make(80));
    await settle();
    assert.equal(instance.ended, 1, 'the new rows end four viewports further on');
  });
});

describe('windowed list, recycled by slot', () => {
  let fabric: FakeFabric;
  let host: FakeFabricNode;
  let list: { window(): readonly { index: number; slot: number }[] };
  let rows: {
    (): { id: number; label: string }[];
    set(value: { id: number; label: string }[]): void;
  };

  beforeEach(async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    const { instance, ...rendered } = await render(mod['VirtualRecycled'] as Type<unknown>);
    fabric = rendered.fabric;
    host = flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(host, 'layout', { layout: { height: VIEWPORT } });
    list = (instance as { list(): typeof list }).list();
    rows = (instance as { rows: typeof rows }).rows;
  });

  const scrollTo = async (y: number) => {
    await fireEvent.scroll(host, { contentOffset: { y } });
  };

  it('keeps a row in its slot for as long as it stays in the window', async () => {
    const before = new Map(list.window().map((row) => [row.index, row.slot]));
    await scrollTo(3 * ITEM_HEIGHT);
    for (const row of list.window()) {
      if (before.has(row.index)) assert.equal(row.slot, before.get(row.index), `row ${row.index}`);
    }
  });

  it('gives a row arriving the slot of one that has left, so no slot is new', async () => {
    // Mid-list, where the window is its full size: at the top the overscan above is clipped, so
    // the window legitimately grows on the first scroll.
    await scrollTo(100 * ITEM_HEIGHT);
    const slots = new Set(list.window().map((row) => row.slot));
    await scrollTo(103 * ITEM_HEIGHT);
    for (const row of list.window()) assert.ok(slots.has(row.slot), `slot ${row.slot} is reused`);
  });

  it('keeps a slot that left for a row arriving in a later pass, hidden meanwhile', async () => {
    await scrollTo(900 * ITEM_HEIGHT);
    // The list gets shorter below the window, but not above the offset: rows leave the window
    // with nothing arriving to take their slots. (Shorter than the offset, the list would scroll
    // back to its new end and bring rows in.)
    rows.set(rows().slice(0, 911));
    await settle();
    // Kept as views, to be used again: out of the flow, unseen and untouched, which a screen
    // reader passes over as it does anything with no opacity. Not
    // `display: none`, which is no view at all.
    const hidden = flatten(fabric.committed).filter((n) => n.props['opacity'] === 0);
    assert.ok(hidden.length > 0, 'the slots that left are kept, out of sight');
    for (const slot of hidden) {
      assert.equal(slot.props['position'], 'absolute');
      assert.equal(slot.props['pointerEvents'], 'none');
      assert.notEqual(slot.props['display'], 'none');
      // And off the list altogether: `pointer-events: none` is CSS's, which something inside
      // a row can opt back out of with a `pointer-events` of its own.
      assert.deepEqual(slot.props['transform'], [{ translateX: -100000 }]);
    }

    const created = fabric.calls.createNode;
    rows.set(Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `row ${i}` })));
    await settle();
    assert.equal(fabric.calls.createNode - created, 0, 'the rows that came back reused them');
    assert.ok(
      labels(fabric).some((label) => Number(label.slice(4)) > 910),
      'a row past the cut is back',
    );
  });

  it('gives a row that comes back the slot it left, so its key is in the window once', async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    const said: string[] = [];
    const { error } = console;
    console.error = (...all: unknown[]) => void said.push(all.map(String).join(' '));
    try {
      const { instance, ...keyed } = await render(mod['VirtualKeyed'] as Type<unknown>);
      const scroll = flatten(keyed.fabric.committed).find((n) => n.viewName === 'ScrollView')!;
      await fireEvent(scroll, 'layout', { layout: { height: VIEWPORT } });
      await fireEvent.scroll(scroll, { contentOffset: { y: 900 * ITEM_HEIGHT } });
      const all = (instance as { rows: typeof rows }).rows;
      const items = all();
      // Rows leave with nothing arriving, so their slots are parked with their keys; then one
      // of them comes back, as a filter taken off does.
      all.set(items.slice(0, 910));
      await settle();
      all.set(items.slice(0, 911));
      await settle();
      const window = (instance as { list(): { window(): readonly { key: unknown }[] } })
        .list()
        .window();
      const keys = window.map((row) => row.key);
      assert.deepEqual(
        keys.filter((key, at) => keys.indexOf(key) !== at),
        [],
      );
      assert.equal(labels(keyed.fabric).filter((label) => label === 'row 910').length, 1);
      assert.deepEqual(
        said.filter((each) => each.includes('NG0955')),
        [],
      );
    } finally {
      console.error = error;
    }
  });

  it('gives a row that comes back as another type a slot of that type, and drops its own', async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    const { instance, ...keyed } = await render(mod['VirtualKeyed'] as Type<unknown>);
    const scroll = flatten(keyed.fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(scroll, 'layout', { layout: { height: VIEWPORT } });
    await fireEvent.scroll(scroll, { contentOffset: { y: 900 * ITEM_HEIGHT } });
    type Row = { id: number; label: string; kind?: string };
    const all = (instance as { rows: { (): Row[]; set(rows: Row[]): void } }).rows;
    const list = (
      instance as {
        list(): { window(): readonly { key: unknown; slot: number; parked?: boolean }[] };
      }
    ).list();
    const items = all();
    all.set(items.slice(0, 910));
    await settle();
    const left = list.window().find((row) => row.key === 910 && row.parked)!.slot;
    all.set([...items.slice(0, 910), { ...items[910]!, kind: 'photo' }]);
    await settle();
    const rows = list.window().filter((row) => row.key === 910);
    assert.equal(rows.length, 1, 'its parked text row is gone');
    assert.notEqual(rows[0]!.slot, left, 'a text slot is not a photo row');
  });

  it('shows the rows scrolled to, and creates no view for them', async () => {
    const created = fabric.calls.createNode;
    await scrollTo(100 * ITEM_HEIGHT);
    assert.ok(labels(fabric).includes('row 100'), 'the window moved');
    assert.ok(!labels(fabric).includes('row 0'), 'and the rows it left are gone');
    // A recycled row keeps its native views: what reaches Fabric is the new text, not new rows.
    assert.ok(
      fabric.calls.createNode - created < 20,
      `created ${fabric.calls.createNode - created} nodes`,
    );
  });
});

describe('native default props', () => {
  it('lets a caller override a default prop', async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    const { fabric, unmount } = await render(mod['Virtual'] as Type<unknown>);

    const host = flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    // The fixture binds `flex: 1`; the defaults must not clobber caller styles.
    assert.equal(host.props['flex'], 1);
    assert.equal(host.props['overflow'], 'scroll', 'default still applied');

    unmount();
  });
});

describe('windowed list, as a scroll view', () => {
  it('passes the scroll view s own props to the native scroll view', async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    const { fabric } = await render(mod['VirtualCarousel'] as Type<unknown>);
    const props = flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!.props;
    assert.equal(props['pagingEnabled'], true);
    assert.equal(props['showsHorizontalScrollIndicator'], false);
    assert.equal(props['decelerationRate'], 0.99, 'the named rate is resolved as UIKit takes it');
    assert.equal(props['snapToInterval'], 300);
    assert.equal(props['scrollEventThrottle'], 16);
    assert.equal(props['bounces'], false);
    assert.equal(props['scrollsToTop'], false);
    assert.equal(props['contentInsetAdjustmentBehavior'], 'never');
    assert.equal(props['keyboardDismissMode'], 'on-drag');
    assert.equal(props['alwaysBounceHorizontal'], true, 'bounces along its own axis, as RN does');
  });
});

describe('windowed list cost', () => {
  it('does not re-render for a scroll that leaves the window unchanged', async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    const { fabric, unmount } = await render(mod['Virtual'] as Type<unknown>);
    const host = flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(host, 'layout', { layout: { height: 400 } });
    fabric.reset();

    // A fling delivers a scroll event per frame. Sub-row movement must cost nothing.
    for (let y = 0; y < 39; y++) {
      fabric.emit(host, 'topScroll', { contentOffset: { y } });
    }
    await settle();

    assert.equal(fabric.calls.completeRoot, 0, '39 scroll events, no commits');

    await fireEvent.scroll(host, { contentOffset: { y: 40 * 5 } });
    assert.equal(fabric.calls.completeRoot, 1, 'crossing a row boundary commits once');

    unmount();
  });
});

/**
 * The options that change how the list is laid out or reported: a second axis, an inversion,
 * pinned rows, and viewability.
 */
describe('windowed list options', () => {
  let Component: Type<unknown>;
  let fabric: FakeFabric;
  let host: FakeFabricNode;
  let instance: {
    horizontal: { set(value: boolean): void };
    inverted: { set(value: boolean): void };
    sticky: { set(value: readonly number[]): void };
    viewable: () => readonly number[];
    changes: number;
    ends: number[];
    list(): { scrollToIndex(options: { index: number; animated?: boolean }): void };
  };

  before(async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    Component = mod['VirtualOptions'] as Type<unknown>;
  });

  const boot = async (
    size: { width?: number; height?: number },
    options: Parameters<typeof render>[1] = {},
  ) => {
    const rendered = await render(Component, options);
    fabric = rendered.fabric;
    instance = rendered.instance as typeof instance;
    host = flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(host, 'layout', { layout: size });
  };

  const rows = () =>
    flatten(fabric.committed).filter((node) => node.props['position'] === 'absolute');
  /** Re-found on every read: a commit clones, so the node captured at boot is a previous one. */
  const scrollView = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;

  it('lays out along x and scrolls that way when horizontal', async () => {
    await boot({ height: VIEWPORT });
    instance.horizontal.set(true);
    await settle();
    await fireEvent(host, 'layout', { layout: { width: VIEWPORT } });

    assert.equal(scrollView().props['horizontal'], true, 'the native scroll view scrolls sideways');
    const canvas = flatten(fabric.committed).find((n) => n.props['width'] === 1000 * ITEM_HEIGHT);
    assert.ok(canvas, 'the canvas is as wide as the list is long');
    assert.equal(rows()[0]?.props['left'], 0);
    assert.equal(rows()[0]?.props['width'], ITEM_HEIGHT);

    await fireEvent.scroll(host, { contentOffset: { x: 100 * ITEM_HEIGHT } });
    assert.ok(labels(fabric).includes('row 100'), 'the window followed x, not y');
  });

  it('scrolls a horizontal list to an item along x', async () => {
    await boot({ height: VIEWPORT });
    instance.horizontal.set(true);
    await settle();
    const list = (instance as unknown as { list(): { scrollToIndex(o: object): void } }).list();
    list.scrollToIndex({ index: 10, animated: false });
    assert.deepEqual(fabric.commands.at(-1), {
      viewName: 'ScrollView',
      name: 'scrollTo',
      args: [10 * ITEM_HEIGHT, 0, false],
    });
  });

  it('puts the header, the rows and the footer side by side when horizontal', async () => {
    await boot({ height: VIEWPORT });
    instance.horizontal.set(true);
    await settle();
    // ScrollView.js gives a horizontal scroll view `flexDirection: 'row'`. In a column the canvas,
    // which holds only absolutely positioned rows, has no height of its own, and every row with it.
    assert.equal(scrollView().props['flexDirection'], 'row');
  });

  // Android's ScrollView throws "ScrollView can host only one direct child" on a second one, and
  // Fabric flattens the header and footer views away, so their content counts as children too.
  for (const horizontal of [false, true]) {
    it(`gives the ${horizontal ? 'horizontal ' : ''}scroll view one child, holding the header, rows and footer`, async () => {
      await boot({ height: VIEWPORT });
      instance.horizontal.set(horizontal);
      await settle();
      assert.equal(scrollView().children.length, 1);
      const content = scrollView().children[0]!;
      assert.equal(content.props['collapsable'], false, 'or Fabric flattens it away again');
      assert.equal(content.props['flexDirection'], horizontal ? 'row' : undefined);
      const held = labels(fabric).filter((label) => label.startsWith('list '));
      assert.deepEqual(held, ['list header', 'list footer']);
      assert.deepEqual(
        flatten([content])
          .map((node) => node.props['text'])
          .filter((text) => typeof text === 'string' && text.startsWith('list ')),
        held,
      );
    });
  }

  it('flips the list and every row when inverted', async () => {
    await boot({ height: VIEWPORT });
    instance.inverted.set(true);
    await settle();

    assert.deepEqual(scrollView().props['transform'], [{ scaleY: -1 }]);
    assert.deepEqual(
      rows()[0]?.props['transform'],
      [{ scaleY: -1 }],
      'each row is flipped back, which is what keeps its content upright',
    );
    // The rows keep their order under the flip, so the first item is the one at the bottom: a
    // transcript is passed newest first, as FlatList takes it.
    assert.equal(rows()[0]?.props['top'], 0);
    assert.equal(
      labels(fabric).find((label) => label.startsWith('row ')),
      'row 0',
    );
    // FlatList flips its header and footer cells back too; without it they read upside down.
    const wrapperOf = (label: string) =>
      flatten(fabric.committed).find((n) =>
        n.children.some((child) => child.children.some((run) => run.props['text'] === label)),
      );
    assert.deepEqual(wrapperOf('list header')?.props['transform'], [{ scaleY: -1 }]);
    assert.deepEqual(wrapperOf('list footer')?.props['transform'], [{ scaleY: -1 }]);
  });

  it('renders its overscan on both sides of what is on screen, and no further', async () => {
    await boot({ height: VIEWPORT });
    await fireEvent.scroll(host, { contentOffset: { y: 100 * ITEM_HEIGHT } });
    const shown = labels(fabric);
    // Ten rows fit, from row 100; an overscan of two either side.
    for (const label of ['row 98', 'row 111']) assert.ok(shown.includes(label), label);
    for (const label of ['row 97', 'row 112']) assert.ok(!shown.includes(label), label);
  });

  it('flips a horizontal list along x when inverted', async () => {
    await boot({ width: VIEWPORT });
    instance.horizontal.set(true);
    instance.inverted.set(true);
    await settle();
    assert.deepEqual(rows()[0]?.props['transform'], [{ scaleX: -1 }]);
  });

  it('pins a sticky row the moment the offset reaches it', async () => {
    await boot({ height: VIEWPORT });
    instance.sticky.set([5]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    assert.ok(rows().some((row) => row.props['zIndex'] === 1));
  });

  it('keeps a pinned row in its slot while the window moves on under it', async () => {
    await boot({ height: VIEWPORT });
    instance.sticky.set([0]);
    await settle();
    const list = (
      instance as unknown as { list(): { window(): { index: number; slot: number }[] } }
    ).list();
    await fireEvent.scroll(host, { contentOffset: { y: 50 * ITEM_HEIGHT } });
    const slot = list.window().find((row) => row.index === 0)!.slot;
    await fireEvent.scroll(host, { contentOffset: { y: 60 * ITEM_HEIGHT } });
    assert.equal(list.window().find((row) => row.index === 0)!.slot, slot);
  });

  it('hands a sticky row s slot on only to another sticky row', async () => {
    // Native keeps the translate it moved a sticky row by after it lets go, and only a transform
    // in a later commit puts it back. A plain row, which commits none, would be drawn wherever
    // the sticky row it took the slot from was pinned: a hole in the list.
    await boot({ height: VIEWPORT });
    instance.sticky.set([0, 200]);
    await settle();
    const list = (
      instance as unknown as {
        list(): { window(): { index: number; slot: number; parked?: boolean }[] };
      }
    ).list();
    await fireEvent.scroll(host, { contentOffset: { y: 50 * ITEM_HEIGHT } });
    const slot = list.window().find((row) => row.index === 0)!.slot;
    for (const y of [210, 300, 400]) {
      await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
      const taken = list.window().find((row) => row.slot === slot && !row.parked);
      assert.ok(!taken || taken.index === 200, `row ${taken?.index} took the sticky row's slot`);
    }
  });

  it('scrolls to the last row for an index past the end', async () => {
    await boot({ height: VIEWPORT });
    const list = (instance as unknown as { list(): { scrollToIndex(o: object): void } }).list();
    list.scrollToIndex({ index: 5000, animated: false });
    assert.deepEqual(fabric.commands.at(-1)?.args, [0, 999 * ITEM_HEIGHT, false]);
  });

  it('pins a sticky row to the edge while the rows under it pass', async () => {
    await boot({ height: VIEWPORT });
    instance.sticky.set([0, 20]);
    await settle();

    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });

    const pinned = rows().find((row) => row.props['zIndex'] === 1)!;
    assert.equal(pinned.props['top'], 5 * ITEM_HEIGHT, 'row 0 rides the offset');
    assert.ok(
      labels(fabric).includes('row 0'),
      'and is rendered even though the window has left it behind',
    );

    // Past the second sticky row, it takes over.
    await fireEvent.scroll(host, { contentOffset: { y: 25 * ITEM_HEIGHT } });
    const next = rows().find((row) => row.props['zIndex'] === 1)!;
    assert.equal(next.props['top'], 25 * ITEM_HEIGHT);
    // Gone, or kept out of sight for the next sticky row to draw in: either way, not pinned.
    const replaced = rows().filter((row) =>
      labels({ committed: [row] } as FakeFabric).includes('row 0'),
    );
    assert.ok(
      replaced.every((row) => row.props['opacity'] === 0),
      'the one it replaced is no longer pinned',
    );
  });

  it('pushes a pinned row off with the next sticky row as it arrives', async () => {
    await boot({ height: VIEWPORT });
    instance.sticky.set([0, 20]);
    await settle();
    // Row 20 is half a row short of the edge, so it has pushed row 0 half way off.
    await fireEvent.scroll(host, { contentOffset: { y: 19.5 * ITEM_HEIGHT } });
    const pinned = rows().find((row) => row.props['zIndex'] === 1)!;
    assert.ok(labels({ committed: [pinned] } as FakeFabric).includes('row 0'));
    assert.equal(pinned.props['top'], 19 * ITEM_HEIGHT, 'row 0 ends where row 20 starts');
  });

  it('gives a row the next sticky row took the place of no zIndex once it is a plain row', async () => {
    await boot({ height: VIEWPORT });
    instance.sticky.set([0, 5, 6]);
    await settle();
    // Row 6 follows row 5 with no space between them, so row 5 is pinned at its own place.
    await fireEvent.scroll(host, { contentOffset: { y: 5.5 * ITEM_HEIGHT } });
    instance.sticky.set([0, 6, 7]);
    await settle();
    const row = (label: string) =>
      rows().find((each) => labels({ committed: [each] } as FakeFabric).includes(label))!;
    assert.equal(row('row 0').props['zIndex'], 1, 'row 0 is the pinned row now');
    assert.equal(row('row 5').props['top'], 5 * ITEM_HEIGHT);
    assert.equal(row('row 5').props['zIndex'] ?? null, null, 'and row 5 is under it');
  });

  it('has native hold a sticky row still that the next one follows with no space between them', async () => {
    // Row 6 is at the edge the moment row 5 would pin there, so row 5 has nowhere to hold.
    const { native, drives } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([5, 6]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 2 * ITEM_HEIGHT } });
    const row = (label: string) =>
      rows().find((each) => labels({ committed: [each] } as FakeFabric).includes(label))!;
    assert.deepEqual(
      (drives().get(row('row 5').reactTag) as { outputRange?: number[] }).outputRange,
      [0, 0],
      'row 5 is moved nowhere',
    );
    assert.equal(drives().get(row('row 6').reactTag)?.inputRange[0], 6 * ITEM_HEIGHT);
  });

  it('has native put a row it moved back when the next sticky row comes to follow it', async () => {
    // Native keeps the translate it moved a row by after it lets go, so a row that no longer has
    // anywhere to hold is not let go: native is told to move it nowhere.
    const { native, drives } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([5, 20]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 7 * ITEM_HEIGHT } });
    const row = () =>
      rows().find((each) => labels({ committed: [each] } as FakeFabric).includes('row 5'))!;
    const range = () =>
      drives().get(row().reactTag) as { inputRange: number[]; outputRange?: number[] } | undefined;
    assert.deepEqual(range()?.inputRange, [5 * ITEM_HEIGHT, 19 * ITEM_HEIGHT]);
    instance.sticky.set([5, 6]);
    await settle();
    assert.deepEqual(range()?.outputRange, [0, 0]);
  });

  it('leaves a sticky row in its own slot when native moves it', async () => {
    const { native, drives } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 20]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });

    const pinned = rows().find((row) => row.props['zIndex'] === 1)!;
    assert.equal(pinned.props['top'], 0);
    assert.deepEqual(drives().get(pinned.reactTag)?.inputRange, [0, 19 * ITEM_HEIGHT]);
  });

  it('tells native where a jump landed, for the sticky row it moves there', async () => {
    // Native works a graph out when a value changes. A sticky row moved after a jump is a graph
    // made over an offset that has not changed since, so without being told where the scroll is,
    // native leaves the row at its own place, off screen, until the next scroll event.
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 200]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const offset = named('create').find(
      ([, , config]) => (config as { type?: string; offset?: number }).offset !== undefined,
    )![1];
    const list = (
      instance as unknown as { list(): { scrollToIndex(options: { index: number }): void } }
    ).list();
    list.scrollToIndex({ index: 250 });
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 250 * ITEM_HEIGHT } });
    await settle();
    const placed = named('set').filter(([, tag]) => tag === offset);
    assert.deepEqual(placed.at(-1), ['set', offset, 250 * ITEM_HEIGHT]);
  });

  it('tells native where a jump landed when the row it pins was already moving', async () => {
    // The same row pinned before and after the jump: its graph is not rebuilt, so only being told
    // puts native where the jump landed.
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const offset = named('create').find(
      ([, , config]) => (config as { offset?: number }).offset !== undefined,
    )![1];
    const list = (
      instance as unknown as { list(): { scrollToIndex(options: { index: number }): void } }
    ).list();
    list.scrollToIndex({ index: 100 });
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 100 * ITEM_HEIGHT } });
    await settle();
    assert.deepEqual(
      named('set')
        .filter(([, tag]) => tag === offset)
        .at(-1),
      ['set', offset, 100 * ITEM_HEIGHT],
    );
  });

  it('does not tell native a jump s offset again once the scroll has moved on', async () => {
    // A later change to a pinned row's range rebuilds its graph, which must not pull native back
    // to where an earlier jump landed.
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 200]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const list = (
      instance as unknown as { list(): { scrollToIndex(options: { index: number }): void } }
    ).list();
    list.scrollToIndex({ index: 250 });
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 250 * ITEM_HEIGHT } });
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 260 * ITEM_HEIGHT } });
    await settle();
    const before = named('set').length;
    instance.sticky.set([0, 200, 400]);
    await settle();
    assert.deepEqual(named('set').slice(before), []);
  });

  it('tells native where a direct scroll is going, before native has reported it', async () => {
    // scrollToOffset, unlike scrollToIndex, says only where to go: a render before native's
    // scroll event must hand native that, not the offset the list was last at.
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 200]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const offset = named('create').find(
      ([, , config]) => (config as { offset?: number }).offset !== undefined,
    )![1];
    const list = (
      instance as unknown as {
        list(): { scrollToOffset(options: { offset: number; animated?: boolean }): void };
      }
    ).list();
    list.scrollToOffset({ offset: 50 * ITEM_HEIGHT, animated: false });
    instance.sticky.set([0, 200, 400]);
    await settle();
    const placed = named('set').filter(([, tag]) => tag === offset);
    assert.notEqual(placed.length, 0, 'native is told');
    assert.deepEqual(placed.at(-1), ['set', offset, 50 * ITEM_HEIGHT]);
  });

  it('tells native the offset its landing event reported, whatever the header did since', async () => {
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 200]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const offset = named('create').find(
      ([, , config]) => (config as { offset?: number }).offset !== undefined,
    )![1];
    const list = (
      instance as unknown as {
        list(): { scrollToOffset(options: { offset: number; animated?: boolean }): void };
      }
    ).list();
    list.scrollToOffset({ offset: 50 * ITEM_HEIGHT, animated: false });
    // The landing event, then the header growing, both before the list renders again.
    fabric.emit(host, 'topScroll', { contentOffset: { y: 50 * ITEM_HEIGHT } });
    fabric.emit(host.children[0]!.children[0]!, 'topLayout', { layout: { height: 100 } });
    instance.sticky.set([0, 200, 400]);
    await settle();
    const placed = named('set').filter(([, tag]) => tag === offset);
    assert.deepEqual(placed.at(-1), ['set', offset, 50 * ITEM_HEIGHT]);
  });

  it('tells native no further than it can scroll, for a scroll past the end', async () => {
    // Native stops at its end and sends no event, so a target past it would stay with native.
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 200]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const offset = named('create').find(
      ([, , config]) => (config as { offset?: number }).offset !== undefined,
    )![1];
    const list = (
      instance as unknown as {
        list(): {
          scrollToOffset(options: { offset: number; animated?: boolean }): void;
          items(): readonly unknown[];
        };
      }
    ).list();
    const end = list.items().length * ITEM_HEIGHT - VIEWPORT;
    list.scrollToOffset({ offset: end + 5000, animated: false });
    instance.sticky.set([0, 200, 400]);
    await settle();
    const placed = named('set').filter(([, tag]) => tag === offset);
    assert.deepEqual(placed.at(-1), ['set', offset, end]);
  });

  it('tells native where scrollToEnd goes, in place of a jump still on its way', async () => {
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 200]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const offset = named('create').find(
      ([, , config]) => (config as { offset?: number }).offset !== undefined,
    )![1];
    const list = (
      instance as unknown as {
        list(): {
          scrollToOffset(options: { offset: number; animated?: boolean }): void;
          scrollToEnd(options?: { animated?: boolean }): void;
          items(): readonly unknown[];
        };
      }
    ).list();
    list.scrollToOffset({ offset: 50 * ITEM_HEIGHT, animated: false });
    list.scrollToEnd({ animated: false });
    instance.sticky.set([0, 200, 400]);
    await settle();
    const end = list.items().length * ITEM_HEIGHT - VIEWPORT;
    const placed = named('set').filter(([, tag]) => tag === offset);
    assert.deepEqual(placed.at(-1), ['set', offset, end]);
  });

  it('counts a header that changed since native last reported its content, for a scroll past the end', async () => {
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 200]);
    await settle();
    await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    const offset = named('create').find(
      ([, , config]) => (config as { offset?: number }).offset !== undefined,
    )![1];
    const list = (
      instance as unknown as {
        list(): {
          scrollToOffset(options: { offset: number; animated?: boolean }): void;
          items(): readonly unknown[];
        };
      }
    ).list();
    const rows = list.items().length * ITEM_HEIGHT;
    await fireEvent(host.children[0]!, 'layout', { layout: { width: 300, height: rows } });
    // The header grows; native has not reported the content again yet.
    await fireEvent(host.children[0]!.children[0]!, 'layout', { layout: { height: 100 } });
    list.scrollToOffset({ offset: rows + 5000, animated: false });
    instance.sticky.set([0, 200, 400]);
    await settle();
    const placed = named('set').filter(([, tag]) => tag === offset);
    assert.deepEqual(placed.at(-1), ['set', offset, rows + 100 - VIEWPORT]);
  });

  describe('a jump native has not yet drawn the sticky rows for', () => {
    async function jumpable(sticky: readonly number[]) {
      const { native, named } = recorder();
      await boot({ height: VIEWPORT }, { nativeAnimated: native });
      instance.sticky.set(sticky);
      await settle();
      await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
      const offset = named('create').find(
        ([, , config]) => (config as { offset?: number }).offset !== undefined,
      )![1];
      const list = (
        instance as unknown as {
          list(): { scrollToOffset(options: { offset: number; animated?: boolean }): void };
        }
      ).list();
      const sets = () =>
        named('set')
          .filter(([, tag]) => tag === offset)
          .map(([, , v]) => v);
      return { list, sets };
    }

    it('ends with the offset of the jump native made last, after events from an earlier one', async () => {
      const { list, sets } = await jumpable([0]);
      list.scrollToOffset({ offset: 100 * ITEM_HEIGHT, animated: false });
      list.scrollToOffset({ offset: 300 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 100 * ITEM_HEIGHT } });
      await settle();
      await fireEvent.scroll(host, { contentOffset: { y: 300 * ITEM_HEIGHT } });
      await settle();
      assert.equal(sets().at(-1), 300 * ITEM_HEIGHT);
    });

    it('stays armed for a jump back to where native was, while an earlier jump is on its way', async () => {
      const { list, sets } = await jumpable([0, 200]);
      list.scrollToOffset({ offset: 100 * ITEM_HEIGHT, animated: false });
      list.scrollToOffset({ offset: 5 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
      instance.sticky.set([0, 200, 400]);
      await settle();
      assert.equal(sets().at(-1), 5 * ITEM_HEIGHT);
    });

    it('is not armed by a jump to where the list already is', async () => {
      const { list, sets } = await jumpable([0, 30, 60]);
      list.scrollToOffset({ offset: 5 * ITEM_HEIGHT, animated: false });
      await settle();
      const before = sets().length;
      for (const y of [6, 20, 40, 70]) {
        await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
        await settle();
      }
      assert.deepEqual(sets().slice(before), []);
    });

    it('tells native nothing of an animated jump before native reports it moving', async () => {
      const held = holdDelayedTimers();
      try {
        const { list, sets } = await jumpable([0, 200]);
        const before = sets().length;
        list.scrollToOffset({ offset: 250 * ITEM_HEIGHT });
        instance.sticky.set([0, 200, 400]);
        await settle();
        assert.deepEqual(sets().slice(before), []);
      } finally {
        held.mock.restore();
      }
    });

    it('lets the user s drag take over from a jump that landed somewhere else', async () => {
      // A content inset can put native's end past where the list worked out the jump would land.
      const { list, sets } = await jumpable([0, 30, 60]);
      list.scrollToOffset({ offset: 50 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 50 * ITEM_HEIGHT + 34 } });
      await settle();
      await fireEvent(host, 'scrollBeginDrag', {});
      const before = sets().length;
      for (const y of [52, 60, 70]) {
        await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
        await settle();
      }
      assert.deepEqual(sets().slice(before), []);
    });

    it('tells native nothing while an animated jump is on its way, and where it landed once it has', async () => {
      // On the way native's offset changes every frame, so the last one reported trails it.
      const { list, sets } = await jumpable([0, 100, 200]);
      const before = sets().length;
      list.scrollToOffset({ offset: 250 * ITEM_HEIGHT });
      for (const y of [60, 120, 190, 240]) {
        await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
        await settle();
      }
      assert.deepEqual(sets().slice(before), []);
      await fireEvent.scroll(host, { contentOffset: { y: 250 * ITEM_HEIGHT } });
      await settle();
      assert.deepEqual(sets().slice(before), [250 * ITEM_HEIGHT]);
    });

    it('does not take a landed jump s scroll end for the next jump s', async () => {
      // iOS sends a jump's last scroll event before its scroll end, so a jump started from that
      // event (a viewableItemsChanged handler) begins before the earlier one's end arrives.
      const { list, sets } = await jumpable([0, 100, 200]);
      list.scrollToOffset({ offset: 50 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 50 * ITEM_HEIGHT } });
      list.scrollToOffset({ offset: 250 * ITEM_HEIGHT });
      await fireEvent(host, 'momentumScrollEnd', {});
      await settle();
      for (const y of [120, 190, 250]) {
        await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
        await settle();
      }
      assert.equal(sets().at(-1), 250 * ITEM_HEIGHT);
    });

    it('waits for no scroll end past a drag, for a jump that sent none', async () => {
      // Android sends no scroll end for a jump that is not animated.
      const { list, sets } = await jumpable([0, 30, 60]);
      list.scrollToOffset({ offset: 20 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 20 * ITEM_HEIGHT } });
      await settle();
      await fireEvent(host, 'scrollBeginDrag', {});
      await fireEvent.scroll(host, { contentOffset: { y: 22 * ITEM_HEIGHT } });
      await settle();
      list.scrollToOffset({ offset: 50 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 50 * ITEM_HEIGHT + 34 } });
      await fireEvent(host, 'momentumScrollEnd', {});
      await settle();
      const before = sets().length;
      for (const y of [45, 35, 25]) {
        await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
        await settle();
      }
      assert.deepEqual(sets().slice(before), []);
    });

    it('lets native s offset go once a jump that landed somewhere else comes to rest', async () => {
      // iOS does not stop a scroll at the end of the content, and what moves it next, a tap on
      // the status bar, is not a drag: the offset here trails native's while it moves.
      const { list, sets } = await jumpable([0, 30, 60]);
      list.scrollToOffset({ offset: 50 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 50 * ITEM_HEIGHT + 34 } });
      await fireEvent(host, 'momentumScrollEnd', {});
      await settle();
      const before = sets().length;
      for (const y of [45, 35, 25, 15, 5]) {
        await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
        await settle();
      }
      assert.deepEqual(sets().slice(before), []);
    });

    it('keeps telling native of a later jump after an earlier one comes to rest', async () => {
      const { list, sets } = await jumpable([0]);
      list.scrollToOffset({ offset: 100 * ITEM_HEIGHT, animated: false });
      list.scrollToOffset({ offset: 300 * ITEM_HEIGHT, animated: false });
      await fireEvent.scroll(host, { contentOffset: { y: 100 * ITEM_HEIGHT } });
      await fireEvent(host, 'momentumScrollEnd', {});
      await settle();
      await fireEvent.scroll(host, { contentOffset: { y: 300 * ITEM_HEIGHT } });
      await settle();
      assert.equal(sets().at(-1), 300 * ITEM_HEIGHT);
    });
  });

  it('leaves native s offset to native while the user scrolls', async () => {
    // Mid-fling the offset here trails native's: setting it as a new sticky row arrives would
    // pull every pinned row back by the difference for a frame.
    const { native, named } = recorder();
    await boot({ height: VIEWPORT }, { nativeAnimated: native });
    instance.sticky.set([0, 30, 60]);
    await settle();
    for (const y of [5, 20, 40, 70]) {
      await fireEvent.scroll(host, { contentOffset: { y: y * ITEM_HEIGHT } });
      await settle();
    }
    assert.deepEqual(named('set'), []);
  });

  it('gives a row that stops being sticky a slot of its own', async () => {
    // Its slot still carries the translate native moved it by, which a plain row would keep.
    await boot({ height: VIEWPORT });
    instance.sticky.set([0]);
    await settle();
    const list = (
      instance as unknown as { list(): { window(): { index: number; slot: number }[] } }
    ).list();
    const slot = list.window().find((row) => row.index === 0)!.slot;
    instance.sticky.set([]);
    await settle();
    assert.notEqual(list.window().find((row) => row.index === 0)!.slot, slot);
  });

  it('flips the rows without a style value Angular warns about in development', async () => {
    // A style binding is validated as the DOM's would be, and a transform list is not a value
    // the DOM takes: every row of an inverted list warned, which in a development build is a
    // LogBox warning per row as a chat scrolls.
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.join(' '));
    try {
      await boot({ height: VIEWPORT });
      instance.inverted.set(true);
      instance.sticky.set([0]);
      await settle();
      await fireEvent.scroll(host, { contentOffset: { y: 5 * ITEM_HEIGHT } });
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(
      warnings.filter((line) => line.includes('NG0318')),
      [],
    );
  });

  it('scrolls to a row along the axis it lays rows out on', async () => {
    await boot({ height: VIEWPORT });
    instance.horizontal.set(true);
    await settle();
    await fireEvent(host, 'layout', { layout: { width: VIEWPORT } });
    const before = fabric.commands.length;
    instance.list().scrollToIndex({ index: 10, animated: false });
    assert.deepEqual(fabric.commands.slice(before), [
      { viewName: 'ScrollView', name: 'scrollTo', args: [10 * ITEM_HEIGHT, 0, false] },
    ]);
  });

  it('reports what is on screen, and only when the set changes', async () => {
    await boot({ height: VIEWPORT });
    assert.deepEqual(instance.viewable().slice(0, 3), [0, 1, 2], 'from the first layout');

    const before = instance.changes;
    await fireEvent.scroll(host, { contentOffset: { y: 4 } });
    assert.equal(instance.changes, before, 'four points moved nothing in or out');

    await fireEvent.scroll(host, { contentOffset: { y: 10 * ITEM_HEIGHT } });
    assert.equal(instance.viewable()[0], 10, 'the first fully-visible row');
    assert.ok(instance.changes > before);
  });

  describe('a header that changes size while the list is scrolled', () => {
    // Native keeps its offset, so the rows move by the difference with no scroll event.
    const header = () => scrollView().children[0]!.children[0]!;
    const resize = (height: number) => fireEvent(header(), 'layout', { layout: { height } });

    it('renders the rows the header moved onto the screen', async () => {
      await boot({ height: VIEWPORT });
      await resize(0);
      await fireEvent.scroll(host, { contentOffset: { y: 100 * ITEM_HEIGHT } });
      await resize(50 * ITEM_HEIGHT);
      await settle();
      const shown = labels(fabric);
      assert.ok(shown.includes('row 50'), shown.join(', '));
    });

    it('announces the rows now on screen', async () => {
      await boot({ height: VIEWPORT });
      await resize(ITEM_HEIGHT);
      await fireEvent.scroll(host, { contentOffset: { y: 11 * ITEM_HEIGHT } });
      assert.equal(instance.viewable()[0], 10);
      await resize(6 * ITEM_HEIGHT);
      await settle();
      assert.equal(instance.viewable()[0], 5);
    });

    it('fires endReached when the header shrinking brings the end within reach', async () => {
      await boot({ height: VIEWPORT });
      const rows = 1000 * ITEM_HEIGHT;
      await resize(600);
      // 900 from the end, past the 800 that endReachedThreshold 2 fires within.
      await fireEvent.scroll(host, { contentOffset: { y: rows + 600 - VIEWPORT - 900 } });
      assert.deepEqual(instance.ends, []);
      await resize(0);
      await settle();
      assert.deepEqual(instance.ends, [300]);
    });
  });
});

/**
 * A list of mixed heights, which is the only shape that can see the window being measured from
 * the wrong row. Every uniform fixture cancels the error out.
 */
describe('windowed list with mixed row heights', () => {
  let Component: Type<unknown>;

  before(async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    Component = mod['VirtualMixed'] as Type<unknown>;
  });

  it('renders to the bottom of the viewport, not to the bottom of its overscan', async () => {
    const height = 400;
    const { fabric } = await render(Component);

    const host = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
    await fireEvent(host(), 'layout', { layout: { height } });

    // The first thirty rows are 200 tall and the rest are 20, so scrolling to just past the tall
    // block puts two very tall rows behind the viewport and short ones ahead of it.
    const offset = 30 * 200;
    await fireEvent.scroll(host(), { contentOffset: { y: offset } });

    const rendered = flatten(fabric.committed)
      .map((n) => String(n.props['nativeID'] ?? ''))
      .filter((id) => id.startsWith('row'))
      .map((id) => Number(id.slice(3)))
      .sort((a, b) => a - b);

    assert.ok(rendered.length > 0, 'something is rendered');

    // Every row whose box overlaps the viewport has to be there. Anything missing is a gap the
    // user sees as the list ending early.
    const heightOf = (index: number) => (index < 30 ? 200 : 20);
    const topOf = (index: number) => (index <= 30 ? index * 200 : 30 * 200 + (index - 30) * 20);
    const needed: number[] = [];
    for (let i = 0; i < 200; i++) {
      const top = topOf(i);
      if (top + heightOf(i) > offset && top < offset + height) needed.push(i);
    }

    const missing = needed.filter((i) => !rendered.includes(i));
    assert.deepEqual(missing, [], `rows on screen but not rendered: ${missing.join(', ')}`);
  });
});

describe('windowed list scrolled partway into a tall row', () => {
  const VIEW = 600;
  const TALL = 400;
  const SHORT = 20;
  let Component: Type<unknown>;

  before(async () => {
    const mod = await compileFixture('fixtures/virtual.ts');
    Component = mod['VirtualTallRow'] as Type<unknown>;
  });

  const cases = [
    { name: 'the first row', tall: 0, measured: false, horizontal: false },
    { name: 'a row further down', tall: 50, measured: false, horizontal: false },
    { name: 'a row measuring itself', tall: 0, measured: true, horizontal: false },
    { name: 'a horizontal list', tall: 0, measured: false, horizontal: true },
  ];

  for (const { name, tall, measured, horizontal } of cases) {
    it(`renders every row down to the end of the viewport, for ${name}`, async () => {
      const { fabric, instance, detectChanges } = await render(Component);
      const page = instance as {
        tall: { set(index: number): void };
        measured: { set(on: boolean): void };
        horizontal: { set(on: boolean): void };
      };
      page.tall.set(tall);
      page.measured.set(measured);
      page.horizontal.set(horizontal);
      await detectChanges();

      const host = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
      await fireEvent(host(), 'layout', { layout: { width: VIEW, height: VIEW } });

      // Ten points short of the end of the tall row, which is still the first one on screen.
      const topOf = (index: number) => index * SHORT + (index > tall ? TALL - SHORT : 0);
      const offset = topOf(tall) + TALL - 10;
      const contentOffset = horizontal ? { x: offset, y: 0 } : { x: 0, y: offset };
      await fireEvent.scroll(host(), { contentOffset });

      const rendered = new Set(
        flatten(fabric.committed)
          .map((n) => /^row(\d+)$/.exec(String(n.props['nativeID'] ?? ''))?.[1])
          .filter((id) => id !== undefined)
          .map(Number),
      );
      const needed: number[] = [];
      for (let i = 0; i < 200; i++) {
        const height = i === tall ? TALL : SHORT;
        if (topOf(i) + height > offset && topOf(i) < offset + VIEW) needed.push(i);
      }
      const missing = needed.filter((i) => !rendered.has(i));
      assert.deepEqual(missing, [], `rows on screen but not rendered: ${missing.join(', ')}`);
      assert.ok(rendered.size < 200, 'the list is still windowed');
    });
  }
});
