/**
 * Cost and leak behaviour at size. `incremental-commit.test.ts` proves incremental commit is
 * *correct*; these prove it stays cheap as the tree grows, and that churn does not accumulate.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import type { Type } from '@angular/core';
import { mount, type MountResult } from '@ng-native/platform';
import { Engine, type EngineNode } from '@ng-native/fabric';
import { NativeRendererFactory } from '@ng-native/platform';
import { createFakeFabric, type FakeFabric } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const ROWS = 1000;

interface Scale {
  setRows(rows: { id: number; label: string }[]): void;
}

const makeRows = (count: number, prefix = 'row') =>
  Array.from({ length: count }, (_, i) => ({ id: i, label: `${prefix} ${i}` }));

function walk(node: EngineNode): EngineNode[] {
  return [node, ...node.childList.flatMap(walk)];
}

describe('engine at scale', () => {
  let Component: Type<unknown>;
  let fabric: FakeFabric;
  let app: MountResult;
  let instance: Scale;

  before(async () => {
    const mod = await compileFixture('fixtures/scale.ts');
    Component = mod['Scale'] as Type<unknown>;
  });

  beforeEach(async () => {
    fabric = createFakeFabric();
    app = mount(1, Component, fabric);
    instance = app.componentRef.instance as Scale;
    await settle();
  });

  it(`mounts ${ROWS} rows in one commit`, async () => {
    fabric.reset();
    const started = performance.now();
    instance.setRows(makeRows(ROWS));
    await settle();
    const elapsed = performance.now() - started;

    assert.equal(fabric.calls.completeRoot, 1, 'one commit for the whole list');
    // pressable + text + raw text per row.
    assert.equal(fabric.calls.createNode, ROWS * 3, 'each row created exactly once');
    console.log(`      ${ROWS} rows mounted in ${elapsed.toFixed(0)}ms`);
  });

  it('updates one row in a large list without touching the rest', async () => {
    instance.setRows(makeRows(ROWS));
    await settle();
    fabric.reset();

    const rows = makeRows(ROWS);
    rows[500] = { id: 500, label: 'edited' };
    const started = performance.now();
    instance.setRows(rows);
    await settle();
    const elapsed = performance.now() - started;

    assert.equal(fabric.calls.createNode, 0, 'nothing new is created');
    // The changed raw text, its <text>, its <pressable>, the list <view>, and the host.
    const clones =
      fabric.calls.cloneWithChildren +
      fabric.calls.cloneWithProps +
      fabric.calls.cloneWithChildrenAndProps;
    assert.ok(clones <= 8, `only the spine re-clones, got ${clones}`);
    console.log(`      1 of ${ROWS} rows updated with ${clones} clones in ${elapsed.toFixed(0)}ms`);
  });

  it('does not accumulate nodes or listeners across add/remove churn', async () => {
    /** Every listener the retained tree is holding, which is not the same as none. */
    const listeners = () =>
      walk(app.engine.root).reduce((total, node) => total + (node.listeners?.size ?? 0), 0);

    const baseline = walk(app.engine.root).length;
    /*
     * A count rather than an assertion that there are none, which is what this used to say.
     *
     * That held by accident: nothing in the starting tree happened to register a listener, so
     * "no accumulation" and "nothing at all" gave the same answer. They stopped agreeing the day
     * every pressable began listening for pointer enter and leave, and the test failed for a
     * change that leaked nothing. What it is actually about is the difference across the churn.
     */
    const baselineListeners = listeners();

    for (let cycle = 0; cycle < 5; cycle++) {
      instance.setRows(makeRows(200, `cycle ${cycle}`));
      await settle();
      instance.setRows([]);
      await settle();
    }

    assert.equal(
      walk(app.engine.root).length,
      baseline,
      'the retained tree returns to its starting size',
    );
    assert.equal(
      listeners(),
      baselineListeners,
      'and holds no more listeners than it started with',
    );
  });

  it('releases committed handles for removed subtrees', async () => {
    instance.setRows(makeRows(200));
    await settle();
    instance.setRows([]);
    await settle();

    const stillCommitted = walk(app.engine.root).filter((node) => node.committed !== null);
    const names = stillCommitted.map((node) => node.tag).sort();
    // Only the surviving static subtree, and the root component's host above it, hold a Fabric
    // handle. The engine root is never committed itself: commit() walks its children straight
    // into the root child set.
    assert.deepEqual(names, ['#text', 'text', 'view', 'view', 'x-scale']);
  });
});

