/**
 * `windows` as a platform Expo's tooling knows (desktop-platform.cjs): what the Metro preset
 * calls for an app whose `expo.platforms` lists `windows`. `expo export` checks the platform before
 * it loads the Metro config, so an app that exports for Windows calls it from `app.config.js` as well:
 *
 * ```js
 * require('@ng-native/metro/windows.cjs').registerWindows(__dirname);
 * module.exports = ({ config }) => config;
 * ```
 */
const { registerPlatform, asksForPlatform } = require('./desktop-platform.cjs');

/**
 * @param {string} projectRoot the app's root, where its `expo` resolves from
 * @param {NodeJS.Require} [load] the `require` to read Expo's modules with
 */
const registerWindows = (projectRoot, load = require) =>
  registerPlatform('windows', projectRoot, load);

/**
 * @param {{ platforms?: string[] } | undefined} expo the app's `expo` config
 * @param {readonly string[]} asked the platforms the command was given
 */
const asksForWindows = (expo, asked) => asksForPlatform('windows', expo, asked);

module.exports = { registerWindows, asksForWindows };
