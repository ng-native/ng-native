# Results

The latest run of the suite in [WORKLOAD.md](WORKLOAD.md), produced by `harness/report.mjs`. macOS:
[`results/macos-2026-12-02.json`](results/macos-2026-12-02.json), a full run with every change in
[FINDINGS.md](FINDINGS.md) in place, except Tauri, which did not reach the harness that day and is
from [`results/macos-2026-12-01.json`](results/macos-2026-12-01.json). iOS:
[`results/ios-2026-12-01.json`](results/ios-2026-12-01.json), with ng-native measured again with
every change in place
([`results/ios-2026-12-01-ng-native.json`](results/ios-2026-12-01-ng-native.json)). Android:
[`results/android-2026-12-04.json`](results/android-2026-12-04.json), on a Pixel 9a, with `main`
as of 2026-12-04. Release builds, the screen unlocked, App Nap off, one app at a time. [FINDINGS.md](FINDINGS.md) says
what the numbers mean for ng-native.

Read with these in mind:

- **Flutter on the iOS simulator is a debug (JIT) build.** Flutter does not build release for a
  simulator, so its iOS column is not comparable; its macOS column is a release build.
- **iOS launch times include `simctl launch`**, about 1.8 s for every app, so they compare the apps
  with each other and nothing else.
- **ng-native and React Native wait for the main thread** before an operation counts as done (a
  round trip through `AppState`): both commit on the JavaScript thread and mount afterwards. The web
  views count from the paint, Flutter from the end of its frame, SwiftUI from the display link.
- **Android is a phone, not a simulator,** and slows as it heats: the same app's times moved by up
  to 40% between runs on one day. Compare the two Android apps within one run, and Android with
  nothing else.
- **Android launch times include `am start`**, run in the same `adb shell` as the clock reading,
  and its memory is `TOTAL PSS` from `dumpsys meminfo`, not `phys_footprint`.
- **Tauri's times are whole milliseconds:** WKWebView rounds `performance.now()`.
- **Memory is the whole process family:** Electron's helpers and WebKit's WebContent, GPU and
  Networking processes count against the app that started them.
- **macOS apps get the environment a launch from the Finder gives them:** the harness runs each
  executable directly, so it applies the app's own `LSEnvironment` and leaves out allocator
  settings from the shell it runs in. The 2026-12-01 Tauri run had `MallocNanoZone=0` from the
  shell.

## macOS

Apple M4 Pro, 48 GB, macOS 26.6.2. 2026-12-01 and 2026-12-02. 5 timed launches after a warm-up, 8 timed iterations of each operation after two warm-ups; medians. Lower is better; the best in each row is bold.

### Size, launch and idle

|                                 | SwiftUI (native baseline) | ng-native | Flutter | Tauri | Electron |
| ------------------------------- | ------------------------: | --------: | ------: | ----: | -------: |
| App size (MB)                   |                   **0.2** |      40.3 |    37.5 |   3.9 |    251.1 |
| Download, zipped (MB)           |                   **0.1** |      13.8 |    15.4 |   1.6 |    113.7 |
| Launch to first frame (ms)      |                       197 |   **153** |     169 |   331 |      316 |
| First launch after install (ms) |                       222 |   **178** |     452 |   878 |      722 |
| Idle memory (MB)                |                  **23.6** |      31.7 |    73.1 |  80.7 |     91.9 |
| Processes                       |                     **1** |     **1** |   **1** |     5 |        4 |
| Idle CPU (%)                    |                  **0.02** |      0.02 |    0.02 |  0.29 |     0.07 |
| Idle wakeups (/s)               |                   **0.4** |       0.8 |     0.7 |   9.8 |      5.7 |

### Memory under load (MB)

|                                  | SwiftUI (native baseline) | ng-native | Flutter |     Tauri | Electron |
| -------------------------------- | ------------------------: | --------: | ------: | --------: | -------: |
| 1,000 rows                       |                     110.1 |     118.6 |   129.4 | **106.1** |    120.4 |
| 10,000 rows                      |                     896.2 |     777.2 |   619.9 | **196.5** |    226.3 |
| Cleared again                    |                     229.3 |     152.3 |   437.0 | **135.6** |    226.6 |
| Empty again after the operations |                 **182.2** |     254.0 |   210.9 |     207.8 |    413.6 |

