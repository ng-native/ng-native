/**
 * What a commit costs beyond the nodes that changed. These drive the engine directly, because the
 * questions are about the reconcile walk and have nothing to do with Angular.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  Engine,
  claimHost,
  markComponentHost,
  type EngineNode,
  type StyleSheet,
} from '@ng-native/fabric';
import { resetStyleStats, styleStats } from '../fabric/src/css.ts';
import { createFakeFabric, type FakeFabric, type FakeFabricNode } from '@ng-native/testing';

const sheet: StyleSheet = {
  rules: [
    {
      compounds: [{ classes: ['row'] }],
      combinators: [],
      specificity: 10,
      order: 0,
      declarations: { padding: 4, color: 'red' },
    },
  ],
};

describe('what a commit touches', () => {
  let fabric: FakeFabric;
  let colours: number;
  let assets: number;
  let engine: Engine;

  beforeEach(() => {
    fabric = createFakeFabric();
    colours = 0;
    assets = 0;
    engine = new Engine(fabric, 1, {
      processColor: (value) => (colours++, value),
      resolveAssetSource: (value) => (assets++, { uri: String(value) }),
    });
  });

  const rows = (container: EngineNode, count: number): EngineNode[] =>
    Array.from({ length: count }, () => {
      const row = engine.createElement('view', sheet);
      engine.addClass(row, 'row');
      const text = engine.createElement('text', sheet);
      engine.appendChild(text, engine.createText('hi'));
      engine.appendChild(row, text);
      engine.appendChild(container, row);
      return row;
    });

  it('processes no colour on an ancestor that only has a dirty subtree', () => {
    const outer = engine.createElement('view');
    engine.setProp(outer, 'style', { backgroundColor: 'red' });
    const inner = engine.createElement('view');
    engine.setProp(inner, 'style', { borderColor: 'blue' });
    const label = engine.createText('a');
    engine.appendChild(engine.root, outer);
    engine.appendChild(outer, inner);
    engine.appendChild(inner, label);
    engine.commit();
    assert.equal(colours, 2, 'each colour once on mount');

    colours = 0;
    engine.setText(label, 'b');
    engine.commit();
    assert.equal(colours, 0, 'the ancestors are clean; nothing about them is recomputed');
  });

  it('processes only the props that changed, so a stable source is not resolved again', () => {
    const image = engine.createElement('image');
    engine.setProp(image, 'source', 42);
    engine.appendChild(engine.root, image);
    engine.commit();
    assert.equal(assets, 1);

    engine.setProp(image, 'testID', 'hero');
    engine.commit();
    assert.equal(assets, 1, 'the source did not change, so it was not resolved again');
  });

  it('re-resolves nothing below a container whose inline style changed', () => {
    const container = engine.createElement('view', sheet);
    engine.appendChild(engine.root, container);
    rows(container, 200);
    engine.commit();

    resetStyleStats();
    engine.setProp(container, 'style', { opacity: 0.5 });
    engine.commit();
    assert.equal(styleStats.nodesResolved, 0, 'inline style is not part of the cascade');
    assert.equal(fabric.calls.cloneWithProps, 1, 'only the container re-cloned');
  });

  it('sends a command to the committed handle', () => {
    const input = engine.createElement('text-input');
    engine.appendChild(engine.root, input);
    engine.commit();

    engine.dispatchCommand(input, 'focus', []);
    assert.deepEqual(fabric.commands, [{ viewName: 'TextInput', name: 'focus', args: [] }]);
  });

  it('ignores a command for a node that has not been committed yet', () => {
    const input = engine.createElement('text-input');
    engine.dispatchCommand(input, 'focus', []);
    assert.deepEqual(fabric.commands, []);
  });
});

describe('a class change on the engine root', () => {
  it('restyles the descendants it matches, with nothing else changed', () => {
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1);
    const dark: StyleSheet = {
      rules: [
        {
          compounds: [{ classes: ['dark'] }, { classes: ['row'] }],
          combinators: ['descendant'],
          specificity: 20,
          order: 0,
          declarations: { backgroundColor: 'black' },
        },
      ],
    };
    const row = engine.createElement('view', dark);
    engine.addClass(row, 'row');
    engine.appendChild(engine.root, row);
    engine.commit();
    const background = () => fabric.committed[0]?.props['backgroundColor'];
    assert.equal(background(), undefined);

    engine.addClass(engine.root, 'dark');
    engine.commit();
    assert.equal(background(), 'black');
  });
});

describe('a primitive used without its component', () => {
  const dev = { dev: true };

  it('is reported once per element name in dev', () => {
    const reports: string[] = [];
    const original = console.error;
    console.error = (message: string) => reports.push(message);
    try {
      const engine = new Engine(createFakeFabric(), 1, dev);
      engine.appendChild(engine.root, engine.createElement('text'));
      engine.appendChild(engine.root, engine.createElement('text'));
      engine.appendChild(engine.root, engine.createElement('scroll-view'));
      engine.commit();
    } finally {
      console.error = original;
    }
    assert.equal(reports.length, 2, 'text once, scroll-view once');
    assert.match(reports[0]!, /<text>.*import.*\bText\b/s);
    assert.match(reports[1]!, /<scroll-view>.*\bScrollView\b/s);
  });

  it('is silent for a claimed node, a component host, and outside dev', () => {
    const reports: string[] = [];
    const original = console.error;
    console.error = (message: string) => reports.push(message);
    try {
      const engine = new Engine(createFakeFabric(), 1, dev);
      const text = engine.createElement('text');
      claimHost(text);
      engine.appendChild(engine.root, text);
      // A name no table knows is fine when a component is mounted on it; a bare one is a typo,
      // which `unknown-element.test.ts` covers.
      const card = engine.createElement('x-card');
      markComponentHost(card);
      engine.appendChild(engine.root, card);
      engine.commit();

      const release = new Engine(createFakeFabric(), 1);
      release.appendChild(release.root, release.createElement('text'));
      release.commit();
    } finally {
      console.error = original;
    }
    assert.deepEqual(reports, []);
  });
});

/**
 * The native animation driver writes to a view by react tag, so the tag the engine gave a node
 * has to be reachable from the outside. `findNodeHandle` returns a number it is handed
 * unchanged, which is what lets an animated graph point at one of our nodes with no React
 * instance anywhere.
 */
