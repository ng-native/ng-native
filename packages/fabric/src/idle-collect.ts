/**
 * A garbage collection once the app is idle after it removed a lot of views.
 *
 * Every view the engine commits is a native shadow node that a small JavaScript object holds, and
 * native frees the node, and its views with it, only when that object is collected. The JS engine
 * does not know about the native memory behind it: removing a list of ten thousand rows makes a
 * few megabytes of JS garbage and leaves well over a gigabyte of native memory waiting on it, and
 * nothing in that heap is pressing enough for Hermes to collect. Measured on macOS, an app back to
 * an empty screen after building and clearing lists held 2.7 GB, of which 2.3 GB was native
 * allocations waiting on 200 MB of JS heap.
 *
 * A browser collects when the page goes idle; this does the same, where the runtime offers a
 * collection to call (Hermes's `gc`): once at least `threshold` nodes have been destroyed, a
 * collection runs after `idleMs` with no commit that changed anything. Such a commit restarts the
 * wait, so nothing collects while the app is busy, animating from JavaScript or scrolling, for up
 * to `maxWaitMs`: an app that never stops committing, a clock ticking faster than `idleMs` or an
 * endless animation, is collected then. A commit that changes nothing, a change-detection pass
 * that left the tree as it was, does not restart it. Nowhere without `gc`, nothing.
 */
export class IdleCollector {
  private destroyed = 0;
  /** The collection once the app is idle: restarted by a commit that changed something. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The collection however busy the app is: set with the first wait, and never restarted. */
  private deadline: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly collect: (() => void) | undefined;
  private readonly threshold: number;
  private readonly idleMs: number;
  private readonly maxWaitMs: number;

  constructor(
    collect: (() => void) | undefined = (globalThis as { gc?: () => void }).gc,
    threshold = 500,
    idleMs = 1000,
    maxWaitMs = 10_000,
  ) {
    this.collect = collect;
    this.threshold = threshold;
    this.idleMs = idleMs;
    this.maxWaitMs = maxWaitMs;
  }

  /** A node was destroyed: its native side waits on a collection. */
  destroyedNode(): void {
    this.destroyed++;
  }

  /**
   * A commit ran, which changed something or not (`changed`): wait for the app to be idle again,
   * if enough is waiting on a collection. One that changed nothing starts a wait where none runs,
   * for nodes destroyed since the last that did, and leaves one that runs as it is.
   */
  committed(changed: boolean): void {
    if (this.disposed || !this.collect || this.destroyed < this.threshold) return;
    this.deadline ??= setTimeout(() => this.run(), this.maxWaitMs);
    if (this.timer !== null) {
      if (!changed) return;
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => this.run(), this.idleMs);
  }

  /** The engine is going away: no collection on its behalf, from a commit after it either. */
  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private run(): void {
    this.stop();
    this.destroyed = 0;
    this.collect!();
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.deadline !== null) clearTimeout(this.deadline);
    this.timer = this.deadline = null;
  }
}
