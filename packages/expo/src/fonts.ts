/**
 * `Fonts`, bound to `expo-font`.
 *
 * A font on a phone is not fetched when the text engine first needs it. It has to be registered
 * with the platform up front, or the first paint is in the fallback face and reflows when the
 * real one lands - which is why the interesting call here is the one an app makes *before* it
 * mounts:
 *
 * ```ts
 * import { loadFonts } from '@ng-native/expo/fonts';
 *
 * await loadFonts(styleSheetOf(GlobalStyles));
 * mount(rootTag, App, getFabricUIManager(), { globalStyles: styleSheetOf(GlobalStyles) });
 * ```
 *
 * The class takes its platform rather than injecting it, because that call happens before there
 * is an injector to inject from. `inject(Fonts)` is for a screen that wants to ask what loaded.
 *
 * Unlike the other services here this goes through `expo-font`'s JavaScript rather than its
 * native module: the module takes descriptors the JS builds out of an asset, and rebuilding them
 * here would be copying out its internals rather than using it.
 */
import { InjectionToken, computed, signal, type Signal } from '@angular/core';
import {
  fontsLoading,
  fontsRegistered,
  fontsSettled,
  onFontsRegistered,
  registeredFaces,
} from '@ng-native/fabric';
import { assetUri, desktopHost } from './desktop-host.ts';
import { expoModule, present } from './native.ts';
import { noteRegisteredNames } from './ui-font-names.ts';

/** A face a stylesheet declared, as the compiler collected it. */
export interface FontFace {
  readonly family: string;
  /** What `require('./Inter.ttf')` returned: an asset id, or a module the bundler resolved. */
  readonly source: unknown;
  readonly weight?: number;
  readonly style?: string;
  /** The name inside the face's file, which SwiftUI finds it by. Read by the build. */
  readonly postScriptName?: string;
}

/** Just enough of a compiled stylesheet to find the faces in it. */
export interface SheetWithFonts {
  readonly fonts?: readonly FontFace[];
}

/** The slice of `expo-font` this needs. */
export interface NativeFonts {
  loadAsync(map: Record<string, unknown>): Promise<void>;
  isLoaded(family: string): boolean;
  getLoadedFonts(): string[];
}

/**
 * Loading is by family name, which is also all native matches on.
 *
 * There is no weight matching on a device: `font-family: Inter` finds the face registered under
 * exactly that name, and a bold cut is a family of its own. A face that declares a weight or a
 * style is therefore registered under a composed name as well (`Inter-700`, `Inter-italic`,
 * `Inter-700-italic`), which is the name the engine points a matching text at.
 *
 * A face with both a weight and a style also answers to each alone, as it did before it had a
 * name of its own, but only where no face declared exactly that.
 */
export function registrationsFor(faces: readonly FontFace[]): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  for (const [name, face] of registeredFaces(faces)) map[name] = face.source;
  return map;
}

export function expoFonts(): NativeFonts | null {
  const expo = expoModule('expo-font', () => require('expo-font') as typeof import('expo-font'), {
    desktop: desktopFonts,
  });
  if (!expo) return null;
  // Missing, the stand-in itself: `available` reads false, and a load says what to install.
  if (!present(expo)) return expo as unknown as NativeFonts;
  return withEmbeddedFonts(
    {
      loadAsync: (map) => expo.loadAsync(map as Parameters<typeof expo.loadAsync>[0]),
      isLoaded: (family) => expo.isLoaded(family),
      getLoadedFonts: () => expo.getLoadedFonts(),
    },
    embeddedFonts(),
  );
}

/** The copies of font files built into the app, and how to register one. */
export interface EmbeddedFonts {
  /** Where the app's own copy of `source`'s file is, or null where it has none. */
  uriOf(source: unknown): string | null;
  /** Register the file at `uri` under `name`. Rejects when there is no such file. */
  load(name: string, uri: string): Promise<void>;
}

/**
 * `native`, registering each face whose file is built into the app from that copy, and only the
 * others through `native.loadAsync`. A dev build's `loadAsync` first fetches each file from Metro
 * into the app's cache, on every fresh install. A copy that fails to register is fetched instead.
 */
