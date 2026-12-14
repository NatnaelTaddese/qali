import Foundation
import Testing
@testable import Qali

/// The activity strip's data: spans into blocks, categories, the files.
@MainActor
struct ActivityTests {
  private let minute: Double = 60_000

  private func span(_ from: Double, _ to: Double, _ id: String, _ name: String? = nil) -> ActivitySpan {
    ActivitySpan(startMs: from * minute, endMs: to * minute, bundleId: id, appName: name ?? id)
  }

  private let kinds: [String: ActivityCategory] = ["xcode": .build, "term": .build, "slack": .communicate]

  @Test func joinsOneCategoryAcrossApps() {
    let blocks = ActivityLayout.blocks(
      [span(0, 10, "xcode"), span(10, 14, "term"), span(14, 20, "xcode")],
      from: 0, to: 60 * minute
    ) { kinds[$0.bundleId] ?? .other }
    #expect(blocks.count == 1)
    #expect(blocks[0].category == .build)
    #expect(blocks[0].duration == 20 * minute)
    // Xcode's two spans add up, longest first.
    #expect(blocks[0].apps.map(\.bundleId) == ["xcode", "term"])
    #expect(blocks[0].apps[0].ms == 16 * minute)
  }

  @Test func stintsKeepTheOrderOfSwitches() {
    let blocks = ActivityLayout.blocks(
      [span(0, 6, "xcode"), span(6, 11, "term"), span(11, 15, "xcode"), span(15.5, 21, "xcode"), span(21, 28, "term")],
      from: 0, to: 60 * minute
    ) { kinds[$0.bundleId] ?? .other }
    #expect(blocks.count == 1)
    // A return to Xcode within the join gap stays one stint.
    #expect(blocks[0].stints.map(\.bundleId) == ["xcode", "term", "xcode", "term"])
    #expect(blocks[0].stints[2].startMs == 11 * minute)
    #expect(blocks[0].stints[2].endMs == 21 * minute)
    #expect(blocks[0].switches == 3)
    #expect(blocks[0].stintCount("term") == 2)
  }

  @Test func breaksOnAnotherCategoryOrALongGap() {
    let blocks = ActivityLayout.blocks(
      [span(0, 10, "xcode"), span(10, 12, "slack"), span(12, 20, "xcode"), span(25, 30, "xcode")],
      from: 0, to: 60 * minute
    ) { kinds[$0.bundleId] ?? .other }
    #expect(blocks.map(\.category) == [.build, .communicate, .build, .build])
  }

  @Test func shortGapsStayInsideTheBlock() {
    let blocks = ActivityLayout.blocks(
      [span(0, 10, "xcode"), span(10.5, 15, "xcode")],
      from: 0, to: 60 * minute
    ) { kinds[$0.bundleId] ?? .other }
    #expect(blocks.count == 1)
    // The block spans the gap; the app's time doesn't count it.
    #expect(blocks[0].duration == 15 * minute)
    #expect(ActivityLayout.totals(blocks)[.build] == 14.5 * minute)
  }

  @Test func clipsToTheDay() {
    let blocks = ActivityLayout.blocks(
      [span(-30, 30, "xcode"), span(50, 90, "slack")],
      from: 0, to: 60 * minute
    ) { kinds[$0.bundleId] ?? .other }
    #expect(blocks.first?.startMs == 0)
    #expect(blocks.last?.endMs == 60 * minute)
  }

  @Test func categoriesFromTheListThenTheAppsOwnClaim() {
    #expect(ActivityCatalog.defaultCategory(bundleId: "com.apple.dt.Xcode", declaredType: nil) == .build)
    #expect(ActivityCatalog.defaultCategory(bundleId: "com.jetbrains.goland", declaredType: nil) == .build)
    #expect(ActivityCatalog.defaultCategory(bundleId: "x.y", declaredType: "public.app-category.developer-tools") == .build)
    #expect(ActivityCatalog.defaultCategory(bundleId: "x.y", declaredType: "public.app-category.puzzle-games") == .distraction)
    #expect(ActivityCatalog.defaultCategory(bundleId: "x.y", declaredType: "public.app-category.productivity") == .other)
    #expect(ActivityCatalog.defaultCategory(bundleId: "x.y", declaredType: nil) == .other)
  }

  @Test func durationsReadShort() {
    #expect(activityDuration(20_000) == "<1m")
    #expect(activityDuration(12 * minute) == "12m")
    #expect(activityDuration(60 * minute) == "1h")
    #expect(activityDuration(65 * minute) == "1h 5m")
  }

  @Test func filesRoundTripAndPrune() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("activity-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let spans = [span(0, 10, "xcode", "Xcode")]
    ActivityLog.save(spans, day: 100, in: folder)
    ActivityLog.save(spans, day: 200, in: folder)
    #expect(ActivityLog.load(day: 100, in: folder) == spans)
    ActivityLog.prune(before: 150, in: folder)
    #expect(ActivityLog.load(day: 100, in: folder).isEmpty)
    #expect(ActivityLog.load(day: 200, in: folder) == spans)
  }

  @Test func dayNumbersAreUTCDays() {
    #expect(ActivityLog.dayNumber(0) == 0)
    #expect(ActivityLog.dayNumber(ActivityLog.dayMs - 1) == 0)
    #expect(ActivityLog.dayNumber(-1) == -1)
  }
}
