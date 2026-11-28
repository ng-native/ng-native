/**
 * The Angular half of the Metro pipeline, shared by the Metro transformer and the test
 * helper so the two cannot drift.
 *
 * This is a chain, not a replacement: `transformAngularFileSync` compiles templates but
 * leaves TypeScript syntax in its output, so a JS/TS transform still has to run afterwards.
 *
 * `@oxc-angular/vite` is ESM with no `main`, so this relies on Node's require(esm)
 * (Node 22.12+).
 */
const { createHash } = require('node:crypto');
const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs');
const path = require('node:path');
const { unsentEvents } = require('./dom-events.cjs');
const { compileError } = require('./compile-error.cjs');
const { assertTemplateFileParses, assertTemplatesParse } = require('./template-syntax.cjs');
const { compileCss } = require('./css/compile.cjs');
const { nameFaces } = require('./css/font-names.cjs');
const { componentDeclarations } = require('./component-declarations.cjs');
const { hotShape } = require('./hot-shape.cjs');
const {
  compileWithNgp,
  importResolverOf,
  stampOf,
  typeCheckWithNgp,
} = require('./ngp-compile.cjs');
const {
  compileForHmrSync,
  extractComponentMetadataSync,
  linkAngularPackageSync,
  transformAngularFileSync,
} = require('@oxc-angular/vite/api');

const IS_SOURCE = /\.m?tsx?$/;
/**
 * A path with something installed in it. Metro names a file from the project root, so the
 * directory is as often the start of the path as a part of it.
 */
