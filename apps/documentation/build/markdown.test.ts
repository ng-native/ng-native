import { beforeAll, describe, expect, test } from 'vitest';
import { highlight, markdown } from './markdown.ts';

// Load the grammars before the tests compare highlighted output.
beforeAll(async () => {
  await highlight('const value = 1;', 'ts');
}, 30_000);

type Transform = (code: string, id: string) => Promise<{ code: string }>;

/** A page's prose blocks, as the `markdown()` plugin renders them. */
async function render(page: string): Promise<string> {
  const transform = markdown().transform as Transform;
  const { code } = await transform(page, '/repo/apps/documentation/src/content/guide/page.md');
  const blocks = JSON.parse(/^export const blocks = (.*);$/m.exec(code)![1]!) as { html: string }[];
  return blocks.map((block) => block.html).join('');
}

// With TypeScript's grammar an inline template is one string, and with HTML's `@if` is text: a tag
// name or a block keyword on its own is Angular's grammar at work.
describe("TypeScript and HTML, highlighted with Angular's grammars", () => {
  const component = `@Component({\n  selector: 'badge',\n  template: \`<text>{{ label() }}</text>\`,\n})\nexport class Badge {}`;
  const template = `@if (open()) {\n  <text>{{ title() }}</text>\n}`;

  test('in a file', async () => {
    expect(await highlight(component, 'ts')).toContain('>text</span>');
    expect(await highlight(template, 'html')).toContain('>@if</span>');
  });

  test("in a page's code blocks", async () => {
    expect(await render(`\`\`\`ts\n${component}\n\`\`\`\n`)).toContain('>text</span>');
    expect(await render(`\`\`\`html\n${template}\n\`\`\`\n`)).toContain('>@if</span>');
  });
});

describe('the OS support table', () => {
  test('draws a row for each entry of OS_SUPPORT where a page has the marker', async () => {
    const html = await render('# Support\n\n<!-- os-support -->\n\nAfter.\n');
    expect(html).toContain('<th scope="col">iPadOS</th>');
    expect(html).toContain('<code>UndoStack</code>');
    expect(html).toContain('list pane from 840dp, a stack below');
    expect(html).not.toContain('<!-- os-support -->');
    expect(html).toContain('After.');
  });
});

