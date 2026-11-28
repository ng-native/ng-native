/**
 * `tooltip` on a view: the words a desktop host shows beside a pointer resting on it. It is
 * committed as the `tooltip` prop, on a view and on a pressable alike, changes with its binding,
 * and leaves the view when the binding has nothing.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Type } from '@angular/core';
import { cleanup, render, settle, type FakeFabricNode } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

type Fixture = { words: { set(value: string | undefined): void } };
let app: Awaited<ReturnType<typeof render<Fixture>>>;
const node = (id: string): FakeFabricNode => app.getByTestId(id);

before(async () => {
  const mod = await compileFixture('fixtures/tooltip.ts');
  app = await render(mod['Tooltip'] as Type<Fixture>);
});

after(cleanup);

describe('a tooltip', () => {
  it('is committed as written, on a view and on a pressable, and on no view that has none', () => {
    assert.equal(node('view').props['tooltip'], 'Hide the sidebar');
    assert.equal(node('button').props['tooltip'], 'Close');
    assert.equal('tooltip' in node('none').props, false);
  });

  it('follows its binding, and is taken away when the binding has nothing', async () => {
    app.instance.words.set('Show the sidebar');
    await settle();
    assert.equal(node('view').props['tooltip'], 'Show the sidebar');
    app.instance.words.set(undefined);
    await settle();
    // null, which removes a committed prop; undefined would leave the old words on the view.
    assert.equal(node('view').props['tooltip'], null);
  });
});
