# Benchmark

The ng-native and React Native apps of the cross-framework benchmark in
[benchmarks/](../../benchmarks): the screen, data and operations in
[WORKLOAD.md](../../benchmarks/WORKLOAD.md), driven by the harness over HTTP. One Expo project
holds both, and the bundle decides which one an app is:

| App id         | Bundle                               | Code                | Platforms                                          |
| -------------- | ------------------------------------ | ------------------- | -------------------------------------------------- |
| `ng-native`    | `EXPO_PUBLIC_BENCH_APP=ng-native`    | `src/ng-native/`    | macOS desktop, iOS, Android                        |
| `react-native` | `EXPO_PUBLIC_BENCH_APP=react-native` | `src/react-native/` | iOS, Android (React Native has no macOS host here) |

`src/workload.ts` is the part both share: the rows, the operations as pure steps from one state to
the next, and the client loop of `benchmarks/harness/reference-client.mjs`. Each side only hands a
state to its framework: two signals and a keyed `@for` on the ng-native side, two `useState`s and a
`key` per row on the React Native side. `bench.json` tells the harness where the builds are.

## Build

From the repository root, after `pnpm install`:

```sh
cd examples/benchmark
pnpm bench:macos                # dist/macos/Benchmark.app (ng-native, AppKit)
pnpm bench:ios:ng-native        # dist/ios/ng-native.app (Release, simulator)
pnpm bench:ios:react-native     # dist/ios/react-native.app (Release, simulator)
pnpm bench:ios:native           # only the native shell, after a native change
pnpm bench:android:ng-native    # dist/android/ng-native.apk (release, arm64-v8a)
pnpm bench:android:react-native # dist/android/react-native.apk (release, arm64-v8a)
pnpm bench:android:native       # only the native shell, after a native change
```

`bench:macos` is `ng-native-desktop package`: a release desktop host with the Hermes bytecode of
the ng-native bundle. React Native 0.88.0 has a prebuilt release host, but this workspace resolves
`react-native-screens` 4.30.1 and `react-native-safe-area-context` 5.11.1 where the prebuilt host
has 4.30.0 and 5.10.1, so the first package builds the host from source (CMake and Ninja, about
ten minutes) into `~/Library/Caches/ng-native/desktop/rn-0.88.0`, and later ones reuse it.

The iOS apps share one native build. `scripts/build-ios.sh native` runs `expo prebuild` and a
Release `xcodebuild` for the simulator, keeps the `.app` as `dist/ios/shell/Benchmark.app`, and
deletes `ios/` and the derived data. Each side then copies the shell, bundles its JavaScript with
`expo export:embed`, compiles it with `hermesc -O` as the Release build phase does, swaps it in as
`main.jsbundle`, sets its own bundle id (`dev.ngnative.bench.ngnative`,
`dev.ngnative.bench.reactnative`) and signs the copy again. A side builds the shell first when
there is none, so either command works from a clean checkout. Delete `dist/ios/shell` to force a
new native build.

The Android apps share one native build the same way. `scripts/build-android.sh native` runs
`expo prebuild` and a release Gradle build for arm64-v8a, keeps the APK and the debug keystore that
signed it in `dist/android/shell/`, and deletes `android/`. Each side copies the shell, bundles its
JavaScript and compiles it as React Native's Gradle plugin does for Hermes (unminified, then
`hermesc -O -output-source-map`, which keeps the debug information out of the bytecode), stores it
as `assets/index.android.bundle`, aligns the copy and signs it again with the shell's keystore. An
APK's application id is in its compiled manifest, so both are `dev.ngnative.bench`, and the harness
installs each before it measures it. Delete `dist/android/shell` to force a new native build.

Then measure from the repository root:

```sh
node benchmarks/harness/run.mjs --platform macos --apps ng-native
BENCH_SIMULATOR=<udid> node benchmarks/harness/run.mjs --platform ios --apps ng-native,react-native
node benchmarks/harness/run.mjs --platform android --apps ng-native,react-native
```

## Where it differs from WORKLOAD.md

- **One native iOS binary for both apps.** Both `.app`s hold the same native code, built from this
  project: Expo, React Native 0.88.0 and `react-native-safe-area-context`, plus the few lines the
  `@ng-native/metro` config plugin writes into the app delegate (a scene delegate and the status
  bar hook). No ng-native package has native iOS code of its own, so the React Native app carries
  nothing of ng-native's beyond those lines, and the two differ only in their bundle. A separate
  native build per side would cost a second Xcode build and its disk for no difference in what
  runs.
- **The React Native app cannot quit itself.** iOS has no API for it, so on `quit` it posts its
  result and the harness ends it with `simctl terminate`, as it does for every iOS app, and on
  Android with `am force-stop`. The
  ng-native app does the same on iOS. On macOS it calls `AppWindows.quit()`, which in the packaged
  app does not end the process, so there too the harness ends it (SIGTERM).
- **One native Android binary for both apps, with one module of the benchmark's own.** Both APKs
  hold the same native code: Expo, React Native 0.88.0, `react-native-safe-area-context`, the
  Android code of `@ng-native/components` (autolinked, and unused by the React Native app), and
  `modules/bench-mounted`, which the frame wait uses on Android (WORKLOAD.md). Android answers
  `AppState` from a background thread rather than the UI thread, so the round trip that times a
  mount on iOS would answer before it there; `BenchMounted.mounted()` answers after the UI thread's
  next frame has mounted and drawn instead. Its manifest also allows the cleartext HTTP the harness
  speaks.
- **The long poll is an XMLHttpRequest.** `fetch` has no timeout to set, and the native HTTP stack
  on iOS and macOS ends a request after 60 seconds without a response. `GET /cmd` is an
  `XMLHttpRequest` with a ten-minute `timeout` instead; the posts use `fetch`.
- **Safe area.** On iOS both sides inset the page by the safe area with
  `react-native-safe-area-context`'s native view, `<safe-area-view>` on the ng-native side and its
  `SafeAreaView` on the React Native side, so both trees have the same provider and view above the
  page. The 12-point padding is added to the inset.
