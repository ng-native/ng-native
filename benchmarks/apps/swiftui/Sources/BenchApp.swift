import SwiftUI

#if os(macOS)
  import AppKit
#endif

let appId = "swiftui"

private let tints: [Color] = [Color(hex: 0x1C1C1E), Color(hex: 0x232326), Color(hex: 0x2A2A33)]
private let selectedTint = Color(hex: 0x0A84FF)
private let idColour = Color(hex: 0x8E8E93)
private let labelColour = Color(hex: 0xE5E5EA)

extension Color {
  init(hex: UInt32) {
    self.init(
      .sRGB,
      red: Double((hex >> 16) & 0xFF) / 255,
      green: Double((hex >> 8) & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255
    )
  }
}

@main
struct BenchApp: App {
  #if os(macOS)
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  #endif
  @State private var model = Model()

  var body: some Scene {
    #if os(macOS)
      WindowGroup("Benchmark") {
        ContentView(model: model)
          .frame(width: 800, height: 600)
      }
      .windowResizability(.contentSize)
      .defaultSize(width: 800, height: 600)
    #else
      WindowGroup {
        ContentView(model: model)
      }
    #endif
  }
}

#if os(macOS)
  final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
      // Launched as a bare executable by the harness, not through Launch Services, so bring the
      // window to the front so it is on screen and its display link ticks.
      NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  }
#endif

struct ContentView: View {
  let model: Model

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("\(appId) benchmark")
        .font(.system(size: 13))
        .foregroundStyle(.white)
        .padding(.bottom, 8)
      ScrollView {
        VStack(spacing: 0) {
          ForEach(model.rows, id: \.id) { row in
            RowView(row: row, selected: model.selected == row.id)
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Color.black)
    .task { await Client(model: model).run() }
  }
}

struct RowView: View {
  let row: Row
  let selected: Bool

  var body: some View {
    HStack(spacing: 0) {
      Text(String(row.id))
        .font(.system(size: 12))
        .foregroundStyle(idColour)
        .frame(width: 60, alignment: .leading)
      Text(row.label)
        .font(.system(size: 12))
        .foregroundStyle(labelColour)
    }
    .padding(.vertical, 6)
    .padding(.horizontal, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(selected ? selectedTint : tints[row.id % 3], in: RoundedRectangle(cornerRadius: 8))
    .padding(.bottom, 4)
  }
}
