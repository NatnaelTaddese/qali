import QaliDomain
import SwiftUI

/// The toolbar bell (the web's `NotificationBell`): an unread badge, and a
/// feed of booking requests and event reminders that can be read, dismissed
/// or cleared.
struct NotificationsButton: View {
  let data: CalendarData
  let navigation: CalendarNavigation
  let island: Island
  @State private var isOpen = false
  @State private var fill: Double = 0
  @State private var swing: Double = 1
  @State private var dot: Double = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var unread: Int { data.unreadNotificationCount }

  var body: some View {
    Button {
      isOpen.toggle()
    } label: {
      // The dock's soft line bell: solid while the feed is open, a red dot
      // for unread, and a swing when it opens or something new comes in.
      BellGlyph(fill: fill, beat: swing, dot: dot)
        .frame(width: 18, height: 18)
        // The dock's solid resting ink, not the toolbar's translucent one,
        // which doubled up where the handle meets the cup.
        .foregroundStyle(isOpen ? Palette.foreground : DockInk.rest)
    }
    .onAppear {
      fill = isOpen ? 1 : 0
      dot = unread > 0 ? 1 : 0
    }
    .onChange(of: isOpen) { _, open in
      if reduceMotion {
        withAnimation(.easeInOut(duration: 0.2)) { fill = open ? 1 : 0 }
      } else if open {
        withAnimation(.spring(response: 0.32, dampingFraction: 0.55)) { fill = 1 }
        ring()
      } else {
        withAnimation(.easeOut(duration: 0.25)) { fill = 0 }
      }
    }
    .onChange(of: unread) { old, new in
      withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(response: 0.3, dampingFraction: 0.5)) {
        dot = new > 0 ? 1 : 0
      }
      if new > old { ring() }
    }
    .accessibilityLabel(
      unread > 9 ? "Notifications, 10 or more unread" : unread > 0 ? "Notifications, \(unread) unread" : "Notifications"
    )
    .help("Notifications")
    .popover(isPresented: $isOpen, arrowEdge: .bottom) {
      NotificationFeed(data: data, navigation: navigation) { row in
        open(row)
      }
    }
    #if DEBUG
      // `-QaliBell unread` shows the unread dot, `-QaliBell open` opens the
      // feed two seconds after launch, for captures of the bell.
      .task {
        switch UserDefaults.standard.string(forKey: "QaliBell") {
        case "unread":
          try? await Task.sleep(for: .seconds(2))
          withAnimation(.spring(response: 0.3, dampingFraction: 0.5)) { dot = 1 }
          ring()
        case "open":
          try? await Task.sleep(for: .seconds(2))
          isOpen = true
        default: break
        }
      }
      // `-QaliReveal notification` opens the newest event reminder three
      // seconds after launch, as clicking it in the feed does;
      // `-QaliReveal "<title>"` reaches for a loaded event by title the
      // same way, for captures of the glide and flash.
      .task {
        guard let target = UserDefaults.standard.string(forKey: "QaliReveal") else { return }
        try? await Task.sleep(for: .seconds(3))
        if target == "notification" {
          if let row = data.notifications.first(where: { $0.type == "event_reminder" && $0.event != nil }) {
            open(row)
          }
        } else if let event = data.events.first(where: { $0.title == target }) {
          island.open(.event(event))
          navigation.reveal(event)
        }
      }
    #endif
  }

  /// One swing of the bell, unless motion is reduced.
  private func ring() {
    guard !reduceMotion else { return }
    swing = 0
    withAnimation(.easeOut(duration: 0.8).delay(0.06)) { swing = 1 }
  }

  private func open(_ row: NotificationRow) {
    if openNotification(row, data: data, island: island, navigation: navigation) { isOpen = false }
  }
}

