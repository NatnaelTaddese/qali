import AppKit
import QaliDomain
import SwiftUI

/// One task in the island, laid out like an event: its tick and title, then
/// a row per field (list, due date, repeat, priority, tags), its subtasks
/// and notes, and a footer that says where it syncs and deletes it. Every
/// field edits in place; what the task's list can't hold is not offered.
struct TaskDetailPanel: View {
  let taskId: String
  let island: Island
  let data: CalendarData
  let navigation: CalendarNavigation

  @State private var detail: LiveQuery<TaskDetail?>
  @State private var title = ""
  @State private var notes = ""
  @State private var newSubtask = ""
  @State private var addingSubtask = false
  /// The list field's "New List…" popover is open.
  @State private var makingList = false
  @FocusState private var focus: Field?

  fileprivate enum Field { case title, notes, subtask }

  init(taskId: String, island: Island, data: CalendarData, navigation: CalendarNavigation) {
    self.taskId = taskId
    self.island = island
    self.data = data
    self.navigation = navigation
    #if DEBUG
      let live = data.tasks.fixture == nil
    #else
      let live = true
    #endif
    _detail = State(initialValue: LiveQuery(data.client, ConvexAPI.getTask, args: live ? ["taskId": taskId] : nil))
  }

  private var tasks: TasksData { data.tasks }
  private var zone: WorkingZone { navigation.zone }

  /// The task with its subtasks, ticks in flight applied.
  private var current: TaskDetail? {
    #if DEBUG
      if let fixture = tasks.fixture { return fixture.detail(taskId) }
    #endif
    guard var value = detail.value ?? nil else { return nil }
    if let row = tasks.task(id: taskId) { value.task.status = row.status }
    return value
  }

