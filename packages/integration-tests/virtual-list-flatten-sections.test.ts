/**
 * Sections on `<virtual-list>` itself, from `flattenSections`: what `<section-list>` lacks, a
 * grid, a horizontal or inverted list and rows that size themselves, with the headers pinned by
 * `[virtualListStickyLevel]`.
 *
 * The geometry throughout: a list 300 wide and 400 along its axis, of four sections of ten
 * contacts. A header is 30 along the list, a contact 40 and a footer 0, so section `s` is rows
 * `12s` (its header) to `12s + 11` (its footer), and one after another they are 430 long.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import type { Type, WritableSignal } from '@angular/core';
import { fireEvent, render, settle, type FakeFabricNode } from '@ng-native/testing';
import { compileFixture } from './compile.ts';
import { holdStickySettle, type StickySettleClock } from './sticky-settle-clock.ts';

const WIDTH = 300;
const VIEWPORT = 400;
const HEADER = 30;
const SECTION = 430;

interface Instance {
  horizontal: WritableSignal<boolean>;
  inverted: WritableSignal<boolean>;
  columns: WritableSignal<number>;
}

let clock: StickySettleClock;
beforeEach(() => {
  clock = holdStickySettle();
});
afterEach(() => clock.restore());

let mod: Record<string, unknown>;
before(async () => {
  mod = await compileFixture('fixtures/virtual-sections.ts');
});

describe('sections on a virtual list, from flattenSections', () => {
  it("pins a section's header while its items scroll, until the next header pushes it off", async () => {
    const { at, row, scroll } = await boot();
    await scroll(200);
    assert.equal(at(0), 200, 'the first header is at the leading edge');
    await scroll(SECTION - HEADER + 10);
    assert.equal(at(0), SECTION - HEADER, 'and ends where the next starts');
    await scroll(SECTION);
    assert.equal(at(12), SECTION, 'the next header is pinned in its place');
    assert.equal(row(0)?.props['zIndex'] ?? null, null, 'and the first no longer');
  });

  it('puts each header and footer across a grid on a line of its own, and pins the header', async () => {
    const { at, row, scroll } = await boot((page) => page.columns.set(3));
    // A section is its header's line, four lines of contacts and its footer's empty line.
    const section = HEADER + 4 * 40;
    assert.deepEqual(across(row(0)!), { x: 0, width: WIDTH }, 'the header spans the grid');
    assert.deepEqual(across(row(1)!), { x: 0, width: 100 }, 'its contacts are in columns');
    assert.equal(at(10), HEADER + 3 * 40, 'the last contact is on a line of its own');
    assert.deepEqual(across(row(11)!), { x: 0, width: WIDTH }, 'the footer spans the grid');
    assert.equal(at(11), section, 'on a line after it');
    await scroll(100);
    assert.equal(at(0), 100, 'the header is pinned');
    assert.deepEqual(across(row(12)!), { x: 0, width: WIDTH }, 'the next header spans the grid');
    assert.equal(at(12), section, 'on a line after the footer');
    assert.deepEqual([at(13), across(row(13)!).x], [section + HEADER, 0]);
  });

  it('pins the headers along x on a horizontal list', async () => {
    const { row, scrollView } = await boot((page) => page.horizontal.set(true));
    await fireEvent.scroll(scrollView(), { contentOffset: { x: 200 } });
    assert.equal(row(0)?.props['left'], 200);
  });

  it('pins the headers on an inverted list, each still flipped back', async () => {
    const { at, row, scroll } = await boot((page) => page.inverted.set(true));
    await scroll(200);
    assert.equal(at(0), 200);
    assert.deepEqual(row(0)?.props['transform'], [{ scaleY: -1 }]);
  });

  it('pins the headers over rows that size themselves', async () => {
    const { drawn, scroll } = await bootFlow();
    await scroll(200);
    assert.equal(drawn(0), 200, 'the first header is at the leading edge');
    await scroll(SECTION - HEADER + 10);
    assert.equal(drawn(0), SECTION - HEADER, 'and ends where the next starts');
    await scroll(SECTION + 50);
    assert.equal(drawn(12), SECTION + 50, 'the next header is pinned');
  });
});

async function boot(setUp?: (instance: Instance) => void) {
  const rendered = await render(mod['VirtualSections'] as Type<unknown>);
  const fabric = rendered.fabric;
  if (setUp) {
    setUp(rendered.instance as Instance);
    await settle();
  }
  const scrollView = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
  await fireEvent(scrollView(), 'layout', { layout: { width: WIDTH, height: VIEWPORT } });
  /** A row in the window, and not one parked off screen for reuse. */
  const row = (index: number) =>
    flatten(fabric.committed).find(
      (n) => n.props['nativeID'] === `row${index}` && n.props['opacity'] !== 0,
    );
  const at = (index: number) => row(index)?.props['top'];
  const scroll = (y: number) => fireEvent.scroll(scrollView(), { contentOffset: { y } });
  return { row, at, scroll, scrollView };
}

