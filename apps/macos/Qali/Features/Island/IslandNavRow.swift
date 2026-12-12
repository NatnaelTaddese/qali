import QaliDomain
import SwiftUI

/// The island at rest (the web's `NavRow`): sync, tasks, create and the
/// booking link, then the account. Search has no button here: ⌘K opens it.
///
/// One button is lit (filled, with the soft highlight behind it): Calendar
/// at rest, since the row only shows over the calendar. A tapped button
/// lights as its face opens; when that face closes, the row comes back with
/// it lit and hands the fill back to Calendar, the highlight sliding along.
struct IslandNavRow: View {
  let island: Island
  let data: CalendarData
  let zone: WorkingZone
  let create: () -> Void

  @State private var lit: DockFace = .calendar
  @Namespace private var buttons
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    HStack(spacing: 4) {
      IslandNavButton(
        face: .calendar,
        label: data.isSyncing ? "Syncing calendar" : "Sync calendar",
        lit: lit == .calendar,
        syncing: data.isSyncing || Self.debugDock == "sync",
        buttons: buttons
      ) {
        light(.calendar)
        Task { await data.syncNow() }
      }
      let due = data.tasks.dueCount(zone: zone)
      IslandNavButton(
        face: .tasks,
        label: due == 0 ? "Tasks (⌘T)" : "Tasks, \(due) due (⌘T)",
        lit: lit == .tasks,
        badge: due,
        buttons: buttons
      ) {
        light(.tasks)
        island.open(.tasks)
      }
      IslandNavButton(face: .newEvent, label: "New event (⌘N)", lit: lit == .newEvent, buttons: buttons) {
        light(.newEvent)
        create()
      }
      let pending = data.booking.pending.count
      IslandNavButton(
        face: .booking,
        label: pending == 0 ? "Booking link" : "Booking link, \(pending) pending",
        lit: lit == .booking,
        badge: pending,
        buttons: buttons
      ) {
        light(.booking)
        island.open(.booking)
      }

      Palette.border
        .frame(width: 1, height: 22)
        .padding(.horizontal, 4)

      Button {
        island.open(.account)
      } label: {
        UserAvatar(size: 30)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Account")
      .help("Account")
    }
    .background {
      // The lit button's soft fill. On Calendar it rounds into the pill's
      // end, as on the web; it slides to whichever button is lit.
      let end: CGFloat = lit == .calendar ? 17 : 9
      UnevenRoundedRectangle(
        topLeadingRadius: end,
        bottomLeadingRadius: end,
        bottomTrailingRadius: 9,
        topTrailingRadius: 9,
        style: .continuous
      )
      .fill(Palette.foreground.opacity(0.1))
      .matchedGeometryEffect(id: lit, in: buttons, isSource: false)
    }
    .onAppear {
      if let pinned = Self.debugLit { lit = pinned }
      guard let back = island.returningFrom else { return }
      island.returningFrom = nil
      lit = back
      Task { @MainActor in
        try? await Task.sleep(for: .seconds(0.22))
        light(.calendar)
      }
    }
  }

  /// `-QaliDock tasks|newEvent|booking` pins that button lit, and
  /// `-QaliDock sync` holds the calendar's sync spinner, for captures.
  private static let debugDock = UserDefaults.standard.string(forKey: "QaliDock")

  private static var debugLit: DockFace? {
    switch debugDock {
    case "tasks": .tasks
    case "newEvent": .newEvent
    case "booking": .booking
    default: nil
    }
  }

  private func light(_ face: DockFace) {
    guard lit != face else { return }
    withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : IslandNavButton.pop) { lit = face }
  }
}

/// A nav row button: its glyph, outlined at rest and filled when lit, and a
/// soft fill on hover. Calendar's glyph turns into the sync spinner.
private struct IslandNavButton: View {
  let face: DockFace
  let label: String
  let lit: Bool
  var syncing = false
  /// A count drawn over the glyph's corner; nothing at zero.
  var badge = 0
  let buttons: Namespace.ID
  let action: () -> Void

  /// The fill's pop: a quick spring that overshoots a little.
  static let pop = Animation.spring(response: 0.32, dampingFraction: 0.55)

