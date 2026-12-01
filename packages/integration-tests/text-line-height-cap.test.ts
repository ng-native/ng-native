/**
 * A text's `maxFontSizeMultiplier` caps its line height on Android as it caps its text size.
 *
 * React Native's Android text scales a run's `fontSize` by the system text size capped by
 * `maxFontSizeMultiplier`, but its `lineHeight` by the whole system text size
 * (`TextAttributeProps.lineHeight`, `toPixelFromSP` without the cap). At a text size of 3.2, an
 * 11 point text capped at 1.25 with a 15 point line was drawn in a 48 point line box, with its
 * letters at the bottom of it and out of a 16 point box. iOS caps both
 * (`RCTEffectiveFontSizeMultiplierFromTextAttributes`). So on Android the engine commits the
 * line height that the whole text size scales to the capped one: 15 * 1.25 / 3.2.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Engine, registerPlatformComponents, type EngineNode } from '@ng-native/fabric';
import { createFakeFabric, type FakeFabric, type FakeFabricNode } from '@ng-native/testing';

const { compileCss } = createRequire(import.meta.url)('@ng-native/metro/css/compile.cjs');

const WINDOW = { width: 400, height: 800, colorScheme: 'light' } as const;

const all = (nodes: readonly FakeFabricNode[]): FakeFabricNode[] =>
  nodes.flatMap((node) => [node, ...all(node.children)]);

function scene(fontScale: number, css = '') {
  const fabric: FakeFabric = createFakeFabric();
  const engine = new Engine(fabric, 1, {
    globalStyles: compileCss(css, 'app.css') as never,
    conditions: { ...WINDOW, fontScale },
  });
  const text = (id: string, props: Record<string, unknown> = {}, words = '12:00'): EngineNode => {
    const node = engine.createElement('text');
    engine.setProp(node, 'testID', id);
    for (const [key, value] of Object.entries(props)) engine.setProp(node, key, value);
    engine.appendChild(node, engine.createText(words));
    return node;
  };
  const show = (node: EngineNode): EngineNode => (engine.appendChild(engine.root, node), node);
  /** A prop committed on the view called `id`, its line height unless it says. */
  const line = (id: string, key = 'lineHeight'): unknown => {
    engine.commit();
    return all(fabric.committed).find((node) => node.props['testID'] === id)!.props[key];
  };
  return { engine, text, show, line };
}

/** What Android draws a committed line height of a run that scales with the text size as. */
const drawn = (line: unknown, fontScale: number): number => (line as number) * fontScale;

const close = (actual: number, expected: number, message?: string): void =>
  assert.ok(Math.abs(actual - expected) < 1e-9, message ?? `${actual} is not ${expected}`);

