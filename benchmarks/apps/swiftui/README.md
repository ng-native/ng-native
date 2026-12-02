# SwiftUI benchmark app

The native reference line for the benchmark: the workload in [WORKLOAD.md](../../WORKLOAD.md) as a
plain SwiftUI app, for macOS and the iOS simulator. App id `swiftui`, bundle id
`dev.ngnative.bench.swiftui`.

## Build

```sh
./build.sh macos   # dist/macos/Bench.app
./build.sh ios     # dist/ios/Bench.app, arm64 iOS simulator
```

No Xcode project: `build.sh` compiles `Sources/*.swift` with `swiftc -O -wmo` (Swift 6 language
mode) against the platform SDK, writes the `Info.plist` by hand, and signs the bundle ad hoc
(`codesign -s -`). Each build starts from an empty bundle; the module cache goes in a temporary
directory that is deleted when the script exits. `bench.json` points the harness at both bundles,
so `node benchmarks/harness/run.mjs --platform macos --apps swiftui --build` builds and runs it.

Targets: `arm64-apple-macos14.0` and `arm64-apple-ios17.0-simulator`. The macOS app is
unsandboxed. Both plists set `NSAppTransportSecurity` / `NSAllowsLocalNetworking`.

Built and checked with:

| tool          | version                     |
| ------------- | --------------------------- |
| Xcode         | 27.2 (27B52)                |
| Swift         | 6.4.2 (swiftlang-6.4.2.1.9) |
| macOS SDK     | 27.2, run on macOS 26.6.2   |
| iOS simulator | SDK 27.2, iOS 27.2 runtime  |

## How it is written

- `Model.swift`: an `@Observable` model holding `rows` and `selected`, the id counter, and each
  operation's setup and run as plain mutations (`rows = build(1000)`, `rows.swapAt(1, 998)`,
  `rows[i].label += " !!!"`, ...).
- `BenchApp.swift`: the screen. `ScrollView { VStack(spacing: 0) { ForEach(model.rows, id: \.id) } }`,
  so every row is a real view; no `LazyVStack` or `List`. On macOS the window is a `WindowGroup`
  titled `Benchmark` with an 800 x 600 frame and `.windowResizability(.contentSize)`, so it cannot
  be resized.
- `Client.swift`: the protocol from `harness/reference-client.mjs` over `URLSession`, with a one-hour
  request timeout for the long-polled `GET /cmd`. The port is `BENCH_PORT` from the environment, or
  a `-BENCH_PORT <n>` launch argument, else 51742. `quit` posts its result and calls `exit(0)`.
- `FrameWait.swift`: the frame wait, below.

## Frame wait

WORKLOAD.md's rule for SwiftUI is "the next display-link tick after the change's run-loop turn".
Right after the state change, on the main thread, `FrameWait.next()` adds a one-shot
`CFRunLoopObserver` for `beforeWaiting` and `exit` with order `CFIndex.max`, so it runs after every
other observer at the end of that turn, including the Core Animation commit observer in which UIKit
and AppKit lay out and commit the SwiftUI update. Only from that observer does it add a
`CADisplayLink` (`CADisplayLink(target:selector:)` on iOS; on macOS 14+ the window content view's
`NSView.displayLink(target:selector:)`, so the link follows the window's screen). The time is
`CACurrentMediaTime()` taken inside the link's first callback, which then invalidates the link.

Why not add the display link straight away: when a change takes longer than a frame, the vsync for
the link can already be queued on the main run loop, and the run loop services a pending port
before its `beforeWaiting` observers. The first tick could then come before SwiftUI had committed
the change. Starting the link after the commit means its first tick is the first vsync after the
change is on its way to the render server. Because the tick is delivered on the main thread, any
follow-up work SwiftUI does in later turns (a second layout pass for the new content size) also
finishes before it, as `requestAnimationFrame` plus `setTimeout(0)` does for the web apps.

This was checked with a throwaway instrumented build that timestamped each row's `body`, the
observer and the tick: on both platforms, for every operation, the last row `body` came before the
observer, and the observer before the tick. `CVDisplayLink` was not used: it is deprecated and ticks
on its own thread, so it would need a hop back to the main thread to see SwiftUI's state.

## Deviations

- **macOS scroll bar gutter:** with "Show scroll bars" set to always (or a mouse attached), AppKit
  reserves room for a legacy scroller on the right of the `ScrollView`, so rows end about 16 points
  short of the 12-point page padding. That is the platform's default scroll view, left as is.
- **macOS activation:** the harness runs the executable directly rather than through Launch
  Services, so the app delegate calls `NSApp.activate(ignoringOtherApps: true)` at launch to bring
  the window in front and keep it on screen.
- **iOS orientation:** portrait only.
