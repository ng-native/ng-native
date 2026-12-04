# Flutter benchmark app

The workload in [WORKLOAD.md](../../WORKLOAD.md) as an idiomatic Flutter app, app id `flutter`,
bundle id `dev.ngnative.bench.flutter`, for macOS and the iOS simulator.

- State lives in one `StatefulWidget` and changes through `setState`.
- Every row is built: `SingleChildScrollView` + `Column`, never `ListView.builder`. Each row is a
  `StatelessWidget` keyed with `ValueKey(row.id)`; nothing is memoised beyond what Flutter does by
  default.
- An operation is done at `await WidgetsBinding.instance.endOfFrame`, timed with `Stopwatch`.
- The protocol client is `dart:io`'s `HttpClient`, a port of `harness/reference-client.mjs`.
  `BENCH_PORT` is read from the environment where the platform passes it (macOS does; on the iOS
  simulator `SIMCTL_CHILD_BENCH_PORT` did not reach `Platform.environment` in testing, so the app
  uses the default 51742 there).
- `quit` posts its result and calls `exit(0)`.

The project was made with `flutter create --platforms=macos,ios --org dev.ngnative.bench
--project-name bench`, then edited: `lib/main.dart`, the bundle ids, `NSAllowsLocalNetworking` in
both `Info.plist` files, `com.apple.security.network.client` in both macOS entitlements files, and
an 800 x 600 non-resizable window titled `Benchmark` (`macos/Runner/MainFlutterWindow.swift`,
`MainMenu.xib`, and `CFBundleName`, which Flutter uses as the window title). Material comes from
`package:material_ui`, as the Flutter 3.50 template does (`package:flutter/material.dart` is
deprecated there).

## Build

Needs Flutter (tested with 3.50.1 stable, Dart 3.14.0) and Xcode (tested with 27.2). From this
folder:

```sh
# macOS, release (AOT)
flutter build macos --release
mkdir -p dist/macos && ditto build/macos/Build/Products/Release/bench.app dist/macos/bench.app

# iOS simulator, debug (JIT) - see "Deviations"
flutter build ios --simulator --debug
mkdir -p dist/ios && ditto build/ios/iphonesimulator/Runner.app dist/ios/Runner.app
```

`bench.json` runs the same commands, so `node harness/run.mjs --platform macos --build` works. The
harness measures the copies in `dist/` (gitignored). `flutter clean` afterwards frees about 1 GB.

## Deviations

**The iOS simulator build is a debug (JIT) build, not release.** Flutter cannot build release or
profile for the simulator: `flutter build ios --simulator --release` stops with "Release mode is not
supported for simulators", and the assemble step refuses AOT for an `iphonesimulator` SDK
("release/profile builds are only supported for physical devices"). The engine's release
`Flutter.xcframework` does have a simulator slice, but it is the JIT engine (its strings are
identical to the debug slice's), so there is no AOT runtime to run on the simulator at all.
`--jit-release` is refused for the simulator too.

So the iOS numbers are Flutter's debug mode: Dart runs JIT-compiled from kernel, with asserts
enabled (checked at runtime: launched standalone with `simctl launch`, `assert` runs;
`FLTEnableDartAsserts = false` in `Info.plist` and `--extra-front-end-options=--no-enable-asserts`
did not turn them off), the framework's debug-only checks on, and a VM service in the process. This
is much slower than a release build (in a smoke run, `create10k` took about 7.5 s on the simulator
against about 0.5 s for the macOS release build on the same Mac) and the `.app` is larger (about
168 MB, mostly the debug engine and kernel). Treat the iOS-simulator Flutter row as "not
comparable"; a fair iOS number needs a release build on a physical device.

**The macOS build is universal** (arm64 and x86_64), Flutter's default with Xcode 27. `flutter config
--enable-macos-arm64-only` builds arm64 only, which roughly halves the binary size.
