/**
 * `mount()` asks once for `@ng-native/components`' `NgNativeMounting` module on iOS, whose
 * creation makes React Native's iOS mounting of a list's changes cheaper. Off iOS it asks for
 * nothing, and without React Native or the module it carries on.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import type { Type } from '@angular/core';
import { cleanup, render } from '@ng-native/testing';
import { compileFixture } from './compile.ts';

const scope = globalThis as Record<string, unknown>;

describe('the native mounting module', () => {
  let Counter: Type<unknown>;
  let asked: string[];

  before(async () => {
    Counter = (await compileFixture('fixtures/counter.ts'))['Counter'] as Type<unknown>;
  });

  const reactNativeOn = (os: string, module: unknown = {}) => {
    scope['require'] = (id: string) => {
      if (id === 'react-native') {
        return {
          Platform: { OS: os },
          TurboModuleRegistry: {
            get: (name: string) => {
              asked.push(name);
              return name === 'NgNativeMounting' ? module : null;
            },
          },
        };
      }
      throw new Error(`Cannot find module '${id}'`);
    };
  };

  beforeEach(() => {
    asked = [];
  });

  afterEach(() => {
    cleanup();
    delete scope['require'];
  });

  it('is asked for when an app mounts on iOS', async () => {
    reactNativeOn('ios');
    await render(Counter);
    assert.deepEqual(
      asked.filter((name) => name === 'NgNativeMounting'),
      ['NgNativeMounting'],
    );
  });

  it('is not asked for on Android', async () => {
    reactNativeOn('android');
    await render(Counter, { os: 'android' });
    assert.ok(!asked.includes('NgNativeMounting'));
  });

  it('lets an app mount without the module or React Native', async () => {
    reactNativeOn('ios', null);
    await render(Counter);
    assert.ok(asked.includes('NgNativeMounting'));
    delete scope['require'];
    await render(Counter);
  });
});