export function withEmbeddedFonts(
  native: NativeFonts,
  embedded: EmbeddedFonts | null,
): NativeFonts {
  if (!embedded) return native;
  return {
    ...native,
    loadAsync: async (map) => {
      const rest: Record<string, unknown> = {};
      await Promise.all(
        Object.entries(map).map(async ([name, source]) => {
          // Left to `native.loadAsync`, which skips a name already loaded; registering it again
          // would replace a face the app may be showing.
          const uri = native.isLoaded(name) ? null : embedded.uriOf(source);
          try {
            if (uri !== null) return await embedded.load(name, uri);
          } catch {
            // Not in this build after all: fetched below, as any other face.
          }
          rest[name] = source;
        }),
      );
      if (Object.keys(rest).length) await native.loadAsync(rest);
    },
  };
}

/**
 * The font files expo-font's config plugin built into the app: in the APK's `assets/fonts` on
 * Android, which expo-font lists among its loaded fonts by file name, and in the app bundle on
 * iOS. Null where neither can be found, as on the web and the desktop hosts.
 */
function embeddedFonts(): EmbeddedFonts | null {
  const modules = (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo?.modules;
  const loader = modules?.['ExpoFontLoader'] as
    | { loadAsync?(name: string, uri: string): Promise<void>; getLoadedFonts?(): string[] }
    | undefined;
  if (!loader?.loadAsync) return null;
  const { Platform } = require('react-native') as { Platform: { OS: string } };
  const where =
    Platform.OS === 'android'
      ? androidAssetFonts(loader.getLoadedFonts?.() ?? [])
      : Platform.OS === 'ios'
        ? bundleFonts(modules?.['FileSystem'] as { bundleDirectory?: unknown } | undefined)
        : null;
  if (!where) return null;
  return {
    uriOf: (source) => {
      const file = fileOf(source);
      return file && where(file);
    },
    load: (name, uri) => loader.loadAsync!(name, uri),
  };
}

/** A file in the APK's `assets/fonts`, which React Native and expo-font list by its name alone. */
function androidAssetFonts(listed: readonly string[]): ((file: AssetFile) => string | null) | null {
  const names = new Set(listed);
  if (!names.size) return null;
  return ({ name, type }) => (names.has(name) ? `asset:///fonts/${name}.${type}` : null);
}

/** A file in the app bundle, where expo-font's plugin copies it on iOS. Tried, and fetched if absent. */
function bundleFonts(
  fileSystem: { bundleDirectory?: unknown } | undefined,
): ((file: AssetFile) => string | null) | null {
  const directory = fileSystem?.bundleDirectory;
  if (typeof directory !== 'string' || !directory) return null;
  const base = directory.endsWith('/') ? directory : `${directory}/`;
  return ({ name, type }) => `${base}${encodeURIComponent(`${name}.${type}`)}`;
}

interface AssetFile {
  readonly name: string;
  readonly type: string;
}

/** The file name a bundled asset (a number from `require`) was built from, read with no fetch. */
function fileOf(source: unknown): AssetFile | null {
  if (typeof source !== 'number') return null;
  try {
    const { Asset } = require('expo-asset') as typeof import('expo-asset');
    const { name, type } = Asset.fromModule(source);
    return name && type ? { name, type } : null;
  } catch {
    return null;
  }
}

/**
 * Bumped whenever faces are registered, by any registry.
 *
 * The platform's own list is a plain array that changes underneath us, so a template binding to
 * it would render once and never again - and the one moment it changes is exactly the moment a
 * screen waiting on a font wants to hear about. This makes both readers reactive without
 * mirroring the list. Shared by every registry, because `loadFonts()` registers through its own
 * and a screen reads through the injected one.
 */
const generation = signal(0);
onFontsRegistered(() => generation.update((n) => n + 1));

export class FontRegistry {
  private readonly native: NativeFonts | null;

  constructor(native: NativeFonts | null) {
    this.native = native;
  }

  /** Whether `expo-font` is installed at all. Without it a custom face simply never appears. */
  readonly available: Signal<boolean> = computed(() => present(this.native) !== null);

  /** Every family the platform can currently find, custom or bundled. */
  readonly families: Signal<readonly string[]> = computed(() => {
    generation();
    return this.native?.getLoadedFonts() ?? [];
  });

  /** Whether a family is registered. Reactive: re-read after a `load` that adds one. */
  has(family: string): boolean {
    generation();
    return this.native?.isLoaded(family) ?? false;
  }

  /**
   * Register every `@font-face` a compiled sheet declares.
   *
   * Called before `mount` in an app that uses one. Text laid out before a face registers is in
   * the fallback face until it does, and is laid out again then. Sheets with no faces resolve
   * immediately, so calling it unconditionally at bootstrap costs nothing.
   */
  async loadSheet(...sheets: readonly (SheetWithFonts | null | undefined)[]): Promise<void> {
    if (isDevelopmentBuild()) warnIfASheetIsNull(sheets);
    const faces = sheets.flatMap((sheet) => [...(sheet?.fonts ?? [])]);
    if (!faces.length) return;
    await this.load(registrationsFor(faces));
  }

  /** Register faces by name, for a font that did not come from a stylesheet. */
  async load(map: Record<string, unknown>): Promise<void> {
    const native = this.native;
    if (!native) return;
    // Before the first await, so text the app lays out meanwhile waits for the face by name.
    const families = Object.keys(map);
    fontsLoading(families);
    try {
      await native.loadAsync(map);
    } finally {
      fontsSettled(families);
      // Text already laid out in the fallback face keeps it until it is laid out again. Only the
      // faces that registered: one failing fails the whole load, not the others in it.
      const registered = families.filter((family) => native.isLoaded(family));
      noteRegisteredNames(registered);
      fontsRegistered(registered);
    }
  }
}

/** Injected where an app wants to ask what is loaded. */
export const Fonts = new InjectionToken<FontRegistry>('angular-native.fonts', {
  factory: () => new FontRegistry(expoFonts()),
});
export type Fonts = FontRegistry;

/**
 * Register every face the given sheets declare, before the app mounts.
 *
 * A function rather than a service because that is when it is needed: there is no injector yet.
 *
 * A missing `expo-font` rejects the promise rather than throwing, so a caller's `.catch` can mount
 * the app in the fallback face. Sheets that declare no face resolve without reaching for it.
 */
export async function loadFonts(
  ...sheets: readonly (SheetWithFonts | null | undefined)[]
): Promise<void> {
  // Sheets with no face never reach for `expo-font`, so a missing one does not reject them.
  const declaresFaces = sheets.some((sheet) => sheet?.fonts?.length);
  await new FontRegistry(declaresFaces ? expoFonts() : null).loadSheet(...sheets);
}

declare const __DEV__: boolean | undefined;
declare const ngDevMode: unknown;

/** `__DEV__` where Metro defines it, and `ngDevMode` in a browser bundle, which defines none. */
function isDevelopmentBuild(): boolean {
  if (typeof __DEV__ !== 'undefined') return __DEV__;
  return typeof ngDevMode === 'undefined' || !!ngDevMode;
}

let warnedSheetNull = false;

/**
 * A `null` sheet is what a lookup that failed hands over - `styleSheetOf()` on a class with no
 * compiled sheet - so its faces never load and nothing says why. `undefined` is left alone, as an
 * optional sheet. Said once, in development.
 */
function warnIfASheetIsNull(sheets: readonly (SheetWithFonts | null | undefined)[]): void {
  if (warnedSheetNull || !sheets.includes(null)) return;
  warnedSheetNull = true;
  console.warn(
    '[angular-native] a null sheet was given to loadFonts() or loadSheet(), so no @font-face from it is loaded. ' +
      'A null there is what styleSheetOf() returns for a class with no compiled sheet.',
  );
}

/**
 * expo-font's three functions over the desktop host's `NgNativeFont`, which registers one font
 * file under a name at a time. Null where the host has no such module.
 */
function desktopFonts(): typeof import('expo-font') | null {
  const host = desktopHost<{
    loadAsync(name: string, uri: string): Promise<void>;
    isLoaded(name: string): boolean;
    getLoadedFonts(): string[];
  }>('NgNativeFont')?.module;
  if (!host) return null;
  const fonts: NativeFonts = {
    loadAsync: async (map) => {
      await Promise.all(
        // Async, so a source with no file rejects among the loads already started, not before them.
        Object.entries(map).map(async ([name, source]) => {
          const uri = assetUri(source);
          if (uri === null) throw new Error(`[angular-native] Fonts: ${name} has no file to load.`);
          return host.loadAsync(name, uri);
        }),
      );
    },
    isLoaded: (name) => host.isLoaded(name),
    getLoadedFonts: () => host.getLoadedFonts(),
  };
  return fonts as unknown as typeof import('expo-font');
}
