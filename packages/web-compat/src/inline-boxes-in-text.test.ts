/**
 * A box among words, as a library writes a link with an icon in a sentence: `Links would <button
 * tuiLink>inherit</button> in tandem`. A browser sets the box on the line with the words around
 * it, and the words wrap past it. Native draws a view inside a paragraph the same way, as a box
 * on its lines, so a paragraph keeps such a box, and a run of words beside a box among blocks is
 * a paragraph of its own with the box in it.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Component, model, signal } from '@angular/core';
import {
  cleanup,
  compileCss,
  render,
  screen,
  settle,
  type FakeFabricNode,
} from '@ng-native/testing';
import { provideWebCompat } from './index.ts';

/** A link's icon, as Taiga UI draws one: a generated box with a word joiner for its content. */
const SHEET = `
  .link { padding: 0; border: none }
  .link::after { content: '\\2060'; padding: 8px; font-size: 0; line-height: 0; background: red }
  .padded { padding: 4px }
  .block { display: block }
  .spaced { margin: 3px }
  .strut::before { content: '' }
  .ended::after { content: '' }
  .row { display: flex }
  .atomic { display: inline-block }
  .turned { transform: rotate(5deg) }
  .drawn::before { padding: 4px }
  .lettered::before { content: 'x' }
  .tailed::after { content: 'x' }
  .chip { margin-left: 8px !important }
  .flush { margin-left: 0 !important }
  .right { text-align: right }
  .end { text-align: end }
  .rtl { direction: rtl }
  .cut { display: inline-block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
`;

