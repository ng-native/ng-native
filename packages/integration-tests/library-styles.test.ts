/**
 * A library's component CSS, compiled into native sheets when the app opts the package in with
 * `libraryStyles`. Three layers, because the list has a way to travel: the preset records it on
 * the transformer config, the transform worker carries it into the bundle's transform options,
 * and the transformer reads it from there and compiles each declared component's `styles` into
 * the sheet on its class, as it does for the app's own components.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runNgc } from './run-ngc.ts';

/** What the `background` shorthand says of an image where it writes none. */
const NO_IMAGE = {
  experimental_backgroundImage: [],
  experimental_backgroundPosition: [{ left: '0%', top: '0%' }],
  experimental_backgroundSize: [{ x: 'auto', y: 'auto' }],
  experimental_backgroundRepeat: [{ x: 'repeat', y: 'repeat' }],
};

const require = createRequire(import.meta.url);
const { transformAngular } = require('@ng-native/metro/angular-transform.cjs') as {
  transformAngular: (
    src: string,
    filename: string,
    options?: {
      dev?: boolean;
      platform?: string;
      libraryStyles?: string[] | false;
      projectRoot?: string;
    },
  ) => { code: string };
};
const { transformAngularFileSync } = require('@oxc-angular/vite/api') as {
  transformAngularFileSync: (src: string, file: string, options: object) => { code: string };
};

/**
 * A library's component as npm ships it: partial-compiled, its CSS written for a browser. Plain
 * JavaScript, as a published library is: the Angular stage leaves TypeScript syntax in place.
 */
function partial(source: string, file: string): string {
  const { code } = transformAngularFileSync(source, file, { compilationMode: 'partial' });
  assert.match(code, /ɵɵngDeclareComponent/, 'the fixture really is partial-compiled');
  return code;
}

const CHIP = `import {Component, input} from '@angular/core';
@Component({
  selector: 'acme-chip',
  template: '<text>chip</text>',
  host: { '[attr.data-tone]': 'tone()' },
  styles: [
    ':host { display: inline-flex; padding: 4px 8px; background: var(--surface) }',
    ':host([data-tone="warm"]) { background: #fa7319; color: white }',
  ],
})
export class Chip {
  tone = input('cool');
  /** An input called type, which a reader of the declaration must not take for the class. */
  type = input('solid');
}`;

const FILE = '/app/node_modules/@acme/ui/fesm2022/acme-ui.mjs';

/** What the build prints while `run` transforms, and what it returns. */
function warned<T>(run: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (message: string) => void warnings.push(message);
  try {
    return { result: run(), warnings };
  } finally {
    console.warn = original;
  }
}

interface Rule {
  declarations: object;
  compounds: { attributes?: unknown[] }[];
  deferred?: unknown[];
}

const scratch = mkdtempSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '.library-styles-'),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let loaded = 0;

/** A transformed module, loaded as the app would load it: a file of its own, beside the app's. */
async function load(code: string): Promise<Record<string, unknown>> {
  const file = path.join(scratch, `module-${loaded++}.mjs`);
  writeFileSync(file, code);
  return import(pathToFileURL(file).href);
}

/** The sheet `className` carries once its module has loaded, or null when it has none. */
async function sheetOf(code: string, className: string): Promise<{ rules: Rule[] } | null> {
  const type = (await load(code))[className] as Record<string, unknown> | undefined;
  return (type?.['ɵnativeStyles'] as { rules: Rule[] } | undefined) ?? null;
}

const BAR = `import {Component} from '@angular/core';
@Component({
  selector: 'acme-bar',
  template: '<text>bar</text>',
  styles: [
    '.bar { display: flex; gap: 4px }',
    '.stack { display: flex; flex-direction: column }',
    '.bar:active { display: inline-flex }',
    '.box { display: block }',
  ],
})
export class Bar {}`;

/** What `run` returns with `name` set to `value` in the environment, or unset for undefined. */
function withEnv<T>(name: string, value: string | undefined, run: () => T): T {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}

