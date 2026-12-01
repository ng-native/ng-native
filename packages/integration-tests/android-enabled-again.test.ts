/**
 * Enabling a view again on Android.
 *
 * React Native before 0.88 enables an Android view only when the `accessibilityState` it is sent
 * says `disabled: false` (`BaseViewManager.setViewState`): a state that is null, or that leaves
 * `disabled` out, keeps a disabled view disabled, and Android gives it no touches of its own.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import type { Type } from '@angular/core';
import { cleanup, render } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

type Toggles = { off: { set(value: boolean): void } };

let Fixture: Type<Toggles>;

before(async () => {
  const mod = await compileFixture('fixtures/android-enabled-again.ts');
  Fixture = mod['AndroidEnabledAgain'] as Type<Toggles>;
});

afterEach(cleanup);

/** The fixture on `os`, with everything in it disabled and then enabled again. */
async function enabledAgain(os: 'android' | 'ios') {
  const app = await render(Fixture, { os });
  const state = (id: string) => app.getByTestId(id).props['accessibilityState'] ?? null;
  const set = async (off: boolean) => {
    app.instance.off.set(off);
    await app.rerender();
  };
  await set(true);
  assert.equal((state('pressable') as { disabled?: boolean }).disabled, true);
  await set(false);
  return { state, set };
}

describe('a view that stops being disabled on Android', () => {
  for (const id of ['pressable', 'aria', 'state', 'plain', 'field']) {
    it(`is sent disabled: false once nothing says disabled: ${id}`, async () => {
      const { state } = await enabledAgain('android');
      assert.deepEqual(state(id), { disabled: false });
    });
  }

  it('keeps the rest of its state', async () => {
    const { state } = await enabledAgain('android');
    assert.deepEqual(state('selected'), { disabled: false, selected: true });
    assert.deepEqual(state('undefined'), { disabled: false, busy: true });
  });

  it('is disabled and enabled again each time', async () => {
    const { state, set } = await enabledAgain('android');
    await set(true);
    assert.deepEqual(state('pressable'), { disabled: true });
    await set(false);
    assert.deepEqual(state('pressable'), { disabled: false });
  });

  it('is not enabled over another prop that disables the view', async () => {
    const { state } = await enabledAgain('android');
    for (const id of ['readonly', 'enabled', 'disabled']) assert.equal(state(id), null, id);
  });

  it('stays disabled while its state still says so', async () => {
    const { state } = await enabledAgain('android');
    assert.deepEqual(state('still'), { disabled: true, busy: false });
  });

  it('is told nothing when it was not disabled', async () => {
    const { state } = await enabledAgain('android');
    assert.equal(state('never'), null);
    assert.equal(state('expanded'), null);
  });
});

describe('a view that stops being disabled elsewhere', () => {
  it('has its state cleared on iOS', async () => {
    const { state } = await enabledAgain('ios');
    assert.equal(state('pressable'), null);
    assert.equal((state('selected') as { disabled?: boolean }).disabled, undefined);
  });
});
