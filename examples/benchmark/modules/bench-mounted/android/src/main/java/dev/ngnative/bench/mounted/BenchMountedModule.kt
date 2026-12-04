package dev.ngnative.bench.mounted

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.modules.core.ReactChoreographer
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `mounted()`: resolves once the UI thread has mounted every commit made before the call, and drawn
 * the frame that shows them. The Android half of the benchmark's frame wait (src/workload.ts).
 *
 * React Native's Fabric mounts on the UI thread in a frame callback (`DISPATCH_UI`), and the views
 * are measured and drawn in the same frame's traversal after it. Native module calls do not run on
 * the UI thread on Android, so a call that only answers, as `AppState.getCurrentAppState` does
 * on iOS, can answer before the mount. This waits for the next frame's `IDLE_EVENT` callback, the
 * last type React Native runs in a frame and so after its mount, then answers from a message
 * posted behind that frame, so after its traversal too.
 */
class BenchMountedModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("BenchMounted")

    AsyncFunction("mounted") { promise: Promise ->
      UiThreadUtil.runOnUiThread {
        ReactChoreographer.getInstance()
            .postFrameCallback(ReactChoreographer.CallbackType.IDLE_EVENT) {
              main.post { promise.resolve(null) }
            }
      }
    }
  }
}
