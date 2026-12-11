import QaliDomain
import SwiftUI

/// The island's Tasks face: a quick-add line, then what is overdue, due
/// today and undated in the Inbox, or (Upcoming) the next seven days. Rows
/// tick off in place; a click opens the task in the island.
struct TasksPanel: View {
  let island: Island
  let data: CalendarData
  let navigation: CalendarNavigation

  @AppStorage("tasksPanelTab") private var tab = Tab.today
  @State private var text = ""
  @State private var adding = false
  @FocusState private var focused: Bool

  enum Tab: String, CaseIterable {
    case today, upcoming
    var label: String { self == .today ? "Today" : "Upcoming" }
  }

  private var tasks: TasksData { data.tasks }
  private var zone: WorkingZone { navigation.zone }
  private static let maxListHeight: CGFloat = 420

  var body: some View {
    let now = Date.now
    let parsed = TaskQuickAdd.parse(
      text, now: now, zone: zone, lists: tasks.writableLists.map(\.name), use24h: navigation.use24h
    )
    let sections = tasks.sections(now: now, zone: zone)
    VStack(alignment: .leading, spacing: 10) {
      header(now)
      QuickAddField(
        text: $text,
        tokens: parsed.tokens,
        busy: adding,
        focused: $focused,
        submit: { add(parsed) }
      )
      if tasks.unavailable {
        note("Tasks aren't available on this server yet.")
      } else if tasks.isLoading {
        ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.vertical, 12)
      } else {
        TaskScroll(maxHeight: Self.maxListHeight) {
          switch tab {
          case .today: today(sections)
          case .upcoming: upcoming(sections)
          }
        }
      }
    }
    .foregroundStyle(Palette.foreground)
    .task {
      // Typing starts at once, as in search (see SearchPanel).
      for delay in [50, 150, 300] {
        try? await Task.sleep(for: .milliseconds(delay))
        guard !Task.isCancelled, !focused else { return }
        focused = true
      }
    }
    #if DEBUG
      // `-QaliQuickAdd "<text>"` types into the quick-add line.
      .task {
        guard let typed = UserDefaults.standard.string(forKey: "QaliQuickAdd") else { return }
        try? await Task.sleep(for: .milliseconds(600))
        text = typed
      }
    #endif
  }

  // MARK: Header

  private func header(_ now: Date) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Text("Tasks")
        .font(.display(TextSize.xl2))
      Text(zone.format(now, "EEE d MMM"))
        .font(.sans(TextSize.xs))
        .foregroundStyle(Palette.mutedForeground)
      Spacer(minLength: 8)
      TabSwitch(tab: $tab)
        .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
      IslandCloseButton(action: island.close)
        .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
    }
  }

  // MARK: Sections

  @ViewBuilder private func today(_ sections: TasksData.Sections) -> some View {
    if sections.overdue.isEmpty, sections.today.isEmpty, sections.undated.isEmpty {
      note("Nothing due today. Add a task above, or look at what's upcoming.")
    }
    if !sections.overdue.isEmpty {
      SectionTitle(text: "Overdue", count: sections.overdue.count { !$0.isDone }, tint: Palette.event(.event1))
      rows(sections.overdue, overdue: true)
    }
    if !sections.today.isEmpty {
      SectionTitle(text: "Today", count: sections.today.count { !$0.isDone })
      rows(sections.today)
    }
    if !sections.undated.isEmpty {
      SectionTitle(text: "No date · Inbox", count: sections.undated.count { !$0.isDone })
      rows(sections.undated)
    }
  }

  @ViewBuilder private func upcoming(_ sections: TasksData.Sections) -> some View {
    if sections.upcoming.isEmpty {
      note("Nothing due in the next seven days.")
    }
    ForEach(sections.upcoming) { section in
      let name = taskDueLabel(
        dueMs: section.day.ms, allDay: false, now: .now, zone: zone, use24h: navigation.use24h, withTime: false
      )
      SectionTitle(text: name == "Tomorrow" ? name : "\(name) · \(zone.format(section.day, "d MMM"))", count: nil)
      rows(section.tasks, showDay: false)
    }
  }

  private func rows(_ items: [TaskItem], overdue: Bool = false, showDay: Bool = false) -> some View {
    ForEach(items) { task in
      TaskRow(
        task: task,
        list: tasks.list(id: task.listId),
        detail: detail(task, overdue: overdue),
        detailTint: overdue && !task.isDone ? Palette.event(.event1) : nil,
        toggle: { tasks.setDone(task, !task.isDone, zone: zone, use24h: navigation.use24h) },
        open: { island.open(.task(task.id)) }
      )
      .taskDraggable(task, tasks: tasks)
    }
  }

  /// What sits at a row's end: an overdue task's day, a timed task's time,
  /// else its list.
  private func detail(_ task: TaskItem, overdue: Bool) -> String {
    if let dueMs = task.dueMs {
      if overdue {
        return taskDueLabel(dueMs: dueMs, allDay: true, now: .now, zone: zone, use24h: navigation.use24h, withTime: false)
      }
      if !task.isAllDay { return zone.format(Date(ms: dueMs), timePattern(use24h: navigation.use24h)) }
    }
    // Undated Inbox rows sit under their own heading.
    guard let list = tasks.list(id: task.listId), !list.isInbox else { return "" }
    return list.name
  }

  private func note(_ text: String) -> some View {
    Text(text)
      .font(.sans(TextSize.sm))
      .foregroundStyle(Palette.mutedForeground)
      .padding(.horizontal, 4)
      .padding(.vertical, 6)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: Adding

  private func add(_ parsed: QuickAddResult) {
    guard !parsed.title.isEmpty, !adding else { return }
    adding = true
    Task {
      defer { adding = false }
      do {
        try await tasks.create(parsed, listId: nil, zone: zone)
        text = ""
        // A task due on a later day is in Upcoming: say where it went.
        if let dueMs = parsed.dueMs, tab == .today,
          daysBetween(zone.startOfDay(.now), taskDueDay(dueMs: dueMs, allDay: parsed.dueAllDay, zone: zone), zone: zone) > 0
        {
          data.announce("Added to Upcoming.")
        }
      } catch {
        data.announce(TasksData.failure("add the task", error))
      }
    }
  }
}

