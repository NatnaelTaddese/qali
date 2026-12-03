import QaliDomain
import SwiftUI

/// The other time zones shown in the time rail. The account's preferences
/// hold them (`otherTimeZones`); `sync` mirrors them into UserDefaults, where
/// the views read them with `@AppStorage(ZoneRailPrefs.zones)` and
/// `ZoneRailPrefs.zones(_:)`.
enum ZoneRailPrefs {
  /// IANA identifiers, comma-separated, in rail order (left to right).
  static let zones = "zoneRail.zones"
  /// Whether hovering over the hours shows the time there in every zone.
  /// Off unless turned on in Settings; kept per Mac.
  static let hoverReadout = "zoneRail.hoverReadout"
  /// Whether the other zones are tucked into a blurred sliver at the rail's
  /// leading edge. Kept per Mac: it is about this screen's room, not the account.
  static let collapsed = "zoneRail.collapsed"
  /// How many fit beside the working zone's hours.
  static let limit = 2

  static func zones(_ raw: String) -> [WorkingZone] {
    Array(identifiers(raw).compactMap(WorkingZone.init(identifier:)).prefix(limit))
  }

  static func identifiers(_ raw: String) -> [String] {
    raw.split(separator: ",").map(String.init).filter { !$0.isEmpty }
  }

  static func encode(_ identifiers: [String]) -> String {
    identifiers.joined(separator: ",")
  }

  /// Mirrors the account's zones into UserDefaults, from the cached row at
  /// launch and the live one after. An account that has never set any (by
  /// the live row: a cached one may predate the field) takes the zones this
  /// Mac kept on its own before they synced.
  @MainActor static func sync(_ stored: StoredPreferences, data: CalendarData, live: Bool) {
    let defaults = UserDefaults.standard
    let local = identifiers(defaults.string(forKey: zones) ?? "")
    guard let account = stored.otherTimeZones else {
      guard live, !local.isEmpty else { return }
      let upload = Array(local.prefix(limit))
      Task { try? await data.updatePreferences(PreferencesPatch(otherTimeZones: upload)) }
      return
    }
    let mirrored = Array(account.prefix(limit))
    if mirrored != local { defaults.set(encode(mirrored), forKey: zones) }
  }
}

extension GridMetrics {
  /// The width of each zone's column while the rail shows other zones, the
  /// working zone's included, so the labels sit evenly apart: just room for a
  /// bold "12am" beside the day badge and the sun or moon, and for the time
  /// pill. Without other zones the gutter keeps the web's 64pt.
  static let zoneColumn: CGFloat = 50

  /// What is left of the other zones while they are collapsed: a sliver of
  /// the nearest one's column, blurred, before the working zone's gutter.
  static let zoneSliver: CGFloat = 14

  /// The whole rail: the working zone's column plus a column per other zone,
  /// or the sliver in their place while they are collapsed. Without other
  /// zones, the plain gutter.
  static func gutter(zones: Int, collapsed: Bool = false) -> CGFloat {
    guard zones > 0 else { return gutter }
    return zoneColumn + (collapsed ? zoneSliver : zoneColumn * CGFloat(zones))
  }
}

extension EnvironmentValues {
  /// The time rail's width as laid out, other zones included.
  @Entry var railWidth: CGFloat = GridMetrics.gutter
  /// Whether the other zones are collapsed into the sliver. Handed down with
  /// `railWidth`, from the same update, so the two always move together.
  @Entry var railCollapsed = false
  /// Whether the zones can be collapsed here: not in Day view, which has the
  /// room to keep them open.
  @Entry var railCollapsible = true
}

/// Whether the window is too narrow for the full rail: beside it, the day
/// columns would be thinner than `minDayColumn`. Then the zones collapse on
/// their own, and open again once the window is wide enough, unless they were
/// opened by hand meanwhile.
@MainActor @Observable final class RailFit {
  static let shared = RailFit()
  static let minDayColumn: CGFloat = 110

  @ObservationIgnored private(set) var narrow = false
  /// Opened by hand while narrow: stays open until the window is wide again.
  var openWhileNarrow = false

  func update(narrow: Bool) {
    self.narrow = narrow
    if !narrow, openWhileNarrow { openWhileNarrow = false }
  }

  /// Whether the zones show collapsed, given the saved choice and the window.
  func collapsed(saved: Bool) -> Bool {
    saved || (narrow && !openWhileNarrow)
  }
}