  var body: some View {
    Group {
      if let current, let list = tasks.list(id: current.task.listId) {
        content(current, list: list)
      } else if detail.isLoading || (detail.value == nil && detail.error == nil) {
        ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 80)
      } else {
        VStack(alignment: .leading, spacing: 10) {
          HStack {
            TasksBackButton { island.open(.tasks) }
            Spacer()
            IslandCloseButton(action: island.close)
          }
          Text("This task has been deleted or moved.")
            .font(.sans(TextSize.sm))
            .foregroundStyle(Palette.mutedForeground)
        }
      }
    }
    .foregroundStyle(Palette.foreground)
    .onChange(of: current?.task.title, initial: true) { _, value in
      if focus != .title { title = value ?? "" }
    }
    .onChange(of: current?.task.notes, initial: true) { _, value in
      if focus != .notes { notes = plainNotes(value) }
    }
    // Leaving a field saves it.
    .onChange(of: focus) { previous, _ in
      if previous == .title { saveTitle() }
      if previous == .notes { saveNotes() }
    }
    .onDisappear {
      saveTitle()
      saveNotes()
    }
  }

  // MARK: Layout

  private func content(_ current: TaskDetail, list: TaskList) -> some View {
    let task = current.task
    let caps = list.capabilities
    let editable = list.writable
    let tint = Palette.event(list.colorKey)
    let dated = task.parentTaskId == nil || caps.subtasks == "native"
    return VStack(alignment: .leading, spacing: 10) {
      // On the fields' grid: the back chevron and the tick in the icon
      // column, "Tasks" (or the parent task) and the title in the values'.
      HStack(alignment: .top, spacing: 8) {
        VStack(alignment: .leading, spacing: 2) {
          TasksBackButton(label: current.parentTitle ?? "Tasks") {
            if let parent = task.parentTaskId { island.open(.task(parent)) } else { island.open(.tasks) }
          }
          HStack(alignment: .top, spacing: FieldRow<EmptyView>.gap) {
            TaskTick(done: task.isDone, tint: tint, size: 20) {
              tasks.setDone(task, !task.isDone, zone: zone, use24h: navigation.use24h)
            }
            // The ring's centre on the title's first line.
            .padding(.top, -4)
            .frame(width: FieldRow<EmptyView>.iconWidth)
            TextField("Title", text: $title, axis: .vertical)
              .textFieldStyle(.plain)
              .font(.sans(TextSize.base, .semibold))
              .strikethrough(task.isDone, color: Palette.mutedForeground)
              .lineLimit(1...3)
              .focused($focus, equals: .title)
              .onSubmit { focus = nil }
              .disabled(!editable)
          }
        }
        Spacer(minLength: 0)
        IslandCloseButton(action: island.close)
      }

      // Things that belong together share a row: where the task lives and
      // how much it matters; then its date, time and repeat.
      VStack(alignment: .leading, spacing: 4) {
        if task.parentTaskId == nil || caps.priority {
          HStack(spacing: 18) {
            if task.parentTaskId == nil {
              FieldRow(dot: tint) { listMenu(task, list: list, editable: editable) }
                .fixedSize()
            }
            if caps.priority {
              let flag = task.priority > 0 ? "flag.fill" : "flag"
              if task.parentTaskId == nil {
                SideField(symbol: flag, tint: priorityTint(task.priority)) { priorityMenu(task, editable: editable) }
              } else {
                // First in its row (a subtask has no list): on the grid.
                FieldRow(symbol: flag, tint: priorityTint(task.priority)) { priorityMenu(task, editable: editable) }
              }
            }
          }
        }
        if dated {
          HStack(spacing: 18) {
            FieldRow(symbol: "calendar") {
              TaskDueRow(task: task, allowsTime: caps.dueTime, editable: editable, zone: zone, navigation: navigation) {
                tasks.update(task.id, TaskEdit(due: .some($0)), zone: zone)
              }
            }
            .fixedSize()
            if caps.recurrence {
              SideField(symbol: "repeat") { repeatMenu(task, editable: editable) }
            }
          }
        }
        if caps.tags, !task.tags.isEmpty {
          FieldRow(symbol: "number") { tagRow(task, editable: editable) }
        }
      }
      .foregroundStyle(Palette.mutedForeground)

      if task.parentTaskId == nil, caps.hasSubtasks {
        subtasks(current, tint: tint, editable: editable)
      }

      if dated {
        NotesWell(text: $notes, editable: editable, focus: $focus, field: .notes)
      }

      TaskFooter(task: task, list: list, island: island, tasks: tasks)
    }
  }

  // MARK: Fields


  private func listMenu(_ task: TaskItem, list: TaskList, editable: Bool) -> some View {
    Menu {
      ForEach(tasks.writableLists) { option in
        Button {
          tasks.update(task.id, TaskEdit(listId: option.id), zone: zone)
        } label: {
          Text(option.providerName.map { "\(option.name) · \($0)" } ?? option.name)
        }
        .disabled(option.id == list.id)
      }
      Divider()
      Button("New List…") { makingList = true }
    } label: {
      HStack(spacing: 6) {
        Text(list.name).foregroundStyle(Palette.foreground)
        if let provider = list.providerName {
          HStack(spacing: 4) {
            if let id = list.provider, TaskAppMark.logo(id) != nil {
              TaskAppMark(provider: id, size: 10)
            }
            Text(provider)
          }
          .font(.sans(10, .medium))
          .padding(.horizontal, 6)
          .frame(height: 16)
          .background(Palette.foreground.opacity(0.08), in: .capsule)
        }
        if !list.writable {
          Image(systemName: "lock").font(.system(size: 10, weight: .semibold)).help("Read-only: you can tick it off")
        }
      }
    }
    .fieldMenu(editable: editable)
    #if DEBUG
      // `-QaliTaskNewList YES` opens the New List popover.
      .task {
        guard UserDefaults.standard.bool(forKey: "QaliTaskNewList") else { return }
        try? await Task.sleep(for: .seconds(1))
        makingList = true
      }
    #endif
    .popover(isPresented: $makingList, arrowEdge: .top) {
      NewListPopover(color: tasks.nextListColor()) { name, color in
        let id = try await tasks.createList(name: name, color: color)
        tasks.update(task.id, TaskEdit(listId: id), zone: zone)
        makingList = false
      } cancel: {
        makingList = false
      }
    }
  }

  private func repeatMenu(_ task: TaskItem, editable: Bool) -> some View {
    let anchor = task.dueMs.map { Date(ms: task.isAllDay ? fromUtcMidnight($0, zone: zone) : $0) } ?? .now
    let weekday = Recurrence.Weekday.allCases.first {
      $0.calendarWeekday == zone.calendar.component(.weekday, from: anchor)
    }
    let summary = task.recurrence.flatMap { RecurrenceSummary.summarize($0, zone: zone) }
    func set(_ rule: Recurrence?) {
      var edit = TaskEdit(recurrence: .some(rule?.rrule(zone: zone)))
      // A repeat hangs on a date: give it today's when it has none.
      if rule != nil, task.dueMs == nil {
        edit.due = .some(TaskDue(ms: utcMidnight(of: .now, zone: zone), allDay: true))
      }
      tasks.update(task.id, edit, zone: zone)
    }
    return Menu {
      Button("Every day") { set(.daily()) }
      Button("Every weekday") { set(.everyWeekday()) }
      if let weekday { Button("Every week on \(weekday.short)") { set(.weekly(on: weekday)) } }
      Button("Every month") { set(.monthly()) }
      Button("Every year") { set(.yearly()) }
      if task.recurrence != nil {
        Divider()
        Button("Doesn't repeat", role: .destructive) { set(nil) }
      }
    } label: {
      Text(task.recurrence == nil ? "No repeat" : summary ?? "Repeats")
        .foregroundStyle(task.recurrence == nil ? Palette.mutedForeground : Palette.foreground)
    }
    .fieldMenu(editable: editable)
  }

  private func priorityMenu(_ task: TaskItem, editable: Bool) -> some View {
    let names = ["No priority", "Low priority", "Medium priority", "High priority"]
    let level = max(0, min(3, Int(task.priority)))
    return Menu {
      ForEach((0...3).reversed(), id: \.self) { value in
        Button(names[value]) { tasks.update(task.id, TaskEdit(priority: value), zone: zone) }
          .disabled(value == level)
      }
    } label: {
      Text(names[level]).foregroundStyle(level == 0 ? Palette.mutedForeground : Palette.foreground)
    }
    .fieldMenu(editable: editable)
  }

  private func priorityTint(_ priority: Double) -> Color? {
    switch Int(priority) {
    case 3: Palette.event(.event2)
    case 2: Palette.event(.event3)
    case 1: Palette.event(.event6)
    default: nil
    }
  }

  private func tagRow(_ task: TaskItem, editable: Bool) -> some View {
    HStack(spacing: 5) {
      ForEach(task.tags, id: \.self) { tag in
        HStack(spacing: 3) {
          Text(tag)
          if editable {
            Button {
              tasks.update(task.id, TaskEdit(tags: task.tags.filter { $0 != tag }), zone: zone)
            } label: {
              Image(systemName: "xmark").font(.system(size: 8, weight: .bold))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove tag \(tag)")
          }
        }
        .font(.sans(TextSize.xs, .medium))
        .foregroundStyle(Palette.foreground)
        .padding(.horizontal, 8)
        .frame(height: 20)
        .background(Palette.foreground.opacity(0.08), in: .capsule)
      }
    }
  }

  // MARK: Subtasks

  private func subtasks(_ current: TaskDetail, tint: Color, editable: Bool) -> some View {
    let done = current.subtasks.count(where: \.isDone)
    return VStack(alignment: .leading, spacing: 0) {
      Text(current.subtasks.isEmpty ? "SUBTASKS" : "SUBTASKS · \(done) OF \(current.subtasks.count)")
        .font(.sans(10.5, .medium))
        .kerning(0.5)
        .foregroundStyle(Palette.mutedForeground)
        .padding(.bottom, 2)
      ForEach(current.subtasks) { sub in
        HStack(spacing: FieldRow<EmptyView>.gap) {
          // In the list's colour, as the task's own tick is.
          TaskTick(done: sub.isDone, tint: tint, size: 14) {
            tasks.setDone(sub, !sub.isDone, zone: zone, use24h: navigation.use24h)
          }
          .frame(width: FieldRow<EmptyView>.iconWidth)
          Button {
            island.open(.task(sub.id))
          } label: {
            Text(sub.title)
              .font(.sans(TextSize.sm))
              .strikethrough(sub.isDone, color: Palette.mutedForeground)
              .foregroundStyle(sub.isDone ? Palette.mutedForeground : Palette.foreground)
              .lineLimit(1)
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
        }
        .frame(height: 24)
      }
      if editable {
        HStack(spacing: FieldRow<EmptyView>.gap) {
          Image(systemName: addingSubtask ? "hourglass" : "plus")
            .font(.system(size: 10, weight: .semibold))
            .frame(width: FieldRow<EmptyView>.iconWidth)
            .foregroundStyle(Palette.mutedForeground)
          TextField("Add subtask", text: $newSubtask)
            .textFieldStyle(.plain)
            .font(.sans(TextSize.sm))
            .focused($focus, equals: .subtask)
            .onSubmit { addSubtask(to: current.task) }
        }
        .frame(height: 24)
      }
    }
  }

  private func addSubtask(to parent: TaskItem) {
    let title = newSubtask.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, !addingSubtask else { return }
    addingSubtask = true
    Task {
      defer { addingSubtask = false }
      do {
        try await tasks.create(QuickAddResult(title: title), listId: nil, parentId: parent.id, zone: zone)
        newSubtask = ""
        focus = .subtask
      } catch {
        data.announce(TasksData.failure("add the subtask", error))
      }
    }
  }

  // MARK: Saving text

  private func saveTitle() {
    guard let task = current?.task else { return }
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
      title = task.title
    } else if trimmed != task.title {
      tasks.update(task.id, TaskEdit(title: trimmed), zone: zone)
    }
  }

  private func saveNotes() {
    guard let current, let list = tasks.list(id: current.task.listId) else { return }
    let trimmed = notes.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed != plainNotes(current.task.notes) else { return }
    let stored: String? =
      trimmed.isEmpty
      ? nil
      : list.capabilities.richNotes ? DescriptionHTML.html(from: NSAttributedString(string: trimmed)) : trimmed
    tasks.update(current.task.id, TaskEdit(notes: .some(stored)), zone: zone)
  }

  /// Notes as editable text: a Qali list keeps them as basic HTML.
  private func plainNotes(_ value: String?) -> String {
    guard let value, !value.isEmpty else { return "" }
    guard value.contains("<") else { return value }
    return DescriptionHTML.attributed(from: value).string.trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

// MARK: - Pieces

/// An icon and the field it labels. Everything in the panel sits on its
/// grid: icons (ticks, the back chevron) centred in a column `iconWidth`
/// wide, values `gap` after it.
private struct FieldRow<Content: View>: View {
  static var iconWidth: CGFloat { 16 }
  static var gap: CGFloat { 10 }

  var symbol: String?
  var tint: Color?
  /// The list's colour as a dot, in place of an icon.
  var dot: Color?
  @ViewBuilder var content: Content

  init(symbol: String, tint: Color? = nil, @ViewBuilder content: () -> Content) {
    self.symbol = symbol
    self.tint = tint
    self.content = content()
  }

  init(dot: Color, @ViewBuilder content: () -> Content) {
    self.dot = dot
    self.content = content()
  }

  var body: some View {
    HStack(spacing: Self.gap) {
      Group {
        if let dot {
          Circle().fill(dot).frame(width: 9, height: 9)
        } else if let symbol {
          Image(systemName: symbol)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(tint ?? Palette.mutedForeground)
        }
      }
      .frame(width: Self.iconWidth)
      content
        .font(.sans(TextSize.sm))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    // One height for every field, chips or not, so they're evenly spaced.
    .frame(minHeight: 24)
  }
}

/// A field in the right-hand column: a smaller icon beside its value.
private struct SideField<Content: View>: View {
  let symbol: String
  var tint: Color?
  @ViewBuilder var content: Content

  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: symbol)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(tint ?? Palette.mutedForeground)
        .frame(width: 14)
      content
        .font(.sans(TextSize.sm))
        .lineLimit(1)
    }
    .frame(minHeight: 24)
  }
}

