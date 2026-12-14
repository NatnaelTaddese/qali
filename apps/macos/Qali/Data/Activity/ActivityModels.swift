import Foundation
import SwiftUI

/// What a stretch of time at the Mac was spent on. The order is the strip's
/// legend order; the colours were checked for colour-blind separation as a
/// set (the dataviz validator), so a new category needs the set re-checked.
nonisolated enum ActivityCategory: String, Codable, CaseIterable, Identifiable, Sendable {
  case build, design, research, meetings, communicate, distraction, other

  var id: Self { self }

  var title: String {
    switch self {
    case .build: "Build"
    case .design: "Design"
    case .research: "Research & web"
    case .meetings: "Meetings"
    case .communicate: "Communicate"
    case .distraction: "Distraction"
    case .other: "Other"
    }
  }

  var color: Color {
    switch self {
    case .build: Color(red: 0x2E / 255, green: 0x7D / 255, blue: 0xE0 / 255)
    case .design: Color(red: 0xC2 / 255, green: 0x5B / 255, blue: 0xB4 / 255)
    case .research: Color(red: 0xC9 / 255, green: 0x9A / 255, blue: 0x1E / 255)
    case .meetings: Color(red: 0x1A / 255, green: 0x9E / 255, blue: 0x9E / 255)
    case .communicate: Color(red: 0xF0 / 255, green: 0x8A / 255, blue: 0x3C / 255)
    case .distraction: Color(red: 0xD9 / 255, green: 0x3F / 255, blue: 0x45 / 255)
    case .other: Color(red: 0x8F / 255, green: 0x9A / 255, blue: 0xA4 / 255)
    }
  }

  /// Counted towards focused time.
  var isFocus: Bool {
    switch self {
    case .build, .design, .research: true
    case .meetings, .communicate, .distraction, .other: false
    }
  }
}

/// One stretch with one app in front, in epoch milliseconds. A span still
/// open is stored with the time it was last seen, so a crash loses at most
/// a few seconds.
nonisolated struct ActivitySpan: Codable, Equatable, Hashable, Sendable {
  var startMs: Double
  var endMs: Double
  var bundleId: String
  var appName: String

  var duration: Double { max(endMs - startMs, 0) }
}

/// A run of spans in one category, as the strip draws it: switching between
/// Xcode and Terminal stays one blue block.
nonisolated struct ActivityBlock: Equatable, Identifiable, Sendable {
  var startMs: Double
  var endMs: Double
  var category: ActivityCategory
  /// Time per app inside the block, longest first.
  var apps: [AppTime]
  /// The block's stretches with one app in front, in time order, a return
  /// to the same app within the join gap kept as one: Xcode, Cursor, Xcode.
  var stints: [Stint] = []

  var id: Double { startMs }
  var duration: Double { endMs - startMs }

  nonisolated struct AppTime: Equatable, Sendable {
    var bundleId: String
    var name: String
    var ms: Double
  }

  nonisolated struct Stint: Equatable, Sendable {
    var startMs: Double
    var endMs: Double
    var bundleId: String
  }

  /// How many times the front app changed inside the block.
  var switches: Int { max(stints.count - 1, 0) }

  /// The stints spent in one app.
  func stintCount(_ bundleId: String) -> Int {
    stints.reduce(0) { $0 + ($1.bundleId == bundleId ? 1 : 0) }
  }
}

nonisolated enum ActivityLayout {
  /// Gaps up to this long inside a run of one category don't break the block.
  static let joinGapMs: Double = 60_000

  /// The blocks of `spans` that fall inside [`startMs`, `endMs`), clipped to
  /// it, with runs of one category joined across short gaps.
  static func blocks(
    _ spans: [ActivitySpan],
    from startMs: Double,
    to endMs: Double,
    category: (ActivitySpan) -> ActivityCategory
  ) -> [ActivityBlock] {
    let clipped =
      spans
      .filter { $0.endMs > startMs && $0.startMs < endMs }
      .map { span -> ActivitySpan in
        var span = span
        span.startMs = max(span.startMs, startMs)
        span.endMs = min(span.endMs, endMs)
        return span
      }
      .sorted { $0.startMs < $1.startMs }

    var blocks: [ActivityBlock] = []
    var times: [String: (name: String, ms: Double)] = [:]

    func close() {
      guard !blocks.isEmpty else { return }
      blocks[blocks.count - 1].apps =
        times
        .map { ActivityBlock.AppTime(bundleId: $0.key, name: $0.value.name, ms: $0.value.ms) }
        .sorted { $0.ms != $1.ms ? $0.ms > $1.ms : $0.name < $1.name }
      times = [:]
    }

    for span in clipped where span.duration > 0 {
      let kind = category(span)
      if let last = blocks.last, last.category == kind, span.startMs - last.endMs <= joinGapMs {
        blocks[blocks.count - 1].endMs = max(last.endMs, span.endMs)
      } else {
        close()
        blocks.append(ActivityBlock(startMs: span.startMs, endMs: span.endMs, category: kind, apps: []))
      }
      times[span.bundleId, default: (span.appName, 0)].ms += span.duration
      let index = blocks.count - 1
      if let last = blocks[index].stints.last, last.bundleId == span.bundleId, span.startMs - last.endMs <= joinGapMs {
        blocks[index].stints[blocks[index].stints.count - 1].endMs = max(last.endMs, span.endMs)
      } else {
        blocks[index].stints.append(.init(startMs: span.startMs, endMs: span.endMs, bundleId: span.bundleId))
      }
    }
    close()
    return blocks
  }

  /// Total time per category across `blocks`, counting only the apps' own
  /// time (not the joined gaps).
  static func totals(_ blocks: [ActivityBlock]) -> [ActivityCategory: Double] {
    var totals: [ActivityCategory: Double] = [:]
    for block in blocks {
      totals[block.category, default: 0] += block.apps.reduce(0) { $0 + $1.ms }
    }
    return totals
  }
}

/// "1h 5m", "12m", "<1m".
nonisolated func activityDuration(_ ms: Double) -> String {
  let minutes = Int((ms / 60_000).rounded())
  if minutes < 1 { return "<1m" }
  let hours = minutes / 60
  let rest = minutes % 60
  if hours == 0 { return "\(rest)m" }
  return rest == 0 ? "\(hours)h" : "\(hours)h \(rest)m"
}
