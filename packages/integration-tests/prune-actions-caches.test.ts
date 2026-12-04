/**
 * `scripts/prune-actions-caches.mjs`: which Actions caches nothing can restore any more.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

interface Cache {
  id: number;
  key: string;
  ref: string;
  created_at: string;
  size_in_bytes: number;
}

const script = new URL('../../scripts/prune-actions-caches.mjs', import.meta.url);
const { staleCaches } = (await import(script.href)) as {
  staleCaches(caches: Cache[], openPulls: number[]): Cache[];
};

const sha = (letter: string) => letter.repeat(40);
let id = 0;
const cache = (key: string, created: string, ref = 'refs/heads/main'): Cache => ({
  id: ++id,
  key,
  ref,
  created_at: created,
  size_in_bytes: 1,
});
const keys = (caches: Cache[]) => caches.map((entry) => entry.key).sort();

describe('the entries of main that a newer one replaced', () => {
  it('are the older ccache entries, whatever order they are listed in', () => {
    const old = cache('ccache-ios-abc-2026-12-03T10:23:15.405Z', '2026-12-03T10:23:15Z');
    const fresh = cache('ccache-ios-abc-2026-12-03T10:29:24.154Z', '2026-12-03T10:29:24Z');
    assert.deepEqual(keys(staleCaches([old, fresh], [])), [old.key]);
    assert.deepEqual(keys(staleCaches([fresh, old], [])), [old.key]);
  });

  it('are the older CodeQL trap caches of a language, and each language keeps its own', () => {
    const older = cache(`codeql-trap-1-2.27.6-cpp-${sha('a')}`, '2026-12-03T00:00:00Z');
    const newer = cache(`codeql-trap-1-2.27.6-cpp-${sha('b')}`, '2026-12-04T00:00:00Z');
    const js = cache(`codeql-trap-1-2.27.6-javascript-${sha('a')}`, '2026-12-03T00:00:00Z');
    assert.deepEqual(keys(staleCaches([older, newer, js], [])), [older.key]);
  });

  it('are not a ccache of other pins: that is a family of its own', () => {
    const one = cache('ccache-ios-aaa-2026-12-03T10:23:15.405Z', '2026-12-03T10:23:15Z');
    const two = cache('ccache-ios-bbb-2026-12-03T10:29:24.154Z', '2026-12-03T10:29:24Z');
    assert.deepEqual(staleCaches([one, two], []), []);
  });

  it('never include a key that ends in a SHA but is not one of those families', () => {
    const first = cache(`device-test-build-ARM64-ios-${sha('a')}`, '2026-12-03T00:00:00Z');
    const second = cache(`device-test-build-ARM64-ios-${sha('b')}`, '2026-12-04T00:00:00Z');
    assert.deepEqual(staleCaches([first, second], []), []);
  });
});

describe('the entries of a pull request', () => {
  it('go once it is closed, and stay while it is open', () => {
    const closed = cache('canary-app-macOS-x', '2026-12-03T00:00:00Z', 'refs/pull/2090/merge');
    const open = cache('canary-app-macOS-y', '2026-12-03T00:00:00Z', 'refs/pull/2070/merge');
    assert.deepEqual(staleCaches([closed, open], [2070]), [closed]);
  });

  it('do not count as the newest of a main family', () => {
    const onMain = cache('ccache-ios-abc-2026-12-03T10:23:15.405Z', '2026-12-03T10:23:15Z');
    const onPull = cache(
      'ccache-ios-abc-2026-12-05T10:23:15.405Z',
      '2026-12-05T10:23:15Z',
      'refs/pull/7/merge',
    );
    assert.deepEqual(staleCaches([onMain, onPull], [7]), []);
  });
});
