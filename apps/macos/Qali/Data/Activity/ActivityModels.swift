import AppKit
import Foundation
import SwiftUI

/// What a stretch of time at the Mac was spent on: one of the built-in
/// categories, or one the user added in Settings › Activity. Only its id is
/// stored with an app's choice; its name and colour come from
/// `ActivityCategories`, where the user can change them.
nonisolated struct ActivityCategory: RawRepresentable, Hashable, Codable, Identifiable, Sendable {
  let rawValue: String

  init(rawValue: String) { self.rawValue = rawValue }

  var id: String { rawValue }

  static let build = Self(rawValue: "build")
  static let design = Self(rawValue: "design")
  static let research = Self(rawValue: "research")
  static let meetings = Self(rawValue: "meetings")
  static let communicate = Self(rawValue: "communicate")
  static let distraction = Self(rawValue: "distraction")
  static let other = Self(rawValue: "other")

  /// The categories every Mac starts with, in legend order. Their colours
  /// were checked for colour-blind separation as a set.
  static let builtIns: [Self] = [.build, .design, .research, .meetings, .communicate, .distraction, .other]

  var isBuiltIn: Bool { Self.builtIns.contains(self) }

  /// The categories Qali sorts apps into on its own and reasons about
  /// (focus, away time): their names are fixed and they can't be removed;
  /// only their colours change. Design and Meetings come built in but are
  /// the user's to rename or remove.
  static let core: [Self] = [.build, .research, .communicate, .distraction, .other]

  var isCore: Bool { Self.core.contains(self) }

  /// A built-in category's own name and colour, before any edit.
  var defaultStyle: ActivityCategoryStyle? {
    switch rawValue {
    case "build": .init(id: rawValue, title: "Build", hex: "#2E7DE0")
    case "design": .init(id: rawValue, title: "Design", hex: "#C25BB4")
    case "research": .init(id: rawValue, title: "Research & web", hex: "#C99A1E")
    case "meetings": .init(id: rawValue, title: "Meetings", hex: "#1A9E9E")
    case "communicate": .init(id: rawValue, title: "Communicate", hex: "#F08A3C")
    case "distraction": .init(id: rawValue, title: "Distraction", hex: "#D93F45")
    case "other": .init(id: rawValue, title: "Other", hex: "#8F9AA4")
    default: nil
    }
  }

  /// Counted towards focused time.
  var isFocus: Bool { self == .build || self == .design || self == .research }
}

/// A category's name and colour, as the user last set them.
nonisolated struct ActivityCategoryStyle: Codable, Equatable, Sendable {
  var id: String
  var title: String
  /// "#RRGGBB".
  var hex: String

  var category: ActivityCategory { ActivityCategory(rawValue: id) }
  var color: Color { Color(activityHex: hex) }
}

extension ActivityCategory {
  /// The name shown for the category, edits included.
  @MainActor var title: String { ActivityCategories.current?.style(self).title ?? defaultStyle?.title ?? rawValue }
  /// The colour drawn for the category, edits included.
  @MainActor var color: Color { (ActivityCategories.current?.style(self) ?? defaultStyle).map(\.color) ?? .gray }
}