### Operations (ms, median)

|              | SwiftUI (native baseline) | ng-native | Flutter |  Tauri |   Electron |
| ------------ | ------------------------: | --------: | ------: | -----: | ---------: |
| `create1k`   |                    238.95 |    292.36 |   69.75 |  28.00 |  **13.41** |
| `replace1k`  |                    279.68 |    396.45 |   63.59 |  19.00 |  **16.60** |
| `update10th` |                     22.29 |     20.65 |   19.45 |   6.00 |   **2.09** |
| `select`     |                     12.46 |     10.02 |   24.48 |   1.00 |   **0.89** |
| `swap`       |                     16.73 |     22.08 |   24.51 |   6.00 |   **1.43** |
| `remove`     |                     30.19 |     73.02 |   13.56 |   6.00 |   **2.85** |
| `create10k`  |                   2219.39 |   3069.06 |  505.18 | 898.00 | **100.23** |
| `append1k`   |                    205.85 |    262.54 |   67.69 |  29.50 |   **9.43** |
| `clear`      |                     46.56 |     97.28 |   13.70 |   2.00 |   **1.28** |

### Relative to the native baseline

|                                | SwiftUI (native baseline) | ng-native | Flutter | Tauri | Electron |
| ------------------------------ | ------------------------: | --------: | ------: | ----: | -------: |
| Operations, geometric mean (x) |                      1.00 |      1.35 |    0.49 |  0.15 | **0.06** |
| Idle memory (x)                |                  **1.00** |      1.34 |    3.09 |  3.41 |     3.89 |
| Launch (x)                     |                      1.00 |  **0.78** |    0.86 |  1.68 |     1.60 |
| App size (x)                   |                   **1.0** |     191.7 |   178.6 |  18.4 |   1195.6 |

<details><summary>Idle memory by process</summary>

- **SwiftUI (native baseline)**: Bench 23.6
- **ng-native**: Benchmark 31.7
- **Flutter**: bench 73.1
- **Tauri**: tauri-bench 30.2, com.apple.audio.SandboxHelper 5.2, com.apple.WebKit.WebContent 22.7, com.apple.WebKit.Networking 7.0, com.apple.WebKit.GPU 15.7
- **Electron**: ElectronBench 44.5, ElectronBench Helper (Renderer) 20.4, ElectronBench Helper 7.0, ElectronBench Helper 20.0

</details>

## iOS simulator

Apple M4 Pro, 48 GB, macOS 26.6.2. 2026-12-01 and 2026-12-02. 5 timed launches after a warm-up, 8 timed iterations of each operation after two warm-ups; medians. Lower is better; the best in each row is bold.

### Size, launch and idle

|                                 | SwiftUI (native baseline) | ng-native | React Native | Flutter |
| ------------------------------- | ------------------------: | --------: | -----------: | ------: |
| App size (MB)                   |                   **0.2** |      31.0 |         28.7 |   167.7 |
| Download, zipped (MB)           |                   **0.1** |       8.8 |          7.7 |    52.4 |
| Launch to first frame (ms)      |                      2046 |  **1853** |         1866 |    2270 |
| First launch after install (ms) |                      2026 |      1958 |     **1894** |    2359 |
| Idle memory (MB)                |                  **51.4** |      61.4 |         54.7 |   159.1 |
| Processes                       |                     **1** |     **1** |        **1** |   **1** |
| Idle CPU (%)                    |                      0.28 |  **0.27** |     **0.27** |    2.44 |
| Idle wakeups (/s)               |                      20.3 |      19.9 |     **19.0** |    24.3 |

### Memory under load (MB)