/// While the zones are collapsed, the pointer over the sliver floats the whole
/// rail out over the grid (after a beat, so passing the window's edge doesn't),
/// and it slides back once the pointer leaves it. The sliver and the floating
/// rail, in the header and the hours, each report the pointer here, so moving
/// between them keeps it out.
@MainActor @Observable final class RailPeek {
  enum Area: Hashable { case headerSliver, bodySliver, headerPanel, bodyPanel }

  /// The full rail is floating over the grid.
  private(set) var shown = false
  /// The pointer is over the sliver or the floating rail.
  private(set) var hovering = false
  /// The pointer is over the expanded rail, its header or its hours: the
  /// collapse handle shows.
  private(set) var overRail = false

  @ObservationIgnored private var holdsHandle = false
  @ObservationIgnored private var overRailHeader = false
  @ObservationIgnored private var overRailBand = false
  @ObservationIgnored private var overRailHours = false

  @ObservationIgnored private var inside: Set<Area> = []
  @ObservationIgnored private var pending: Task<Void, Never>?

  init() {
    #if DEBUG
      // `-QaliRailPeek YES` opens with the rail floating out, for a capture.
      shown = UserDefaults.standard.bool(forKey: "QaliRailPeek")
      hovering = shown
      // `-QaliRailHandle YES` holds the expanded rail's collapse handle on.
      overRail = UserDefaults.standard.bool(forKey: "QaliRailHandle")
      holdsHandle = overRail
    #endif
  }

  func hover(_ area: Area, _ isInside: Bool) {
    if isInside { inside.insert(area) } else { inside.remove(area) }
    let wanted = !inside.isEmpty
    if hovering != wanted { hovering = wanted }
    pending?.cancel()
    guard wanted != shown else { return }
    pending = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(wanted ? 250 : 150))
      guard let self, !Task.isCancelled else { return }
      withAnimation(.snappy(duration: 0.25)) { self.shown = wanted }
    }
  }

  func pointerOverRail(header: Bool? = nil, band: Bool? = nil, hours: Bool? = nil) {
    if let header { overRailHeader = header }
    if let band { overRailBand = band }
    if let hours { overRailHours = hours }
    let over = holdsHandle || overRailHeader || overRailBand || overRailHours
    if overRail != over { overRail = over }
  }

  /// Back to the sliver at once: the rail was pinned, or collapsed again.
  func dismiss() {
    pending?.cancel()
    inside.removeAll()
    hovering = false
    shown = false
  }
}

/// The rail's corner of the date row: each zone's three-letter code and how
/// far it runs from the working zone, which sits on the right, next to the
/// days, its code as bright as the day numbers. Empty when no other zones are set.
struct ZoneRailHeader: View {
  let zone: WorkingZone
  let data: CalendarData
  let peek: RailPeek
  /// No all-day band under the date row to hold the collapse handle (level
  /// with its expand toggle), so it goes here instead.
  var holdsHandle = true

  @AppStorage(ZoneRailPrefs.zones) private var raw = ""
  @Environment(\.railCollapsed) private var collapsed
  @Environment(\.railCollapsible) private var collapsible

  var body: some View {
    let others = ZoneRailPrefs.zones(raw)
    if collapsed, let nearest = others.last {
      collapsedRow(others: others, nearest: nearest)
    } else {
      expandedRow(others: others)
    }
  }

