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
  @State private var pickingDate = false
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
    return VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top, spacing: 8) {
        TasksBackButton { island.open(.tasks) }
          .padding(.top, 1)
        TaskTick(done: task.isDone, tint: tint, size: 20) {
          tasks.setDone(task, !task.isDone, zone: zone, use24h: navigation.use24h)
        }
        .padding(.top, 1)
        VStack(alignment: .leading, spacing: 3) {
          if let parent = current.parentTitle {
            Text("In “\(parent)”")
              .font(.sans(TextSize.xs))
              .foregroundStyle(Palette.mutedForeground)
          }
          TextField("Title", text: $title, axis: .vertical)
            .textFieldStyle(.plain)
            .font(.sans(TextSize.base, .semibold))
            .strikethrough(task.isDone, color: Palette.mutedForeground)
            .lineLimit(1...3)
            .focused($focus, equals: .title)
            .onSubmit { focus = nil }
            .disabled(!editable)
        }
        .padding(.top, 4)
        Spacer(minLength: 0)
        IslandCloseButton(action: island.close)
      }

      VStack(alignment: .leading, spacing: 8) {
        if task.parentTaskId == nil {
          FieldRow(symbol: "list.bullet") {
            listMenu(task, list: list, editable: editable)
          }
        }
        if task.parentTaskId == nil || caps.subtasks == "native" {
          FieldRow(symbol: "calendar") { dueMenu(task, caps: caps, editable: editable) }
          if caps.recurrence, task.dueMs != nil || task.recurrence != nil {
            FieldRow(symbol: "repeat") { repeatMenu(task, editable: editable) }
          }
        }
        if caps.priority {
          FieldRow(symbol: task.priority > 0 ? "flag.fill" : "flag", tint: priorityTint(task.priority)) {
            priorityMenu(task, editable: editable)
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

      if task.parentTaskId == nil || caps.subtasks == "native" {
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
    } label: {
      HStack(spacing: 6) {
        Circle().fill(Palette.event(list.colorKey)).frame(width: 7, height: 7)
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
  }

  private func dueMenu(_ task: TaskItem, caps: TaskCapabilities, editable: Bool) -> some View {
    let today = zone.startOfDay(.now)
    func day(_ offset: Int) -> TaskDue {
      TaskDue(ms: utcMidnight(of: zone.addingDays(offset, to: today), zone: zone), allDay: true)
    }
    // The coming Monday; a week on from today when today is one.
    let ahead = (9 - zone.calendar.component(.weekday, from: today)) % 7
    let nextMonday = zone.addingDays(ahead == 0 ? 7 : ahead, to: today)
    let label = task.dueMs.map {
      taskDueLabel(dueMs: $0, allDay: task.isAllDay, now: .now, zone: zone, use24h: navigation.use24h)
    }
    let overdue = task.dueMs.map { taskDueDay(dueMs: $0, allDay: task.isAllDay, zone: zone) < today } ?? false
    return HStack(spacing: 8) {
      Menu {
        Button("Today") { setDue(task, day(0)) }
        Button("Tomorrow") { setDue(task, day(1)) }
        Button("Next week") { setDue(task, TaskDue(ms: utcMidnight(of: nextMonday, zone: zone), allDay: true)) }
        Button("Pick a date…") { pickingDate = true }
        if task.dueMs != nil {
          Divider()
          Button("No date", role: .destructive) { tasks.update(task.id, TaskEdit(due: .some(nil)), zone: zone) }
        }
      } label: {
        Text(label ?? "No date")
          .foregroundStyle(
            label == nil ? Palette.mutedForeground : overdue && !task.isDone ? Palette.event(.event1) : Palette.foreground
          )
      }
      .fieldMenu(editable: editable)
      .popover(isPresented: $pickingDate, arrowEdge: .top) {
        DuePicker(
          initial: task.dueMs.map { Date(ms: task.isAllDay ? fromUtcMidnight($0, zone: zone) : $0) } ?? .now,
          timed: !task.isAllDay && task.dueMs != nil,
          allowsTime: caps.dueTime,
          zone: zone
        ) { due in
          pickingDate = false
          if let due { setDue(task, due) }
        }
      }
    }
  }

  private func setDue(_ task: TaskItem, _ due: TaskDue) {
    tasks.update(task.id, TaskEdit(due: .some(due)), zone: zone)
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
      Text(task.recurrence == nil ? "Doesn't repeat" : summary ?? "Repeats")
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
        .padding(.top, 6)
        .padding(.bottom, 4)
      ForEach(current.subtasks) { sub in
        HStack(spacing: 6) {
          // In the list's colour, as the task's own tick is.
          TaskTick(done: sub.isDone, tint: tint, size: 14) {
            tasks.setDone(sub, !sub.isDone, zone: zone, use24h: navigation.use24h)
          }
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
        .frame(height: 26)
        .padding(.leading, -4)
      }
      if editable {
        HStack(spacing: 10) {
          Image(systemName: addingSubtask ? "hourglass" : "plus")
            .font(.system(size: 10, weight: .semibold))
            .frame(width: 14)
            .foregroundStyle(Palette.mutedForeground)
          TextField("Add subtask", text: $newSubtask)
            .textFieldStyle(.plain)
            .font(.sans(TextSize.sm))
            .focused($focus, equals: .subtask)
            .onSubmit { addSubtask(to: current.task) }
        }
        .frame(height: 26)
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

/// An icon and the field it labels.
private struct FieldRow<Content: View>: View {
  let symbol: String
  var tint: Color?
  @ViewBuilder var content: Content

  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: symbol)
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(tint ?? Palette.mutedForeground)
        .frame(width: 16)
      content
        .font(.sans(TextSize.sm))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(minHeight: 22)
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

private struct TasksBackButton: View {
  let action: () -> Void
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      Image(systemName: "chevron.left")
        .font(.system(size: 12, weight: .semibold))
        .foregroundStyle(hovering ? Palette.foreground : Palette.mutedForeground)
        .frame(width: 24, height: 24)
        .background(Circle().fill(Palette.foreground.opacity(hovering ? 0.08 : 0)))
        .contentShape(.circle)
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
    .accessibilityLabel("Back to tasks")
    .help("Back to tasks")
  }
}

/// A date (and, where the list allows, a time) for the due date.
private struct DuePicker: View {
  let initial: Date
  let timed: Bool
  let allowsTime: Bool
  let zone: WorkingZone
  let done: (TaskDue?) -> Void

  @State private var date = Date.now
  @State private var withTime = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      DatePicker("Due", selection: $date, displayedComponents: withTime ? [.date, .hourAndMinute] : [.date])
        .datePickerStyle(.graphical)
        .labelsHidden()
        .environment(\.timeZone, zone.timeZone)
      if allowsTime {
        Toggle("At a time", isOn: $withTime).toggleStyle(.switch).controlSize(.small)
      }
      HStack {
        Button("Cancel") { done(nil) }
        Spacer()
        Button("Set") {
          done(withTime ? TaskDue(ms: date.ms, allDay: false) : TaskDue(ms: utcMidnight(of: date, zone: zone), allDay: true))
        }
        .keyboardShortcut(.defaultAction)
      }
    }
    .padding(14)
    .frame(width: 260)
    .onAppear {
      date = initial
      withTime = timed
    }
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
    TextField(editable ? "Add notes" : "No notes", text: $text, axis: .vertical)
      .textFieldStyle(.plain)
      .font(.sans(TextSize.sm))
      .lineLimit(2...8)
      .focused(focus, equals: field)
      .disabled(!editable)
      .padding(.horizontal, 10)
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
    HStack(spacing: 8) {
      if let provider = list.provider, TaskAppMark.logo(provider) != nil {
        // A synced task just shows the app's logo; the details are in its tooltip.
        TaskAppMark(provider: provider, size: 16)
          .help(source)
          .accessibilityElement()
          .accessibilityLabel(source)
      } else {
        Image(systemName: list.provider == nil ? "checkmark.circle" : "arrow.triangle.2.circlepath")
          .font(.system(size: 11, weight: .medium))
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