@Component({
  selector: 'x-sentence',
  template: `
    <p testID="p">
      If you use none, links would
      <button testID="link" class="link" [class.block]="block()"><span>inherit</span></button>
      in tandem.
    </p>
    <div testID="loose">
      Links by default have
      <a testID="anchor" class="link"><span>action</span></a>
      appearance <code>{{ json }}</code
      ><span class="padded">badge</span>
      <p>After</p>
    </div>
    <div testID="toggled">
      Words beside
      @if (shown()) {
        <a class="link"><span>a link</span></a>
      }
      <p>After</p>
    </div>
    <div testID="strut" class="strut">
      Words and <a class="link"><span>a link</span></a>
    </div>
    <p testID="json">
      Value: <code>{{ json }}</code>
    </p>
    <pre testID="pre"><code>{{ json }}</code></pre>
    <pre testID="linked"><a><code>{{ json }}</code></a></pre>
    <pre testID="nested"><div><code>{{ json }}</code></div></pre>
    <pre
      testID="beside"
    ><div><a class="link"><span>copy</span></a><code>{{ json }}</code><span class="padded">b</span><p>After</p></div></pre>
    <pre
      testID="loosePre"
    ><div><a class="link"><span>copy</span></a>{{ json }}<p>After</p></div></pre>
    <pre testID="from"><a testID="moves"><code>{{ json }}</code></a></pre>
    <div testID="to"></div>
    <div testID="plain">
      <a
        ><code>{{ json }}</code></a
      >
    </div>
    <p testID="badges"><button class="link">1</button> <button class="link">2</button></p>
    <p testID="spaced">Words <button class="link spaced">spaced</button> after</p>
    <p testID="clipped">Account <span class="cut">1234 4206 9237 8888 4321 0000</span></p>
    <div testID="worded">
      <a class="link"><span>a link</span></a>
      @if (worded()) {
        and words after it
      }
      <p>After</p>
    </div>
    <p testID="last">
      See <a class="link"><span>terms</span></a>
    </p>
    <p testID="joined">
      See<a class="link"><span>terms</span></a>
    </p>
    <div testID="inner">
      Words <code>left <b>right</b></code> <a class="link"><span>a link</span></a>
      <p>After</p>
    </div>
    <div testID="tail">
      Words <code>left </code><a class="link"><span>a link</span></a>
      <p>After</p>
    </div>
    <p testID="inlineCut">
      Account
      <span style="display: inline-block; overflow: hidden; white-space: nowrap">1234</span>
    </p>
    <p testID="uncut">Account <span class="cut" [style.overflow]="overflow()">1234</span></p>
    <p testID="atomic">See<a class="atomic">terms</a></p>
    <p testID="titled" class="strut" [class.drawn]="drawn()">{{ title }}</p>
    <p testID="lettered" class="strut" [class.lettered]="drawn()">{{ title }}</p>
    <p testID="ended" class="ended" [class.tailed]="drawn()">{{ title }}</p>
    <div testID="opened" class="strut" [class.drawn]="drawn()">
      <code>{{ title }}</code> <a class="link"><span>a link</span></a>
      <p>After</p>
    </div>
    <p testID="word" class="strut" [class.drawn]="drawn()">Title</p>
    <p testID="filled">
      Title<a>{{ label() }}</a>
    </p>
    <p testID="led">
      <a>{{ label() }}</a
      >{{ title }}
    </p>
    <p testID="labelled">
      Title<a class="atomic turned">{{ label() }}</a>
    </p>
    <p testID="chip">Words <a class="chip" [style.marginLeft]="0">chip</a></p>
    <p testID="flush">Words <a class="flush" [style.marginLeft]="8">chip</a></p>
    <p testID="boxAfter">
      See
      @if (boxed()) {
        <a class="link"><span>terms</span></a>
      }
    </p>
    <p testID="boxBefore">
      @if (boxed()) {
        <a class="link"><span>terms</span></a>
      }
      apply
    </p>
    <p testID="boxAround">
      @if (boxed()) {
        <a>the</a>
      }
      terms <b>apply </b>
      @if (boxed()) {
        <a>here</a>
      }
    </p>
    <div testID="spanFirst">
      Words <code>and <b>left </b></code>
      @if (boxed()) {
        <a class="link"><span>a link</span></a>
      }
      <p>After</p>
    </div>
    <div testID="runFirst">
      <code>code</code> and
      @if (boxed()) {
        <a class="link"><span>a link</span></a>
      }
      <p>After</p>
    </div>
    <div
      testID="aligned"
      [class.right]="align() === 'right'"
      [class.end]="align() === 'end'"
      [class.rtl]="rtl()"
    >
      Words <a class="link"><span>a link</span></a>
      <p>After</p>
    </div>
    <div testID="flexed" [class.row]="flexed()">
      Words <code>code</code> <a class="link"><span>a link</span></a>
      <p>After</p>
    </div>
  `,
})
class Sentence {
  readonly block = signal(false);
  readonly shown = signal(true);
  readonly worded = signal(true);
  readonly flexed = signal(false);
  readonly overflow = signal('visible');
  readonly boxed = signal(false);
  readonly drawn = signal(false);
  readonly label = signal('');
  readonly align = signal('right');
  readonly rtl = signal(true);
  readonly title = '  Title  ';
  readonly json = JSON.stringify([0], null, 2);
}

/** A link in a span in a paragraph, there or not, and a block or not by a rule on either side. */
@Component({
  selector: 'x-nested',
  template: `
    <div [class.blocks]="blocks()">
      <p testID="nested">
        See
        <b
          >bold
          @if (linked()) {
            <a class="deep" [style.display]="display()">{{ label() }}</a>
          }
        </b>
      </p>
    </div>
  `,
})
class Nested {
  readonly blocks = model(false);
  readonly linked = model(true);
  readonly display = model<string | null>(null);
  readonly label = model('link');
}

/** A link with nothing in it but its icon, as `::after` draws it, drawn or not. */
@Component({
  selector: 'x-iconed',
  template: `
    <p testID="direct">See <a class="icon" [class.on]="on()"></a></p>
    <p testID="nested">
      <b>See <a class="icon" [class.on]="on()"></a></b>
    </p>
    <p testID="deep">
      See <a><span class="icon" [class.on]="on()"></span></a>
    </p>
  `,
})
class Iconed {
  readonly on = model(false);
}

