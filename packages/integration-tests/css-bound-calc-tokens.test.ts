/**
 * A `calc()`, `min()` or `max()` of tokens bound as a style while the app runs, as Taiga UI sizes
 * a field's text: `el.style.fontSize = 'calc(1.25rem + var(--tui-font-offset))'`. Worked out where
 * the tokens are known, as the same sum in a stylesheet is, where native was sent the text.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { Engine, type EngineNode } from '@ng-native/fabric';
import { NativeRendererFactory } from '@ng-native/platform';
import { createFakeFabric, type FakeFabricNode } from '@ng-native/testing';

const require = createRequire(import.meta.url);
const { compileCss } = require('@ng-native/metro/css/compile.cjs');
const flatten = (nodes: readonly FakeFabricNode[]): FakeFabricNode[] =>
  nodes.flatMap((node) => [node, ...flatten(node.children)]);

/** The props a view in `.a` commits with `prop` bound to `value`. */
function bound(css: string, prop: string, value: string): Record<string, unknown> {
  const fabric = createFakeFabric();
  const engine = new Engine(fabric, 1, {
    globalStyles: compileCss(css, 'app.css') as never,
    dev: true,
  });
  const renderer = new NativeRendererFactory(engine).createRenderer(null, null);
  const node = renderer.createElement('view') as EngineNode;
  renderer.setAttribute(node, 'nativeID', 'probe');
  renderer.setAttribute(node, 'class', 'a');
  renderer.setStyle(node, prop, value);
  renderer.appendChild(engine.root, node);
  engine.commit();
  const found = flatten(fabric.committed).find((one) => one.props['nativeID'] === 'probe')!;
  return { ...found.props, ...(found.props['style'] as Record<string, unknown> | undefined) };
}

describe('a sum of tokens bound as a style', () => {
  it('is worked out where the tokens are, as the same sum in a stylesheet is', () => {
    const css = '.a { --o: 2px; font-size: 10px }';
    assert.equal(bound(css, 'font-size', 'calc(1.25rem + var(--o))')['fontSize'], 22);
    assert.equal(bound(css, 'width', 'calc((var(--o) + 4px) * 2)')['width'], 12);
    assert.equal(bound(css, 'height', 'max(var(--o), 5px)')['height'], 5);
    assert.equal(bound(css, 'top', 'calc(var(--missing, 3px) * 2)')['top'], 6);
  });

  it('reads a token multiplied by a length as a number, as a stylesheet does', () => {
    const css = '.a { --scale: 2; --o: 2px }';
    assert.equal(bound(css, 'width', 'calc(var(--scale) * 1px)')['width'], 2);
    assert.equal(bound(css, 'width', 'calc(var(--missing, 3) * 1px)')['width'], 3);
    assert.equal(bound(css, 'width', 'calc(var(--o) + var(--scale) * 1px)')['width'], 4);
  });

  it('reads no space other than CSS white space between the parts, as a stylesheet does', () => {
    const css = '.a { --o: 2px; width: 7px }';
    assert.equal(bound(css, 'width', 'calc(var(--o)\n+ 1px)')['width'], 3);
    assert.notEqual(bound(css, 'width', 'calc(var(--o)\u00a0+ 1px)')['width'], 3);
  });

  it('reads a + or - only with white space either side, as CSS does', () => {
    const css = '.a { --o: 2px; width: 7px }';
    assert.equal(bound(css, 'width', 'calc(var(--o) - 1px)')['width'], 1);
    assert.notEqual(bound(css, 'width', 'calc(var(--o)+ 1px)')['width'], 3);
    assert.notEqual(bound(css, 'width', 'calc(var(--o) +1px)')['width'], 3);
    assert.notEqual(bound(css, 'width', 'calc(1px+var(--o))')['width'], 3);
    assert.notEqual(bound(css, 'width', 'calc(var(--o)-1px)')['width'], 1);
  });

  it('reads a number with a sign, and none with a point and no digit after it, as CSS does', () => {
    const css = '.a { --o: 2px; width: 7px }';
    assert.equal(bound(css, 'width', 'calc(var(--o) * +2)')['width'], 4);
    assert.equal(bound(css, 'width', 'calc(var(--o) + +1.5px)')['width'], 3.5);
    assert.equal(bound(css, 'width', 'calc(var(--o) - -.5px)')['width'], 2.5);
    assert.notEqual(bound(css, 'width', 'calc(var(--o) + 1.px)')['width'], 3);
    assert.notEqual(bound(css, 'width', 'calc(var(--o) * 2.)')['width'], 4);
    // Still no sum without white space on both sides of the sign.
    assert.notEqual(bound(css, 'width', 'calc(var(--o) +1px)')['width'], 3);
    assert.notEqual(bound(css, 'width', 'calc(1px+2px + var(--o))')['width'], 5);
  });

  it('leaves what was set before, with a warning, where it is a sum the stylesheet refuses too', () => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => void said.push(message);
    try {
      const css = '.a { --o: 2px; font-size: 10px; width: 7px }';
      // An em compared, which only layout knows the size of.
      assert.equal(bound(css, 'width', 'min(var(--o), 5em)')['width'], 7);
      // A percentage of a font size, which has no box for it to be a share of.
      assert.equal(bound(css, 'font-size', 'calc(50% + var(--o))')['fontSize'], 10);
      assert.equal(said.length, 2, said.join('\n'));
      assert.match(said[0]!, /min\(var\(--o\), 5em\).*min\(\) or max\(\)/);
      assert.match(said[1]!, /calc\(50% \+ var\(--o\)\).*no box for a percentage/);
      // Compared with no unit of layout's, and a percentage of a box: both worked out.
      assert.equal(bound(css, 'width', 'max(var(--o), 5px)')['width'], 5);
      assert.notEqual(bound(css, 'width', 'calc(50% + var(--o))')['width'], 7);
      assert.equal(said.length, 2, said.join('\n'));
    } finally {
      console.warn = warn;
    }
  });

  it('is no text sent to native where it is no sum this reads', () => {
    const fontSize = bound('.a { --o: 2px }', 'font-size', 'calc(1.25rem + var(--o))')['fontSize'];
    assert.equal(typeof fontSize, 'number');
  });
});
