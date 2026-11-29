/**
 * `ng-native-desktop package --os windows`: the app as a folder that runs where it is unpacked,
 * and its `.zip`, for each architecture.
 *
 * The folder holds `<name>.exe` (the WinUI host, its manifest naming the Windows App SDK's classes),
 * the Windows App SDK's runtime beside it (self-contained, so nothing is installed first), the
 * bundle compiled to Hermes bytecode, its assets, and `metadata.json`, the keys a macOS app's
 * Info.plist gives the host, which the host reads before JavaScript runs, as a Linux package's does.
 */
import path from 'node:path';

import { desktopAppConfig, hostCapabilities } from './app-config.mjs';
import { prepareHost, readExpoConfig, UsageError } from './host.mjs';
import { decodePng, encodePng, scaleImage } from './png-icon.mjs';

/**
 * @typedef {import('./host.mjs').system} System
 * @typedef {import('./app-config.mjs').DesktopAppConfig} DesktopAppConfig
 * @typedef {'x64' | 'arm64'} WindowsArch
 * @typedef {{ arch: WindowsArch | 'all', format: 'app', output: string }} WindowsPackageCommand
 */

export const WINDOWS_FORMATS = /** @type {const} */ (['app']);

/** The bundle's name beside the host, as metadata.json names it. */
const BUNDLE_FILE = 'main.jsbundle';

/**
 * The build's own files in the host's folder, which a package leaves out: CMake's, the linker's
 * and hermesc, which compiles the bundle and does not run in the app.
 */
const BUILD_ONLY =
  /^(CMakeFiles|cmake_install\.cmake|hermesc\.exe|.*\.(lib|pdb|exp|ilk|manifest|rc|res))$/i;

/** @param {string} name a file in the host's build folder */
export function shipsWithApp(name) {
  return !BUILD_ONLY.test(name);
}

/**
 * The app's name as a file name: what Windows does not allow in one (`<>:"/\|?*`, control
 * characters, a trailing dot or space, a reserved device name) is refused, since the app's
 * executable and its folder are named for it.
 *
 * @param {string} name
 */
export function windowsFileName(name) {
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
  if (/[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) || reserved.test(name)) {
    throw new UsageError(
      `The app name "${name}" is not a Windows file name, and the app's executable is named for ` +
        'it. Change "name" in app.json.',
    );
  }
  return name;
}

/**
 * What the host reads before JavaScript runs, beside the executable.
 *
 * @param {DesktopAppConfig} config
 * @param {{ appId: string, updatesCertificate?: string }} options
 */
export function windowsMetadata(config, { appId, updatesCertificate }) {
  const signing = updatesCertificate
    ? {
        NGNUpdatesCodeSigningCertificate: updatesCertificate,
        NGNUpdatesCodeSigningKeyId: config.updatesCodeSigning?.keyId ?? 'main',
        NGNUpdatesCodeSigningAlg: config.updatesCodeSigning?.alg ?? 'rsa-v1_5-sha256',
      }
    : {};
  const all = {
    CFBundleName: config.name,
    CFBundleIdentifier: appId,
    CFBundleShortVersionString: config.version,
    CFBundleVersion: config.buildNumber,
    NGNBundleFile: BUNDLE_FILE,
    NGNModuleName: 'main',
    NGNDistribution: 'app',
    NGNCapabilities: hostCapabilities(config.options),
    NGNUpdatesURL: config.updatesUrl,
    NGNRuntimeVersion: config.runtimeVersion,
    ...signing,
  };
  const set = Object.entries(all).filter(([, value]) => value !== undefined && value !== null);
  return `${JSON.stringify(Object.fromEntries(set), null, 2)}\n`;
}

/** The sizes Windows draws an app icon at, from a title bar at 100% to a large tile. */
export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

/**
 * An `.ico` of PNG images, one for each size: Windows Vista and later read PNG frames, which
 * keeps the file small and needs no bitmap encoder.
 *
 * @param {{ size: number, png: Uint8Array }[]} images
 */
export function icoFile(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // an icon, not a cursor
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    // 256 does not fit a byte: 0 stands for it.
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4); // planes
    header.writeUInt16LE(32, at + 6); // bits per pixel
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => Buffer.from(png))]);
}

/**
 * The app's icon as an `.ico`, scaled to each size up to its own. Throws a usage error for an
 * icon it cannot read or that is not square.
 *
 * @param {System} sys
 * @param {string} icon
 */
export function windowsIcon(sys, icon) {
  let image;
  try {
    image = decodePng(sys.readBytes(icon));
  } catch (error) {
    throw new UsageError(
      `The icon ${icon} cannot be scaled for Windows: ${error instanceof Error ? error.message : error}. ` +
        'expo.icon should be a square PNG, 1024 pixels a side.',
    );
  }
  if (image.width !== image.height) {
    throw new UsageError(
      `The icon ${icon} is ${image.width} by ${image.height}; Windows icons are square. Make expo.icon square.`,
    );
  }
  return icoFile(
    ICO_SIZES.filter((size) => size <= image.width).map((size) => ({
      size,
      png: encodePng(scaleImage(image, size)),
    })),
  );
}

/** @param {WindowsArch | 'all'} arch */
export function windowsArches(arch) {
  return arch === 'all' ? /** @type {WindowsArch[]} */ (['x64', 'arm64']) : [arch];
}

/** @param {ReturnType<System['run']>} result @param {string} message */
function expectSuccess(result, message) {
  if (result.status !== 0) throw new Error(message);
}

