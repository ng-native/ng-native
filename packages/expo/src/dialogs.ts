/**
 * `provideNativeDialogs()`: `Dialogs.ask()` on Android, from this package's native half.
 *
 * React Native's `Alert.prompt` is iOS and macOS only, so `ask()` resolves null on Android with
 * nothing shown. This package's Android module shows the platform's alert dialog with one line of
 * text, an OK and a Cancel, and `ask()` resolves what was typed, or null on a cancel, Back or a
 * tap outside. Every other dialog stays React Native's own, and iOS keeps `Alert.prompt`.
 *
 * A build made before it had this native module, and Expo Go, keep resolving null.
 */
import { type Provider } from '@angular/core';
import { Dialogs, dialogSource, type NativeDialogs } from '@ng-native/device';
import { currentPlatform } from './native.ts';

const MODULE = 'NgNativeDialogs';

/** The native module: a prompt that resolves what was typed, or null when it was cancelled. */
export interface NativePrompt {
  prompt(
    title: string,
    message: string | null,
    value: string | null,
    confirm: string,
    cancel: string,
  ): Promise<string | null>;
}

function nativePrompt(): NativePrompt | null {
  if (currentPlatform() !== 'android') return null;
  return (
    (globalThis as { expo?: { modules?: Record<string, NativePrompt | undefined> } }).expo
      ?.modules?.[MODULE] ?? null
  );
}

/** React Native's dialogs, with `ask()`'s prompt from the native module. */
export function nativeDialogSource(base: NativeDialogs, native: NativePrompt): NativeDialogs {
  return {
    ...base,
    // The labels iOS's prompt shows, which `Dialogs.ask()` does not take.
    prompt: (title, message, onResult, defaultValue) =>
      void native.prompt(title, message ?? null, defaultValue ?? null, 'OK', 'Cancel').then(
        (value) => onResult(value ?? null),
        () => onResult(null),
      ),
  };
}

/**
 * Ask for a line of text on Android with the platform's alert dialog: see this file. Nothing to
 * install beyond this package.
 */
export function provideNativeDialogs(): Provider[] {
  return [
    {
      provide: Dialogs.SOURCE,
      useFactory: () => {
        const base = dialogSource();
        const native = nativePrompt();
        return base && native ? nativeDialogSource(base, native) : base;
      },
    },
  ];
}
