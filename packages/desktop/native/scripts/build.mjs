#!/usr/bin/env node
/**
 * Builds the desktop host (or only the core and its tests) in the per-user cache, as build.sh does,
 * for a machine without bash: Windows, with clang-cl on the MSVC ABI. Prints the build directory.
 *
 *   build.mjs [node_modules/react-native] [--backend winui|none] [--runtime] [--arch x64|arm64]
 *             [--debug|--release] [--test | --no-tests] [--build-dir <dir>]
 *
 * The compiler is clang-cl and lld-link: `NGN_LLVM` names an LLVM's directory, else the one on
 * PATH, Visual Studio's own (its "C++ Clang tools" component) or `%ProgramFiles%\LLVM`. Visual
 * Studio's environment (the MSVC headers and libraries and the Windows SDK) comes from its
 * vcvarsall, found with vswhere, unless the shell is a developer prompt already.
 *
 * NGN_JOBS caps parallel compiles (default 8), and NGN_KEEP_GOING builds on past a failed step. NGN_FIRST_BUILD_NOTE is printed before a first
 * build, as build.sh prints it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { cacheDir } from '../../bin/host.mjs';
import { codegenLibrary } from './codegen-library.mjs';
import { fetchSources } from './fetch.mjs';
import { takeLock } from './file-lock.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const nativeDir = path.dirname(here);

/**
 * @typedef {{ reactNative: string, backend: 'winui' | 'none', runtime: boolean, arch: 'x64' | 'arm64',
 *   config: 'RelWithDebInfo' | 'Debug' | 'Release', tests: boolean, runTests: boolean, buildDir?: string, libraries: string[] }} BuildOptions
 */

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, arch?: string }} [defaults]
 * @returns {BuildOptions}
 */
export function parseBuildArgs(argv, { cwd = process.cwd(), arch = process.arch } = {}) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      backend: { type: 'string', default: process.platform === 'win32' ? 'winui' : 'none' },
      arch: { type: 'string', default: arch === 'arm64' ? 'arm64' : 'x64' },
      runtime: { type: 'boolean', default: false },
      debug: { type: 'boolean', default: false },
      release: { type: 'boolean', default: false },
      test: { type: 'boolean', default: false },
      'no-tests': { type: 'boolean', default: false },
      'build-dir': { type: 'string' },
      library: { type: 'string', multiple: true, default: [] },
    },
  });
  const backend = oneOf('--backend', values.backend, /** @type {const} */ (['winui', 'none']));
  const tests = testsOf(values);
  return {
    reactNative: reactNativeDir(positionals[0], cwd),
    backend,
    // A backend always has the runtime half.
    runtime: values.runtime || backend !== 'none',
    arch: oneOf('--arch', values.arch, /** @type {const} */ (['x64', 'arm64'])),
    config: configOf(values),
    tests,
    runTests: values.test,
    buildDir: values['build-dir'] && path.resolve(values['build-dir']),
    libraries: values.library.map((dir) => path.resolve(dir)),
  };
}

/**
 * `value` when it is one of `allowed`, else an error naming `flag`'s choices.
 *
 * @template {string} T
 * @param {string} flag @param {string} value @param {readonly T[]} allowed
 * @returns {T}
 */
function oneOf(flag, value, allowed) {
  if (!allowed.includes(/** @type {T} */ (value))) {
    throw new Error(`${flag} takes ${allowed.join(' or ')}, not ${value}`);
  }
  return /** @type {T} */ (value);
}

/**
 * Whether the build has the core tests, refusing --test where --release or --no-tests leaves them
 * out.
 *
 * @param {{ release: boolean, 'no-tests': boolean, test: boolean }} values
 */
function testsOf(values) {
  const tests = !values.release && !values['no-tests'];
  if (values.test && !tests) {
    const by = values['no-tests'] ? '--no-tests' : '--release';
    throw new Error(`--test needs the core tests, which ${by} leaves out`);
  }
  return tests;
}

/** @param {{ release: boolean, debug: boolean }} values @returns {BuildOptions['config']} */
function configOf(values) {
  if (values.release) return 'Release';
  return values.debug ? 'Debug' : 'RelWithDebInfo';
}