describe("a library's flex container, in an app that asked for a browser's rows", () => {
  const source = partial(BAR, FILE);
  const rows = async (asked: string | undefined) => {
    const { code } = withEnv('ANGULAR_NATIVE_LIBRARY_BROWSER', asked, () =>
      transformAngular(source, FILE, { dev: false, platform: 'ios', libraryStyles: ['@acme/ui'] }),
    );
    const sheet = (await sheetOf(code, 'Bar'))!;
    return (sheet.rules as (Rule & { specificity: number })[])
      .filter((rule) => 'flexDirection' in rule.declarations)
      .map(({ compounds, specificity, declarations }) => ({
        compounds,
        specificity,
        declarations,
      }));
  };

  it('is a row under any rule that names a direction, where the sheet named none', async () => {
    assert.deepEqual(await rows('@acme/ui'), [
      { compounds: [{ classes: ['bar'] }], specificity: 0, declarations: { flexDirection: 'row' } },
      {
        compounds: [{ classes: ['stack'] }],
        specificity: 1000,
        declarations: { flexDirection: 'column', display: 'flex' },
      },
      {
        compounds: [{ classes: ['bar'], pseudo: ['active'] }],
        specificity: 0,
        declarations: { flexDirection: 'row' },
      },
    ]);
  });

  it('is a column in a library the app did not name, beside one it did', async () => {
    // A library written for native is listed for its styles too, and is not a browser's.
    const row = (rule: { declarations: object }) =>
      (rule.declarations as { flexDirection?: string }).flexDirection === 'row';
    assert.equal((await rows('@other/web,@acme/ui')).filter(row).length, 2);
    assert.equal((await rows('@other/web,@acme/ui-kit')).filter(row).length, 0);
  });

  it('is a column, as everywhere, in an app that did not ask', async () => {
    assert.deepEqual(await rows(undefined), [
      {
        compounds: [{ classes: ['stack'] }],
        specificity: 1000,
        declarations: { flexDirection: 'column', display: 'flex' },
      },
    ]);
  });

  it("tells the app which elements are the named library's, by each selector that names one", async () => {
    // A component's or a directive's, in any case, and never an attribute's: the element an
    // attribute is on is somebody else's.
    const widgets = `import {Component, Directive} from '@angular/core';
@Component({ selector: 'acme-bar, acme-Wide[tone], [acmeBar], button[acme-bar]', template: '' })
export class Bar {}
@Directive({ selector: 'acme-title, [acme-title], .acme-title:not(acme-skip)' })
export class Title {}`;
    const source = transformAngularFileSync(widgets, FILE, { compilationMode: 'partial' }).code;
    const names = async (named: string | undefined) => {
      const globals = globalThis as { ɵngNativeBrowserElements?: Set<string> };
      try {
        const options = { dev: false, platform: 'ios', libraryStyles: ['@acme/ui'] };
        const { code } = withEnv('ANGULAR_NATIVE_LIBRARY_BROWSER', named, () =>
          transformAngular(source, FILE, options),
        );
        await load(code);
        return [...(globals.ɵngNativeBrowserElements ?? [])].sort();
      } finally {
        delete globals.ɵngNativeBrowserElements;
      }
    };
    assert.deepEqual(await names('@acme/ui'), ['acme-bar', 'acme-title', 'acme-wide', 'button']);
    assert.deepEqual(await names('@other/web'), [], 'a library the app did not name');
    assert.deepEqual(await names(undefined), []);
  });
});