|                                  | SwiftUI (native baseline) | ng-native | React Native |   Flutter |
| -------------------------------- | ------------------------: | --------: | -----------: | --------: |
| 1,000 rows                       |                 **138.6** |     144.4 |        140.5 |     225.7 |
| 10,000 rows                      |                    1004.0 |     925.2 |        888.0 | **861.0** |
| Cleared again                    |                  **71.1** |     239.1 |        396.6 |     289.3 |
| Empty again after the operations |                  **71.4** |     171.6 |        140.8 |     203.9 |

### Operations (ms, median)

|              | SwiftUI (native baseline) | ng-native | React Native |   Flutter |
| ------------ | ------------------------: | --------: | -----------: | --------: |
| `create1k`   |                **146.84** |    377.37 |       235.87 |    167.90 |
| `replace1k`  |                **230.31** |    799.28 |       640.93 |    329.12 |
| `update10th` |                 **31.46** |     54.70 |        48.16 |     96.73 |
| `select`     |                 **14.22** |     33.85 |        33.53 |     36.22 |
| `swap`       |                 **14.93** |    544.36 |       548.10 |     95.03 |
| `remove`     |                 **31.23** |    143.38 |       138.33 |    122.62 |
| `create10k`  |               **1735.46** |   3840.49 |      2561.50 |   7324.51 |
| `append1k`   |                **163.94** |    404.19 |       280.12 |    361.99 |
| `clear`      |                     47.97 |    421.18 |       399.96 | **25.82** |

### Relative to the native baseline

|                                | SwiftUI (native baseline) | ng-native | React Native | Flutter |
| ------------------------------ | ------------------------: | --------: | -----------: | ------: |
| Operations, geometric mean (x) |                  **1.00** |      4.05 |         3.36 |    2.27 |
| Idle memory (x)                |                  **1.00** |      1.20 |         1.07 |    3.10 |
| Launch (x)                     |                      1.00 |  **0.91** |         0.91 |    1.11 |
| App size (x)                   |                   **1.0** |     163.1 |        151.0 |   882.4 |

<details><summary>Idle memory by process</summary>

- **SwiftUI (native baseline)**: Bench 51.4
- **ng-native**: Benchmark 61.4
- **React Native**: Benchmark 54.7
- **Flutter**: Runner 159.1

</details>

## Android

Pixel 9a (Google Tensor G4), Android 17. 2026-12-04. 5 timed launches after a warm-up, 8 timed iterations of each operation after two warm-ups; medians. Lower is better; the best in each row is bold.

### Size, launch and idle

|                                 | ng-native | React Native |
| ------------------------------- | --------: | -----------: |
| App size (MB)                   |      23.3 |     **21.3** |
| Download, zipped (MB)           |      23.3 |     **21.3** |
| Launch to first frame (ms)      |   **297** |          338 |
| First launch after install (ms) |   **284** |          368 |
| Idle memory (MB)                |     121.8 |    **111.8** |
| Processes                       |     **1** |        **1** |
| Idle CPU (%)                    |  **3.20** |     **3.20** |
| Idle wakeups (/s)               |         - |            - |

### Memory under load (MB)

|                                  | ng-native | React Native |
| -------------------------------- | --------: | -----------: |
| 1,000 rows                       | **216.6** |        232.8 |
| 10,000 rows                      |    1011.6 |    **987.1** |
| Cleared again                    | **806.9** |        926.0 |
| Empty again after the operations | **509.2** |        594.7 |

### Operations (ms, median)

|              |  ng-native | React Native |
| ------------ | ---------: | -----------: |
| `create1k`   |    1534.54 |  **1223.96** |
| `replace1k`  |    1777.01 |  **1409.41** |
| `update10th` | **334.52** |       375.78 |
| `select`     |  **99.49** |       124.80 |
| `swap`       |     618.10 |   **558.26** |
| `remove`     | **329.95** |       356.66 |
| `create10k`  |   29615.38 | **27342.72** |
| `append1k`   |    2166.88 |  **1652.41** |
| `clear`      |     133.64 |   **100.91** |

<details><summary>Idle memory by process</summary>

- **ng-native**: dev.ngnative.bench 121.8
- **React Native**: dev.ngnative.bench 111.8

</details>
