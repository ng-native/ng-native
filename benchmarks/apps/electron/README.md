# Electron benchmark app

App id `electron`. An Electron 45.5.0 shell around the Angular web build in `../web`, packaged with
`@electron/packager` 20.3.1 into an unsigned release `.app` with the default `app.asar`.

```sh
cd benchmarks/apps/electron
pnpm install --frozen-lockfile && pnpm run build   # what bench.json runs
```

The build compiles the web app, stages `main.cjs` and the web build in `out/stage`, packages it,
moves the bundle to `dist/ElectronBench.app` and deletes `out/`.

- The page loads from a custom `app://` scheme registered as standard and secure (Electron's
  recommendation over `file://`), at `app://bench/index.html?app=electron`.
- Window 800 x 600, not resizable, title `Benchmark`. No devtools, no preload.
- `Info.plist` gets `NSAllowsLocalNetworking`.
- The `app://` responses carry COOP `same-origin` and COEP `require-corp`, so the page is
  cross-origin isolated and `performance.now()` has microsecond resolution instead of Chromium's
  0.1 ms. The harness's CORS headers satisfy COEP for its requests.
- The 800 x 600 is the window frame, title bar included (Electron's default), so the page is
  shorter by the title bar's height than in the Tauri, Flutter and SwiftUI apps, whose 800 x 600 is
  the content below the title bar.

Deviation: `webPreferences.backgroundThrottling` is `false`, so the run does not stall if another
window covers this one (Chromium pauses `requestAnimationFrame` in an occluded window otherwise).
It does not change how a visible window renders.