/** Text straight in a `<pre>`, as a code sample with links in it, and the same in a `<div>`. */
@Component({
  selector: 'x-preformatted',
  template: `
    <pre testID="linked">{{ code() }}@if (linked()) {<a>link</a>}{{ after }}</pre>
    <pre testID="spanned">{{ 'const ' }}<span>x</span>{{ ' = 1' }}</pre>
    <div testID="block">{{ code() }}<a>link</a>{{ after }}</div>
    <pre
      testID="lines"
    ><section testID="part"><div testID="line">{{ code() }}<a>link</a></div></section></pre>
    <div testID="elsewhere"></div>
  `,
})
class Preformatted {
  readonly code = model('one\n  two ');
  readonly linked = model(true);
  readonly after = ' three\n    four';
}

/** Words cut to one line with an ellipsis, or not, beside a link and over a block. */
@Component({
  selector: 'x-limited',
  template: `<div testID="limited" [class.one]="one()">
    Some words <a>link</a>
    <p>After</p>
  </div>`,
})
class Limited {
  readonly one = model(true);
}

afterEach(cleanup);

async function page() {
  const app = await render(Sentence, {
    providers: [provideWebCompat()],
    globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
  });
  await settle();
  return app.instance;
}

const names = (node: FakeFabricNode) => node.children.map((child) => child.viewName);
const words = (node: FakeFabricNode): string =>
  node.children.map((child) => String(child.props['text'] ?? '') + words(child)).join('');
/** The paragraph a run of words beside a box among blocks is: the first view in the block. */
const line = () => screen.getByTestId('loose').children[0]!;

describe('a box among the words of a paragraph', () => {
  it('is a view in the paragraph, on its lines', async () => {
    await page();
    const paragraph = screen.getByTestId('p');
    assert.equal(paragraph.viewName, 'Paragraph');
    assert.deepEqual(names(paragraph), ['RawText', 'View', 'RawText']);
  });

  it('sets its words and its icon on one line of its own, on the baseline of its words', async () => {
    await page();
    const link = screen.getByTestId('link');
    assert.deepEqual([link.props['flexDirection'], link.props['flexWrap']], ['row', 'nowrap']);
    assert.deepEqual(names(link), ['Paragraph', 'View']);
    // Native sits it on the baseline by its bottom edge: it is moved down by the room under its
    // words' baseline, a browser's.
    const [moved] = link.props['transform'] as { translateY: number }[];
    assert.ok(moved!.translateY > 0, JSON.stringify(link.props['transform']));
  });

  it('is moved to its baseline once it holds words, and back once it holds none', async () => {
    const sentence = await page();
    const box = () => screen.getByTestId('labelled').children[1]!;
    const { reactTag } = box();
    for (const label of ['', 'terms', '']) {
      sentence.label.set(label);
      await settle();
      const transform = box().props['transform'] as Record<string, unknown>[];
      // Its own transform is kept, after the move.
      assert.deepEqual(
        transform.flatMap(Object.keys),
        label ? ['translateY', 'rotate'] : ['rotate'],
      );
      assert.equal(box().reactTag, reactTag);
    }
  });

  it('makes the paragraph a view of blocks once it is a block itself', async () => {
    const sentence = await page();
    sentence.block.set(true);
    await settle();
    assert.equal(screen.getByTestId('p').viewName, 'View');
    sentence.block.set(false);
    await settle();
    assert.equal(screen.getByTestId('p').viewName, 'Paragraph');
  });
});

