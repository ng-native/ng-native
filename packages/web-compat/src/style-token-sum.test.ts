/**
 * A length a script sets as a sum of tokens, as Taiga UI sizes a field's text:
 * `el.style.fontSize = 'calc(1.25rem + var(--tui-font-offset))'`. Worked out where the tokens are,
 * where native was sent the text, which Android's text field crashed on.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Component } from '@angular/core';
import { cleanup, compileCss, render, screen, settle } from '@ng-native/testing';
import { provideWebCompat } from './index.ts';

@Component({ selector: 'x-sized', template: `<p testID="p">Text</p>` })
class Sized {}

afterEach(cleanup);

describe('a sum of tokens a script sets on an element', () => {
  it('is worked out where the tokens are, and let go when set to anything else', async () => {
    await render(Sized, {
      providers: [provideWebCompat()],
      globalStyles: compileCss(':root { --o: 2px }', 'global', {
        generated: true,
      } as object) as never,
    });
    await settle();
    const p = (globalThis as { document?: any }).document.querySelector('p');
    p.style.fontSize = 'calc(1.25rem + var(--o))';
    await settle();
    assert.equal(screen.getByTestId('p').props['fontSize'], 22);
    assert.equal(p.style.fontSize, 'calc(1.25rem + var(--o))');
    p.style.fontSize = '12px';
    await settle();
    assert.equal(screen.getByTestId('p').props['fontSize'], 12);
  });

  it('takes the place of all the value before it was set as, and of nothing set apart', async () => {
    await render(Sized, {
      providers: [provideWebCompat()],
      globalStyles: compileCss(':root { --o: 2px }', 'global', {
        generated: true,
      } as object) as never,
    });
    await settle();
    const p = (globalThis as { document?: any }).document.querySelector('p');
    // A percentage and a length: the inset, and a margin that carries the length.
    p.style.left = 'calc(50% + 4px)';
    p.style.marginTop = '3px';
    await settle();
    assert.equal(screen.getByTestId('p').props['marginLeft'], 4);
    p.style.left = 'calc(10px + var(--o))';
    p.style.top = 'calc(10px + var(--o))';
    await settle();
    const { left, top, marginLeft, marginTop } = screen.getByTestId('p').props;
    assert.deepEqual([left, top, marginLeft ?? null, marginTop], [12, 12, null, 3]);
    p.style.width = '5px';
    p.style.width = 'calc(10px + var(--o))';
    await settle();
    assert.equal(screen.getByTestId('p').props['width'], 12);
    // A shorthand is set as its sides, which a view reads before it.
    p.style.padding = '4px';
    p.style.padding = 'calc(4px + var(--o))';
    await settle();
    const { padding, paddingLeft } = screen.getByTestId('p').props;
    assert.deepEqual([padding, paddingLeft ?? null], [6, null]);
  });

  it("is an inset's by the names a view reads, until it is set again as anything else", async () => {
    await render(Sized, {
      providers: [provideWebCompat()],
      globalStyles: compileCss(':root { --o: 2px } p { left: 3px }', 'global', {
        generated: true,
      } as object) as never,
    });
    await settle();
    const p = (globalThis as { document?: any }).document.querySelector('p');
    const insets = async () => {
      await settle();
      const props = screen.getByTestId('p').props;
      const named = Object.keys(props).filter((name) => /^inset/.test(name) && props[name] != null);
      const at = ['start', 'end', 'top', 'bottom', 'left'].map((name) => props[name] ?? null);
      return [...named, ...at];
    };
    for (const [name, set] of [
      ['insetInlineStart', [12, null, null, null, null]],
      ['insetInlineEnd', [null, 12, null, null, 3]],
      ['insetBlockStart', [null, null, 12, null, 3]],
      ['insetBlockEnd', [null, null, null, 12, 3]],
      ['insetInline', [12, 12, null, null, null]],
      ['insetBlock', [null, null, 12, 12, 3]],
    ] as const) {
      p.style[name] = 'calc(10px + var(--o))';
      assert.deepEqual(await insets(), set, name);
      p.style[name] = '7px';
      assert.deepEqual(
        await insets(),
        set.map((at) => (at === 12 ? 7 : at)),
        `${name}: 7px`,
      );
      p.style[name] = 'calc(10px + var(--o))';
      p.style[name] = '';
      assert.deepEqual(await insets(), [null, null, null, null, 3], `${name} taken away`);
    }
  });

  it('leaves what was set before, sending native no text, where the device cannot work it out', async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      await render(Sized, {
        providers: [provideWebCompat()],
        globalStyles: compileCss(':root { --o: 2px } p { font-size: 10px }', 'global', {
          generated: true,
        } as object) as never,
      });
      await settle();
      const p = (globalThis as { document?: any }).document.querySelector('p');
      p.style.width = '12px';
      await settle();
      // An em compared, and a percentage of a font size: see `bound-calc.ts`.
      p.style.width = 'min(var(--o), 5em)';
      p.style.fontSize = 'calc(50% + var(--o))';
      await settle();
      assert.equal(screen.getByTestId('p').props['width'], 12);
      assert.equal(screen.getByTestId('p').props['fontSize'], 10);
    } finally {
      console.warn = warn;
    }
  });
});
