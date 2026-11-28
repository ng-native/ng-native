/**
 * Builds Hermes for the Windows host, as build-hermes.sh builds it elsewhere: the static VM
 * (hermesvm_a) and hermesc, Release, with the debugger, into the cache. Unicode comes from
 * Windows' own ICU (HERMES_ENABLE_WIN10_ICU_FALLBACK, Windows 10 1703 and later), so no ICU is
 * built, and Intl is off as on Linux.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { takeLock } from './file-lock.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The version of the CMake options Hermes is built with (hermesTarget). */
export const HERMES_RECIPE = 1;

/**
 * What a Hermes build in `out` was built for, so one built for another architecture, or by an
 * older recipe, is built again. The recipe is the CMake options below: bump HERMES_RECIPE when
 * they change, and only then, since a rebuild takes a long while.
 *
 * @param {'x64' | 'arm64'} arch
 */
export function hermesTarget(arch) {
  return `windows ${arch} recipe ${HERMES_RECIPE}`;
}

/** @param {string} out @param {'x64' | 'arm64'} arch */
export function hermesBuilt(out, arch) {
  try {
    return (
      fs.existsSync(path.join(out, 'lib', 'hermesvm_a.lib')) &&
      fs.readFileSync(path.join(out, 'target'), 'utf8').trim() === hermesTarget(arch)
    );
  } catch {
    return false;
  }
}

/**
 * The CMake options for building Hermes for `arch` on this machine: for another processor than
 * this machine's, CMake is told the target, so Hermes's own checks see it. Boost.Context, which
 * Hermes runs its deep recursion on, is off for arm64: its arm64 sources need Visual Studio's
 * armasm64, and Hermes uses a thread for that recursion without it. The bytecode Hermes compiles
 * as it builds comes from `hostCompilers`, this machine's own Hermes build, as the target's
 * hermesc does not run here.
 *
 * @param {'x64' | 'arm64'} arch
 * @param {string} hostCompilers ImportHostCompilers.cmake of a Hermes built for this machine
 * @param {string} [machine] this machine's architecture, as Node names it
 */
export function crossOptions(arch, hostCompilers, machine = process.arch) {
  if (arch === (machine === 'arm64' ? 'arm64' : 'x64')) return [];
  return [
    '-DCMAKE_SYSTEM_NAME=Windows',
    `-DIMPORT_HOST_COMPILERS=${hostCompilers}`,
    `-DCMAKE_SYSTEM_PROCESSOR=${arch === 'arm64' ? 'ARM64' : 'AMD64'}`,
    ...(arch === 'arm64' ? ['-DHERMES_ALLOW_BOOST_CONTEXT=0'] : []),
  ];
}

/**
 * @param {string} reactNative
 * @param {string} src the fetched sources (fetch.mjs)
 * @param {string} out
 * @param {'x64' | 'arm64'} arch
 * @param {NodeJS.ProcessEnv} env Visual Studio's environment, with clang-cl on PATH
 * @param {string} [hostCompilers] for another architecture than this machine's: crossOptions
 * @returns {Promise<string>} out
 */
export async function buildHermes(reactNative, src, out, arch, env, hostCompilers = '') {
  if (hermesBuilt(out, arch)) return out;
  // One Hermes build at a time for this cache and architecture, checked again once held, so a
  // build that waited uses the Hermes the first one finished.
  const release = await takeLock(`${out}.lock.d`, (line) =>
    console.error(`build-hermes.mjs: ${line}`),
  );
  try {
    if (hermesBuilt(out, arch)) return out;
    fs.rmSync(path.join(out, 'target'), { force: true });
    const target = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
    /** @param {string[]} args */
    const cmake = (args) => {
      const result = spawnSync('cmake', args, { env, stdio: ['ignore', 2, 2] });
      if (result.status !== 0) throw new Error(`cmake ${args[0]} for Hermes failed`);
    };
    cmake([
      '--log-level=ERROR',
      '-G',
      'Ninja',
      '-S',
      path.join(src, 'hermes'),
      '-B',
      out,
      `-DJSI_DIR=${path.join(reactNative, 'ReactCommon', 'jsi')}`,
      '-DCMAKE_BUILD_TYPE=Release',
      '-DCMAKE_C_COMPILER=clang-cl',
      '-DCMAKE_CXX_COMPILER=clang-cl',
      '-DCMAKE_LINKER=lld-link',
      `-DCMAKE_C_COMPILER_TARGET=${target}`,
      `-DCMAKE_CXX_COMPILER_TARGET=${target}`,
      // The host's static C runtime, which every library it links must share.
      '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded',
      '-DCMAKE_POLICY_DEFAULT_CMP0091=NEW',
      '-DHERMES_ENABLE_DEBUGGER=ON',
      '-DHERMES_ENABLE_INTL=OFF',
      '-DHERMES_ENABLE_WIN10_ICU_FALLBACK=ON',
      '-DHERMESVM_HEAP_HV_MODE=HEAP_HV_PREFER32',
      '-DHERMES_ENABLE_TEST_SUITE=OFF',
      '-DHERMES_BUILD_APPLE_FRAMEWORK=OFF',
      '-DHERMES_MSVC_MP=OFF',
      `-DCMAKE_PROJECT_INCLUDE=${path.join(path.dirname(here), 'cmake', 'windows', 'hermes-overrides.cmake')}`,
      // The embeddable Python fetch.mjs pins, for the bytecode Hermes turns into C (xxd.py).
      `-DPython_EXECUTABLE=${path.join(src, 'python', 'python.exe')}`,
      ...crossOptions(arch, hostCompilers),
    ]);
    cmake(['--build', out, '--target', 'hermesvm_a', 'hermesc', '-j', process.env.NGN_JOBS ?? '8']);
    fs.writeFileSync(path.join(out, 'target'), `${hermesTarget(arch)}\n`);
    return out;
  } finally {
    release();
  }
}
