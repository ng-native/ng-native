/**
 * Deletes the Actions caches nothing can restore any more, so the repository stays under GitHub's
 * 10 GB limit and GitHub never has to evict a cache that is still used (it evicts the least recently
 * used, which was once the ccache that makes the Linux core build take 96 seconds instead of 880).
 *
 * Two kinds of entry go:
 *
 * - An entry saved by a pull request that is no longer open. A pull request's ref is readable only
 *   from that pull request, so once it is closed nothing restores the entry.
 * - An entry on main that a newer one replaced. These families put a timestamp or a commit SHA at
 *   the end of the key and restore by the prefix, which picks the most recently created entry
 *   (ccache-action's `ccache-...-<timestamp>`, CodeQL's `codeql-trap-...-<sha>`), so each save adds an
 *   entry and every older one is dead weight. The newest of each family is kept. Keys with no such
 *   suffix (Gradle's content hashes, fingerprints, the system image) are never touched.
 *
 * Usage:
 *
 *   node scripts/prune-actions-caches.mjs [--delete]
 *
 * Needs `gh` and a `GH_TOKEN` (`actions: write` to delete). Without `--delete` it only lists what it
 * would delete. A failed or truncated request throws: it is never read as nothing to do.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The families whose entries replace each other: ccache-action's `ccache-...-<ISO timestamp>` and
// CodeQL's `codeql-trap-...-<commit SHA>`. Not every key ending in a SHA qualifies: an Expo
// fingerprint ends a key too, and each fingerprint's entry is the only one that can serve its build.
const REPLACED = /^(?:ccache-.*-\d{4}-\d\d-\d\dT[\d:.]+Z|codeql-trap-.*-[0-9a-f]{40})$/;
const SUFFIX = /-(?:\d{4}-\d\d-\d\dT[\d:.]+Z|[0-9a-f]{40})$/;

const PULL_REF = /^refs\/pull\/(\d+)\//;

/**
 * The caches to delete.
 *
 * @param {{ id: number, key: string, ref: string, created_at: string, size_in_bytes: number }[]} caches
 * @param {Iterable<number>} openPulls the numbers of the open pull requests
 */
export function staleCaches(caches, openPulls) {
  const open = new Set(openPulls);
  const stale = new Map();
  /** @type {Map<string, (typeof caches)[number]>} */
  const newest = new Map();
  for (const cache of caches) {
    const pull = PULL_REF.exec(cache.ref);
    if (pull) {
      if (!open.has(Number(pull[1]))) stale.set(cache.id, cache);
      continue;
    }
    if (cache.ref !== 'refs/heads/main' || !REPLACED.test(cache.key)) continue;
    const family = cache.key.replace(SUFFIX, '');
    const kept = newest.get(family);
    if (!kept) {
      newest.set(family, cache);
    } else if (Date.parse(cache.created_at) > Date.parse(kept.created_at)) {
      stale.set(kept.id, kept);
      newest.set(family, cache);
    } else {
      stale.set(cache.id, cache);
    }
  }
  return [...stale.values()];
}

/** @param {string[]} args */
function gh(args) {
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}

/**
 * Every item of a paginated list. Throws when fewer came back than the list says it has.
 *
 * @param {string} endpoint
 * @param {string} [items] the property that holds a page's items, when a page is an object
 * @param {string} [total] the property that holds the list's length
 */
function listAll(endpoint, items, total) {
  const pages = gh(['api', '--paginate', '--slurp', endpoint]);
  const all = pages.flatMap((page) => (items ? page[items] : page));
  if (total && pages.some((page) => page[total] !== all.length)) {
    throw new Error(`${endpoint}: got ${all.length} entries, the list has ${pages[0]?.[total]}.`);
  }
  return all;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.env.GITHUB_REPOSITORY ?? 'coralogix/ng-native';
  const remove = process.argv.includes('--delete');
  const caches = listAll(
    `repos/${repo}/actions/caches?per_page=100`,
    'actions_caches',
    'total_count',
  );
  const pulls = listAll(`repos/${repo}/pulls?state=open&per_page=100`).map((pull) => pull.number);
  const stale = staleCaches(caches, pulls);
  let bytes = 0;
  for (const cache of stale) {
    bytes += cache.size_in_bytes;
    console.log(
      `${remove ? 'delete' : 'would delete'}\t${cache.size_in_bytes}\t${cache.ref}\t${cache.key}`,
    );
    if (remove)
      execFileSync('gh', ['api', '-X', 'DELETE', `repos/${repo}/actions/caches/${cache.id}`]);
  }
  console.log(`${stale.length} of ${caches.length} caches, ${(bytes / 1e9).toFixed(2)} GB.`);
}
