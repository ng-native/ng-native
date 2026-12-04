import { AppRegistry, Platform, processColor } from 'react-native';
import { mount } from '@ng-native/platform';
import { provideMainWindow } from '@ng-native/device';
import { getFabricUIManager, registerPlatformComponents } from '@ng-native/fabric';
import { Bench } from './bench.ts';

registerPlatformComponents(Platform.OS);

// registerRunnable, not registerComponent: React Native stores the mount callback and never
// renders it with its own renderer.
AppRegistry.registerRunnable('main', ({ rootTag }) => {
  mount(Number(rootTag), Bench, getFabricUIManager(), {
    processColor,
    providers: [
      // WORKLOAD.md's desktop window: 800 x 600, titled, not resizable, and not restored from a
      // frame an earlier launch saved. Ignored on iOS, where the screen is the window.
      provideMainWindow({
        title: 'Benchmark',
        width: 800,
        height: 600,
        resizable: false,
        autosave: false,
      }),
    ],
  });
});