extension View {
  /// A field's value as a borderless menu, inert on a read-only list.
  fileprivate func fieldMenu(editable: Bool) -> some View {
    self
      .menuStyle(.button)
      .buttonStyle(.plain)
      .menuIndicator(.hidden)
      .fixedSize()
      .disabled(!editable)
  }
}

/// "‹ Tasks" above the title (or the parent task's name, for a subtask):
/// the chevron in the icon column, the name in the values'.
private struct TasksBackButton: View {
  var label = "Tasks"
  let action: () -> Void
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: FieldRow<EmptyView>.gap) {
        Image(systemName: "chevron.left")
          .font(.system(size: 10, weight: .bold))
          .frame(width: FieldRow<EmptyView>.iconWidth)
        Text(label)
          .font(.sans(TextSize.xs, .medium))
          .lineLimit(1)
      }
      .foregroundStyle(hovering ? Palette.foreground : Palette.mutedForeground)
      .frame(height: 20)
      // A hover fill a little wider than the grid, which it mustn't move.
      .padding(.leading, 2)
      .padding(.trailing, 8)
      .background(Capsule().fill(Palette.foreground.opacity(hovering ? 0.08 : 0)))
      .padding(.leading, -2)
      .contentShape(.capsule)
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .animation(.easeOut(duration: 0.12), value: hovering)
    .accessibilityLabel("Back to \(label)")
    .help("Back to \(label)")
  }
}

