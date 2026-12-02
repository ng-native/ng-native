/**
 * Faces whose files are built into the app register from that copy, so a dev build fetches none
 * of them from Metro; the rest load as before.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FontRegistry,
  loadFonts,
  withEmbeddedFonts,
  type EmbeddedFonts,
  type NativeFonts,
} from '@ng-native/expo/fonts';

/** A stand-in for `expo-font` that records what it was asked to fetch. */
function nativeFonts(registered: Set<string>, fetched: string[][]): NativeFonts {
  return {
    loadAsync: async (map) => {
      fetched.push(Object.keys(map));
      for (const family of Object.keys(map)) registered.add(family);
    },
    isLoaded: (family) => registered.has(family),
    getLoadedFonts: () => [...registered],
  };
}

/** Embedded copies of the asset ids in `files`; loading one in `broken` rejects. */
function embedded(
  registered: Set<string>,
  files: Record<number, string>,
  broken: readonly string[] = [],
): EmbeddedFonts & { loads: [string, string][] } {
  const loads: [string, string][] = [];
  return {
    loads,
    uriOf: (source) => (typeof source === 'number' ? (files[source] ?? null) : null),
    load: async (name, uri) => {
      loads.push([name, uri]);
      if (broken.includes(uri)) throw new Error(`no file at ${uri}`);
      registered.add(name);
    },
  };
}

const faces = [
  { family: 'Sans', source: 1, weight: 400 },
  { family: 'Sans', source: 2, weight: 700 },
  { family: 'Sans', source: 3, weight: 400, style: 'italic' },
];

describe('embedded fonts', () => {
  it('registers a face built into the app from its copy, and fetches only the others', async () => {
    const registered = new Set<string>();
    const fetched: string[][] = [];
    const copies = embedded(registered, {
      1: 'asset:///fonts/Sans.ttf',
      2: 'asset:///fonts/Sans-Bold.ttf',
    });
    const fonts = new FontRegistry(withEmbeddedFonts(nativeFonts(registered, fetched), copies));
    await fonts.loadSheet({ fonts: faces });
    assert.deepEqual(copies.loads.map(([name]) => name).sort(), ['Sans', 'Sans-400', 'Sans-700']);
    assert.deepEqual(
      fetched.map((names) => names.sort()),
      [['Sans-400-italic', 'Sans-italic']],
    );
    for (const name of ['Sans', 'Sans-400', 'Sans-700', 'Sans-italic', 'Sans-400-italic']) {
      assert.ok(fonts.has(name), name);
    }
  });

  it('fetches a face whose copy fails to register', async () => {
    const registered = new Set<string>();
    const fetched: string[][] = [];
    const copies = embedded(registered, { 1: 'asset:///fonts/Sans.ttf' }, [
      'asset:///fonts/Sans.ttf',
    ]);
    const fonts = new FontRegistry(withEmbeddedFonts(nativeFonts(registered, fetched), copies));
    await fonts.loadSheet({ fonts: [faces[0]!] });
    assert.deepEqual(fetched.flat().sort(), ['Sans', 'Sans-400']);
    assert.ok(fonts.has('Sans'));
  });

  it('fetches nothing when every face has a copy', async () => {
    const registered = new Set<string>();
    const fetched: string[][] = [];
    const copies = embedded(registered, { 1: 'asset:///fonts/Sans.ttf' });
    await new FontRegistry(withEmbeddedFonts(nativeFonts(registered, fetched), copies)).loadSheet({
      fonts: [{ family: 'Sans', source: 1 }],
    });
    assert.deepEqual(fetched, []);
  });

  it('registers a copy once when the same faces load again', async () => {
    const registered = new Set<string>();
    const copies = embedded(registered, { 1: 'asset:///fonts/Sans.ttf' });
    const fonts = new FontRegistry(withEmbeddedFonts(nativeFonts(registered, []), copies));
    await fonts.loadSheet({ fonts: [{ family: 'Sans', source: 1 }] });
    await fonts.loadSheet({ fonts: [{ family: 'Sans', source: 1 }] });
    assert.deepEqual(copies.loads, [['Sans', 'asset:///fonts/Sans.ttf']]);
  });

  it('leaves the fonts as they are where the app has no copies', () => {
    const native = nativeFonts(new Set(), []);
    assert.equal(withEmbeddedFonts(native, null), native);
  });
});

