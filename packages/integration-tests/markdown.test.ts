/**
 * `<markdown>`, from `@ng-native/components/markdown`, on a plain app's screen: no router and no
 * Analog. A document becomes paragraphs with nested spans, headings, lists, quotes, code blocks
 * and images, and nothing in it is interpreted: raw HTML is text, and a link or an image is held
 * to the schemes it may use.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Provider, Type } from '@angular/core';
import { DeepLinks, type DeepLinkSource } from '@ng-native/device';
import { registerPlatformComponents } from '@ng-native/fabric';
import { cleanup, compileCss, fireEvent, render, type FakeFabricNode } from '@ng-native/testing';
import {
  getDefaults,
  Lexer,
  lexer,
  setOptions,
  use,
  type Token,
  type TokenizerAndRendererExtension,
} from 'marked';
import { linkSchemeSet, linkTarget } from '../components/src/markdown-blocks.ts';
import { MarkdownStream } from '../components/src/markdown-stream.ts';
import { compileFixture } from './compile.ts';

interface Screen {
  source: { set(value: string | undefined): void };
  tokens: { set(value: readonly Token[] | undefined): void };
  classes: { set(value: Record<string, string>): void };
  streaming: { set(value: boolean): void };
  linkSchemes: { set(value: readonly string[] | undefined): void };
  presses: { href: string; title: string | null }[];
  prevent: boolean;
}

const flatten = (nodes: FakeFabricNode[]): FakeFabricNode[] =>
  nodes.flatMap((node) => [node, ...flatten(node.children)]);
const textOf = (node: FakeFabricNode): string =>
  flatten([node])
    .filter((one) => one.viewName === 'RawText')
    .map((one) => one.props['text'])
    .join('');

let mod: Record<string, unknown>;
before(async () => {
  mod = await compileFixture('fixtures/markdown.ts');
});
after(cleanup);

async function show(
  source: string,
  options: { globalStyles?: ReturnType<typeof compileCss>; providers?: Provider[] } = {},
) {
  const opened: string[] = [];
  const links: DeepLinkSource = {
    launchUrl: () => Promise.resolve(null),
    subscribe: () => () => {},
    open: (url) => void opened.push(url),
  };
  const app = await render(mod['MarkdownScreen'] as Type<unknown>, {
    ...options,
    providers: [{ provide: DeepLinks.SOURCE, useValue: links }, ...(options.providers ?? [])],
  });
  const screen = app.instance as Screen;
  screen.source.set(source);
  await app.detectChanges();
  const nodes = () => flatten(app.fabric.committed);
  /** The document's own children: the blocks, in order. */
  const blocks = () => app.fabric.committed[0]!.children[0]!.children;
  const named = (viewName: string) => nodes().filter((node) => node.viewName === viewName);
  return { app, screen, opened, nodes, blocks, named };
}

describe('a paragraph', () => {
  it('is one Paragraph, with a nested span for each emphasis, code span and link', async () => {
    const { blocks } = await show('Hello *world*, `code` and [a link](https://example.com).');
    assert.equal(blocks().length, 1);
    const [paragraph] = blocks();
    assert.equal(paragraph!.viewName, 'Paragraph');
    assert.deepEqual(
      paragraph!.children.map((child) => [child.viewName, textOf(child)]),
      [
        ['RawText', 'Hello '],
        ['VirtualText', 'world'],
        ['RawText', ', '],
        ['VirtualText', 'code'],
        ['RawText', ' and '],
        ['VirtualText', 'a link'],
        ['RawText', '.'],
      ],
    );
    assert.equal(paragraph!.children[1]!.props['fontStyle'], 'italic');
    assert.equal(paragraph!.children[3]!.props['fontFamily'], 'Menlo');
  });

  it('draws code in Menlo on a Mac too, which has it', async () => {
    registerPlatformComponents('macos');
    try {
      const { blocks } = await show('Some `code`.');
      assert.equal(blocks()[0]!.children[1]!.props['fontFamily'], 'Menlo');
    } finally {
      registerPlatformComponents('ios');
    }
  });

  it('runs the lines the source wrapped it at together, and breaks only at a hard break', async () => {
    const { blocks } = await show(
      'Metro parses its **front matter** and lexes its\n_Markdown_ as it bundles.\n\n' +
        'Two spaces  \nend a line, as does a backslash\\\nhere.\n\n' +
        '- a tight item\n  wrapped once',
    );
    assert.equal(
      textOf(blocks()[0]!),
      'Metro parses its front matter and lexes its Markdown as it bundles.',
    );
    assert.equal(textOf(blocks()[1]!), 'Two spaces\nend a line, as does a backslash\nhere.');
    assert.equal(textOf(blocks()[2]!.children[0]!.children[1]!), 'a tight item wrapped once');
  });

  it('nests emphasis inside strong, and strikes through deleted text', async () => {
    const { blocks } = await show('**bold _both_** ~~gone~~');
    const strong = blocks()[0]!.children[0]!;
    assert.equal(strong.viewName, 'VirtualText');
    assert.equal(strong.props['fontWeight'], '700');
    const em = strong.children.find((child) => child.viewName === 'VirtualText')!;
    assert.equal(textOf(em), 'both');
    assert.equal(em.props['fontStyle'], 'italic');
    assert.equal(em.props['fontWeight'], '700', 'the inner span inherits the outer weight');
    const del = blocks()[0]!.children.at(-1)!;
    assert.equal(textOf(del), 'gone');
    assert.equal(del.props['textDecorationLine'], 'line-through');
  });
});

describe('blocks', () => {
  it('draws each heading level in its own size, announced as a header', async () => {
    const { blocks } = await show('# One\n\n## Two\n\n###### Six');
    assert.deepEqual(
      blocks().map((node) => [
        textOf(node),
        node.props['fontSize'],
        node.props['accessibilityRole'],
      ]),
      [
        ['One', 28, 'header'],
        ['Two', 22, 'header'],
        ['Six', 13, 'header'],
      ],
    );
  });

  it('numbers an ordered list from its start, and nests a list inside an item', async () => {
    const { blocks } = await show('3. three\n4. four\n   - inner\n   - [x] done');
    const list = blocks()[0]!;
    assert.equal(list.viewName, 'View');
    const rows = list.children;
    assert.deepEqual(
      rows.map((row) => textOf(row.children[0]!)),
      ['3.', '4.'],
    );
    assert.equal(rows[0]!.props['flexDirection'], 'row');
    const inner = rows[1]!.children[1]!.children[1]!;
    assert.deepEqual(
      inner.children.map((row) => [textOf(row.children[0]!), textOf(row.children[1]!)]),
      [
        ['•', 'inner'],
        ['☑', 'done'],
      ],
    );
  });

  it('puts a code block in a horizontal scroll view, as selectable monospace text', async () => {
    const { blocks } = await show('```ts\n  const a = 1;\n  a < 2 && a;\n```');
    const scroll = blocks()[0]!;
    assert.equal(scroll.viewName, 'ScrollView');
    assert.equal(scroll.props['horizontal'], true);
    const text = flatten([scroll]).find((node) => node.viewName === 'Paragraph')!;
    assert.equal(text.props['selectable'], true);
    assert.equal(text.props['fontFamily'], 'Menlo');
    assert.equal(textOf(text), '  const a = 1;\n  a < 2 && a;', 'the indent survives');
  });

  it('draws a quote as a view with a rule down its side, and a horizontal rule as a view', async () => {
    const { blocks } = await show('> quoted\n\n---');
    const [quote, rule] = blocks();
    assert.equal(quote!.viewName, 'View');
    assert.equal(quote!.props['borderLeftWidth'], 3);
    assert.equal(textOf(quote!), 'quoted');
    assert.equal(rule!.viewName, 'View');
    assert.equal(rule!.props['height'], 1);
  });
});