/// A task's due date with the event form's pickers: the day as a chip that
/// opens the month grid, and (where the list keeps times) the time as a
/// pill that opens the wheels, or "Add time". Taking the date or the time
/// away is at the foot of its picker.
private struct TaskDueRow: View {
  let task: TaskItem
  let allowsTime: Bool
  let editable: Bool
  let zone: WorkingZone
  let navigation: CalendarNavigation
  let set: (TaskDue?) -> Void

  @State private var pickingDay = false
  @State private var pickingTime = false
  /// The time on the wheels, saved once they close: one save, not one per
  /// notch they turn.
  @State private var wheelMs: Double?

  private var timed: Bool { task.dueMs != nil && !task.isAllDay }
  /// The due moment, or an all-day task's day at its local midnight.
  private var date: Date? {
    task.dueMs.map { Date(ms: task.isAllDay ? fromUtcMidnight($0, zone: zone) : $0) }
  }

  var body: some View {
    let date = date
    HStack(spacing: 6) {
      PickerChip(text: dayText, open: pickingDay, tint: dayTint) { pickingDay.toggle() }
        .popover(isPresented: $pickingDay, arrowEdge: .top) {
          VStack(alignment: .leading, spacing: 0) {
            DayPicker(selected: date ?? .now, zone: zone, weekStartsOn: navigation.weekStartsOn) { day in
              pickDay(day)
              pickingDay = false
            }
            if task.dueMs != nil {
              PickerFoot(label: "No date") {
                pickingDay = false
                set(nil)
              }
            }
          }
        }
        .accessibilityLabel(date.map { "Due \(zone.format($0, "EEEE, MMMM d, yyyy"))" } ?? "Add a due date")

      if let date, allowsTime || timed {
        let shown = wheelMs ?? (timed ? task.dueMs : nil)
        PickerChip(
          text: shown.map { zone.format(Date(ms: $0), timePattern(use24h: navigation.use24h)) } ?? "Add time",
          open: pickingTime,
          filled: shown != nil,
          tint: shown == nil ? Palette.mutedForeground : nil
        ) {
          if !pickingTime, wheelMs == nil, !timed { wheelMs = defaultTime(on: date) }
          pickingTime.toggle()
        }
        .popover(isPresented: $pickingTime, arrowEdge: .top) {
          VStack(alignment: .leading, spacing: 0) {
            TimeWheels(ms: wheelMs ?? task.dueMs ?? date.ms, zone: zone, use24h: navigation.use24h) { wheelMs = $0 }
            if timed {
              PickerFoot(label: "No time") {
                wheelMs = nil
                pickingTime = false
                set(TaskDue(ms: utcMidnight(of: date, zone: zone), allDay: true))
              }
            }
          }
        }
        .onChange(of: pickingTime) { _, open in
          guard !open, let ms = wheelMs else { return }
          wheelMs = nil
          if !timed || ms != task.dueMs { set(TaskDue(ms: ms, allDay: false)) }
        }
        .accessibilityLabel(shown.map { "Due at \(zone.format(Date(ms: $0), timePattern(use24h: navigation.use24h)))" } ?? "Add a time")
        .transition(.opacity)
      }
    }
    // The chips' text lines up with the other fields'; their fills reach
    // into the gap by the icon.
    .padding(.leading, -10)
    .disabled(!editable)
    #if DEBUG
      // `-QaliTaskPicker day|time` opens the due row's picker after launch.
      .task {
        guard let which = UserDefaults.standard.string(forKey: "QaliTaskPicker") else { return }
        try? await Task.sleep(for: .seconds(1))
        if which == "day" {
          pickingDay = true
        } else if let date {
          if !timed { wheelMs = defaultTime(on: date) }
          pickingTime = true
        }
      }
    #endif
  }

