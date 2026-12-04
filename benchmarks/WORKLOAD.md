# The benchmark workload

Every app in `benchmarks/apps` (and the ng-native app in `examples/benchmark`) implements exactly
this. A comparison is only as fair as its sameness: the same tree, the same data, the same steps,
the same definition of "done". Where a framework cannot do something the same way, its app says so
in its README and the result table carries the note.

The operations are [js-framework-benchmark](https://github.com/krausest/js-framework-benchmark)'s,
the suite the Preact, Svelte and Solid comparisons come from, adapted from an HTML table to a native
list.

## The screen

A single window (desktop) or screen (mobile), black (`#000000`) background:

- **Window size (desktop):** 800 x 600 points, not resizable for the run. Title `Benchmark`.
- **Page:** a column filling the window, padding 12 on every side (on mobile, inside the safe area).
- **Header:** one text, `<framework id> benchmark`, white `#ffffff`, 13 pt, margin-bottom 8.
- **List:** a vertical scroll container filling the rest of the page. **Not virtualised**: every
  row is a real view (a DOM element, a widget, a native view) whether or not it is on screen, as in
  js-framework-benchmark's table. `ScrollView` + `Column`/`VStack`/`@for`, never `FlatList`,
  `ListView.builder`, `LazyVStack` or `List`. (A virtualised variant is a separate, later suite.)
- **Row:** a horizontal container: padding 6 vertical and 10 horizontal, corner radius 8,
  margin-bottom 4, background `TINTS[id % 3]` where `TINTS = ['#1c1c1e', '#232326', '#2a2a33']`. A
  selected row's background is `#0a84ff` instead. Two texts inside:
  - the id: width 60, colour `#8e8e93`, 12 pt
  - the label: colour `#e5e5ea`, 12 pt
- System font everywhere. No shadows, no images, no animation.

## The data

```text
ADJECTIVES = ['pretty', 'large', 'big', 'small', 'tall', 'short', 'long', 'handsome', 'plain',
              'quaint', 'clean', 'elegant', 'easy', 'angry', 'crazy', 'helpful', 'mushy', 'odd',
              'unsightly', 'adorable', 'important', 'inexpensive', 'cheap', 'expensive', 'fancy']
COLOURS    = ['red', 'yellow', 'blue', 'green', 'pink', 'brown', 'purple', 'brown', 'white',
              'black', 'orange']
NOUNS      = ['table', 'chair', 'house', 'bbq', 'desk', 'car', 'pony', 'cookie', 'sandwich',
              'burger', 'pizza', 'mouse', 'keyboard']
```

A row is `{ id, label }`. `id` comes from one counter per app that starts at 1 and never resets, so
a replaced row never reuses an old id (frameworks must not get to keep a row because its key
matched). `label = ADJECTIVES[id % 25] + ' ' + COLOURS[id % 11] + ' ' + NOUNS[id % 13]`.
Deterministic, so every app builds the same strings.

`build(n)` returns `n` new rows. State is `rows` (a list) and `selected` (an id, or none).

## The operations

Each operation has an untimed **setup** and a timed **run**. The app performs the setup, waits for
the frame that shows it plus 50 ms of quiet, then times the run.

| op           | setup                                   | run                                                      |
| ------------ | --------------------------------------- | -------------------------------------------------------- |
| `create1k`   | `rows = []`                             | `rows = build(1000)`                                     |
| `replace1k`  | `rows = build(1000)`                    | `rows = build(1000)`                                     |
| `update10th` | `rows = build(1000)`                    | every row at an index divisible by 10: `label += ' !!!'` |
| `select`     | `rows = build(1000)`, `selected = none` | `selected = rows[5].id`                                  |
| `swap`       | `rows = build(1000)`                    | swap the rows at index 1 and 998                         |
| `remove`     | `rows = build(1000)`                    | remove the row at index 5                                |
| `create10k`  | `rows = []`                             | `rows = build(10000)`                                    |
| `append1k`   | `rows = build(1000)`                    | `rows = rows + build(1000)`                              |
| `clear`      | `rows = build(1000)`                    | `rows = []`                                              |

Write each the obvious, idiomatic way for the framework: a signal set, `setState`, a
`@State`/`@Observable` mutation, an immutable list replacement. Keyed by row id wherever the
framework has keys (`track row.id`, `key`, `ValueKey`, `ForEach(id:)`). No manual memoisation
beyond what the framework does by default and what its docs recommend for a list.

### When an operation is done

The time is from just before the state change to **the first frame after the framework has
committed the change**, with the change in the views that draw it:

| framework               | how the app waits                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web (Electron, Tauri)   | `requestAnimationFrame` then `setTimeout(0)` inside it (paint ran)                                                                                                                                                        |
| ng-native, React Native | the same, then the app's own `BenchMounted.mounted()`: on iOS and macOS, answered on the main thread after Core Animation commits the run-loop turn that mounted the change; on Android, after the UI thread's next frame |
| Flutter                 | `await WidgetsBinding.instance.endOfFrame`                                                                                                                                                                                |
| SwiftUI                 | the next display-link tick after the change's run-loop turn                                                                                                                                                               |

ng-native and React Native commit on the JavaScript thread and mount the views on the main thread
afterwards, and a JavaScript frame callback does not wait for the mount: without the round trip, a
change the main thread took seconds to mount read as done in milliseconds. The answer of a
main-queue method comes after every mount queued before it, but not always after the drawing: when
it is queued before the mount block starts, both run in the same run-loop turn, before AppKit and
UIKit lay out, draw and commit, and the time leaves those out. So the app waits with a module of
its own ([`examples/benchmark/modules/bench-mounted`](../examples/benchmark/modules/bench-mounted)).
On iOS and macOS it answers from a one-shot run-loop observer ordered after Core Animation's commit,
as the SwiftUI app's display-link tick comes after it. On Android it answers after the UI thread's
next frame, whose callbacks mount what was committed and whose traversal draws it.

Clock: `performance.now()` (JS), `Stopwatch` (Dart), `CACurrentMediaTime()` (Swift). Report
milliseconds with at least 0.01 precision.

## The protocol

The harness runs an HTTP server on `127.0.0.1:51742` (`BENCH_PORT` overrides the port where the
app can read the environment; the default is fine everywhere). Every request and response body is
JSON. Responses carry `Access-Control-Allow-Origin: *`. The app is the client throughout:

1. **First frame.** Once the initial screen (header, empty list) has been drawn - the same frame
   rule as an operation - the app sends `POST /ready` with `{ "app": "<id>", "t": <epoch ms> }`.
   `t` is wall-clock time (`Date.now()`, `DateTime.now().millisecondsSinceEpoch`,
   `Date().timeIntervalSince1970 * 1000`). The harness took its own wall-clock time just before it
   launched the process, so launch time is `t - launchedAt`. On Android it reads the device's
   clock instead, in the shell that starts the app, so the two clocks never meet.
2. **Commands.** The app then loops: `GET /cmd?app=<id>` (the server holds the request until it
   has a command, so this can wait minutes: no client timeout under 10 minutes), performs the
   command, `POST /result`, and asks again. Commands:
   - `{ "cmd": "run", "op": "<op>" }`: setup, wait, run, wait. Result:
     `{ "app", "cmd": "run", "op", "ms": <number> }`.
   - `{ "cmd": "state", "rows": <n> }`: untimed, `rows = build(n)` (or `[]` for 0) and
     `selected = none`, then wait for the frame. Result: `{ "app", "cmd": "state", "rows": n }`.
     The harness reads memory after it.
   - `{ "cmd": "quit" }`: post the result `{ "app", "cmd": "quit" }` and exit the process.
3. **Errors.** If something throws, `POST /result` with `{ "app", "error": "<message>" }`. The
   harness fails the run rather than recording a number.

Do not log per row, do not log per operation in release builds, and do not keep any developer
tooling running (no debugger, no dev server, no hot reload) in a measured build.

## App ids

`ng-native`, `react-native`, `electron`, `tauri`, `flutter`, `swiftui`. A suffix after a dash for a
variant (`electron-vanilla`).

## Builds that are measured

Release builds only, built the way the framework's docs say to ship:

- **macOS:** a `.app` bundle. The harness runs `Contents/MacOS/<executable>` directly (through
  `harness/proctree exec`) and measures the whole process family.
- **iOS simulator:** a Release-configuration `.app` for the simulator, installed with
  `xcrun simctl install`, launched with `xcrun simctl launch`. Bundle ids:
  `dev.ngnative.bench.<id with dashes removed>`, e.g. `dev.ngnative.bench.reactnative`.
- **Android:** a release APK (arm64-v8a), installed with `adb install`, launched with
  `am start -n <package>/.MainActivity` on one device. The harness forwards the port to the device
  with `adb reverse`, so the app reaches it on `127.0.0.1` there too, and the app must allow
  cleartext traffic (`android:usesCleartextTraffic`).
- On iOS and macOS, App Transport Security must allow plain HTTP to `127.0.0.1`
  (`NSAppTransportSecurity` / `NSAllowsLocalNetworking = true`), and a sandboxed macOS app needs
  the `com.apple.security.network.client` entitlement.

Each app's folder has a `bench.json` telling the harness where its builds land:

```json
{
  "id": "flutter",
  "macos": {
    "build": "flutter build macos --release",
    "app": "build/macos/Build/Products/Release/bench.app"
  },
  "ios": { "build": "...", "app": "...", "bundleId": "dev.ngnative.bench.flutter" }
}
```

Paths are relative to the app's folder. A platform the app does not run on is left out.