const INSTALLED = /(?:^|[\\/])node_modules[\\/]/;
/** TypeScript that is not a declaration file nor something installed. */
const isAppModule = (filename) => /(?<!\.d)\.[cm]?ts$/.test(filename) && !INSTALLED.test(filename);
const HAS_ANGULAR_DECORATOR = /@(Component|Directive|Pipe|Injectable|NgModule|Service)\s*\(/;
const IS_PARTIAL_COMPILED =
  /ɵɵngDeclare(Component|Directive|Pipe|Injectable|NgModule|Service|Factory)/;
const IS_STYLE = /\.(css|scss|sass|less)$/;

/** Files an Angular component can pull in that are not JavaScript. */
const RESOURCE_EXTENSIONS = ['.html', '.css', '.scss', '.sass', '.less'];

function isResource(filename) {
  return RESOURCE_EXTENSIONS.some((extension) => filename.endsWith(extension));
}

/**
 * A leading-capital element name is kept as written, so `<View>` matches no component's `view`
 * selector and renders as an unregistered element: an empty box on a green build. Angular reads
 * it the same way. Turn it into a build failure, naming the element.
 */
const CAPITALIZED = /ɵɵelement(?:Start)?\(\d+,\s*"([A-Z][\w-]*)"/;

function assertLowercaseElements(code, filename) {
  const capitalized = CAPITALIZED.exec(code);
  if (!capitalized) return;
  throw new Error(
    `${filename}: element <${capitalized[1]}> is capitalized; element names in a template are ` +
      `lowercase, such as <${capitalized[1].toLowerCase()}>.`,
  );
}

/**
 * A binding to a DOM event no device sends compiles and never fires: `(click)` on a `<view>`. Say
 * so at build time, from the table `@ng-native/eslint-plugin` reads, for an app without the lint.
 */
function warnUnsentEvents(code, filename) {
  for (const { where, instead } of unsentEvents(code)) {
    console.warn(
      `[angular-native] ${filename}: ${where} is a DOM event and never fires on a device. ` +
        `Use ${instead}.`,
    );
  }
}

/**
 * A `templateUrl` or `styleUrl` as an import Metro resolves beside the component. Angular reads
 * `'x.html'` as relative, the way it reads `'./x.html'`; an import of `"x.html"` names a package.
 */
function relativeSpecifier(url) {
  return /^\.\.?[\\/]/.test(url) || path.isAbsolute(url) ? url : `./${url}`;
}

/**
 * The templates and stylesheets the last transform of each file read, as absolute paths, for the
 * transform worker to take once it has the result: see `resource-cache.cjs`. A file's import of a
 * stylesheet names what Metro resolves, a platform file or a resolver's replacement, and not
 * always a file at that name, so the cache is told what was read rather than what was imported.
 */
const resourcesRead = new Map();

/** Adds `file` to what the transform of `filename` read. */
function noteRead(filename, file) {
  const read = resourcesRead.get(filename);
  if (read instanceof Set) read.add(file);
  else if (read) read.push(file);
  else resourcesRead.set(filename, [file]);
}

/**
 * The project root of the transform running now, which Metro names a file from. Set as one starts,
 * and read while it runs, which is all at once: the font files a sheet names are read from it.
 */
let transformRoot = process.cwd();

/** What the transform of `filename` read, once: a second ask is empty. */
function takeResourcesRead(filename) {
  const files = [...(resourcesRead.get(filename) ?? [])];
  resourcesRead.delete(filename);
  return files;
}

function readResources(dependencies, filename, root = process.cwd(), resolvedPaths = {}) {
  // Metro names a file relative to the project root, which is not where Metro was started when
  // the project is named on the command line: `expo export apps/mobile`.
  const directory = path.dirname(path.resolve(root, filename));
  const templates = {};
  const styles = {};
  const read = [];
  resourcesRead.set(filename, read);
  for (const dependency of dependencies) {
    const resolved = resolvedPaths[dependency] ?? path.resolve(directory, dependency);
    const content = readFileSync(resolved, 'utf8');
    read.push(resolved);
    if (IS_STYLE.test(dependency)) styles[dependency] = [content];
    else templates[dependency] = content;
  }
  return { templates, styles };
}

/**
 * Empty the `styles: [...]` Angular compiles into a component definition.
 *
 * Nothing reads it. The host that would apply those strings lives in `platform-browser`, which
 * this project does not use, and the styling that does apply comes from the compiled rule set on
 * `ɵnativeStyles`. Left in, it was 8.6% of the canary's emitted component code, and a minifier
 * cannot prove it dead because it is a property of an object handed to a function.
 *
 * Only the definition's own `styles` property, read with a parser (`component-declarations.cjs`):
 * an input whose class field is called `styles` sits in the same definition, and a template's text
 * can read like the property, and both are the component's. The property is emptied rather than
 * removed, because the shape of the definition is Angular's to decide and an absent key and an
 * empty one are not always the same thing. A module that does not parse keeps its CSS: it is only
 * weight, and the bundler reports the syntax error itself.
 */
function stripComponentStyles(code, filename) {
  const declarations = componentDeclarations(code, filename, 'ɵɵdefineComponent') ?? [];
  let out = code;
  for (const { styles } of declarations.sort((a, b) => b.start - a.start)) {
    if (styles?.entries?.length) out = out.slice(0, styles.start) + '[]' + out.slice(styles.end);
  }
  return out;
}

/** Throw the compiler's errors, placed in the template they are about where that can be told. */
function fail(result, src, filename, resources) {
  if (!result.errors.length) return;
  let components = [];
  try {
    components = extractComponentMetadataSync(src, filename);
  } catch {
    // Only used to name the component an error is in; the error itself is the one to report.
  }
  throw compileError(result.errors, filename, src, components, resources?.templates ?? {});
}

const hash = (value) => createHash('sha1').update(value).digest('hex').slice(0, 12);

/**
 * Angular HMR, without Angular's dev server.
 *
 * The compiler can generate the "update metadata" module that `ɵɵreplaceMetadata` expects - a
 * function that re-applies a component's template onto an existing class, re-rendering every
 * live instance. Angular's own wiring fetches that module over HTTP from a Vite middleware
 * (`ɵɵgetReplaceMetadataURL` -> `import(url)`), which Metro and Hermes cannot do.
 *
 * They do not have to. Metro already ships changed modules to the device and re-runs them, so
 * the update function is embedded in the module itself. On re-evaluation the module patches the
 * *original* class, which is the one live views still point at, and calls `module.hot.accept()`
 * so Metro stops bubbling there instead of reloading the app.
 *
 * A template and the inline styles are swapped this way. It decides by comparing two hashes: the
 * template and styles, and the file with every template and inline style removed. When that second
 * one moves, the class itself changed, and the live class is patched from the one the module just
 * defined: see `PATCH`. What cannot be patched falls back to a full reload.
 *
 * An external template or stylesheet is swapped by its own module instead: see `resourceBlock`.
 */
function hmrBlock(src, filename, components, resources, options, warn) {
  components ??= [];

  // The "shape" is everything a metadata swap cannot express: the file with every template and
  // inline style stripped out. If that moves, only a reload can apply the change.
  const shapeSource = withoutSwappable(src, components);

  // A service or a directive has no template to swap, only a class to patch.
  const defs = [
    ...components.map((one) => componentDef(one, src, filename, resources, options, warn)),
    ...plainClasses(src).map(({ className, decorator }) => ({
      className,
      decorator,
      meta: decorator,
      fields: `id: ${JSON.stringify(`${filename}@${className}`)}`,
    })),
  ].filter(Boolean);
  const applies = defs.map((def) => def.apply).filter(Boolean);
  const classes = defs.map((def) => def.className);
  const decorators = defs.map((def) => def.decorator);

  // What a patch cannot apply: see `hot-shape.cjs`. A file that does not parse has nothing to
  // compare, and reloads for any edit that is not a template's or a style's.
  const hot = hotShape(src, filename, classes);
  const functions = hot?.functions ?? [];
  if (!defs.length && !functions.length) return '';
  // A class that names a constant function as it builds an instance holds the function itself,
  // so the two are compared together: an edit to the function is an edit to how it is built.
  const built = (className) => {
    const construction = hot?.construction.get(className);
    if (construction === undefined) return shapeSource;
    const held = [.../** @type {NonNullable<typeof hot>} */ (hot).constants].filter(([name]) =>
      mentions(construction, [name]),
    );
    return construction + held.map(([, text]) => text).join('\n');
  };
  const records = defs.map(
    ({ className, meta, fields }) =>
      `{ ${fields}, type: ${className}, meta: ${JSON.stringify(hash(meta + built(className)))}, ` +
      `body: ${JSON.stringify(hash(hot?.decorators.get(className) ?? src))}, ` +
      `rebind: function (live) { ${className} = live; } }`,
  );
  // A declared function's binding is handed the function that stays, so the file's own code
  // calls that one too. A constant's cannot be, and is reached through the exports alone.
  const handed = functions.map(
    ({ local, exported, declared }) =>
      `{ exported: ${JSON.stringify(exported)}, read: function () { return ${local}; }, ` +
      `write: ${declared ? `function (stays) { ${local} = stays; }` : 'null'} }`,
  );

  return `
if (typeof ngDevMode === "undefined" || ngDevMode) {
${applies.join('\n')}
(function () {
  var registry = (globalThis.__angularNativeHmr ||= new globalThis.Map());
  var pending = (globalThis.__angularNativeHmrPending ||= new globalThis.Map());
  var file = ${JSON.stringify(filename)};
  var shape = ${JSON.stringify(hash(shapeSource))};
  var source = ${JSON.stringify(hash(src))};
  // The templates and stylesheets this module was compiled with: a dev server builds it again when
  // only one of those changed, with its own source as it was, and that is a swap, not a reload.
  var resources = ${JSON.stringify(hash(JSON.stringify(resources ?? null)))};
  var init = ${JSON.stringify(hash(hot?.init ?? shapeSource))};
  var defs = [${records.join(', ')}];
  var functions = [${handed.join(', ')}];
  // Whether what calls these classes asks again after a patch: not a library's, whose methods
  // are called by the thousand and are not what an app edits.
  var watched = ${!INSTALLED.test(filename)};
  var previous = registry.get(file);
  // One line per save, and it says why a reload happened when state gets lost.
  var log = console.log;
${SWAP}${PATCH}
  var reload = false;

  if (!previous) {
    var entry = {
      shape: shape,
      source: source,
      resources: resources,
      types: new globalThis.Map(defs.map(function (d) { return [d.id, d.type]; })),
      templates: new globalThis.Map(defs.map(function (d) { return [d.id, d.template]; })),
      styles: new globalThis.Map(defs.map(function (d) { return [d.id, d.styles]; })),
      metas: new globalThis.Map(defs.map(function (d) { return [d.id, d.meta]; })),
      bodies: new globalThis.Map(defs.map(function (d) { return [d.id, d.body]; })),
      hooks: new globalThis.Map(defs.map(function (d) { return [d.id, hooks(d.type)]; })),
      members: new globalThis.Map(),
      init: init,
      // The exports every module that imported this file holds, which stay the file's exports.
      exports: null,
      cells: [],
      count: functions.length,
    };
    registry.set(file, entry);
    if (typeof module !== "undefined") {
      var exported = functions.some(function (fn) { return fn.exported.length; });
      entry.exports = exported ? kept(module.exports) : module.exports;
    }
    hand(entry);
    defs.forEach(function (d) {
      made(d.type);
      members(entry, d.id, d.type.prototype, d.type.prototype);
    });
    log("[angular-native] hmr registered", file);
    // An external template's module ran before this one, and may know better. After a reload
    // Metro serves this module from its cache, compiled against the template as it was when this
    // file last changed, while the template's own module was re-transformed on the edit.
    //
    // Only when it was compiled against this file as it is, though. If this file is the one that
    // changed, it is the resource's module that Metro served from its cache, holding this
    // component's template and styles from before the edit, and swapping them in would undo it.
    for (var j = 0; j < defs.length; j++) {
      var waiting = pending.get(defs[j].id);
      if (!waiting) continue;
      pending.delete(defs[j].id);
      if (waiting.source !== source) continue;
      swap(entry, waiting, true);
    }
  } else if (previous.source === source && previous.resources === resources && again(previous)) {
    // The update this file has just applied, sent a second time: nothing to do but accept it.
  } else if (previous.source === source && previous.resources === resources) {
    // This module's own code is unchanged, so we were only re-run as the nearest accepting
    // module for a dependency's update. That is not something a template swap can express.
    log("[angular-native] hmr reload: a dependency changed", file);
    reload = true;
  } else if (previous.shape !== shape) {
    if (${patchable(shapeSource, classes, decorators, functions)} && previous.init === init && patchAll(previous)) {
      previous.shape = shape;
      previous.source = source;
      previous.resources = resources;
    } else {
      log("[angular-native] hmr reload: more than a class or a function changed", file);
      reload = true;
    }
  } else {
    previous.source = source;
    previous.resources = resources;
    for (var i = 0; i < defs.length; i++) {
      // Siblings in the same file whose template and styles did not move are simply left alone.
      if (!swap(previous, defs[i])) reload = true;
      previous.bodies.set(defs[i].id, defs[i].body);
    }
    if (reload) log("[angular-native] hmr reload: a template or style could not be swapped", file);
  }

  // Accept only what was actually applied. Accepting an update we could not apply tells Metro the
  // change has landed, so it stops bubbling and never falls back - which is how an edit could ship
  // and change nothing. Leaving it unaccepted lets Metro reload the app itself, at the point it
  // knows the new bundle is ready. Reloading from here instead raced that: the app came back
  // holding the bundle from before the edit.
  if (!reload) {
    var applied = registry.get(file);
    applied.at = Date.now();
    applied.loads = globalThis.__angularNativeHmrLoads;
  }
  if (reload) (globalThis.__angularNativeReload || function () {})(file);
  else if (typeof module !== "undefined") {
    // A module that imports this file for the first time from here on, a lazy route's, is handed
    // the exports everyone else holds, with the live classes on them.
    var kept = registry.get(file).exports;
    if (kept) module.exports = kept;
    if (module.hot) module.hot.accept();
  }
})();
}
`;
}

/**
 * A template with a router outlet in it: a stack's, the tabs', or Angular's own. Rendering it again
 * makes the outlet again, and the screens it held come back beside the ones the router still has:
 * a page with a Back button to itself. So an edit to such a component reloads, which returns to
 * the page it left.
 */
const HOSTS_OUTLET = /<[\w-]*outlet[\s/>]/;

/** One component's part of the hot update, or null when its template cannot be swapped. */
function componentDef(component, src, filename, resources, options, warn) {
  const template = component.template ?? resources?.templates?.[component.templateUrl];
  const update = template === undefined ? null : hotUpdate(template, component, filename, options);
  if (!update) return null;

  const parts = componentParts(component, resources, filename, src);
  const css = parts.map((part) => part.text).join('\n');
  const sheet = componentSheet(css, filename, component.className, options?.platform, parts, warn);
  const decorator = src.slice(
    src.lastIndexOf('@Component', component.spanStart),
    component.spanStart,
  );
  return {
    className: component.className,
    apply: update.apply,
    decorator: withoutLiterals(decorator),
    meta: '',
    fields:
      `id: ${JSON.stringify(update.id)}, ` +
      `template: ${JSON.stringify(hash(template))}, styles: ${JSON.stringify(hash(css))}, ` +
      `sheet: ${sheet ? literal(sheet) : 'null'}, apply: ${update.name}, ` +
      `outlet: ${HOSTS_OUTLET.test(template)}`,
  };
}

/**
 * The decorator properties a hot swap can carry, whose literal values the shape leaves out. A
 * style swaps as the compiled sheet the def carries, a template as its update function.
 */
const SWAPPABLE = /\b(?:template|styles)\s*:\s*/g;

/**
 * The file with the literal value of every swappable property in a component decorator cut out.
 *
 * Cut by position, as written, rather than by searching for the value the compiler read: a
 * template with an escape in it, `'it\'s'`, is not written the way it reads, so a search for it
 * found nothing and every edit to that template reloaded the app. Only the decorator is looked
 * in, from its `@Component` to the class it decorates, so an object of the author's own with a
 * `template` key is still part of the shape.
 */
function withoutSwappable(src, components) {
  let out = '';
  let from = 0;
  for (const component of [...components].sort((a, b) => a.spanStart - b.spanStart)) {
    const decorator = src.lastIndexOf('@Component', component.spanStart);
    if (decorator < from) continue;
    out += src.slice(from, decorator) + withoutLiterals(src.slice(decorator, component.spanStart));
    from = component.spanStart;
  }
  return out + src.slice(from);
}

function withoutLiterals(decorator) {
  let out = '';
  let from = 0;
  SWAPPABLE.lastIndex = 0;
  for (let match = SWAPPABLE.exec(decorator); match; match = SWAPPABLE.exec(decorator)) {
    const at = match.index + match[0].length;
    const end = literalEnd(decorator, at);
    if (end === -1) continue;
    out += decorator.slice(from, at);
    from = end;
    SWAPPABLE.lastIndex = end;
  }
  return out + decorator.slice(from);
}

/**
 * Index just past the string literal, or the array of nothing but string literals, starting at
 * `at`; -1 for anything else, which stays in the shape.
 */
function literalEnd(code, at) {
  if (code[at] !== '[') return stringEnd(code, at);
  for (let i = at + 1; i < code.length;) {
    if (/[\s,]/.test(code[i])) i++;
    else if (code[i] === ']') return i + 1;
    else if ((i = stringEnd(code, i)) === -1) return -1;
  }
  return -1;
}

function stringEnd(code, at) {
  const quote = code[at];
  if (quote !== '"' && quote !== "'" && quote !== '`') return -1;
  for (let i = at + 1; i < code.length; i++) {
    if (code[i] === '\\') i++;
    else if (code[i] === quote) return i + 1;
  }
  return -1;
}

/**
 * Patch one live component from a def, when its template or its sheet moved. Shared by the
 * component's own block and a resource's, so the two cannot disagree about what "moved" means.
 *
 * The sheet is only compared when the def carries one. A component's own block leaves it out of
 * a first registration, because a module served from Metro's cache after a reload cannot tell a
 * stylesheet edit from its stale copy of the old one; it carries it on an update, which only runs
 * when the module was re-transformed and so read every stylesheet as it is now. Swapping the sheet re-applies the template as well, because that is what recreates the views,
 * and a recreated view asks the renderer factory for the component's sheet again.
 */
const SWAP = `
  function swap(entry, def, unmade) {
    var type = entry.types.get(def.id);
    if (!type) return false;
    var template = entry.templates.get(def.id) !== def.template;
    var styles = "sheet" in def && entry.styles.get(def.id) !== def.styles;
    if (!template && !styles) return true;
    // A live view with an outlet would lose its screens; one not yet made has none to lose.
    if (def.outlet && !unmade) return false;
    if (styles) type["ɵnativeStyles"] = def.sheet || undefined;
    console.log("[angular-native] hot " + (template ? "template" : "style") + " swap", def.id);
    try {
      i0.ɵɵreplaceMetadata(type, def.apply, [i0], [], undefined, def.id);
    } catch (error) {
      // The view being rebuilt is already in the tree, half made, and would throw on every
      // change detection from here on. Only a reload gets the screen back.
      console.error("[angular-native] hot swap failed, reloading", def.id, error);
      return false;
    }
    entry.templates.set(def.id, def.template);
    if ("sheet" in def) entry.styles.set(def.id, def.styles);
    return true;
  }
`;

/**
 * Patch one live class from the class its re-run module just defined: a component when more than
 * its template moved (a method, a getter, its `imports` or `host`), a service, or a directive.
 * Not a selector, inputs or outputs, nor a directive's decorator: those reload.
 *
 * The live class is the one every other module imported and every live view points at, so it stays
 * and takes the new one's members: the prototype's, so a live instance runs the edited methods with
 * the state it has, the statics, and the definition, through the same `ɵɵreplaceMetadata` a
 * template swap uses. Its factory makes the new class and hands the instance the live prototype,
 * so a component made after the patch ran the edited constructor and is still an instance of the
 * class everything else holds.
 *
 * A live instance was built by the constructor from before the edit, so an edit to a field or the
 * constructor is not patched at all: `meta` carries both, and a change to it reloads.
 *
 * An exported function is patched too, behind the exports the file's importers hold. What a
 * patched method or function returned is on screen, or in a `computed`, wherever one was called,
 * so each reads a count of patches as it runs, and whatever called it works its value out again.
 *
 * `ɵɵreplaceMetadata` keeps the definition's `directiveDefs` and `pipeDefs` from before, which
 * would drop an edit to `imports`, so they are put on the definition it is about to copy them off.
 */
/** How long after applying an update the same one may arrive again: see `again` in `PATCH`. */
const DUPLICATE_WITHIN = 2000;

const PATCH = `
  var lives = (globalThis.__angularNativeHmrLive ||= new globalThis.WeakMap());
  var makers = (globalThis.__angularNativeHmrMakers ||= new globalThis.WeakMap());
  // Whether this run is the last one over again. Metro sends an edit once for each bundle the
  // file is in, the app's and every lazy route's that has loaded, so a file two routes share runs
  // twice for one save, the second time with the source it has just applied. A dependency's edit
  // looks the same from here, and has to reload: but it comes later, or after a module with no
  // update of its own has run, which counts itself in.
  function again(entry) {
    return Date.now() - entry.at < ${DUPLICATE_WITHIN} && entry.loads === globalThis.__angularNativeHmrLoads;
  }
  // Called from every function and method a patch can change: what is working a value out when
  // it calls one works it out again after a patch. See hot-epoch.ts in @ng-native/platform.
  function read() {
    var hot = globalThis.__angularNativeHot;
    if (hot) hot.read();
  }
  // Make every instance of a class through one factory that stays on it, so a patch can change
  // what it makes.
  function made(type) {
    var first = type["ɵfac"];
    if (!first || makers.has(type)) return;
    makers.set(type, first);
    type["ɵfac"] = function (asked) { return makers.get(type)(asked); };
    // An injectable's definition holds the factory it was defined with.
    if (type["ɵprov"]) type["ɵprov"].factory = type["ɵfac"];
  }
  // The exports a file with functions is imported by: its own, behind a getter each, so that a
  // function can be put in place of the one Metro defined, which nothing can write to. Everything
  // else reads through to the first run's exports, where a class is the live one and a constant
  // the one its importers read.
  function kept(exports) {
    var own = {};
    globalThis.Object.getOwnPropertyNames(exports).forEach(function (key) {
      globalThis.Object.defineProperty(own, key, {
        enumerable: globalThis.Object.getOwnPropertyDescriptor(exports, key).enumerable,
        configurable: true,
        get: function () { return exports[key]; },
      });
    });
    return own;
  }
  // Put each of the file's functions behind one that stays the same function for good and calls
  // the latest: as the file's own binding where that can be written, so its own code calls it, and
  // on the exports its importers hold. A component often keeps an imported function itself, in a
  // field its template calls, and a closure made before an edit keeps the scope it was made in:
  // either way the function they hold is this one.
  function hand(entry) {
    functions.forEach(function (fn, index) {
      var cell = entry.cells[index] || (entry.cells[index] = { latest: null, stays: null });
      cell.latest = fn.read();
      cell.stays ||= function () {
        read();
        return new.target
          ? globalThis.Reflect.construct(cell.latest, arguments, new.target)
          : cell.latest.apply(this, arguments);
      };
      if (fn.write) fn.write(cell.stays);
      if (entry.exports) fn.exported.forEach(function (name) {
        globalThis.Object.defineProperty(entry.exports, name, {
          enumerable: true, configurable: true, writable: true, value: cell.stays,
        });
      });
    });
  }
  // Whether every function can be handed on: a constant is reached through the exports alone.
  function handable(entry) {
    return !!entry.exports || functions.every(function (fn) { return fn.write || !fn.exported.length; });
  }
  // What stays on a prototype for one member, calling the class's latest. Angular keeps a
  // lifecycle hook as the function it found the first time, and a field or a listener may hold a
  // method, so the function that is there has to be there for good.
  function staying(cell, kind, enumerable) {
    if (kind === "method") return {
      configurable: true, writable: true, enumerable: enumerable,
      value: function () { read(); return cell.latest.value.apply(this, arguments); },
    };
    return {
      configurable: true, enumerable: enumerable,
      get: function () { read(); return cell.latest.get ? cell.latest.get.call(this) : undefined; },
      set: function (value) { if (cell.latest.set) cell.latest.set.call(this, value); },
    };
  }
  // Give a live prototype the members of the class the file defines now: its own, the first time.
  // A library's class is not watched and takes them as they are, by the thousand calls a frame.
  function members(entry, id, from, to) {
    var cells = entry.members.get(id) || entry.members.set(id, new globalThis.Map()).get(id);
    globalThis.Reflect.ownKeys(to).forEach(function (key) {
      if (key === "constructor" || globalThis.Object.prototype.hasOwnProperty.call(from, key)) return;
      delete to[key];
      cells.delete(key);
    });
    globalThis.Reflect.ownKeys(from).forEach(function (key) {
      if (key === "constructor") return;
      var now = globalThis.Object.getOwnPropertyDescriptor(from, key);
      var kind = now.get || now.set ? "accessor" : typeof now.value === "function" ? "method" : "value";
      var cell = cells.get(key);
      if (cell && cell.kind === kind) return void (cell.latest = now);
      cells.delete(key);
      if (kind === "value" || !watched) return void globalThis.Object.defineProperty(to, key, now);
      cell = { kind: kind, latest: now };
      cells.set(key, cell);
      globalThis.Object.defineProperty(to, key, staying(cell, kind, now.enumerable));
    });
  }
  // Statics are only ever added to: Angular keeps its own on the live class, and the id a class
  // is injected by is one of them. Its definitions stay the ones other modules read.
  function statics(from, to) {
    var kept = ["prototype", "length", "name", "ɵcmp", "ɵdir", "ɵprov", "ɵfac", "__NG_ELEMENT_ID__"];
    globalThis.Reflect.ownKeys(from).forEach(function (key) {
      if (kept.indexOf(key) < 0) globalThis.Object.defineProperty(to, key, globalThis.Object.getOwnPropertyDescriptor(from, key));
    });
  }
  // The lifecycle hooks a class has. Angular notes which ones when it first renders a view the
  // class is in, so one added or taken away later would never be called, or go on being.
  function hooks(type) {
    return globalThis.Reflect.ownKeys(type.prototype).filter(function (key) {
      return typeof key === "string" && /^ng[A-Z]/.test(key);
    }).sort().join();
  }
  // Whether a patch has to make a component's views again: when what it renders changed, its
  // decorator, template or styles. An edit to what it does, a method or a getter, is on the class
  // already, and whatever called it asks again. A view made again loses what it held, the state
  // of every component in it, so it is only made again when it has to be. A library's components
  // are not watched, and nothing of theirs asks again.
  function rendersAgain(entry, def) {
    return !watched || entry.bodies.get(def.id) !== def.body ||
      entry.templates.get(def.id) !== def.template || entry.styles.get(def.id) !== def.styles;
  }
  function patchable(entry, def) {
    var live = entry.types.get(def.id);
    if (!live) return false;
    var now = def.type["ɵcmp"] || def.type["ɵdir"];
    var was = live["ɵcmp"] || live["ɵdir"];
    // What a template using the class read when it first rendered, and will not read again. A
    // directive's decorator is all of that: its host bindings are made once, with its host.
    var shape = function (d) { return globalThis.JSON.stringify([d.selectors, d.inputs, d.outputs]); };
    if (now && (!was || shape(now) !== shape(was))) return false;
    if (hooks(def.type) !== entry.hooks.get(def.id)) return false;
    // Nor a component with an outlet in it, which rendering again would make again.
    if (def.outlet && rendersAgain(entry, def)) return false;
    // Nor what only runs when an instance is made, which a live one would never see.
    return entry.metas.get(def.id) === def.meta;
  }
  function patch(entry, def) {
    var live = entry.types.get(def.id);
    var next = def.type;
    var make = next["ɵfac"];
    var cmp = next["ɵcmp"];
    console.log("[angular-native] hot class patch", def.id);
    try {
      members(entry, def.id, next.prototype, live.prototype);
      statics(next, live);
      made(live);
      if (make) makers.set(live, function (asked) {
        // A subclass asking for its parent's factory is made as itself.
        if (asked && asked !== live) return make(asked);
        return globalThis.Object.setPrototypeOf(make(), live.prototype);
      });
      if (cmp && rendersAgain(entry, def)) i0.ɵɵreplaceMetadata(live, function () {
        var uses = cmp.directiveDefs;
        // A component in the same file is the class this run defined. Its live class is the one
        // to render, or its instances would belong to a class no later edit reaches.
        live["ɵcmp"].directiveDefs = uses && function () {
          return (typeof uses === "function" ? uses() : uses).map(function (used) {
            var kept = lives.get(used.type);
            return kept ? kept["ɵcmp"] || kept["ɵdir"] : used;
          });
        };
        live["ɵcmp"].pipeDefs = cmp.pipeDefs;
        live["ɵcmp"] = cmp;
      }, [i0], [], undefined, def.id);
    } catch (error) {
      // As for a swap: the view being rebuilt is half made, and only a reload gets it back.
      console.error("[angular-native] hot class patch failed, reloading", def.id, error);
      return false;
    }
    entry.templates.set(def.id, def.template);
    entry.styles.set(def.id, def.styles);
    entry.bodies.set(def.id, def.body);
    return true;
  }
  // Every class in the file, or none: a file half patched is two versions of itself.
  function patchAll(entry) {
    if (!defs.every(function (d) { return patchable(entry, d); })) return false;
    defs.forEach(function (d) { lives.set(d.type, entry.types.get(d.id)); });
    if (!defs.every(function (d) { return patch(entry, d); })) return false;
    // From here the file's own code means the live class by each name: what it injects, queries
    // and makes is what every other module does.
    defs.forEach(function (d) { d.rebind(entry.types.get(d.id)); });
    // A function added or taken away moves the others, and one that cannot be handed on would
    // reach no one.
    if (functions.length !== entry.count || !handable(entry)) return false;
    hand(entry);
    if (functions.length && !defs.length) log("[angular-native] hot function patch", file);
    // Whatever was worked out by calling the code from before the edit is worked out again.
    if (globalThis.__angularNativeHot) globalThis.__angularNativeHot.bump();
    return true;
  }
`;

/**
 * The services and directives a file declares, each with its decorator as written.
 *
 * A pipe is left out, and so reloads: a pure pipe's result is kept by every view that showed it,
 * and nothing would ask the edited one again.
 */
function plainClasses(src) {
  const declared =
    /(@(?:Injectable|Service|Directive)\s*\([\s\S]*?\))\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([\w$]+)/g;
  return [...src.matchAll(declared)].map(([, decorator, className]) => ({ decorator, className }));
}

/**
 * Whether a file's classes can be patched where they are, from its source without its templates
 * and each class's decorator.
 *
 * Not when it reads a `#private` member: a method from the new class cannot read one on an
 * instance the old class made.
 *
 * Not when a decorator names a class or a function of the file outside its `imports`, in
 * `providers` or `hostDirectives`: the definition holds the class this run defined, which is not
 * the one every other module injects by, and the function as it was when the class was defined.
 * `imports` are put right by the patch itself.
 */
function patchable(src, classes, decorators, functions) {
  if (/\.#[A-Za-z_$]/.test(src)) return false;
  const elsewhere = (decorator) => decorator.replace(/\bimports\s*:\s*\[[^\]]*\]/, '');
  // A function a decorator names, a factory in `providers`, is in the definition as it was.
  const held = [...classes, ...functions.map((one) => one.local)];
  return !decorators.some((decorator) => mentions(elsewhere(decorator), held));
}

/** Whether `text` has one of `names` in it as a whole word that is not a member of something. */
function mentions(text, names) {
  if (!names.length) return false;
  return new RegExp(`(?<![\\w$.])(?:${names.map(escaped).join('|')})(?![\\w$])`).test(text);
}

const escaped = (name) => name.replaceAll('$', '\\$');

/**
 * One line, run before the compiled class, that keeps a hot swap from reporting NG0912.
 *
 * Metro applies an update by re-running the whole file, so each component in it is defined a
 * second time with the id it had before, and Angular warns about a collision on every save. It is
 * the same component, about to be patched onto the live class by the HMR block. Only a file that
 * is already registered - an update, not a first load - is quietened, only for its own components,
 * and only until the module has finished running, which is synchronous: the next microtask.
 */
function collisionQuiet(filename, components) {
  const names = JSON.stringify(components.map((component) => `'${component.className}'`));
  return (
    `if ((typeof ngDevMode === "undefined" || ngDevMode) && globalThis.__angularNativeHmr?.has(` +
    `${JSON.stringify(filename)})) { const warn = console.warn; const names = ${names}; ` +
    `console.warn = function (message) { if (typeof message === "string" && ` +
    `message.includes("NG0912") && names.some((name) => message.includes(name))) return; ` +
    `return warn.apply(console, arguments); }; Promise.resolve().then(() => { console.warn = warn; }); }\n`
  );
}

/**
 * The update-metadata function for one component's template, named for it.
 *
 * `errors` holds warnings too, and an aliased `@if` or a `@switch` gets one beside an update that
 * is complete, so only an error means the template did not compile.
 */
function hotUpdate(template, component, filename, options) {
  const result = compileForHmrSync(
    template,
    component.className,
    filename,
    component.styles ?? null,
    options,
  );
  if (result.errors.some((error) => error.severity === 'Error')) return null;
  const name = `${component.className}_ApplyMetadata`;
  return {
    id: result.componentId,
    name,
    apply: result.hmrModule.replace(/export\s+default\s+function\s+\w+/, `function ${name}`),
  };
}

/** Where Metro names files from: the project root it was given, or where it was started. */
const projectRootOf = (options) => options?.projectRoot ?? process.cwd();

/**
 * Reads a component's resource by its url from `directory`: `target` is the one being transformed,
 * whose text is `src`, and every other is read from disk and added to `read`.
 */
function readerBeside(directory, target, src, read) {
  return (url) => {
    const at = path.resolve(directory, url);
    if (at === target) return src;
    read.add(at);
    return readFileSync(at, 'utf8');
  };
}

/**
 * The components that use an external resource, found from the resource's side.
 *
 * Metro hands a transform the one file and nothing about who imports it, so the owners are found
 * the way a reader would: the sources in the project that name it in a `templateUrl` or
 * `styleUrl`. The whole project, not the resource's own directory, because a stylesheet shared by
 * several screens sits above them and each reaches it with `../`; found only beside itself, it
 * carried no update, the edit bubbled to each screen's cached module, and the app reloaded with
 * the old styles.
 */
function ownersOf(resource, root = process.cwd()) {
  // Metro names files relative to the project root, so a relative resource gets its owners named
  // the same way, and everything compares resolved.
  const target = path.resolve(root, resource);
  const name = path.basename(resource);
  const owners = [];

  for (const absolute of sourceFiles(projectRoot(target))) {
    const src = sourceOf(absolute);
    if (!src.includes(name) || !HAS_ANGULAR_DECORATOR.test(src)) continue;

    const file = path.isAbsolute(resource) ? absolute : path.relative(root, absolute);
    const directory = path.dirname(absolute);
    const components = extractComponentMetadataSync(src, file).filter((component) =>
      [component.templateUrl, ...(component.styleUrls ?? [])].some(
        (url) => url && path.resolve(directory, url) === target,
      ),
    );
    if (components.length) owners.push({ file, src, components });
  }
  return owners;
}

/** The project a file is in: the nearest directory above it with a `package.json`. */
function projectRoot(file) {
  for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, 'package.json'))) return directory;
    if (path.dirname(directory) === directory) return path.dirname(file);
  }
}

