#!/usr/bin/env node
/**
 * Fetches the pinned sources the desktop host builds against into the per-user cache, as
 * fetch.sh does, for a machine without bash (Windows). The pins are fetch.sh's own, read from it,
 * so the two never disagree; what only Windows needs is pinned here.
 *
 *   fetch.mjs <node_modules/react-native> [--curl]
 *
 * Prints the sources directory.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDir } from '../../bin/host.mjs';
import { takeLock } from './file-lock.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** What only the Windows host needs, which the system provides elsewhere. */
export const WINDOWS_PINS = {
  // SQLite 3.50.4's amalgamation, compiled in as libsqlite3-dev and macOS's SDK provide it.
  SQLITE_URL: 'https://www.sqlite.org/2025/sqlite-amalgamation-3500400.zip',
  SQLITE_SHA256: '1d3049dd0f830a025a53105fc79fd2ab9431aea99e137809d064d8ee8356b032',
  // The same curl release as fetch.sh's CURL_URL, as a zip: Windows' tar reads no xz. Keep the two
  // versions together.
  CURL_ZIP_URL: 'https://curl.se/download/curl-8.23.0.zip',
  CURL_ZIP_SHA256: '85477fe11408471285f38a601e7c6f53470d13be9a5a316919b071ad02e68213',
  // zlib 1.3.1, for curl's decoded bodies: Linux and macOS have the system's.
  ZLIB_URL: 'https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz',
  ZLIB_SHA256: '9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23',
  // python.org's embeddable Python 3.12.10 for this machine, which Hermes's build runs (its
  // xxd.py) and nothing ships: Windows has no Python of its own.
  PYTHON_X64_URL: 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip',
  PYTHON_X64_SHA256: '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3',
  PYTHON_ARM64_URL: 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-arm64.zip',
  PYTHON_ARM64_SHA256: '3065efc3d382d1cda66757ac71ade11904fa6e350f5a97eb74811acd71ba5532',
};

/**
 * The NuGet packages the WinUI backend builds against: the Windows App SDK's metadata, headers and
 * import libraries (its runtime is the framework package the host bootstraps), and C++/WinRT's
 * header generator. Keyed by package id, as `<id>/<version>` and the package's SHA-256.
 */
export const WINDOWS_NUGET = {
  'microsoft.windowsappsdk.base': [
    '2.7.0',
    'a2a858ceacb3a7735ae491837f50f707502efea74d2d3e3f8684cc924f7e6829',
  ],
  'microsoft.windowsappsdk.foundation': [
    '2.7.0',
    '4131660bda7476eef751ce134c9847b5a79e4051809bffbf9dd171f4246afdf8',
  ],
  'microsoft.windowsappsdk.interactiveexperiences': [
    '2.7.0',
    '5df51fd9e30a6093f737698ae8ad4e8d62d87f7081b00aa6a4ea0b893f03e1c2',
  ],
  'microsoft.windowsappsdk.winui': [
    '2.7.0',
    '027ecdc0c51a2d31fd25985616ef2e9438f02ee3e7b6e72fd0601ddb119688b4',
  ],
  'microsoft.windows.cppwinrt': [
    '3.0.260818.1',
    'a8993608ae9263a8288e1a1d9ee2684a5632f4acc59e1e89ddd86b3b889a7367',
  ],
  // The WebView2 the Windows App SDK's WinUI names: its metadata, which WinUI's refers to, and the
  // WebView module's loader.
  'microsoft.web.webview2': [
    '1.0.3719.77',
    '2f6be3a10a1a8d6d1fde986af4131dab344f8181fffe75590824e0f4b037ed73',
  ],
};

/**
 * fetch.sh's pins for one React Native version: its `NAME=value` lines, and the case arm for the
 * version.
 *
 * @param {string} script fetch.sh's text
 * @param {string} version
 * @returns {Record<string, string>}
 */