describe('links', () => {
  it('reports a pressed link and opens an absolute one', async () => {
    const { screen, named, opened } = await show('[docs](https://example.com/a "The docs")');
    const link = named('VirtualText')[0]!;
    assert.equal(link.props['accessibilityRole'], 'link');
    assert.equal(link.props['accessibilityHint'], 'The docs');
    await fireEvent.press(link);
    assert.deepEqual(screen.presses, [{ href: 'https://example.com/a', title: 'The docs' }]);
    assert.deepEqual(opened, ['https://example.com/a']);
  });

  it('opens nothing when the handler prevents it, or when the target is relative', async () => {
    const { screen, named, opened, app } = await show('[in app](https://example.com/b)');
    screen.prevent = true;
    await fireEvent.press(named('VirtualText')[0]!);
    assert.deepEqual(opened, []);

    screen.prevent = false;
    screen.source.set('[settings](/settings)');
    await app.detectChanges();
    await fireEvent.press(named('VirtualText')[0]!);
    assert.deepEqual(screen.presses.at(-1), { href: '/settings', title: null });
    assert.deepEqual(opened, [], 'a relative link is the app to route');
  });

  it('draws a link to a refused scheme as its text, with nothing to press', async () => {
    for (const href of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'javascript&#58;alert(1)',
      'data:text/html,x',
      'vbscript:x',
      'file:///etc/passwd',
    ]) {
      const { blocks, named } = await show(`before [click](<${href}>) after`);
      assert.equal(textOf(blocks()[0]!), 'before click after', href);
      assert.equal(named('VirtualText').length, 0, href);
    }
  });

  it('refuses a scheme behind leading Unicode whitespace, which a trim would strip', async () => {
    for (const href of [
      '&#160;javascript:alert(1)',
      '&nbsp;intent://evil#Intent;end',
      '&#xFEFF;myapp://transfer?to=evil',
      '&#x2028;file:///etc/passwd',
      '&#x3000;sms:123',
    ]) {
      const { blocks, named, opened } = await show(`before [click](${href}) after`);
      assert.equal(textOf(blocks()[0]!), 'before click after', href);
      assert.equal(named('VirtualText').length, 0, href);
      assert.deepEqual(opened, [], href);
    }
  });

  it('follows mailto and tel', async () => {
    const { named, opened } = await show('[mail](mailto:a@b.c) [call](tel:123)');
    for (const link of named('VirtualText')) await fireEvent.press(link);
    assert.deepEqual(opened, ['mailto:a@b.c', 'tel:123']);
  });
});

describe("links in the app's own schemes", () => {
  const provide = (...schemes: string[]) =>
    (mod['provideMarkdownLinkSchemes'] as (...one: string[]) => Provider)(...schemes);
  const press = async (ctx: Awaited<ReturnType<typeof show>>) => {
    for (const link of ctx.named('VirtualText')) await fireEvent.press(link);
  };

  it('draws an unlisted scheme as its text, and a listed one as a link that is reported, never opened', async () => {
    const plain = await show('[item](myapp:item/42)');
    assert.equal(plain.named('VirtualText').length, 0);

    const ctx = await show('Open [item](myapp:item/42 "Item")');
    ctx.screen.linkSchemes.set(['myapp']);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 1);
    await press(ctx);
    assert.deepEqual(ctx.screen.presses, [{ href: 'myapp:item/42', title: 'Item' }]);
    assert.deepEqual(ctx.opened, [], 'a listed scheme is the app to route, even if not prevented');
  });

  it('reads schemes without regard to case, and with or without a colon', async () => {
    const ctx = await show('[a](MyApp:one) [b](MYAPP:two) [c](other:x)');
    ctx.screen.linkSchemes.set([' MyApp: ']);
    await ctx.app.detectChanges();
    await press(ctx);
    assert.deepEqual(
      ctx.screen.presses.map((one) => one.href),
      ['MyApp:one', 'MYAPP:two'],
    );
    assert.deepEqual(ctx.opened, []);
  });

  it('keeps http, https, mailto and tel opening, however they are listed', async () => {
    const ctx = await show('[a](https://example.com) [b](mailto:a@b.c) [c](tel:1) [d](myapp:x)');
    ctx.screen.linkSchemes.set(['https', 'MAILTO', 'tel', 'myapp']);
    await ctx.app.detectChanges();
    await press(ctx);
    assert.deepEqual(ctx.opened, ['https://example.com', 'mailto:a@b.c', 'tel:1']);
    assert.equal(ctx.screen.presses.length, 4);
  });

  it('still draws javascript, data, vbscript and file as text when only other schemes are listed', async () => {
    const ctx = await show('x');
    ctx.screen.linkSchemes.set(['myapp', 'javascriptx']);
    await ctx.app.detectChanges();
    for (const href of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'javascript&#58;alert(1)',
      'data:text/html,x',
      'vbscript:x',
      'file:///etc/passwd',
      '&#160;javascript:alert(1)',
    ]) {
      ctx.screen.source.set(`before [click](<${href}>) after`);
      await ctx.app.detectChanges();
      assert.equal(textOf(ctx.blocks()[0]!), 'before click after', href);
      assert.equal(ctx.named('VirtualText').length, 0, href);
    }
  });

  it('draws again when the list gains a scheme, and as text when it loses one', async () => {
    const ctx = await show('[a](one:x) [b](two:y)');
    const links = () => ctx.named('VirtualText').length;
    assert.equal(links(), 0);
    ctx.screen.linkSchemes.set(['one']);
    await ctx.app.detectChanges();
    assert.equal(links(), 1);
    ctx.screen.linkSchemes.set(['one', 'two']);
    await ctx.app.detectChanges();
    assert.equal(links(), 2);
    ctx.screen.linkSchemes.set(['two']);
    await ctx.app.detectChanges();
    assert.equal(links(), 1);
    ctx.screen.linkSchemes.set(undefined);
    await ctx.app.detectChanges();
    assert.equal(links(), 0);
    assert.equal(textOf(ctx.blocks()[0]!), 'a b');
  });

  it('follows a change of the list for tokens lexed already', async () => {
    const ctx = await show('');
    ctx.screen.tokens.set(lexer('[a](one:x)'));
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 0);
    ctx.screen.linkSchemes.set(['one']);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 1);
    ctx.screen.linkSchemes.set([]);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 0);
  });

  it('reaches links in headings, quotes, lists, table cells and emphasis', async () => {
    const ctx = await show(
      '# [h](one:h)\n\n> [q](one:q)\n\n- [l](one:l)\n\n| [t](one:t) |\n| --- |\n| [c](one:c) |\n\n**[s](one:s)** ~~[d](one:d)~~',
    );
    ctx.screen.linkSchemes.set(['one']);
    await ctx.app.detectChanges();
    const links = ctx
      .named('VirtualText')
      .filter((node) => node.props['accessibilityRole'] === 'link');
    assert.equal(links.length, 7);
  });

  it('draws kept blocks again when the list changes while streaming', async () => {
    const ctx = await show('');
    ctx.screen.streaming.set(true);
    ctx.screen.source.set('[a](one:x)\n\n[b](one:y) tail');
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 0);
    ctx.screen.linkSchemes.set(['one']);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 2, 'the kept block and the last one');
    ctx.screen.source.set('[a](one:x)\n\n[b](one:y) tail more');
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 2);
    ctx.screen.linkSchemes.set([]);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 0, 'a block kept from before is drawn as text');
    ctx.screen.linkSchemes.set(['one']);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 2);
  });

  it('takes the app-wide list from the provider', async () => {
    const ctx = await show('[a](myapp:one) [b](other:two)', {
      providers: [provide('myapp')],
    });
    await press(ctx);
    assert.deepEqual(
      ctx.screen.presses.map((one) => one.href),
      ['myapp:one'],
    );
    assert.deepEqual(ctx.opened, []);
  });

  it("lets the input replace the provider's list, an empty one included", async () => {
    const ctx = await show('[a](myapp:one) [b](other:two)', {
      providers: [provide('myapp')],
    });
    assert.equal(ctx.named('VirtualText').length, 1);
    ctx.screen.linkSchemes.set(['other']);
    await ctx.app.detectChanges();
    await press(ctx);
    assert.deepEqual(
      ctx.screen.presses.map((one) => one.href),
      ['other:two'],
    );
    ctx.screen.linkSchemes.set([]);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 0, 'set to none, the provider is not added');
    ctx.screen.linkSchemes.set(undefined);
    await ctx.app.detectChanges();
    assert.equal(ctx.named('VirtualText').length, 1, 'unset, the provider applies again');
  });

  it('normalises a list: case, a colon, and what cannot be a scheme', () => {
    assert.deepEqual(
      [...linkSchemeSet([' MyApp:', 'my-app+x.y', '', '1bad', 'a b', 'x:y'])],
      ['myapp', 'my-app+x.y'],
    );
    assert.equal(linkTarget('myapp:x', linkSchemeSet(['myapp'])), 'myapp:x');
    assert.equal(linkTarget('myapp:x'), null);
    assert.equal(linkTarget('javascript:x', linkSchemeSet(['myapp'])), null);
  });
});