/** Directories no component lives in: dependencies, native projects and build output. */
const NOT_SOURCE = new Set(['node_modules', 'ios', 'android', 'dist', 'build', 'coverage']);

/** Every source file under a directory, hidden directories and `NOT_SOURCE` left out. */
function* sourceFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!NOT_SOURCE.has(entry.name)) yield* sourceFiles(file);
    } else if (IS_SOURCE.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      yield file;
    }
  }
}

/**
 * Each source read so far, by path, with the time it was modified. A worker lives as long as the
 * dev server, and every resource module asks about every source, so a file is read again only
 * once it has changed.
 */
const SOURCES = new Map();

function sourceOf(file) {
  const { mtimeMs } = statSync(file);
  const known = SOURCES.get(file);
  if (known?.mtimeMs === mtimeMs) return known.src;
  const src = readFileSync(file, 'utf8');
  SOURCES.set(file, { mtimeMs, src });
  return src;
}

/**
 * An external template or stylesheet's own module, which in dev carries the hot update for every
 * component that uses it.
 *
 * Metro re-transforms only the file that changed. A dev server with the preset's middleware
 * compiles the component's module again as well (see `rereadingResources` in `resource-cache.cjs`),
 * but one without it keeps that module with the old template compiled into it, so bubbling the
 * update up to it re-runs the same code, which can only ask for a reload - and the reload serves
 * that same module again. This module is the one Metro always re-transforms, so it recompiles each
 * owning component against the new text and patches the live class through the same swap an inline
 * template takes.
 *
 * It runs before the component's module does, because the component imports it. On first load
 * that means there is nothing registered to patch yet, so it leaves its defs for the component to
 * pick up as it registers - which is also what makes a reload after the edit show the edit.
 */
