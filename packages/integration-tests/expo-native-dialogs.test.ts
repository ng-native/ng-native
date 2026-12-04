/**
 * `provideNativeDialogs()`: `Dialogs.ask()` on Android from `@ng-native/expo`'s native half, driven
 * through a stand-in for the native module and for React Native's own.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Injector } from '@angular/core';
import { Dialogs, type NativeDialogs } from '@ng-native/device';
import {
  nativeDialogSource,
  provideNativeDialogs,
  type NativePrompt,
} from '@ng-native/expo/dialogs';
import { serviceWith } from './injected.ts';

/** The native module, recording what it was asked and answering as a test says. */
function prompting(answer: () => Promise<string | null>) {
  const asked: unknown[][] = [];
  const native: NativePrompt = {
    prompt: (...args) => (asked.push(args), answer()),
  };
  return { native, asked };
}

/** React Native's alert, standing in for what `dialogSource()` builds. */
const base = (): NativeDialogs => ({ platform: 'android', alert: () => {} });

describe('the native prompt', () => {
  it('asks with the title, message and value, and resolves what was typed', async () => {
    const { native, asked } = prompting(() => Promise.resolve('New name'));
    const dialogs = serviceWith(
      Dialogs.SOURCE,
      nativeDialogSource(base(), native),
      () => new Dialogs(),
    );
    assert.equal(
      await dialogs.ask('Rename', { message: 'A new name', value: 'Old name' }),
      'New name',
    );
    assert.deepEqual(asked, [['Rename', 'A new name', 'Old name', 'OK', 'Cancel']]);
  });

  it('passes null for a message and value not given', async () => {
    const { native, asked } = prompting(() => Promise.resolve(''));
    const dialogs = serviceWith(
      Dialogs.SOURCE,
      nativeDialogSource(base(), native),
      () => new Dialogs(),
    );
    assert.equal(await dialogs.ask('Name'), '', 'an empty answer is still an answer');
    assert.deepEqual(asked, [['Name', null, null, 'OK', 'Cancel']]);
  });

  it('resolves null on a cancel, and on a prompt that failed to show', async () => {
    for (const answer of [() => Promise.resolve(null), () => Promise.reject(new Error('gone'))]) {
      const { native } = prompting(answer);
      const dialogs = serviceWith(
        Dialogs.SOURCE,
        nativeDialogSource(base(), native),
        () => new Dialogs(),
      );
      assert.equal(await dialogs.ask('Name'), null);
    }
  });

  it("keeps the rest of React Native's dialogs", () => {
    const alert = () => {};
    const source = nativeDialogSource(
      { platform: 'android', alert },
      prompting(() => Promise.resolve(null)).native,
    );
    assert.equal(source.alert, alert);
    assert.equal(source.platform, 'android');
  });
});

describe('provideNativeDialogs', () => {
  const host = globalThis as Record<string, unknown>;
  afterEach(() => {
    delete host['require'];
    delete host['nativeFabricUIManager'];
    delete host['expo'];
  });

  /** A device: React Native's modules and Expo's native module registry. */
  const onDevice = (os: string, modules: Record<string, unknown>) => {
    host['require'] = (id: string) =>
      id === 'react-native'
        ? { Platform: { OS: os }, Alert: { alert: () => {}, prompt: () => {} } }
        : undefined;
    host['nativeFabricUIManager'] = {};
    host['expo'] = { modules };
  };

  it('provides nothing more than React Native off a device, as in Node', () => {
    const injector = Injector.create({ providers: provideNativeDialogs() });
    assert.equal(injector.get(Dialogs.SOURCE), null);
  });

  it("asks with this package's prompt on Android", async () => {
    const { native, asked } = prompting(() => Promise.resolve('typed'));
    onDevice('android', { NgNativeDialogs: native });
    const source = Injector.create({ providers: provideNativeDialogs() }).get(Dialogs.SOURCE)!;
    let answer: string | null | undefined;
    source.prompt!('Name', undefined, (value) => (answer = value));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(answer, 'typed');
    assert.equal(asked.length, 1);
  });

  it('leaves ask() resolving null on Android without the native module, as in Expo Go', () => {
    onDevice('android', {});
    const source = Injector.create({ providers: provideNativeDialogs() }).get(Dialogs.SOURCE)!;
    assert.equal(source.prompt, undefined);
  });

  it("leaves iOS's own prompt in place", () => {
    const { native, asked } = prompting(() => Promise.resolve('typed'));
    onDevice('ios', { NgNativeDialogs: native });
    const source = Injector.create({ providers: provideNativeDialogs() }).get(Dialogs.SOURCE)!;
    source.prompt!('Name', undefined, () => {});
    assert.deepEqual(asked, [], "iOS's Alert.prompt, not this module");
  });
});
