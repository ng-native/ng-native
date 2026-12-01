/**
 * Children that change places, laid out where they are now. React Native lays a view out again
 * for children handed over together only where their number, or the style in some place, is not
 * what it was: rows alike in style that changed places stayed where they were, whatever order they
 * were committed in. React appends them one at a time, which always lays the view out again.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Engine, scrollsOverflow, type EngineNode } from '@ng-native/fabric';
import { compileCss, createFakeFabric } from '@ng-native/testing';
import { layOutFabric } from './laid-out-fabric.ts';

const CSS =
  '.row { height: 20px } .tall { height: 50px } .inline { display: inline-block; width: 50px; height: 20px }' +
  ' .block { display: block } .first { order: -1 } .last { order: 1 } .faded { opacity: 0.5 }';

/** A parent of rows named by letter, and where each row is. */
function scene(names: string, build?: (engine: Engine, parent: EngineNode) => void, row = 'row') {
  const fabric = layOutFabric(createFakeFabric(), { keeps: true });
  const engine = new Engine(fabric, 1, { globalStyles: compileCss(CSS, 'app.css') as never });
  const parent = engine.createElement('view');
  engine.appendChild(engine.root, parent);
  build?.(engine, parent);
  const rows = new Map<string, EngineNode>();
  for (const name of names) {
    const node = engine.createElement('view');
    engine.setClasses(node, row);
    engine.setProp(node, 'nativeID', name);
    engine.appendChild(parent, node);
    rows.set(name, node);
  }
  engine.commit();
  const at = (name: string) => rows.get(name)!;
  return {
    engine,
    fabric,
    parent,
    at,
    /** Put a row before another, or last, as Angular moves one. */
    move: (name: string, before?: string) =>
      engine.insertBefore(parent, at(name), before ? at(before) : null),
    /** Every row's place along an axis, in the order asked. */
    places: (order: string, side: 'top' | 'left' = 'top') => {
      engine.commit();
      return [...order].map((name) => fabric.box(name)[side]);
    },
  };
}