/** The sections on rows that size themselves, each measured as native would once laid out. */
async function bootFlow() {
  const rendered = await render(mod['VirtualSectionsFlow'] as Type<unknown>);
  const fabric = rendered.fabric;
  const scrollView = () => flatten(fabric.committed).find((n) => n.viewName === 'ScrollView')!;
  await fireEvent(scrollView(), 'layout', { layout: { width: WIDTH, height: VIEWPORT } });
  const rows = () =>
    flatten(fabric.committed).filter(
      (n) => /^row\d+$/.test(String(n.props['nativeID'] ?? '')) && n.props['opacity'] !== 0,
    );
  const indexOf = (node: FakeFabricNode) => Number(String(node.props['nativeID']).slice(3));
  const row = (index: number) => rows().find((n) => indexOf(n) === index);
  const sizeOf = (index: number) => (index % 12 === 0 ? HEADER : index % 12 === 11 ? 0 : 40);
  /** Measure every rendered row, and those a measurement brings into the window. */
  const measureAll = async () => {
    const done = new Set<number>();
    for (let pending = rows().map(indexOf); pending.length;) {
      for (const index of pending) {
        done.add(index);
        const node = row(index);
        if (node) {
          await fireEvent(node, 'layout', {
            layout: { x: 0, y: 0, width: WIDTH, height: sizeOf(index) },
          });
        }
      }
      pending = rows()
        .map(indexOf)
        .filter((index) => !done.has(index));
    }
  };
  const canvas = () => scrollView().children[0]!.children[1]!;
  /** Where flow puts a row: after the spacer and each row before it. */
  const placed = (index: number): number => {
    const [spacer, ...children] = canvas().children;
    let along = Number(spacer!.props['height'] ?? 0);
    for (const child of children) {
      if (child.props['position'] === 'absolute' || child.props['opacity'] === 0) continue;
      if (/^row\d+$/.test(String(child.props['nativeID'])) && indexOf(child) === index) {
        return along;
      }
      along += sizeOf(indexOf(child));
    }
    return NaN;
  };
  /** Where a row is drawn: where flow puts it, moved by its transform. */
  const drawn = (index: number) => {
    const transform = (row(index)?.props['transform'] ?? []) as { translateY?: number }[];
    return placed(index) + transform.reduce((sum, t) => sum + (t.translateY ?? 0), 0);
  };
  const scroll = async (y: number) => {
    await fireEvent.scroll(scrollView(), { contentOffset: { y } });
    await measureAll();
    await settle();
  };
  await measureAll();
  return { drawn, scroll };
}

/** Where a slot sits across the list, from its insets, resolved against the width. */
function across(node: FakeFabricNode): { x: number; width: number } {
  const side = (physical: string, logical: string) =>
    resolve(node.props[physical] ?? node.props[logical]);
  const left = side('left', 'start') + side('marginLeft', 'marginStart');
  const right = side('right', 'end') + side('marginRight', 'marginEnd');
  return { x: Math.round(left), width: Math.round(WIDTH - left - right) };
}

function resolve(value: unknown): number {
  if (typeof value === 'string' && value.endsWith('%')) return (parseFloat(value) * WIDTH) / 100;
  return typeof value === 'number' ? value : 0;
}

function flatten(nodes: FakeFabricNode[]): FakeFabricNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}