/**
 * React Native's folder: the one named, else the one `cwd` resolves.
 *
 * @param {string | undefined} named
 * @param {string} cwd
 */
function reactNativeDir(named, cwd) {
  if (named) return path.resolve(named);
  return path.dirname(
    fileURLToPath(
      import.meta.resolve('react-native/package.json', `file:///${cwd.replace(/\\/g, '/')}/`),
    ),
  );
}

/**
 * Visual Studio's developer environment for a target architecture: the variables vcvarsall sets.
 * A shell that is a developer prompt for that target already (INCLUDE and VSCMD_ARG_TGT_ARCH set)
 * keeps its own.
 *
 * @param {'x64' | 'arm64'} arch
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, string>}
 */
export function visualStudioEnv(arch, env = process.env) {
  if (isDeveloperPrompt(env, arch)) return {};
  const { vswhere, vcvars } = findVisualStudio(env);
  const host = process.arch === 'arm64' ? 'arm64' : 'x64';
  const target = host === arch ? arch : `${host}_${arch}`;
  // vcvarsall needs vswhere on PATH, which its own installer folder is not.
  const searched = `${path.dirname(vswhere)};${env.PATH ?? env.Path ?? ''}`;
  const called = spawnSync(
    'cmd.exe',
    ['/d', '/s', '/c', `"call "${vcvars}" ${target} >nul && set"`],
    {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
      env: { ...env, PATH: searched },
    },
  );
  if (called.status !== 0) throw new Error(`${vcvars} ${target} failed: ${called.stderr}`);
  /** @type {Record<string, string>} */
  const vars = {};
  for (const line of called.stdout.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) vars[line.slice(0, i)] = line.slice(i + 1);
  }
  if (!vars.INCLUDE) throw new Error(`${vcvars} ${target} set no INCLUDE`);
  checkRuntimeLibraries(vars, arch);
  return vars;
}

/**
 * Whether `env` is a developer prompt for `arch` already: INCLUDE and LIB set, for that target.
 *
 * @param {NodeJS.ProcessEnv} env @param {'x64' | 'arm64'} arch
 */
function isDeveloperPrompt(env, arch) {
  return Boolean(env.INCLUDE && env.LIB) && (env.VSCMD_ARG_TGT_ARCH ?? 'x64') === arch;
}

/**
 * Visual Studio's vswhere, and the vcvarsall of its latest install with the MSVC build tools, or
 * an error saying what to install.
 *
 * @param {NodeJS.ProcessEnv} env
 */
function findVisualStudio(env) {
  const programFiles = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!fs.existsSync(vswhere)) {
    throw new Error(
      'Visual Studio 2022 or its Build Tools, with "Desktop development with C++", is not installed.',
    );
  }
  const install = execFileSync(
    vswhere,
    [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property',
      'installationPath',
    ],
    { encoding: 'utf8' },
  ).trim();
  if (!install)
    throw new Error('Visual Studio has no MSVC build tools: add "Desktop development with C++".');
  return { vswhere, vcvars: path.join(install, 'VC', 'Auxiliary', 'Build', 'vcvarsall.bat') };
}

/**
 * Throws when Visual Studio's environment for `arch` has no C runtime to link against: its MSVC
 * libraries for that architecture are a component of their own, which vcvarsall sets up without
 * (the link then fails deep in CMake's first compiler check).
 *
 * @param {Record<string, string | undefined>} vars the environment vcvarsall set
 * @param {'x64' | 'arm64'} arch
 * @param {(file: string) => boolean} [exists]
 */
export function checkRuntimeLibraries(vars, arch, exists = fs.existsSync) {
  const dirs = (vars.LIB ?? '').split(';').filter(Boolean);
  if (dirs.some((dir) => exists(path.join(dir, 'libcmt.lib')))) return;
  const component =
    arch === 'arm64'
      ? '"MSVC v143 - VS 2022 C++ ARM64/ARM64EC build tools" (Microsoft.VisualStudio.Component.VC.Tools.ARM64)'
      : '"MSVC v143 - VS 2022 C++ x64/x86 build tools" (Microsoft.VisualStudio.Component.VC.Tools.x86.x64)';
  throw new Error(
    `Visual Studio has no MSVC libraries for ${arch}, which an ${arch} host links against. Add the ` +
      `component ${component} in the Visual Studio Installer, under Individual components.`,
  );
}

