import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow {
  override func awakeFromNib() {
    let flutterViewController = FlutterViewController()
    self.contentViewController = flutterViewController

    // WORKLOAD.md: an 800 x 600 point window titled Benchmark, not resizable for the run.
    self.title = "Benchmark"
    self.styleMask.remove(.resizable)
    self.setContentSize(NSSize(width: 800, height: 600))
    self.center()

    RegisterGeneratedPlugins(registry: flutterViewController)

    super.awakeFromNib()
  }
}
