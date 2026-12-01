/**
 * `.md` as a module, rendered at build time.
 *
 * The site's prose is markdown because prose is easier to write and to diff as markdown, but a
 * page here is not only prose: a component page interleaves paragraphs with live examples and
 * with API tables, and both of those are Angular components that have to be instantiated, not
 * strings that can be pasted into `innerHTML`. Angular will not compile components out of a
 * string it is handed at runtime, so a page cannot be one blob of HTML with component tags
 * scattered through it.
 *
 * So a markdown file compiles to a *list of blocks* rather than to one string. A line reading
 *
 *     <!-- example: button-variants -->
 *
 * ends the prose block before it and stands as a block of its own, and `doc-content` renders the
 * prose ones with `[innerHTML]` and mounts the example ones as islands. The marker is an HTML
 * comment on purpose: a markdown file with these in it still renders correctly in an editor
 * preview and on GitHub, so a page reads the same in an editor as it does on the site.
 *
 * Highlighting is Shiki, run here rather than in the browser, so no highlighter ships to the
 * client. `defaultColor: false` makes it emit both palettes as custom properties on every token
 * and lets one CSS rule pick between them, which is what makes the theme toggle instant instead
 * of a re-highlight of every block on the page.
 */
import { lucideCheck, lucideX } from '@ng-icons/lucide';
import fm from 'front-matter';
import { Lexer, Marked, type TokenizerAndRendererExtension } from 'marked';
import { gfmHeadingId, getHeadingList } from 'marked-gfm-heading-id';
import { bundledThemes, createHighlighter, type Highlighter } from 'shiki';
import type { Plugin } from 'vite';
import {
  OS_SUPPORT,
  SUPPORT_OSES,
  supportRowOf,
  type OsSupportRow,
} from '@ng-native/device/os-support';
import { pageLinks, pageUrl } from './page-links.ts';

/**
 * One piece of a page: prose already rendered, a named example, a generated API table, or a blog
 * post's island (`<!-- island: coralogix-about -->`), a component from `blog/blog-content.ts`.
 */
export type DocBlock =
  | { readonly kind: 'html'; readonly html: string }
  | { readonly kind: 'example'; readonly name: string }
  | { readonly kind: 'api'; readonly reference: string }
  | { readonly kind: 'island'; readonly name: string };

/** An `## h2` or `### h3`, for the "on this page" column. */
export interface DocHeading {
  readonly id: string;
  readonly level: number;
  readonly text: string;
}

/**
 * `<!-- example: hero -->` and `<!-- api: Button -->`, on a line of their own.
 *
 * One expression for both because they cut the page the same way: the prose either side of a
 * marker has to be parsed separately, and a second pass looking for a second marker would have to
 * re-split segments the first pass had already cut.
 *
 * An API reference is a class name, optionally qualified by its package where two of them share a
 * name - `@ng-native/components#Switch`. See `build/api.ts`.
 */