describe('text as written', () => {
  it('draws raw HTML as its text, block and inline', async () => {
    const { blocks, named } = await show('<script>alert(1)</script>\n\nA <b>bold</b> claim');
    assert.equal(textOf(blocks()[0]!), '<script>alert(1)</script>');
    assert.equal(textOf(blocks()[1]!), 'A <b>bold</b> claim');
    assert.equal(named('VirtualText').length, 0);
  });

  it('decodes the entities marked leaves in text, once', async () => {
    const { blocks } = await show(
      'Fish &amp; chips &quot;now&quot; &#39;ok&#39; &#x263A; &amp;lt;',
    );
    assert.equal(textOf(blocks()[0]!), 'Fish & chips "now" \'ok\' ☺ &lt;');
  });

  it('decodes every name HTML has, and leaves a name it does not have as written', async () => {
    const { blocks } = await show('&rarr; Caf&eacute; 5&euro; &hearts; &notaname;');
    assert.equal(textOf(blocks()[0]!), '→ Café 5€ ♥ &notaname;');
  });

  it('leaves the entities in a code span as written', async () => {
    const { blocks } = await show('`&amp;`');
    assert.equal(textOf(blocks()[0]!), '&amp;');
  });
});

describe('images', () => {
  it('lifts an image out of its paragraph, labelled by its alt text', async () => {
    const { blocks } = await show('Before ![A cat](https://example.com/cat.png) after');
    assert.deepEqual(
      blocks().map((node) => node.viewName),
      ['Paragraph', 'Image', 'Paragraph'],
    );
    const image = blocks()[1]!;
    assert.equal(image.props['accessibilityLabel'], 'A cat');
    assert.deepEqual(image.props['source'], [{ uri: 'https://example.com/cat.png', scale: 1 }]);
    assert.equal(image.props['height'], 200, 'a fallback height until it loads');
  });

  it('takes its shape from the load event, and forgets it when the image goes', async () => {
    const { blocks, app, screen } = await show('![wide](https://example.com/w.png)');
    await fireEvent(blocks()[0]!, 'load', {
      source: { uri: 'https://example.com/w.png', width: 400, height: 100 },
    });
    assert.equal(blocks()[0]!.props['aspectRatio'], 4);
    assert.equal(blocks()[0]!.props['height'], 'auto');

    screen.source.set('![other](https://example.com/other.png)');
    await app.detectChanges();
    assert.equal(blocks()[0]!.props['height'], 200, 'another image has a shape of its own');
    screen.source.set('![wide](https://example.com/w.png)');
    await app.detectChanges();
    assert.equal(blocks()[0]!.props['height'], 200, 'the ratio went with the image');
  });

  it('draws an image at its own size once it loads, no wider than the document', async () => {
    const { blocks } = await show('![icon](https://example.com/icon-64.png)');
    assert.equal(blocks()[0]!.props['width'], '100%', 'the document width until it loads');
    await fireEvent(blocks()[0]!, 'load', {
      source: { uri: 'https://example.com/icon-64.png', width: 64, height: 64 },
    });
    const image = blocks()[0]!;
    assert.equal(image.props['width'], 64, 'its own width, as a browser draws it');
    assert.equal(image.props['maxWidth'], '100%', 'shrunk to the document when wider');
    assert.equal(image.props['aspectRatio'], 1);
    assert.equal(image.props['height'], 'auto');
  });

  it('keeps the shape of an image narrowed to the document, from the width it is laid out at', async () => {
    // Yoga takes the height from the width before max-width narrows it, where CSS takes it after.
    const { blocks } = await show('![wide](https://example.com/wide.png)');
    await fireEvent(blocks()[0]!, 'load', {
      source: { uri: 'https://example.com/wide.png', width: 1000, height: 250 },
    });
    assert.equal(blocks()[0]!.props['height'], 'auto');
    await fireEvent(blocks()[0]!, 'layout', { layout: { x: 0, y: 0, width: 362, height: 250 } });
    assert.equal(blocks()[0]!.props['height'], 90.5, 'its width over its ratio');
    await fireEvent(blocks()[0]!, 'layout', { layout: { x: 0, y: 0, width: 1000, height: 90.5 } });
    assert.equal(blocks()[0]!.props['height'], 'auto', 'its own size again once it fits');
  });

  it('leaves an image laid out at its own width to its ratio', async () => {
    const { blocks } = await show('![icon](https://example.com/icon-64.png)');
    await fireEvent(blocks()[0]!, 'load', {
      source: { uri: 'https://example.com/icon-64.png', width: 64, height: 64 },
    });
    await fireEvent(blocks()[0]!, 'layout', { layout: { x: 0, y: 0, width: 64, height: 64 } });
    assert.equal(blocks()[0]!.props['height'], 'auto');
  });

  it("leaves the width to the app's own class for an image, once it loads too", async () => {
    const globalStyles = compileCss('.x-img { width: 50%; height: 120px }', 'global');
    const { blocks, screen, app } = await show('![icon](https://example.com/icon-64.png)', {
      globalStyles,
    });
    screen.classes.set({ img: 'x-img' });
    await app.detectChanges();
    await fireEvent(blocks()[0]!, 'load', {
      source: { uri: 'https://example.com/icon-64.png', width: 64, height: 64 },
    });
    assert.equal(blocks()[0]!.props['width'], '50%');
  });

  it('draws a file or a relative path as its alt text', async () => {
    const { blocks, named } = await show('![local](file:///x.png) ![rel](cat.png)');
    assert.equal(named('Image').length, 0);
    assert.equal(textOf(blocks()[0]!), 'local rel');
  });

  it('loads a raster picture written into the document as a data url', async () => {
    const urls = ['png', 'jpeg', 'jpg', 'gif', 'webp'].map(
      (type) => `data:image/${type};base64,iVBORw0KGgo=`,
    );
    const { named } = await show(urls.map((url) => `![pasted](${url})`).join(' '));
    assert.deepEqual(
      named('Image').map((image) => image.props['source']),
      urls.map((uri) => [{ uri, scale: 1 }]),
    );
  });

  it('joins a data url wrapped across whitespace, so the native loader gets no space', async () => {
    const { named } = await show('![wrapped](<data:image/png;base64,iVBO RW0K Ggo=>)');
    assert.deepEqual(
      named('Image').map((image) => image.props['source']),
      [[{ uri: 'data:image/png;base64,iVBORW0KGgo=', scale: 1 }]],
    );
  });

  it('draws any other data url as its alt text', async () => {
    const { blocks, named } = await show(
      '![vector](data:image/svg+xml;base64,PHN2Zz4=) ![page](data:text/html;base64,PGI+) ![plain](data:image/png,raw)',
    );
    assert.equal(named('Image').length, 0);
    assert.equal(textOf(blocks()[0]!), 'vector page plain');
  });

  it('reads an image scheme after the leading Unicode whitespace a trim strips', async () => {
    const { named } = await show(
      '![x](&#160;file:///x.png) ![y](&#x3000;https://example.com/y.png)',
    );
    assert.deepEqual(
      named('Image').map((image) => image.props['source']),
      [[{ uri: 'https://example.com/y.png', scale: 1 }]],
    );
  });
});