/**
 * The directory holding clang-cl and lld-link.
 *
 * @param {Record<string, string | undefined>} env the build's environment, with Visual Studio's
 */
export function findLlvm(env) {
  const candidates = [];
  if (env.NGN_LLVM) candidates.push(path.join(env.NGN_LLVM, 'bin'), env.NGN_LLVM);
  for (const dir of (env.PATH ?? env.Path ?? '').split(';')) if (dir) candidates.push(dir);
  if (env.VCINSTALLDIR)
    candidates.push(
      path.join(
        env.VCINSTALLDIR,
        'Tools',
        'Llvm',
        process.arch === 'arm64' ? 'ARM64' : 'x64',
        'bin',
      ),
    );
  candidates.push(path.join(env.ProgramFiles ?? 'C:\\Program Files', 'LLVM', 'bin'));
  const found = candidates.find(
    (dir) =>
      fs.existsSync(path.join(dir, 'clang-cl.exe')) &&
      fs.existsSync(path.join(dir, 'lld-link.exe')),
  );
  if (!found) {
    throw new Error(
      'clang-cl was not found: add "C++ Clang tools for Windows" to Visual Studio, install LLVM, or set NGN_LLVM to an LLVM directory.',
    );
  }
  return found;
}

/**
 * react-native through a junction in the cache, so the paths of its sources and of the objects
 * built from them stay under Windows' 260 characters wherever the app installed it. A junction
 * needs no administrator, unlike a symbolic link, and is made again when it points elsewhere.
 *
 * @param {string} cache @param {string} reactNative
 */
export function shortReactNative(cache, reactNative) {
  const target = fs.realpathSync(reactNative);
  const link = path.join(
    cache,
    `rn-${createHash('sha1').update(target).digest('hex').slice(0, 8)}`,
  );
  try {
    if (fs.realpathSync(link) === target) return link;
    fs.rmSync(link, { recursive: false, force: true });
  } catch {
    // None yet.
  }
  fs.mkdirSync(cache, { recursive: true });
  fs.symlinkSync(target, link, 'junction');
  return link;
}

/** A path as CMake lists take it, with `/` between its parts. @param {string} p */
const forwardSlashes = (p) => p.split(path.sep).join('/');

/**
 * @param {string} command @param {string[]} args @param {NodeJS.ProcessEnv} env
 * @param {string} [dir] where it runs, this process's folder for none
 */
function run(command, args, env, dir) {
  const result = spawnSync(command, args, { cwd: dir, env, stdio: ['ignore', 2, 2] });
  if (result.status !== 0)
    throw new Error(`${path.basename(command)} failed (${result.status ?? result.signal})`);
}

/**
 * Visual Studio's environment for \`arch\`, with clang-cl's folder first on the path.
 *
 * @param {'x64' | 'arm64'} arch
 * @returns {NodeJS.ProcessEnv}
 */
function buildEnv(arch) {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, ...visualStudioEnv(arch) };
  // Windows names it Path; a copy keyed PATH as well would leave which one a child reads to chance.
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  for (const key of Object.keys(env))
    if (key.toUpperCase() === 'PATH' && key !== pathKey) delete env[key];
  const llvm = findLlvm({ ...env, PATH: env[pathKey] });
  env[pathKey] = `${llvm};${env[pathKey] ?? ''}`;
  return env;
}

/**
 * The app's linked native code, as NGN_DESKTOP_LINK names it: each linked library's codegen
 * (\`name|dir\`, for NGN_LINK_CODEGEN), the folders of those with Fabric components, which
 * \`libraryDirs\` gains, the link file, and the app's folder, which keys a build folder of its own.
 * Nothing for an app that links none.
 *
 * @param {BuildOptions} options
 * @param {string[]} libraryDirs
 */
