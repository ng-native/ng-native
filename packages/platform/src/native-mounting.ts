/**
 * Asks once for `@ng-native/components`' `NgNativeMounting` module on iOS. Creating it is all it
 * does: it makes React Native's iOS mounting of a list's changes cheaper (moves mounted as only
 * the moves needed and, on React Native 0.88, a removal that does not rebuild its parent's list
 * of subviews). Nothing off iOS, in Expo Go, or without the pod. Required: React Native ships Flow.
 */
export function installNativeMounting(): void {
  try {
    const { Platform, TurboModuleRegistry } = require('react-native') as {
      Platform?: { OS?: string };
      TurboModuleRegistry?: { get?(name: string): unknown };
    };
    if (Platform?.OS !== 'ios') return;
    TurboModuleRegistry?.get?.('NgNativeMounting');
  } catch {
    // No React Native to ask: nothing to install.
  }
}