describe("a node's react tag", () => {
  it('is reported once the node has been committed, and not before', () => {
    const engine = new Engine(createFakeFabric(), 1);
    const view = engine.createElement('view');
    assert.equal(engine.tagOf(view), null, 'nothing exists natively yet');

    engine.appendChild(engine.root, view);
    engine.commit();

    const tag = engine.tagOf(view);
    assert.equal(typeof tag, 'number');
    assert.notEqual(tag, 0, 'root tags are odd, view tags are even and non-zero');
    assert.equal(tag! % 2, 0);
  });

  it('is stable across commits, so a connected animation keeps writing to the same view', () => {
    const engine = new Engine(createFakeFabric(), 1);
    const view = engine.createElement('view');
    engine.appendChild(engine.root, view);
    engine.commit();
    const tag = engine.tagOf(view);

    engine.setProp(view, 'testID', 'changed');
    engine.commit();

    assert.equal(engine.tagOf(view), tag);
  });

  it('stays the tag the node was created with when other nodes are created after it', () => {
    // A re-cloned node recorded the engine's newest tag rather than its own, so once anything
    // else had been created, a prop change on a map pointed its tag at another view, and
    // expo-maps' setCameraPosition failed with SwiftUIViewNotFound on every call after.
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1);
    const map = engine.createElement('view');
    engine.appendChild(engine.root, map);
    engine.commit();
    const tag = engine.tagOf(map);
    assert.equal(tag, fabric.committed[0]!.reactTag);

    engine.appendChild(engine.root, engine.createElement('view'));
    engine.commit();
    engine.setProp(map, 'testID', 'moved');
    engine.commit();

    assert.equal(engine.tagOf(map), tag);
  });
});

describe('the react tags a surface uses', () => {
  const tagsOf = (fabric: FakeFabric) => {
    const all: number[] = [];
    const walk = (nodes: FakeFabric['committed']) =>
      nodes.forEach((node) => (all.push(node.reactTag), walk(node.children)));
    walk(fabric.committed);
    return all;
  };

  const surface = (rootTag: number, count: number) => {
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, rootTag);
    for (let i = 0; i < count; i++) engine.appendChild(engine.root, engine.createElement('view'));
    engine.commit();
    return tagsOf(fabric);
  };

  it('keeps clear of the tags React hands out in the same app', () => {
    // React numbers its views 2, 4, 6... on every surface it renders, and a development build
    // always has one: LogBox, which renders a warning on a surface of its own. Native keeps one
    // registry of views by tag for all surfaces, so a view of React's with a tag of ours was a
    // second view under one tag, and the first console.warn crashed the app natively in
    // -[RCTComponentViewRegistry dequeueComponentViewWithComponentHandle:tag:].
    const ours = surface(1, 50);
    const reactsFirstMillion = 2 * 1_000_000;
    assert.ok(
      ours.every((tag) => tag > reactsFirstMillion),
      `lowest tag ${Math.min(...ours)}`,
    );
    assert.ok(
      ours.every((tag) => tag % 2 === 0 && tag < 2 ** 31),
      'even, and an int32 as native keeps it',
    );
  });

  it('gives two surfaces different tags', () => {
    const first = new Set(surface(1, 20));
    assert.ok(surface(11, 20).every((tag) => !first.has(tag)));
  });
});

