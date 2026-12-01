/**
 * LogBox's own surface, stopped before a full reload on Android.
 *
 * In a debug build LogBox draws its errors on a React Native surface of its own, which React Native
 * starts with `RN$AppRegistry.runApplication('LogBox', { rootTag })` and stops when LogBox hides.
 * On Android React Native drops the stop of a surface that hides after a reload has begun and
 * before the reload stops its surfaces: it takes the surface off its list and never stops it, so
 * the old instance still holds it when it is destroyed, and a debug build aborts with "Scheduler was
 * destroyed with outstanding Surfaces". LogBox hides a moment after the edit that fixes a compile
 * error arrives, which is when that edit's full reload is asked for too.
 *
 * So a reload on Android asks LogBox to hide first, and goes ahead once `RN$stopSurface` has been
 * called for its surface. React Native calls that only after taking the surface out of the native
 * registry, so nothing is left for the reload to drop. A stop that never comes holds a reload up
 * for a second at the most.
 */
import { nativePlatform } from '@ng-native/fabric';
import { onSurfaceStop } from './surface-stop.ts';

type RunApplication = ((
  appKey: string,
  parameters?: { rootTag?: unknown },
  displayMode?: unknown,
) => unknown) & { [WATCHED]?: true };

/** The longest a reload waits for LogBox's surface to stop. */
const PATIENCE = 1000;

const WATCHED = Symbol.for('ng-native.logBoxSurface');

const scope = globalThis as { RN$AppRegistry?: { runApplication?: RunApplication } };

/** The root tags of LogBox's surfaces that have started and not stopped. */
const running = new Set<number>();

/**
 * Follow LogBox's surface from here on, on Android: wrap React Native's `runApplication` to hear
 * it start, and `RN$stopSurface` to hear it stop. Once for each `RN$AppRegistry`, in development.
 */
export function watchLogBoxSurface(): void {
  if (nativePlatform() !== 'android') return;
  const registry = scope.RN$AppRegistry;
  const run = registry?.runApplication;
  if (!registry || typeof run !== 'function' || run[WATCHED]) return;
  const watched: RunApplication = (appKey, parameters, displayMode) => {
    const result = run.call(registry, appKey, parameters, displayMode);
    const rootTag = parameters?.rootTag;
    if (appKey === 'LogBox' && typeof rootTag === 'number') {
      running.add(rootTag);
      // After the run, not before: React's renderer can load with LogBox's first run and install
      // an `RN$stopSurface` of its own, which this then wraps.
      onSurfaceStop(rootTag, () => void running.delete(rootTag));
    }
    return result;
  };
  watched[WATCHED] = true;
  registry.runApplication = watched;
}

/**
 * Call `reload` once no LogBox surface is running, asking LogBox to hide when one is. None is
 * followed off Android, so a reload there goes at once.
 */
export function afterLogBoxStops(reload: () => void): void {
  if (running.size === 0) return reload();
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    reload();
  };
  const timer = setTimeout(go, PATIENCE);
  for (const rootTag of running) {
    onSurfaceStop(rootTag, () => {
      running.delete(rootTag);
      if (running.size === 0) go();
    });
  }
  hideLogBox();
}

/** LogBox's native hide, which stops its surface. Required: React Native ships Flow. */
function hideLogBox(): void {
  try {
    const { TurboModuleRegistry } = require('react-native') as {
      TurboModuleRegistry?: { get(name: string): { hide?: () => void } | null };
    };
    TurboModuleRegistry?.get('LogBox')?.hide?.();
  } catch {
    // No LogBox to ask: the wait runs out instead.
  }
}
