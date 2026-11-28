/**
 * A library's codegen in the cache, as codegen-library.sh writes it, for the Node build (build.mjs):
 * what the host compiles a library's Fabric components (or, with `modules`, its TurboModule spec)
 * from. Answers the folder, or null for `modules` when the library has no spec.
 *
 * A library with a recipe of ours (cmake/libraries/<package>.cmake) is compiled by that recipe,
 * with its codegen beside it when it has components; any other is compiled from its own C++ and
 * the codegen's descriptors. Each answer is keyed by the library's version and folder, so another
 * version or install never reuses it, and written to a staging folder renamed in once whole.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDir } from '../../bin/host.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** @param {string} dir @param {string} name @param {string} stamp */
function keyed(dir, name, stamp) {
  return path.join(dir, `${name}-${createHash('sha1').update(stamp).digest('hex').slice(0, 12)}`);
}

/** @param {string} from @param {string} to */
function publish(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'EPERM') throw error;
    // Another build published it first.
    fs.rmSync(from, { recursive: true, force: true });
  }
}

/**
 * React Native's codegen for `lib`, as Android's, into a temporary folder: the generated
 * components' folder for `name`, and a cleanup.
 *
 * @param {string} reactNative @param {string} lib @param {string} name
 */
function runCodegen(reactNative, lib, name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ngn-codegen-'));
  const result = spawnSync(
    process.execPath,
    [
      'scripts/generate-codegen-artifacts.js',
      '-p',
      lib,
      '-t',
      'android',
      '-o',
      tmp,
      '-s',
      'library',
    ],
    { cwd: reactNative, encoding: 'utf8' },
  );
  return {
    gen: path.join(
      tmp,
      'android',
      'app',
      'build',
      'generated',
      'source',
      'codegen',
      'jni',
      'react',
      'renderer',
      'components',
      name,
    ),
    log: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    done: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

/** The core keeps paths with `/` between their parts, and CMake reads them so. @param {string} p */
const forward = (p) => p.replace(/\\/g, '/');

/**
 * @typedef {{ rn: string, lib: string, cache: string, pkg: { name: string, version: string, codegenConfig?: { name?: string, type?: string } }, named: string, log: (line: string) => void }} LibraryContext
 */

/**
 * @param {string} reactNative
 * @param {string} library the library's folder
 * @param {{ modules?: boolean, log?: (line: string) => void }} [options]
 * @returns {string | null}
 */
export function codegenLibrary(
  reactNative,
  library,
  { modules = false, log = (line) => console.error(line) } = {},
) {
  const rn = fs.realpathSync(reactNative);
  const lib = fs.realpathSync(library);
  const version = JSON.parse(fs.readFileSync(path.join(rn, 'package.json'), 'utf8')).version;
  const pkg = JSON.parse(fs.readFileSync(path.join(lib, 'package.json'), 'utf8'));
  /** @type {LibraryContext} */
  const context = {
    rn,
    lib,
    cache: cacheDir(version),
    pkg,
    named: `${pkg.name}@${pkg.version}`,
    log,
  };
  const recipe = path.join(here, '..', 'cmake', 'libraries', `${pkg.name}.cmake`);
  if (!modules && fs.existsSync(recipe)) return recipeLibrary(context, recipe);
  const name = codegenNameOf(pkg, modules);
  if (!name) return null;
  const stamp = `${context.named} ${lib} 3`;
  const out = keyed(path.join(context.cache, modules ? 'linked' : 'libraries'), name, stamp);
  if (fs.existsSync(path.join(out, 'stamp'))) return out;
  const stage = `${out}.partial.${process.pid}`;
  fs.rmSync(stage, { recursive: true, force: true });
  log(`==> codegen ${context.named}`);
  const run = runCodegen(rn, lib, name);
  try {
    const target = path.join(stage, 'codegen', 'react', 'renderer', 'components', name);
    if (modules && !fs.existsSync(path.join(run.gen, 'ComponentDescriptors.h'))) {
      copyModuleSpecs(context, run, target);
    } else {
      writeComponents(context, run, { name, stage, target });
    }
    fs.writeFileSync(path.join(stage, 'stamp'), `${stamp}\n`);
    publish(stage, out);
    return out;
  } finally {
    run.done();
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * The library's codegen name. A linked library without one has nothing to build (null), and a
 * --library without one is an error.
 *
 * @param {LibraryContext['pkg']} pkg
 * @param {boolean} modules
 */
function codegenNameOf(pkg, modules) {
  const name = pkg.codegenConfig?.name;
  if (!name && !modules) throw new Error(`${pkg.name} has no codegenConfig`);
  return name ?? null;
}

/**
 * A library with a recipe of its own (native/cmake/libraries): its codegen's components, when it
 * has any, and library.cmake naming the recipe.
 *
 * @param {LibraryContext} context
 * @param {string} recipe
 */
function recipeLibrary({ rn, lib, cache, pkg, named, log }, recipe) {
  const stamp = `${named} ${lib} recipe 2`;
  const out = keyed(path.join(cache, 'libraries'), pkg.name, stamp);
  if (fs.existsSync(path.join(out, 'stamp'))) return out;
  const stage = `${out}.partial.${process.pid}`;
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  const config = pkg.codegenConfig;
  const codegenName = config && config.type !== 'modules' ? (config.name ?? '') : '';
  if (codegenName) {
    log(`==> codegen ${named}`);
    const run = runCodegen(rn, lib, codegenName);
    if (!fs.existsSync(path.join(run.gen, 'Props.h'))) {
      log(run.log);
      run.done();
      throw new Error(`the codegen wrote no components for ${named}`);
    }
    fs.cpSync(
      run.gen,
      path.join(stage, 'codegen', 'react', 'renderer', 'components', codegenName),
      { recursive: true },
    );
    run.done();
  }
  fs.writeFileSync(
    path.join(stage, 'library.cmake'),
    [
      `set(NGN_LIBRARY_NAME "${pkg.name}")`,
      `set(NGN_LIBRARY_RECIPE "${forward(fs.realpathSync(recipe))}")`,
      `set(NGN_LIBRARY_PACKAGE_DIR "${forward(lib)}")`,
      `set(NGN_LIBRARY_CODEGEN "${codegenName ? forward(path.join(out, 'codegen')) : ''}")`,
      `set(NGN_LIBRARY_CODEGEN_NAME "${codegenName}")`,
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(stage, 'stamp'), `${stamp}\n`);
  publish(stage, out);
  return out;
}

/**
 * A linked library's TurboModule specs alone, into `target`: it has no components.
 *
 * @param {LibraryContext} context
 * @param {{ gen: string, log: string }} run
 * @param {string} target
 */
function copyModuleSpecs({ named, log }, run, target) {
  const specs = fs.existsSync(run.gen)
    ? fs.readdirSync(run.gen).filter((file) => file.endsWith('JSI.h'))
    : [];
  if (specs.length === 0) {
    log(run.log);
    throw new Error(`the codegen wrote no module spec for ${named}`);
  }
  fs.mkdirSync(target, { recursive: true });
  for (const spec of specs) fs.copyFileSync(path.join(run.gen, spec), path.join(target, spec));
}

/**
 * A library's components: the codegen's output in `target`, and library.cmake naming the
 * library's own C++ folder and its component descriptors.
 *
 * @param {LibraryContext} context
 * @param {{ gen: string, log: string }} run
 * @param {{ name: string, stage: string, target: string }} where
 */
function writeComponents({ lib, named, log }, run, { name, stage, target }) {
  const header = path.join(run.gen, 'ComponentDescriptors.h');
  if (!fs.existsSync(header)) {
    log(run.log);
    throw new Error(`the codegen wrote no components for ${named}`);
  }
  const listed = configDescriptors(lib);
  const descriptors = listed.length > 0 ? listed : headerDescriptors(header);
  fs.cpSync(run.gen, target, { recursive: true });
  fs.writeFileSync(
    path.join(stage, 'library.cmake'),
    [
      `set(NGN_LIBRARY_NAME "${name}")`,
      `set(NGN_LIBRARY_COMMON_DIR "${forward(commonDir(lib, name))}")`,
      `set(NGN_LIBRARY_DESCRIPTORS "${descriptors.join(';')}")`,
      '',
    ].join('\n'),
  );
}

/**
 * The component descriptors react-native.config.js lists for Android, read in a Node of its own:
 * the file is CommonJS, and loading it runs its code. None when it has none or does not load.
 *
 * @param {string} lib
 * @returns {string[]}
 */
function configDescriptors(lib) {
  try {
    const config = path.join(lib, 'react-native.config.js');
    const read = spawnSync(
      process.execPath,
      [
        '-p',
        `JSON.stringify(require(${JSON.stringify(config)}).dependency?.platforms?.android ?? {})`,
      ],
      { encoding: 'utf8' },
    );
    const text = read.status === 0 && read.stdout ? read.stdout : '{}';
    return JSON.parse(text).componentDescriptors ?? [];
  } catch {
    return [];
  }
}

/**
 * The component descriptors the codegen's ComponentDescriptors.h declares.
 *
 * @param {string} header
 */
function headerDescriptors(header) {
  return [
    ...fs.readFileSync(header, 'utf8').matchAll(/^using ([A-Za-z0-9_]*ComponentDescriptor) = /gm),
  ].map((m) => m[1]);
}

/** The folders a library's own component C++ is never in. */
const NOT_COMMON = new Set([
  'node_modules',
  'build',
  'lib',
  'android',
  'ios',
  'apple',
  'macos',
  'windows',
]);

/**
 * The library's own C++ for its components: common/cpp, or the one other folder holding
 * react/renderer/components/<name> outside its platform and build folders. Empty for none.
 *
 * @param {string} lib
 * @param {string} name
 */
function commonDir(lib, name) {
  if (fs.existsSync(path.join(lib, 'common', 'cpp', 'react', 'renderer', 'components', name))) {
    return path.join(lib, 'common', 'cpp');
  }
  const tail = `/react/renderer/components/${name}`;
  /** @param {string} dir @returns {string | null} */
  const find = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || NOT_COMMON.has(entry.name)) continue;
      const at = path.join(dir, entry.name);
      if (forward(at).endsWith(tail)) return at;
      const found = find(at);
      if (found) return found;
    }
    return null;
  };
  const found = find(lib);
  return found ? found.slice(0, -tail.length) : '';
}