describe('what a commit sends', () => {
  const committed = (props: Record<string, unknown>) => {
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1);
    const view = engine.createElement('view');
    for (const [key, value] of Object.entries(props)) engine.setProp(view, key, value);
    engine.appendChild(engine.root, view);
    engine.commit();
    return fabric.committed[0]!.props;
  };

  it("converts a drop-shadow filter's colour, which Android refuses as a string", () => {
    // Android's filter parser reads the colour as a number and throws on a string, taking the
    // whole surface down, where a box shadow's string colour is only dropped.
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1, { processColor: (value) => `processed ${value}` });
    const view = engine.createElement('view');
    engine.setProp(view, 'style', {
      filter: [{ brightness: 0.5 }, { dropShadow: { offsetX: 0, offsetY: 4, color: 'red' } }],
    });
    engine.appendChild(engine.root, view);
    engine.commit();
    assert.deepEqual(fabric.committed[0]!.props['filter'], [
      { brightness: 0.5 },
      { dropShadow: { offsetX: 0, offsetY: 4, color: 'processed red' } },
    ]);
  });

  it('sends no brush for a fill or stroke that is no colour native reads', () => {
    // react-native-svg stops the app on a solid brush with no colour in it, as processColor
    // answers for a value it cannot read.
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1, {
      processColor: (value) => (value === 'red' ? 0xffff0000 : null),
    });
    for (const paint of ['red', 'not-a-colour']) {
      const path = engine.createElement('path');
      engine.setProp(path, 'style', { fill: paint, stroke: paint });
      engine.appendChild(engine.root, path);
    }
    engine.commit();
    assert.deepEqual(
      fabric.committed.map((each) => [each.props['fill'], each.props['stroke']]),
      [
        [
          { type: 0, payload: 0xffff0000 },
          { type: 0, payload: 0xffff0000 },
        ],
        [undefined, undefined],
      ],
    );
  });

  it('takes the paint off a shape whose fill turns into a colour native cannot read', () => {
    // Fabric keeps a prop a clone leaves out, and JSI leaves out one that is undefined: the old
    // paint goes only when null is sent for it.
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1, {
      processColor: (value) => (value === 'red' ? 0xffff0000 : null),
    });
    const path = engine.createElement('path');
    engine.setProp(path, 'style', { fill: 'red' });
    engine.appendChild(engine.root, path);
    engine.commit();
    engine.setProp(path, 'style', { fill: 'not-a-colour' });
    engine.commit();
    assert.equal(fabric.committed[0]!.props['fill'] ?? null, null);
  });

  it('sends no paint for none, on a shape created with it and on one changed to it', () => {
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1, {
      processColor: (value) => (value === 'red' ? 0xffff0000 : null),
    });
    const created = engine.createElement('path');
    engine.setProp(created, 'style', { fill: 'none', stroke: 'none' });
    engine.appendChild(engine.root, created);
    const changed = engine.createElement('path');
    engine.setProp(changed, 'style', { fill: 'red' });
    engine.appendChild(engine.root, changed);
    engine.commit();
    engine.setProp(changed, 'style', { fill: 'none' });
    engine.commit();
    const [first, second] = fabric.committed;
    assert.equal(first!.props['fill'], null);
    assert.equal(first!.props['stroke'], null);
    assert.equal(second!.props['fill'], null);
  });

  it('sends no brush an icon made of a colour native reads nothing in', () => {
    // @ng-native/icons builds its solid brush before the engine sees it, with whatever
    // processColor answered: null for a colour it cannot read.
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1);
    const path = engine.createElement('path');
    engine.setProp(path, 'fill', { type: 0, payload: null });
    engine.setProp(path, 'stroke', { type: 0, payload: 0xffff0000 });
    engine.appendChild(engine.root, path);
    engine.commit();
    const [committed] = fabric.committed;
    assert.equal(committed!.props['fill'], undefined);
    assert.deepEqual(committed!.props['stroke'], { type: 0, payload: 0xffff0000 });
  });

  it('keeps hyphenated attributes to the engine, since no native prop is spelt that way', () => {
    const props = committed({ 'data-row': '3', testID: 'row' });
    assert.equal(props['data-row'], undefined);
    assert.equal(props['testID'], 'row');
  });

  it('sizes from an intrinsic size, leaving the height to an aspect ratio the style sets', () => {
    const props = committed({
      intrinsicSize: { width: 100, height: 50 },
      style: { aspectRatio: 1 },
    });
    assert.deepEqual([props['width'], props['height'], props['aspectRatio']], [100, undefined, 1]);
  });
});

