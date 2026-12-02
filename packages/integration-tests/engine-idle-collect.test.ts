/**
 * The engine collects garbage once the app is idle after it removed many views (`idle-collect.ts`):
 * a removed view's native shadow node is freed only when its JavaScript handle is collected, and
 * Hermes, which cannot see that native memory, otherwise holds it for as long as it likes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { Engine, type EngineNode } from '@ng-native/fabric';
import { createFakeFabric } from '@ng-native/testing';

describe('a collection once idle after removing many views', () => {
  const scope = globalThis as { gc?: () => void };
  const had = Object.getOwnPropertyDescriptor(scope, 'gc');
  let collections: number;
  let engine: Engine;

  beforeEach(() => {
    collections = 0;
    scope.gc = () => void collections++;
    mock.timers.enable({ apis: ['setTimeout'] });
    // Made after `gc` is in place: the engine takes the runtime's collection as it is made.
    engine = new Engine(createFakeFabric(), 1);
  });

  afterEach(() => {
    engine.dispose();
    mock.timers.reset();
    if (had) Object.defineProperty(scope, 'gc', had);
    else delete scope.gc;
  });

  /** `count` rows committed, then removed and destroyed as Angular destroys a view's nodes. */
  function removeRows(count: number): void {
    const rows: EngineNode[] = [];
    for (let i = 0; i < count; i++) {
      const row = engine.createElement('view');
      engine.appendChild(engine.root, row);
      rows.push(row);
    }
    engine.commit();
    for (const row of rows) {
      engine.removeChild(engine.root, row);
      engine.destroyNode(row);
    }
    engine.commit();
  }

  it('collects a second after the commit that removed them', () => {
    removeRows(600);
    mock.timers.tick(999);
    assert.equal(collections, 0, 'not while the app may still be busy');
    mock.timers.tick(1);
    assert.equal(collections, 1);
    mock.timers.tick(5000);
    assert.equal(collections, 1, 'once, until more is removed');
  });

  it('waits while the app keeps committing', () => {
    removeRows(600);
    mock.timers.tick(800);
    const view = engine.createElement('view');
    engine.appendChild(engine.root, view);
    engine.commit();
    mock.timers.tick(800);
    assert.equal(collections, 0, 'the commit started the wait again');
    mock.timers.tick(200);
    assert.equal(collections, 1);
  });

  it('waits no longer for a commit that changes nothing', () => {
    removeRows(600);
    // A clock or a change-detection pass that leaves the tree as it is.
    for (let at = 0; at < 4; at++) {
      mock.timers.tick(250);
      assert.equal(engine.commit(), false);
    }
    assert.equal(collections, 1);
  });

  it('collects within ten seconds while the app keeps committing', () => {
    removeRows(600);
    const view = engine.createElement('view');
    engine.appendChild(engine.root, view);
    // A frame of an animation driven from JavaScript, every 100 ms.
    for (let frame = 1; frame < 100; frame++) {
      engine.setProp(view, 'nativeID', `frame-${frame}`);
      assert.equal(engine.commit(), true);
      mock.timers.tick(100);
    }
    assert.equal(collections, 0, 'not before ten seconds');
    mock.timers.tick(100);
    assert.equal(collections, 1);
    mock.timers.tick(5000);
    assert.equal(collections, 1, 'once, until more is removed');
  });

  it('counts the views destroyed across commits', () => {
    removeRows(300);
    mock.timers.tick(5000);
    assert.equal(collections, 0, 'too few yet');
    removeRows(300);
    mock.timers.tick(1000);
    assert.equal(collections, 1);
  });

  it('counts again from none after a collection', () => {
    removeRows(600);
    mock.timers.tick(1000);
    assert.equal(collections, 1);
    removeRows(100);
    mock.timers.tick(10_000);
    assert.equal(collections, 1, 'a hundred more are too few');
  });

  it('does not collect for a few views', () => {
    removeRows(100);
    mock.timers.tick(10_000);
    assert.equal(collections, 0);
  });

  it('does not collect for an engine that is gone', () => {
    removeRows(600);
    engine.dispose();
    mock.timers.tick(10_000);
    assert.equal(collections, 0);
  });

  it('does not collect for an engine that commits once it is gone', () => {
    removeRows(600);
    engine.dispose();
    // A commit can still reach a disposed engine: from a listener that disposed it, say.
    engine.commit();
    mock.timers.tick(10_000);
    assert.equal(collections, 0);
  });
});