// MARK: - Pieces

/// The quick-add line: what it read from the words shows as chips under it.
struct QuickAddField: View {
  @Binding var text: String
  let tokens: [QuickAddResult.Token]
  var placeholder = "Add a task: “call Sam fri 3pm #work !”"
  var busy = false
  var focused: FocusState<Bool>.Binding
  let submit: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Group {
          if busy {
            ProgressView().controlSize(.mini)
          } else {
            Image(systemName: "plus")
              .font(.system(size: 13, weight: .semibold))
          }
        }
        .frame(width: 16)
        .foregroundStyle(Palette.mutedForeground)
        TextField(placeholder, text: $text)
          .textFieldStyle(.plain)
          .font(.sans(TextSize.sm))
          .focused(focused)
          .onSubmit(submit)
      }
      .padding(.horizontal, 10)
      .frame(height: 34)
      .background(Palette.foreground.opacity(0.06), in: .rect(cornerRadius: 10, style: .continuous))
      .overlay {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .strokeBorder(Palette.foreground.opacity(focused.wrappedValue ? 0.14 : 0.06))
      }

      if !tokens.isEmpty {
        ChipFlow(spacing: 5) {
          ForEach(Array(tokens.enumerated()), id: \.offset) { _, token in
            Text(token.label)
              .font(.sans(TextSize.xs, .medium))
              .lineLimit(1)
              .fixedSize()
              .padding(.horizontal, 8)
              .frame(height: 20)
              .background(Palette.foreground.opacity(0.1), in: .capsule)
          }
        }
        .padding(.leading, 34)
        .transition(.opacity.combined(with: .offset(y: -3)))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Reads as " + tokens.map(\.label).joined(separator: ", "))
      }
    }
    .animation(.easeOut(duration: 0.15), value: tokens.isEmpty)
  }
}

/// Chips left to right, wrapping onto a new line when the row is full.
private struct ChipFlow: Layout {
  var spacing: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let rows = arrange(subviews, width: proposal.width ?? .infinity)
    let height = rows.last.map { $0.y + $0.height } ?? 0
    return CGSize(width: proposal.width ?? rows.map(\.width).max() ?? 0, height: height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for row in arrange(subviews, width: bounds.width) {
      var x = bounds.minX
      for index in row.items {
        let size = subviews[index].sizeThatFits(.unspecified)
        subviews[index].place(at: CGPoint(x: x, y: bounds.minY + row.y), proposal: ProposedViewSize(size))
        x += size.width + spacing
      }
    }
  }

  private struct Row {
    var items: [Int] = []
    var y: CGFloat
    var width: CGFloat = 0
    var height: CGFloat = 0
  }

  private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
    var rows: [Row] = []
    var row = Row(y: 0)
    for index in subviews.indices {
      let size = subviews[index].sizeThatFits(.unspecified)
      let needed = row.items.isEmpty ? size.width : row.width + spacing + size.width
      if !row.items.isEmpty, needed > width {
        rows.append(row)
        row = Row(y: row.y + row.height + spacing)
      }
      row.width = row.items.isEmpty ? size.width : row.width + spacing + size.width
      row.height = max(row.height, size.height)
      row.items.append(index)
    }
    if !row.items.isEmpty { rows.append(row) }
    return rows
  }
}

/// Today / Upcoming, a small sliding segment.
private struct TabSwitch: View {
  @Binding var tab: TasksPanel.Tab
  @Namespace private var thumb