describe('a clone with new children', () => {
  /** A box of views named by `nativeID`, and what each commit hands native for it. */
  function scene(names: readonly string[]) {
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1);
    const box = engine.createElement('view');
    engine.setProp(box, 'nativeID', 'box');
    engine.appendChild(engine.root, box);
    const views = new Map<string, EngineNode>();
    for (const name of names) {
      const view = engine.createElement('view');
      engine.setProp(view, 'nativeID', name);
      engine.appendChild(box, view);
      views.set(name, view);
    }
    engine.commit();
    const handed: unknown[][] = [];
    let appended = 0;
    const { cloneNodeWithNewChildren, cloneNodeWithNewChildrenAndProps, appendChild } = fabric;
    fabric.cloneNodeWithNewChildren = (...args) => {
      handed.push(args);
      return cloneNodeWithNewChildren(...args);
    };
    fabric.cloneNodeWithNewChildrenAndProps = (...args) => {
      handed.push(args);
      return cloneNodeWithNewChildrenAndProps(...args);
    };
    fabric.appendChild = (...args) => (appended++, appendChild(...args));
    const inBox = (): string[] =>
      fabric.committed[0]!.children.map((child) => String(child.props['nativeID']));
    return { fabric, engine, box, views, handed, inBox, appended: () => appended };
  }

  it('hands native the children as an array in the one call, appending none after', () => {
    const s = scene(['a', 'b']);
    const c = s.engine.createElement('view');
    s.engine.setProp(c, 'nativeID', 'c');
    s.engine.appendChild(s.box, c);
    s.engine.commit();
    assert.deepEqual(s.inBox(), ['a', 'b', 'c']);
    const [call] = s.handed;
    assert.equal(s.handed.length, 1);
    assert.equal(call!.length, 2, 'the node and its children, and no props that did not change');
    assert.ok(Array.isArray(call![1]));
    assert.deepEqual(
      (call![1] as FakeFabricNode[]).map((child) => child.props['nativeID']),
      ['a', 'b', 'c'],
    );
    assert.equal(s.appended(), 0);
  });

  it('hands them before the props where the props changed as well', () => {
    const s = scene(['a']);
    s.engine.setProp(s.box, 'testID', 'changed');
    s.engine.removeChild(s.box, s.views.get('a')!);
    s.engine.commit();
    const [call] = s.handed;
    assert.equal(call!.length, 3);
    assert.deepEqual(call![1], []);
    assert.equal((call![2] as Record<string, unknown>)['testID'], 'changed');
    assert.deepEqual(s.inBox(), []);
    assert.equal(s.fabric.committed[0]!.props['testID'], 'changed');
  });

  it('commits the children as they are now: none, one, many, reordered', () => {
    const s = scene(['a', 'b', 'c', 'd']);
    const at = (name: string) => s.views.get(name)!;
    s.engine.insertBefore(s.box, at('d'), at('a'));
    s.engine.insertBefore(s.box, at('b'), null);
    s.engine.commit();
    assert.deepEqual(s.inBox(), ['d', 'a', 'c', 'b']);
    // As many as before, in other places: appended, which lays them out again. No other change is.
    assert.equal(s.appended(), 4);
    s.engine.removeChild(s.box, at('a'));
    s.engine.removeChild(s.box, at('c'));
    s.engine.commit();
    assert.deepEqual(s.inBox(), ['d', 'b']);
    s.engine.removeChild(s.box, at('d'));
    s.engine.commit();
    assert.deepEqual(s.inBox(), ['b']);
    s.engine.removeChild(s.box, at('b'));
    s.engine.commit();
    assert.deepEqual(s.inBox(), []);
    assert.equal(s.appended(), 4);
  });
});