describe('the page compatibility grid', () => {
  test('shows the selected API with OS headers and labeled statuses', async () => {
    const html = await render('# Dock\n\n<!-- platforms: Dock -->\n\nAfter.\n');
    expect(html).toContain(
      '<caption class="sr-only">Platform compatibility for <code>Dock</code></caption>',
    );
    expect(html).not.toContain('<th scope="row">');
    expect([...html.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((match) => match[1])).toEqual([
      'iOS',
      'Android',
      'macOS',
      'Linux',
      'Web',
    ]);
    expect(html).toContain('</svg></span><span class="sr-only">Available</span>');
    expect(html).toContain('</svg></span><span class="sr-only">Unavailable</span>');
    expect(html).toContain('title="Available"');
    expect(html).toContain('title="Unavailable"');
    expect(html).not.toContain('class="os-support-footer"');
    expect(html).not.toContain('available()');
    expect(html).not.toContain('<code>UndoStack</code>');
    expect(html).not.toContain('platforms:');
    expect(html).toContain('After.');
  });

  test('shows distinct API rows and lists shared rows only once', async () => {
    const html = await render('# Processes\n\n<!-- platforms: Processes, Shell -->\n');
    expect(html).toContain(
      '<th scope="row"><code>Processes</code>, <code>Processes.env</code></th>',
    );
    expect(html).toContain('<th scope="row"><code>Shell</code></th>');
    const shared = await render('# Split view\n\n<!-- platforms: SplitView, Sidebar -->\n');
    expect(shared.match(/<tr>/g)).toHaveLength(2);
    expect(shared).not.toContain('scope="row"');
  });

  test('preserves fallback details for host primitives and conditional support for services', async () => {
    const effect = await render('# Visual effect\n\n<!-- platforms: VisualEffect -->\n');
    expect(effect).toContain('Platform compatibility for <code>&lt;visual-effect&gt;</code>');
    expect(effect).toMatch(
      /class="os-status os-status--absent os-support-trigger"[^>]*title="plain view"/,
    );
    expect(effect).toContain(
      'aria-label="Compatibility details for &lt;visual-effect&gt; on Linux: Unavailable"',
    );
    expect(effect).toMatch(/<span id="[^"]+" class="os-support-detail" popover>plain view<\/span>/);
    expect(effect).not.toContain('<code>UndoStack</code>');
    const windows = await render('# Windows\n\n<!-- platforms: AppWindows -->\n');
    expect(
      [...windows.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((match) => match[1]),
    ).toEqual(['iPhone', 'Android', 'iPadOS', 'macOS', 'Linux', 'Web']);
    expect(windows).toContain(
      'Compatibility details for AppWindows.open, provideMainWindow on iPadOS',
    );
    expect(windows).toMatch(
      /class="os-status os-status--yes os-support-trigger"[^>]*title="scenes, with ios.multipleWindows"/,
    );
    expect(windows).toContain('scenes, with <code>ios.multipleWindows</code>');
  });

  test('targets a unique detail popover across grids and prose blocks', async () => {
    const html = await render(
      '# Support\n\n<!-- platforms: AppWindows -->\n\n<!-- platforms: AppWindows -->\n\n<!-- api: AppWindows -->\n\n<!-- platforms: AppWindows -->\n',
    );
    const targets = [...html.matchAll(/popovertarget="([^"]+)"/g)].map((match) => match[1]);
    expect(targets).toHaveLength(3);
    expect(new Set(targets).size).toBe(targets.length);
    for (const target of targets) {
      expect(html).toContain(`id="${target}" class="os-support-detail" popover`);
    }
  });

  test('shows unavailable statuses for views and rejects unknown APIs', async () => {
    const html = await render('# MapView\n\n<!-- platforms: MapView -->\n');
    expect(html).toContain('</svg></span><span class="sr-only">Unavailable</span>');
    expect(html).not.toContain('available()');
    await expect(render('# X\n\n<!-- platforms: Nothing -->\n')).rejects.toThrow(/Nothing/);
  });
});

describe('a marker in a fenced example', () => {
  test('is shown as written, while one outside the fence is drawn', async () => {
    const html = await render(
      '# Markers\n\n```md\n<!-- os-support -->\n<!-- platforms: Nothing -->\n```\n\n<!-- platforms: Dock -->\n',
    );
    expect(html).toContain('os-support');
    expect(html).toContain('platforms: Nothing');
    expect(html).toContain('class="os-support-table"');
  });

  test('ends at a closing fence longer or indented differently from its opener', async () => {
    for (const close of ['````', '  ```', '~~~~~']) {
      const open = close.includes('~') ? '~~~' : '```';
      const html = await render(
        `# Markers\n\n${open}md\n<!-- platforms: Nothing -->\n${close}\n\n<!-- platforms: Dock -->\n`,
      );
      expect(html, close).toContain('class="os-support-table"');
    }
  });

  test('does not close a fence on a run indented four spaces', async () => {
    const html = await render(
      '# Markers\n\n```md\n    ```\n<!-- platforms: Nothing -->\n```\n\n<!-- platforms: Dock -->\n',
    );
    expect(html).toContain('class="os-support-table"');
    expect(html).toContain('platforms: Nothing');
  });

  test('does not close a fence opened one space in on a run indented four spaces', async () => {
    const html = await render(
      '# Markers\n\n ```md\n    ```\n<!-- platforms: Nothing -->\n```\n\n<!-- platforms: Dock -->\n',
    );
    expect(html).toContain('class="os-support-table"');
    expect(html).toContain('platforms: Nothing');
  });

  test('finds a fence a list item indents with a tab', async () => {
    const html = await render(
      '# Markers\n\n- Example:\n\n\t```md\n\t<!-- platforms: Nothing -->\n\t```\n\n<!-- platforms: Dock -->\n',
    );
    expect(html).toContain('class="os-support-table"');
    expect(html).toContain('platforms: Nothing');
  });

  test('takes a tab-indented run outside a list for indented code, not a fence', async () => {
    const html = await render('# Markers\n\n\t```md\n\tliteral\n\n<!-- platforms: Dock -->\n');
    expect(html).toContain('class="os-support-table"');
  });

  test('leaves a marker inside a paragraph as a comment, for a service with a row or none', async () => {
    const html = await render(
      '# Markers\n\nBefore <!-- platforms: Dock -->\n\nAgain <!-- platforms: Nothing -->\n',
    );
    expect(html).not.toContain('Platform compatibility');
    expect(html).toContain('<!-- platforms: Dock -->');
  });

  test('keeps a marker in indented code inside a list item', async () => {
    const html = await render(
      '# Markers\n\n- Item:\n\n      <!-- platforms: Nothing -->\n\n<!-- platforms: Dock -->\n',
    );
    expect(html).toContain('class="os-support-table"');
    expect(html).toContain('platforms: Nothing');
  });

  test('takes an indented list marker for code, and keeps the marker after it as code', async () => {
    const html = await render(
      '# Markers\n\n    - not a list\n    <!-- platforms: Nothing -->\n\n<!-- platforms: Dock -->\n',
    );
    expect(html).toContain('class="os-support-table"');
    expect(html).toContain('platforms: Nothing');
  });

  test('closes a fence inside a list item at its own indentation', async () => {
    const html = await render(
      '# Markers\n\n1. A step:\n\n    ```md\n    <!-- platforms: Nothing -->\n    ```\n\n<!-- platforms: Dock -->\n',
    );
    expect(html).toContain('class="os-support-table"');
    expect(html).toContain('platforms: Nothing');
  });
});

describe("a page's contents column", () => {
  /** The headings the `markdown()` plugin collects for a page. */
  async function headings(page: string, name: string): Promise<string[]> {
    const transform = markdown().transform as Transform;
    const { code } = await transform(page, `/repo/apps/documentation/src/content/guide/${name}.md`);
    const list = JSON.parse(/^export const headings = (.*);$/m.exec(code)![1]!) as { id: string }[];
    return list.map((heading) => heading.id);
  }

  // Vite transforms pages concurrently, and the heading-id extension keeps one list and one slugger
  // for the whole process: a parse that yields mid-way picks up the other pages' headings.
  test("holds only that page's headings while other pages render alongside it", async () => {
    const pages = await Promise.all(
      ['one', 'two', 'three'].map((name) =>
        headings(`# Title\n\n## ${name} first\n\nText.\n\n## ${name} second\n\nText.\n`, name),
      ),
    );
    expect(pages).toEqual(
      ['one', 'two', 'three'].map((name) => [`${name}-first`, `${name}-second`]),
    );
  });
});

describe('blog posts', () => {
  const transform = markdown().transform as Transform;
  const post = '---\ntitle: A post\n---\n\nBefore.\n\n<!-- island: coralogix-about -->\n\nAfter.\n';

  test('`?meta` is the front matter alone', async () => {
    const { code } = await transform(post, '/repo/src/blog/posts/a-post.md?meta');
    expect(code).toBe('export const attributes = {"title":"A post"};\n');
  });

  test('an island line is a block of its own in a post', async () => {
    const { code } = await transform(post, '/repo/src/blog/posts/a-post.md');
    const blocks = JSON.parse(/^export const blocks = (.*);$/m.exec(code)![1]!) as {
      kind: string;
    }[];
    expect(blocks.map((block) => block.kind)).toEqual(['html', 'island', 'html']);
  });

  test('and fails the build anywhere else', async () => {
    await expect(transform(post, '/repo/src/content/guide/page.md')).rejects.toThrow(/islands/);
  });
});
