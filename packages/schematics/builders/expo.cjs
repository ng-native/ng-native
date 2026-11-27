/**
 * `@ng-native/schematics:expo`: an Expo CLI command, run in the project.
 *
 * `ng serve native` is `expo start`, `ng build native` is `expo export` and
 * `ng run native:run-ios` is `expo run:ios`. Nothing is translated: Metro builds an Angular Native
 * app, Expo drives Metro, and this is how `ng` reaches it.
 *
 * Four commands are not the Expo CLI's, because its `run` commands are a fixed list with no
 * `run:macos`, `run:linux` or `run:windows`: `macos`, `linux` and `windows` are `ng-native-desktop
 * run`, which builds the desktop host and opens the app from the dev server `ng serve` runs, and
 * `package` is
 * `ng-native-desktop package`, which makes the `.app`, `.dmg` or Mac App Store package, or on Linux
 * the app folder, `.deb`, `.rpm` or Flatpak. All come from `@ng-native/desktop`.
 */
const { createBuilder } = require('@angular-devkit/architect');
const { spawnBin } = require('./spawn-bin.cjs');

/**
 * What `ng-native-desktop` runs in place of the Expo CLI: its subcommand, and the OS for `linux` and
 * `windows`.
 */
const DESKTOP_COMMANDS = {
  macos: ['run'],
  linux: ['run', '--os', 'linux'],
  windows: ['run', '--os', 'windows'],
  package: ['package'],
};

/**
 * The Expo CLI's arguments for a target's options.
 *
 * @param {{ command: string, args?: string[], platform?: string, port?: number, clear?: boolean }} options
 */
function expoArgs(options) {
  const args = [options.command, ...(options.args ?? [])];
  if (options.platform) args.push('--platform', options.platform);
  if (options.port) args.push('--port', String(options.port));
  if (options.clear) args.push('--clear');
  return args;
}

/**
 * `ng-native-desktop`'s arguments for a `macos`, `linux`, `windows` or `package` target. The port is
 * the dev server's the host loads the app from, which only the first three have: `package` bundles
 * the app itself, and refuses `--port`.
 *
 * @param {{ command: 'macos' | 'linux' | 'windows' | 'package', args?: string[], port?: number }} options
 */
function desktopArgs(options) {
  const args = [...DESKTOP_COMMANDS[options.command], ...(options.args ?? [])];
  if (options.port && options.command !== 'package') args.push('--port', String(options.port));
  return args;
}

/**
 * @param {{ command: string, args?: string[], platform?: string, port?: number, clear?: boolean }} options
 * @param {import('@angular-devkit/architect').BuilderContext} context
 */
function runCommand(options, context) {
  if (options.command in DESKTOP_COMMANDS) {
    return spawnBin('@ng-native/desktop', desktopArgs(options), context, 'ng-native-desktop');
  }
  return spawnBin('expo', expoArgs(options), context);
}

module.exports = createBuilder(runCommand);
module.exports.expoArgs = expoArgs;
module.exports.desktopArgs = desktopArgs;
module.exports.runCommand = runCommand;