describe('a paragraph that ends with a box', () => {
  it('keeps the space before the box, which is no space at its end', async () => {
    await page();
    assert.match(words(screen.getByTestId('last')), /^See terms/);
  });

  it('wraps between its words and the box where white space is between them', async () => {
    await page();
    assert.equal(screen.getByTestId('last').props['numberOfLines'], undefined);
  });

  it('is not held to one line where the box is written against its word', async () => {
    await page();
    // A browser breaks beside an inline-block, and in a link's own words.
    for (const id of ['atomic', 'joined']) {
      assert.deepEqual(names(screen.getByTestId(id)), ['RawText', 'View'], id);
      assert.equal(screen.getByTestId(id).props['numberOfLines'], undefined, id);
    }
  });
});

describe('words a box comes and goes beside', () => {
  it('have a space beside it, and are one line again without it, in a paragraph', async () => {
    const sentence = await page();
    for (const boxed of [false, true, false]) {
      sentence.boxed.set(boxed);
      await settle();
      for (const [id, text] of [
        ['boxAfter', boxed ? 'See terms' : 'See'],
        ['boxBefore', boxed ? 'terms apply' : 'apply'],
      ] as const) {
        const paragraph = screen.getByTestId(id);
        assert.equal(words(paragraph).replace('\u2060', ''), text);
        assert.equal(paragraph.props['numberOfLines'] ?? null, boxed ? null : 1, id);
      }
      const around = words(screen.getByTestId('boxAround'));
      assert.match(around, boxed ? /^the terms apply +here$/ : /^terms apply$/);
    }
  });

  it('have a space before it, and none at the end without it, on a line among blocks', async () => {
    const sentence = await page();
    for (const boxed of [false, true, false]) {
      sentence.boxed.set(boxed);
      await settle();
      for (const [id, text] of [
        ['spanFirst', 'Words and left '],
        ['runFirst', 'code and '],
      ] as const) {
        const spans = screen.getByTestId(id).children[0]!.children.slice(0, 2);
        const read = spans.map((span) => String(span.props['text'] ?? '') + words(span)).join('');
        assert.equal(read, boxed ? text : text.trimEnd());
      }
    }
  });
});

describe('a run of words beside a box among blocks', () => {
  it('is a paragraph with the box in it, and spans of the text elements beside it', async () => {
    await page();
    assert.equal(line().viewName, 'Paragraph');
    // A span with padding is a box of its own, as a span of native text can have none.
    assert.deepEqual(names(line()), [
      'VirtualText',
      'View',
      'VirtualText',
      'VirtualText',
      'Paragraph',
    ]);
  });

  it('keeps its spaces beside a box, and a line break written in the template as a space', async () => {
    await page();
    const spans = line().children.filter((child) => child.viewName === 'VirtualText');
    // A span's own line breaks are spaces too: Taiga UI's range example shows a value as JSON.
    assert.deepEqual(spans.map(words), ['Links by default have ', ' appearance ', '[ 0 ]']);
  });

  it("keeps the spaces between a span's own runs", async () => {
    await page();
    assert.match(words(screen.getByTestId('inner').children[0]!), /left right/);
  });

  it('keeps the space at the end of a span where a box follows it on the line', async () => {
    await page();
    assert.equal(words(screen.getByTestId('tail').children[0]!.children[1]!), 'left ');
  });

  it('makes its spans paragraphs again once the block lays its children out as a flex box', async () => {
    const sentence = await page();
    assert.deepEqual(names(screen.getByTestId('flexed').children[0]!), [
      'VirtualText',
      'VirtualText',
      'View',
    ]);
    sentence.flexed.set(true);
    await settle();
    // Each child a view of the flex box's, the span no span of any paragraph.
    assert.deepEqual(names(screen.getByTestId('flexed')), [
      'Paragraph',
      'Paragraph',
      'View',
      'Paragraph',
    ]);
  });

  it('is aligned by its text-align in the direction it is laid out in, as a paragraph is', async () => {
    const sentence = await page();
    // The line and its words: React Native's `left` is the start in a right-to-left layout.
    const aligned = () => {
      const line = screen.getByTestId('aligned').children[0]!;
      return [line, line.children[0]!].map((node) => [
        node.props['textAlign'] ?? null,
        node.props['writingDirection'] ?? null,
      ]);
    };
    const both = (...props: unknown[]) => [props, props];
    assert.deepEqual(aligned(), both('left', 'rtl'));
    sentence.align.set('end');
    await settle();
    assert.deepEqual(aligned(), both('right', 'rtl'));
    sentence.rtl.set(false);
    sentence.align.set('right');
    await settle();
    assert.deepEqual(aligned(), both('right', null));
    sentence.align.set('');
    await settle();
    assert.deepEqual(aligned(), both(null, null));
  });

  it('lays a link with no display out in a line, its icon beside its words', async () => {
    await page();
    const anchor = screen.getByTestId('anchor');
    assert.deepEqual([anchor.props['flexDirection'], anchor.props['flexWrap']], ['row', 'nowrap']);
  });

  it('is the paragraph it was before once the box has gone', async () => {
    const sentence = await page();
    sentence.shown.set(false);
    await settle();
    // Text alone among blocks is a block of its own, and no span of a line.
    const [words] = screen.getByTestId('toggled').children;
    assert.equal(words!.viewName, 'Paragraph');
    assert.deepEqual(names(words!), ['RawText']);
    sentence.shown.set(true);
    await settle();
    assert.deepEqual(names(screen.getByTestId('toggled').children[0]!), ['VirtualText', 'View']);
  });

  it('is a row of boxes again once its words have gone, its box made again there', async () => {
    const sentence = await page();
    const line = () => screen.getByTestId('worded').children[0]!;
    assert.equal(line().viewName, 'Paragraph');
    sentence.worded.set(false);
    await settle();
    assert.equal(line().viewName, 'View');
    assert.deepEqual(names(line()), ['View']);
    sentence.worded.set(true);
    await settle();
    assert.deepEqual(names(line()), ['View', 'VirtualText']);
  });
});

