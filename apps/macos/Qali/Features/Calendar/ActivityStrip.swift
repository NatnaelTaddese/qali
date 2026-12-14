import QaliDomain
import SwiftUI

/// What the Mac was used for, as a thin coloured strip down the free gutter
/// on the left of each day column (`eventLeftGutter`), lined up with the
/// hours. It widens under the pointer, and a card beside it says what the
/// block under the pointer was made of; the card follows the pointer from bar
/// to bar. A click opens the same detail in a popover, where apps can be
/// moved to another category.
struct ActivityStrip: View {
  let days: [Date]
  let column: CGFloat
  let dayHeight: CGFloat
  /// The strip's days on the page, so the card opens away from the edge.
  let visible: Range<Int>
  let navigation: CalendarNavigation
  let activity: ActivityRecorder
  /// Set while the hover card is up, so the grid can draw the strip above
  /// the now line; cleared once the card has faded out.
  @Binding var raised: Bool
  /// The calendar event a block on the strip's given day fell in, if any.
  var during: (ActivityBlock, Int) -> ActivityDuring? = { _, _ in nil }

  /// The block whose popover is open, by day and start.
  @State private var selected: Selection?
  /// The block under the pointer. Its day's strip widens to fill the gutter
  /// and the block itself grows out over the cards' edge, so the thin marks
  /// are easy to hit once the pointer is near.
  @State private var hovered: Selection?
  /// The block the hover card describes. It follows `hovered` at once but
  /// lingers a moment after the pointer leaves a bar, so crossing the gap to
  /// the next one keeps the card up and it glides there instead of blinking.
  @State private var peek: Selection?
  /// Bumped on every enter and leave; a pending dismissal only goes ahead if
  /// nothing happened since.
  @State private var hoverEvents = 0
  /// Waiting to open the card, from the moment the pointer first rests on
  /// the strip.
  @State private var arming: Task<Void, Never>?
  /// The hover card's measured height, to keep it inside the day.
  @State private var cardHeight: CGFloat = 230

  private struct Selection: Hashable {
    let day: Int
    let start: Double
  }

  /// Resting, a sliver inside the gutter.
  static let width: CGFloat = 5
  static let inset: CGFloat = 3.5
  /// The rest of the day under the pointer: the gutter's width.
  static let awakeWidth: CGFloat = 8
  /// The block under the pointer, or whose popover is open.
  static let liftedWidth: CGFloat = 14
  static let awakeInset: CGFloat = 2
  /// Clickable room around a mark, sideways and (for thin blocks) up and down.
  static let pad: CGFloat = 2
  static let minimumHitHeight: CGFloat = 8
  /// The space between neighbouring blocks.
  static let gap: CGFloat = 2
  static let cardWidth: CGFloat = 280
  /// The focus ring round the selected bar: its stroke, and how far out it
  /// sits (stroke plus the gap to the bar).
  static let ringWidth: CGFloat = 2
  static let ringOffset: CGFloat = 3.5
  /// How long the card waits after the pointer leaves the bars.
  static let linger: Duration = .milliseconds(350)
  /// How long the pointer must stay on the strip before the card first
  /// opens, so passing over it on the way to an event does nothing. Once
  /// open, the card moves between bars at once.
  static let intent: Duration = .milliseconds(500)

