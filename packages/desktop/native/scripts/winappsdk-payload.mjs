#!/usr/bin/env node
/**
 * The Windows App SDK, self-contained, for the WinUI host: what the App SDK's MSBuild targets do
 * for a project with WindowsAppSDKSelfContained (Microsoft.WindowsAppSDK.SelfContained.targets),
 * for a CMake build.
 *
 *   winappsdk-payload.mjs manifest <nuget dir> <base manifest> <out manifest>
 *     The host's manifest: the base one (cmake/windows/utf8.manifest) with a <file> per App SDK
 *     DLL, naming the WinRT classes it serves (each component's runtimes-framework/
 *     package.appxfragment), so Windows activates them from the app's folder with no package.
 *   winappsdk-payload.mjs copy <nuget dir> <x64|arm64> <out dir>
 *     The App SDK's runtime files beside the executable: each component's
 *     runtimes-framework/win-<arch>/native, as the targets copy them, resources.pri, and WebView2's
 *     WinRT component and loader, which WinUI's WebView2 control loads from beside the executable.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The App SDK packages whose runtime the host carries. */
export const COMPONENTS = [
  'microsoft.windowsappsdk.foundation',
  'microsoft.windowsappsdk.interactiveexperiences',
  'microsoft.windowsappsdk.winui',
];

/** WebView2's runtime files, under its package's runtimes/win-<arch>. */
export const WEBVIEW2_FILES = [
  'native_uap/Microsoft.Web.WebView2.Core.dll',
  'native/WebView2Loader.dll',
];

/** Proxy stubs the targets leave out of a self-contained app: they need the Singleton package. */
const SKIPPED_PROXY_STUBS = new Set([
  'PushNotificationsLongRunningTask.ProxyStub.dll',
  'Microsoft.Windows.Widgets.dll',
]);

/** @param {string} text @param {string} tag the element's local name */
function elements(text, tag) {
  return [
    ...text.matchAll(
      new RegExp(`<(?:\\w+:)?${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${tag}>)`, 'g'),
    ),
  ].map((m) => ({ attributes: m[1], body: m[2] ?? '' }));
}

/** @param {string} attributes @param {string} name */
function attribute(attributes, name) {
  return attributes.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}

/** @param {string} body @param {string} tag */
function child(body, tag) {
  return body.match(new RegExp(`<(?:\\w+:)?${tag}>([^<]*)</(?:\\w+:)?${tag}>`))?.[1]?.trim();
}

/**
 * The <file> entries for one appx fragment's in-process servers and proxy stubs.
 *
 * @param {string} fragment the fragment's XML
 * @returns {string[]}
 */
export function fragmentFiles(fragment) {
  const out = [];
  for (const server of elements(fragment, 'InProcessServer')) {
    const dll = child(server.body, 'Path');
    const classes = elements(server.body, 'ActivatableClass')
      .map((c) => attribute(c.attributes, 'ActivatableClassId'))
      .filter(Boolean);
    if (!dll || classes.length === 0) continue;
    out.push(
      [
        `  <asmv3:file name="${dll}">`,
        ...classes.map(
          (name) => `    <winrtv1:activatableClass name="${name}" threadingModel="both"/>`,
        ),
        '  </asmv3:file>',
      ].join('\n'),
    );
  }
  for (const stub of elements(fragment, 'ProxyStub')) {
    const dll = child(stub.body, 'Path');
    const clsid = attribute(stub.attributes, 'ClassId');
    if (!dll || !clsid || SKIPPED_PROXY_STUBS.has(dll)) continue;
    const interfaces = elements(stub.body, 'Interface').map(
      (i) =>
        `    <asmv3:comInterfaceProxyStub name="${attribute(i.attributes, 'Name')}" iid="{${attribute(i.attributes, 'InterfaceId')}}"/>`,
    );
    out.push(
      [
        `  <asmv3:file name="${dll}">`,
        `    <asmv3:comClass clsid="{${clsid}}"/>`,
        ...interfaces,
        '  </asmv3:file>',
      ].join('\n'),
    );
  }
  return out;
}

