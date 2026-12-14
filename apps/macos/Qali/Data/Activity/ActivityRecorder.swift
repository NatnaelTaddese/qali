import AppKit
import CoreGraphics
import Foundation
import Observation

/// Records which app is in front, on this Mac only.
///
/// macOS posts an activation notification whenever the front app changes, so
/// recording is event-driven; a slow tick only checks for idleness (no
/// keyboard or pointer input for a while counts as away) and keeps the open
/// span's end fresh on disk. Sleep, the screen saver and a locked screen end
/// the open span at once. None of it needs a permission.
@Observable
final class ActivityRecorder {
  static let enabledKey = "activityEnabled"
  static let awayKey = "activityAwayMinutes"

  /// Off until the user turns it on in Settings › Activity.
  var isEnabled: Bool = UserDefaults.standard.bool(forKey: ActivityRecorder.enabledKey) {
    didSet {
      guard isEnabled != oldValue else { return }
      UserDefaults.standard.set(isEnabled, forKey: Self.enabledKey)
      isEnabled ? start() : stop()
    }
  }

  /// Minutes without input after which the Mac counts as away.
  var awayMinutes: Int = {
    let stored = UserDefaults.standard.integer(forKey: ActivityRecorder.awayKey)
    return stored > 0 ? stored : 5
  }() {
    didSet { UserDefaults.standard.set(awayMinutes, forKey: Self.awayKey) }
  }

  let categories = ActivityCategories()

  /// Closed spans of each loaded UTC day (`ActivityLog.dayNumber`).
  private(set) var days: [Int: [ActivitySpan]] = [:]
  /// The span in progress, its end moved along by the tick.
  private(set) var open: ActivitySpan?
  /// No input for a while, asleep or locked: nothing is recorded.
  private(set) var isAway = false

  /// Showing made-up data (`-QaliActivityFixture`), never saved.
  @ObservationIgnored private var isFixture = false
  /// Asleep, screen saver or locked: only the matching wake ends it.
  @ObservationIgnored private var suspended = false
  @ObservationIgnored private var observers: [(NotificationCenter, NSObjectProtocol)] = []
  @ObservationIgnored private var ticker: Task<Void, Never>?
  @ObservationIgnored private var dirty: Set<Int> = []
  @ObservationIgnored private var ticks = 0
  @ObservationIgnored private var loading: Set<Int> = []

  /// Apps whose time is never recorded, which count as away instead.
  private static let ignored: Set<String> = ["com.apple.loginwindow", "com.apple.ScreenSaver.Engine"]
  /// Shorter spans are dropped: a flick through the app switcher.
  private static let minimumMs: Double = 2_000
  private static let tickSeconds: UInt64 = 15

  init() {
    #if DEBUG
      if UserDefaults.standard.bool(forKey: "QaliActivityFixture") {
        isFixture = true
        days = ActivityFixture.days()
        return
      }
    #endif
    if isEnabled { start() }
  }

  // MARK: Reading

  /// Whether the calendar draws the strip: while recording, or showing the
  /// fixture.
  var showsStrip: Bool { isEnabled || isFixture }

  /// Every span overlapping [`startMs`, `endMs`), the open one included.
  func spans(from startMs: Double, to endMs: Double) -> [ActivitySpan] {
    let first = ActivityLog.dayNumber(startMs) - 1
    let last = ActivityLog.dayNumber(endMs)
    var found: [ActivitySpan] = []
    for day in first...last {
      for span in days[day] ?? [] where span.endMs > startMs && span.startMs < endMs {
        found.append(span)
      }
    }
    if let open, open.endMs > startMs, open.startMs < endMs { found.append(open) }
    return found
  }

  /// The strip's blocks for one day column.
  func blocks(from startMs: Double, to endMs: Double) -> [ActivityBlock] {
    ActivityLayout.blocks(spans(from: startMs, to: endMs), from: startMs, to: endMs) {
      categories.category(for: $0.bundleId)
    }
  }

  /// Reads the days covering [`startMs`, `endMs`) from disk, if not yet read.
  func load(from startMs: Double, to endMs: Double) {
    guard !isFixture else { return }
    let wanted = (ActivityLog.dayNumber(startMs) - 1)...ActivityLog.dayNumber(endMs)
    let missing = wanted.filter { days[$0] == nil && !loading.contains($0) }
    guard !missing.isEmpty else { return }
    loading.formUnion(missing)
    Task.detached(priority: .utility) {
      let read = missing.map { ($0, ActivityLog.load(day: $0)) }
      await MainActor.run {
        for (day, spans) in read where self.days[day] == nil { self.days[day] = spans }
        self.loading.subtract(missing)
      }
    }
  }

  /// Apps seen in the last `count` days, most used first, for Settings.
  func recentApps(days count: Int = 7) -> [(bundleId: String, name: String, ms: Double)] {
    let now = Date.now.timeIntervalSince1970 * 1000
    var totals: [String: (name: String, ms: Double)] = [:]
    for span in spans(from: now - Double(count) * ActivityLog.dayMs, to: now) {
      totals[span.bundleId, default: (span.appName, 0)].ms += span.duration
    }
    return totals.map { ($0.key, $0.value.name, $0.value.ms) }.sorted { $0.ms > $1.ms }
  }

  /// Forgets everything recorded, on disk too. Recording carries on.
  func deleteAll() {
    open = nil
    days = [:]
    dirty = []
    guard !isFixture else { return }
    Task.detached(priority: .utility) { ActivityLog.deleteAll() }
    if isEnabled, !isAway { openSpan(NSWorkspace.shared.frontmostApplication, at: nowMs) }
  }

  // MARK: Recording

  private var nowMs: Double { Date.now.timeIntervalSince1970 * 1000 }