function linkedCode(options, libraryDirs) {
  /** @type {string[]} */
  const codegen = [];
  const none = { codegen, link: '', appKey: '' };
  if (!process.env.NGN_DESKTOP_LINK || options.backend === 'none') return none;
  const file = path.resolve(process.env.NGN_DESKTOP_LINK);
  const linked = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (linked.version !== 1) throw new Error(`${file} is version ${linked.version}, not 1`);
  if (linked.libraries.length + linked.appModules.length === 0) return none;
  for (const lib of linked.libraries) {
    const out = codegenLibrary(options.reactNative, lib.dir, { modules: true });
    if (!out) continue;
    codegen.push(`${lib.name}|${forwardSlashes(out)}`);
    // Its Fabric components, when it has any: compiled in and registered like a --library's.
    if (fs.existsSync(path.join(out, 'library.cmake'))) libraryDirs.push(out);
  }
  // The app is link.json's .expo/ng-native-desktop/..: a build folder of its own, so its native
  // code never rebuilds another app's host.
  return {
    codegen,
    link: file,
    appKey: fs.realpathSync(path.join(path.dirname(file), '..', '..')),
  };
}

/**
 * The build's folder: keyed by this install's native sources and the libraries compiled in, as
 * host-dir.sh keys a build, so another checkout or an app with other libraries never rebuilds this
 * one's, or by the app for one with native code of its own.
 *
 * @param {BuildOptions} options
 * @param {string} cache
 * @param {string[]} libraryDirs
 * @param {string} appKey
 */
function buildDirOf(options, cache, libraryDirs, appKey) {
  if (options.buildDir) return options.buildDir;
  const hash = (/** @type {string} */ text) =>
    createHash('sha1').update(text).digest('hex').slice(0, 12);
  const hostFolder = appKey
    ? `a-${hash(appKey)}`
    : `b-${hash(`${[fs.realpathSync(nativeDir), ...libraryDirs].join('\n')}\n`)}`;
  const variant = options.backend === 'none' && options.runtime ? 'none-runtime' : options.backend;
  // Short names: Windows paths stop at 260 characters, which React Native's deepest object files
  // pass under a longer build directory.
  const config = { RelWithDebInfo: 'rel', Debug: 'dbg', Release: 'rls' }[options.config];
  return path.join(cache, 'host', hostFolder, `${variant}-${options.arch}-${config}`);
}

/**
 * CMake's arguments for the build.
 *
 * @param {BuildOptions} options
 * @param {{ buildDir: string, reactNative: string, src: string, libraryDirs: string[], link: string, codegen: string[], hermes: string[] }} parts
 */
function cmakeArgs(options, { buildDir, reactNative, src, libraryDirs, link, codegen, hermes }) {
  const target = options.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const flags =
    options.config === 'RelWithDebInfo'
      ? [
          '-DCMAKE_C_FLAGS_RELWITHDEBINFO=/O2 /Zi /DNDEBUG',
          '-DCMAKE_CXX_FLAGS_RELWITHDEBINFO=/O2 /Zi /DNDEBUG',
        ]
      : [];
  return [
    '--log-level=WARNING',
    '-G',
    'Ninja',
    '-S',
    nativeDir,
    '-B',
    buildDir,
    `-DCMAKE_BUILD_TYPE=${options.config}`,
    '-DCMAKE_C_COMPILER=clang-cl',
    '-DCMAKE_CXX_COMPILER=clang-cl',
    '-DCMAKE_LINKER=lld-link',
    `-DCMAKE_C_COMPILER_TARGET=${target}`,
    `-DCMAKE_CXX_COMPILER_TARGET=${target}`,
    // The static CRT, so the host needs no Visual C++ redistributable.
    '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded$<$<CONFIG:Debug>:Debug>',
    `-DNGN_BACKEND=${options.backend}`,
    `-DNGN_RUNTIME=${options.runtime ? 'ON' : 'OFF'}`,
    `-DRN_DIR=${reactNative}`,
    `-DNGN_SOURCES=${src}`,
    `-DNGN_LIBRARIES=${libraryDirs.map(forwardSlashes).join(';')}`,
    `-DNGN_TESTS=${options.tests ? 'ON' : 'OFF'}`,
    `-DNGN_DESKTOP_LINK=${forwardSlashes(link)}`,
    `-DNGN_LINK_CODEGEN=${codegen.join(';')}`,
    // The Node running this, which the WinUI build runs its App SDK script with.
    `-DNGN_NODE=${process.execPath}`,
    ...flags,
    ...hermes,
  ];
}

