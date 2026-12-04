import QuartzCore

#if os(macOS)
  import AppKit
#else
  import UIKit
#endif

/// Waits for the next display-link tick after the current run-loop turn, WORKLOAD.md's "done" for
/// SwiftUI, and returns `CACurrentMediaTime()` taken inside that tick.
///
/// Called synchronously right after a state change, on the main thread. It does not start the
/// display link straight away: a vsync already queued on the main run loop could then fire before
/// SwiftUI's update is committed. Instead a one-shot run-loop observer, ordered after every other
/// `beforeWaiting`/`exit` observer (UIKit's and AppKit's Core Animation commit, which is where
/// SwiftUI renders an `@Observable` change), marks the end of the change's turn. Only then is the
/// display link added, so its first tick is the first vsync after the commit.
@MainActor
enum FrameWait {
  @discardableResult
  static func next() async -> CFTimeInterval {
    await withCheckedContinuation { (continuation: CheckedContinuation<CFTimeInterval, Never>) in
      let activities = CFRunLoopActivity.beforeWaiting.rawValue | CFRunLoopActivity.exit.rawValue
      let observer = CFRunLoopObserverCreateWithHandler(nil, activities, false, CFIndex.max) { _, _ in
        MainActor.assumeIsolated {
          Tick(continuation).start()
        }
      }
      CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    }
  }
}

/// A one-shot display link: resumes the continuation on its first tick and invalidates itself.
@MainActor
private final class Tick: NSObject {
  private let continuation: CheckedContinuation<CFTimeInterval, Never>
  private var link: CADisplayLink?

  init(_ continuation: CheckedContinuation<CFTimeInterval, Never>) {
    self.continuation = continuation
  }

  func start() {
    #if os(macOS)
      // macOS 14+: a CADisplayLink bound to the screen the benchmark window is on.
      let view = NSApp.windows.first(where: \.isVisible)?.contentView
      guard let link = view?.displayLink(target: self, selector: #selector(fire))
        ?? NSScreen.main?.displayLink(target: self, selector: #selector(fire))
      else {
        continuation.resume(returning: CACurrentMediaTime())
        return
      }
    #else
      let link = CADisplayLink(target: self, selector: #selector(fire))
    #endif
    self.link = link  // the link retains its target until invalidated, so this cycle is broken in fire()
    link.add(to: .main, forMode: .common)
  }

  @objc private func fire() {
    let now = CACurrentMediaTime()
    link?.invalidate()
    link = nil
    continuation.resume(returning: now)
  }
}