  private func start() {
    guard !isFixture, observers.isEmpty else { return }
    let today = ActivityLog.dayNumber(nowMs)
    load(from: nowMs - ActivityLog.dayMs, to: nowMs)
    Task.detached(priority: .background) { ActivityLog.prune(before: today - ActivityLog.retentionDays) }

    let workspace = NSWorkspace.shared.notificationCenter
    // The front app has already changed when this arrives.
    observe(workspace, NSWorkspace.didActivateApplicationNotification) { [weak self] in
      self?.activated(NSWorkspace.shared.frontmostApplication)
    }
    for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
      observe(workspace, name) { [weak self] in self?.suspend() }
    }
    for name in [NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
      observe(workspace, name) { [weak self] in self?.resume() }
    }
    let distributed = DistributedNotificationCenter.default()
    observe(distributed, Notification.Name("com.apple.screenIsLocked")) { [weak self] in self?.suspend() }
    observe(distributed, Notification.Name("com.apple.screenIsUnlocked")) { [weak self] in self?.resume() }
    observe(distributed, Notification.Name("com.apple.screensaver.didstart")) { [weak self] in self?.suspend() }
    observe(distributed, Notification.Name("com.apple.screensaver.didstop")) { [weak self] in self?.resume() }
    observe(NotificationCenter.default, NSApplication.willTerminateNotification) { [weak self] in
      self?.closeSpan(at: self?.nowMs ?? 0)
      self?.flush(synchronously: true)
    }

    isAway = false
    suspended = false
    openSpan(NSWorkspace.shared.frontmostApplication, at: nowMs)
    ticker = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: Self.tickSeconds * 1_000_000_000)
        self?.tick()
      }
    }
  }

  private func stop() {
    closeSpan(at: nowMs)
    flush()
    ticker?.cancel()
    ticker = nil
    for (center, token) in observers { center.removeObserver(token) }
    observers = []
  }

  private func observe(_ center: NotificationCenter, _ name: Notification.Name, _ handle: @escaping @MainActor () -> Void) {
    let token = center.addObserver(forName: name, object: nil, queue: .main) { _ in
      MainActor.assumeIsolated { handle() }
    }
    observers.append((center, token))
  }

  private func activated(_ app: NSRunningApplication?) {
    guard !isAway else { return }
    let now = nowMs
    closeSpan(at: now)
    openSpan(app, at: now)
  }

  private func suspend() {
    suspended = true
    goAway(at: nowMs)
  }

  private func resume() {
    suspended = false
    // Only back once there is input again; the tick decides.
    tick()
  }

  private func goAway(at ms: Double) {
    guard !isAway else { return }
    closeSpan(at: ms)
    isAway = true
    flush()
  }

  /// Called every few seconds while recording.
  private func tick() {
    let idle = Self.secondsSinceInput()
    let now = nowMs
    if !isAway {
      let exempt = open.map { categories.category(for: $0.bundleId) == .meetings } ?? false
      if idle >= Double(awayMinutes * 60), !exempt {
        goAway(at: now - idle * 1000)
        return
      }
      open?.endMs = now
      if let open { dirty.insert(ActivityLog.dayNumber(open.startMs)) }
    } else if !suspended, idle < Double(Self.tickSeconds) + 5 {
      isAway = false
      openSpan(NSWorkspace.shared.frontmostApplication, at: now - idle * 1000)
    }
    ticks += 1
    // The open span reaches the disk once a minute.
    if ticks % 4 == 0 { flush() }
  }

  private func openSpan(_ app: NSRunningApplication?, at ms: Double) {
    guard let app, let id = app.bundleIdentifier, !Self.ignored.contains(id) else {
      open = nil
      return
    }
    open = ActivitySpan(startMs: ms, endMs: ms, bundleId: id, appName: app.localizedName ?? id)
  }

  private func closeSpan(at ms: Double) {
    guard var span = open else { return }
    open = nil
    span.endMs = max(ms, span.startMs)
    guard span.duration >= Self.minimumMs else { return }
    let day = ActivityLog.dayNumber(span.startMs)
    var list = days[day] ?? []
    // Back to the same app within a few seconds: one span, not two.
    if let last = list.last, last.bundleId == span.bundleId, span.startMs - last.endMs < 5_000 {
      list[list.count - 1].endMs = span.endMs
    } else {
      list.append(span)
    }
    days[day] = list
    dirty.insert(day)
  }

  /// Writes the days that changed, with the open span in its day's file.
  private func flush(synchronously: Bool = false) {
    guard !isFixture, !dirty.isEmpty else { return }
    let writes = dirty.map { day -> (Int, [ActivitySpan]) in
      var spans = days[day] ?? []
      if let open, ActivityLog.dayNumber(open.startMs) == day, open.duration >= Self.minimumMs { spans.append(open) }
      return (day, spans)
    }
    dirty = []
    #if DEBUG
      // `-QaliActivityLog YES` prints each save to stderr (`open --stderr`).
      if UserDefaults.standard.bool(forKey: "QaliActivityLog") {
        let summary = writes.flatMap(\.1).map { "\($0.appName) \(Int($0.duration / 1000))s" }.joined(separator: ", ")
        NSLog("qali activity: saving [\(summary)], idle \(Int(Self.secondsSinceInput()))s")
      }
    #endif
    if synchronously {
      for (day, spans) in writes { ActivityLog.save(spans, day: day) }
    } else {
      Task.detached(priority: .utility) {
        for (day, spans) in writes { ActivityLog.save(spans, day: day) }
      }
    }
  }

  /// Seconds since the last key press, click or pointer move, from any app.
  private static func secondsSinceInput() -> Double {
    // kCGAnyInputEventType.
    guard let any = CGEventType(rawValue: ~0) else { return 0 }
    return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
  }
}
