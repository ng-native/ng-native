import Observation

private let adjectives = [
  "pretty", "large", "big", "small", "tall", "short", "long", "handsome", "plain", "quaint", "clean",
  "elegant", "easy", "angry", "crazy", "helpful", "mushy", "odd", "unsightly", "adorable", "important",
  "inexpensive", "cheap", "expensive", "fancy",
]
private let colours = ["red", "yellow", "blue", "green", "pink", "brown", "purple", "brown", "white", "black", "orange"]
private let nouns = [
  "table", "chair", "house", "bbq", "desk", "car", "pony", "cookie", "sandwich", "burger", "pizza", "mouse",
  "keyboard",
]

struct Row: Identifiable, Equatable {
  let id: Int
  var label: String
}

/// The whole app state: `rows` and `selected`, as WORKLOAD.md defines them.
@MainActor
@Observable
final class Model {
  var rows: [Row] = []
  var selected: Int?

  /// One counter per app, starting at 1, never reset.
  @ObservationIgnored private var nextId = 1

  func build(_ count: Int) -> [Row] {
    var built = [Row]()
    built.reserveCapacity(count)
    for _ in 0..<count {
      let id = nextId
      nextId += 1
      built.append(Row(id: id, label: "\(adjectives[id % 25]) \(colours[id % 11]) \(nouns[id % 13])"))
    }
    return built
  }

  /// The untimed setup of an operation.
  func setup(_ op: String) throws {
    switch op {
    case "create1k", "create10k":
      rows = []
    case "replace1k", "update10th", "select", "swap", "remove", "append1k", "clear":
      rows = build(1000)
    default:
      throw BenchError("unknown op \(op)")
    }
    selected = nil
  }

  /// The timed run of an operation.
  func run(_ op: String) throws {
    switch op {
    case "create1k", "replace1k":
      rows = build(1000)
    case "create10k":
      rows = build(10000)
    case "update10th":
      for index in stride(from: 0, to: rows.count, by: 10) {
        rows[index].label += " !!!"
      }
    case "select":
      selected = rows[5].id
    case "swap":
      rows.swapAt(1, 998)
    case "remove":
      rows.remove(at: 5)
    case "append1k":
      rows += build(1000)
    case "clear":
      rows = []
    default:
      throw BenchError("unknown op \(op)")
    }
  }
}

struct BenchError: Error, CustomStringConvertible {
  let description: String
  init(_ description: String) { self.description = description }
}
