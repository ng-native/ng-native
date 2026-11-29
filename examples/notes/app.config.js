// `expo export:embed --platform linux` checks the platform before it loads the Metro config, so an
// app that bundles for Linux or Windows registers them here as well (@ng-native/metro/linux.cjs and
// windows.cjs).
require('@ng-native/metro/linux.cjs').registerLinux(__dirname);
require('@ng-native/metro/windows.cjs').registerWindows(__dirname);

module.exports = ({ config }) => config;
