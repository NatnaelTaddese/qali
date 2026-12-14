import Foundation
import SwiftUI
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

  private let wider: [String: ActivityCategory] = [
    "xcode": .build, "term": .build, "slack": .communicate, "tg": .communicate, "zen": .research,
  ]

  private func smooth(_ spans: [ActivitySpan], minimum: Double = 3) -> [ActivityBlock] {
    let blocks = ActivityLayout.blocks(spans, from: 0, to: 120 * minute) { wider[$0.bundleId] ?? .other }
    return ActivityLayout.smoothed(blocks, minimumMs: minimum * minute)
  }

  @Test func aQuickCheckFoldsIntoTheBlockAroundIt() {
    // Xcode, a minute of Slack, back to Xcode: one Build block, Slack kept.
    let blocks = smooth([span(0, 10, "xcode"), span(10, 11, "slack"), span(11, 20, "xcode")])
    #expect(blocks.count == 1)
    #expect(blocks[0].category == .build)
    #expect(blocks[0].duration == 20 * minute)
    #expect(blocks[0].apps.map(\.bundleId) == ["xcode"])
    #expect(blocks[0].apps[0].ms == 19 * minute)
    #expect(blocks[0].checks.map(\.category) == [.communicate])
    #expect(blocks[0].checks[0].apps.map(\.bundleId) == ["slack"])
    // The ribbon still has all three, Slack in its own category.
    #expect(blocks[0].stints.map(\.bundleId) == ["xcode", "slack", "xcode"])
    #expect(blocks[0].stints[1].category == .communicate)
    // Totals still count Slack as Communicate.
    let totals = ActivityLayout.totals(blocks)
    #expect(totals[.build] == 19 * minute)
    #expect(totals[.communicate] == 1 * minute)
  }

  @Test func aShortBlockBetweenTwoCategoriesJoinsTheLonger() {
    let blocks = smooth([span(0, 4, "xcode"), span(4, 6, "slack"), span(6, 20, "zen")])
    #expect(blocks.map(\.category) == [.build, .research])
    #expect(blocks[1].startMs == 4 * minute)
    #expect(blocks[1].checks.map(\.category) == [.communicate])
  }

  @Test func longEnoughBlocksAndAwayGapsStay() {
    // Four minutes of Slack is past the 3-minute mark; a 2-minute Slack
    // block after 10 minutes away has no neighbour to fold into.
    let blocks = smooth([span(0, 10, "xcode"), span(10, 14, "slack"), span(14, 20, "xcode"), span(30, 32, "slack")])
    #expect(blocks.map(\.category) == [.build, .communicate, .build, .communicate])
    #expect(blocks.allSatisfy { $0.checks.isEmpty })
  }

  @Test func checksOfAFifthOrMoreMarkTheBlockMixed() {
    let mixed = smooth([
      span(0, 4, "xcode"), span(4, 6, "slack"), span(6, 10, "xcode"), span(10, 12, "tg"), span(12, 16, "xcode"),
    ])
    #expect(mixed.count == 1)
    #expect(mixed[0].checks.count == 2)
    #expect(mixed[0].mixed == .communicate)
    let plain = smooth([span(0, 10, "xcode"), span(10, 11, "slack"), span(11, 20, "xcode")])
    #expect(plain[0].mixed == nil)
  }

  @Test func aBlocksOwnCategoryIsNeverACheckOfIt() {
    // Zen, Xcode with a Zen check, Zen: the Build stretch folds into
    // Research and its Zen check becomes Research's own time.
    let blocks = smooth(
      [span(0, 10, "zen"), span(10, 11.5, "xcode"), span(11.5, 12, "zen"), span(12, 13, "xcode"), span(13, 30, "zen")],
      minimum: 4)
    #expect(blocks.count == 1)
    #expect(blocks[0].category == .research)
    #expect(blocks[0].checks.allSatisfy { $0.category != .research })
    #expect(blocks[0].apps.map(\.bundleId) == ["zen"])
    #expect(blocks[0].apps[0].ms == 27.5 * minute)
    #expect(ActivityLayout.totals(blocks)[.build] == 2.5 * minute)
  }

  @Test func sliversAFewMinutesApartBecomeOne() {
    // Two half-minute Build visits 4 minutes apart, too thin to see at a
    // 10-minute minimum: one block, its active time without the gap.
    let blocks = smooth([span(0, 0.5, "xcode"), span(4.5, 5, "term")], minimum: 10)
    #expect(blocks.count == 1)
    #expect(blocks[0].duration == 5 * minute)
    #expect(blocks[0].activeMs == 1 * minute)
    // Further apart than the minimum, they stay two.
    #expect(smooth([span(0, 0.5, "xcode"), span(12, 12.5, "term")], minimum: 10).count == 2)
  }

  private func freshDefaults() -> UserDefaults {
    let name = "ActivityTests.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name)!
    defaults.removePersistentDomain(forName: name)
    return defaults
  }

  @Test func addedCategoriesSitBeforeOtherAndPersist() {
    let defaults = freshDefaults()
    let store = ActivityCategories(defaults: defaults)
    let writing = store.add(title: "Writing", hex: "#3FA34D")
    #expect(store.all.last == .other)
    #expect(store.all[store.all.count - 2] == writing)
    #expect(store.style(writing).title == "Writing")
    // A fresh store reads it back.
    let again = ActivityCategories(defaults: defaults)
    #expect(again.all.contains(writing))
    #expect(again.style(writing).hex == "#3FA34D")
  }

  @Test func builtInsCanBeRecolouredAndRestored() {
    let defaults = freshDefaults()
    let store = ActivityCategories(defaults: defaults)
    store.update(.design, title: "Drawing", hex: "#5B5BD6")
    store.update(.build, hex: "#3FA34D")
    #expect(ActivityCategories(defaults: defaults).style(.design).title == "Drawing")
    #expect(ActivityCategories(defaults: defaults).style(.build).hex == "#3FA34D")
    store.resetStyle(.design)
    store.resetStyle(.build)
    #expect(ActivityCategories(defaults: defaults).style(.design) == ActivityCategory.design.defaultStyle)
    #expect(ActivityCategories(defaults: defaults).style(.build) == ActivityCategory.build.defaultStyle)
  }

  @Test func coreCategoriesKeepTheirNamesAndStay() {
    let defaults = freshDefaults()
    let store = ActivityCategories(defaults: defaults)
    for core in ActivityCategory.core {
      store.update(core, title: "Renamed", hex: "#5B5BD6")
      #expect(store.style(core).title == core.defaultStyle?.title)
      #expect(store.style(core).hex == "#5B5BD6")
      store.remove(core)
      #expect(store.all.contains(core))
    }
  }

  @Test func designAndMeetingsCanBeRenamedAndRemoved() {
    let defaults = freshDefaults()
    let store = ActivityCategories(defaults: defaults)
    store.update(.design, title: "Drawing")
    #expect(store.style(.design).title == "Drawing")
    store.remove(.meetings)
    #expect(!store.all.contains(.meetings))
    #expect(!ActivityCategories(defaults: defaults).all.contains(.meetings))
    // An app that would be in Meetings counts as Other instead.
    #expect(store.category(for: "us.zoom.xos") == .other)
    store.restoreRemoved()
    #expect(store.all.contains(.meetings))
    #expect(store.category(for: "us.zoom.xos") == .meetings)
    #expect(store.style(.design).title == "Drawing")
  }

  @Test func removingACategorySendsItsAppsHome() {
    let defaults = freshDefaults()
    let store = ActivityCategories(defaults: defaults)
    let writing = store.add(title: "Writing", hex: "#3FA34D")
    store.set(writing, for: "com.apple.dt.Xcode")
    #expect(store.category(for: "com.apple.dt.Xcode") == writing)
    store.remove(writing)
    #expect(!store.all.contains(writing))
    #expect(store.category(for: "com.apple.dt.Xcode") == .build)
    #expect(store.overrides.isEmpty)
  }

  @Test func coloursRoundTripThroughHex() {
    #expect(Color(activityHex: "#2E7DE0").activityHex == "#2E7DE0")
    #expect(Color(activityHex: "nonsense").activityHex == "#8F9AA4")
  }

  @Test func theThresholdFollowsTheZoom() {
    let spans = [span(0, 10, "xcode"), span(10, 15, "slack"), span(15, 25, "xcode")]
    #expect(smooth(spans, minimum: 3).count == 3)
    #expect(smooth(spans, minimum: 8).count == 1)
  }

  @Test func theSameAppActivatedAgainCarriesOn() {
    let open = span(0, 1, "claude")
    #expect(ActivitySpans.continues(open, with: "claude"))
    #expect(!ActivitySpans.continues(open, with: "xcode"))
    #expect(!ActivitySpans.continues(open, with: nil))
  }

  @Test func aQuickReturnJoinsTheLastSpan() {
    // Back to Claude 3 seconds after leaving it: one span.
    var list = ActivitySpans.appending(span(0, 1, "claude"), to: [])
    list = ActivitySpans.appending(span(1.05, 2, "claude"), to: list)
    #expect(list.count == 1)
    #expect(list[0].endMs == 2 * minute)
    // A longer gap, or another app, starts a new one.
    list = ActivitySpans.appending(span(3, 4, "claude"), to: list)
    list = ActivitySpans.appending(span(4, 5, "xcode"), to: list)
    #expect(list.map(\.bundleId) == ["claude", "claude", "xcode"])
  }

  @Test func aRelaunchCarriesTheOpenSpanOn() {
    // Claude was saved until minute 10; after a relaunch it is in front again
    // from 10.2, nothing closed yet: the open span takes over the saved one.
    let saved = [span(0, 4, "xcode"), span(4, 10, "claude")]
    let resumed = ActivitySpans.resuming(saved, after: [], open: span(10.2, 11, "claude"))
    #expect(resumed.spans.map(\.bundleId) == ["xcode"])
    #expect(resumed.open?.startMs == 4 * minute)
    #expect(resumed.open?.endMs == 11 * minute)
  }

  @Test func aRelaunchJoinsTheFirstRecordedSpan() {
    let saved = [span(0, 10, "claude")]
    let resumed = ActivitySpans.resuming(
      saved, after: [span(10.3, 12, "claude"), span(12, 13, "xcode")], open: span(13, 14, "slack")
    )
    #expect(resumed.spans.map(\.bundleId) == ["claude", "xcode"])
    #expect(resumed.spans[0].endMs == 12 * minute)
    #expect(resumed.open?.bundleId == "slack")
    #expect(resumed.open?.startMs == 13 * minute)
  }

  @Test func aRelaunchLongAfterOrInAnotherAppStaysApart() {
    let saved = [span(0, 10, "claude")]
    #expect(ActivitySpans.resuming(saved, after: [], open: span(12, 13, "claude")).spans.count == 1)
    #expect(ActivitySpans.resuming(saved, after: [], open: span(12, 13, "claude")).open?.startMs == 12 * minute)
    #expect(ActivitySpans.resuming(saved, after: [], open: span(10.2, 11, "xcode")).open?.startMs == 10.2 * minute)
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
