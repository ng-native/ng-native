# Cross-framework benchmarks

How ng-native compares with the other ways to ship one codebase to native platforms: React Native,
Flutter, Electron and Tauri, with SwiftUI as the pure-native reference line. The same app, built
the same way in each, measured by the same harness on the same machine.

- [WORKLOAD.md](WORKLOAD.md): what every app does, exactly. The screen, the data, the operations
  (js-framework-benchmark's create, replace, update every tenth row, select, swap, remove, create
  10,000, append, clear), when an operation counts as done, and the protocol an app speaks.
- [RESULTS.md](RESULTS.md): the latest numbers.
- [FINDINGS.md](FINDINGS.md): where ng-native loses, why, and what it would take to win.

## The apps

| Folder                                           | App id         | macOS | iOS simulator          |
| ------------------------------------------------ | -------------- | ----- | ---------------------- |
| [`../examples/benchmark`](../examples/benchmark) | `ng-native`    | yes   | yes                    |
| [`../examples/benchmark`](../examples/benchmark) | `react-native` | -     | yes                    |
| [`apps/swiftui`](apps/swiftui)                   | `swiftui`      | yes   | yes                    |
| [`apps/flutter`](apps/flutter)                   | `flutter`      | yes   | debug only (see below) |
| [`apps/electron`](apps/electron)                 | `electron`     | yes   | -                      |
| [`apps/tauri`](apps/tauri)                       | `tauri`        | yes   | -                      |

Electron and Tauri load the same Angular production build, [`apps/web`](apps/web), so the two
differ only in their shell. Each folder's README says how to build it and where it departs from the
workload. `benchmarks/` is its own pnpm workspace (`pnpm-workspace.yaml`), so Electron, Tauri and
the Angular CLI never touch the root lockfile; the ng-native app lives in the root workspace, where
its packages are.

Flutter will not build release (AOT) for the iOS simulator, so its iOS column is a JIT debug build
and is not comparable. A fair iOS number for Flutter needs a physical device.

## Running

```sh
# Build what you want to measure (each app's bench.json has its build command; --build runs it)
node harness/run.mjs --platform macos --build

# Measure: every app with a build for the platform, one at a time
node harness/run.mjs --platform macos
BENCH_SIMULATOR=<udid> node harness/run.mjs --platform ios

# Tables: they replace RESULTS.md from `## macOS` down, below its hand-written notes
node harness/report.mjs results/macos-<stamp>.json results/ios-<stamp>.json > tables.md
pnpm format
```

`--apps a,b` picks apps, `--allow-locked` measures with the screen locked (only to compare one app
with itself, never across apps), and `--launches` (default 5), `--iterations` (default 10, the
first two warm-up) and `--idle-secs` (default 10) set the counts. On iOS, `BENCH_SIMULATOR` can be
left out when exactly one simulator is booted.

For numbers worth keeping: a plugged-in Mac, nothing else running, the screen unlocked for the whole
run (the harness refuses to start an app while it is locked, because a locked screen stops a web
view drawing and changes every app's frame timing), and a simulator nothing else uses.

## What the harness measures

`harness/run.mjs`, per app:

- **Size:** the `.app` on disk (symbolic links counted once), and zipped with `ditto`, roughly the
  download.
- **Launch:** process start to the app's first frame, which the app reports. Median of five launches
  after one warm-up launch, which is reported separately (a fresh build compiles and caches on its
  first launch).
- **Idle:** memory three seconds after the first frame, then CPU and wakeups over ten seconds.
- **Operations:** each one ten times, the first two discarded as warm-up; the median.
- **Memory under load:** on the fresh launch, before any operation, with 1,000 rows, 10,000 rows,
  and cleared again; then once more, empty, after the operations (a runtime that keeps its heap at
  its high-water mark shows it there).

Memory is `phys_footprint` (Activity Monitor's Memory column) summed over the app's whole process
family: its children and every process macOS holds it responsible for, so Electron's helpers and a
web view's WebContent, GPU and Networking processes count against the app that started them
(`harness/proctree.c`). The harness starts each macOS app through `proctree exec`, which makes the
app responsible for itself; started from a terminal, its web view's helpers would be charged to the
terminal.

`node --test harness/*.test.mjs` runs the harness's own tests.
