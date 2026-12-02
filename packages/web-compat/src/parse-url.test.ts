import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseUrl } from './parse-url.ts';

it("trims a URL in linear time, without the runtime's URL", () => {
  const real = globalThis.URL;
  globalThis.URL = undefined as never;
  try {
    // Wide enough that a quadratic trim takes several seconds.
    const inside = `x://h/a${'\u0001'.repeat(150_000)}b`;
    const started = process.cpuUsage();
    assert.equal(parseUrl(`\u0001 ${inside} \u0001`)?.href, inside);
    assert.ok(process.cpuUsage(started).user < 1_500_000);
  } finally {
    globalThis.URL = real;
  }
});
