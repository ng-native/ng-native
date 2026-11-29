// Expo's runtime: its fetch, whose response streams a body, and URL, TextDecoderStream and
// structuredClone. Metro runs it before this file only when something imports it, and nothing
// else does in a release build, which would then get React Native's fetch, with no body.
import 'expo';
import { AppRegistry, Image, Platform, processColor } from 'react-native';
import { mount, watchSurface } from '@ng-native/platform';
import { currentConditions, deviceTokens, watchConditions } from '@ng-native/device';
import { getFabricUIManager, registerPlatformComponents } from '@ng-native/fabric';
import { loadFonts } from '@ng-native/expo/fonts';
import { App } from './app/app.ts';
import { appConfig } from './app/app.config.ts';
// The generated stylesheet. The Tailwind CLI writes CSS; the Metro config compiles it into this
// module, because Expo's transform worker turns a `.css` import into an empty module on native.
import tailwind from '../.angular-native/app.tailwind.js';

registerPlatformComponents(Platform.OS);

AppRegistry.registerRunnable('main', async ({ rootTag }) => {
  const surface = watchSurface(Number(rootTag));
  // Manrope, the face Taiga's theme names, declared in `src/theme/manrope.css`: registered before
  // the first render, which would otherwise be set in the fallback face and reflow when it lands.
  // Where `expo-font` is missing the app mounts in the fallback face.
  await loadFonts(tailwind).catch(() => undefined);
  // Android can stop the surface while the fonts load, as when it recreates the activity.
  if (surface.stopped) return;
  const app = mount(Number(rootTag), App, getFabricUIManager(), {
    processColor,
    globalStyles: tailwind,
    conditions: currentConditions(),
    tokens: deviceTokens(),
    resolveAssetSource: (value) => Image.resolveAssetSource(value as never),
    ...appConfig,
  });

  // A theme switch changes what `dark:` matches, and nothing in the app is dirty when it happens.
  const stopWatching = watchConditions(app.engine);
  app.applicationRef.onDestroy(stopWatching);
});