  /// The sliver (a button that pins the rail open; hovering it floats the
  /// rail out) and the working zone's cell.
  private func collapsedRow(others: [WorkingZone], nearest: WorkingZone) -> some View {
    HStack(spacing: 0) {
      Button { ZoneRailEdits.setCollapsed(false, peek: peek) } label: {
        RailSliver {
          ZoneRailLabel(code: zoneCode(nearest.identifier), detail: zoneOffsetLabel(nearest, from: zone, at: .now), bright: false)
            .frame(width: GridMetrics.zoneColumn, height: GridMetrics.headerHeight)
        }
        .overlay {
          // Says the sliver opens, while the pointer is on it.
          Image(systemName: "chevron.right")
            .font(.system(size: 7, weight: .bold))
            .foregroundStyle(Palette.foreground)
            .frame(width: 15, height: 15)
            .background(Circle().fill(Palette.foreground.opacity(0.14)))
            .opacity(peek.hovering ? 1 : 0)
            .scaleEffect(peek.hovering ? 1 : 0.6)
        }
        .frame(width: GridMetrics.zoneSliver, height: GridMetrics.headerHeight)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .onHover { peek.hover(.headerSliver, $0) }
      .animation(.easeOut(duration: 0.14), value: peek.hovering)
      .help(ZoneRailEdits.showTitle(others))
      .accessibilityLabel(ZoneRailEdits.showTitle(others))

      Menu {
        Section("\(zoneShortLabel(zone.identifier)) · your time zone") {
          Button("Show Time Zones") { ZoneRailEdits.setCollapsed(false, peek: peek) }
          Button("Time Zone Settings…") { ZoneRailEdits.openSettings() }
        }
      } label: {
        ZoneRailCell(identifier: zone.identifier, detail: gmtLabel(zone), primary: true)
      }
      .zoneRailMenu()
      .frame(width: GridMetrics.zoneColumn)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  private func expandedRow(others: [WorkingZone]) -> some View {
    HStack(spacing: 0) {
      if !others.isEmpty {
        let ids = others.map(\.identifier)
        ForEach(Array(others.enumerated()), id: \.element.identifier) { index, other in
          let city = zoneShortLabel(other.identifier)
          Menu {
            Section("\(city) · \(other.format(.now, timePattern(use24h: data.preferences?.use24h ?? false))) · \(zoneOffsetPhrase(other, from: zone, at: .now))") {
              Button("Make \(city) Your Time Zone") {
                ZoneRailEdits.makePrimary(other.identifier, rail: ids, working: zone, data: data)
              }
            }
            Section {
              Button("Move Left") { ZoneRailEdits.save(zonesMoving(ids, other.identifier, by: -1), data: data) }
                .disabled(index == 0)
              Button("Move Right") { ZoneRailEdits.save(zonesMoving(ids, other.identifier, by: 1), data: data) }
                .disabled(index == ids.count - 1)
            }
            if collapsible {
              Section {
                Button("Collapse Time Zones") { ZoneRailEdits.setCollapsed(true, peek: peek) }
              }
            }
            Section {
              Button("Time Zone Settings…") { ZoneRailEdits.openSettings() }
              Button("Remove \(city)") {
                ZoneRailEdits.save(ids.filter { $0 != other.identifier }, data: data)
              }
            }
          } label: {
            ZoneRailCell(
              identifier: other.identifier,
              detail: zoneOffsetLabel(other, from: zone, at: .now),
              primary: false
            )
          }
          .zoneRailMenu()
          .frame(width: GridMetrics.zoneColumn)
        }
        Menu {
          Section("\(zoneShortLabel(zone.identifier)) · your time zone") {
            if collapsible {
              Button("Collapse Time Zones") { ZoneRailEdits.setCollapsed(true, peek: peek) }
            }
            Button("Time Zone Settings…") { ZoneRailEdits.openSettings() }
          }
        } label: {
          ZoneRailCell(identifier: zone.identifier, detail: gmtLabel(zone), primary: true)
        }
        .zoneRailMenu()
        .frame(width: GridMetrics.zoneColumn)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    // The collapse handle, at the rail's leading edge, clear of the
    // right-aligned codes, unless the all-day band holds it.
    .overlay(alignment: .leading) {
      if holdsHandle { RailCollapseHandle(peek: peek).padding(.leading, 5) }
    }
    .onHover { peek.pointerOverRail(header: $0) }
  }
}

/// "GMT−5", "GMT+5:30", "GMT".
private func gmtLabel(_ zone: WorkingZone) -> String {
  let seconds = zone.timeZone.secondsFromGMT(for: .now)
  if seconds == 0 { return "GMT" }
  let sign = seconds < 0 ? "−" : "+"
  let hours = abs(seconds) / 3600, minutes = abs(seconds) % 3600 / 60
  return minutes == 0 ? "GMT\(sign)\(hours)" : "GMT\(sign)\(hours):\(String(format: "%02d", minutes))"
}

/// A zone's code over its offset, right-aligned in its column of the header.
private struct ZoneRailLabel: View {
  let code: String
  let detail: String
  let bright: Bool

  var body: some View {
    VStack(alignment: .trailing, spacing: 2) {
      Text(code)
        .font(.sans(10, .semibold))
        .tracking(0.4)
        .foregroundStyle(bright ? Palette.foreground : Palette.mutedForeground)
      Text(detail)
        .font(.sans(9))
        .monospacedDigit()
        .foregroundStyle(Palette.mutedForeground)
    }
    .padding(.trailing, 6)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
  }
}

/// One zone's code and offset in the rail's header, lit while the pointer
/// is over it to say it opens a menu.
private struct ZoneRailCell: View {
  let identifier: String
  let detail: String
  let primary: Bool

  @State private var hovering = false

  var body: some View {
    let city = zoneShortLabel(identifier)
    ZoneRailLabel(code: zoneCode(identifier), detail: detail, bright: primary || hovering)
    .background {
      RoundedRectangle(cornerRadius: 6)
        .fill(Palette.foreground.opacity(hovering ? 0.07 : 0))
        .padding(.vertical, 6)
        .padding(.horizontal, 3)
    }
    .contentShape(.rect)
    .onHover { hovering = $0 }
    .animation(.easeOut(duration: 0.12), value: hovering)
    .help(primary ? "\(city), your time zone" : "\(city), \(detail) from your zone")
    .accessibilityElement(children: .combine)
    .accessibilityHint("Opens a menu")
  }
}

extension View {
  /// A rail header cell as a plain, indicator-less pull-down: the cell is the
  /// button and the menu is the system's.
  fileprivate func zoneRailMenu() -> some View {
    menuStyle(.button)
      .buttonStyle(.plain)
      .menuIndicator(.hidden)
  }
}

/// The rail header menus' changes: the zones are saved to the account, and
/// shown at once except for a swap with the working zone, which waits for
/// the account so the rail and the working zone change together.
@MainActor enum ZoneRailEdits {
  static func save(_ identifiers: [String], data: CalendarData) {
    let defaults = UserDefaults.standard
    let before = defaults.string(forKey: ZoneRailPrefs.zones)
    defaults.set(ZoneRailPrefs.encode(identifiers), forKey: ZoneRailPrefs.zones)
    Task {
      do {
        try await data.updatePreferences(PreferencesPatch(otherTimeZones: identifiers))
      } catch {
        defaults.set(before, forKey: ZoneRailPrefs.zones)
        data.announce("Couldn't save your time zones.")
      }
    }
  }

  static func makePrimary(_ identifier: String, rail: [String], working: WorkingZone, data: CalendarData) {
    let next = zonesAfterMakingPrimary(rail, other: identifier, working: working.identifier)
    Task {
      do {
        try await data.updatePreferences(PreferencesPatch(timeZone: identifier, otherTimeZones: next))
      } catch {
        data.announce("Couldn't change your time zone.")
      }
    }
  }

  static func openSettings() {
    (NSApp.delegate as? AppDelegate)?.showSettings(pane: .dateTime)
  }

  /// Collapses the other zones into the sliver, or pins them open, the day
  /// columns sliding to their new widths. Kept on this Mac only.
  static func setCollapsed(_ collapsed: Bool, peek: RailPeek?) {
    peek?.dismiss()
    let fit = RailFit.shared
    // Opened in a narrow window: open until it is wide again, when the
    // saved choice (now open) takes over.
    if collapsed { fit.openWhileNarrow = false } else if fit.narrow { fit.openWhileNarrow = true }
    UserDefaults.standard.set(collapsed, forKey: ZoneRailPrefs.collapsed)
  }

  static func toggleCollapsed() {
    let shown = RailFit.shared.collapsed(saved: UserDefaults.standard.bool(forKey: ZoneRailPrefs.collapsed))
    setCollapsed(!shown, peek: nil)
  }

  /// "Show Tokyo and London".
  static func showTitle(_ others: [WorkingZone]) -> String {
    "Show " + ListFormatter.localizedString(byJoining: others.map { zoneShortLabel($0.identifier) })
  }
}

/// A sliver of a tucked-away column under an even blur, dimmed a touch, so
/// it reads as more rail folded away to the left rather than as a cut-off
/// label.
struct RailSliver<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    content
      // The column's trailing labels end at the sliver's trailing edge.
      .offset(x: GridMetrics.zoneSliver + 5 - GridMetrics.zoneColumn)
      .frame(width: GridMetrics.zoneSliver, alignment: .leading)
      .blur(radius: 2.5)
      .overlay { Palette.background.opacity(0.3) }
      .frame(width: GridMetrics.zoneSliver)
      .clipped()
  }
}

/// The other zones' columns in the hour body: their labels on the working
/// zone's hour lines, where their days, mornings and evenings start and
/// their current time. They stay put while the days scroll, like the gutter.
struct ZoneRailColumns: View {
  let hour: CGFloat
  /// The page's first day; the labels read its hours.
  let day: Date
  let navigation: CalendarNavigation
  /// Hovered while collapsed, the sliver floats the full rail out.
  var peek: RailPeek?

  @AppStorage(ZoneRailPrefs.zones) private var raw = ""
  @Environment(\.railCollapsed) private var collapsed

  var body: some View {
    let others = ZoneRailPrefs.zones(raw)
    if collapsed, let nearest = others.last {
      // The nearest zone's column, blurred into the sliver, with what still
      // matters drawn sharp over it.
      RailSliver {
        ZoneColumn(
          other: nearest,
          column: zoneRailColumn(day: day, primary: navigation.zone, other: nearest, use24h: navigation.use24h),
          hour: hour,
          navigation: navigation
        )
        .frame(width: GridMetrics.zoneColumn)
      }
      .overlay {
        SliverMarks(
          columns: others.map {
            zoneRailColumn(day: day, primary: navigation.zone, other: $0, use24h: navigation.use24h)
          },
          hour: hour,
          navigation: navigation
        )
      }
      .overlay {
        Palette.foreground.opacity(peek?.hovering == true ? 0.06 : 0)
          .animation(.easeOut(duration: 0.14), value: peek?.hovering)
      }
      .frame(width: GridMetrics.zoneSliver)
      .frame(maxHeight: .infinity, alignment: .top)
      .contentShape(.rect)
      .onHover { peek?.hover(.bodySliver, $0) }
      .onTapGesture { ZoneRailEdits.setCollapsed(false, peek: peek) }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      // The header's sliver is the button for assistive technologies.
      .accessibilityHidden(true)
    } else if !others.isEmpty {
      HStack(spacing: 0) {
        ForEach(others, id: \.identifier) { other in
          ZoneColumn(
            other: other,
            column: zoneRailColumn(day: day, primary: navigation.zone, other: other, use24h: navigation.use24h),
            hour: hour,
            navigation: navigation
          )
          .frame(width: GridMetrics.zoneColumn)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }
}

/// Over the collapsed sliver, sharp through the blur: where each other zone's
/// next day starts (a line), its morning and evening (a gold or grey dot, one
/// lane per zone) and the current time (a red tick against the working zone).
private struct SliverMarks: View {
  let columns: [ZoneRailColumn]
  let hour: CGFloat
  let navigation: CalendarNavigation

  var body: some View {
    let sliver = GridMetrics.zoneSliver
    TimelineView(.everyMinute) { timeline in
      let nowY = timeline.date.timeIntervalSince(navigation.zone.startOfDay(timeline.date)) / 3600 * hour
      ZStack(alignment: .topLeading) {
        ForEach(Array(columns.enumerated()), id: \.offset) { index, column in
          ForEach(column.dayStarts, id: \.hours) { start in
            Rectangle()
              .fill(Palette.foreground.opacity(0.8))
              .frame(width: sliver - 4, height: 1)
              .offset(x: 2, y: (start.hours * hour).rounded())
          }
          ForEach(column.daylightEdges, id: \.hours) { edge in
            DaylightDot(rises: edge.rises)
              .offset(x: 1.5 + CGFloat(index) * 6, y: edge.hours * hour - 2.5)
          }
        }
        Capsule()
          .fill(Palette.now)
          .frame(width: 7, height: 2)
          .offset(x: sliver - 7, y: nowY - 1)
      }
      .frame(width: sliver, alignment: .topLeading)
      .frame(maxHeight: .infinity, alignment: .top)
    }
    // Lets the daylight dots light past white on an HDR display.
    .allowedDynamicRange(.high)
    .allowsHitTesting(false)
  }
}

/// Where a tucked-away zone's morning (gold) or evening (moonlight blue)
/// starts, lit up so it reads through the sliver's blur at a glance. In dark
/// mode it is pushed past white on an HDR display, with a soft glow of its
/// own colour; on a light background, brighter only washes out, so there it
/// is a deeper, saturated colour instead.
private struct DaylightDot: View {
  let rises: Bool

  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let dark = scheme == .dark
    let base: Color = switch (rises, dark) {
    case (true, true): Palette.event(3)
    case (true, false): Color(red: 0.92, green: 0.60, blue: 0.04)
    case (false, true): Color(red: 0.62, green: 0.72, blue: 1)
    case (false, false): Color(red: 0.30, green: 0.36, blue: 0.86)
    }
    Circle()
      .fill(dark ? base.exposureAdjust(1.2) : base)
      .frame(width: 5, height: 5)
      .background {
        Circle()
          .fill((dark ? base.exposureAdjust(0.6) : base).opacity(dark ? 0.6 : 0.35))
          .frame(width: 12, height: 12)
          .blur(radius: 3)
      }
  }
}

struct ZoneColumn: View {
  let other: WorkingZone
  let column: ZoneRailColumn
  let hour: CGFloat
  let navigation: CalendarNavigation

  var body: some View {
    TimelineView(.everyMinute) { timeline in
      let nowY = timeline.date.timeIntervalSince(navigation.zone.startOfDay(timeline.date)) / 3600 * hour
      content(now: timeline.date, nowY: nowY)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func content(now: Date, nowY: CGFloat) -> some View {
    ZStack(alignment: .topLeading) {
      ForEach(column.dayStarts, id: \.hours) { start in
        Path { path in
          let y = (start.hours * hour).rounded() + 0.5
          path.move(to: CGPoint(x: 10, y: y))
          // Into the label's right edge, so it reads as a tick under it.
          path.addLine(to: CGPoint(x: GridMetrics.zoneColumn - 6, y: y))
        }
        .stroke(Palette.mutedForeground.opacity(0.55), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
      }

      // Labels the current time would sit on give way to it, as the
      // working zone's do under its pill.
      ForEach(column.labels.filter { abs(CGFloat($0.line) * hour - nowY) >= 14 }, id: \.line) { label in
        let startsDay = column.dayStarts.contains { $0.hours == Double(label.line) }
        Text(label.text)
          .font(.sans(10, startsDay ? .semibold : .regular))
          .monospacedDigit()
          .foregroundStyle(startsDay ? Palette.foreground : Palette.mutedForeground)
          .padding(.leading, 2)
          .background(Palette.background)
          .frame(width: GridMetrics.zoneColumn - 6, height: 16, alignment: .trailing)
          .offset(y: CGFloat(label.line) * hour - 8)
      }

      // Where the zone's morning (sun, 6am) and evening (moon, 6pm) start,
      // at the column's leading edge, clear of the right-aligned labels.
      ForEach(column.daylightEdges, id: \.hours) { edge in
        Image(systemName: edge.rises ? "sun.max.fill" : "moon.fill")
          .font(.system(size: 9, weight: .semibold))
          .foregroundStyle(edge.rises ? Palette.event(3) : Palette.mutedForeground)
          .frame(width: 12, height: 12)
          .offset(x: 4, y: edge.hours * hour - 6)
      }

      // Which way the new day runs, beside the line where it starts.
      ForEach(column.dayStarts.filter { $0.dayOffset != 0 }, id: \.hours) { start in
        Text(start.dayOffset > 0 ? "+\(start.dayOffset)" : "−\(-start.dayOffset)")
          .font(.sans(8, .semibold))
          .foregroundStyle(Palette.foreground)
          .padding(.horizontal, 2.5)
          .background(RoundedRectangle(cornerRadius: 3).fill(Palette.muted))
          .frame(height: 12)
          .offset(x: 1, y: start.hours * hour - 6)
      }

      Text(other.format(now, timePattern(use24h: navigation.use24h, withDayPeriod: false)))
        .font(.sans(10, .semibold))
        .monospacedDigit()
        .foregroundStyle(Palette.now)
        .frame(width: GridMetrics.zoneColumn - 6, height: 14, alignment: .trailing)
        .offset(y: nowY - 7)
    }
  }
}

/// A line on the trailing edge of each other zone's column, in the day
/// dividers' colour: between the zone columns and before the working zone's.
struct ZoneDividers: View {
  @AppStorage(ZoneRailPrefs.zones) private var raw = ""
  @Environment(\.railCollapsed) private var collapsed

  var body: some View {
    let count = ZoneRailPrefs.zones(raw).count
    // Collapsed, the one line is the sliver's edge.
    let edges = collapsed
      ? (count > 0 ? [GridMetrics.zoneSliver] : [])
      : (0..<count).map { CGFloat($0 + 1) * GridMetrics.zoneColumn }
    Canvas { context, size in
      var path = Path()
      for edge in edges {
        let x = edge.rounded() - 0.5
        path.move(to: CGPoint(x: x, y: 0))
        path.addLine(to: CGPoint(x: x, y: size.height))
      }
      context.stroke(path, with: .color(Palette.border), lineWidth: 1)
    }
  }
}

/// Where the pointer is over the hours, in the hour body's coordinates. A
/// reference of its own so that moving the pointer redraws the readout and
/// nothing else of the grid.
@Observable final class RailHover {
  var y: CGFloat?
}

/// With other zones on the rail and the readout turned on in Settings, the
/// time under the pointer in every column, in 5-minute steps: a neutral pill
/// in each, as the now pill is red. Read off the page's first day, like the
/// rail's labels.
struct RailHoverReadout: View {
  let hover: RailHover
  let hour: CGFloat
  let day: Date
  let navigation: CalendarNavigation
  /// While the zones are collapsed, the times pop out of the sliver as one
  /// chip, unless the full rail is floating out.
  var peek: RailPeek?

  @AppStorage(ZoneRailPrefs.zones) private var raw = ""
  @AppStorage(ZoneRailPrefs.hoverReadout) private var enabled = false
  @Environment(\.railCollapsed) private var collapsed

  /// `-QaliHoverAt 16.5` holds the readout at that hour, for a capture.
  private var debugY: CGFloat? {
    #if DEBUG
      let at = UserDefaults.standard.double(forKey: "QaliHoverAt")
      return at > 0 ? at * hour : nil
    #else
      return nil
    #endif
  }

  var body: some View {
    let others = ZoneRailPrefs.zones(raw)
    // Checked before the pointer is read, so that while it is off, moving the
    // pointer redraws nothing.
    if enabled, !others.isEmpty, let y = hover.y ?? debugY, hour > 0 {
      let minutes = min(max((y / hour * 60 / 5).rounded() * 5, 0), 24 * 60 - 5)
      let at = navigation.zone.startOfDay(day).addingTimeInterval(minutes * 60)
      let pillY = minutes / 60 * hour
      let pattern = timePattern(use24h: navigation.use24h, withDayPeriod: false)
      Group {
        if collapsed, peek?.shown != true {
          collapsedChip(others: others, at: at, pillY: pillY, pattern: pattern)
        } else {
          columnPills(others: others, at: at, pillY: pillY, pattern: pattern)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }

  /// Collapsed, the times pop out of the sliver: one chip at the pointer's
  /// height, every other zone's code and time and then the working zone's
  /// pill, floating over the gutter and the first day.
  private func collapsedChip(others: [WorkingZone], at: Date, pillY: CGFloat, pattern: String) -> some View {
    HStack(spacing: 3) {
      ForEach(others, id: \.identifier) { other in
        HStack(spacing: 3) {
          Text(zoneCode(other.identifier))
            .font(.sans(8.5, .semibold))
            .tracking(0.3)
            .foregroundStyle(Palette.mutedForeground)
          Text(other.format(at, pattern))
            .font(.sans(10, .semibold))
            .monospacedDigit()
            .foregroundStyle(Palette.foreground)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Capsule().fill(Palette.muted))
      }
      primaryPill(at: at, pattern: pattern)
    }
    .padding(3)
    .background(Capsule().fill(Palette.background))
    .overlay(Capsule().strokeBorder(Palette.border))
    .shadow(color: .black.opacity(0.25), radius: 6, y: 2)
    .fixedSize()
    .offset(x: 3, y: pillY - 13)
  }

  /// Expanded (or floating out), a pill in each zone's own column.
  private func columnPills(others: [WorkingZone], at: Date, pillY: CGFloat, pattern: String) -> some View {
    ZStack(alignment: .topLeading) {
      // Labels near the pills give way to them: a band of background across
      // each column, short of the dividers on its edges.
      ForEach(0...others.count, id: \.self) { index in
        Palette.background
          .frame(width: GridMetrics.zoneColumn - 2, height: 40)
          .offset(x: CGFloat(index) * GridMetrics.zoneColumn + 0.5, y: pillY - 20)
      }
      ForEach(Array(others.enumerated()), id: \.element.identifier) { index, other in
        Text(other.format(at, pattern))
          .font(.sans(10, .semibold))
          .monospacedDigit()
          .foregroundStyle(Palette.foreground)
          .padding(.horizontal, 5)
          .padding(.vertical, 2)
          .background(Capsule().fill(Palette.muted))
          .overlay(Capsule().strokeBorder(Palette.border))
          .frame(width: GridMetrics.zoneColumn - 3, height: 18, alignment: .trailing)
          .offset(x: CGFloat(index) * GridMetrics.zoneColumn, y: pillY - 9)
      }
      primaryPill(at: at, pattern: pattern)
        .frame(width: GridMetrics.zoneColumn - 6, height: 20, alignment: .trailing)
        .offset(x: CGFloat(others.count) * GridMetrics.zoneColumn, y: pillY - 10)
    }
  }

  private func primaryPill(at: Date, pattern: String) -> some View {
    Text(navigation.zone.format(at, pattern))
      .font(.sans(TextSize.xs, .semibold))
      .monospacedDigit()
      .foregroundStyle(Palette.background)
      .padding(.horizontal, 6)
      .padding(.vertical, 2)
      .background(Capsule().fill(Palette.foreground))
  }
}

/// The full rail floating out over the header while the zones are collapsed
/// and the pointer is on the sliver: every zone's code, as when expanded, on
/// the header's own colour. Clicking it pins the rail open.
struct RailPeekHeader: View {
  let zone: WorkingZone
  let peek: RailPeek

  @AppStorage(ZoneRailPrefs.zones) private var raw = ""
  @Environment(\.railCollapsed) private var collapsed

  var body: some View {
    let others = ZoneRailPrefs.zones(raw)
    if collapsed, peek.shown, !others.isEmpty {
      ZStack(alignment: .topLeading) {
        Palette.calendarHeader
        HStack(spacing: 0) {
          ForEach(others, id: \.identifier) { other in
            ZoneRailLabel(code: zoneCode(other.identifier), detail: zoneOffsetLabel(other, from: zone, at: .now), bright: false)
              .frame(width: GridMetrics.zoneColumn)
          }
          ZoneRailLabel(code: zoneCode(zone.identifier), detail: gmtLabel(zone), bright: true)
            .frame(width: GridMetrics.zoneColumn)
        }
        .frame(height: GridMetrics.headerHeight)
        // Fading in down the header, from its top to the hours.
        ZoneDividers().mask(HeaderFade())
      }
      .environment(\.railCollapsed, false)
      .railPeekPanel(width: GridMetrics.gutter(zones: others.count), area: .headerPanel, peek: peek, fadesIn: true)
    }
  }
}

extension View {
  /// The floating rail's panel: clipped to the full rail's width, with the
  /// rail's edge and a soft shade onto the grid beside it, and pinned open
  /// by a click. With `fadesIn` (the header's piece), the edge and the shade
  /// fade in gradually down the header, so they don't start abruptly under
  /// the title bar and reach full strength where the hours' piece goes on.
  func railPeekPanel(width: CGFloat, area: RailPeek.Area, peek: RailPeek, fadesIn: Bool = false) -> some View {
    frame(width: width)
      .frame(maxHeight: .infinity, alignment: .top)
      .clipped()
      .overlay(alignment: .trailing) {
        HStack(spacing: 0) {
          Rectangle().fill(GridEdge.separator).frame(width: 1)
          LinearGradient(colors: [.black.opacity(0.22), .clear], startPoint: .leading, endPoint: .trailing)
            .frame(width: 14)
        }
        .mask { if fadesIn { HeaderFade() } else { Color.black } }
        .offset(x: 14)
        .allowsHitTesting(false)
      }
      .contentShape(.rect)
      .onHover { peek.hover(area, $0) }
      .onTapGesture { ZoneRailEdits.setCollapsed(false, peek: peek) }
      .transition(.opacity.combined(with: .offset(x: -10)))
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .accessibilityHidden(true)
  }
}

/// A mask that fades its content in down its whole height on an eased curve:
/// barely there at the top, full at the bottom.
struct HeaderFade: View {
  var body: some View {
    LinearGradient(
      stops: [
        .init(color: .black.opacity(0), location: 0),
        .init(color: .black.opacity(0.06), location: 0.2),
        .init(color: .black.opacity(0.22), location: 0.4),
        .init(color: .black.opacity(0.5), location: 0.6),
        .init(color: .black.opacity(0.8), location: 0.8),
        .init(color: .black, location: 1),
      ],
      startPoint: .top,
      endPoint: .bottom
    )
  }
}

/// The expanded rail's collapse button, at its leading edge: shown while the
/// pointer is over the rail (header, all-day band or hours), and only where
/// the zones can collapse.
struct RailCollapseHandle: View {
  let peek: RailPeek

  @AppStorage(ZoneRailPrefs.zones) private var raw = ""
  @Environment(\.railCollapsed) private var collapsed
  @Environment(\.railCollapsible) private var collapsible

  var body: some View {
    if !collapsed, collapsible, !ZoneRailPrefs.zones(raw).isEmpty {
      Button { ZoneRailEdits.setCollapsed(true, peek: peek) } label: {
        Image(systemName: "chevron.left")
          .font(.system(size: 7, weight: .bold))
          .foregroundStyle(Palette.foreground)
          .frame(width: 16, height: 16)
          .background(Circle().fill(Palette.foreground.opacity(0.12)))
          .contentShape(.circle)
      }
      .buttonStyle(.plain)
      .help("Collapse time zones (Z)")
      .accessibilityLabel("Collapse time zones")
      .opacity(peek.overRail ? 1 : 0)
      .allowsHitTesting(peek.overRail)
      .animation(.easeOut(duration: 0.14), value: peek.overRail)
    }
  }
}
