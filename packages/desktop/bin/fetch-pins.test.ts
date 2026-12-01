import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readPins } from '../native/scripts/fetch.mjs';

const script = [
  'FMT_VERSION=12.1.0',
  'case "$RN_VERSION" in',
  '  0.88.0)',
  '    RN_SHA=aaa',
  '    ;;',
  '  0.88.1)',
  '    RN_SHA=bbb',
  '    ;;',
  'esac',
].join('\n');

describe('readPins', () => {
  it('reads the arm of the version, and the pins every version shares', () => {
    assert.deepEqual(readPins(script, '0.88.1'), { RN_SHA: 'bbb', FMT_VERSION: '12.1.0' });
  });

  // Each of these would match an arm if its characters were read as a pattern.
  for (const version of ['0.88.\\d', '0.88.[01]', '0.88.0|0.88.1', '0x88x0']) {
    it(`takes ${version} as text, not as a pattern`, () => {
      assert.throws(() => readPins(script, version), /is not supported; .* 0\.88\.0 and 0\.88\.1/);
    });
  }
});