function resourceBlock(src, resource, options) {
  const warn = buildWarnings();
  const applies = [];
  const defs = [];

  // What this module is made from besides its own text: each component that uses it, and that
  // component's other resources. Metro keys the module on the resource alone, so a dev server
  // started again on a warm cache after one of the others changed would run this module as it
  // was, and it puts back the template or the styles it was compiled with.
  const root = projectRootOf(options);
  const target = path.resolve(root, resource);
  const alsoRead = new Set();
  resourcesRead.set(resource, alsoRead);

  for (const owner of ownersOf(resource, root)) {
    const directory = path.dirname(path.resolve(root, owner.file));
    alsoRead.add(path.resolve(root, owner.file));
    const read = readerBeside(directory, target, src, alsoRead);

    for (const component of owner.components) {
      const template = component.template ?? read(component.templateUrl);
      // This module is the only transform an edit to the template reaches, so a malformed template
      // is placed here by Angular's parser as well.
      if (component.template == null) {
        const at = path.resolve(directory, /** @type {string} */ (component.templateUrl));
        if (at === target) {
          assertTemplateFileParses(template, resource, component.className);
        }
      }
      const resources = {
        styles: Object.fromEntries((component.styleUrls ?? []).map((url) => [url, [read(url)]])),
      };
      const parts = componentParts(component, resources, owner.file, owner.src);
      const css = parts.map((part) => part.text).join('\n');
      const sheet = componentSheet(
        css,
        owner.file,
        component.className,
        options?.platform,
        parts,
        warn,
        false,
        resource,
      );

      const update = hotUpdate(template, component, owner.file, options);
      if (!update) {
        // Loud, unlike a component's own block: this is the only transform the edit reaches, so
        // skipping here would be an edit that ships and does nothing.
        throw new Error(`${resource}: ${component.className}'s template did not compile.`);
      }
      assertLowercaseElements(update.apply, resource);

      applies.push(update.apply);
      defs.push(
        // `source` is the component's file as this update was compiled against, so the component
        // can tell a pending update newer than itself from one older: see `hmrBlock`.
        `{ file: ${JSON.stringify(owner.file)}, id: ${JSON.stringify(update.id)}, ` +
          `source: ${JSON.stringify(hash(owner.src))}, ` +
          `template: ${JSON.stringify(hash(template))}, styles: ${JSON.stringify(hash(css))}, ` +
          `sheet: ${sheet ? literal(sheet) : 'null'}, apply: ${update.name}, ` +
          `outlet: ${HOSTS_OUTLET.test(template)} }`,
      );
    }
  }

  if (!defs.length) {
    // A stylesheet can be global, but a template with nobody beside it is the ceiling above.
    if (resource.endsWith('.html')) {
      console.warn(
        `[angular-native] ${resource}: no component in the project uses it, so an edit to it ` +
          'cannot hot-swap. Save the component that does to pick the edit up.',
      );
    }
    return '';
  }

  return `import * as i0 from "@angular/core";
if (typeof ngDevMode === "undefined" || ngDevMode) {
${applies.join('\n')}
(function () {
  var registry = (globalThis.__angularNativeHmr ||= new Map());
  var pending = (globalThis.__angularNativeHmrPending ||= new Map());
  var resource = ${JSON.stringify(resource)};
  var defs = [${defs.join(', ')}];
${SWAP}
  var reload = false;
  for (var i = 0; i < defs.length; i++) {
    var entry = registry.get(defs[i].file);
    if (!entry) pending.set(defs[i].id, defs[i]);
    else if (!swap(entry, defs[i])) reload = true;
  }

  // As in a component's own block: accept only what was applied.
  if (reload) (globalThis.__angularNativeReload || function () {})(resource);
  else if (typeof module !== "undefined" && module.hot) module.hot.accept();
})();
}
`;
}

