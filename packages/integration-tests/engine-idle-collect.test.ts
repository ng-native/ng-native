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

describe('trimming the heap after the idle collection', () => {
  type Internal = { getInstrumentedStats?: () => { js_heapSize?: number } };
  const scope = globalThis as { gc?: () => void; HermesInternal?: Internal };
  const hadGc = Object.getOwnPropertyDescriptor(scope, 'gc');
  const hadInternal = Object.getOwnPropertyDescriptor(scope, 'HermesInternal');
  const MB = 1 << 20;
  let collections: number;
  /** The heap's size, which each collection brings down by one 4 MB segment to `floor`. */
  let heap: number;
  let floor: number;
  /** What the app allocates by the time collection `count` ends. */
  let gcGrows: (count: number) => number;
  /** What collection `count` does to the clock. */
  let gcTakes: (count: number) => void;
  let engine: Engine;

  beforeEach(() => {
    collections = 0;
    heap = 116 * MB;
    floor = 20 * MB;
    gcGrows = () => 0;
    gcTakes = () => {};
    scope.gc = () => {
      collections++;
      heap = Math.max(floor, heap - 4 * MB) + gcGrows(collections);
      gcTakes(collections);
    };
    scope.HermesInternal = { getInstrumentedStats: () => ({ js_heapSize: heap }) };
    mock.timers.enable({ apis: ['setTimeout'] });
    // Made after both are in place: the engine takes them as it is made.
    engine = new Engine(createFakeFabric(), 1);
  });

  afterEach(() => {
    engine.dispose();
    mock.timers.reset();
    for (const [name, had] of [
      ['gc', hadGc],
      ['HermesInternal', hadInternal],
    ] as const) {
      if (had) Object.defineProperty(scope, name, had);
      else delete scope[name];
    }
  });

  /**
   * `ms` of time, a millisecond at a time: the mock runs a timer set by another that fires within
   * the same tick only on the next.
   */
  function elapse(ms: number): void {
    for (let at = 0; at < ms; at++) mock.timers.tick(1);
  }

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

  it('collects again while the heap shrinks, and stops once it does not', () => {
    removeRows(600);
    elapse(1000);
    assert.equal(collections, 1, 'the idle collection');
    elapse(5000);
    assert.equal(heap, floor, 'down to what is live');
    // 24 collections take 116 MB to 20; then two that leave it there.
    assert.equal(collections, 26);
    elapse(10_000);
    assert.equal(collections, 26, 'and no more');
  });

  it('lets the app run between the collections', () => {
    removeRows(600);
    elapse(1000);
    elapse(15);
    assert.equal(collections, 1, 'not before 16 ms');
    elapse(1);
    assert.equal(collections, 2);
  });

  it('stops when a commit changes something', () => {
    removeRows(600);
    elapse(1000 + 16 * 3);
    assert.equal(collections, 4);
    const view = engine.createElement('view');
    engine.appendChild(engine.root, view);
    engine.commit();
    elapse(10_000);
    assert.equal(collections, 4, 'the app is busy again; too few were destroyed to start over');
  });

  it('carries on through a commit that changes nothing', () => {
    removeRows(600);
    elapse(1000 + 16 * 3);
    assert.equal(engine.commit(), false);
    elapse(10_000);
    assert.equal(heap, floor);
  });

  it('stops for an engine that is gone', () => {
    removeRows(600);
    elapse(1000 + 16 * 3);
    engine.dispose();
    elapse(10_000);
    assert.equal(collections, 4);
  });

  it('stops after 64 more however much the heap still shrinks', () => {
    heap = 1024 * MB;
    removeRows(600);
    elapse(60_000);
    assert.equal(collections, 65);
  });

  it('goes by the least the heap has been, through one that grew it', () => {
    gcGrows = (count) => (count === 2 ? 12 * MB : 0);
    removeRows(600);
    elapse(10_000);
    // 116 to 112, to 120 as the app allocated, to 116: two in a row above 112, so no more.
    assert.equal(collections, 3);
  });

  it('stops after a collection that took longer than 8 ms', () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    let clock = 0;
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: { now: () => clock },
    });
    try {
      gcTakes = (count) => {
        clock += count === 4 ? 9 : 8;
      };
      removeRows(600);
      elapse(10_000);
      assert.equal(collections, 4);
    } finally {
      if (had) Object.defineProperty(globalThis, 'performance', had);
    }
  });

  it('trims after an idle collection that took longer than 8 ms', () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    let clock = 0;
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: { now: () => clock },
    });
    try {
      // The idle collection also frees what the removed rows left, so it is the long one.
      gcTakes = (count) => {
        clock += count === 1 ? 40 : 2;
      };
      removeRows(600);
      elapse(10_000);
      // 116 down to the 20 MB floor, a segment a collection, then two that leave it no smaller.
      assert.equal(heap, 20 * MB);
      assert.equal(collections, 26);
    } finally {
      if (had) Object.defineProperty(globalThis, 'performance', had);
    }
  });

  it('does not trim after the collection the app kept busy past ten seconds', () => {
    removeRows(600);
    // A change every half second: the idle collection never comes, the one at ten seconds does.
    for (let at = 500; at < 10_000; at += 500) {
      elapse(500);
      engine.appendChild(engine.root, engine.createElement('view'));
      engine.commit();
    }
    elapse(600);
    assert.equal(collections, 1, 'the collection at ten seconds');
    elapse(10_000);
    assert.equal(collections, 1, 'and no trim among the work of the app');
  });

  it('stops trimming at a turn that comes late, the thread held up by other work', () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    let clock = 0;
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: { now: () => clock },
    });
    try {
      removeRows(600);
      for (let at = 0; at < 10_000; at++) {
        // 40 ms of other work just after the fourth trimming collection.
        if (at === 1000 + 16 * 4 + 1) clock += 40;
        clock++;
        mock.timers.tick(1);
      }
      // The idle collection and four trimming ones, then the late turn gives up.
      assert.equal(collections, 5);
      assert.ok(heap > floor);
    } finally {
      if (had) Object.defineProperty(globalThis, 'performance', had);
    }
  });

  it('collects once where the runtime reports no heap size', () => {
    delete scope.HermesInternal;
    engine.dispose();
    engine = new Engine(createFakeFabric(), 1);
    removeRows(600);
    elapse(10_000);
    assert.equal(collections, 1);
  });

  it('collects once where reading the heap size throws', () => {
    scope.HermesInternal = {
      getInstrumentedStats: () => {
        throw new Error('no stats');
      },
    };
    engine.dispose();
    engine = new Engine(createFakeFabric(), 1);
    removeRows(600);
    elapse(10_000);
    assert.equal(collections, 1);
  });
});
