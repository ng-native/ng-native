/**
 * Text that a regular expression could take quadratic or exponential time over: a run of comments
 * in a stylesheet, and a long run of spaces inside text, which an app may be sent by someone else.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { Engine, type StyleSheet } from '@ng-native/fabric';
import { createFakeFabric } from '@ng-native/testing';
import type { Token } from 'marked';
import { markdownBlocks } from '../components/src/markdown-blocks.ts';

const require = createRequire(import.meta.url);
const { compileCss } = require('@ng-native/metro/css/compile.cjs') as {
  compileCss(css: string, context: string): StyleSheet;
};

/** Generous, and CPU time rather than wall time: each of these takes milliseconds when linear. */
const BUDGET_MS = 1500;

/** Wide enough that a quadratic trim takes several seconds. */
const GAP = `a${' '.repeat(150_000)}b`;

function withinBudget<T>(work: () => T): T {
  const started = process.cpuUsage();
  const result = work();
  const ms = process.cpuUsage(started).user / 1000;
  assert.ok(ms < BUDGET_MS, `took ${Math.round(ms)} ms`);
  return result;
}

describe('text a regular expression could be slow over', () => {
  it('compiles a run of comments in a rule', () => {
    const css = `.a { color: red; ${'/* a */ '.repeat(29)}}`;
    const sheet = withinBudget(() => compileCss(css, 'comments.css'));
    assert.equal(sheet.rules.length, 1);
  });

  it('draws markdown with a long run of spaces inside its text', () => {
    const token = { type: 'text', raw: GAP, text: GAP };
    const paragraph = { type: 'paragraph', raw: GAP, text: GAP, tokens: [token] };
    const blocks = withinBudget(() => markdownBlocks([paragraph]));
    assert.deepEqual(blocks, [{ kind: 'paragraph', children: [{ kind: 'text', text: GAP }] }]);

    const lines = GAP.replaceAll(' ', '\n');
    const html = { type: 'html', raw: lines, text: `${lines}\n` } as Token;
    assert.deepEqual(
      withinBudget(() => markdownBlocks([html])),
      [{ kind: 'paragraph', children: [{ kind: 'text', text: lines }] }],
    );
  });

  it('commits text with a long run of spaces inside it', () => {
    const fabric = createFakeFabric();
    const engine = new Engine(fabric, 1);
    const text = engine.createElement('text');
    engine.appendChild(text, engine.createText(`${GAP} `));
    engine.appendChild(engine.root, text);
    withinBudget(() => engine.commit());
    assert.equal(fabric.committed[0]!.children[0]!.props['text'], GAP);
  });
});