describe('a span that is an inline-block clipping what it holds', () => {
  it('is a box among the words, its text one line cut short', async () => {
    // Taiga UI's copy example: a long number cut with an ellipsis where the box ends.
    await page();
    const paragraph = screen.getByTestId('clipped');
    assert.equal(paragraph.viewName, 'Paragraph');
    assert.deepEqual(names(paragraph), ['RawText', 'View']);
    const [cut] = paragraph.children[1]!.children;
    assert.equal(cut!.viewName, 'Paragraph');
    assert.deepEqual([cut!.props['numberOfLines'], cut!.props['ellipsizeMode']], [1, 'tail']);
  });

  it('is a box where its element sets the display and overflow, as a sheet does', async () => {
    await page();
    assert.deepEqual(names(screen.getByTestId('inlineCut')), ['RawText', 'View']);
  });

  it('is a span again where its element sets overflow visible over the sheet', async () => {
    const sentence = await page();
    assert.deepEqual(names(screen.getByTestId('uncut')), ['RawText', 'VirtualText']);
    sentence.overflow.set('hidden');
    await settle();
    assert.deepEqual(names(screen.getByTestId('uncut')), ['RawText', 'View']);
    sentence.overflow.set('visible');
    await settle();
    assert.deepEqual(names(screen.getByTestId('uncut')), ['RawText', 'VirtualText']);
  });
});

describe('boxes a paragraph cannot hold among its words', () => {
  it('are a line of boxes where no words are beside them', async () => {
    // Taiga UI's badges in a paragraph, with only the white space between them.
    await page();
    const badges = screen.getByTestId('badges');
    assert.equal(badges.viewName, 'View');
    assert.deepEqual([badges.props['flexDirection'], badges.props['flexWrap']], ['row', 'wrap']);
  });

  it('are a line of boxes where one has a margin, which native would not keep among words', async () => {
    await page();
    assert.equal(screen.getByTestId('spaced').viewName, 'View');
  });

  it('are by the margin an element has over its own style, where a rule says !important', async () => {
    await page();
    assert.equal(screen.getByTestId('chip').viewName, 'View');
    assert.deepEqual(names(screen.getByTestId('flush')), ['RawText', 'View']);
  });
});