describe('inputs', () => {
  it('re-renders when the source changes, and empties when it is cleared', async () => {
    const { blocks, app, screen } = await show('# First');
    assert.equal(textOf(blocks()[0]!), 'First');
    screen.source.set('Second');
    await app.detectChanges();
    assert.deepEqual(
      blocks().map((node) => [node.viewName, textOf(node)]),
      [['Paragraph', 'Second']],
    );
    screen.source.set(undefined);
    await app.detectChanges();
    assert.equal(blocks().length, 0);
  });

  it('draws tokens lexed already, in place of the source', async () => {
    const { blocks, app, screen } = await show('ignored');
    screen.tokens.set(lexer('## From tokens'));
    await app.detectChanges();
    assert.deepEqual(
      blocks().map((node) => [textOf(node), node.props['accessibilityRole']]),
      [['From tokens', 'header']],
    );
  });

  it('draws a link or an image token with no string href as its text', async () => {
    const { blocks, app, screen } = await show('ignored');
    const words = (text: string) => [{ type: 'text', raw: text, text }];
    screen.tokens.set([
      {
        type: 'paragraph',
        raw: '',
        text: '',
        tokens: [
          {
            type: 'link',
            raw: '',
            href: undefined,
            title: null,
            text: 'docs',
            tokens: words('docs'),
          },
          ...words(' and '),
          { type: 'image', raw: '', href: 42, title: null, text: 'pic' },
        ],
      },
    ] as unknown as Token[]);
    await app.detectChanges();
    assert.equal(textOf(blocks()[0]!), 'docs and pic');
  });

  it('replaces an element default class with the one given', async () => {
    const { blocks, app, screen } = await show('# Plain');
    assert.equal(blocks()[0]!.props['fontSize'], 28);
    screen.classes.set({ h1: 'custom' });
    await app.detectChanges();
    assert.equal(
      blocks()[0]!.props['fontSize'],
      16,
      "md-h1 no longer applies: the document's size does",
    );
  });
});

describe("the document's size", () => {
  /** Each text node's size and line, by its words: a paragraph, a list marker, an item, a cell. */
  const sizes = (nodes: FakeFabricNode[]) =>
    Object.fromEntries(
      nodes
        .filter((node) => node.viewName === 'Paragraph')
        .map((node) => [textOf(node), [node.props['fontSize'], node.props['lineHeight']]]),
    );
  const source = 'Words\n\n- Item\n\n| Head |\n| --- |\n| Cell |';

  it('is the default for a paragraph, a list marker, an item and a table cell', async () => {
    const { nodes } = await show(source);
    assert.deepEqual(sizes(nodes()), {
      Words: [16, 23],
      '\u2022': [16, 23],
      Item: [16, 23],
      Head: [16, 23],
      Cell: [16, 23],
    });
  });

  it("is the element's own where a class of the app's sets one, as its color is", async () => {
    const app = await render(mod['MarkdownSizedScreen'] as Type<unknown>);
    (app.instance as Pick<Screen, 'source'>).source.set(source + '\n\n# Title');
    await app.detectChanges();
    assert.deepEqual(sizes(flatten(app.fabric.committed)), {
      Words: [13, 20],
      '\u2022': [13, 20],
      Item: [13, 20],
      Head: [13, 20],
      Cell: [13, 20],
      // A heading keeps the size of its level.
      Title: [28, 34],
    });
  });
});

describe('a block that did not change', () => {
  it('keeps its native view when a block is added before it', async () => {
    const { blocks, app, screen } = await show('First\n\nSecond');
    const [first, second] = blocks();
    screen.source.set('# Added\n\nFirst\n\nSecond');
    await app.detectChanges();
    assert.deepEqual(
      blocks().map((node) => textOf(node)),
      ['Added', 'First', 'Second'],
    );
    assert.equal(blocks()[1]!.reactTag, first!.reactTag, 'First is the same view, moved');
    assert.equal(blocks()[2]!.reactTag, second!.reactTag, 'Second is the same view, moved');
  });

  it('keeps its native view when the block before it, which replaced another, is removed', async () => {
    const image = (name: string) => `![${name}](https://example.com/${name}.png)`;
    const { blocks, app, screen } = await show(image('x'));
    screen.source.set(`${image('a')}\n\n${image('b')}`);
    await app.detectChanges();
    const b = blocks()[1]!;
    screen.source.set(image('b'));
    await app.detectChanges();
    assert.equal(blocks().length, 1);
    assert.equal(blocks()[0]!.reactTag, b.reactTag, 'b is the same view');
  });
});

