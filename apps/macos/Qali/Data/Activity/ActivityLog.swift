import Foundation

/// The recorded spans on disk: one small JSON file per UTC day, in the app's
/// container (Application Support/Activity). Nothing here leaves the Mac.
nonisolated enum ActivityLog {
  static let dayMs: Double = 86_400_000
  /// How long detailed history is kept.
  static let retentionDays = 90

  /// The UTC day a moment falls in, as days since 1970: a file's name.
  static func dayNumber(_ ms: Double) -> Int { Int((ms / dayMs).rounded(.down)) }

  static var directory: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("Activity", isDirectory: true)
  }

  static func url(day: Int, in directory: URL = directory) -> URL {
    directory.appendingPathComponent("\(day).json")
  }

  static func load(day: Int, in directory: URL = directory) -> [ActivitySpan] {
    guard let data = try? Data(contentsOf: url(day: day, in: directory)) else { return [] }
    return (try? JSONDecoder().decode([ActivitySpan].self, from: data)) ?? []
  }

  static func save(_ spans: [ActivitySpan], day: Int, in directory: URL = directory) {
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let data = try JSONEncoder().encode(spans)
      try data.write(to: url(day: day, in: directory), options: .atomic)
    } catch {
      NSLog("qali activity: couldn't save day \(day): \(error.localizedDescription)")
    }
  }

  /// Removes files older than the retention window.
  static func prune(before day: Int, in directory: URL = directory) {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    for name in names {
      guard name.hasSuffix(".json"), let number = Int(name.dropLast(5)), number < day else { continue }
      try? FileManager.default.removeItem(at: url(day: number, in: directory))
    }
  }

  static func deleteAll(in directory: URL = directory) {
    try? FileManager.default.removeItem(at: directory)
  }
}