describe('an empty inline box at the start of a line', () => {
  it("puts nothing there, and the space after it goes as a line start's does", async () => {
    // Taiga UI's elastic container: `.t-wrapper::before { content: '' }` before its words.
    await page();
    const texts = (node: FakeFabricNode): string[] => [
      ...(node.props['text'] === undefined ? [] : [String(node.props['text'])]),
      ...node.children.flatMap(texts),
    ];
    assert.match(texts(screen.getByTestId('strut'))[0]!, /^Words/);
  });

  it('puts nothing at the start of a paragraph either, until it is drawn', async () => {
    const sentence = await page();
    const title = () => words(screen.getByTestId('titled'));
    assert.equal(title(), 'Title');
    sentence.drawn.set(true);
    await settle();
    assert.equal(title(), ' Title');
    sentence.drawn.set(false);
    await settle();
    assert.equal(title(), 'Title');
  });

  it('puts nothing at the end of a paragraph, until it is drawn', async () => {
    const sentence = await page();
    for (const drawn of [false, true, false]) {
      sentence.drawn.set(drawn);
      await settle();
      assert.equal(words(screen.getByTestId('ended')), drawn ? 'Title x' : 'Title');
    }
  });

  it('puts nothing at the start of a line among blocks, until it is drawn', async () => {
    const sentence = await page();
    for (const drawn of [false, true, false]) {
      sentence.drawn.set(drawn);
      await settle();
      const line = screen.getByTestId('opened').children[0]!;
      assert.equal(words(line.children[1]!), drawn ? ' Title ' : 'Title ');
    }
  });

  it('is on the line once its content is words, and no longer once it is none', async () => {
    const sentence = await page();
    for (const drawn of [false, true, false]) {
      sentence.drawn.set(drawn);
      await settle();
      assert.equal(words(screen.getByTestId('lettered')), drawn ? 'x Title' : 'Title');
    }
  });

  it('is on the line once it holds words, and no longer once it holds none', async () => {
    const sentence = await page();
    for (const label of ['', 'terms', '']) {
      sentence.label.set(label);
      await settle();
      const lines = screen.getByTestId('filled').props['numberOfLines'] ?? null;
      assert.equal(lines, label ? null : 1, label);
      assert.equal(words(screen.getByTestId('led')), label ? 'terms Title' : 'Title');
    }
  });

  it("leaves a paragraph's one word on one line, until it is drawn", async () => {
    const sentence = await page();
    const lines = () => screen.getByTestId('word').props['numberOfLines'] ?? null;
    assert.equal(lines(), 1);
    sentence.drawn.set(true);
    await settle();
    assert.equal(lines(), null);
    sentence.drawn.set(false);
    await settle();
    assert.equal(lines(), 1);
  });
});

describe("white space in HTML's text elements", () => {
  it('is a space between words, as a browser collapses it', async () => {
    // Taiga UI's range example shows its value as JSON in a <code>, written over several lines.
    await page();
    assert.equal(words(screen.getByTestId('json')), 'Value: [ 0 ]');
  });

  it('is kept as written in a <pre>, and in a <code> in one, as a browser keeps it', async () => {
    // Taiga UI's time field example shows its value as JSON in a <pre><code>, a line each.
    await page();
    assert.equal(words(screen.getByTestId('pre')), '[\n  0\n]');
    // Through the boxes between them, and on a line beside a box, in a <code> or not.
    for (const id of ['linked', 'nested']) {
      assert.equal(words(screen.getByTestId(id)), '[\n  0\n]', id);
    }
    for (const id of ['beside', 'loosePre']) {
      assert.ok(words(screen.getByTestId(id)).includes('[\n  0\n]'), id);
    }
    assert.equal(words(screen.getByTestId('plain')), '[ 0 ]', 'outside a <pre>');
  });

  it('is collapsed once its box is moved out of a <pre>, and kept once it is moved back', async () => {
    await page();
    const moved = document.querySelector('[testID="moves"]')!;
    assert.equal(words(screen.getByTestId('moves')), '[\n  0\n]');
    document.querySelector('[testID="to"]')!.append(moved);
    await settle();
    assert.equal(words(screen.getByTestId('moves')), '[ 0 ]');
    document.querySelector('[testID="from"]')!.append(moved);
    await settle();
    assert.equal(words(screen.getByTestId('moves')), '[\n  0\n]');
  });
});