extension Color {
  /// A colour from "#RRGGBB"; grey if it doesn't parse.
  nonisolated init(activityHex hex: String) {
    let digits = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
    guard digits.count == 6, let value = UInt32(digits, radix: 16) else {
      self = Color(red: 0x8F / 255, green: 0x9A / 255, blue: 0xA4 / 255)
      return
    }
    self = Color(
      red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
  }

  /// "#RRGGBB" in sRGB, for storing a picked colour.
  @MainActor var activityHex: String {
    let color = NSColor(self).usingColorSpace(.sRGB) ?? .gray
    let r = Int((color.redComponent * 255).rounded())
    let g = Int((color.greenComponent * 255).rounded())
    let b = Int((color.blueComponent * 255).rounded())
    return String(format: "#%02X%02X%02X", r, g, b)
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
  /// Time per app of the block's own category, longest first.
  var apps: [AppTime]
  /// The block's stretches with one app in front, in time order, a return
  /// to the same app within the join gap kept as one: Xcode, Cursor, Xcode.
  /// Quick checks folded in (`checks`) are here too, in their own category.
  var stints: [Stint] = []
  /// Short visits to another category folded into this block by
  /// `ActivityLayout.smoothed`, in time order: a Telegram check in the
  /// middle of Build. Each keeps its own apps and stints.
  var checks: [ActivityBlock] = []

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
    var category: ActivityCategory
  }

  /// A second category that took a fifth or more of the block's time
  /// through its quick checks, drawn as a thin edge on the bar.
  var mixed: ActivityCategory? {
    var by: [ActivityCategory: Double] = [:]
    for check in checks { by[check.category, default: 0] += check.appMs }
    guard let top = by.max(by: { $0.value < $1.value }) else { return nil }
    let total = appMs + by.values.reduce(0, +)
    return top.value >= Self.mixedShare * total ? top.key : nil
  }

  static let mixedShare = 0.2

  /// Time in the block's own apps.
  var appMs: Double { apps.reduce(0) { $0 + $1.ms } }

  /// Time with an app in front, quick checks included: the block less any
  /// short gaps it was joined across.
  var activeMs: Double { appMs + checks.reduce(0) { $0 + $1.appMs } }

  /// The name of an app in the block or one of its checks.
  func name(of bundleId: String) -> String {
    (apps + checks.flatMap(\.apps)).first { $0.bundleId == bundleId }?.name ?? bundleId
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
        blocks[index].stints.append(
          .init(startMs: span.startMs, endMs: span.endMs, bundleId: span.bundleId, category: kind))
      }
    }
    close()
    return blocks
  }

  /// Total time per category across `blocks`, counting only the apps' own
  /// time (not the joined gaps), quick checks in their own category.
  static func totals(_ blocks: [ActivityBlock]) -> [ActivityCategory: Double] {
    var totals: [ActivityCategory: Double] = [:]
    for block in blocks {
      totals[block.category, default: 0] += block.appMs
      for check in block.checks { totals[check.category, default: 0] += check.appMs }
    }
    return totals
  }

  /// A category only takes over the strip after this long; shorter visits
  /// fold into the block around them.
  static let quickCheckMs: Double = 3 * 60_000

  /// `blocks` with every block shorter than `minimumMs` folded into a
  /// neighbour as a quick check, so a 7-second Telegram check doesn't cut a
  /// Build block in two. Shortest first: into a neighbour that is the same
  /// category on both sides (joining all three), else the longer neighbour.
  /// A short block also folds across a gap shorter than `minimumMs`, too
  /// thin to see anyway, so two slivers a few minutes apart become one;
  /// longer away time still breaks the strip, and a short block with no
  /// neighbour that close stays as it is.
  static func smoothed(_ blocks: [ActivityBlock], minimumMs: Double) -> [ActivityBlock] {
    var blocks = blocks
    var alone: Set<Double> = []
    let reach = max(joinGapMs, minimumMs)
    func touches(_ a: ActivityBlock, _ b: ActivityBlock) -> Bool { b.startMs - a.endMs < reach }
    while true {
      let short = blocks.indices.filter { blocks[$0].duration < minimumMs && !alone.contains(blocks[$0].startMs) }
      guard let index = short.min(by: { blocks[$0].duration < blocks[$1].duration }) else { return blocks }
      let block = blocks[index]
      let left = index > 0 && touches(blocks[index - 1], block) ? index - 1 : nil
      let right = index + 1 < blocks.count && touches(block, blocks[index + 1]) ? index + 1 : nil
      switch (left, right) {
      case (nil, nil):
        alone.insert(block.startMs)
      case let (left?, right?) where blocks[left].category == blocks[right].category:
        blocks[left] = fold(fold(blocks[left], block), blocks[right])
        blocks.removeSubrange(index...right)
      case let (left, right):
        let host: Int
        if let left, let right {
          host = blocks[left].duration >= blocks[right].duration ? left : right
        } else {
          host = left ?? right!
        }
        blocks[host] = fold(blocks[host], block)
        blocks.remove(at: index)
      }
    }
  }

  /// `host` with `other` folded in: its time, its stints in order, and other
  /// as a quick check unless it is the host's own category.
  private static func fold(_ host: ActivityBlock, _ other: ActivityBlock) -> ActivityBlock {
    var host = host
    host.startMs = min(host.startMs, other.startMs)
    host.endMs = max(host.endMs, other.endMs)
    // Other and its own checks: each is either more of the host's own time
    // (a Research check inside a Build block folding into Research) or a
    // check of the host.
    var stripped = other
    stripped.checks = []
    var checks = host.checks
    var times = Dictionary(host.apps.map { ($0.bundleId, $0) }, uniquingKeysWith: { a, _ in a })
    for part in [stripped] + other.checks {
      if part.category == host.category {
        for app in part.apps {
          times[app.bundleId, default: .init(bundleId: app.bundleId, name: app.name, ms: 0)].ms += app.ms
        }
      } else {
        checks.append(part)
      }
    }
    host.apps = times.values.sorted { $0.ms != $1.ms ? $0.ms > $1.ms : $0.name < $1.name }
    host.checks = checks.sorted { $0.startMs < $1.startMs }
    var stints: [ActivityBlock.Stint] = []
    for stint in (host.stints + other.stints).sorted(by: { $0.startMs < $1.startMs }) {
      if let last = stints.last, last.bundleId == stint.bundleId, stint.startMs - last.endMs <= joinGapMs {
        stints[stints.count - 1].endMs = max(last.endMs, stint.endMs)
      } else {
        stints.append(stint)
      }
    }
    host.stints = stints
    return host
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
