import QaliDomain
import SwiftUI
import UniformTypeIdentifiers

// Tasks on the time grid. A task with a time block is laid out with the
// events, as a dashed card in its list's colour, and moves and stretches
// like one. Otherwise a task is not a meeting, so it never takes an event's
// place: it is a small rounded pill pinned to the right edge of its day,
// out of the way of the event titles on the left. A task due at a time sits
// at that minute in the hours; one due on a day sits in the day's header,
// across from the date.

/// The strip's tasks, sorted onto its days.
struct TaskCalendarBuckets: Equatable {
  /// Tasks due at a time, by day, earliest first.
  var timed: [[TaskItem]]
  /// Tasks due on a day, by day: open before done, then by priority and the
  /// list's order.
  var allDay: [[TaskItem]]

  static func make(days: [Date], tasks: [TaskItem], zone: WorkingZone) -> TaskCalendarBuckets {
    let index = Dictionary(days.enumerated().map { (dayKey($1, zone: zone), $0) }, uniquingKeysWith: { a, _ in a })
    var out = TaskCalendarBuckets(timed: days.map { _ in [] }, allDay: days.map { _ in [] })
    for task in tasks {
      // The plan beats the deadline: a blocked task shows as its block.
      guard task.schedule == nil, let dueMs = task.dueMs else { continue }
      let day = taskDueDay(dueMs: dueMs, allDay: task.isAllDay, zone: zone)
      guard let i = index[dayKey(day, zone: zone)] else { continue }
      if task.isAllDay {
        out.allDay[i].append(task)
      } else {
        out.timed[i].append(task)
      }
    }
    for i in days.indices {
      out.timed[i].sort { ($0.dueMs ?? 0, $0.sortKey) < ($1.dueMs ?? 0, $1.sortKey) }
      out.allDay[i].sort { a, b in
        if a.isDone != b.isDone { return !a.isDone }
        if a.priority != b.priority { return a.priority > b.priority }
        return a.sortKey < b.sortKey
      }
    }
    return out
  }

  /// Blocked tasks as stand-in events, so they share the events' lanes and
  /// drag code. Completed history records are left out: the task itself
  /// carries the block.
  static func blockEvents(_ tasks: [TaskItem]) -> [CalendarEvent] {
    tasks.compactMap { task in
      guard task.occurrenceOf == nil, let schedule = task.schedule else { return nil }
      return CalendarEvent(
        id: CalendarEvent.taskBlockPrefix + task.id, startMs: schedule.startMs, endMs: schedule.endMs, allDay: false,
        summary: task.title, status: task.isDone ? "completed" : "confirmed", eventType: CalendarEvent.taskBlockType
      )
    }
  }
}

extension CalendarEvent {
  static let taskBlockPrefix = "task:"
  static let taskBlockType = "qaliTask"

  /// The task this stand-in is the block of; nil for a real event.
  var taskBlockId: String? {
    guard eventType == Self.taskBlockType, id.hasPrefix(Self.taskBlockPrefix) else { return nil }
    return String(id.dropFirst(Self.taskBlockPrefix.count))
  }
}

/// A task's time block: dashed in its list's colour so it reads as a plan,
/// not a meeting, with its tick, title and times.
struct TaskBlockCard: View {
  let task: TaskItem
  let list: TaskList?
  let time: String
  let size: CGSize
  var lifted = false
  let toggle: () -> Void

