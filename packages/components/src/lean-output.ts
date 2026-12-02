/**
 * An output an element pays for only when something listens: the press outputs every `<text>` and
 * control carries, which almost no `<text>` ever binds.
 *
 * `output()` builds an `OutputEmitterRef` per instance and registers it with the element's
 * `DestroyRef`, bound or not: four of them on every touchable was about a tenth of the time it
 * took to create a list of rows. A lean output is made by its `@Output()` getter on first use, which
 * for a template listener is the `subscribe` Angular makes when it creates the listener. It behaves
 * as `OutputEmitterRef` does where it matters: listeners run outside any reactive context, a
 * listener that throws goes to the `ErrorHandler` and the others still run, and Angular removes a
 * template's listener when the view is destroyed.
 */
import type { OutputRef, OutputRefSubscription } from '@angular/core';
import { setActiveConsumer } from '@angular/core/primitives/signals';

export class LeanOutput<T> implements OutputRef<T> {
  private listeners: ((value: T) => void)[] | null = null;
  private readonly report: (error: unknown) => void;
  private readonly counted: ((delta: 1 | -1) => void) | undefined;

  /**
   * @param report where a listener's error goes: the element's `ErrorHandler`
   * @param counted told +1 and -1 as listeners come and go, for an output whose listeners change
   *   behaviour (`(longPress)`: with none, there is no long press)
   */
  constructor(report: (error: unknown) => void, counted?: (delta: 1 | -1) => void) {
    this.report = report;
    this.counted = counted;
  }

  subscribe(callback: (value: T) => void): OutputRefSubscription {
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
        try {
          listener(value);
        } catch (error) {
          this.report(error);
        }
      }
    } finally {
      setActiveConsumer(previous);
    }
  }
}