describe('a link in a span of a paragraph', () => {
  type State = { blocks?: boolean; linked?: boolean; display?: string | null; label?: string };
  const whole = (state: State) => ({
    ...{ blocks: false, linked: true, display: null, label: 'link' },
    ...state,
  });
  const shape = (node: FakeFabricNode): unknown => [
    node.props['text'] ?? node.viewName,
    node.children.map(shape),
  ];
  /** The paragraph as drawn in each state in turn, by one app first rendered in the first. */
  const drawn = async (...states: State[]) => {
    const { instance } = await render(Nested, {
      inputs: whole(states[0]!),
      providers: [provideWebCompat()],
      globalStyles: compileCss('.blocks .deep { display: block }', 'global') as never,
    });
    const shapes: unknown[] = [];
    for (const state of states) {
      const { blocks, linked, display, label } = whole(state);
      instance.blocks.set(blocks);
      instance.linked.set(linked);
      instance.display.set(display);
      instance.label.set(label);
      await settle();
      shapes.push(shape(screen.getByTestId('nested')));
    }
    cleanup();
    return shapes;
  };

  it('is in the one paragraph, there from the start or put in later', async () => {
    const [first] = (await drawn({})) as [[string, unknown]];
    assert.equal(first[0], 'Paragraph');
    const [without, put, gone] = await drawn({ linked: false }, {}, { linked: false });
    assert.deepEqual(put, first);
    assert.deepEqual(gone, without);
  });

  for (const [how, changed] of [
    ['its own display', { display: 'block' }],
    ['a rule on what the paragraph is in', { blocks: true }],
    ['its text, to none,', { label: '' }],
  ] as const) {
    it(`is drawn as it is from the start once ${how} changes, and changes back`, async () => {
      const [inline] = await drawn({});
      const [block] = await drawn(changed);
      assert.notDeepEqual(block, inline, 'the change is one that is drawn');
      assert.deepEqual(await drawn({}, changed, {}), [inline, block, inline]);
    });
  }
});

describe('a link with only an icon, after words', () => {
  /** The words before the link in each state in turn, by one app first rendered in the first. */
  const words = async (id: string, ...states: boolean[]) => {
    const { instance } = await render(Iconed, {
      inputs: { on: states[0] },
      providers: [provideWebCompat()],
      globalStyles: compileCss(
        ".icon::after { content: '' } .icon.on::after { content: 'x' }",
        'global',
        { generated: true } as object,
      ) as never,
    });
    const first = (node: FakeFabricNode): unknown =>
      node.props['text'] ?? node.children.map(first).find((text) => text !== undefined);
    const found: unknown[] = [];
    for (const on of states) {
      instance.on.set(on);
      await settle();
      found.push(first(screen.getByTestId(id)));
    }
    cleanup();
    return found;
  };

  for (const id of ['direct', 'nested', 'deep']) {
    it(`keeps its space while the icon is drawn, and only then: ${id}`, async () => {
      assert.deepEqual(await words(id, true), ['See ']);
      assert.deepEqual(await words(id, false), ['See']);
      assert.deepEqual(await words(id, false, true, false, true), ['See', 'See ', 'See', 'See ']);
    });
  }
});