  @Environment(Island.self) private var island
  private let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)

  var body: some View {
    let hue = Palette.event(list?.colorKey ?? .neutral)
    let compact = size.height < 36
    HStack(alignment: compact ? .center : .top, spacing: 5) {
      TaskTick(done: task.isDone, tint: hue, size: 12, inset: 2, action: toggle)
        .padding(.top, compact ? 0 : 1)
      VStack(alignment: .leading, spacing: 0) {
        Text(task.title)
          .font(.sans(compact ? TextSize.xs : TextSize.sm, .medium))
          .strikethrough(task.isDone, color: Palette.mutedForeground)
          .lineLimit(size.height > 52 && size.width >= 110 ? 2 : 1)
        if !compact {
          Text(time)
            .font(.sans(TextSize.xs))
            .foregroundStyle(Palette.mutedForeground)
            .lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.leading, 4)
    .padding(.trailing, 6)
    .padding(.vertical, compact ? 0 : 3)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: compact ? .leading : .topLeading)
    .foregroundStyle(Palette.foreground)
    .background { shape.fill(Palette.background).overlay { shape.fill(hue.opacity(0.14)) } }
    .overlay { shape.strokeBorder(hue.opacity(0.75), style: StrokeStyle(lineWidth: 1, dash: [4, 3])) }
    .overlay { if lifted { shape.strokeBorder(Palette.primary.opacity(0.6), lineWidth: 2) } }
    .clipShape(shape)
    .shadow(color: .black.opacity(lifted ? 0.18 : 0), radius: lifted ? 8 : 0, y: lifted ? 4 : 0)
    .opacity(task.isDone ? 0.6 : 1)
    .contentShape(shape)
    .onTapGesture { island.open(.task(task.id)) }
    .help("\(task.title)\n\(time)")
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(task.title), task, \(time)")
    .accessibilityAddTraits(.isButton)
  }
}

/// Every strip day's timed tasks, at their due minute against the column's
/// right edge. Pills due close together stack downwards instead of
/// covering each other.
struct TaskMarkers: View {
  let timed: [[TaskItem]]
  let column: CGFloat
  let dayHeight: CGFloat
  let days: [Date]
  let navigation: CalendarNavigation
  let tasks: TasksData

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(Array(timed.enumerated()), id: \.offset) { index, items in
        if !items.isEmpty {
          let start = days[index].ms
          ForEach(Array(zip(items, Self.tops(items, dayStartMs: start, dayHeight: dayHeight))), id: \.0.id) { task, top in
            TaskPill(
              task: task,
              list: tasks.list(id: task.listId),
              trailing: navigation.zone.format(Date(ms: task.dueMs!), timePattern(use24h: navigation.use24h)),
              overdue: !task.isDone && task.dueMs! < Date.now.ms,
              tasks: tasks,
              navigation: navigation
            )
            .frame(maxWidth: max(column * 0.85, 40), alignment: .trailing)
            .frame(width: column - TaskPill.edgeInset, alignment: .trailing)
            .offset(x: CGFloat(index) * column, y: top)
          }
        }
      }
    }
  }

  /// Each pill's top: centred on its minute, or just below the one before
  /// when they would overlap.
  static func tops(_ items: [TaskItem], dayStartMs: Double, dayHeight: CGFloat) -> [CGFloat] {
    var bottom = -CGFloat.infinity
    return items.map { task in
      let minutes = ((task.dueMs ?? dayStartMs) - dayStartMs) / 60_000
      var top = CGFloat(minutes / 1440) * dayHeight - TaskPill.height / 2
      top = max(top, bottom + 2)
      top = min(max(top, 1), dayHeight - TaskPill.height - 1)
      bottom = top + TaskPill.height
      return top
    }
  }
}

/// A day's all-day tasks in its header, opposite the date: the first, and
/// how many more there are. The title opens that task; the count opens the
/// island's Tasks.
struct DayTaskPill: View {
  let tasks: [TaskItem]
  let column: CGFloat
  let navigation: CalendarNavigation
  let data: TasksData

  @Environment(Island.self) private var island

  var body: some View {
    if let first = tasks.first {
      let more = tasks.count - 1
      // Room left by the weekday and the number on the left.
      let room = column - 88
      if room >= 64 {
        TaskPill(
          task: first,
          list: data.list(id: first.listId),
          trailing: more > 0 ? "+\(more)" : nil,
          overdue: false,
          tasks: data,
          navigation: navigation,
          trailingAction: more > 0 ? { island.open(.tasks) } : nil
        )
        .frame(maxWidth: room, alignment: .trailing)
      } else {
        // Too narrow for a title: the count alone, which opens Tasks.
        Button {
          if tasks.count == 1 { island.open(.task(first.id)) } else { island.open(.tasks) }
        } label: {
          HStack(spacing: 3) {
            Image(systemName: tasks.allSatisfy(\.isDone) ? "checkmark.circle.fill" : "circle")
              .font(.system(size: 10, weight: .semibold))
            Text("\(tasks.count)").font(.sans(TextSize.xs, .medium))
          }
          .padding(.horizontal, 6)
          .frame(height: TaskPill.height)
          .modifier(TaskPillChrome(done: false))
        }
        .buttonStyle(.plain)
        .help(tasks.count == 1 ? first.title : "\(tasks.count) tasks")
      }
    }
  }
}

