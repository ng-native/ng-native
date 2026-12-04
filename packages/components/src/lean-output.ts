/**
 * An output an element pays for only when something listens: the press outputs every `<text>` and
 * control carries, which almost no `<text>` ever binds.
 *
 * `output()` builds an `OutputEmitterRef` per instance and registers it with the element's
 * `DestroyRef`, bound or not: four of them on every touchable was about a tenth of the time it
 * took to create a list of rows. A lean output is made by its `@Output()` getter on first use, which
 * for a template listener is the `subscribe` Angular makes when it creates the listener, and joins
 * the element's `DestroyRef` at its first listener. It behaves as `OutputEmitterRef` does: listeners
 * run outside any reactive context, a listener that throws goes to the `ErrorHandler` and the
 * others still run, one removed while an emit runs is not called, the element's destruction drops
 * every listener and completes `outputToObservable`, and a subscribe after it throws.
 */
import {
  DestroyRef,
  ErrorHandler,
  type Injector,
  type OutputRef,
  type OutputRefSubscription,
} from '@angular/core';
import { setActiveConsumer } from '@angular/core/primitives/signals';

export class LeanOutput<T> implements OutputRef<T> {
  private listeners: ((value: T) => void)[] | null = null;
  private destroyed = false;
  private joined = false;
  private readonly injector: Injector;
  private readonly counted: ((delta: 1 | -1) => void) | undefined;

  /**
   * @param injector the element's: its `ErrorHandler` takes a listener's error, and its
   *   `DestroyRef` ends the output
   * @param counted told +1 and -1 as listeners come and go, for an output whose listeners change
   *   behaviour (`(longPress)`: with none, there is no long press)
   */
  constructor(injector: Injector, counted?: (delta: 1 | -1) => void) {
    this.injector = injector;
    this.counted = counted;
  }

  /** The element's `DestroyRef`, where `outputToObservable` looks for it on an `OutputEmitterRef`. */
  get destroyRef(): DestroyRef {
    return this.injector.get(DestroyRef);
  }

  subscribe(callback: (value: T) => void): OutputRefSubscription {
    if (this.destroyed) {
      throw new Error(
        'Unexpected subscription to destroyed `OutputRef`. The owning directive/component is destroyed.',
      );
    }
    if (!this.joined) {
      this.joined = true;
      this.destroyRef.onDestroy(() => {
        this.destroyed = true;
        this.listeners = null;
      });
    }
    (this.listeners ??= []).push(callback);
    this.counted?.(1);
    let open = true;
    return {
      unsubscribe: () => {
        if (!open) return;
        open = false;
        this.counted?.(-1);
        const listeners = this.listeners;
        const at = listeners ? listeners.indexOf(callback) : -1;
        if (at >= 0) listeners!.splice(at, 1);
      },
    };
  }

  emit(value: T): void {
    const listeners = this.listeners;
    if (!listeners?.length) return;
    const previous = setActiveConsumer(null);
    try {
      for (const listener of listeners.slice()) {
        // One an earlier listener removed, or the element destroyed, is not called.
        if (!this.listeners?.includes(listener)) continue;
        try {
          listener(value);
        } catch (error) {
          this.injector.get(ErrorHandler, null, { optional: true })?.handleError(error);
        }
      }
    } finally {
      setActiveConsumer(previous);
    }
  }
}