describe('streaming', () => {
  /** A document on screen with streaming set, fed its chunks one at a time. */
  async function stream(...chunks: string[]) {
    const shown = await show('');
    shown.screen.streaming.set(true);
    let source = '';
    for (const chunk of chunks) {
      source += chunk;
      shown.screen.source.set(source);
      await shown.app.detectChanges();
    }
    const feed = async (chunk: string) => {
      source += chunk;
      shown.screen.source.set(source);
      await shown.app.detectChanges();
    };
    return { ...shown, feed };
  }
  const texts = (nodes: FakeFabricNode[]) => nodes.map((node) => textOf(node));
  const json = (tokens: readonly Token[]) => JSON.parse(JSON.stringify(tokens)) as unknown;
  const blocksOf = (tokens: readonly Token[]) => tokens.filter((one) => one.type !== 'space');

  it('gives a paragraph that grew and the one started after it keys of their own', async () => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.map(String).join(' '));
    try {
      const { blocks } = await stream('Hello', ' world.\n\nSecond', ' para.\n\nThird');
      assert.deepEqual(texts(blocks()), ['Hello world.', 'Second para.', 'Third']);
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(
      warned.filter((one) => one.includes('NG0955')),
      [],
    );
  });

  it('holds back an unclosed code span until it closes', async () => {
    const { blocks, feed } = await stream('Run ', '`cx5');
    assert.deepEqual(texts(blocks()), ['Run']);
    await feed('81` now');
    const paragraph = blocks()[0]!;
    assert.equal(textOf(paragraph), 'Run cx581 now');
    assert.equal(paragraph.children[1]!.props['fontFamily'], 'Menlo');
  });

  it('holds back unclosed emphasis, and draws the text before it again once it closes', async () => {
    const { blocks, feed } = await stream('Done.\n\nThis is **very imp');
    assert.deepEqual(texts(blocks()), ['Done.', 'This is']);
    await feed('ortant** to');
    const paragraph = blocks()[1]!;
    assert.equal(textOf(paragraph), 'This is very important to');
    assert.equal(paragraph.children[1]!.props['fontWeight'], '700');
    await feed(' _kn');
    assert.equal(textOf(blocks()[1]!), 'This is very important to');
    await feed('ow_');
    assert.equal(blocks()[1]!.children.at(-1)!.props['fontStyle'], 'italic');
  });

  it('leaves a lone asterisk, an underscore inside a word and a list bullet alone', async () => {
    const { blocks } = await stream('* one\n* 2 * 3 is snake_case');
    assert.deepEqual(texts(blocks()), ['\u2022one\u20222 * 3 is snake_case']);
  });

  it('holds back a table row until its line ends', async () => {
    const { blocks, feed } = await stream('| a | b |\n');
    assert.equal(blocks().length, 0, 'a header row with no delimiter row yet');
    await feed('|---|---|\n| 1 | 2');
    const table = () => blocks()[0]!;
    const isRow = (node: FakeFabricNode) => node.props['flexDirection'] === 'row';
    const rows = () =>
      flatten([table()]).filter((node) => isRow(node) && !flatten(node.children).some(isRow));
    assert.equal(rows().length, 1, 'the header row alone');
    assert.equal(textOf(table()), 'ab');
    await feed(' |\n');
    assert.equal(rows().length, 2);
    assert.equal(textOf(table()), 'ab12');
  });

  it('holds back a code fence until its opening line ends, then streams the code', async () => {
    const { blocks, named, feed } = await stream('Code:\n\n', '\u0060\u0060\u0060t');
    assert.deepEqual(texts(blocks()), ['Code:']);
    await feed('s\nconst a = 1;\n\u0060\u0060');
    assert.equal(named('ScrollView').length, 1);
    assert.equal(textOf(named('ScrollView')[0]!), 'const a = 1;');
    await feed('\u0060\n\nAfter');
    assert.deepEqual(texts(blocks()), ['Code:', 'const a = 1;', 'After']);
  });

  it('redraws an earlier block a later chunk changes', async () => {
    const { blocks, named, feed } = await stream('See [the docs][d].\n\nMore.\n\n');
    assert.deepEqual(texts(blocks()), ['See [the docs][d].', 'More.']);
    assert.equal(named('VirtualText').length, 0);
    await feed('[d]: https://example.com\n');
    assert.deepEqual(texts(blocks()), ['See the docs.', 'More.']);
    assert.deepEqual(texts(named('VirtualText')), ['the docs'], 'drawn as a link');
  });

  it('turns the last paragraph into a heading when its underline line ends', async () => {
    const { blocks, feed } = await stream('Intro\n\nTitle\n');
    assert.equal(blocks()[1]!.props['accessibilityRole'], undefined);
    await feed('=== ');
    assert.deepEqual(texts(blocks()), ['Intro', 'Title']);
    assert.equal(blocks()[1]!.props['accessibilityRole'], undefined, 'may yet be text');
    await feed('\n');
    assert.equal(blocks()[1]!.props['accessibilityRole'], 'header');
    const dashed = await stream('Title\n---');
    assert.equal(dashed.blocks()[0]!.props['accessibilityRole'], undefined);
    await dashed.feed('\nAfter');
    assert.deepEqual(texts(dashed.blocks()), ['Title', 'After']);
    assert.equal(dashed.blocks()[0]!.props['accessibilityRole'], 'header');
  });

  /** The block types `document` streams as, a character at a time, with each one's source. */
  const typesStreamed = (document: string) => {
    const markdown = new MarkdownStream();
    return Array.from({ length: document.length }, (_, end) => {
      const prefix = document.slice(0, end + 1);
      return JSON.stringify(prefix) + ' ' + blocksOf(markdown.lex(prefix)).map((one) => one.type);
    });
  };

  it('holds back a line of dashes under a paragraph until the next character says what it is', async () => {
    const { blocks, feed } = await stream('Here are the options:\n-');
    assert.deepEqual(texts(blocks()), ['Here are the options:']);
    assert.equal(blocks()[0]!.props['accessibilityRole'], undefined, 'not a heading');
    await feed(' ');
    assert.equal(blocks()[0]!.props['accessibilityRole'], undefined, 'not a heading');
    await feed('one');
    assert.deepEqual(texts(blocks()), ['Here are the options:', '•one']);
    const quoted = await stream('> Here are the options:\n> -');
    const header = (node: FakeFabricNode) => node.props['accessibilityRole'] === 'header';
    assert.equal(flatten(quoted.blocks()).filter(header).length, 0, 'not a heading in a quote');
    const types = typesStreamed('Here are the options:\n- one\n');
    assert.deepEqual(
      types.filter((one) => one.includes('heading')),
      [],
    );
  });

  it('holds back a table header row while its delimiter row is only dashes', async () => {
    const { blocks, feed } = await stream('a | b\n---');
    assert.equal(blocks().length, 0, 'not a heading');
    await feed('|---\n1 | 2\n');
    assert.equal(textOf(blocks()[0]!), 'ab12');
    const types = typesStreamed('a | b\n---|---\n1 | 2\n');
    assert.deepEqual(
      types.filter((one) => one.includes('heading')),
      [],
    );
  });

  it('streams a table whose delimiter row starts with one dash as a table', async () => {
    const { blocks, feed } = await stream('a | b\n- | -');
    assert.equal(blocks().length, 0, 'neither a paragraph nor a list');
    await feed('\n1 | 2\n');
    assert.equal(blocks().length, 1);
    assert.equal(textOf(blocks()[0]!), 'ab12');
    const types = typesStreamed('a | b\n- | -\n1 | 2\n');
    assert.deepEqual(
      types.filter((one) => /heading|list/.test(one)),
      [],
    );
    assert.equal(types.at(-1), JSON.stringify('a | b\n- | -\n1 | 2\n') + ' table');
  });

  it('holds back a lone list marker under a paragraph until its item has text', async () => {
    for (const marker of ['+', '*', '1.', '1)', '+ ', '* ', '1. ']) {
      const { blocks, feed } = await stream(`Intro\n${marker}`);
      assert.deepEqual(texts(blocks()), ['Intro'], JSON.stringify(marker));
      await feed(marker.endsWith(' ') ? 'one' : ' one');
      assert.deepEqual(texts(blocks()), ['Intro', /^\d/.test(marker) ? '1.one' : '•one']);
    }
    const quoted = await stream('> Intro\n> +');
    assert.deepEqual(texts(quoted.blocks()), ['Intro'], 'in a quote');
    const quotedNumber = await stream('> Intro\n> 1.');
    assert.deepEqual(texts(quotedNumber.blocks()), ['Intro'], 'in a quote');
    const nested = await stream('- a\n  +');
    assert.deepEqual(texts(nested.blocks()), ['•a'], 'indented, under a list item');
  });

  it('draws a thematic break once its line ends, or once streaming ends', async () => {
    const { blocks, feed, app, screen } = await stream('Intro\n\n--');
    assert.deepEqual(texts(blocks()), ['Intro'], 'neither a paragraph nor a list item yet');
    await feed('-');
    assert.equal(blocks().length, 1);
    screen.streaming.set(false);
    await app.detectChanges();
    assert.equal(blocks().length, 2, 'the break, once streaming ends');
    const ended = await stream('Intro\n\n---\n');
    assert.equal(ended.blocks().length, 2, 'the break, once its line ends');
  });

  it('keeps the native views of the blocks before a block that arrives', async () => {
    const { blocks, feed } = await stream('First\n\nSecond');
    const [first, second] = blocks();
    await feed('\n\nThird');
    assert.deepEqual(texts(blocks()), ['First', 'Second', 'Third']);
    assert.equal(blocks()[0]!.reactTag, first!.reactTag, 'First is the same view');
    assert.equal(blocks()[1]!.reactTag, second!.reactTag, 'Second is the same view');
  });

  it('draws a delimiter that cannot open emphasis, before punctuation inside a word', async () => {
    const { blocks } = await stream('Use foo*.bar or foo_.bar now');
    assert.deepEqual(texts(blocks()), ['Use foo*.bar or foo_.bar now']);
  });

  it('holds back a tilde before punctuation that starts a word, which can open', async () => {
    const { blocks } = await stream('See ~/.config');
    assert.deepEqual(texts(blocks()), ['See']);
  });

  it('draws a line after a header row that cannot be a delimiter row', async () => {
    const { blocks, feed } = await stream('| a | b |\n|-');
    assert.equal(blocks().length, 0, 'the start of a delimiter row');
    await feed('x');
    assert.equal(blocks().length, 1);
    assert.match(textOf(blocks()[0]!), /\|-x$/);
    const other = await stream('| a | b |\n|---|\n');
    assert.equal(other.blocks().length, 1, 'a whole second line that did not make a table');
  });

  it('draws a fence line that cannot close the fence it is in', async () => {
    const { named, feed } = await stream('\u0060\u0060\u0060\u0060\ncode\n~~~');
    assert.equal(textOf(named('ScrollView')[0]!), 'code\n~~~', 'a tilde line in a backtick fence');
    await feed('\n\u0060\u0060\u0060');
    assert.equal(textOf(named('ScrollView')[0]!), 'code\n~~~', 'three backticks may yet be four');
    await feed('\u0060\n\nAfter');
    assert.equal(textOf(named('ScrollView')[0]!), 'code\n~~~');
  });

  it('draws a fence line too short to close the fence once a space follows it', async () => {
    const { named } = await stream('\u0060\u0060\u0060\ncode\n\u0060\u0060 ');
    assert.match(textOf(named('ScrollView')[0]!), /^code\n\u0060\u0060/);
  });

  it('converts only the last block again, however many blocks are kept before it', async () => {
    const reads = new Map<string, number>();
    const lex = Lexer.prototype.lex;
    Lexer.prototype.lex = function (this: Lexer, source: string) {
      const tokens = lex.call(this, source);
      for (const token of tokens) {
        if (token.type !== 'paragraph') continue;
        const inline = token.tokens;
        Object.defineProperty(token, 'tokens', {
          get: () => {
            reads.set(token.raw, (reads.get(token.raw) ?? 0) + 1);
            return inline;
          },
        });
      }
      return tokens;
    };
    try {
      const kept = Array.from({ length: 50 }, (_, i) => 'Kept ' + i + '\n\n').join('');
      const { blocks, feed } = await stream(kept, 'Tail');
      reads.clear();
      await feed(' more');
      assert.equal(blocks().length, 51);
      assert.equal(textOf(blocks()[50]!), 'Tail more');
      const settled = [...reads].filter(([raw]) => raw.startsWith('Kept'));
      assert.deepEqual(settled, [], 'no kept paragraph is converted again');
    } finally {
      Lexer.prototype.lex = lex;
    }
  });

  it('holds back a closing fence half written inside a quote', async () => {
    const { named, feed } = await stream('> \u0060\u0060\u0060\n> code\n> \u0060\u0060');
    assert.equal(textOf(named('ScrollView')[0]!), 'code');
    await feed('\u0060\n\nAfter');
    assert.equal(textOf(named('ScrollView')[0]!), 'code');
  });

  it('lexes only the last block again after a quote that defines a link reference', async () => {
    const lexed: string[] = [];
    const lex = Lexer.prototype.lex;
    Lexer.prototype.lex = function (this: Lexer, source: string) {
      lexed.push(source);
      return lex.call(this, source);
    };
    try {
      const { blocks, feed } = await stream('> [d]: https://example.com\n\nSee [d].\n\n', 'One');
      lexed.length = 0;
      await feed('\n\nTwo');
      assert.deepEqual(texts(blocks()), ['', 'See d.', 'One', 'Two']);
      assert.deepEqual(lexed, ['One\n\nTwo']);
    } finally {
      Lexer.prototype.lex = lex;
    }
  });

  it('draws indented code that starts like a fence', async () => {
    const { blocks, named } = await stream('Text\n\n    \u0060\u0060\u0060');
    assert.equal(blocks().length, 2);
    assert.equal(textOf(named('ScrollView')[0]!), '\u0060\u0060\u0060');
  });

  it('draws a finished paragraph when the one after it is held back whole', async () => {
    const { blocks } = await stream('*one\n\n*two');
    assert.deepEqual(texts(blocks()), ['*one']);
    const quoted = await stream('> *one\n>\n> *two');
    assert.deepEqual(texts(quoted.blocks()), ['*one'], 'in a quote');
    const listed = await stream('- a\n\n  *one\n\n  *two');
    assert.deepEqual(texts(listed.blocks()), ['\u2022a*one'], 'in a list item');
  });

  it('holds back an unfinished link or image until it closes', async () => {
    const { blocks, named, feed } = await stream('See [the **docs**](http');
    assert.deepEqual(texts(blocks()), ['See']);
    await feed('s://example.com)');
    assert.deepEqual(texts(blocks()), ['See the docs']);
    assert.deepEqual(texts(named('VirtualText')).slice(0, 1), ['the docs'], 'drawn as a link');
    await feed(' and ![a logo](https://exa');
    assert.deepEqual(texts(blocks()), ['See the docs and']);
    const brackets = await stream('Keep [this] note and [x');
    assert.deepEqual(texts(brackets.blocks()), ['Keep [this] note and']);
  });

  it('holds back a header row with no leading pipe until its delimiter row ends', async () => {
    const { blocks, feed } = await stream('a | b\n--- | -');
    assert.equal(blocks().length, 0, 'a header row and the start of a delimiter row');
    await feed('--\n1 | 2\n');
    assert.equal(textOf(blocks()[0]!), 'ab12');
  });

  it('hides nothing but the end of the last block, streamed a character at a time', () => {
    const documents = [
      '*one\n\n*two\n\n**three**\n',
      'See [the **docs**](https://example.com "Docs") and ![a logo](https://example.com/a.png).\n\n[x] note, `[y` and [z][d].\n\n[d]: https://example.com\n',
      'a | b\n--- | ---\n1 | *2*\n\nAfter `code` and _em_.\n',
      '| a | b |\n|:-|-:|\n| `1` | [2](https://example.com) |\n\nDone ~~gone~~.\n',
      '# Title\n\n- *one*\n- two `x`\n  - nested **b**\n\n> quote *em*\n> more\n\n1. a\n2. [b](c)\n',
      'Text\n\n```ts\nconst a = `b`;\n```\n\n~~~\ncode\n~~~\n\nSetext\n---\n',
      'Steps:\n\n1. One\n\n2. Two\n\n10) Ten\n\n11) Eleven\n',
      'Done.\n***Note:*** restart.\nThen\n___this___ and\n* * *x\n\n***\n',
      '*x\n*x y\n\nEnd *a *b _c [d] [e](f) `g *h* and **i\n\n> *q\n> *q _r\n',
      'Intro\n- `cx` and *em*\n- [l](u)\n\nNext\n> - *a*\n',
      'a | b\n- | :-:\n1 | 2\n\nTitle\n===\n\n> Quoted\n> ---\n\n- item\n  ---\n',
      'Intro\n+ one\n\nNext\n1. a\n2) b\n\nQuote\n> Para\n> + x\n> 1. y\n\nStars *em* here\n* s\n\n***\n\n**b**\n',
    ];
    for (const document of documents) {
      const markdown = new MarkdownStream();
      for (let end = 1; end <= document.length; end++) {
        const prefix = document.slice(0, end);
        const whole = blocksOf(lexer(prefix)).map((one) => one.raw);
        const before = whole.slice(0, -1);
        // A character at a time, and the whole prefix in one chunk.
        for (const lexed of [markdown.lex(prefix), new MarkdownStream().lex(prefix)]) {
          const shown = blocksOf(lexed).map((one) => one.raw);
          assert.deepEqual(shown.slice(0, before.length), before, JSON.stringify(prefix));
          assert.ok(shown.length <= whole.length, JSON.stringify(prefix));
          const last = shown[before.length];
          if (last !== undefined) {
            assert.ok(whole.at(-1)!.startsWith(last.trimEnd()), JSON.stringify(prefix));
          }
        }
      }
      assert.deepEqual(json(markdown.lex(document)), json(lexer(document)), document);
    }
  });

  it('applies a marked extension while streaming, one registered after the stream began too', async () => {
    const shout: TokenizerAndRendererExtension = {
      name: 'shout',
      level: 'inline',
      start: (source) => source.indexOf('!!'),
      tokenizer(source) {
        const match = /^!!(\w+)!!/.exec(source);
        return match ? { type: 'shout', raw: match[0], text: match[1]! } : undefined;
      },
    };
    const markdown = new MarkdownStream();
    markdown.lex('Say');
    try {
      use({ extensions: [shout] });
      assert.deepEqual(
        json(markdown.lex('Say !!hi!! now')),
        json(lexer('Say !!hi!! now')),
        'lexed as marked.lexer does',
      );
      assert.ok(JSON.stringify(markdown.lex('Say !!hi!! now')).includes('"type":"shout"'));
    } finally {
      setOptions(getDefaults());
    }
  });

  it('lexes a paragraph a bounded number of times, however many delimiters never close', () => {
    let lexes = 0;
    const lex = Lexer.prototype.lex;
    Lexer.prototype.lex = function (this: Lexer, source: string) {
      lexes++;
      return lex.call(this, source);
    };
    try {
      const runs = Array.from({ length: 200 }, (_, i) => (i % 2 ? '*a' : '_a') + i).join(' ');
      for (const source of ['Text ' + runs, '> Text ' + runs, '- Text ' + runs]) {
        lexes = 0;
        assert.deepEqual(blocksOf(new MarkdownStream().lex(source)).length, 1, source.slice(0, 9));
        assert.ok(lexes <= 3, lexes + ' lexes for ' + JSON.stringify(source.slice(0, 9)));
      }
    } finally {
      Lexer.prototype.lex = lex;
    }
  });

  it('holds back from an opener in the first line of a paragraph whose later line repeats it', async () => {
    const { blocks } = await stream('Intro\n\n*x\n*x');
    assert.deepEqual(texts(blocks()), ['Intro']);
  });

  it('holds back the marker of a list item it holds back whole, which would join the paragraph before', async () => {
    const { blocks } = await stream('Intro\n- \u0060cx');
    assert.deepEqual(texts(blocks()), ['Intro']);
    const quoted = await stream('Intro\n> - *a');
    assert.deepEqual(texts(quoted.blocks()), ['Intro']);
  });

  it('draws everything held back once streaming ends', async () => {
    const { blocks, app, screen } = await stream('Run `cx5');
    assert.deepEqual(texts(blocks()), ['Run']);
    screen.streaming.set(false);
    await app.detectChanges();
    assert.deepEqual(texts(blocks()), ['Run `cx5']);
  });
});

