// Expo's runtime, as every app in this workspace loads it: its fetch, URL and structuredClone.
import 'expo';

/**
 * One project, two apps, chosen when the bundle is built:
 *
 *     EXPO_PUBLIC_BENCH_APP=ng-native     the Angular screen (the default)
 *     EXPO_PUBLIC_BENCH_APP=react-native  the same screen in plain React Native
 *
 * `require` rather than `import`, so a bundle holds only its own side (no Angular in the React
 * Native app), with a literal path because Metro builds its graph from those.
 * scripts/build-ios.sh bundles each side; README.md says how.
 */
if (process.env.EXPO_PUBLIC_BENCH_APP === 'react-native') {
  require('./react-native/start.ts');
} else {
  require('./ng-native/start.ts');
}