describe('a long child list', () => {
  /** How many children `change` reads of a parent's, which has `count` runs of text. */
  function reads(
    tag: string,
    count: number,
    inline: boolean,
    change: (engine: Engine, parent: EngineNode) => void,
  ): number {
    const engine = new Engine(createFakeFabric(), 1);
    const parent = engine.createElement(tag);
    engine.appendChild(engine.root, parent);
    // One elsewhere, as web-compat says of HTML's elements: the engine settles inline boxes.
    if (inline) engine.setInline(engine.createElement('span'), 'always');
    for (let i = 0; i < count; i++) engine.appendChild(parent, engine.createText('a'));
    let read = 0;
    parent.childList = new Proxy(parent.childList, {
      get(list, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) read++;
        return Reflect.get(list, key, receiver) as unknown;
      },
    });
    change(engine, parent);
    return read;
  }

  const changes: Record<string, (engine: Engine, parent: EngineNode) => void> = {
    'a child appended': (engine, parent) => engine.appendChild(parent, engine.createText('b')),
    'a child inserted at the end': (engine, parent) =>
      engine.insertBefore(parent, engine.createText('b'), null),
    "its first run's text changed": (engine, parent) => engine.setText(parent.childList[0]!, 'b '),
    "its last run's text changed": (engine, parent) =>
      engine.setText(parent.childList.at(-1)!, 'b '),
  };
  // A native view and text, in an app with no inline elements and in one with some elsewhere.
  for (const [tag, inline] of [
    ['view', false],
    ['view', true],
    ['text', false],
    ['text', true],
  ] as const) {
    for (const [name, change] of Object.entries(changes)) {
      it(`is not read for ${name}, in a ${tag}${inline ? ' of an app with inline elements' : ''}`, () => {
        assert.equal(reads(tag, 1000, inline, change), reads(tag, 10, inline, change));
      });
    }
  }

  it('is not read again for each empty run of a line, as each looks for what is before it', () => {
    /** How often the first of `count` empty runs before an inline-block is read by a commit. */
    const readsOfFirst = (count: number): number => {
      const engine = new Engine(createFakeFabric(), 1, {});
      const renderer = new NativeRendererFactory(engine).createRenderer(null, null);
      const block = engine.createElement('view');
      engine.appendChild(engine.root, block);
      renderer.setStyle(block, 'display', 'block');
      for (let i = 0; i < count; i++) engine.appendChild(block, engine.createText(''));
      const box = engine.createElement('view');
      renderer.setStyle(box, 'display', 'inline-block');
      engine.appendChild(block, box);
      let read = 0;
      Object.defineProperty(block.childList[0]!, 'nodeText', { get: () => (read++, '') });
      engine.commit();
      return read;
    };
    assert.ok(readsOfFirst(10) > 0, 'the run is read');
    assert.equal(readsOfFirst(1000), readsOfFirst(10));
  });

  it('is read once where another child is inserted before one', () => {
    // As far as that child to find it, and from there on as splicing moves those after it along.
    const insert = (at: number) => (engine: Engine, parent: EngineNode) =>
      engine.insertBefore(parent, engine.createText('b'), parent.childList.at(at)!);
    for (const [tag, inline, at] of [
      ['view', true, -1],
      ['text', false, 0],
      ['text', true, 0],
    ] as const) {
      const extra = reads(tag, 10, inline, insert(at)) - 10;
      assert.ok(extra < 10, `${extra} reads over one of each child, in a ${tag}`);
      assert.equal(reads(tag, 1000, inline, insert(at)), 1000 + extra, tag);
    }
  });
});