/**
 * The core's tests and the backend's, those the build made, each run in the build folder.
 *
 * @param {string} buildDir
 * @param {NodeJS.ProcessEnv} env
 */
function runCoreTests(buildDir, env) {
  for (const test of [
    'ngn_core_tests',
    'ngn_runtime_tests',
    path.join('winui', 'ngn_winui_tests'),
  ]) {
    const exe = path.join(buildDir, `${test}.exe`);
    if (fs.existsSync(exe)) run(exe, [], env, buildDir);
  }
}

/**
 * @param {BuildOptions} options
 * @returns {Promise<string>} the build folder
 */
export async function build(options) {
  const version = JSON.parse(
    fs.readFileSync(path.join(options.reactNative, 'package.json'), 'utf8'),
  ).version;
  const cache = cacheDir(version);
  const src = await fetchSources(options.reactNative);
  const env = buildEnv(options.arch);
  // The libraries whose components the host compiles in (codegen-library.mjs): each --library, and
  // with NGN_DESKTOP_LINK the app's linked ones, as build.sh takes them.
  const libraryDirs = options.libraries.map(
    (dir) => /** @type {string} */ (codegenLibrary(options.reactNative, dir)),
  );
  const { codegen, link, appKey } = linkedCode(options, libraryDirs);
  const buildDir = buildDirOf(options, cache, libraryDirs, appKey);
  const reactNative = shortReactNative(cache, options.reactNative);
  if (process.env.NGN_FIRST_BUILD_NOTE && !fs.existsSync(path.join(buildDir, 'build.ninja'))) {
    console.error(process.env.NGN_FIRST_BUILD_NOTE);
  }

  const release = await takeLock(path.join(buildDir, '.ngn-build-lock.d'), (line) =>
    console.error(`build.mjs: ${line}`),
  );
  try {
    /** @type {string[]} */
    const hermes = [];
    if (options.runtime) {
      const { buildHermes } = await import('./build-hermes.mjs');
      /** @param {'x64' | 'arm64'} arch */
      const hermesDir = (arch) => path.join(cache, `hermes-${arch}`);
      // A cross-build compiles Hermes's own bytecode with this machine's hermesc.
      /** @type {'x64' | 'arm64'} */
      const machine = process.arch === 'arm64' ? 'arm64' : 'x64';
      let hostCompilers = '';
      if (options.arch !== machine) {
        const native = await buildHermes(
          options.reactNative,
          src,
          hermesDir(machine),
          machine,
          buildEnv(machine),
        );
        hostCompilers = path.join(native, 'ImportHostCompilers.cmake');
      }
      const built = await buildHermes(
        options.reactNative,
        src,
        hermesDir(options.arch),
        options.arch,
        env,
        hostCompilers,
      );
      hermes.push(`-DNGN_HERMES_BUILD=${built}`);
    }
    run(
      'cmake',
      cmakeArgs(options, { buildDir, reactNative, src, libraryDirs, link, codegen, hermes }),
      env,
    );
    // NGN_KEEP_GOING builds on past a failure, to see every error at once.
    const keepGoing = process.env.NGN_KEEP_GOING ? ['-k', '0'] : [];
    run('ninja', ['-C', buildDir, '-j', process.env.NGN_JOBS ?? '8', ...keepGoing], env);
    if (options.runTests) runCoreTests(buildDir, env);
  } finally {
    release();
  }
  return buildDir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const dir = await build(parseBuildArgs(process.argv.slice(2)));
    console.log(dir);
  } catch (error) {
    console.error(`build.mjs: ${/** @type {Error} */ (error).message}`);
    process.exit(1);
  }
}