export function readPins(script, version) {
  /** @type {Record<string, string>} */
  const pins = {};
  const literal = version.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const arm = script.match(new RegExp(`^\\s*${literal}\\)\\n([\\s\\S]*?);;`, 'm'));
  if (!arm) {
    const supported = [...script.matchAll(/^\s*(\d+\.\d+\.\d+)\)$/gm)].map((m) => m[1]);
    throw new Error(
      `react-native ${version} is not supported; this release builds against ${supported.join(' and ')}.`,
    );
  }
  for (const text of [arm[1], script]) {
    for (const m of text.matchAll(/^\s*([A-Z][A-Z0-9_]*)=([^\s$"'`]+)/gm)) {
      pins[m[1]] ??= m[2];
    }
  }
  return pins;
}

/** @param {string} file */
function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * The archive tool: Windows' own bsdtar, which reads zip, bz2 and xz, rather than a GNU tar from
 * Git that reads `C:` as a remote host.
 */
const tar =
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';

/** @param {string} command @param {string[]} args @param {string} [cwd] */
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`);
}

/**
 * @param {string} reactNative
 * @param {{ curl?: boolean, log?: (line: string) => void }} [options]
 * @returns {Promise<string>} the sources directory
 */
export async function fetchSources(
  reactNative,
  { curl = false, log = (line) => console.error(line) } = {},
) {
  const version = JSON.parse(
    fs.readFileSync(path.join(reactNative, 'package.json'), 'utf8'),
  ).version;
  const pins = readPins(fs.readFileSync(path.join(here, 'fetch.sh'), 'utf8'), version);
  const named = fs.readFileSync(path.join(reactNative, 'sdks', '.hermesv1version'), 'utf8').trim();
  if (named !== pins.HERMES_TAG) {
    throw new Error(`react-native names Hermes ${named}, pinned ${pins.HERMES_TAG}`);
  }
  const src = path.join(cacheDir(version), 'src');
  fs.mkdirSync(src, { recursive: true });
  const release = await takeLock(path.join(src, '.fetch-lock.d'), log);
  try {
    /** @param {string} name @param {string} key */
    const fresh = (name, key) => {
      try {
        return fs.readFileSync(path.join(src, `${name}.stamp`), 'utf8').trim() === key;
      } catch {
        return false;
      }
    };
    /** @param {string} name @param {string} key */
    const stamp = (name, key) => fs.writeFileSync(path.join(src, `${name}.stamp`), `${key}\n`);

    /** @param {string} name @param {string} url @param {string} sha @param {string[]} sparse */
    const gitAt = (name, url, sha, ...sparse) => {
      if (fresh(name, sha)) return;
      log(`==> ${name} ${sha.slice(0, 12)}`);
      const tmp = path.join(src, `.${name}.tmp`);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(path.join(src, name), { recursive: true, force: true });
      // core.autocrlf off: the sources keep their line endings, as they do on macOS and Linux.
      run('git', ['init', '-q', tmp]);
      run('git', ['-C', tmp, 'config', 'core.autocrlf', 'false']);
      run('git', ['-C', tmp, 'config', 'core.longpaths', 'true']);
      if (sparse.length > 0) {
        run('git', ['-C', tmp, 'sparse-checkout', 'set', '--no-cone', ...sparse]);
        run('git', ['-C', tmp, 'fetch', '-q', '--depth', '1', '--filter=blob:none', url, sha]);
      } else {
        run('git', ['-C', tmp, 'fetch', '-q', '--depth', '1', url, sha]);
      }
      run('git', ['-C', tmp, '-c', 'advice.detachedHead=false', 'checkout', '-q', 'FETCH_HEAD']);
      const head = execFileSync('git', ['-C', tmp, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim();
      if (head !== sha) throw new Error(`${name} is not at ${sha}`);
      fs.rmSync(path.join(tmp, '.git'), { recursive: true, force: true });
      fs.renameSync(tmp, path.join(src, name));
      stamp(name, sha);
    };

    /** @param {string} url @param {string} sum @param {string} out */
    const download = async (url, sum, out) => {
      let response;
      for (let attempt = 0; ; attempt++) {
        try {
          response = await fetch(url);
          if (response.ok) break;
          throw new Error(`${url}: HTTP ${response.status}`);
        } catch (error) {
          if (attempt === 3) throw error;
        }
      }
      fs.writeFileSync(`${out}.tmp`, Buffer.from(await response.arrayBuffer()));
      if (sha256(`${out}.tmp`) !== sum) {
        fs.rmSync(`${out}.tmp`, { force: true });
        throw new Error(`${url} does not match its pinned SHA-256`);
      }
      fs.renameSync(`${out}.tmp`, out);
    };

    /**
     * An archive's `inner` directory, extracted into `src/name`.
     *
     * @param {string} name @param {string} url @param {string} sum @param {string} inner
     * @param {string[]} [members] only these paths inside the archive
     */
    const archive = async (name, url, sum, inner, members = []) => {
      if (fresh(name, sum)) return;
      log(`==> ${name}`);
      const tmp = path.join(src, `.${name}.tmp`);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(path.join(src, name), { recursive: true, force: true });
      fs.mkdirSync(path.join(tmp, 'x'), { recursive: true });
      const file = path.join(tmp, path.basename(new URL(url).pathname));
      await download(url, sum, file);
      run(tar, ['-xf', file, '-C', path.join(tmp, 'x'), ...members]);
      fs.renameSync(path.join(tmp, 'x', inner), path.join(src, name));
      fs.rmSync(tmp, { recursive: true, force: true });
      stamp(name, sum);
    };

    gitAt(
      'react-native',
      'https://github.com/facebook/react-native',
      pins.RN_SHA,
      'packages/react-native/ReactCxxPlatform',
    );
    gitAt('hermes', 'https://github.com/facebook/hermes', pins.HERMES_SHA);
    gitAt('folly', 'https://github.com/facebook/folly', pins.FOLLY_SHA);
    gitAt('fast_float', 'https://github.com/fastfloat/fast_float', pins.FAST_FLOAT_SHA);
    gitAt('glog', 'https://github.com/google/glog', pins.GLOG_SHA);
    gitAt('fmt', 'https://github.com/fmtlib/fmt', pins.FMT_SHA);
    gitAt(
      'double-conversion',
      'https://github.com/google/double-conversion',
      pins.DOUBLE_CONVERSION_SHA,
    );
    // Boost's headers alone, as fetch.sh takes them.
    await archive('boost', pins.BOOST_URL, pins.BOOST_SHA256, 'boost_1_83_0', [
      'boost_1_83_0/boost',
    ]);

    /** @param {string} name @param {string} url @param {string} sum @param {string} file */
    const single = async (name, url, sum, file) => {
      if (fresh(name, sum)) return;
      log(`==> ${name}`);
      fs.mkdirSync(path.dirname(path.join(src, name, file)), { recursive: true });
      await download(url, sum, path.join(src, name, file));
      stamp(name, sum);
    };
    await single(
      'nlohmann_json',
      pins.NLOHMANN_URL,
      pins.NLOHMANN_SHA256,
      'include/nlohmann/json.hpp',
    );
    await single('doctest', pins.DOCTEST_URL, pins.DOCTEST_SHA256, 'doctest/doctest.h');

    const tools = { src, log, fresh, stamp, download, archive };
    await fetchIcu(tools, pins);
    await fetchCurl(tools, pins, curl);
    await fetchWindowsSources(tools);
    await fetchCodegen(tools, reactNative, version);
  } finally {
    release();
  }
  return src;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [reactNative, ...flags] = process.argv.slice(2);
  if (!reactNative) {
    console.error('usage: fetch.mjs <node_modules/react-native> [--curl]');
    process.exit(2);
  }
  fetchSources(path.resolve(reactNative), { curl: flags.includes('--curl') }).then(
    (src) => console.log(src),
    (error) => {
      console.error(`fetch.mjs: ${error.message}`);
      process.exit(1);
    },
  );
}

/**
 * @typedef {{
 *   src: string,
 *   log: (line: string) => void,
 *   fresh: (name: string, key: string) => boolean,
 *   stamp: (name: string, key: string) => void,
 *   download: (url: string, sum: string, out: string) => Promise<void>,
 *   archive: (name: string, url: string, sum: string, inner: string, members?: string[]) => Promise<void>,
 * }} FetchTools
 */

/**
 * ICU's sources and data, which Linux's Hermes links statically.
 *
 * @param {FetchTools} tools
 * @param {Record<string, string>} pins
 */
async function fetchIcu({ src, log, fresh, stamp, download }, pins) {
  // Linux's Hermes links a static ICU; Windows' uses the system's (build-hermes.mjs).
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    const key = `${pins.ICU_SHA256}-${pins.ICU_DATA_SHA256}`;
    if (!fresh('icu', key)) {
      log('==> icu');
      const tmp = path.join(src, '.icu.tmp');
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(path.join(src, 'icu'), { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      await download(pins.ICU_URL, pins.ICU_SHA256, path.join(tmp, 'icu.tgz'));
      await download(pins.ICU_DATA_URL, pins.ICU_DATA_SHA256, path.join(tmp, 'data.zip'));
      run(tar, ['-xzf', path.join(tmp, 'icu.tgz'), '-C', tmp]);
      // ICU's source archive carries prebuilt data; the data archive's sources replace it.
      fs.rmSync(path.join(tmp, 'icu', 'source', 'data'), { recursive: true, force: true });
      run(tar, ['-xf', path.join(tmp, 'data.zip'), '-C', path.join(tmp, 'icu', 'source')]);
      if (!fs.existsSync(path.join(tmp, 'icu', 'source', 'data', 'locales'))) {
        throw new Error("ICU's data archive has no data/locales");
      }
      fs.renameSync(path.join(tmp, 'icu'), path.join(src, 'icu'));
      fs.rmSync(tmp, { recursive: true, force: true });
      stamp('icu', key);
    }
  }
}

/**
 * curl: Windows' prebuilt one, which must be the release fetch.sh pins, or its sources elsewhere
 * when the build asks for them.
 *
 * @param {FetchTools} tools
 * @param {Record<string, string>} pins
 * @param {boolean} curl
 */
async function fetchCurl({ archive }, pins, curl) {
  if (process.platform === 'win32') {
    if (
      path.basename(WINDOWS_PINS.CURL_ZIP_URL, '.zip') !== path.basename(pins.CURL_URL, '.tar.xz')
    ) {
      throw new Error(
        'fetch.mjs pins another curl than fetch.sh: update CURL_ZIP_URL and its SHA-256',
      );
    }
    await archive(
      'curl',
      WINDOWS_PINS.CURL_ZIP_URL,
      WINDOWS_PINS.CURL_ZIP_SHA256,
      path.basename(WINDOWS_PINS.CURL_ZIP_URL, '.zip'),
    );
  } else if (curl) {
    await archive(
      'curl',
      pins.CURL_URL,
      pins.CURL_SHA256,
      path.basename(pins.CURL_URL, '.tar.xz'),
      ['--exclude=*/tests'],
    );
  }
}

/**
 * What only Windows builds with: Python for Hermes' build, zlib, SQLite and the Windows App SDK's
 * packages.
 *
 * @param {FetchTools} tools
 */
async function fetchWindowsSources({ src, log, fresh, stamp, download, archive }) {
  if (process.platform === 'win32') {
    const pythonArch = process.arch === 'arm64' ? 'ARM64' : 'X64';
    await archive(
      'python',
      WINDOWS_PINS[`PYTHON_${pythonArch}_URL`],
      WINDOWS_PINS[`PYTHON_${pythonArch}_SHA256`],
      '',
    );
    await archive('zlib', WINDOWS_PINS.ZLIB_URL, WINDOWS_PINS.ZLIB_SHA256, 'zlib-1.3.1');
    await archive(
      'sqlite',
      WINDOWS_PINS.SQLITE_URL,
      WINDOWS_PINS.SQLITE_SHA256,
      path.basename(WINDOWS_PINS.SQLITE_URL, '.zip'),
    );
    for (const [id, [version, sum]] of Object.entries(WINDOWS_NUGET)) {
      const name = `nuget/${id}`;
      if (fresh(name.replace('/', '-'), sum)) continue;
      log(`==> ${id} ${version}`);
      const tmp = path.join(src, `.${id}.tmp`);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(path.join(src, name), { recursive: true, force: true });
      fs.mkdirSync(path.join(tmp, 'x'), { recursive: true });
      const file = path.join(tmp, `${id}.zip`);
      await download(
        `https://api.nuget.org/v3-flatcontainer/${id}/${version}/${id}.${version}.nupkg`,
        sum,
        file,
      );
      run(tar, ['-xf', file, '-C', path.join(tmp, 'x')]);
      fs.mkdirSync(path.join(src, 'nuget'), { recursive: true });
      fs.renameSync(path.join(tmp, 'x'), path.join(src, name));
      fs.rmSync(tmp, { recursive: true, force: true });
      stamp(name.replace('/', '-'), sum);
    }
  }
}