/**
 * @param {string} nuget the fetched packages' folder
 * @param {string} base the host's own manifest
 */
export function hostManifest(nuget, base) {
  const files = COMPONENTS.flatMap((component) => {
    const fragment = path.join(nuget, component, 'runtimes-framework', 'package.appxfragment');
    return fs.existsSync(fragment) ? fragmentFiles(fs.readFileSync(fragment, 'utf8')) : [];
  });
  let manifest = fs.readFileSync(base, 'utf8');
  if (!manifest.includes('xmlns:winrtv1=')) {
    manifest = manifest.replace(
      '<assembly ',
      '<assembly xmlns:winrtv1="urn:schemas-microsoft-com:winrt.v1" ',
    );
  }
  if (!manifest.includes('xmlns:asmv3=')) {
    manifest = manifest.replace(
      '<assembly ',
      '<assembly xmlns:asmv3="urn:schemas-microsoft-com:asm.v3" ',
    );
  }
  return manifest.replace(
    '</assembly>',
    `  <!-- The Windows App SDK's WinRT classes, served from the app's own folder. -->\n${files.join('\n')}\n</assembly>`,
  );
}

/**
 * Copies `source` to `target` unless the same size and no older there. 1 when it copied.
 *
 * @param {string} source @param {string} target
 */
function copyIfNewer(source, target) {
  const stat = fs.statSync(source);
  try {
    const had = fs.statSync(target);
    if (had.size === stat.size && had.mtimeMs >= stat.mtimeMs) return 0;
  } catch {
    // Not there yet.
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  return 1;
}

/**
 * @param {string} nuget @param {'x64' | 'arm64'} arch @param {string} out
 * @returns {number} how many files were copied
 */
export function copyPayload(nuget, arch, out) {
  let copied = 0;
  for (const component of COMPONENTS) {
    const from = path.join(nuget, component, 'runtimes-framework', `win-${arch}`, 'native');
    if (!fs.existsSync(from)) continue;
    for (const entry of fs.readdirSync(from, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const source = path.join(entry.parentPath, entry.name);
      copied += copyIfNewer(source, path.join(out, path.relative(from, source)));
    }
  }
  for (const file of WEBVIEW2_FILES) {
    const source = path.join(nuget, 'microsoft.web.webview2', 'runtimes', `win-${arch}`, file);
    if (fs.existsSync(source)) copied += copyIfNewer(source, path.join(out, path.basename(file)));
  }
  // The app's resource index, which an unpackaged app's XAML reads its theme resources through
  // (ms-appx:///Microsoft.UI.Xaml/Themes/...): WinUI's own controls' index, as MSBuild would
  // merge it into a self-contained app's resources.pri.
  const controls = path.join(out, 'Microsoft.UI.Xaml.Controls.pri');
  const index = path.join(out, 'resources.pri');
  if (
    fs.existsSync(controls) &&
    (!fs.existsSync(index) || fs.statSync(index).mtimeMs < fs.statSync(controls).mtimeMs)
  ) {
    fs.copyFileSync(controls, index);
    copied++;
  }
  return copied;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, nuget, a, b] = process.argv.slice(2);
  if (command === 'manifest' && nuget && a && b) {
    const manifest = hostManifest(nuget, a);
    // Written only when it changed, so the resource that embeds it rebuilds only then.
    if (!fs.existsSync(b) || fs.readFileSync(b, 'utf8') !== manifest) fs.writeFileSync(b, manifest);
  } else if (command === 'copy' && nuget && (a === 'x64' || a === 'arm64') && b) {
    copyPayload(nuget, a, b);
  } else {
    console.error(
      'usage: winappsdk-payload.mjs manifest <nuget> <base> <out> | copy <nuget> <x64|arm64> <out>',
    );
    process.exit(2);
  }
}