  private var dayText: String {
    guard let dueMs = task.dueMs else { return "Add date" }
    return taskDueLabel(
      dueMs: dueMs, allDay: task.isAllDay, now: .now, zone: zone, use24h: navigation.use24h, withTime: false
    )
  }

  private var dayTint: Color? {
    guard let dueMs = task.dueMs else { return Palette.mutedForeground }
    let overdue = taskDueDay(dueMs: dueMs, allDay: task.isAllDay, zone: zone) < zone.startOfDay(.now)
    return overdue && !task.isDone ? Palette.event(.event1) : nil
  }

  /// The task on the picked day: a timed one keeps its time of day.
  private func pickDay(_ day: Date) {
    if timed, let dueMs = task.dueMs {
      let time = zone.calendar.dateComponents([.hour, .minute], from: Date(ms: dueMs))
      if let next = zone.calendar.date(bySettingHour: time.hour ?? 0, minute: time.minute ?? 0, second: 0, of: day) {
        set(TaskDue(ms: next.ms, allDay: false))
      }
    } else {
      set(TaskDue(ms: utcMidnight(of: day, zone: zone), allDay: true))
    }
  }

  /// Where "Add time" starts the wheels: 9 am, or the next hour on a today
  /// already past it.
  private func defaultTime(on day: Date) -> Double {
    let calendar = zone.calendar
    var hour = 9
    if zone.isSameDay(day, .now) {
      hour = min(max(hour, calendar.component(.hour, from: .now) + 1), 23)
    }
    return (calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day).ms
  }
}