  @State private var hovering = false
  @State private var fill: Double = 0
  @State private var beat: Double = 0
  @State private var morph: Double = 0
  @State private var arc: Double = 1
  @State private var spinning = false
  /// Counts syncs, so a landing that a new sync overtakes stops.
  @State private var syncRun = 0
  @State private var syncStart = Date.distantPast
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Button(action: action) {
      TimelineView(.animation(paused: !spinning)) { timeline in
        DockGlyph(
          face: face,
          fill: fill,
          beat: beat,
          morph: morph,
          arc: arc,
          spin: spinning ? .degrees(timeline.date.timeIntervalSinceReferenceDate * 400) : .zero
        )
      }
      .frame(width: 20, height: 20)
      // Brighter than the muted text colour, with a soft halo in the
      // background's colour, so the glyphs hold up over events seen
      // through the glass.
      .foregroundStyle(lit || hovering ? Palette.foreground : Palette.foreground.opacity(0.72))
      .shadow(color: Palette.background.opacity(0.55), radius: 1.5)
      .frame(width: 34, height: 34)
      .overlay(alignment: .topTrailing) {
        if badge > 0 {
          Text(badge > 9 ? "9+" : "\(badge)")
            .font(.sans(7, .semibold))
            .foregroundStyle(Palette.primaryForeground)
            .padding(.horizontal, 3)
            .frame(minWidth: 11, minHeight: 11)
            .background(Palette.primary, in: .capsule)
            .offset(x: -3, y: 4)
        }
      }
      .background {
        RoundedRectangle(cornerRadius: 9, style: .continuous)
          .fill(Palette.foreground.opacity(hovering && !lit ? 0.08 : 0))
      }
      .matchedGeometryEffect(id: face, in: buttons)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .animation(.easeOut(duration: 0.12), value: hovering)
    .onAppear {
      fill = lit ? 1 : 0
      beat = fill
    }
    .onChange(of: lit) { _, now in now ? light() : dim() }
    .onChange(of: syncing, initial: true) { _, now in now ? startSync() : endSync() }
    .accessibilityLabel(label)
    .accessibilityAddTraits(lit ? .isSelected : [])
    .help(label)
  }

  /// Fill with a pop, then the face's own beat a moment later.
  private func light() {
    beat = 0
    if reduceMotion {
      withAnimation(.easeInOut(duration: 0.2)) { fill = 1 }
      beat = 1
    } else {
      withAnimation(Self.pop) { fill = 1 }
      withAnimation(.easeOut(duration: 0.5).delay(0.1)) { beat = 1 }
    }
  }

  private func dim() {
    withAnimation(.easeOut(duration: reduceMotion ? 0.2 : 0.25)) { fill = 0 }
  }

  /// The calendar melts into an open ring that spins while the sync runs.
  private func startSync() {
    guard face == .calendar else { return }
    syncRun += 1
    syncStart = .now
    spinning = true
    withAnimation(.easeInOut(duration: reduceMotion ? 0.15 : 0.36)) {
      morph = 1
      arc = 0.62
    }
  }

  /// After at least a short spin, the ring closes (hiding where the spin
  /// stops) and turns back into the calendar.
  private func endSync() {
    guard face == .calendar, spinning else { return }
    let run = syncRun
    let wait = max(0, 0.8 - Date.now.timeIntervalSince(syncStart))
    Task { @MainActor in
      try? await Task.sleep(for: .seconds(wait))
      guard run == syncRun else { return }
      withAnimation(.easeOut(duration: 0.22)) { arc = 1 }
      try? await Task.sleep(for: .seconds(0.24))
      guard run == syncRun else { return }
      withAnimation(reduceMotion ? .easeInOut(duration: 0.15) : .spring(response: 0.4, dampingFraction: 0.75)) {
        morph = 0
      }
      try? await Task.sleep(for: .seconds(0.45))
      guard run == syncRun else { return }
      spinning = false
    }
  }
}

/// The signed-in user's picture, or their initial when there is none or it
/// fails to load (Google rejects some avatar requests outright).
struct UserAvatar: View {
  @Environment(AppModel.self) private var model
  let size: CGFloat

  var body: some View {
    let user = model.user
    ZStack {
      Palette.secondary
      Text(String((user?.name.first ?? user?.email.first ?? "?")).uppercased())
        .font(.sans(size * 0.4, .medium))
        .foregroundStyle(Palette.foreground)
      if let image = user?.image, let url = URL(string: image) {
        RemoteImage(url: url)
      }
    }
    .frame(width: size, height: size)
    .clipShape(.circle)
    .overlay { Circle().strokeBorder(Palette.border) }
    .accessibilityHidden(true)
  }
}
