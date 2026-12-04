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
 *
 * Then the heap is trimmed, where the runtime reports its size (Hermes's
 * `HermesInternal.getInstrumentedStats`). Hermes frees the objects but keeps the heap's segments,
 * and gives one back to the system only as a full collection compacts it, at most one a collection,
 * and only once its target, which follows what is live from collection to collection, has come
 * down. After the views of a large list are freed, the heap they grew stays mapped, around a
 * hundred megabytes, until enough collections have run. So after the idle collection, more run, one
 * every `trimMs` (between them the app answers whatever came in), while the heap shrinks or has
 * shrunk within the last `trimPatience` of them, up to `trimMax`, and while none of those takes
 * longer than `trimBudgetMs`: a collection costs what is still live, and an app holding a lot of
 * data should not have its JavaScript wait that long, again and again, for memory it may grow back
 * into. The trim stays out of the app's way: it follows only the idle collection, never the one
 * `maxWaitMs` forced on a busy app; a commit that changed something stops it; and so does a turn
 * that comes more than `trimMs` late, because something else held the JavaScript thread. The app's
 * next idle collection starts it again.
 */
export class IdleCollector {
  private destroyed = 0;
  /** The collection once the app is idle: restarted by a commit that changed something. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The collection however busy the app is: set with the first wait, and never restarted. */
  private deadline: ReturnType<typeof setTimeout> | null = null;
  /** The next collection that trims the heap, after the idle one. */
  private trim: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly collect: (() => void) | undefined;
  private readonly heapSize: (() => number | undefined) | undefined;
  private readonly threshold: number;
  private readonly idleMs: number;
  private readonly maxWaitMs: number;
  private readonly trimMs: number;
  private readonly trimPatience: number;
  private readonly trimMax: number;
  private readonly trimBudgetMs: number;

  constructor(
    collect: (() => void) | undefined = (globalThis as { gc?: () => void }).gc,
    heapSize: (() => number | undefined) | undefined = hermesHeapSize(),
    {
      threshold = 500,
      idleMs = 1000,
      maxWaitMs = 10_000,
      trimMs = 16,
      trimPatience = 2,
      trimMax = 64,
      trimBudgetMs = 8,
    }: {
      threshold?: number;
      idleMs?: number;
      maxWaitMs?: number;
      trimMs?: number;
      trimPatience?: number;
      trimMax?: number;
      trimBudgetMs?: number;
    } = {},
  ) {
    this.collect = collect;
    this.heapSize = heapSize;
    this.threshold = threshold;
    this.idleMs = idleMs;
    this.maxWaitMs = maxWaitMs;
    this.trimMs = trimMs;
    this.trimPatience = trimPatience;
    this.trimMax = trimMax;
    this.trimBudgetMs = trimBudgetMs;
  }

  /** A node was destroyed: its native side waits on a collection. */
  destroyedNode(): void {
    this.destroyed++;
  }

  /**
   * A commit ran, which changed something or not (`changed`): wait for the app to be idle again,
   * if enough is waiting on a collection. One that changed nothing starts a wait where none runs,
   * for nodes destroyed since the last that did, and leaves one that runs as it is. One that
   * changed something stops trimming the heap.
   */
  committed(changed: boolean): void {
    if (changed) this.stopTrimming();
    if (this.disposed || !this.collect || this.destroyed < this.threshold) return;
    this.deadline ??= setTimeout(() => this.run(false), this.maxWaitMs);
    if (this.timer !== null) {
      if (!changed) return;
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => this.run(true), this.idleMs);
  }

  /** The engine is going away: no collection on its behalf, from a commit after it either. */
  dispose(): void {
    this.disposed = true;
    this.stop();
    this.stopTrimming();
  }

  /**
   * Only a commit sets the timers, and one that destroyed enough changed something: no trim runs.
   * The heap is trimmed only after the collection the app's being idle (`idle`) set off: the one
   * `maxWaitMs` forced finds it busy, and the trim would land among its work.
   */
  private run(idle: boolean): void {
    this.stop();
    this.destroyed = 0;
    this.collectAndTrim(idle ? this.size() : undefined, 0, 0);
  }

  /**
   * A collection, then another after `trimMs` while the heap shrank within the last
   * `trimPatience` of them: `smallest` is the least it has been, `stalled` how many in a row did
   * not go under it, `count` how many trimmed so far. A trimming one that took longer than
   * `trimBudgetMs` is the last. The idle collection, `count` 0, is not held to it: it also frees what
   * the removed views left, which a large list makes long, and the heap they grew is what the
   * trimming gives back. A trimming one that comes more than `trimMs` late does not run: whatever
   * held the JavaScript thread up is work the app is doing, and the trim leaves it alone.
   */
  private collectAndTrim(smallest: number | undefined, stalled: number, count: number): void {
    const started = now();
    this.collect!();
    const took = now() - started;
    const size = this.size();
    if (smallest === undefined || size === undefined) return;
    stalled = size < smallest ? 0 : stalled + 1;
    if (stalled >= this.trimPatience || count >= this.trimMax) return;
    if (count > 0 && took > this.trimBudgetMs) return;
    const due = now() + this.trimMs;
    this.trim = setTimeout(() => {
      this.trim = null;
      if (now() - due > this.trimMs) return;
      this.collectAndTrim(Math.min(size, smallest), stalled, count + 1);
    }, this.trimMs);
  }

  private size(): number | undefined {
    try {
      const size = this.heapSize?.();
      return typeof size === 'number' ? size : undefined;
    } catch {
      return undefined;
    }
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.deadline !== null) clearTimeout(this.deadline);
    this.timer = this.deadline = null;
  }

  private stopTrimming(): void {
    if (this.trim !== null) clearTimeout(this.trim);
    this.trim = null;
  }
}

/** Milliseconds, read at each call so a test can stand in a clock. */
function now(): number {
  return (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();
}

/** Hermes's heap size, in bytes: what its segments map. Undefined outside Hermes. */
function hermesHeapSize(): (() => number | undefined) | undefined {
  const internal = (
    globalThis as {
      HermesInternal?: { getInstrumentedStats?: () => { js_heapSize?: number } };
    }
  ).HermesInternal;
  const stats = internal?.getInstrumentedStats;
  if (typeof stats !== 'function') return undefined;
  return () => stats.call(internal).js_heapSize;
}