/// One task as a rounded pill: its tick, its title and a short trailing
/// text (a time, or "+2"). The tick completes it; the title opens it in
/// the island.
struct TaskPill: View {
  static let height: CGFloat = 20
  /// Gap kept between a pill and its day's right edge.
  static let edgeInset: CGFloat = 4

  let task: TaskItem
  let list: TaskList?
  let trailing: String?
  let overdue: Bool
  let tasks: TasksData
  let navigation: CalendarNavigation
  /// Set to make the trailing text a button of its own.
  var trailingAction: (() -> Void)?

  @Environment(Island.self) private var island
  @State private var hovering = false

  var body: some View {
    HStack(spacing: 4) {
      TaskTick(
        done: task.isDone,
        tint: Palette.event(list?.colorKey ?? .neutral),
        size: 12,
        inset: 2
      ) {
        tasks.setDone(task, !task.isDone, zone: navigation.zone, use24h: navigation.use24h)
      }
      Button {
        island.open(.task(task.id))
      } label: {
        HStack(spacing: 5) {
          Text(task.title)
            .font(.sans(TextSize.xs, .medium))
            .strikethrough(task.isDone, color: Palette.mutedForeground)
            .lineLimit(1)
          if let trailing, trailingAction == nil {
            Text(trailing)
              .font(.sans(TextSize.xs))
              .foregroundStyle(overdue ? Palette.event(.event1) : Palette.mutedForeground)
              .lineLimit(1)
              .fixedSize()
          }
        }
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      if let trailing, let trailingAction {
        Button(action: trailingAction) {
          Text(trailing)
            .font(.sans(10, .medium))
            .foregroundStyle(Palette.mutedForeground)
            .padding(.horizontal, 4)
            .frame(height: 14)
            .background(Palette.foreground.opacity(0.08), in: .capsule)
            .fixedSize()
        }
        .buttonStyle(.plain)
        .help("Open Tasks")
      }
    }
    .padding(.leading, 2)
    .padding(.trailing, trailingAction == nil ? 8 : 3)
    .frame(height: Self.height)
    .modifier(TaskPillChrome(done: task.isDone, hovering: hovering))
    // Dragged onto the hours, it gets a time block there.
    .taskDraggable(task, tasks: tasks)
    .onHover { hovering = $0 }
    .animation(.easeOut(duration: 0.12), value: hovering)
    .help(help)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(help)
  }

  private var help: String {
    var parts = [task.title]
    if let list { parts.append(list.name) }
    if let trailing, trailingAction == nil { parts.append(overdue ? "overdue, \(trailing)" : trailing) }
    return parts.joined(separator: " · ")
  }
}

/// The pill's own look: a raised capsule in the popover colour with a fine
/// ring, as feat/tasks drew it on the web; faded once done.
private struct TaskPillChrome: ViewModifier {
  let done: Bool
  var hovering = false

  func body(content: Content) -> some View {
    content
      .foregroundStyle(Palette.foreground)
      .background(Palette.popover, in: .capsule)
      .overlay { Capsule().strokeBorder(.primary.opacity(hovering ? 0.28 : 0.12)) }
      .shadow(color: .black.opacity(0.1), radius: 1.5, y: 1)
      .opacity(done ? 0.6 : 1)
  }
}

// MARK: Dropping a task on the hours

/// Where a task dragged over the hours would land, for the ghost.
@Observable
final class TaskDropPreview {
  var range: TaskSchedule?
  var title = ""
}

/// Takes a task dragged from the island's lists (or a pill) and gives it a
/// time block where it is let go: its block's length if it had one, else
/// half an hour, starting at the quarter hour under the pointer.
struct TaskDropDelegate: DropDelegate {
  static let defaultLength: Double = 30 * 60_000