describe('children that change places', () => {
  it('are each laid out in the place they are in now', () => {
    const s = scene('abcd');
    assert.deepEqual(s.places('abcd'), [0, 20, 40, 60]);
    s.move('b', 'd');
    assert.deepEqual(s.places('acbd'), [0, 20, 40, 60]);
  });

  it('are laid out so where they change in how they are drawn too', () => {
    const s = scene('ab');
    s.move('a');
    for (const name of 'ab') s.engine.setProp(s.at(name), 'style', { opacity: 0.5 });
    s.engine.setProp(s.parent, 'style', { backgroundColor: 'red' });
    assert.deepEqual(s.places('ba'), [0, 20]);
  });

  it('are laid out so in an element that scrolls its overflow', () => {
    const s = scene('abc', (engine, parent) => {
      scrollsOverflow(parent);
      engine.setProp(parent, 'style', { overflow: 'scroll', height: 100 });
    });
    s.move('a');
    assert.deepEqual(s.places('bca'), [0, 20, 40]);
  });

  it('are laid out so in a wrapper, with its props and without', () => {
    for (const gap of [0, 5]) {
      const s = scene('abc', (engine, parent) =>
        engine.wrapChildren(parent, { viewName: 'View', props: {} }),
      );
      s.move('a');
      if (gap) s.engine.setProp(s.parent, 'style', { gap });
      assert.deepEqual(s.places('bca'), [0, 20 + gap, 40 + 2 * gap]);
    }
  });

  it('are laid out so in a line of boxes among blocks', () => {
    const s = scene('abc', (engine, parent) => engine.setClasses(parent, 'block'), 'inline');
    const block = s.engine.createElement('view');
    s.engine.setClasses(block, 'row');
    s.engine.appendChild(s.parent, block);
    const places = s.places('abc', 'left');
    assert.ok(places[0]! < places[1]! && places[1]! < places[2]!);
    // A line is kept by its first box, which stays: with another first it would be a new line.
    s.move('c', 'b');
    assert.deepEqual(s.places('acb', 'left'), places);
  });

  it('are laid out so where `order` puts them in another', () => {
    const s = scene('abc');
    s.engine.setClasses(s.at('c'), 'row first');
    assert.deepEqual(s.places('cab'), [0, 20, 40]);
    s.engine.setClasses(s.at('c'), 'row');
    assert.deepEqual(s.places('abc'), [0, 20, 40]);
  });

  it('are laid out so by an `order` set again once it has been taken away', () => {
    const s = scene('abc');
    for (let time = 0; time < 2; time++) {
      s.engine.setClasses(s.at('c'), 'row first');
      assert.deepEqual(s.places('cab'), [0, 20, 40]);
      s.engine.setClasses(s.at('c'), 'row');
      assert.deepEqual(s.places('abc'), [0, 20, 40]);
    }
  });

  it('are laid out so by one `order` in place of another', () => {
    const s = scene('abc');
    s.engine.setClasses(s.at('c'), 'row first');
    assert.deepEqual(s.places('cab'), [0, 20, 40]);
    s.engine.setClasses(s.at('c'), 'row');
    s.engine.setClasses(s.at('b'), 'row first');
    assert.deepEqual(s.places('bac'), [0, 20, 40]);
  });

  it('are laid out so where `order` swaps two that are drawn another way too', () => {
    const s = scene('ab');
    // Both have new views to commit, so neither is found by the one it had.
    s.engine.setClasses(s.at('a'), 'row last faded');
    s.engine.setClasses(s.at('b'), 'row faded');
    assert.deepEqual(s.places('ba'), [0, 20]);
    s.engine.setClasses(s.at('a'), 'row');
    s.engine.setClasses(s.at('b'), 'row');
    assert.deepEqual(s.places('ab'), [0, 20]);
  });

  it('are laid out so by a commit after one that only drew them', () => {
    const s = scene('abc');
    s.engine.setProp(s.at('a'), 'style', { opacity: 0.5 });
    s.engine.commit();
    s.move('a');
    s.engine.commit();
    s.engine.setProp(s.at('b'), 'style', { opacity: 0.5 });
    assert.deepEqual(s.places('bca'), [0, 20, 40]);
  });
});

describe('what lays nothing out again', () => {
  /** How many children are appended as `change` is committed, after what `first` did was. */
  const appended = (
    change: (s: ReturnType<typeof scene>) => void,
    first?: (s: ReturnType<typeof scene>) => void,
  ) => {
    const s = scene('abc');
    first?.(s);
    s.engine.commit();
    const append = s.fabric.appendChild.bind(s.fabric);
    let count = 0;
    s.fabric.appendChild = (parent, child) => {
      count++;
      return append(parent, child);
    };
    change(s);
    s.engine.commit();
    return count;
  };
  const fade = (s: ReturnType<typeof scene>) =>
    s.engine.setProp(s.at('b'), 'style', { opacity: 0.5 });

  it('is a child drawn another way, so a colour or a frame of a transform costs no layout', () => {
    assert.equal(appended(fade), 0);
  });

  it('is one drawn another way where an `order` has been set', () => {
    assert.equal(
      appended(fade, (s) => s.engine.setClasses(s.at('c'), 'row first')),
      0,
    );
  });

  it('is one drawn another way once an `order` has been taken away', () => {
    const count = appended(fade, (s) => {
      s.engine.setClasses(s.at('c'), 'row first');
      s.engine.commit();
      s.engine.setClasses(s.at('c'), 'row');
    });
    assert.equal(count, 0);
  });

  it('is the count changing, which native lays out for by itself', () => {
    assert.equal(
      appended((s) => s.engine.removeChild(s.parent, s.at('b'))),
      0,
    );
  });
});
