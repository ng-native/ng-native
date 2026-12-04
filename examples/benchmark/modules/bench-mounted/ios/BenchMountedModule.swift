import ExpoModulesCore

/// The benchmark's "mounted": answered on the main thread after Core Animation has committed the
/// run-loop turn that mounted the change. The call is queued on the main queue after the mount, and
/// the answer waits for the run loop's before-waiting step, ordered after Core Animation's commit
/// observer (2000000), so the layout, drawing and commit of the change are counted every time.
public class BenchMountedModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BenchMounted")

    AsyncFunction("mounted") { (promise: Promise) in
      DispatchQueue.main.async {
        let activities = CFRunLoopActivity.beforeWaiting.rawValue | CFRunLoopActivity.exit.rawValue
        let observer = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, activities, false, 2_000_001) { _, _ in
          promise.resolve(nil)
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
      }
    }
  }
}
