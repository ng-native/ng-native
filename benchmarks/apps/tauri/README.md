# Tauri benchmark app

App id `tauri`. A Tauri 2.13 shell (`tauri` crate 2.13.0, `@tauri-apps/cli` 2.13.0) around the
Angular web build in `../web`, in the system WKWebView.

```sh
cd benchmarks/apps/tauri
pnpm install --frozen-lockfile && pnpm run build   # what bench.json runs
```

The build compiles the web app, runs `tauri build --bundles app` (release profile, app bundle only,
no dmg), moves the bundle to `dist/TauriBench.app` and deletes `src-tauri/target` (gigabytes; set
`KEEP_TARGET=1` to keep it for a faster rebuild).

- Window 800 x 600, not resizable, title `Benchmark` (`src-tauri/tauri.conf.json`).
- The CSP allows `connect-src http://127.0.0.1:51742`, and `src-tauri/Info.plist` (merged into the
  bundle's) sets `NSAllowsLocalNetworking`.
- `quit` is a Rust command (`src-tauri/src/main.rs`) the page invokes after posting its result.
- The release profile uses LTO, one codegen unit and `strip`, as Tauri's app-size guide recommends.

Deviations:

- Times are whole milliseconds, not the 0.01 ms the workload asks for: WKWebView clamps
  `performance.now()` to 1 ms (cross-origin isolation headers did not change that, so they are not
  set). Medians of the fast operations are therefore coarse.
- `create10k` is about 1 s, mostly WebKit layout: a plain-DOM probe of the same 10,000 rows and CSS,
  no Angular, takes ~900 ms of forced layout in Safari 26.6 too.
- The 800 x 600 is the content below the title bar (Tauri sets the window's inner size), as in
  the Flutter and SwiftUI apps; the Electron app's 800 x 600 includes the title bar.
- `backgroundThrottling` is `disabled`, as in the Electron app, so the run does not stall if
  another window covers this one.