  let preview: TaskDropPreview
  let tasks: TasksData
  let days: [Date]
  let visible: Range<Int>
  let column: CGFloat
  let dayHeight: CGFloat
  let announce: (String) -> Void

  func validateDrop(info: DropInfo) -> Bool {
    task != nil && info.hasItemsConforming(to: [.plainText])
  }

  func dropEntered(info: DropInfo) { update(info) }

  func dropUpdated(info: DropInfo) -> DropProposal? {
    update(info)
    return DropProposal(operation: .move)
  }

  func dropExited(info: DropInfo) { preview.range = nil }

  func performDrop(info: DropInfo) -> Bool {
    defer {
      preview.range = nil
      tasks.draggingTaskId = nil
    }
    guard let task, let range = times(at: info.location, for: task) else { return false }
    Task { @MainActor in
      do {
        try await tasks.schedule(task.id, range)
      } catch {
        announce(TasksData.failure("schedule \(task.title)", error))
      }
    }
    return true
  }

  private var task: TaskItem? {
    guard let id = tasks.draggingTaskId, let task = tasks.task(id: id), tasks.canSchedule(task) else { return nil }
    return task
  }

  private func update(_ info: DropInfo) {
    guard let task else {
      preview.range = nil
      return
    }
    let range = times(at: info.location, for: task)
    if preview.range != range { preview.range = range }
    preview.title = task.title
  }

  private func times(at point: CGPoint, for task: TaskItem) -> TaskSchedule? {
    guard !visible.isEmpty, column > 0, dayHeight > 0 else { return nil }
    let index = min(max(Int((point.x / column).rounded(.down)), visible.lowerBound), visible.upperBound - 1)
    let dayStart = days[index].ms
    let length = task.schedule.map { $0.endMs - $0.startMs } ?? Self.defaultLength
    let pointer = dayStart + Double(point.y / dayHeight) * msPerDay
    let snapped = dayStart + ((pointer - dayStart) / snapMs).rounded(.down) * snapMs
    let start = min(max(snapped, dayStart), dayStart + msPerDay - length)
    return TaskSchedule(startMs: start, endMs: start + length)
  }
}

/// The block a dropped task would become, dashed in the accent colour.
struct TaskDropGhost: View {
  let preview: TaskDropPreview
  let days: [Date]
  let column: CGFloat
  let dayHeight: CGFloat
  let navigation: CalendarNavigation

  var body: some View {
    ZStack(alignment: .topLeading) {
      if let range = preview.range,
        let index = days.firstIndex(where: { $0.ms <= range.startMs && range.startMs < $0.ms + msPerDay })
      {
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
          Text(preview.title).font(.sans(TextSize.xs, .medium)).lineLimit(1)
          Text(navigation.zone.format(Date(ms: range.startMs), timePattern(use24h: navigation.use24h)))
            .font(.sans(TextSize.xs))
            .foregroundStyle(Palette.mutedForeground)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .frame(
          width: max(column - eventLeftGutter - 4, 0),
          height: max(CGFloat((range.endMs - range.startMs) / msPerDay) * dayHeight - 2, 18),
          alignment: .topLeading
        )
        .foregroundStyle(Palette.foreground)
        .background(Palette.primary.opacity(0.12), in: shape)
        .overlay { shape.strokeBorder(Palette.primary.opacity(0.8), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3])) }
        .clipShape(shape)
        .offset(
          x: CGFloat(index) * column + eventLeftGutter + 2,
          y: CGFloat((range.startMs - days[index].ms) / msPerDay) * dayHeight + 1
        )
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .zIndex(1000)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
    .animation(.snappy(duration: 0.14), value: preview.range)
  }
}

extension View {
  /// Lets a task be dragged out onto the calendar's hours, when its list
  /// takes a time block.
  @ViewBuilder
  func taskDraggable(_ task: TaskItem, tasks: TasksData) -> some View {
    if tasks.canSchedule(task) {
      onDrag { tasks.dragItem(task) }
    } else {
      self
    }
  }
}