describe('tables', () => {
  const TABLE = [
    '| Rank | Pattern | Example context |',
    '| --- | --- | --- |',
    '| 1 | `request completed` | PUT /api/search returned 201 |',
    '| 22 | miss | GET /a |',
  ].join('\n');

  /** The table's cells, row by row, each the text a cell is drawn in. */
  const cellsOf = (table: FakeFabricNode): FakeFabricNode[][] => {
    const isRow = (node: FakeFabricNode) => node.props['flexDirection'] === 'row';
    return flatten([table])
      .filter((node) => isRow(node) && !flatten(node.children).some(isRow))
      .map((row) => flatten(row.children).filter((node) => node.viewName === 'Paragraph'));
  };
  /** The node that holds `node`, found by walking down from `root`. */
  const parentOf = (root: FakeFabricNode, node: FakeFabricNode): FakeFabricNode =>
    flatten([root]).find((one) => one.children.includes(node))!;
  const measure = async (cells: FakeFabricNode[][], widths: number[][]) => {
    for (const [r, row] of cells.entries()) {
      for (const [c, cell] of row.entries()) {
        await fireEvent(cell, 'layout', { layout: { width: widths[r]![c]! } });
      }
    }
  };
  /** Each cell's least width, which lines its column up. */
  const columnWidths = (table: FakeFabricNode) =>
    cellsOf(table).map((row) => row.map((cell) => parentOf(table, cell).props['minWidth']));

  it('scrolls sideways, rather than squeezing its columns into the width of the page', async () => {
    const { blocks } = await show(TABLE);
    const scroll = blocks()[0]!;
    assert.equal(scroll.viewName, 'ScrollView');
    assert.equal(scroll.props['horizontal'], true);
    const cells = cellsOf(scroll);
    assert.deepEqual(
      cells.map((row) => row.map(textOf)),
      [
        ['Rank', 'Pattern', 'Example context'],
        ['1', 'request completed', 'PUT /api/search returned 201'],
        ['22', 'miss', 'GET /a'],
      ],
    );
    for (const node of flatten(scroll.children)) {
      assert.notEqual(node.props['flexGrow'], 1, 'no cell is stretched to share out the page');
      assert.notEqual(node.props['flex'], 1, 'no cell is stretched to share out the page');
    }
    assert.equal(cells[0]![0]!.props['fontWeight'], '600', 'a header cell is bold');
  });

  it('lines each column up at the width of its widest cell', async () => {
    const { blocks } = await show(TABLE);
    await measure(cellsOf(blocks()[0]!), [
      [40, 60, 120],
      [10, 150, 230],
      [20, 30, 50],
    ]);
    assert.deepEqual(columnWidths(blocks()[0]!), [
      [40, 150, 230],
      [40, 150, 230],
      [40, 150, 230],
    ]);
  });

  it('narrows a column again when its widest cell shrinks, or its row goes', async () => {
    const { blocks, app, screen } = await show(TABLE);
    await measure(cellsOf(blocks()[0]!), [
      [40, 60, 120],
      [10, 150, 230],
      [20, 30, 300],
    ]);
    await fireEvent(cellsOf(blocks()[0]!)[1]![1]!, 'layout', { layout: { width: 50 } });
    assert.deepEqual(columnWidths(blocks()[0]!)[0], [40, 60, 300]);

    screen.source.set(TABLE.split('\n').slice(0, 3).join('\n'));
    await app.detectChanges();
    assert.deepEqual(
      columnWidths(blocks()[0]!),
      [
        [40, 60, 230],
        [40, 60, 230],
      ],
      'the row that went no longer counts',
    );
    screen.source.set(['| Rank | Pattern |', '| --- | --- |', '| 1 | a |'].join('\n'));
    await app.detectChanges();
    assert.deepEqual(columnWidths(blocks()[0]!)[0], [40, 60], 'nor does the column that went');
  });

  it('forgets a width when its row or column goes, so one that comes back starts unmeasured', async () => {
    const { blocks, app, screen } = await show(TABLE);
    await measure(cellsOf(blocks()[0]!), [
      [40, 60, 120],
      [10, 150, 230],
      [20, 30, 300],
    ]);
    screen.source.set(['| Rank | Pattern |', '| --- | --- |', '| 1 | a |'].join('\n'));
    await app.detectChanges();
    screen.source.set(TABLE);
    await app.detectChanges();
    assert.deepEqual(
      columnWidths(blocks()[0]!)[0]!.map((width) => width ?? null),
      [40, 150, null],
      'neither the last row nor the last column kept its width while they were gone',
    );
  });

  it('keeps the text in a cell its own width when the app replaces the th and td classes', async () => {
    const { blocks, app, screen } = await show(TABLE);
    screen.classes.set({ th: 'x-th', td: 'x-td' });
    await app.detectChanges();
    const table = blocks()[0]!;
    for (const cell of cellsOf(table).flat()) {
      const wrapper = parentOf(table, cell);
      const hugs =
        cell.props['alignSelf'] === 'flex-start' ||
        (cell.props['alignSelf'] == null && wrapper.props['alignItems'] === 'flex-start');
      assert.ok(hugs, 'the text is not stretched to its column, so it can report a narrower width');
    }
  });

  it('takes each measurement without going over the rest of the table again', async () => {
    const app = await render(mod['MarkdownColumnsScreen'] as Type<unknown>);
    const screen = app.instance as {
      table: { set(value: unknown): void };
      columns: () => {
        measure(row: number, column: number, event: unknown): void;
        width(column: number): number | null;
      };
    };
    const ROWS = 3000;
    screen.table.set({
      kind: 'table',
      header: [[], [], []],
      rows: Array.from({ length: ROWS }, () => [[], [], []]),
    });
    await app.detectChanges();
    const columns = screen.columns();
    const visited = countVisits();
    try {
      for (let row = 0; row <= ROWS; row++) {
        for (let column = 0; column < 3; column++) {
          columns.measure(row, column, { nativeEvent: { layout: { width: (row * 7) % 200 } } });
          columns.width(column);
        }
      }
    } finally {
      visited.restore();
    }
    assert.equal(columns.width(0), 199);
    const measurements = (ROWS + 1) * 3;
    assert.ok(
      visited.count < measurements * 10,
      `${measurements} measurements went over ${visited.count} elements`,
    );
  });
});

/**
 * Counts the elements the array and map methods a measurement could go over the table with visit,
 * so the cost of a measurement is checked by the work it does rather than by the clock.
 */
function countVisits(): { readonly count: number; restore(): void } {
  const state = { count: 0 };
  const patched: [object, PropertyKey, unknown][] = [];
  const patch = (target: object, key: PropertyKey, size: (self: never) => number): void => {
    const original = Reflect.get(target, key) as (...args: unknown[]) => unknown;
    patched.push([target, key, original]);
    Reflect.set(target, key, function (this: never, ...args: unknown[]) {
      state.count += size(this);
      return original.apply(this, args);
    });
  };
  const length = (self: { length: number }): number => self.length;
  const size = (self: { size: number }): number => self.size;
  for (const key of ['reduce', 'map', 'slice', 'forEach', 'filter', Symbol.iterator] as const) {
    patch(Array.prototype, key, length);
  }
  for (const key of ['forEach', 'entries', 'values', 'keys', Symbol.iterator] as const) {
    patch(Map.prototype, key, size);
  }
  return {
    get count() {
      return state.count;
    },
    restore() {
      for (const [target, key, original] of patched.reverse()) Reflect.set(target, key, original);
    },
  };
}