/// A new list for the task, made in qali: a name and a colour, then Add
/// moves the task into it.
private struct NewListPopover: View {
  @State var color: String
  let create: (String, String) async throws -> Void
  let cancel: () -> Void

  @State private var name = ""
  @State private var busy = false
  @State private var failure: String?
  @FocusState private var focused: Bool

  private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("New list")
        .font(.sans(TextSize.sm, .semibold))
      HStack(spacing: 8) {
        Circle()
          .fill(Palette.event(TaskList.colorKey(color)))
          .frame(width: 10, height: 10)
        TextField("Name", text: $name)
          .textFieldStyle(.roundedBorder)
          .focused($focused)
          .onSubmit(submit)
          .disabled(busy)
      }
      ListColorSwatches(selected: color) { color = $0 }
      if let failure {
        Text(failure)
          .font(.sans(TextSize.xs))
          .foregroundStyle(Palette.destructive)
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack {
        Spacer()
        Button("Cancel", action: cancel)
        Button(busy ? "Adding…" : "Add", action: submit)
          .keyboardShortcut(.defaultAction)
          .disabled(trimmed.isEmpty || busy)
      }
    }
    .padding(14)
    .frame(width: 264)
    .onAppear { focused = true }
  }

  private func submit() {
    guard !trimmed.isEmpty, !busy else { return }
    busy = true
    failure = nil
    let name = String(trimmed.prefix(TaskList.maxNameLength))
    Task {
      do {
        try await create(name, color)
      } catch {
        failure = TasksData.failure("make the list", error)
        busy = false
      }
    }
  }
}

/// The quiet action under a picker that takes its value away.
private struct PickerFoot: View {
  let label: String
  let action: () -> Void
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      Text(label)
        .font(.sans(TextSize.sm, .medium))
        .foregroundStyle(hovering ? Palette.foreground : Palette.mutedForeground)
        .padding(.horizontal, 10)
        .frame(height: 26)
        .background(Palette.foreground.opacity(hovering ? 0.08 : 0), in: .capsule)
        .contentShape(.capsule)
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .padding(.horizontal, 8)
    .padding(.bottom, 10)
  }
}

/// The task's notes in a soft well, set apart by its fill rather than a
/// rule; it deepens while you write in it.
private struct NotesWell: View {
  @Binding var text: String
  let editable: Bool
  var focus: FocusState<TaskDetailPanel.Field?>.Binding
  let field: TaskDetailPanel.Field
  @State private var hovering = false

  private var writing: Bool { focus.wrappedValue == field }