/**
 * Compile each component's `styles:` into a rule set and hang it off the class.
 *
 * Angular normally hands `styles` to a SHARED_STYLES_HOST that only platform-browser provides,
 * so on native they are dropped in silence. Compiling here means the CSS costs nothing at
 * runtime, and anything native cannot express is dropped with a build warning that names the
 * file, the line and the reason, instead of doing nothing without a word.
 */
function styleBlock(src, filename, components, resources, platform, warn) {
  const sheets = [];

  for (const component of components ?? []) {
    const parts = componentParts(component, resources, filename, src);
    const css = parts.map((part) => part.text).join('\n');
    const sheet = componentSheet(css, filename, component.className, platform, parts, warn);
    if (sheet) sheets.push({ className: component.className, sheet });
  }

  return sheets;
}

/**
 * Put each sheet on its class as the class is defined, so a module that reads one at its top level
 * (`export const theme = styleSheetOf(ThemeStyles)`) finds it. The sheet is set on the definition
 * the class's own `ɵcmp = ɵɵdefineComponent({ type: X, ... })` returns, through its `type`, as
 * `withLibrarySheets` does. A component whose definition is not found that way (the module does not
 * parse, or the call is not the shape the compiler writes) gets a statement after the module's
 * code instead, which is late for a module-scope read but still in time for any render.
 */
function withSheets(code, filename, sheets) {
  if (!sheets.length) return code;
  const wanted = new Map(sheets.map(({ className, sheet }) => [className, sheet]));
  const declarations = componentDeclarations(code, filename, 'ɵɵdefineComponent') ?? [];
  let out = code;
  for (const declared of declarations.sort((a, b) => b.start - a.start)) {
    if (!wanted.has(declared.type)) continue;
    const call = out.slice(declared.start, declared.end);
    const sheet = literal(wanted.get(declared.type));
    wanted.delete(declared.type);
    out =
      out.slice(0, declared.start) +
      `((d) => ((d.type["ɵnativeStyles"] = ${sheet}), d))(${call})` +
      out.slice(declared.end);
  }
  const late = [...wanted].map(
    ([className, sheet]) => `${className}["ɵnativeStyles"] = ${literal(sheet)};`,
  );
  return late.length ? `${out}\n${late.join('\n')}\n` : out;
}

/**
 * A component's stylesheets, inline and external, each with the file it is in and the line of that
 * file it starts on. An inline sheet's line is where its text is found in the source; a sheet
 * written with an escape in it is not found, and has no line.
 */
function componentParts(component, resources, filename, src) {
  const inline = (component.styles ?? []).map((text) => {
    const at = src ? src.indexOf(text) : -1;
    return { text, file: filename, line: at === -1 ? null : src.slice(0, at).split('\n').length };
  });
  const external = (component.styleUrls ?? []).map((url) => ({
    text: (resources?.styles?.[url] ?? []).join('\n'),
    file: path.join(path.dirname(filename), url),
    line: 1,
  }));
  // In Angular's order: the styleUrl sheets, then the inline styles, which therefore win a tie.
  return [...external, ...inline].filter((part) => part.text);
}

/**
 * Where a line of a component's joined CSS was written: `file:line (Component)`. The sheets are
 * joined one after another, so a line is found by counting through them.
 */
function locator(parts, className) {
  return (line) => {
    const found = partAt(parts, line);
    if (!found) return `${parts[0]?.file ?? ''} (${className})`;
    const { part, offset } = found;
    if (part.line === null) return `${part.file} (${className}, line ${offset + 1} of its styles)`;
    // A literal that escapes its line breaks is one line of the file, however many it holds.
    if (part.exact === false && offset > 0) {
      return `${part.file}:${part.line} (${className}, line ${offset + 1} of its styles)`;
    }
    return `${part.file}:${part.line + offset} (${className})`;
  };
}

/** The sheet a line of a component's joined CSS was written in, and the line's offset in it. */
function partAt(parts, line) {
  let start = 1;
  for (const part of parts) {
    const length = part.text.split('\n').length;
    if (line < start + length) return { part, offset: line - start };
    start += length;
  }
  return null;
}

/**
 * A font's url as `module` requires it. CSS resolves a url() against the sheet it is written in,
 * and the require is in the module that carries the compiled sheet, which for a styleUrl sheet in
 * another directory is somewhere else.
 */
