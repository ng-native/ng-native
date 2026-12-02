/**
 * Inputs that cost an element nothing until it binds them.
 *
 * A signal `input()` builds its reactive node, its getter closure and a context for every
 * instance, bound or not. The primitives declare about eighty of them between `ViewBase`,
 * `TouchableBase` and `Text`, nearly all for props an app binds on a handful of elements, so a row
 * of a view and two texts allocated 236 signals and spent about 99 KB of JS heap on them: most of
 * its memory, and a third of the time it took to create.
 *
 * A lean input is a decorator `@Input()` on an accessor instead. The setter stores the value in
 * one object per element, made when the element binds its first input. The getter returns a
 * function shared by every instance (`this` is the element, as in any method call), so reading an
 * input is still `view.accessibilityLabel()`, as it was with a signal input. A read inside a
 * reactive context (a template, a `computed`, an `effect`) still tracks: the element makes one
 * signal the first time that happens, and every later write to any of its inputs bumps it. An
 * element nothing reads reactively never makes it.
 *
 *     @Input() set accessibilityLabel(value: string | undefined) { setInput(this, 'accessibilityLabel', value); }
 *     get accessibilityLabel(): InputReader<string | undefined> { return READ.accessibilityLabel; }
 *
 * An input with a transform names it in `@Input({ transform })` rather than calling it in the
 * setter, so Angular applies it before `ngOnChanges` records the change, and a subclass's
 * `ngOnChanges` sees `true` for a bare `disabled`, as it did with the signal inputs. A `transform`
 * has to be a function the compiler can name, not the result of a call such as `numberOr(0)`.
 * `hostDirectives` and template bindings address these inputs by the same names and aliases.
 */
import { signal, type WritableSignal } from '@angular/core';
import { getActiveConsumer } from '@angular/core/primitives/signals';

/** Reads an input: called as a method, `view.accessibilityLabel()`. */
export type InputReader<T> = () => T;

const VALUES = Symbol('angular-native.inputValues');
const CHANGES = Symbol('angular-native.inputChanges');

interface Holder {
  [VALUES]?: Record<string, unknown>;
  [CHANGES]?: WritableSignal<number>;
}

/** Store an input's value, and tell anything that read this element's inputs reactively. */
export function setInput(target: object, key: string, value: unknown): void {
  const holder = target as Holder;
  (holder[VALUES] ??= {})[key] = value;
  const changes = holder[CHANGES];
  if (changes) changes.set(changes() + 1);
}

/**
 * One shared reader per input, returning `defaults[key]` until the element binds it.
 *
 * @param defaults each input's value before anything binds it
 */
export function inputReaders<T extends Record<string, unknown>>(
  defaults: T,
): { readonly [K in keyof T]: InputReader<T[K]> } {
  const readers: Record<string, InputReader<unknown>> = {};
  for (const key of Object.keys(defaults)) {
    const fallback = defaults[key];
    readers[key] = function (this: Holder) {
      if (getActiveConsumer()) (this[CHANGES] ??= signal(0))();
      const values = this[VALUES];
      return values && key in values ? values[key] : fallback;
    };
  }
  return readers as { readonly [K in keyof T]: InputReader<T[K]> };
}