/// As on the web: a reminder opens its event in the island and reaches for
/// it on the grid, which flashes it once there; a booking request opens in
/// the island and is reached for on the grid. Marks the row read either way.
/// Returns whether there was something to open (the feed then closes).
@discardableResult
func openNotification(
  _ row: NotificationRow, data: CalendarData, island: Island, navigation: CalendarNavigation
) -> Bool {
  if !row.read { data.markRead(row) }
  if row.type == "booking_requested", let booking = row.booking {
    island.open(.bookingRequest(booking))
    navigation.reveal(booking: booking)
    return true
  }
  guard row.type == "event_reminder", let event = row.event else { return false }
  island.open(.event(event))
  navigation.reveal(event)
  return true
}

private struct NotificationFeed: View {
  let data: CalendarData
  let navigation: CalendarNavigation
  let onOpen: (NotificationRow) -> Void

  private static let rowHeight: CGFloat = 68

  var body: some View {
    let rows = data.notifications
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        Text("Notifications")
          .font(.sans(TextSize.sm, .semibold))
        Spacer()
        if data.unreadNotificationCount > 0 {
          Button("Mark All as Read", systemImage: "checkmark.circle") {
            data.markAllNotificationsRead()
          }
          .labelStyle(.iconOnly)
          .help("Mark all as read")
        }
        if !rows.isEmpty {
          Button("Clear All") { data.clearNotifications() }
        }
      }
      .buttonStyle(.borderless)
      .frame(height: 40)
      .padding(.horizontal, 14)

      if rows.isEmpty {
        Text("You're all caught up")
          .font(.sans(TextSize.sm))
          .foregroundStyle(Palette.mutedForeground)
          .frame(maxWidth: .infinity)
          .frame(height: 84)
      } else {
        ScrollView {
          VStack(spacing: 0) {
            ForEach(rows) { row in
              NotificationItem(row: row, detail: detail(row), data: data, onOpen: onOpen)
                .frame(height: Self.rowHeight)
            }
          }
        }
        // Four rows before it scrolls, as on the web.
        .frame(height: CGFloat(min(rows.count, 4)) * Self.rowHeight)
        .padding(.bottom, 6)
      }
    }
    .frame(width: 340)
    .foregroundStyle(Palette.foreground)
    .animation(.snappy(duration: 0.22), value: rows.map(\.id))
  }

  /// The stored body is zone-free ("Starts in 10 min"); with the event in
  /// hand, the reader's clock is the better line.
  private func detail(_ row: NotificationRow) -> String? {
    guard row.type == "event_reminder", let event = row.event else { return row.body }
    if event.allDay { return "All day" }
    let start = Date(timeIntervalSince1970: event.startMs / 1000)
    return "Starts at \(navigation.zone.format(start, timePattern(use24h: navigation.use24h)))"
  }
}

private struct NotificationItem: View {
  let row: NotificationRow
  let detail: String?
  let data: CalendarData
  let onOpen: (NotificationRow) -> Void
  @State private var isHovered = false

  private static let relative: RelativeDateTimeFormatter = {
    let formatter = RelativeDateTimeFormatter()
    formatter.unitsStyle = .full
    return formatter
  }()

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      Circle()
        .fill(row.read ? Color.clear : Palette.foreground)
        .frame(width: 7, height: 7)
        .padding(.top, 5)
      VStack(alignment: .leading, spacing: 1) {
        Text(row.title)
          .font(.sans(TextSize.sm, .medium))
        if let detail {
          Text(detail)
            .font(.sans(TextSize.xs))
            .foregroundStyle(Palette.mutedForeground)
        }
        Text(Self.relative.localizedString(for: Date(timeIntervalSince1970: row.createdAt / 1000), relativeTo: .now))
          .font(.sans(TextSize.xs))
          .foregroundStyle(Palette.mutedForeground.opacity(0.75))
      }
      .lineLimit(1)
      Spacer(minLength: 0)
      Button("Dismiss notification", systemImage: "xmark") {
        data.dismiss(row)
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.borderless)
      .opacity(isHovered ? 1 : 0)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Palette.foreground.opacity(isHovered ? 0.08 : 0), in: .rect(cornerRadius: 10))
    .padding(.horizontal, 6)
    .contentShape(.rect)
    .onHover { isHovered = $0 }
    .onTapGesture { onOpen(row) }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(row.read && row.event == nil ? [] : .isButton)
  }
}
