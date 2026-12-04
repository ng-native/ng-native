const { getDefaultConfig } = require('expo/metro-config');
const { withAngularNative } = require('@ng-native/metro/config.cjs');
const path = require('node:path');

// The framework packages are workspace members, so their real files live under packages/ rather
// than inside this app's node_modules. An app installing from npm passes no options at all.
//
// The React Native side (EXPO_PUBLIC_BENCH_APP=react-native) goes through the same config: the
// Angular transform only compiles files with Angular decorators in them, and that side has none.
module.exports = withAngularNative(getDefaultConfig(__dirname), {
  workspaceRoot: path.resolve(__dirname, '../..'),
});