  var body: some View {
    HStack(alignment: .top, spacing: FieldRow<EmptyView>.gap) {
      Image(systemName: "text.alignleft")
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(Palette.mutedForeground)
        .frame(width: FieldRow<EmptyView>.iconWidth, height: 18)
      TextField(editable ? "Add notes" : "No notes", text: $text, axis: .vertical)
        .textFieldStyle(.plain)
        .font(.sans(TextSize.sm))
        .lineLimit(1...8)
        .focused(focus, equals: field)
        .disabled(!editable)
    }
      // The fill reaches 8pt past the grid on each side, as a row's hover
      // fill does in the list, so the icon and text stay in their columns.
      .padding(.horizontal, 8)
      .padding(.vertical, 8)
      .background(
        Palette.foreground.opacity(writing ? 0.075 : hovering && editable ? 0.06 : 0.04),
        in: .rect(cornerRadius: 10, style: .continuous)
      )
      .contentShape(.rect)
      .onTapGesture { if editable { focus.wrappedValue = field } }
      .onHover { hovering = $0 }
      .animation(.easeOut(duration: 0.12), value: writing)
      .animation(.easeOut(duration: 0.12), value: hovering)
      .padding(.horizontal, -8)
      .padding(.top, 2)
  }
}

/// Where the task lives and syncs, and Delete (pressed twice).
private struct TaskFooter: View {
  let task: TaskItem
  let list: TaskList
  let island: Island
  let tasks: TasksData

  @State private var armed = false
  @State private var busy = false
  @State private var hovering = false

  var body: some View {
    HStack(spacing: FieldRow<EmptyView>.gap) {
      if let provider = list.provider, TaskAppMark.logo(provider) != nil {
        // A synced task just shows the app's logo; the details are in its tooltip.
        TaskAppMark(provider: provider, size: 16)
          .help(source)
          .accessibilityElement()
          .accessibilityLabel(source)
      } else {
        Image(systemName: list.provider == nil ? "checkmark.circle" : "arrow.triangle.2.circlepath")
          .font(.system(size: 11, weight: .medium))
          .frame(width: FieldRow<EmptyView>.iconWidth)
        Text(source)
          .font(.sans(TextSize.xs))
          .lineLimit(1)
      }
      Spacer(minLength: 8)
      if list.writable {
        Button {
          if armed { remove() } else { arm() }
        } label: {
          // A quiet bin at rest, red on hover; the first press opens it
          // into a solid "Delete?" that the second press confirms.
          HStack(spacing: 5) {
            if busy {
              ProgressView().controlSize(.mini)
            } else {
              Image(systemName: "trash").font(.system(size: 11, weight: .semibold))
            }
            if armed || busy {
              Text(busy ? "Deleting…" : "Delete?")
                .font(.sans(TextSize.sm, .medium))
                .fixedSize()
                .transition(.opacity.combined(with: .scale(scale: 0.8, anchor: .trailing)))
            }
          }
          .foregroundStyle(armed || busy ? .white : hovering ? Palette.destructive : Palette.mutedForeground)
          .padding(.horizontal, armed || busy ? 11 : 0)
          .frame(minWidth: 28, minHeight: 28)
          .background(
            Capsule().fill(
              armed || busy ? Palette.destructive : hovering ? Palette.destructive.opacity(0.12) : .clear
            )
          )
          .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
        .accessibilityLabel(armed ? "Confirm delete" : "Delete task")
        .help(list.provider == nil ? "Move to the Trash" : "Delete here and in \(list.providerName ?? "the app")")
      }
    }
    .foregroundStyle(Palette.mutedForeground)
    .frame(height: 28)
    .animation(.snappy(duration: 0.2), value: armed)
  }

  private var source: String {
    guard let provider = list.providerName else { return "In Qali" }
    if !list.writable { return "Read-only in \(provider)" }
    if list.capabilities.maxReminders == 0 { return "Synced with \(provider) · no reminders there" }
    return "Synced with \(provider)"
  }

  private func arm() {
    armed = true
    Task {
      try? await Task.sleep(for: .seconds(3))
      armed = false
    }
  }

  private func remove() {
    busy = true
    let parent = task.parentTaskId
    Task {
      do {
        try await tasks.trash(task.id)
        if let parent { island.open(.task(parent)) } else { island.open(.tasks) }
      } catch {
        busy = false
        armed = false
        tasks.announce?(TasksData.failure("delete the task", error))
      }
    }
  }
}