describe('a capped line height on Android', () => {
  beforeEach(() => registerPlatformComponents('android'));
  afterEach(() => registerPlatformComponents('ios'));

  it('is drawn at the capped text size, from an inline style', () => {
    const s = scene(3.2);
    s.show(
      s.text('clock', {
        style: { position: 'absolute', top: 0, left: 0, width: 60, fontSize: 11, lineHeight: 15 },
        numberOfLines: 1,
        maxFontSizeMultiplier: 1.25,
      }),
    );
    close(drawn(s.line('clock'), 3.2), 18.75);
  });

  it('is drawn at the capped text size, from a class in points or unitless', () => {
    const s = scene(
      3.2,
      '.px { font-size: 11px; line-height: 15px } .unitless { font-size: 11px; line-height: 1.37 }',
    );
    for (const id of ['px', 'unitless']) {
      const node = s.text(id, { maxFontSizeMultiplier: 1.25 });
      s.engine.setClasses(node, id);
      s.engine.appendChild(node, s.text(`${id} run`));
      s.show(node);
    }
    close(drawn(s.line('px'), 3.2), 15 * 1.25);
    close(drawn(s.line('unitless'), 3.2), 11 * 1.37 * 1.25);
    close(drawn(s.line('px run'), 3.2), 15 * 1.25, 'a run inheriting the class');
    close(drawn(s.line('unitless run'), 3.2), 11 * 1.37 * 1.25, 'a run inheriting the class');
  });

  it('is left as written where the cap is not reached, is absent, or the text does not scale', () => {
    const s = scene(3.2);
    s.show(s.text('over', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 4 }));
    s.show(s.text('none', { style: { lineHeight: 15 } }));
    s.show(s.text('below one', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 0.5 }));
    s.show(
      s.text('fixed', {
        style: { lineHeight: 15 },
        maxFontSizeMultiplier: 1.25,
        allowFontScaling: false,
      }),
    );
    assert.equal(s.line('over'), 15);
    assert.equal(s.line('none'), 15);
    assert.equal(s.line('below one'), 15);
    assert.equal(s.line('fixed'), 15, 'Android draws it in points, unscaled');
  });

  it('caps the line a nested text takes from its paragraph, or has of its own', () => {
    const s = scene(3.2);
    const clock = s.text('clock', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 1.25 });
    const taken = s.text('taken');
    const own = s.text('own', { style: { lineHeight: 20 } });
    s.engine.appendChild(clock, taken);
    s.engine.appendChild(clock, own);
    s.show(clock);
    close(drawn(s.line('taken'), 3.2), 15 * 1.25);
    close(drawn(s.line('own'), 3.2), 20 * 1.25);
  });

  it('follows a nested text that caps, or does not scale, differently from its paragraph', () => {
    const s = scene(3.2);
    const clock = s.text('clock', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 1.25 });
    const wider = s.text('wider', { maxFontSizeMultiplier: 2 });
    const fixed = s.text('fixed', { allowFontScaling: false });
    s.engine.appendChild(clock, wider);
    s.engine.appendChild(clock, fixed);
    s.show(clock);
    close(drawn(s.line('wider'), 3.2), 15 * 2);
    assert.equal(s.line('fixed'), 15);

    const plain = s.show(s.text('plain', { style: { lineHeight: 15 } }));
    const capped = s.text('capped', { maxFontSizeMultiplier: 1.25 });
    s.engine.appendChild(plain, capped);
    close(drawn(s.line('capped'), 3.2), 15 * 1.25, 'a cap of its own in a paragraph without one');
    assert.equal(s.line('plain'), 15);
  });

  it('follows a cap set, changed and taken away at runtime, on the paragraph and what it holds', () => {
    const s = scene(3.2);
    const clock = s.show(s.text('clock', { style: { lineHeight: 15 } }));
    const taken = s.text('taken');
    s.engine.appendChild(clock, taken);
    s.engine.appendChild(taken, s.text('deeper'));
    assert.equal(s.line('clock'), 15);
    assert.equal(s.line('taken'), 15);
    assert.equal(s.line('deeper'), 15);

    s.engine.setProp(clock, 'maxFontSizeMultiplier', 1.25);
    close(drawn(s.line('clock'), 3.2), 15 * 1.25);
    close(drawn(s.line('taken'), 3.2), 15 * 1.25);
    close(drawn(s.line('deeper'), 3.2), 15 * 1.25, 'a run inside a run');

    s.engine.setProp(clock, 'maxFontSizeMultiplier', 2);
    close(drawn(s.line('clock'), 3.2), 15 * 2);
    close(drawn(s.line('taken'), 3.2), 15 * 2);

    s.engine.setProp(clock, 'allowFontScaling', false);
    assert.equal(s.line('clock'), 15);
    assert.equal(s.line('taken'), 15);
    s.engine.setProp(clock, 'allowFontScaling', undefined);

    s.engine.setProp(clock, 'maxFontSizeMultiplier', undefined);
    assert.equal(s.line('clock'), 15);
    assert.equal(s.line('taken'), 15);
  });

  it('follows the system text size changing at runtime', () => {
    const s = scene(3.2);
    const clock = s.show(
      s.text('clock', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 1.25 }),
    );
    s.engine.appendChild(clock, s.text('taken'));
    close(drawn(s.line('taken'), 3.2), 18.75);

    for (const fontScale of [2, 1, 1.25, 3.2]) {
      s.engine.updateConditions({ ...WINDOW, fontScale });
      for (const id of ['clock', 'taken']) {
        close(
          drawn(s.line(id), fontScale),
          15 * Math.min(fontScale, 1.25),
          `${id} at ${fontScale}`,
        );
      }
    }
  });

  it('follows the line height changing and going away', () => {
    const s = scene(3.2);
    const clock = s.show(
      s.text('clock', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 1.25 }),
    );
    s.engine.appendChild(clock, s.text('taken'));
    s.engine.setProp(clock, 'style', { lineHeight: 30 });
    close(drawn(s.line('clock'), 3.2), 30 * 1.25);
    close(drawn(s.line('taken'), 3.2), 30 * 1.25);
    s.engine.setProp(clock, 'style', {});
    assert.equal(s.line('clock') ?? null, null);
    assert.equal(s.line('taken') ?? null, null);
  });

  it('keeps the least height of the paragraph at the capped line', () => {
    const s = scene(3.2);
    s.show(s.text('clock', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 1.25 }));
    assert.equal(s.line('clock', 'minHeight'), 18.75);
  });
});

describe('a capped line height on iOS', () => {
  it('is committed as written, since iOS caps it natively', () => {
    const s = scene(3.2);
    const clock = s.show(
      s.text('clock', { style: { lineHeight: 15 }, maxFontSizeMultiplier: 1.25 }),
    );
    s.engine.appendChild(clock, s.text('taken'));
    assert.equal(s.line('clock'), 15);
    assert.equal(s.line('taken'), 15);
  });
});