describe("an app's own directory, named as written for a browser", () => {
  it("tells the app which elements are its components'", () => {
    // Components copied into the app, as Spartan UI's are: written for a browser, and no package.
    const widget = `import {Component} from '@angular/core';
@Component({ selector: 'hlm-panel, [hlmPanel]', template: '' })
export class Panel {}`;
    const named = (file: string, directories: string | undefined, projectRoot?: string) =>
      withEnv('ANGULAR_NATIVE_SOURCE_BROWSER', directories, () => {
        const { code } = transformAngular(widget, file, {
          dev: false,
          platform: 'ios',
          projectRoot,
        });
        return /ɵngNativeBrowserElements[^\n]*\["hlm-panel"\]/.test(code);
      });
    const both = ['/app/src/other', '/app/src/helm'].join(path.delimiter);
    assert.equal(named('/app/src/helm/panel/panel.ts', both), true);
    // Metro names a file from the project it is in.
    assert.equal(named('src/helm/panel/panel.ts', both, '/app'), true);
    assert.equal(named('/app/src/helmet/panel.ts', both), false, 'a directory beside it');
    assert.equal(named('/app/src/page/panel.ts', both), false);
    assert.equal(named('/app/src/helm/panel/panel.ts', undefined), false);
    // A directory written with its separator at the end is the same directory, and an empty
    // entry, from a separator doubled or left at the end of the list, names none.
    assert.equal(named('/app/src/helm/panel/panel.ts', `/app/src/helm${path.sep}`), true);
    const empty = ['', '/app/src/helm', ''].join(path.delimiter);
    assert.equal(named('/app/src/page/panel.ts', empty), false, 'an empty entry');
  });

  it('names the element a component with no selector is hosted by, as a browser has it', () => {
    // Taiga UI's examples have no selector: Angular hosts each in an element of its own, which
    // a browser lays out inline as it does any element it does not know.
    const named = (widget: string) =>
      withEnv('ANGULAR_NATIVE_SOURCE_BROWSER', '/app/src/helm', () => {
        const { code } = transformAngular(widget, '/app/src/helm/example.ts', {
          dev: false,
          platform: 'ios',
        });
        return /ɵngNativeBrowserElements[^\n]*"ng-browser-component"/.test(code);
      });
    const head = `import {Component} from '@angular/core';\n`;
    assert.equal(named(`${head}@Component({ template: '' })\nexport class Example {}`), true);
    assert.equal(named(`${head}@Component ({ template: '' })\nexport class Spaced {}`), true);
    assert.equal(
      named(`${head}@Component({ selector: 'x-one', template: '' })\nexport class One {}`),
      false,
    );
    // Words in its template are not its selector.
    assert.equal(
      named(`${head}@Component({ template: 'selector: none' })\nexport class Two {}`),
      true,
    );
  });

  it("hosts a browser source's component with no selector apart from a native one's", () => {
    // Every component with no selector is hosted by an `ng-component`: a native routed page's
    // too, which keeps the layout of a native view.
    const host = (filename: string) =>
      withEnv('ANGULAR_NATIVE_SOURCE_BROWSER', '/app/src/helm', () => {
        const { code } = transformAngular(
          `import {Component} from '@angular/core';\n@Component({ template: '' })\nexport class Page {}`,
          filename,
          { dev: false, platform: 'ios' },
        );
        return [
          /selectors:\s*\[\s*\[\s*"([\w-]+)"/.exec(code)?.[1],
          code.includes('"ng-component"'),
        ];
      });
    assert.deepEqual(host('/app/src/helm/example.ts'), ['ng-browser-component', false]);
    assert.deepEqual(host('/app/src/page/page.ts'), ['ng-component', true]);
  });

  it("reads its component styles as a browser does, and no other directory's", () => {
    // An example copied from a library's documentation: a flex container that is a row, and a
    // rule that does not parse, which is dropped and not a failed build.
    const widget = (styles: string) => `import {Component} from '@angular/core';
@Component({ selector: 'hlm-bar', template: '<view class="row"></view>', styles: '${styles}' })
export class Bar {}`;
    const compiled = (file: string, styles: string, projectRoot?: string) =>
      withEnv('ANGULAR_NATIVE_SOURCE_BROWSER', '/app/src/helm', () =>
        warned(() => {
          const options = { dev: false, platform: 'ios', projectRoot };
          return transformAngular(widget(styles), file, options).code;
        }),
      ).result;
    const broken = '.row { display: flex } ..broken { top: 0 }';
    assert.match(compiled('/app/src/helm/bar.ts', broken), /"flexDirection":"row"/);
    // Metro names a file from the project it is in.
    assert.match(compiled('src/helm/bar.ts', broken, '/app'), /"flexDirection":"row"/);
    // The app's own component: its flex container is a column, and CSS that does not parse
    // fails the build.
    assert.doesNotMatch(
      compiled('/app/src/page/bar.ts', '.row { display: flex }'),
      /"flexDirection"/,
    );
    assert.throws(() => compiled('/app/src/page/bar.ts', broken));
  });

  it('draws its generated boxes and background images, as a library its own', () => {
    // Taiga UI's surface example sets a wallpaper on its host, and a badge draws its dot after.
    const widget = `import {Component} from '@angular/core';
@Component({ selector: 'hlm-wall', template: '', styles: ':host { background: url(wall.jpg) } :host::after { content: "" }' })
export class Wall {}`;
    const compiled = (file: string) =>
      withEnv('ANGULAR_NATIVE_SOURCE_BROWSER', '/app/src/helm', () =>
        warned(() => transformAngular(widget, file, { dev: false, platform: 'ios' }).code),
      ).result;
    const helm = compiled('/app/src/helm/wall.ts');
    assert.match(helm, /"backgroundUrl":"url\(\\"wall\.jpg\\"\)"/);
    assert.match(helm, /"::after"/);
    assert.doesNotMatch(compiled('/app/src/page/wall.ts'), /backgroundUrl/);
  });
});

describe("a library's component CSS, opted in", () => {
  const source = partial(CHIP, FILE);

  it('compiles the CSS as shipped into a sheet on the class, host attribute rules included', async () => {
    const { result, warnings } = warned(() =>
      transformAngular(source, FILE, { dev: false, platform: 'ios', libraryStyles: ['@acme/ui'] }),
    );
    assert.deepEqual(warnings, []);
    assert.match(result.code, /ɵɵdefineComponent/, 'the linker still ran');
    assert.doesNotMatch(result.code, /_nghost-%COMP%/, 'the shimmed CSS is still stripped');
    const sheet = (await sheetOf(result.code, 'Chip'))!;
    assert.ok(sheet, 'the sheet is on the class');
    assert.deepEqual(
      sheet.rules.map((rule) => rule.declarations),
      [
        {
          display: 'inline-flex',
          paddingTop: 4,
          paddingRight: 8,
          paddingBottom: 4,
          paddingLeft: 8,
        },
        // `background: <colour>` as the library wrote it, which says there is no image too.
        {
          backgroundColor: 'rgb(250, 115, 25)',
          ...NO_IMAGE,
          color: 'rgb(255, 255, 255)',
        },
      ],
    );
    assert.deepEqual(
      sheet.rules[1]!.compounds,
      [
        {
          classes: [],
          host: true,
          attributes: [{ name: 'data-tone', operator: 'equal', value: 'warm' }],
        },
      ],
      'the :host([attr]) rule is read from the CSS before the linker shimmed it',
    );
    assert.deepEqual(
      sheet.rules[0]!.deferred,
      [
        {
          // The shorthand's token may hold the images as well as the colour, and the shorthand
          // puts the placing it does not say back at its initial value.
          props: [
            'backgroundColor',
            'experimental_backgroundImage',
            'experimental_backgroundPosition',
            'experimental_backgroundSize',
            'experimental_backgroundRepeat',
          ],
          kind: 'color',
          reference: '--surface',
          layers: true,
        },
      ],
      "a token in the library's background is read on device",
    );
  });

  it('compiles it in a dev build as well, beside the CSS the dev build keeps', async () => {
    const { code } = transformAngular(source, FILE, {
      dev: true,
      platform: 'ios',
      libraryStyles: ['@acme/ui'],
    });
    assert.match(code, /_nghost-%COMP%/);
    assert.ok(await sheetOf(code, 'Chip'));
  });

  it('leaves a web build alone, where the browser applies the CSS itself', async () => {
    const { code } = transformAngular(source, FILE, {
      platform: 'web',
      libraryStyles: ['@acme/ui'],
    });
    assert.match(code, /_nghost-%COMP%/);
    assert.equal(await sheetOf(code, 'Chip'), null);
  });

  it('compiles it with no option at all: every library has its styles', async () => {
    const { code } = transformAngular(source, FILE, { dev: false, platform: 'ios' });
    const sheet = (await sheetOf(code, 'Chip'))!;
    assert.ok(sheet.rules.length > 0);
  });

  it('leaves a package a list leaves out, and every package for `false`: linked, stripped, no sheet', async () => {
    for (const libraryStyles of [['@acme/other'], [], false as const]) {
      const { code } = transformAngular(source, FILE, {
        dev: false,
        platform: 'ios',
        libraryStyles,
      });
      assert.match(code, /ɵɵdefineComponent/);
      assert.doesNotMatch(code, /ɵnativeStyles/, JSON.stringify(libraryStyles));
    }
  });

  it('warns for what native cannot express, naming the file, the line and the class', async () => {
    const file = '/app/node_modules/x-ui/ui.mjs';
    const hover = partial(
      `import {Component} from '@angular/core';
       @Component({selector: 'x-b', template: '<text>b</text>', styles: ['.b { color: red; -webkit-touch-callout: none }\\n.b:target { color: blue }']})
       export class B {}`,
      file,
    );
    const { result, warnings } = await everyWarning(() =>
      warned(() =>
        transformAngular(hover, file, { dev: false, platform: 'ios', libraryStyles: ['x-ui'] }),
      ),
    );
    const line = hover.slice(0, hover.indexOf('.b { color')).split('\n').length;
    assert.equal(warnings.length, 2);
    assert.match(
      warnings[0]!,
      new RegExp(`^\\[angular-native\\] ${file}:${line} \\(B\\): dropped '-webkit-touch-callout'`),
    );
    assert.match(
      warnings[1]!,
      new RegExp(
        `${file}:${line} \\(B, line 2 of its styles\\): dropped a rule: ':target' is not supported`,
      ),
    );
    assert.deepEqual(
      (await sheetOf(result.code, 'B'))!.rules.map((rule) => rule.declarations),
      [{ color: 'rgb(255, 0, 0)' }],
      'the rest of the rule still applies',
    );
  });

  it('finds the package under a pnpm path, and the one the file is in rather than the one above', async () => {
    const nested =
      '/app/node_modules/.pnpm/@acme+ui@1.0.0/node_modules/@acme/ui/fesm2022/acme-ui.mjs';
    const listed = transformAngular(partial(CHIP, nested), nested, {
      dev: false,
      platform: 'ios',
      libraryStyles: ['@acme/ui'],
    }).code;
    assert.ok(await sheetOf(listed, 'Chip'));

    const inner = '/app/node_modules/@acme/ui/node_modules/x-dep/dep.mjs';
    const dependency = transformAngular(partial(CHIP, inner), inner, {
      dev: false,
      platform: 'ios',
      libraryStyles: ['@acme/ui'],
    }).code;
    assert.equal(
      await sheetOf(dependency, 'Chip'),
      null,
      'a dependency of the library is not the library',
    );
  });

  it("finds a linked workspace package by its package.json's name", async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'linked-ui-'));
    try {
      const lib = path.join(root, 'libs', 'ui');
      mkdirSync(path.join(lib, 'src'), { recursive: true });
      writeFileSync(path.join(lib, 'package.json'), '{ "name": "@acme/linked-ui" }');
      const file = path.join(lib, 'src', 'chip.mjs');
      writeFileSync(file, '');
      const code = transformAngular(partial(CHIP, file), file, {
        dev: false,
        platform: 'ios',
        libraryStyles: ['@acme/linked-ui'],
      }).code;
      assert.ok(await sheetOf(code, 'Chip'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads the CSS as the literal means it, escapes included', async () => {
    const file = '/app/node_modules/x-ui/quoted.mjs';
    const quoted = partial(
      `import {Component} from '@angular/core';
       @Component({selector: 'x-q', template: '<text>q</text>', styles: ['.q[data-k="a b"] {\\n  color: red;\\n}\\n.q::after { content: "\\\\201C" }']})
       export class Q {}`,
      file,
    );
    assert.match(quoted, /\\n/, 'the literal carries escaped line breaks');
    const { result, warnings } = await everyWarning(() =>
      warned(() =>
        transformAngular(quoted, file, { dev: false, platform: 'ios', libraryStyles: ['x-ui'] }),
      ),
    );
    const sheet = (await sheetOf(result.code, 'Q'))!;
    assert.deepEqual(sheet.rules[0]!.declarations, { color: 'rgb(255, 0, 0)' });
    assert.deepEqual(sheet.rules[0]!.compounds[0]!.attributes, [
      { name: 'data-k', operator: 'equal', value: 'a b' },
    ]);
    assert.equal(warnings.length, 1, "the pseudo-element rule is refused, as the app's would be");
    assert.match(warnings[0]!, /pseudo-elements/);
  });

  it('gives each component in a file its own sheet, and one with no styles none', async () => {
    const file = '/app/node_modules/x-ui/pair.mjs';
    const pair = partial(
      `import {Component} from '@angular/core';
       @Component({selector: 'x-a', template: '<text>a</text>', styles: ['.a { color: red }']})
       export class A {}
       @Component({selector: 'x-plain', template: '<text>plain</text>'})
       export class Plain {}
       @Component({selector: 'x-c', template: '<text>c</text>', styles: ['.c { color: blue }', '.d { color: green }']})
       export class C {}`,
      file,
    );
    const { code } = transformAngular(pair, file, {
      dev: false,
      platform: 'ios',
      libraryStyles: ['x-ui'],
    });
    assert.deepEqual(
      (await sheetOf(code, 'A'))!.rules.map((rule) => rule.declarations),
      [{ color: 'rgb(255, 0, 0)' }],
    );
    assert.equal(await sheetOf(code, 'Plain'), null);
    assert.deepEqual(
      (await sheetOf(code, 'C'))!.rules.map((rule) => rule.declarations),
      [{ color: 'rgb(0, 0, 255)' }, { color: 'rgb(0, 128, 0)' }],
    );
  });
});

describe('how the list reaches the transformer', () => {
  /** Our worker in front of a stand-in for Expo's that hands back the options it was given. */
  function worker() {
    const root = mkdtempSync(path.join(tmpdir(), 'library-styles-worker-'));
    const dir = path.join(root, 'node_modules/@expo/metro-config/build/transform-worker');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'transform-worker.js'),
      'module.exports = { transform: (c, p, f, d, options) => options };',
    );
    const ours = require('@ng-native/metro/transform-worker.cjs') as {
      transform(...args: unknown[]): { customTransformOptions?: Record<string, unknown> };
    };
    const upstream = path.relative(root, path.join(dir, 'transform-worker.js'));
    const run = (config: object, options: object) =>
      ours.transform(
        { angularNativeUpstreamTransformer: upstream, ...config },
        root,
        path.join(root, 'app.ts'),
        Buffer.from(''),
        options,
      );
    return { run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  }

  it("the worker puts the preset's list into the bundle's customTransformOptions", () => {
    const { run, cleanup } = worker();
    try {
      const options = run(
        { angularNativeLibraryStyles: ['@acme/ui'] },
        { platform: 'ios', customTransformOptions: { dom: 'kept' } },
      );
      assert.deepEqual(options.customTransformOptions, {
        dom: 'kept',
        angularNativeLibraryStyles: ['@acme/ui'],
      });
    } finally {
      cleanup();
    }
  });

  it('the worker leaves the options alone when the preset recorded no list', () => {
    const { run, cleanup } = worker();
    try {
      const given = { platform: 'ios', customTransformOptions: { dom: 'kept' } };
      assert.equal(run({}, given), given);
      // An empty list is one: no library's styles, which the transformer has to be told.
      assert.deepEqual(run({ angularNativeLibraryStyles: [] }, given), {
        platform: 'ios',
        customTransformOptions: { dom: 'kept', angularNativeLibraryStyles: [] },
      });
    } finally {
      cleanup();
    }
  });

  it('the transformer compiles a listed library from customTransformOptions, end to end', () => {
    const transformer = require('@ng-native/metro/transformer.cjs') as {
      transform(params: object): { ast: object };
    };
    const generate = (require('@babel/generator') as { default: Function }).default;
    const run = (customTransformOptions?: object) =>
      generate(
        transformer.transform({
          filename: FILE,
          src: partial(CHIP, FILE),
          options: { dev: false, platform: 'ios', projectRoot: '/app', customTransformOptions },
          plugins: [],
        }).ast,
      ).code as string;
    assert.match(run({ angularNativeLibraryStyles: ['@acme/ui'] }), /\["ɵnativeStyles"\] = /);
    assert.match(run(undefined), /ɵnativeStyles/, 'no list is every library');
    assert.doesNotMatch(run({ angularNativeLibraryStyles: [] }), /ɵnativeStyles/);
  });
});

/** A library file as ng-packagr builds it (`fixtures/ng-packagr`), linked as a native build would. */
function shipped(name: string, options: { dev?: boolean; libraryStyles?: string[] } = {}) {
  const file = `/app/node_modules/@acme/extras/fesm2022/${name}`;
  const src = readFileSync(new URL(`./fixtures/ng-packagr/${name}`, import.meta.url), 'utf8');
  return warned(() =>
    transformAngular(src, file, {
      dev: false,
      platform: 'ios',
      libraryStyles: ['@acme/extras'],
      ...options,
    }),
  );
}

/** Each warning in full rather than the summary, for as long as `run` takes. */
async function everyWarning<T>(run: () => T | Promise<T>): Promise<T> {
  process.env['ANGULAR_NATIVE_LIBRARY_WARNINGS'] = 'all';
  try {
    return await run();
  } finally {
    delete process.env['ANGULAR_NATIVE_LIBRARY_WARNINGS'];
  }
}

describe("a library's sheet, attached to its definition", () => {
  it('loads a file that quotes a whole declaration in a string, and styles the real one', async () => {
    const { result } = shipped('acme-extras.mjs');
    const docs = await sheetOf(result.code, 'Docs');
    assert.deepEqual(docs?.rules[0]?.declarations, {
      paddingTop: 1,
      paddingRight: 1,
      paddingBottom: 1,
      paddingLeft: 1,
    });
  });

  it('reaches a class a minifier left named only inside its own body', async () => {
    // `var x = class r { static { this.ɵcmp = ...({ type: r }) } }`: `r` is no name outside the
    // class. The linker's own output does not load here (its template functions name `i0` where
    // the file's namespace is `t`), so `i0` is given to it as a linker that named it would.
    const { result } = shipped('acme-extras.min.mjs');
    const mod = await load(`import * as i0 from "@angular/core";\n${result.code}`);
    const card = (mod['Card'] as Record<string, unknown>)['ɵnativeStyles'] as { rules: Rule[] };
    assert.deepEqual(card.rules[0]?.declarations, {
      display: 'flex',
      paddingTop: 4,
      paddingRight: 4,
      paddingBottom: 4,
      paddingLeft: 4,
    });
  });
});

describe("a library's ::before and ::after, in a build told the library is a browser's", () => {
  const BOX = `import {Component} from '@angular/core';
@Component({
  selector: 'acme-box',
  template: '<text>box</text>',
  styles: ['.box::before { content: ""; width: 2px }'],
})
export class Box {}`;
  const source = partial(BOX, FILE);
  const compiled = async (named: string | undefined) => {
    const before = process.env['ANGULAR_NATIVE_LIBRARY_BROWSER'];
    if (named === undefined) delete process.env['ANGULAR_NATIVE_LIBRARY_BROWSER'];
    else process.env['ANGULAR_NATIVE_LIBRARY_BROWSER'] = named;
    try {
      const { result, warnings } = warned(() =>
        transformAngular(source, FILE, {
          dev: false,
          platform: 'ios',
          libraryStyles: ['@acme/ui'],
        }),
      );
      return { sheet: await sheetOf(result.code, 'Box'), warnings };
    } finally {
      if (before === undefined) delete process.env['ANGULAR_NATIVE_LIBRARY_BROWSER'];
      else process.env['ANGULAR_NATIVE_LIBRARY_BROWSER'] = before;
    }
  };

  it('draws them for a library the build names among others', async () => {
    const { sheet } = await compiled('@other/web,@acme/ui');
    const box = sheet!.rules.find((rule) => 'content' in rule.declarations)!;
    assert.deepEqual(box.compounds, [{ classes: ['box'] }, { classes: [], type: '::before' }]);
    assert.deepEqual(box.declarations, { content: '', width: 2 });
  });

  it('drops them, as for any sheet, for a library the build does not name', async () => {
    for (const named of [undefined, '@other/web']) {
      const { sheet, warnings } = await compiled(named);
      assert.equal(sheet, null);
      assert.match(warnings.join('\n'), /pseudo-element/);
    }
  });
});

describe('CSS a library writes that does not parse', () => {
  it('drops that rule with a warning and keeps the rest, as Chrome does', async () => {
    // Chrome 154 drops `.ripple::after:not(:empty)` and applies `.ripple` and `:host`.
    const { result, warnings } = await everyWarning(() => shipped('acme-extras.mjs'));
    const toggle = (await sheetOf(result.code, 'Toggle'))!;
    assert.deepEqual(
      toggle.rules.map((rule) => rule.declarations),
      [
        { paddingTop: 2, paddingRight: 2, paddingBottom: 2, paddingLeft: 2 },
        { color: 'rgb(4, 5, 6)' },
      ],
    );
    const refused = warnings.filter((warning) => warning.includes('(Toggle'));
    assert.equal(refused.length, 1);
    assert.match(
      refused[0]!,
      /acme-extras\.mjs:107 \(Toggle\): dropped a rule that does not parse/,
    );
  });
});

describe('a rule that does not parse, nested in one that does', () => {
  const { compileCss } = require('@ng-native/metro/css/compile.cjs') as {
    compileCss(css: string, name: string, options?: object): { rules: { declarations: object }[] };
  };
  // An example's own sheet: keyframes written inside a rule, which no rule may hold.
  const CSS = [
    '.box {',
    '  @keyframes fade { 0% { opacity: 0 } 100% { opacity: 1 } }',
    '  .hidden { display: none }',
    '  opacity: 0.5;',
    '}',
    '.after { opacity: 0.25 }',
  ].join('\n');

  it('is dropped with a warning, and the rules beside it are kept, as Chrome keeps them', () => {
    const warnings: string[] = [];
    const sheet = compileCss(CSS, 'x-ui', {
      recover: true,
      onUnsupported: (message: string) => warnings.push(message),
    });
    assert.deepEqual(
      sheet.rules
        .map((rule) => rule.declarations)
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      [{ display: 'none' }, { opacity: 0.25 }, { opacity: 0.5 }],
    );
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0]!, /^x-ui:2: dropped a rule that does not parse: .*@keyframes/);
  });

  it('still fails a build that is not told to go on, on the line it is written', () => {
    assert.throws(() => compileCss(CSS, 'app.css'), /app\.css:2: .*@keyframes/);
  });
});