describe('text straight in a <pre>, beside boxes', () => {
  const whole = (state: { code?: string; linked?: boolean }) => ({
    ...{ code: 'one\n  two ', linked: true },
    ...state,
  });
  /**
   * What is drawn of an element, a box in it as `[]`, in each state in turn, by one app first
   * rendered in the first.
   */
  const drawn = async (id: string, ...states: { code?: string; linked?: boolean }[]) => {
    const { instance } = await render(Preformatted, {
      inputs: whole(states[0]!),
      providers: [provideWebCompat()],
    });
    const text = (node: FakeFabricNode, root = node): string =>
      node !== root && node.viewName === 'View'
        ? '[]'
        : String(node.props['text'] ?? node.children.map((child) => text(child, root)).join('|'));
    const found: string[] = [];
    for (const { code, linked } of states.map(whole)) {
      instance.code.set(code);
      instance.linked.set(linked);
      await settle();
      found.push(text(screen.getByTestId(id)));
    }
    cleanup();
    return found;
  };

  it('keeps its line breaks and its spaces beside a link or a span', async () => {
    assert.deepEqual(await drawn('linked', {}), ['one\n  two |[]| three\n    four']);
    assert.deepEqual(await drawn('spanned', {}), ['const |x| = 1']);
  });

  it('is drawn as it is from the start once a link or its text comes, goes or changes', async () => {
    const states = [{}, { linked: false }, {}, { code: 'a\n\tb ' }, {}];
    const fresh: string[] = [];
    for (const state of states) fresh.push(...(await drawn('linked', state)));
    assert.equal(new Set(fresh).size, 3, 'each state is drawn differently');
    assert.deepEqual(await drawn('linked', ...states), fresh);
  });

  it('is kept in a block in one, and is words once it or what it is in is moved out', async () => {
    const { instance } = await render(Preformatted, { providers: [provideWebCompat()] });
    await settle();
    const runs = (node: FakeFabricNode): unknown[] =>
      node.props['text'] !== undefined ? [node.props['text']] : node.children.flatMap(runs);
    const line = () => runs(screen.getByTestId('line'));
    assert.deepEqual(line(), ['one\n  two ', 'link']);
    for (const id of ['line', 'part']) {
      const moved = document.querySelector(`[testID="${id}"]`)!;
      const home = moved.parentElement!;
      document.querySelector('[testID="elsewhere"]')!.append(moved);
      await settle();
      assert.deepEqual(line(), ['one\u00a0', 'two\u00a0', 'link'], `${id} moved out`);
      home.append(moved);
      await settle();
      assert.deepEqual(line(), ['one\n  two ', 'link'], `${id} moved back`);
    }
    instance.code.set('three\n four ');
    await settle();
    assert.deepEqual(line(), ['three\n four ', 'link']);
  });

  it('is words that wrap in a block that is no <pre>, as before', async () => {
    assert.deepEqual(await drawn('block', {}), ['one\u00a0|two\u00a0|[]|\u00a0three\u00a0|four']);
  });
});

describe('a line of words and boxes among blocks', () => {
  const RULES = '.one { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }';
  /** How the line's paragraph is truncated in each state in turn, by one app. */
  const truncated = async (...states: boolean[]) => {
    const { instance } = await render(Limited, {
      inputs: { one: states[0] },
      providers: [provideWebCompat()],
      globalStyles: compileCss(RULES, 'global') as never,
    });
    const found: unknown[] = [];
    for (const one of states) {
      instance.one.set(one);
      await settle();
      const { viewName, props } = screen.getByTestId('limited').children[0]!;
      assert.equal(viewName, 'Paragraph');
      found.push([props['numberOfLines'] ?? null, props['ellipsizeMode'] ?? null]);
    }
    cleanup();
    return found;
  };

  it('is truncated as the block is, and no longer once it is not', async () => {
    const [[cut], [whole]] = [await truncated(true), await truncated(false)];
    assert.equal((cut as unknown[])[0], 1);
    assert.deepEqual(whole, [null, null]);
    assert.deepEqual(await truncated(true, false, true), [cut, whole, cut]);
  });
});