/**
 * The release host for each architecture in `arches`, and this machine's, built first: its
 * hermesc compiles the bundle, and Hermes bytecode does not depend on the architecture, so one
 * compile serves every package. Each host's folder of runtime files, by architecture.
 *
 * @param {System} sys
 * @param {WindowsArch[]} arches
 * @param {import('./host.mjs').ExpoConfig} expo
 * @returns {{ native: WindowsArch, hosts: Map<WindowsArch, string> }}
 */
function prepareWindowsHosts(sys, arches, expo) {
  /** @type {WindowsArch} */
  const native = sys.arch === 'arm64' ? 'arm64' : 'x64';
  const order = [native, ...arches.filter((arch) => arch !== native)];
  /** @type {Map<WindowsArch, string>} */
  const hosts = new Map();
  for (const arch of order) {
    const host = prepareHost(sys, { os: 'windows', arch, release: true, universal: false, expo });
    hosts.set(arch, path.join(host.buildDir, 'winui'));
  }
  return { native, hosts };
}

/**
 * The app's bundle for Windows, compiled to Hermes bytecode with `hermesc`, and its assets, in
 * `staging`.
 *
 * @param {System} sys
 * @param {string} cwd
 * @param {string} staging
 * @param {string} hermesc
 */
function compileBundle(sys, cwd, staging, hermesc) {
  sys.remove(staging);
  const assets = path.join(staging, 'bundle');
  const javascript = path.join(staging, 'main.js');
  const bytecode = path.join(staging, BUNDLE_FILE);
  expectSuccess(
    sys.expo(cwd, [
      'export:embed',
      '--platform',
      'windows',
      '--dev',
      'false',
      '--bundle-output',
      javascript,
      '--assets-dest',
      assets,
    ]),
    'expo export:embed did not bundle the app for windows; the output above says why.',
  );
  expectSuccess(
    sys.run(hermesc, [
      '-emit-binary',
      '-O',
      '-w',
      '-max-diagnostic-width=80',
      '-out',
      bytecode,
      javascript,
    ]),
    'hermesc could not compile the bundle to Hermes bytecode; the output above says why.',
  );
  return { assets, bytecode };
}

/**
 * One architecture's package: the host's runtime files with its executable named for the app, the
 * assets, the bytecode, metadata.json and the icon, in `output/base`, and its `.zip`.
 *
 * @param {System} sys
 * @param {{ from: string, output: string, base: string, name: string, assets: string, bytecode: string, metadata: string, ico: Buffer | null }} pkg
 * @returns {string[]} the folder and the zip
 */
function writeWindowsPackage(sys, { from, output, base, name, assets, bytecode, metadata, ico }) {
  const folder = path.join(output, base);
  sys.remove(folder);
  for (const { path: file } of sys.files(from)) {
    if (!file.split('/').every(shipsWithApp)) continue;
    const to = file === 'ngn-windows.exe' ? `${name}.exe` : file;
    sys.copy(path.join(from, file), path.join(folder, to));
  }
  // The assets, where React Native's resolver looks beside the bundle; an app may have none.
  if (sys.exists(assets)) sys.copy(assets, folder);
  sys.copy(bytecode, path.join(folder, BUNDLE_FILE));
  sys.writeFile(path.join(folder, 'metadata.json'), metadata);
  // The window and taskbar icon, which the host sets on each window.
  if (ico) sys.writeFile(path.join(folder, 'app.ico'), ico);
  const archive = path.join(output, `${base}.zip`);
  sys.remove(archive);
  // Windows' own bsdtar writes a zip for a .zip name (-a), with the folder at its top.
  expectSuccess(
    sys.run(path.join(sys.env.SystemRoot ?? 'C:\Windows', 'System32', 'tar.exe'), [
      '-a',
      '-c',
      '-f',
      archive,
      '-C',
      output,
      base,
    ]),
    `tar could not write ${archive}.`,
  );
  return [folder, archive];
}

/**
 * @param {WindowsPackageCommand} options
 * @param {System} sys
 */
export async function packageWindows(options, sys) {
  if (sys.platform !== 'win32') {
    throw new UsageError('Packaging for Windows runs on Windows.');
  }
  const cwd = sys.cwd();
  const expo = readExpoConfig(sys, cwd, 'windows');
  const config = desktopAppConfig(expo);
  const name = windowsFileName(config.name);
  const output = path.resolve(cwd, options.output);
  const arches = windowsArches(options.arch);
  const { native, hosts } = prepareWindowsHosts(sys, arches, expo);
  const hermesc = path.join(/** @type {string} */ (hosts.get(native)), 'hermesc.exe');
  if (!sys.exists(hermesc)) {
    throw new Error(
      `The desktop host in ${hosts.get(native)} has no hermesc beside it, so the bundle cannot be ` +
        'compiled to Hermes bytecode. Delete that folder and package again to rebuild it.',
    );
  }
  const staging = path.join(cwd, '.expo', 'ng-native-desktop', 'package-windows');
  const { assets, bytecode } = compileBundle(sys, cwd, staging, hermesc);
  const updatesCertificate = config.updatesCodeSigning
    ? sys.readFile(path.resolve(cwd, config.updatesCodeSigning.certificate))
    : undefined;
  const metadata = windowsMetadata(config, {
    appId: config.bundleIdentifier ?? name,
    updatesCertificate,
  });
  const ico = expo.icon ? windowsIcon(sys, path.resolve(cwd, expo.icon)) : null;
  const made = arches.flatMap((arch) =>
    writeWindowsPackage(sys, {
      from: /** @type {string} */ (hosts.get(arch)),
      output,
      base: `${name}-${config.version}-${arch}`,
      name,
      assets,
      bytecode,
      metadata,
      ico,
    }),
  );
  for (const file of made) console.log(path.relative(cwd, file));
  return 0;
}