  var body: some View {
    HStack(spacing: 0) {
      ForEach(TasksPanel.Tab.allCases, id: \.self) { item in
        Button {
          withAnimation(.snappy(duration: 0.2)) { tab = item }
        } label: {
          Text(item.label)
            .font(.sans(TextSize.xs, .medium))
            .foregroundStyle(tab == item ? Palette.foreground : Palette.mutedForeground)
            .padding(.horizontal, 9)
            .frame(height: 22)
            .background {
              if tab == item {
                Capsule().fill(Palette.foreground.opacity(0.12)).matchedGeometryEffect(id: "thumb", in: thumb)
              }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(tab == item ? .isSelected : [])
      }
    }
    .padding(2)
    .background(Palette.foreground.opacity(0.05), in: .capsule)
  }
}

/// A section's small heading: "TODAY · 3".
private struct SectionTitle: View {
  let text: String
  let count: Int?
  var tint: Color = Palette.mutedForeground

  var body: some View {
    HStack(spacing: 4) {
      Text(text.uppercased())
      if let count, count > 0 { Text("· \(count)") }
    }
    .font(.sans(10.5, .medium))
    .kerning(0.5)
    .foregroundStyle(tint)
    .padding(.horizontal, 8)
    .padding(.top, 10)
    .padding(.bottom, 2)
    .accessibilityAddTraits(.isHeader)
  }
}

/// A list of rows that grows the card until `maxHeight`, then scrolls.
struct TaskScroll<Content: View>: View {
  let maxHeight: CGFloat
  @ViewBuilder var content: Content
  @State private var height: CGFloat = 0

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) { content }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
    }
    .scrollIndicators(.automatic)
    .frame(height: min(height, maxHeight))
    .padding(.horizontal, -8)
  }
}

/// One task: its tick, its title and a short detail. The tick completes it;
/// anywhere else opens it.
struct TaskRow: View {
  let task: TaskItem
  let list: TaskList?
  let detail: String
  var detailTint: Color?
  let toggle: () -> Void
  let open: () -> Void

  @State private var hovering = false

  var body: some View {
    HStack(spacing: 10) {
      TaskTick(done: task.isDone, tint: Palette.event(list?.colorKey ?? .neutral), action: toggle)
      Button(action: open) {
        HStack(spacing: 8) {
          Text(task.title)
            .font(.sans(TextSize.sm))
            .strikethrough(task.isDone, color: Palette.mutedForeground)
            .foregroundStyle(task.isDone ? Palette.mutedForeground : Palette.foreground)
            .lineLimit(1)
          Spacer(minLength: 4)
          if task.priority >= 3, !task.isDone {
            Image(systemName: "flag.fill")
              .font(.system(size: 10))
              .foregroundStyle(Palette.event(.event2))
              .accessibilityLabel("High priority")
          }
          if task.recurrence != nil {
            Image(systemName: "repeat")
              .font(.system(size: 10, weight: .semibold))
              .foregroundStyle(Palette.mutedForeground)
              .accessibilityLabel("Repeats")
          }
          if let count = task.subtaskCount, count > 0 {
            Text("\(Int(task.subtaskDoneCount ?? 0))/\(Int(count))")
              .font(.sans(TextSize.xs))
              .foregroundStyle(Palette.mutedForeground)
              .accessibilityLabel("\(Int(task.subtaskDoneCount ?? 0)) of \(Int(count)) subtasks done")
          }
          Text(detail)
            .font(.sans(TextSize.xs))
            .foregroundStyle(detailTint ?? Palette.mutedForeground)
            .lineLimit(1)
        }
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .help("Open “\(task.title)”")
    }
    .padding(.horizontal, 10)
    .frame(height: 34)
    .background(Palette.foreground.opacity(hovering ? 0.07 : 0), in: .rect(cornerRadius: 10, style: .continuous))
    .padding(.horizontal, 8)
    .onHover { hovering = $0 }
    .animation(.easeOut(duration: 0.12), value: hovering)
    .animation(.easeOut(duration: 0.18), value: task.isDone)
  }
}

/// A task's round tick in its list's colour: a ring while open, filled with
/// a check once done. Hovering an open one previews the check.
struct TaskTick: View {
  let done: Bool
  let tint: Color
  var size: CGFloat = 16
  var disabled = false
  /// Room around the ring that still takes the click.
  var inset: CGFloat = 4
  let action: () -> Void

  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      ZStack {
        Circle()
          .strokeBorder(tint, lineWidth: 1.5)
          .background(Circle().fill(done ? tint : tint.opacity(hovering ? 0.18 : 0)))
        if done || hovering {
          Image(systemName: "checkmark")
            .font(.system(size: size * 0.5, weight: .bold))
            .foregroundStyle(done ? Palette.background : tint)
        }
      }
      .frame(width: size, height: size)
      .padding(inset)
      .contentShape(.circle)
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .onHover { hovering = $0 && !disabled }
    .accessibilityLabel(done ? "Mark as not done" : "Mark as done")
    .help(done ? "Mark as not done" : "Mark as done")
  }
}