function assetFrom(parts, module) {
  return (url, line) => {
    const sheet = partAt(parts, line)?.part.file;
    if (!sheet || !/^\.\.?\//.test(url)) return url;
    const from = path.dirname(path.resolve(module));
    const file = path.resolve(path.dirname(sheet), url);
    if (path.dirname(path.resolve(sheet)) === from) return url;
    const relative = path.relative(from, file).split(path.sep).join('/');
    return /^\.\.?\//.test(relative) ? relative : `./${relative}`;
  };
}

/**
 * A build warning for each message, printed once however many times a transform compiles the same
 * sheet: a dev build compiles a component's sheet for its hot update as well as for the class.
 */
function buildWarnings() {
  const seen = new Set();
  return (message) => {
    if (seen.has(message)) return;
    seen.add(message);
    console.warn(`[angular-native] ${message}`);
  };
}

/**
 * The compiled sheet for a component's CSS, or null when there is nothing in it to apply.
 *
 * Anything native cannot express is dropped and reported to `warn`, and the rest of its rule
 * still applies. `platform` is the one Metro is bundling for, so a declaration only one platform
 * draws is dropped with a warning in the build for the other; with none, as under a test, the
 * sheet has to suit both. CSS that does not parse fails the build, unless `recover` is set, as
 * it is for a library's: then the rule is dropped and reported like the rest. `module` is the one
 * the sheet is emitted in, which a font's `require` is resolved from. `generated` draws the
 * sheet's `::before` and `::after` boxes, for a library's the build names as a browser's.
 */
function componentSheet(
  css,
  filename,
  className,
  platform,
  parts,
  warn,
  recover = false,
  module = filename,
  generated = false,
) {
  if (!css.trim()) return null;

  // A component of the app's own in a directory named as written for a browser: read as a named
  // library's is, with its rows, and what native has nothing for dropped under a warning where
  // an app's own CSS fails the build.
  const copied = isBrowserSource(filename, sourceRoot);
  const context = `${filename} (${className})`;
  const options = {
    platform,
    ...locating(parts, className, module),
    onUnsupported: warn,
    recover: recover || copied,
    // Its `::before` and `::after`, masks and background images too, as a library's are.
    generated: generated || copied,
  };

  const sheet = compileCss(css, context, options);
  if (sheet.fonts) nameModuleFaces(sheet, module, warn);
  if (!sheet.rules.length && !sheet.fonts) return null;
  return copied ? withRows(sheet) : sheet;
}

/** Where a sheet's rules and assets are read from, where the transform says. */
function locating(parts, className, module) {
  return parts ? { locate: locator(parts, className), asset: assetFrom(parts, module) } : {};
}

/** Name each face a sheet declares by its file, read from where `module` is. */
function nameModuleFaces(sheet, module, warn) {
  const from = path.dirname(path.resolve(transformRoot, module));
  nameFaces(sheet, from, (file) => noteRead(module, file), warn);
}

/** The project the file being transformed is in, which Metro names its files from. */
let sourceRoot;

/**
 * A compiled sheet as source, with its font files as `require`s.
 *
 * Everything in a sheet is data except a font's source: that is a *module*, and a bundler that
 * never sees the `require` never puts the file in the bundle - leaving a font that is simply
 * missing on the device, with nothing anywhere to say why. So the compiler leaves a marker and
 * this turns it into the call, which is the only place that knows it is emitting code.
 */
function literal(sheet) {
  return JSON.stringify(sheet).replace(
    /\{"asset":("(?:[^"\\]|\\.)*")\}/g,
    (_, path) => `require(${path})`,
  );
}

/**
 * Pass one reports templateUrl/styleUrls it could not resolve; the compiler never touches the
 * filesystem itself. Pass two supplies the contents.
 */
function compileTwice(src, filename, compilerOptions) {
  let result = transformAngularFileSync(src, filename, compilerOptions);
  const dependencies = result.dependencies ?? [];

  let resources = null;
  if (dependencies.length) {
    resources = readResources(dependencies, filename, compilerOptions.projectRoot);
    result = transformAngularFileSync(
      src,
      filename,
      compilerOptions,
      /** @type {any} */ (resources),
    );
  }

  // Angular's own parser places a malformed template more exactly than the compiler does.
  if (result.errors?.length) {
    assertTemplatesParse(src, filename, extractComponentMetadataSync(src, filename), resources);
  }
  fail(result, src, filename, resources);
  return { result, dependencies, resources };
}

/**
 * Every Angular library on npm ships partial-compiled; without the linker they fail at runtime,
 * not at build time. A library's component CSS is written for a browser, so only a web build,
 * which has one to read it, or a dev build, which keeps it as the app's own, leaves it in.
 *
 * A library gets what the app's own components get: each component's CSS compiled into the sheet
 * on `ɵnativeStyles`, with what native cannot express dropped under a warning. Every library,
 * unless the app narrowed them with `libraryStyles`: a list is the only ones, and `false` or an
 * empty list is none, whose components then draw with no styles. An `@ng-native/*` package always
 * has its own: its CSS is written for this engine, and an app installing it from npm gets the
 * published, partial-compiled files rather than the sources a workspace compiles as its own.
 */
function link(src, filename, options) {
  const owner = options.platform === 'web' ? null : packageOf(filename, options.projectRoot);
  const listed =
    owner !== null &&
    (owner.name.startsWith('@ng-native/') || styles(options.libraryStyles, owner.name));
  const sheeted = listed ? withLibrarySheets(src, filename, owner, options.platform) : src;
  const { code } = linkAngularPackageSync(
    owner !== null && isBrowsers(owner.name) ? withBrowserElements(sheeted) : sheeted,
    filename,
  );
  const strip = options.dev !== true && options.platform !== 'web';
  return { code: strip ? stripComponentStyles(code, filename) : code, dependencies: [] };
}

/** Whether a library's styles are compiled: every library's, or the ones the app narrowed to. */
const styles = (libraryStyles, name) =>
  libraryStyles === undefined || (Array.isArray(libraryStyles) && libraryStyles.includes(name));

/** Whether `@ng-native/web-compat` was given a library as one written for a browser. */
function isBrowsers(library) {
  const named = process.env['ANGULAR_NATIVE_LIBRARY_BROWSER'];
  return named ? named.split(',').includes(library) : false;
}

/**
 * A file of a library written for a browser, telling the app as it loads which elements are
 * the library's: the element each of its components' and directives' selectors names, as
 * `mat-card-title` is of `mat-card-title, [mat-card-title]`. `@ng-native/web-compat` lays those
 * out as a browser lays a custom element out, and leaves every other the native view it is. An
 * attribute selector names no element: what it is on is an HTML element, or somebody else's.
 *
 * Added after the file's last line, so nothing in it moves.
 *
 * ponytail: every `selector: "..."` in the file is read, not only a declaration's own. One
 * that is something else names an element nothing creates.
 */
function withBrowserElements(src) {
  return src + browserElements(src);
}

/** Whether a file of the app's own is in a directory `@ng-native/web-compat` was given as `sources`. */
function isBrowserSource(filename, root = process.cwd()) {
  const named = process.env['ANGULAR_NATIVE_SOURCE_BROWSER'];
  if (!named) return false;
  // Metro names a file from the project, and a test by where it is.
  const absolute = path.resolve(root, filename);
  // An empty entry, from a separator doubled or left at the end, names no directory.
  return named
    .split(path.delimiter)
    .filter(Boolean)
    .map((directory) => path.normalize(directory))
    .some((directory) =>
      absolute.startsWith(directory.endsWith(path.sep) ? directory : directory + path.sep),
    );
}

/** The element a component with no selector in a browser source is hosted by. */
const BROWSER_HOST = 'ng-browser-component';

/**
 * A browser source's compiled components with no selector hosted by `BROWSER_HOST`. Angular
 * hosts every such component in an `ng-component`, a native one's too, and that one keeps the
 * layout of a native view.
 *
 * ponytail: a sheet's `ng-component` rule no longer matches these hosts, as no library writes one.
 */
const browserHosts = (code) =>
  code.replace(/(\bselectors:\s*\[\s*\[\s*)(["'])ng-component\2/g, `$1$2${BROWSER_HOST}$2`);

/** A file's compiled code, and what it adds to the elements laid out as a browser's, if any. */
function forBrowsers(src, code, filename, root) {
  if (!isBrowserSource(filename, root)) return { code, named: '' };
  return { code: browserHosts(code), named: browserElements(src) };
}

/** What a file's selectors add to the elements the app lays out as a browser's, to end it with. */
function browserElements(src) {
  const names = new Set();
  for (const [, , selector] of src.matchAll(/\bselector:\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
    // Each alternative's own element: no comma is inside the brackets of one before its name.
    for (const part of selector.split(/,(?![^[(]*[\])])/)) {
      const element = /^\s*([A-Za-z][\w-]*)/.exec(part);
      if (element) names.add(element[1].toLowerCase());
    }
  }
  // A component with no selector is hosted by an element of its own: see `browserHosts`.
  for (const [, decorator] of src.matchAll(/@Component\s*\(([\s\S]*?)\bclass\s/g)) {
    // A property of the metadata's, after its brace or a comma, and not words in a template.
    if (!/[{,]\s*selector\s*:/.test(decorator)) names.add(BROWSER_HOST);
  }
  if (!names.size) return '';
  return (
    `\n;(globalThis.ɵngNativeBrowserElements ??= new Set());` +
    `${JSON.stringify([...names])}.forEach((name) => globalThis.ɵngNativeBrowserElements.add(name));\n`
  );
}

/**
 * The npm package a file belongs to, `{ name, file }` with the file's path inside the package, or
 * null when nothing claims it.
 *
 * The last `node_modules/<name>/` on its path, which is also the right one under pnpm
 * (`node_modules/.pnpm/<name>@<version>/node_modules/<name>/`), or else the `name` of the nearest
 * `package.json` above it, which is where a linked workspace package says who it is. Metro names a
 * file relative to the project root, which is not always the directory the build was started in.
 */
function packageOf(filename, root = process.cwd()) {
  const absolute = path.resolve(root, filename).split(path.sep).join('/');
  // The closing slash is looked ahead to, not taken: it opens the next `node_modules` on the path.
  const owners = [...absolute.matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/@.][^/]*)(?=\/)/g)];
  const last = owners[owners.length - 1];
  if (last) return { name: last[1], file: absolute.slice(last.index + last[0].length + 1) };
  const directory = projectRoot(absolute);
  const name = manifestName(directory);
  return name === null ? null : { name, file: path.relative(directory, absolute) };
}

/**
 * Whether a file is one of the framework's own, built from source beside the app: a published
 * `@ng-native/*` package that is not installed, as each is in a workspace that links them. Such
 * a file carries no hot update, and an edit to one reloads. Patched like an app's own, every
 * function of the engine would be called through the function that stays, thousands of times a
 * commit, and a development build would measure the patching and not the engine.
 */
const FRAMEWORKS = new Map();

function isFrameworks(filename, root = process.cwd()) {
  if (INSTALLED.test(filename)) return false;
  const directory = projectRoot(path.resolve(root, filename));
  if (FRAMEWORKS.has(directory)) return FRAMEWORKS.get(directory);
  let own = false;
  try {
    const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
    own = String(manifest.name).startsWith('@ng-native/') && manifest.private !== true;
  } catch {
    // No manifest, or not JSON: nobody's package, and so not the framework's.
  }
  FRAMEWORKS.set(directory, own);
  return own;
}

/** The `name` in a directory's `package.json`, read once per directory, or null without one. */
const MANIFEST_NAMES = new Map();

function manifestName(directory) {
  if (MANIFEST_NAMES.has(directory)) return MANIFEST_NAMES.get(directory);
  let name = null;
  try {
    const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (typeof manifest.name === 'string') name = manifest.name;
  } catch {
    // No manifest, or not JSON: a file nothing claims, which no package name matches.
  }
  MANIFEST_NAMES.set(directory, name);
  return name;
}

/**
 * The file with each `ɵɵngDeclareComponent({ type: X, ..., styles: [...] })` handing X the sheet
 * its CSS compiles to, as `styleBlock` does for a component the compiler sees.
 *
 * Read from the file as shipped, before the linker: the linker shims the CSS for emulated
 * encapsulation, `[_nghost-%COMP%]`, and that `%` is no selector lightningcss can tokenize. The
 * sheet is put on the definition the call returns, through its `type`, rather than on X by name:
 * a minifier leaves a class named only inside its own body (`var a = class r { ... type: r }`),
 * where a statement after it could not reach it. The linker links the call where it stands.
 *
 * A library's CSS is the library's, so a rule in it that does not parse is dropped with a warning,
 * as a browser drops it, where the app's own fails the build. What it drops is summed up in one
 * line for the file unless `ANGULAR_NATIVE_LIBRARY_WARNINGS=all` asks for each one: a library
 * written for a browser drops a great deal, and a thousand lines bury the one that matters.
 */
function withLibrarySheets(src, filename, owner, platform) {
  const declarations = componentDeclarations(src, filename, 'ɵɵngDeclareComponent');
  if (declarations === null) {
    console.warn(
      `[angular-native] ${filename}: does not parse as JavaScript, so ${owner.name}'s ` +
        'components in it have no sheets.',
    );
    return src;
  }

  // Compiled in the file's order, so the warnings are; then spliced in from the end, so each
  // declaration's offsets still hold when its turn comes.
  const report = libraryWarnings(owner);
  const compiled = declarations
    .sort((a, b) => a.start - b.start)
    .map((declared) => ({
      declared,
      sheet: declaredSheet(declared, filename, platform, report.warn, owner.name),
    }))
    .filter(({ sheet }) => sheet);
  report.done(compiled.length);
  let out = src;
  for (const { declared, sheet } of compiled.reverse()) {
    const call = out.slice(declared.start, declared.end);
    out =
      out.slice(0, declared.start) +
      `((d) => ((d.type["ɵnativeStyles"] = ${literal(sheet)}), d))(${call})` +
      out.slice(declared.end);
  }
  return out;
}

/** The sheet one declaration's CSS compiles to, or null, saying why when it cannot be read. */
function declaredSheet(declared, filename, platform, warn, library) {
  const { type, styles } = declared;
  if (!styles) return null;
  if (!styles.entries) {
    console.warn(
      `[angular-native] ${filename}:${styles.line} (${type ?? 'a component'}): its styles are ` +
        'not a list of strings, which is how the Angular compiler writes them, so it has no sheet.',
    );
    return null;
  }
  const parts = styles.entries
    .filter((entry) => entry.value)
    .map((entry) => ({ text: entry.value, file: filename, line: entry.line, exact: entry.exact }));
  if (!parts.length) return null;
  const css = parts.map((part) => part.text).join('\n');
  // Asked for by `@ng-native/web-compat`, for the libraries it names: the sheet is read as the
  // browser it was written for reads it, with its flex containers as rows and its `::before` and
  // `::after` boxes. A library written for native is listed for its styles and not named there.
  const browser = isBrowsers(library);
  const name = type ?? 'a component';
  const sheet = componentSheet(css, filename, name, platform, parts, warn, true, filename, browser);
  return sheet && browser ? withRows(sheet) : sheet;
}

const FLEX = new Set(['flex', 'inline-flex']);
const names = (rule, prop) =>
  prop in rule.declarations ||
  prop in (rule.important ?? {}) ||
  (rule.deferred ?? []).some((deferred) => deferred.props.includes(prop));

/**
 * A library's sheet with its flex containers rows, as the browser it was written for lays them
 * out, in an app that asked for that (`@ng-native/web-compat` does, for the packages it is
 * given as `libraries`). Everywhere else a flex container is a column, and stays one.
 *
 * Each rule that makes a flex container and names no direction gets a rule ahead of it for the
 * same elements with no specificity at all, so a direction named by any rule still wins, as the
 * initial value it stands in for would lose to any.
 */
function withRows(sheet) {
  const rules = [];
  for (const rule of sheet.rules) {
    const flex = FLEX.has(rule.declarations.display) || FLEX.has(rule.important?.display);
    if (flex && !names(rule, 'flexDirection')) {
      const { tokens: _tokens, deferred: _deferred, important: _important, ...matched } = rule;
      rules.push({ ...matched, specificity: 0, declarations: { flexDirection: 'row' } });
    }
    rules.push(rule);
  }
  return { ...sheet, rules };
}

/**
 * Where a library's warnings go: each one, with `ANGULAR_NATIVE_LIBRARY_WARNINGS=all`, or else one
 * line for the file when it is done, counting what was dropped and why.
 */
function libraryWarnings(owner) {
  const every = process.env['ANGULAR_NATIVE_LIBRARY_WARNINGS'] === 'all';
  const seen = new Set();
  return {
    warn(message) {
      if (seen.has(message)) return;
      seen.add(message);
      if (every) console.warn(`[angular-native] ${message}`);
    },
    done(sheets) {
      if (every || !seen.size) return;
      const reasons = new Map();
      for (const message of seen) {
        const reason = reasonOf(message);
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      }
      const counted = [...reasons].sort((a, b) => b[1] - a[1]);
      const named = counted.slice(0, SUMMARISED).map(([reason, count]) => `${reason} ${count}`);
      const rest = counted.length > SUMMARISED ? `, and ${counted.length - SUMMARISED} more` : '';
      console.warn(
        `[angular-native] ${owner.name} (${owner.file}): ${sheets} sheet${sheets === 1 ? '' : 's'}, ` +
          `${seen.size} declaration${seen.size === 1 ? '' : 's'} and rules dropped: ` +
          `${named.join(', ')}${rest}. Set ANGULAR_NATIVE_LIBRARY_WARNINGS=all to see each one.`,
      );
    },
  };
}

/** How many reasons a summary names before it counts the rest. */
const SUMMARISED = 8;

/** What a warning dropped, in a word or two: the property, the selector part, or the kind. */
function reasonOf(message) {
  // A media query's refusal names the sheet again after the place: `dropped a rule: file (X): ...`.
  const what = message
    .slice(message.indexOf('): ') + 3)
    .replace(/^(dropped a (?:rule|selector): )\S.*? \([^)]*\): /, '$1');
  if (what.startsWith('dropped a rule that does not parse')) return 'CSS that does not parse';
  if (/^dropped a (?:rule|selector): pseudo-elements/.test(what)) return 'a pseudo-element';
  const feature = /^dropped a rule: '([^']+)' is not a media feature/.exec(what);
  if (feature) return `@media (${feature[1]})`;
  const named = /^dropped (?:a (?:rule|selector): )?('[^']+')/.exec(what);
  return named ? named[1] : what.split(':')[0];
}

/**
 * @param {string} src
 * @param {string} filename
 * @param {Record<string, any>} [options]
 * @param {(src: string, filename: string, compilerOptions: Record<string, any>) => {
 *   result: { code: string, map?: string },
 *   dependencies: string[],
 *   resources: any,
 * }} [compile]
 * @returns {{ code: string, dependencies: string[], map?: string, mapLineOffset?: number }}
 */
function transformAngular(src, filename, options = {}, compile = compileTwice) {
  sourceRoot = options.projectRoot;
  resourcesRead.delete(filename);
  transformRoot = projectRootOf(options);
  // A template or stylesheet is only in the graph to carry its component's edits: empty in a
  // release build, and the hot update for its owners in a native dev build. A web build - a DOM
  // component's page - has no native hot update to carry, and its stylesheets are a browser's.
  if (isResource(filename)) {
    const hot = options.dev && options.platform !== 'web';
    return { code: hot ? resourceBlock(src, filename, options) : '', dependencies: [] };
  }

  if (IS_SOURCE.test(filename) && HAS_ANGULAR_DECORATOR.test(src)) {
    // `ɵsetClassMetadata` re-emits the decorator's arguments, which means a second copy of every
    // component's CSS, unshimmed, on top of the one in the definition. It exists for TestBed's
    // recompilation APIs, which need a JIT compiler this project does not ship, so in a release
    // build it is pure weight. The call is `ngDevMode`-guarded, but the strings are not.
    // `sourcemap` so a stack trace can be pointed back at the file someone wrote: the compiler
    // moves everything - the decorator block goes, an import arrives, a template becomes
    // instructions - and without a map every line number a device reports is wrong.
    const { platform, ...rest } = options;
    const compilerOptions = {
      emitClassMetadata: options.dev === true,
      sourcemap: true,
      ...rest,
    };

    const { result, dependencies, resources } = compile(src, filename, compilerOptions);
    assertLowercaseElements(result.code, filename);
    // Not guarded: a failure here used to fall back to "no components", which compiled the file
    // with no stylesheet and no HMR block and said nothing. A dropped sheet is the one failure
    // this pipeline exists to make loud.
    const components = extractComponentMetadataSync(src, filename);

    // An external template is not an import, so without an edge Metro would never watch it. The
    // edge does not re-transform this file when the template changes - Metro transforms again
    // only the file that changed - so the template's module carries the update too (see
    // `resourceBlock`), and a cached transform of this file is a miss, and a dev server's module of
    // it is transformed again, once the template has changed (see `resource-cache.cjs`).
    const edges = dependencies
      .map((dependency) => `import ${JSON.stringify(relativeSpecifier(dependency))};\n`)
      .join('');

    // A DOM component in a web view: the browser applies its `styles` as Angular compiled them, so
    // they stay, and none of native's work applies - its sheet would reject what only a browser
    // has, and its hot update reaches for the native renderer.
    if (platform === 'web') {
      return {
        code: edges + result.code,
        dependencies,
        map: result.map,
        mapLineOffset: dependencies.length,
      };
    }
    warnUnsentEvents(result.code, filename);
    const warn = buildWarnings();
    const sheets = styleBlock(src, filename, components, resources, platform, warn);
    const { quiet, hmr } = hotParts(src, filename, components, resources, options, warn);
    // Components copied into the app from a library written for a browser: see `browserElements`.
    const { code, named } = forBrowsers(src, result.code, filename, options.projectRoot);
    // Dev keeps the emitted CSS: the bundle size does not matter there, and the HMR path is
    // easier to reason about when the compiler's output is untouched.
    const compiled = withSheets(
      options.dev === true ? code : stripComponentStyles(code, filename),
      filename,
      sheets,
    );
    return {
      code: edges + quiet + compiled + hmr + named,
      dependencies,
      map: result.map,
      // The resource imports are prepended, so everything the map describes has moved down by
      // however many of them there are. Nothing after the compiler's output shifts a line of it.
      mapLineOffset: (edges + quiet).split('\n').length - 1,
    };
  }

  if (IS_PARTIAL_COMPILED.test(src)) return link(src, filename, options);

  return { code: src + functionsBlock(src, filename, options), dependencies: [] };
}

/**
 * Counts a module with no hot update of its own in as it runs, a table of constants or a route
 * file: when one runs again, the modules that import it know theirs was not a duplicate.
 */
const COUNTS_ITSELF =
  '\n;globalThis.__angularNativeHmrLoads = (globalThis.__angularNativeHmrLoads || 0) + 1;\n';

/** What a development build adds around a compiled file: before its classes, and after. */
function hotParts(src, filename, components, resources, options, warn) {
  if (!options.dev || isFrameworks(filename, options.projectRoot)) return { quiet: '', hmr: '' };
  const block = hmrBlock(src, filename, components, resources, options, warn);
  return {
    quiet: block ? collisionQuiet(filename, components) : '',
    hmr: block || COUNTS_ITSELF,
  };
}

/**
 * The hot update for a module of plain functions, in the app's own source: an edited one is
 * handed to the modules that call it, where the edit used to reload the app. See `PATCH`.
 */
function functionsBlock(src, filename, options) {
  const hot =
    options.dev &&
    options.platform !== 'web' &&
    isAppModule(filename) &&
    !isFrameworks(filename, options.projectRoot);
  return hot ? hmrBlock(src, filename, [], null, options) || COUNTS_ITSELF : '';
}

/**
 * @param {{ code: string, map?: string, resources: { url: string, resolvedPath: string }[] }} result
 * @param {string} filename
 * @param {Record<string, any>} options
 */
function withResources(result, filename, options) {
  const resolvedPaths = Object.fromEntries(
    result.resources.map(({ url, resolvedPath }) => [url, resolvedPath]),
  );
  const urls = Object.keys(resolvedPaths);
  const resources = urls.length
    ? readResources(urls, filename, options.projectRoot, resolvedPaths)
    : null;
  const directory = path.dirname(path.resolve(options.projectRoot ?? process.cwd(), filename));
  const dependencies = urls.map((url) => {
    const relative = path.relative(directory, resolvedPaths[url]).split(path.sep).join('/');
    return relative.startsWith('.') ? relative : `./${relative}`;
  });
  return { result, dependencies, resources };
}

/**
 * @param {string} src
 * @param {string} filename
 * @param {Record<string, any>} [options]
 * @returns {Promise<ReturnType<typeof transformAngular>>}
 */
async function transformAngularWithNgp(src, filename, options = {}) {
  const { typeCheck, tsconfig, ...rest } = options;
  const ngp = { projectRoot: options.projectRoot, tsconfig, typeCheck, dev: options.dev === true };
  if (isResource(filename)) return transformAngular(src, filename, rest);
  let transformed;
  if (IS_SOURCE.test(filename) && HAS_ANGULAR_DECORATOR.test(src)) {
    transformed = await compiledWithNgp(src, filename, ngp, rest);
  } else {
    const checked =
      typeCheck !== false && isCheckedModule(filename) && !IS_PARTIAL_COMPILED.test(src);
    if (!checked) return transformAngular(src, filename, rest);
    await typeCheckWithNgp(src, filename, ngp);
    transformed = transformAngular(src, filename, rest);
  }
  const file = path.resolve(options.projectRoot ?? process.cwd(), filename);
  for (const imported of importedFiles(src, file, importResolverOf(ngp))) {
    noteRead(filename, imported);
  }
  return transformed;
}

const isCheckedModule = (filename) =>
  /(?<!\.d)\.[cm]?tsx?$/.test(filename) && !INSTALLED.test(filename);

/**
 * @param {string} src
 * @param {string} filename
 * @param {Record<string, any>} ngp
 * @param {Record<string, any>} options
 */
async function compiledWithNgp(src, filename, ngp, options) {
  for (let attempt = 1; ; attempt++) {
    const result = await compileWithNgp(src, filename, ngp);
    if (!result) return transformAngular(src, filename, options);
    const transformed = transformAngular(src, filename, options, () =>
      withResources(result, filename, options),
    );
    const current = result.resources.every(
      ({ resolvedPath, stamp }) => stampOf(resolvedPath) === stamp,
    );
    if (current) return transformed;
    if (attempt === 3) {
      throw new Error(`${filename}: a template or stylesheet kept changing while it compiled.`);
    }
  }
}

const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"\n]+)['"]/g;

/** @typedef {(specifier: string, from: string) => string | undefined} Resolve */

/** @param {string} src @param {string} file @param {Resolve} resolve */
function directImports(src, file, resolve) {
  const files = new Set();
  for (const [, specifier] of src.matchAll(IMPORT)) {
    const found = resolve(specifier, file);
    if (found && !INSTALLED.test(found)) files.add(path.resolve(found));
  }
  return files;
}

/** @type {Map<string, { stamp: string | null, resolve: Resolve, imports: Set<string> }>} */
const IMPORTS_OF = new Map();

/** @param {string} file @param {Resolve} resolve */
function importsOf(file, resolve) {
  const stamp = stampOf(file);
  const known = IMPORTS_OF.get(file);
  if (known?.stamp === stamp && known.resolve === resolve) return known.imports;
  let imports = new Set();
  try {
    imports = directImports(readFileSync(file, 'utf8'), file, resolve);
  } catch {
    // Gone since it was imported: what imports it is what fails, on its own transform.
  }
  IMPORTS_OF.set(file, { stamp, resolve, imports });
  return imports;
}

/** @param {string} src @param {string} file @param {Resolve} resolve */
function importedFiles(src, file, resolve) {
  const files = new Set();
  const queue = [...directImports(src, file, resolve)];
  while (queue.length && files.size < 5000) {
    const next = /** @type {string} */ (queue.pop());
    if (files.has(next)) continue;
    files.add(next);
    queue.push(...importsOf(next, resolve));
  }
  return files;
}

module.exports = {
  transformAngular,
  transformAngularWithNgp,
  takeResourcesRead,
  isResource,
};
