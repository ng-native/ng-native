import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { runNgc } from './run-ngc.ts';

it('runs ngc without measuring its coverage', () => {
  const before = process.env['NODE_V8_COVERAGE'];
  const coverage = mkdtempSync(path.join(tmpdir(), 'run-ngc-'));
  try {
    process.env['NODE_V8_COVERAGE'] = coverage;
    runNgc(['--version'], coverage);
    assert.deepEqual(readdirSync(coverage), []);
  } finally {
    if (before === undefined) delete process.env['NODE_V8_COVERAGE'];
    else process.env['NODE_V8_COVERAGE'] = before;
    rmSync(coverage, { recursive: true, force: true });
  }
});
