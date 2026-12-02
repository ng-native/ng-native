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