/**
 * `loadFonts()` on a device, through `expo-font`'s JavaScript and its native module: the asset ids
 * in `files` name their files, and the native loader has the files in `embedded`.
 */
async function onDevice(
  os: 'ios' | 'android',
  files: Record<number, string>,
  native: { listed?: string[]; embedded: string[]; bundleDirectory?: string },
) {
  const registered: [string, string][] = [];
  const fetched: Record<string, unknown>[] = [];
  const loaded = new Set<string>();
  const host = globalThis as Record<string, unknown>;
  const loader = {
    loadAsync: async (name: string, uri: string) => {
      if (!native.embedded.includes(uri)) throw new Error(`no font at ${uri}`);
      registered.push([name, uri]);
      loaded.add(name);
    },
    getLoadedFonts: () => native.listed ?? [],
  };
  host['expo'] = {
    modules: {
      ExpoFontLoader: loader,
      ...(native.bundleDirectory && { FileSystem: { bundleDirectory: native.bundleDirectory } }),
    },
  };
  host['require'] = (id: string) => {
    if (id === 'react-native') return { Platform: { OS: os } };
    if (id === 'expo') return { requireOptionalNativeModule: () => loader };
    if (id === 'expo-asset') {
      return {
        Asset: {
          fromModule: (source: number) => {
            const [name, type] = files[source]!.split('.');
            return { name, type };
          },
        },
      };
    }
    if (id === 'expo-font') {
      return {
        loadAsync: async (map: Record<string, unknown>) => {
          fetched.push(map);
          for (const name of Object.keys(map)) loaded.add(name);
        },
        isLoaded: (name: string) => loaded.has(name),
        getLoadedFonts: () => [],
      };
    }
    throw new Error(`Cannot find module '${id}'`);
  };
  try {
    await loadFonts({
      fonts: [
        { family: 'Sans', source: 1 },
        { family: 'Mono', source: 2 },
      ],
    });
  } finally {
    delete host['require'];
    delete host['expo'];
  }
  return { registered, fetched };
}

describe('loadFonts with fonts built into the app', () => {
  it('registers an APK asset font from assets/fonts on Android, and fetches the rest', async () => {
    const { registered, fetched } = await onDevice(
      'android',
      { 1: 'Sans_Regular.ttf', 2: 'Mono_Regular.otf' },
      { listed: ['Sans_Regular'], embedded: ['asset:///fonts/Sans_Regular.ttf'] },
    );
    assert.deepEqual(registered, [['Sans', 'asset:///fonts/Sans_Regular.ttf']]);
    assert.deepEqual(fetched, [{ Mono: 2 }]);
  });

  it('registers a font from the app bundle on iOS, and fetches one the bundle lacks', async () => {
    const { registered, fetched } = await onDevice(
      'ios',
      { 1: 'Sans_Regular.ttf', 2: 'Mono_Regular.otf' },
      {
        bundleDirectory: 'file:///Apps/My%20App.app/',
        embedded: ['file:///Apps/My%20App.app/Sans_Regular.ttf'],
      },
    );
    assert.deepEqual(registered, [['Sans', 'file:///Apps/My%20App.app/Sans_Regular.ttf']]);
    assert.deepEqual(fetched, [{ Mono: 2 }]);
  });

  it('fetches every face on iOS when the app has no file system module', async () => {
    const { registered, fetched } = await onDevice(
      'ios',
      { 1: 'Sans_Regular.ttf', 2: 'Mono_Regular.otf' },
      { embedded: ['file:///Apps/My%20App.app/Sans_Regular.ttf'] },
    );
    assert.deepEqual(registered, []);
    assert.deepEqual(fetched, [{ Sans: 1, Mono: 2 }]);
  });

  it('fetches every face on Android when the APK has no fonts', async () => {
    const { registered, fetched } = await onDevice(
      'android',
      { 1: 'Sans_Regular.ttf', 2: 'Mono_Regular.otf' },
      { embedded: [] },
    );
    assert.deepEqual(registered, []);
    assert.deepEqual(fetched, [{ Sans: 1, Mono: 2 }]);
  });
});