  var body: some View {
    let hour = dayHeight / 24
    ZStack(alignment: .topLeading) {
      ForEach(Array(days.enumerated()), id: \.element) { index, day in
        let start = day.ms
        let awake = hovered?.day == index || selected?.day == index
        ForEach(activity.blocks(from: start, to: start + ActivityLog.dayMs)) { block in
          let key = Selection(day: index, start: block.startMs)
          let lifted = hovered == key || selected == key
          // Each mark gives up a point at either end, so neighbours read as
          // separate blocks; centred on its span, it never drops below a sliver.
          let span = (block.endMs - block.startMs) / 3_600_000 * hour
          let height = max(span - Self.gap, lifted ? 4 : 1.5)
          let top = (block.startMs - start) / 3_600_000 * hour + (span - height) / 2
          let width = lifted ? Self.liftedWidth : awake ? Self.awakeWidth : Self.width
          let lead = awake ? Self.awakeInset : Self.inset
          // Thin blocks get a taller target, centred on the mark.
          let slack = max((Self.minimumHitHeight - height) / 2, 0)
          Button {
            withAnimation(.snappy(duration: 0.16)) { selected = key }
            peek = nil
            arming?.cancel()
            arming = nil
          } label: {
            let corner: CGFloat = lifted ? 4 : awake ? 2.5 : 1.5
            RoundedRectangle(cornerRadius: corner, style: .continuous)
              .fill(block.category.color)
              .brightness(lifted ? 0.06 : 0)
              .shadow(color: .black.opacity(lifted ? 0.35 : 0), radius: lifted ? 3 : 0, y: lifted ? 1 : 0)
              .frame(width: width, height: height)
              // The bar whose popover is open wears a focus ring, set off
              // from it by a sliver of whatever is behind.
              .overlay {
                if selected == key {
                  RoundedRectangle(cornerRadius: corner + Self.ringOffset, style: .continuous)
                    .strokeBorder(Palette.foreground, lineWidth: Self.ringWidth)
                    .padding(-Self.ringOffset)
                    .transition(.opacity.combined(with: .scale(scale: 1.15)))
                }
              }
              .padding(.horizontal, Self.pad)
              .padding(.vertical, slack)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .onHover { inside in hover(key, inside) }
          .accessibilityLabel("\(block.category.title), \(range(block)), \(activityDuration(block.duration))")
          .popover(
            isPresented: Binding(
              get: { selected == key },
              set: { if !$0, selected == key { withAnimation(.easeOut(duration: 0.14)) { selected = nil } } }
            ),
            arrowEdge: .trailing
          ) {
            ActivityBlockDetail(
              block: block, navigation: navigation, during: during(block, index), categories: activity.categories
            )
            .padding(14)
          }
          .offset(x: CGFloat(index) * column + lead - Self.pad, y: top - slack)
          .zIndex(lifted ? 2 : awake ? 1 : 0)
        }
      }

      // The hover card, out of the way of the pointer: it never takes a
      // click, so the bars under it stay live.
      if let peek, selected == nil, let block = block(for: peek) {
        let place = cardPlace(for: peek, block: block, hour: hour)
        ActivityBlockDetail(block: block, navigation: navigation, during: during(block, peek.day), categories: nil)
          .padding(14)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
          .background {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .fill(Palette.popover)
              .shadow(color: .black.opacity(0.22), radius: 14, y: 6)
          }
          .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .strokeBorder(Palette.border, lineWidth: 1)
          }
          // Placed by alignment rather than `.offset`, so the card's own frame
          // sits beside the bar and the entry grows out of the bar's side,
          // not from the strip's top corner.
          .alignmentGuide(.leading) { _ in -place.origin.x }
          .alignmentGuide(.top) { _ in -place.origin.y }
          .allowsHitTesting(false)
          .zIndex(10)
          .transition(
            .asymmetric(
              insertion: .opacity
                .combined(with: .scale(scale: 0.94, anchor: place.leftOfBar ? .topTrailing : .topLeading))
                .combined(with: .offset(x: place.leftOfBar ? 6 : -6)),
              removal: .opacity
            )
          )
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .onChange(of: peek == nil) { _, gone in
      guard gone else {
        raised = true
        return
      }
      Task {
        // Long enough for the card's fade-out to finish under nothing.
        try? await Task.sleep(for: .milliseconds(160))
        if peek == nil { raised = false }
      }
    }
    .task(id: days.first) {
      guard let first = days.first, let last = days.last else { return }
      activity.load(from: first.ms, to: last.ms + ActivityLog.dayMs)
    }
    #if DEBUG
      // `-QaliActivityHover -1,15.5` holds the pointer over yesterday's block
      // at 3:30 PM two seconds after launch, for captures of the hover; a
      // third value sets the wait in seconds. With `-QaliActivitySelect YES`
      // the block is clicked instead, opening its popover.
      .task {
        let parts = (UserDefaults.standard.string(forKey: "QaliActivityHover") ?? "")
          .split(separator: ",").compactMap { Double($0) }
        guard parts.count >= 2, let today = days.firstIndex(where: navigation.isToday) else { return }
        try? await Task.sleep(for: .seconds(parts.count > 2 ? parts[2] : 2))
        let index = today + Int(parts[0])
        guard days.indices.contains(index) else { return }
        let at = days[index].ms + parts[1] * 3_600_000
        let blocks = activity.blocks(from: days[index].ms, to: days[index].ms + ActivityLog.dayMs)
        guard let block = blocks.first(where: { $0.startMs <= at && at < $0.endMs }) else { return }
        let key = Selection(day: index, start: block.startMs)
        if UserDefaults.standard.bool(forKey: "QaliActivitySelect") {
          withAnimation(.snappy(duration: 0.16)) { selected = key }
        } else {
          hover(key, true)
        }
      }
    #endif
  }

  /// The pointer entered or left a bar.
  private func hover(_ key: Selection, _ inside: Bool) {
    hoverEvents += 1
    if inside {
      withAnimation(.snappy(duration: 0.16)) { hovered = key }
      guard selected == nil else { return }
      // Already up, the card glides to this bar. Otherwise it waits for the
      // pointer to settle, then opens on whichever bar it is over by then.
      if peek != nil {
        withAnimation(.snappy(duration: 0.2)) { peek = key }
      } else if arming == nil {
        arming = Task {
          try? await Task.sleep(for: Self.intent)
          arming = nil
          guard !Task.isCancelled, let hovered, selected == nil else { return }
          withAnimation(.snappy(duration: 0.18)) { peek = hovered }
        }
      }
    } else if hovered == key {
      withAnimation(.snappy(duration: 0.16)) { hovered = nil }
      let event = hoverEvents
      Task {
        try? await Task.sleep(for: Self.linger)
        guard hoverEvents == event else { return }
        arming?.cancel()
        arming = nil
        withAnimation(.easeOut(duration: 0.12)) { peek = nil }
      }
    }
  }

  private func block(for key: Selection) -> ActivityBlock? {
    guard days.indices.contains(key.day) else { return nil }
    let start = days[key.day].ms
    return activity.blocks(from: start, to: start + ActivityLog.dayMs).first { $0.startMs == key.start }
  }

  /// Where the card goes: beside the lifted bar, level with its top, on the
  /// side with room (the right, except in the page's last column), kept
  /// inside the day.
  private func cardPlace(for key: Selection, block: ActivityBlock, hour: CGFloat) -> (origin: CGPoint, leftOfBar: Bool) {
    let columnX = CGFloat(key.day) * column
    let left = key.day >= visible.upperBound - 1
    let x = left ? columnX - Self.cardWidth - 6 : columnX + Self.awakeInset + Self.liftedWidth + 8
    let estimate = cardHeight
    let top = (block.startMs - days[key.day].ms) / 3_600_000 * hour - 10
    return (CGPoint(x: x, y: min(max(top, 4), max(dayHeight - estimate - 4, 4))), left)
  }

  private func range(_ block: ActivityBlock) -> String {
    let pattern = timePattern(use24h: navigation.use24h, withDayPeriod: true)
    let from = navigation.zone.format(Date(timeIntervalSince1970: block.startMs / 1000), pattern)
    let to = navigation.zone.format(Date(timeIntervalSince1970: block.endMs / 1000), pattern)
    return "\(from) – \(to)"
  }
}