describe('a library declaration this cannot read', () => {
  it('says so, rather than leaving the component unstyled in silence', async () => {
    const file = '/app/node_modules/x-ui/odd.mjs';
    const src = `import * as i0 from "@angular/core";
const SHARED = ":host { color: red }";
export class Odd {
  static ɵcmp = i0.ɵɵngDeclareComponent({ minVersion: "14.0.0", version: "22.2.0", type: Odd, selector: "x-odd", ngImport: i0, template: "", isInline: true, styles: [SHARED] });
}`;
    const { warnings } = await everyWarning(() =>
      warned(() =>
        transformAngular(src, file, { dev: false, platform: 'ios', libraryStyles: ['x-ui'] }),
      ),
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /x-ui\/odd\.mjs:4 \(Odd\): its styles are not a list of strings/);
  });
});

describe('where a warning about a library points', () => {
  it('names the line of the literal, and the line of its styles, when it escapes its line breaks', async () => {
    const file = '/app/node_modules/x-ui/lines.mjs';
    const src = partial(
      `import {Component} from '@angular/core';
       @Component({selector: 'x-l', template: '', styles: ['.k {\\n  display: flex;\\n}\\n.l {\\n  -webkit-touch-callout: none;\\n}\\n']})
       export class L {}`,
      file,
    );
    const line = src.slice(0, src.indexOf('.k {')).split('\n').length;
    const { warnings } = await everyWarning(() =>
      warned(() =>
        transformAngular(src, file, { dev: false, platform: 'ios', libraryStyles: ['x-ui'] }),
      ),
    );
    assert.equal(warnings.length, 1);
    assert.match(
      warnings[0]!,
      new RegExp(
        `lines\\.mjs:${line} \\(L, line 4 of its styles\\): dropped '-webkit-touch-callout'`,
      ),
    );
  });
});

