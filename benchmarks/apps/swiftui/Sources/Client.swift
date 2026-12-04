import Foundation
import QuartzCore

/// The harness protocol from WORKLOAD.md (a port of harness/reference-client.mjs).
@MainActor
struct Client {
  let model: Model

  private static let base: URL = {
    // The environment, or a `-BENCH_PORT <n>` launch argument (read through UserDefaults), which
    // is how a port reaches an iOS app launched without `SIMCTL_CHILD_` variables.
    let port = ProcessInfo.processInfo.environment["BENCH_PORT"]
      ?? UserDefaults.standard.string(forKey: "BENCH_PORT") ?? "51742"
    return URL(string: "http://127.0.0.1:\(port)")!
  }()

  /// `GET /cmd` is held open until the harness has a command, which can take minutes.
  private static let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 3600
    configuration.timeoutIntervalForResource = 3600
    return URLSession(configuration: configuration)
  }()

  func run() async {
    do {
      // The initial state (header, empty list) is already in the first frame's tree.
      await FrameWait.next()
      try await post("/ready", ["t": Date().timeIntervalSince1970 * 1000])
      while true {
        let command = try await nextCommand()
        do {
          if try await perform(command) { break }
        } catch {
          try await post("/result", ["error": String(describing: error)])
        }
      }
    } catch {
      // The harness is gone: nothing to report to.
    }
    exit(0)
  }

  /// Runs one command and posts its result. Returns true on `quit`.
  private func perform(_ command: [String: Any]) async throws -> Bool {
    switch command["cmd"] as? String {
    case "run":
      guard let op = command["op"] as? String else { throw BenchError("run without an op") }
      try model.setup(op)
      await FrameWait.next()
      try await Task.sleep(for: .milliseconds(50))
      let start = CACurrentMediaTime()
      try model.run(op)
      let end = await FrameWait.next()
      try await post("/result", ["cmd": "run", "op": op, "ms": (end - start) * 1000])
    case "state":
      let count = command["rows"] as? Int ?? 0
      model.rows = count > 0 ? model.build(count) : []
      model.selected = nil
      await FrameWait.next()
      try await post("/result", ["cmd": "state", "rows": count])
    case "quit":
      try await post("/result", ["cmd": "quit"])
      return true
    default:
      throw BenchError("unknown command \(command["cmd"] ?? "nil")")
    }
    return false
  }

  private func nextCommand() async throws -> [String: Any] {
    var components = URLComponents(url: Self.base.appending(path: "cmd"), resolvingAgainstBaseURL: false)!
    components.queryItems = [URLQueryItem(name: "app", value: appId)]
    let (data, response) = try await Self.session.data(from: components.url!)
    try check(response)
    guard let command = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw BenchError("command is not a JSON object")
    }
    return command
  }

  private func post(_ path: String, _ body: [String: Any]) async throws {
    var request = URLRequest(url: Self.base.appending(path: String(path.dropFirst())))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: body.merging(["app": appId]) { a, _ in a })
    let (_, response) = try await Self.session.data(for: request)
    try check(response)
  }

  private func check(_ response: URLResponse) throws {
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw BenchError("harness answered \((response as? HTTPURLResponse)?.statusCode ?? -1)")
    }
  }
}
