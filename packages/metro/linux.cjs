/**
 * `linux` as a platform Expo's tooling knows (desktop-platform.cjs): what the Metro preset
 * calls for an app whose `expo.platforms` lists `linux`. `expo export` checks the platform before
 * it loads the Metro config, so an app that exports for Linux calls it from `app.config.js` as well:
 *
 * ```js
 * require('@ng-native/metro/linux.cjs').registerLinux(__dirname);
 * module.exports = ({ config }) => config;
 * ```
 */
const { registerPlatform, asksForPlatform } = require('./desktop-platform.cjs');

/**
 * @param {string} projectRoot the app's root, where its `expo` resolves from
 * @param {NodeJS.Require} [load] the `require` to read Expo's modules with
 */
const registerLinux = (projectRoot, load = require) => registerPlatform('linux', projectRoot, load);

/**
 * @param {{ platforms?: string[] } | undefined} expo the app's `expo` config
 * @param {readonly string[]} asked the platforms the command was given
 */
const asksForLinux = (expo, asked) => asksForPlatform('linux', expo, asked);

module.exports = { registerLinux, asksForLinux };