describe('how much a library says', () => {
  it('prints one line a file by default, counting what it dropped and why', () => {
    const { warnings } = shipped('acme-extras.mjs');
    assert.deepEqual(warnings, [
      // Its `:host ::ng-deep` rule is read, and is not among them.
      '[angular-native] @acme/extras (fesm2022/acme-extras.mjs): 3 sheets, 2 declarations and ' +
        'rules dropped: a pseudo-element 1, CSS that does not parse 1. Set ' +
        'ANGULAR_NATIVE_LIBRARY_WARNINGS=all to see each one.',
    ]);
  });

  it('lists each one with ANGULAR_NATIVE_LIBRARY_WARNINGS=all', async () => {
    const { warnings } = await everyWarning(() => shipped('acme-extras.mjs'));
    assert.equal(warnings.length, 2);
    for (const warning of warnings) {
      assert.match(
        warning,
        /^\[angular-native\] \/app\/node_modules\/@acme\/extras\/fesm2022\/acme-extras\.mjs:\d+ \((Card|Toggle)/,
      );
    }
  });

  it('says nothing for a library whose CSS all compiles', () => {
    const { warnings } = warned(() =>
      transformAngular(partial(CHIP, FILE), FILE, {
        dev: false,
        platform: 'ios',
        libraryStyles: ['@acme/ui'],
      }),
    );
    assert.deepEqual(warnings, []);
  });
});

describe("a library file's package, from a path Metro gives relative to the project", () => {
  it('reads the path against the project root, not the directory the build started in', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'relative-ui-'));
    try {
      const lib = path.join(root, 'libs', 'ui', 'dist');
      mkdirSync(path.join(lib, 'fesm2022'), { recursive: true });
      writeFileSync(path.join(lib, 'package.json'), '{ "name": "@acme/relative-ui" }');
      const relative = 'libs/ui/dist/fesm2022/chip.mjs';
      const code = transformAngular(partial(CHIP, relative), relative, {
        dev: false,
        platform: 'ios',
        libraryStyles: ['@acme/relative-ui'],
        projectRoot: root,
      } as never).code;
      assert.notEqual(process.cwd(), root);
      assert.ok(await sheetOf(code, 'Chip'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('a transform worker that does not carry the list', () => {
  it('says the list is not applied when a file arrives without it', () => {
    // What `withAngularNative` leaves for its workers, which a worker it did not install never
    // turns into the transform options. Every library is then styled, the ones left out too.
    const transformer = require('@ng-native/metro/transformer.cjs') as {
      transform(params: object): unknown;
    };
    const run = (filename: string, customTransformOptions?: object) =>
      warned(() =>
        transformer.transform({
          filename,
          src: partial(CHIP, filename),
          options: { dev: false, platform: 'ios', projectRoot: '/app', customTransformOptions },
          plugins: [],
        }),
      ).warnings;
    assert.deepEqual(run(FILE), [], 'no list was given: nothing is missing');
    // An empty one too, which is what `libraryStyles: false` leaves.
    process.env['ANGULAR_NATIVE_LIBRARY_STYLES'] = '';
    try {
      assert.deepEqual(run(FILE, { angularNativeLibraryStyles: [] }), []);
      const missing = run(FILE);
      assert.equal(missing.length, 1);
      assert.match(
        missing[0]!,
        /libraryStyles is set, but .*acme-ui\.mjs arrived without it.*transformerPath/,
      );
      assert.deepEqual(run(FILE), [], 'once a build, not once a file');
    } finally {
      delete process.env['ANGULAR_NATIVE_LIBRARY_STYLES'];
    }
  });
});

describe("an @ng-native package's own components, installed from npm", () => {
  const source = fileURLToPath(new URL('../components/', import.meta.url));
  const root = mkdtempSync(path.join(tmpdir(), 'ng-native-dist-styles-'));
  const dist = path.join(root, 'node_modules/@ng-native/components/dist');
  after(() => rmSync(root, { recursive: true, force: true }));

  /** The file as `ngc` publishes it, transformed for an app that lists no `libraryStyles`. */
  function published(name: string): { code: string; warnings: string[] } {
    if (!existsSync(dist)) {
      runNgc(['-p', 'tsconfig.build.json', '--outDir', dist], source);
    }
    const file = path.join(dist, name);
    const { result, warnings } = warned(() =>
      transformAngular(readFileSync(file, 'utf8'), file, { dev: false, platform: 'ios' }),
    );
    return { code: result.code, warnings };
  }

  /** The sheet the transform put on the one declaration in `code` that has one. */
  function attached(code: string): { rules: (Rule & { condition?: object })[] } {
    const marker = 'd.type["ɵnativeStyles"] = ';
    const start = code.indexOf(marker);
    assert.notEqual(start, -1, 'the declaration carries a sheet');
    const literal = code.slice(start + marker.length, code.indexOf('), d))(', start));
    return JSON.parse(literal);
  }

  it('gives <markdown> its default md-* sheet, light and dark, with no libraryStyles', () => {
    const { code, warnings } = published('markdown.js');
    assert.deepEqual(warnings, []);
    assert.match(code, /ɵɵdefineComponent/, 'the linker still ran');
    const rules = attached(code).rules;
    const classes = new Set(
      rules.flatMap((rule) => rule.compounds.flatMap((c) => (c as { classes: string[] }).classes)),
    );
    // A paragraph has no rule of its own: it takes the document's size from the host.
    for (const name of ['md-h1', 'md-marker', 'md-a', 'md-code', 'md-pre', 'md-table', 'md-img']) {
      assert.ok(classes.has(name), name);
    }
    assert.ok(
      rules.some((rule) => rule.condition !== undefined),
      'the dark scheme rules came along',
    );
  });

  it('gives <touchable-opacity> its pressed opacity and fade, with no libraryStyles', () => {
    const { code, warnings } = published('touchable-opacity.js');
    assert.deepEqual(warnings, []);
    const rules = attached(code).rules as {
      declarations: Record<string, unknown>;
      deferred?: { props: string[] }[];
    }[];
    assert.ok(
      rules.some((rule) => rule.deferred?.some((d) => d.props.includes('opacity'))),
      JSON.stringify(rules),
    );
    assert.ok(
      rules.some((rule) => '$transition' in rule.declarations),
      JSON.stringify(rules),
    );
  });
});
