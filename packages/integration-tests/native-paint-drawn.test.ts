/**
 * What native has been told to paint is drawn. iOS's animated module updates the views its graphs
 * are connected to as a value is set or an animation starts or stops, and not as a graph is made
 * and connected. A graph made at the values it paints sets none of them, so a transform taken away
 * stayed where it had been until something else in the app was animated.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Engine } from '@ng-native/fabric';
import { NativeScrollDriver } from '../fabric/src/native-drive.ts';
import { NativePainter, type PaintValues } from '../fabric/src/native-paint.ts';
import { createLaidOutFabric } from './laid-out-fabric.ts';
import { recorder } from './native-animated.ts';

const TAG = 10;
const moved = (...entries: [property: string, value: number][]) => ({
  transform: entries.map(([property, value]) => ({ property, value })),
});

describe('what native paints on a view', () => {
  function scene() {
    const rec = recorder();
    const painter = new NativePainter(rec.native);
    const view = {};
    return {
      rec,
      painter,
      view,
      paint: (values: object) => painter.paint(view, TAG, values as PaintValues),
      /** Drawn, and the same as what it was told. */
      drawn: () => {
        assert.deepEqual(rec.shown(TAG), rec.painted(TAG));
        return rec.shown(TAG);
      },
    };
  }

  it('is drawn as it is first painted', () => {
    const s = scene();
    s.paint(moved(['translateY', -60]));
    assert.deepEqual(s.drawn(), { transform: [{ translateY: -60 }] });
  });

  it('is drawn once a transform has been taken away', () => {
    const s = scene();
    s.paint(moved(['translateX', 0], ['translateY', -60]));
    s.paint({ transform: [] });
    assert.deepEqual(s.drawn(), { transform: [] });
  });

  it('is drawn in another shape: other entries, another prop, and one painted whole', () => {
    const s = scene();
    s.paint(moved(['translateY', -60]));
    s.paint(moved(['scale', 2]));
    assert.deepEqual(s.drawn(), { transform: [{ scale: 2 }] });
    s.paint({ ...moved(['scale', 2]), opacity: 0.5 });
    assert.deepEqual(s.drawn(), { transform: [{ scale: 2 }], opacity: 0.5 });
    s.paint({ opacity: 0.5, colors: { backgroundColor: [1, 2, 3, 1] } });
    assert.deepEqual(s.drawn(), { opacity: 0.5, backgroundColor: [1, 2, 3, 1] });
    const literal = [{ matrix: [1, 0, 0, 1] }];
    s.paint({ transform: { literal } });
    assert.deepEqual(s.drawn(), { transform: literal });
  });

  it('is drawn where it eases from, with nothing to ease', () => {
    const s = scene();
    const at = moved(['translateY', -60]) as PaintValues;
    s.painter.ease(s.view, TAG, at, at, [0, 1], () => {});
    assert.deepEqual(s.drawn(), { transform: [{ translateY: -60 }] });
  });

  it('is set once for each change, with nothing more sent to a graph it has', () => {
    const s = scene();
    s.paint(moved(['translateX', 0], ['translateY', -10]));
    const before = s.rec.named('set').length;
    s.paint(moved(['translateX', 0], ['translateY', -20]));
    assert.equal(s.rec.named('set').length, before + 1);
    assert.equal(
      s.rec.named('create').length,
      new Set(s.rec.named('create').map((c) => c[1])).size,
    );
  });

  it('lets go of every node it made', () => {
    const s = scene();
    for (const values of [
      moved(['translateY', 1]),
      { transform: [] },
      { transform: { literal: [] } },
    ]) {
      s.paint(values);
    }
    s.painter.release(s.view);
    const tags = (name: string) => s.rec.named(name).map((call) => call[1] as number);
    assert.deepEqual(tags('drop').sort(), tags('create').sort());
  });
});

describe('values native sets on a view an animation has let go', () => {
  it('are drawn, with a transform of nothing among them', () => {
    const rec = recorder();
    const driver = new NativeScrollDriver(rec.native);
    const view = {};
    driver.set(view, TAG, { transform: [{ property: 'translateY', value: 5 }] });
    assert.deepEqual(rec.shown(TAG), { transform: [{ translateY: 5 }] });
    driver.set(view, TAG, { transform: [] });
    assert.deepEqual(rec.shown(TAG), { transform: [] });
    const props = rec.named('toView').at(-1)![1];
    driver.forget(view);
    const tags = (name: string) => rec.named(name).map((call) => call[1] as number);
    // The props node goes first of the last graph's four: a transform, a style, it and the value.
    assert.equal(tags('drop').at(-4), props);
    assert.deepEqual(tags('drop').sort(), tags('create').sort());
  });
});

it('draws the last view of a commit whose transforms were taken away', () => {
  const rec = recorder();
  const fabric = createLaidOutFabric();
  let now = 0;
  const engine = new Engine(fabric, 1, { nativeAnimated: rec.native, now: () => now });
  const views = ['a', 'b'].map((name) => {
    const view = engine.createElement('view');
    engine.setProp(view, 'nativeID', name);
    engine.appendChild(engine.root, view);
    return view;
  });
  const move = (y: number | null) => {
    now += 16;
    engine.advanceAnimations();
    for (const view of views) {
      engine.setProp(view, 'transform', y === null ? null : [{ translateX: 0 }, { translateY: y }]);
    }
    engine.commit();
  };
  engine.commit();
  for (const y of [-10, -20, -30, -40]) move(y);
  move(null);
  for (const view of views) {
    assert.deepEqual(rec.shown(engine.tagOf(view)), { transform: [] });
  }
});