const BLOCK_MARKER = /^[ \t]*<!--\s*(example|api|island):\s*([@a-zA-Z0-9/#-]+)\s*-->[ \t]*$/gm;

const LANGUAGES = [
  'ts',
  'tsx',
  'js',
  'html',
  'css',
  'json',
  'bash',
  'sh',
  'diff',
  'md',
  'angular-ts',
  'angular-html',
];

/**
 * `ts` and `html`, highlighted with Angular's grammars wherever they are: a code block in a page,
 * an example's `?source`, a file in the code browser.
 *
 * `angular-ts` and `angular-html` are TypeScript and HTML with Angular's template syntax on top.
 * They highlight a component's inline template and styles and a template's blocks and bindings,
 * and anything else exactly as `ts` and `html` do, so there is no telling Angular code from plain
 * code to get wrong. A fence still says `ts` or `html`, which GitHub and an editor's preview know.
 */
const ANGULAR: Record<string, string> = { ts: 'angular-ts', html: 'angular-html' };

/**
 * `github-light`'s own comment colour, `#6e7781` on this page's `--surface-code`, is a 4.40:1
 * contrast ratio - just under the 4.5:1 WCAG AA asks of normal-size text, and comments are the
 * most common token on a site this heavily documented. Darkening it a little, rather than
 * picking a different theme's comment colour outright, keeps every other token exactly as
 * GitHub's own designers chose it.
 */
const LIGHT_COMMENT = '#6e7781';
const LIGHT_COMMENT_AA = '#677079';

let highlighter: Promise<Highlighter> | undefined;

/**
 * `github-light-default`'s own theme JSON, tuned before a highlighter ever loads it - not read
 * back with `Highlighter.getTheme()` and reloaded, because that returns the theme already
 * *resolved*: Shiki builds its token-to-colour lookup once, at load time, from the raw
 * `tokenColors` list, and mutating a copy of the resolved object and calling `loadTheme()` again
 * does not reliably rebuild that lookup - some tokens kept the old colour regardless. Loading the
 * tuned theme instead of the stock one sidesteps the question entirely.
 */
async function tunedLightTheme() {
  const { default: theme } = await bundledThemes['github-light-default']();
  const tuned = JSON.parse(JSON.stringify(theme));
  tuned.name = 'docs-light';
  for (const rule of tuned.tokenColors ?? []) {
    if (rule.settings?.foreground === LIGHT_COMMENT) rule.settings.foreground = LIGHT_COMMENT_AA;
  }
  return tuned;
}

/**
 * `-default`, not the plain `github-light`/`github-dark` this used to load: GitHub's newer pair,
 * built to its own accessible colour set, which is what clears every other token's contrast on
 * this page without this file tuning it by hand the way it does the one above.
 */
function shiki(): Promise<Highlighter> {
  highlighter ??= tunedLightTheme().then((docsLight) =>
    createHighlighter({
      themes: [docsLight, 'github-dark-default'],
      langs: LANGUAGES,
    }),
  );
  return highlighter;
}

/**
 * Splits on the example markers, keeping the marker names.
 *
 * Returned as raw markdown segments rather than rendered ones because each has to go through
 * `marked` separately: heading ids are collected per parse, and a segment that started mid-list
 * or mid-fence would not survive being cut anywhere else.
 */
function segments(body: string): DocBlock[] {
  const blocks: DocBlock[] = [];
  let at = 0;
  for (const match of body.matchAll(BLOCK_MARKER)) {
    const before = body.slice(at, match.index);
    if (before.trim()) blocks.push({ kind: 'html', html: before });
    const kind = match[1] as 'example' | 'api' | 'island';
    blocks.push(kind === 'api' ? { kind, reference: match[2]! } : { kind, name: match[2]! });
    at = match.index + match[0].length;
  }
  const rest = body.slice(at);
  if (rest.trim()) blocks.push({ kind: 'html', html: rest });
  return blocks;
}

const SUPPORT_COLUMNS = ['iphone', 'android', 'ipados', 'macos', 'linux', 'web'] as const;

const SUPPORT_SYMBOLS = new Map([
  ['yes', [lucideCheck, 'Available']],
  ['absent', [lucideX, 'Unavailable']],
]);

/** Resolve service names and other API names against the same rows as the overview. */
function supportRows(names: string): OsSupportRow[] {
  const rows = names.split(',').map((name) => {
    const api = name.trim();
    const row = supportRowOf(api) ?? OS_SUPPORT.find((entry) => entry.covers.includes(api));
    if (!row) throw new Error(`No row in OS_SUPPORT covers the API ${api}`);
    return row;
  });
  return [...new Set(rows)];
}

function supportGrid(
  gridId: string,
  rows: readonly OsSupportRow[],
  overview: boolean,
  inline: (markdown: string) => string,
): string {
  const splitIos = rows.some(
    ({ on, fallbackOnly }) =>
      on.iphone !== on.ipados ||
      fallbackOnly?.includes('iphone') !== fallbackOnly?.includes('ipados'),
  );
  const columns = SUPPORT_COLUMNS.filter((os) => splitIos || os !== 'ipados').map((os) => ({
    os,
    name: !splitIos && os === 'iphone' ? 'iOS' : SUPPORT_OSES[os],
  }));
  const headers = columns
    .map(({ os, name }) => `<th scope="col">${os === 'web' ? 'Web' : name}</th>`)
    .join('');
  const showFeatures = rows.length > 1;
  const featureHeader = showFeatures
    ? '<th scope="col"><span class="sr-only">API or input</span></th>'
    : '';
  const caption = showFeatures
    ? 'Platform compatibility'
    : `Platform compatibility for ${inline(rows[0]!.feature)}`;
  const body = rows
    .map((row, index) => {
      const feature = inline(row.feature);
      const cells = columns
        .map(({ os, name }) => {
          const value = row.on[os];
          const status = SUPPORT_SYMBOLS.get(value);
          if (status) {
            return `<td><span class="os-status os-status--${value}" title="${status[1]}"><span aria-hidden="true">${status[0]}</span><span class="sr-only">${status[1]}</span></span></td>`;
          }
          if (value === 'ignored') return '<td>Ignored</td>';
          if (value === 'inert') return '<td>Inert</td>';

          const id = `os-support-${gridId}-${index}-${os}`;
          const detail = inline(value);
          const support = row.fallbackOnly?.includes(os) ? 'absent' : 'yes';
          const [icon, availability] = SUPPORT_SYMBOLS.get(support)!;
          const label = escapeHtml(
            `Compatibility details for ${stripTags(feature)} on ${name}: ${availability}`,
          );
          const title = escapeHtml(stripTags(detail));
          return `<td><button type="button" class="os-status os-status--${support} os-support-trigger" popovertarget="${id}" aria-label="${label}" aria-describedby="${id}" title="${title}"><span aria-hidden="true">${icon}</span></button><span id="${id}" class="os-support-detail" popover>${detail}</span></td>`;
        })
        .join('');
      const rowHeader = showFeatures ? `<th scope="row">${feature}</th>` : '';
      return `<tr>${rowHeader}${cells}</tr>`;
    })
    .join('');
  return `<div class="os-support-scroll" role="region" aria-label="Platform compatibility table" tabindex="0">
<table class="os-support-table${overview ? ' os-support-table--overview' : ''}">
<caption class="sr-only">${caption}</caption>
<thead><tr>${featureHeader}${headers}</tr></thead>
<tbody>${body}</tbody>
</table>
</div>`;
}

/**
 * The two markers as a block extension of Marked's, so Marked's own rules decide what is code: a
 * marker in a fenced or indented code block, at any depth of a list, stays as written, and one
 * that is a line of its own anywhere else is drawn from `OS_SUPPORT`.
 */
function docMarkers(blockIndex: number): TokenizerAndRendererExtension {
  let gridIndex = 0;
  return {
    name: 'docMarker',
    level: 'block',
    // Only where a line starts, so a marker inside a paragraph stays a comment in it.
    start(source) {
      const at = /(?:^|\n) {0,3}<!--\s*(?:platforms:|os-support)/.exec(source);
      return at ? at.index + (at[0].startsWith('\n') ? 1 : 0) : undefined;
    },
    tokenizer(source) {
      const marker =
        /^ {0,3}<!--\s*(?:platforms:\s*([A-Za-z, ]+?)|os-support)\s*-->[ \t]*(?:\n|$)/.exec(source);
      if (!marker) return undefined;
      const overview = marker[1] === undefined;
      const rows = overview ? OS_SUPPORT : supportRows(marker[1]!);
      return { type: 'docMarker', raw: marker[0], rows, overview };
    },
    renderer(token) {
      return supportGrid(`${blockIndex}-${gridIndex++}`, token.rows, token.overview, (value) =>
        this.parser.parseInline(Lexer.lexInline(value)),
      );
    },
  };
}

/**
 * Parses synchronously on purpose. `marked-gfm-heading-id` keeps one heading list and one slugger
 * for the whole process, reset at the start of each parse. Vite transforms pages concurrently, so
 * an async parse that yielded between that reset and `getHeadingList()` would collect every other
 * page's headings into this page's contents column, and number its ids after theirs.
 */
function render(source: string, headings: DocHeading[], blockIndex: number): string {
  // A Marked of its own for each page: `marked.use` would add to one shared instance every render.
  const instance = new Marked(
    gfmHeadingId(),
    { extensions: [docMarkers(blockIndex)] },
    {
      async: false,
      gfm: true,
      renderer: {
        // Shiki owns the whole `<pre>`, so the fenced-code renderer is replaced rather than wrapped:
        // `marked-highlight` would nest Shiki's `<pre>` inside one of marked's own.
        code({ text, lang }) {
          const language = LANGUAGES.includes(lang ?? '') ? (lang as string) : 'text';
          return highlightSync(text, language);
        },
      },
    },
  );
  const html = instance.parse(source) as string;
  for (const heading of getHeadingList()) {
    if (heading.level >= 2 && heading.level <= 3) {
      headings.push({ id: heading.id, level: heading.level, text: stripTags(heading.text) });
    }
  }
  return html;
}

/**
 * Marked's renderer hooks are synchronous, and Shiki's `codeToHtml` is not once you count
 * loading a grammar. The highlighter is created before any parsing starts (see `transform`), so
 * by the time this runs the languages are already in memory and the call is synchronous in fact
 * even though its type is not.
 */
let ready: Highlighter | undefined;
function highlightSync(code: string, lang: string): string {
  if (!ready) return `<pre class="shiki"><code>${escapeHtml(code)}</code></pre>`;
  const grammar = ANGULAR[lang] ?? lang;
  return ready.codeToHtml(code, {
    lang: ready.getLoadedLanguages().includes(grammar) ? grammar : 'text',
    themes: { light: 'docs-light', dark: 'github-dark-default' },
    defaultColor: false,
  });
}

/**
 * A whole file, highlighted as a docs code block is: the example apps' code browser and an
 * example's `?source` show their code with this, so a file there and a fence in a guide are the
 * same kind of block.
 */
export async function highlight(code: string, lang: string): Promise<string> {
  ready = await shiki();
  return highlightSync(code, LANGUAGES.includes(lang) ? lang : 'text');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * A heading as plain text, for the contents column.
 *
 * The heading arrives from `marked` as rendered HTML, so `### <text-input>` is a `&lt;` and a
 * `&gt;` wrapped in a `<code>`. Stripping the tags is not enough on its own: without decoding the
 * entities too, the contents column reads `&lt;text-input&gt;` literally.
 */
function stripTags(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function markdown(): Plugin {
  return {
    name: 'angular-native-docs-markdown',
    enforce: 'pre',
    async transform(code, id) {
      // `?meta` is the front matter alone: the blog's index lists every post without its prose.
      const meta = id.endsWith('.md?meta');
      if (!id.endsWith('.md') && !meta) return undefined;
      const { attributes, body } = fm<Record<string, unknown>>(code);
      if (meta)
        return { code: `export const attributes = ${JSON.stringify(attributes)};\n`, map: null };
      ready = await shiki();

      const url = pageUrl(id);
      const headings: DocHeading[] = [];
      const blocks: DocBlock[] = [];
      for (const block of segments(body)) {
        if (block.kind === 'island' && !id.includes('/src/blog/posts/')) {
          throw new Error(
            `${id}: islands are for blog posts, and only blog-content.ts mounts them`,
          );
        }
        blocks.push(
          block.kind === 'html'
            ? { kind: 'html', html: pageLinks(render(block.html, headings, blocks.length), url) }
            : block,
        );
      }

      return {
        code:
          `export const attributes = ${JSON.stringify(attributes)};\n` +
          `export const headings = ${JSON.stringify(headings)};\n` +
          `export const blocks = ${JSON.stringify(blocks)};\n` +
          `export default { attributes, headings, blocks };\n`,
        map: null,
      };
    },
  };
}
