/**
 * The files the plugin's `resources` ship in an app, such as a helper program it spawns. A package
 * holds a copy in a `resources` folder of its own, beside the bundle, where the host resolves the
 * `{resources}/` paths of its spawn rules; a dev run has a folder of links to them. On macOS the
 * programs and libraries among them are signed before the app.
 */
import path from 'node:path';

import { UsageError } from './host.mjs';

/** The folder the resources go in, beside the bundle, which the host looks for by this name. */
export const RESOURCES_FOLDER = 'resources';

/**
 * @typedef {typeof import('./host.mjs').system} System
 * @typedef {import('./app-config.mjs').DesktopAppConfig} DesktopAppConfig
 * @typedef {{ os: 'macos' | 'linux', arch: string }} Target `arch` is `all` for a macOS
 *   package of both, whose `{arch}` is `universal`
 */

/**
 * Each declared resource's file or folder for `target`, its links followed, and where it goes.
 * Throws when one is not there.
 *
 * @param {System} sys
 * @param {string} cwd
 * @param {DesktopAppConfig} config
 * @param {Target} target
 */
export function resourceSources(sys, cwd, config, { os, arch }) {
  return (config.options.resources ?? []).map(({ from, to }) => {
    const source = path.resolve(
      cwd,
      from.replaceAll('{os}', os).replaceAll('{arch}', arch === 'all' ? 'universal' : arch),
    );
    if (!sys.exists(source)) {
      throw new UsageError(
        `The resource ${from} in app.json is not there for ${os} ${arch}: ${source} does not exist.`,
      );
    }
    return { source: sys.realpath(source), to };
  });
}

/**
 * Copies the resources into the folder that holds the bundle. A link among them that leads out of
 * its resource is refused: it would point at nothing, or at something else, where the app installs.
 *
 * @param {System} sys
 * @param {ReturnType<typeof resourceSources>} sources
 * @param {string} beside
 */
export function copyResources(sys, sources, beside) {
  for (const { source, to } of sources) {
    const target = path.join(beside, RESOURCES_FOLDER, to);
    sys.copy(source, target);
    if (!sys.isFolder(target)) continue;
    for (const { path: file, link } of sys.files(target)) {
      if (link === undefined) continue;
      const leads = path.relative(target, path.resolve(target, path.dirname(file), link));
      if (path.isAbsolute(link) || leads === '..' || leads.startsWith(`..${path.sep}`)) {
        throw new UsageError(
          `${path.join(source, file)} is a link to ${link}, outside the resource, which the ` +
            'packaged app would not have. Put the file itself there.',
        );
      }
    }
  }
}

/**
 * Links the resources into `folder`, emptied first so one no longer declared is gone. Returns the
 * folder, or null when the app declares none.
 *
 * @param {System} sys
 * @param {ReturnType<typeof resourceSources>} sources
 * @param {string} folder
 */
export function linkResources(sys, sources, folder) {
  if (sources.length === 0) return null;
  sys.remove(folder);
  for (const { source, to } of sources) sys.symlink(source, path.join(folder, to));
  return folder;
}

/**
 * Signs each program and library in an app's resources with `sign`, the deepest first. Each keeps
 * its own entitlements, since a JavaScript runtime crashes without the one that lets it compile,
 * but for `get-task-allow`, which lets a debugger attach and which Apple does not notarise.
 *
 * @param {System} sys
 * @param {string} resources the app's Contents/Resources
 * @param {string} staging
 * @param {(target: string, extra: string[]) => void} sign
 */
export function signResources(sys, resources, staging, sign) {
  const folder = path.join(resources, RESOURCES_FOLDER);
  if (!sys.exists(folder)) return;
  const depth = (/** @type {string} */ file) => file.split('/').length;
  const programs = sys
    .files(folder)
    .filter(({ link }) => link === undefined)
    .map(({ path: file }) => path.join(folder, file))
    .filter((file) => isMachO(sys.head(file, 8)))
    .sort((a, b) => depth(b) - depth(a));
  const file = path.join(staging, 'resource-entitlements.plist');
  for (const program of programs) {
    const kept = keptEntitlements(sys, program);
    if (kept) sys.writeFile(file, kept);
    sign(program, kept ? ['--entitlements', file] : []);
  }
}

/**
 * The entitlements a program is already signed with, as a plist, without `get-task-allow`. Null
 * when it has none, or is not signed.
 *
 * @param {System} sys
 * @param {string} program
 */
function keptEntitlements(sys, program) {
  const { status, stdout } = sys.run(
    'codesign',
    ['--display', '--entitlements', '-', '--xml', program],
    { capture: true, quiet: true },
  );
  const start = stdout.indexOf('<?xml');
  if (status !== 0 || start === -1) return null;
  const kept = stdout
    .slice(start)
    .replace(/\0/g, '')
    .replace(/<key>com\.apple\.security\.get-task-allow<\/key>\s*<(?:true|false)\/>/, '');
  return kept.includes('<key>') ? kept : null;
}

/**
 * Whether a file's first bytes are a Mach-O's, for one architecture or several. A Java class file
 * shares the second's magic number, followed by a version (45 or later) where a Mach-O has its
 * count of architectures.
 *
 * @param {Uint8Array} head
 */
export function isMachO(head) {
  if (head.length < 8) return false;
  const bytes = Buffer.from(head);
  const magic = bytes.readUInt32BE(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) return bytes.readUInt32BE(4) < 45;
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic);
}
