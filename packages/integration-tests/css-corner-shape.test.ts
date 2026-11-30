/**
 * `corner-shape`, the shape of a rounded corner. React Native has one prop for it, `borderCurve`,
 * with the two shapes a native view can draw: a circular corner, and the continuous one Apple's
 * systems draw. `squircle` is the second, `round` the first, and no other shape is drawn.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileCss } from '@ng-native/testing';

const compiled = (css: string) => {
  const warnings: string[] = [];
  const sheet = compileCss(css, 'app.css', { onUnsupported: (m: string) => warnings.push(m) });
  return { declarations: sheet.rules[0]?.declarations, warnings };
};

describe('corner-shape', () => {
  it('is the continuous border curve for squircle, and the circular one for round', () => {
    assert.deepEqual(compiled('.a { corner-shape: squircle }').declarations, {
      borderCurve: 'continuous',
    });
    assert.deepEqual(compiled('.a { corner-shape: round }').declarations, {
      borderCurve: 'circular',
    });
  });

  it('refuses a shape no native view draws, naming the two it takes', () => {
    const { declarations, warnings } = compiled('.a { corner-shape: bevel }');
    assert.equal(declarations, undefined);
    assert.match(warnings[0]!, /round and squircle/);
  });
});
