import { mock } from 'node:test';

/**
 * Keep every callback a delay was asked for from running until `mock.restore()`. A slow runner can
 * outlast a virtual list's own delays, the one before it renders further and the one a scroll's
 * pause is told by, between two steps of a test. Angular's zero-delay scheduling still runs.
 */
export function holdDelayedTimers() {
  const setTimeout_ = globalThis.setTimeout;
  return mock.method(globalThis, 'setTimeout', ((callback: () => void, delay?: number) =>
    delay ? undefined : setTimeout_(callback, delay)) as typeof setTimeout);
}
