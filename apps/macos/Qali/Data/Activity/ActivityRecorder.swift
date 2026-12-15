import AppKit
import CoreAudio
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
  static let pausedKey = "activityPausedUntil"
  static let excludedKey = "activityNeverRecord"
  static let historyKey = "activityHistoryDays"
  static let callsKey = "activityMicrophoneKeepsPresent"

  /// Apps never recorded unless the user takes them off the list: password
  /// managers and private messages.
  static let defaultExcluded: [String] = [
    "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop", "com.apple.MobileSMS",
  ]
  static let historyChoices = [30, 90, 365]

  /// On unless the user turns it off in Settings › Activity: an unset key
  /// counts as on, so only an explicit off is kept.
  var isEnabled: Bool = UserDefaults.standard.object(forKey: ActivityRecorder.enabledKey) as? Bool ?? true {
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

  /// Recording stops until then (an hour, or tomorrow morning).
  var pausedUntil: Date? = {
    let stored = UserDefaults.standard.double(forKey: ActivityRecorder.pausedKey)
    return stored > 0 ? Date(timeIntervalSince1970: stored) : nil
  }() {
    didSet {
      if let pausedUntil {
        UserDefaults.standard.set(pausedUntil.timeIntervalSince1970, forKey: Self.pausedKey)
      } else {
        UserDefaults.standard.removeObject(forKey: Self.pausedKey)
      }
    }
  }

  var isPaused: Bool { pausedUntil.map { $0 > .now } ?? false }

  /// Apps whose time is never recorded, and whose past time is hidden: it
  /// counts as away.
  var excluded: Set<String> = Set(
    UserDefaults.standard.stringArray(forKey: ActivityRecorder.excludedKey) ?? ActivityRecorder.defaultExcluded
  ) {
    didSet { UserDefaults.standard.set(excluded.sorted(), forKey: Self.excludedKey) }
  }

  /// Days of detailed history kept on this Mac.
  var historyDays: Int = {
    let stored = UserDefaults.standard.integer(forKey: ActivityRecorder.historyKey)
    return stored > 0 ? stored : ActivityLog.retentionDays
  }() {
    didSet {
      UserDefaults.standard.set(historyDays, forKey: Self.historyKey)
      guard !isFixture, historyDays < oldValue else { return }
      let first = ActivityLog.dayNumber(nowMs) - historyDays
      for day in days.keys where day < first { days[day] = nil }
      Task.detached(priority: .background) { ActivityLog.prune(before: first) }
    }
  }

  /// While the microphone is in use (a call in any app), the Mac never
  /// counts as away, however long without typing.
  var microphoneKeepsPresent: Bool =
    UserDefaults.standard.object(forKey: ActivityRecorder.callsKey) as? Bool ?? true
  {
    didSet { UserDefaults.standard.set(microphoneKeepsPresent, forKey: Self.callsKey) }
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
  private static let ignored: Set<String> = [
    "com.apple.loginwindow", "com.apple.ScreenSaver.Engine", "com.apple.UserNotificationCenter",
  ]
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
    // Unit tests run inside the app: the test host never records.
    if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return }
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
      for span in days[day] ?? [] where span.endMs > startMs && span.startMs < endMs && !excluded.contains(span.bundleId) {
        found.append(span)
      }
    }
    if let open, open.endMs > startMs, open.startMs < endMs { found.append(open) }
    return found
  }

  /// The strip's blocks for one day column, with visits shorter than
  /// `minimumMs` folded in as quick checks (`ActivityLayout.smoothed`).
  func blocks(from startMs: Double, to endMs: Double, minimumMs: Double = 0) -> [ActivityBlock] {
    let blocks = ActivityLayout.blocks(spans(from: startMs, to: endMs), from: startMs, to: endMs) {
      categories.category(for: $0.bundleId)
    }
    return minimumMs > 0 ? ActivityLayout.smoothed(blocks, minimumMs: minimumMs) : blocks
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
        for (day, saved) in read {
          // Spans recorded before the file came in go after it; the first
          // joins the file's last when it is the same app carried on across
          // a quit and relaunch.
          let open = self.open.flatMap { ActivityLog.dayNumber($0.startMs) == day ? $0 : nil }
          let recorded = self.days[day] ?? []
          let resumed = ActivitySpans.resuming(saved, after: recorded, open: open)
          self.days[day] = resumed.spans
          if open != nil { self.open = resumed.open }
          if !recorded.isEmpty || resumed.open != open { self.dirty.insert(day) }
        }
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

  /// Time per category over the last `count` days, most first.
  func totals(days count: Int = 7) -> [(category: ActivityCategory, ms: Double)] {
    var totals: [ActivityCategory: Double] = [:]
    for app in recentApps(days: count) { totals[categories.category(for: app.bundleId), default: 0] += app.ms }
    return totals.map { ($0.key, $0.value) }.sorted { $0.ms > $1.ms }
  }

  /// Stops recording until `date`.
  func pause(until date: Date) {
    pausedUntil = date
    goAway(at: nowMs)
  }

  /// Records again from now.
  func resumeRecording() {
    pausedUntil = nil
    tick()
  }

  /// Puts an app on or off the never-record list. On, its open span is
  /// dropped unsaved.
  func setNeverRecord(_ bundleId: String, _ never: Bool) {
    if never {
      excluded.insert(bundleId)
      if open?.bundleId == bundleId { open = nil }
    } else {
      excluded.remove(bundleId)
      if isEnabled, !isAway, open == nil, NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundleId {
        openSpan(NSWorkspace.shared.frontmostApplication, at: nowMs)
      }
    }
  }

  /// An installed app's name, for apps listed by bundle id alone.
  static func appName(_ bundleId: String) -> String {
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else { return bundleId }
    return FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: "")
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
    let kept = historyDays
    Task.detached(priority: .background) { ActivityLog.prune(before: today - kept) }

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

    isAway = isPaused
    suspended = false
    if !isPaused { openSpan(NSWorkspace.shared.frontmostApplication, at: nowMs) }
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
    // An app can be activated again while already in front (one of its own
    // windows or helpers taking focus): carry on with the open span rather
    // than splitting it in two.
    if let open, ActivitySpans.continues(open, with: app?.bundleIdentifier) { return }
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
    if let pausedUntil, pausedUntil <= .now { self.pausedUntil = nil }
    if isPaused {
      goAway(at: now)
    } else if !isAway {
      // A call keeps counting: a meetings app in front, or the microphone
      // in use by any app.
      let meeting = open.map { categories.category(for: $0.bundleId) == .meetings } ?? false
      let exempt = meeting || (microphoneKeepsPresent && Self.microphoneInUse())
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
    guard let app, let id = app.bundleIdentifier, !Self.ignored.contains(id), !excluded.contains(id) else {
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
    days[day] = ActivitySpans.appending(span, to: days[day] ?? [])
    dirty.insert(day)
  }

  /// Writes the days that changed, with the open span in its day's file. A
  /// day whose file is still being read waits, so it is never written over
  /// with only what was recorded since launch.
  private func flush(synchronously: Bool = false) {
    let ready = dirty.subtracting(loading)
    guard !isFixture, !ready.isEmpty else { return }
    let writes = ready.map { day -> (Int, [ActivitySpan]) in
      var spans = days[day] ?? []
      if let open, ActivityLog.dayNumber(open.startMs) == day, open.duration >= Self.minimumMs { spans.append(open) }
      return (day, spans)
    }
    dirty.subtract(ready)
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

  /// Whether any app is using the default microphone. Reading this needs no
  /// permission: it says the device is running, not what it hears.
  private static func microphoneInUse() -> Bool {
    var device = AudioObjectID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    var address = AudioObjectPropertyAddress(
      mSelector: kAudioHardwarePropertyDefaultInputDevice,
      mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain
    )
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr,
      device != kAudioObjectUnknown
    else { return false }
    var running: UInt32 = 0
    size = UInt32(MemoryLayout<UInt32>.size)
    address.mSelector = kAudioDevicePropertyDeviceIsRunningSomewhere
    guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &running) == noErr else { return false }
    return running != 0
  }

  /// Seconds since the last key press, click or pointer move, from any app.
  private static func secondsSinceInput() -> Double {
    // kCGAnyInputEventType.
    guard let any = CGEventType(rawValue: ~0) else { return 0 }
    return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
  }
}

/// The rules for joining spans as they are recorded.
nonisolated enum ActivitySpans {
  /// A return to the same app sooner than this after leaving it is one span.
  static let rejoinMs: Double = 5_000

  /// Whether the front app now being `bundleId` carries on `open`.
  static func continues(_ open: ActivitySpan, with bundleId: String?) -> Bool {
    bundleId == open.bundleId
  }

  /// Within this of the last saved span, the same app in front again after
  /// Qali was quit and reopened carries that span on.
  static let resumeMs: Double = 60_000

  /// A day's `saved` file followed by the spans `recorded` since launch and
  /// the `open` one, joined across the relaunch: the first of them (or the
  /// open span, if none closed yet) takes over the file's last span when it
  /// is the same app within `resumeMs`.
  static func resuming(
    _ saved: [ActivitySpan], after recorded: [ActivitySpan], open: ActivitySpan?
  ) -> (spans: [ActivitySpan], open: ActivitySpan?) {
    var spans = saved
    var rest = recorded
    var open = open
    func carriesOn(_ span: ActivitySpan, from last: ActivitySpan) -> Bool {
      span.bundleId == last.bundleId && span.startMs >= last.startMs && span.startMs - last.endMs < resumeMs
    }
    if let last = spans.last {
      if let first = rest.first {
        if carriesOn(first, from: last) {
          spans[spans.count - 1].endMs = max(last.endMs, first.endMs)
          rest.removeFirst()
        }
      } else if var carried = open, carriesOn(carried, from: last) {
        carried.startMs = last.startMs
        spans.removeLast()
        open = carried
      }
    }
    for span in rest { spans = appending(span, to: spans) }
    return (spans, open)
  }

  /// `list` with `span` added: joined onto the last span when it is the same
  /// app picked up again within `rejoinMs`, else after it.
  static func appending(_ span: ActivitySpan, to list: [ActivitySpan]) -> [ActivitySpan] {
    var list = list
    if let last = list.last, last.bundleId == span.bundleId, span.startMs - last.endMs < rejoinMs {
      list[list.count - 1].endMs = max(last.endMs, span.endMs)
    } else {
      list.append(span)
    }
    return list
  }
}