/**
 * React Native's own codegen (FBReactNativeSpec's components), generated once for its version.
 *
 * @param {FetchTools} tools
 * @param {string} reactNative
 * @param {string} version
 */
async function fetchCodegen({ src, log, fresh, stamp }, reactNative, version) {
  if (!fresh('codegen', version)) {
    log('==> codegen');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ngn-codegen-'));
    const result = spawnSync(
      process.execPath,
      [
        'scripts/generate-codegen-artifacts.js',
        '-p',
        '.',
        '-t',
        'android',
        '-o',
        tmp,
        '-s',
        'library',
        '-f',
      ],
      { cwd: reactNative, encoding: 'utf8' },
    );
    const jni = path.join(tmp, 'android', 'app', 'build', 'generated', 'source', 'codegen', 'jni');
    if (
      !fs.existsSync(
        path.join(
          jni,
          'react',
          'renderer',
          'components',
          'FBReactNativeSpec',
          'ComponentDescriptors.h',
        ),
      )
    ) {
      log(`${result.stdout ?? ''}${result.stderr ?? ''}`);
      throw new Error("React Native's codegen wrote no FBReactNativeSpec components");
    }
    fs.rmSync(path.join(src, 'codegen'), { recursive: true, force: true });
    fs.mkdirSync(path.join(src, 'codegen'), { recursive: true });
    fs.cpSync(path.join(jni, 'react'), path.join(src, 'codegen', 'react'), { recursive: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    stamp('codegen', version);
  }
}
