import AppKit
import QaliDomain
import SwiftUI
import UniformTypeIdentifiers

/// The island's Tasks face: a quick-add line, then what is overdue, due
/// today and undated in any list, or (Upcoming) the next seven days. Rows
/// tick off in place; a click opens the task in the island.
struct TasksPanel: View {
  let island: Island
  let data: CalendarData
  let navigation: CalendarNavigation

  @AppStorage("tasksPanelTab") private var tab = Tab.today
  /// The lists turned on or off for No date, as "id=1,id=0"; a list not
  /// named takes the default (see `inNoDate`).
  @AppStorage("noDateLists") private var noDateChoices = ""
  @State private var text = ""
  @State private var adding = false
  @FocusState private var focused: Bool
  /// The keyboard is in the list (↑ from the add line): arrows move
  /// `selected`, Space ticks, Return opens, ⌫ twice deletes.
  @FocusState private var listFocused: Bool
  @State private var selected: String?
  /// The row a first ⌫ asked about: a second one deletes it.
  @State private var armed: String?
  /// Ticked a moment ago: held where they were, so the tick is seen,
  /// before they sink to the foot of their section.
  @State private var holding: Set<String> = []
  /// Where the rows and section titles are now, in `Self.space`.
  @State private var layout = PanelLayout()
  /// The layout as a drag came in, with the dragged row taken out: drops are
  /// worked out against it, so rows sliding apart never move the target.
  @State private var frozen: PanelLayout?
  /// The task dragged over the list, its own row folded away meanwhile.
  @State private var dragId: String?
  /// The gap the rows have opened for it.
  @State private var insertion: TaskInsertion?
  /// Where its row was: the gap stays there until the pointer finds a
  /// place it can go, so picking a task up moves nothing.
  @State private var home: TaskInsertion?

  /// The pointer while a task is dragged over the panel, and how far below
  /// the lifted row's top it holds it.
  @State private var pointer: CGPoint?
  @State private var grab: CGFloat = TaskRow.height / 2
  /// The lifted row's left edge and width: its own row's.
  @State private var liftSpan = CGRect.zero
  /// Let go: the lifted row is gliding into its gap.
  @State private var settling = false

  /// The glide into the gap: quick, and without overshoot, so the swap to
  /// the real row at the end is invisible.
  static let settle = Animation.spring(response: 0.26, dampingFraction: 1)

  /// The gap the rows hold open.
  private var gap: TaskInsertion? { dragId == nil ? nil : insertion ?? home }

  /// How rows part and close, as a list does on macOS and iOS.
  static let reflow = Animation.spring(response: 0.3, dampingFraction: 0.86)

  static let space = "tasks-panel"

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
      text, now: now, zone: zone, lists: tasks.writableLists.map(\.name), use24h: navigation.use24h,
      offersNewList: true
    )
    let sections = tasks.sections(now: now, zone: zone, undatedFrom: inNoDate)
    let shown = panelSections(sections, now: now)
    let order = shown.filter { !$0.rows.isEmpty || $0.keepTitle }.flatMap(\.rows).map(\.id)
    VStack(alignment: .leading, spacing: 10) {
      header(now)
      if tasks.unavailable {
        note("Tasks aren't available on this server yet.")
      } else if tasks.isLoading {
        ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.vertical, 12)
      } else {
        TaskScroll(maxHeight: Self.maxListHeight, reveal: listFocused ? selected : nil) {
          if shown.allSatisfy(\.rows.isEmpty) {
            note(
              tab == .today
                ? "Nothing due today. Add a task below, or look at what's upcoming."
                : "Nothing due in the next seven days."
            )
          }
          ForEach(shown) { section in
            if !section.rows.isEmpty || section.keepTitle {
              HStack(alignment: .center, spacing: 0) {
                SectionTitle(text: section.title, count: section.count, tint: section.tint)
                if section.id == "undated" {
                  Spacer(minLength: 0)
                  noDateFilter.padding(.top, 8)
                }
              }
                // Room under the title when the gap opens in a section with
                // no other rows.
                .padding(.bottom, gap?.section == section.id && section.rows.allSatisfy { $0.id == dragId } ? TaskRow.height : 0)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: {
                  layout.titles[section.id] = $0
                }
              rows(section)
            }
          }
        }
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { layout.viewport = $0 }
        .animation(Self.reflow, value: gap)
        .focusable()
        .focused($listFocused)
        .focusEffectDisabled()
        .onKeyPress(phases: .down) { press in key(press, order: order) }
        .onChange(of: listFocused) { _, inList in
          if !inList { armed = nil }
        }
        .onChange(of: order) { old, new in
          // A selected row that went (deleted, moved off the tab) hands the
          // selection to the row that took its place.
          guard let id = selected, !new.contains(id) else { return }
          let index = old.firstIndex(of: id) ?? 0
          selected = new.isEmpty ? nil : new[min(index, new.count - 1)]
        }
      }
      // New tasks are written at the foot of the list, as in Reminders.
      QuickAddField(
        text: $text,
        tokens: parsed.tokens,
        busy: adding,
        focused: $focused,
        submit: { add(parsed) },
        up: order.isEmpty ? nil : {
          // Into the list from below: the last row, or the one picked before.
          selected = selected.flatMap { order.contains($0) ? $0 : nil } ?? order.last
          listFocused = true
        }
      )
    }
    .foregroundStyle(Palette.foreground)
    .coordinateSpace(.named(Self.space))
    // Inside the panel a dragged task is put in order (or on another day);
    // once it leaves, the panel gets out of the way of the calendar.
    .onDrop(
      of: [.plainText],
      delegate: TaskPanelDropDelegate(
        tasks: tasks,
        enter: { location in if let id = tasks.draggingTaskId { beginDrag(id, at: location, in: shown) } },
        update: { location in hover(at: location, in: shown) },
        drop: { location in
          let task = dragId.flatMap { tasks.task(id: $0) }
          land(task, at: task.flatMap { target(at: location, for: $0, in: shown) }, in: shown)
        },
        leave: {
          endDrag()
          island.close()
        }
      )
    )
    // The task, lifted off its row, under the pointer.
    .overlay(alignment: .topLeading) {
      if let pointer, let task = dragId.flatMap({ tasks.task(id: $0) }) {
        let viewport = (frozen ?? layout).viewport
        // The detail its row will show where it lands, so the swap is seamless.
        let overdue = gap?.section == "overdue"
        LiftedTaskRow(
          task: task, list: tasks.list(id: task.listId),
          detail: detail(task, overdue: overdue),
          detailTint: overdue && !task.isDone ? Palette.event(.event1) : nil,
          settling: settling
        )
          .frame(width: liftSpan.width)
          .offset(
            x: liftSpan.minX,
            y: min(max(pointer.y - grab, viewport.minY - 8), viewport.maxY - TaskRow.height + 8)
          )
          .allowsHitTesting(false)
          // It takes the row's place exactly on the way in, and the real
          // row takes its place exactly on the way out.
          .transition(.identity)
      }
    }
    // Each list's undated tasks, for No date.
    .task(id: tasks.lists.map(\.id) + [noDateChoices]) { tasks.followLists(shown: inNoDate) }
    .task {
      // Typing starts at once, as in search (see SearchPanel).
      for delay in [50, 150, 300] {
        try? await Task.sleep(for: .milliseconds(delay))
        guard !Task.isCancelled, !focused else { return }
        focused = true
      }
    }
    #if DEBUG
      // `-QaliPanelDrop "Renew passport|today|0"` picks that task up two
      // seconds after launch, holds it over the gap before the section's
      // first other row for three seconds, then drops it there.
      .task {
        let parts = (UserDefaults.standard.string(forKey: "QaliPanelDrop") ?? "").split(separator: "|")
        guard parts.count == 3, let index = Int(parts[2]) else { return }
        try? await Task.sleep(for: .seconds(2))
        let shown = panelSections(tasks.sections(now: .now, zone: zone, undatedFrom: inNoDate), now: .now)
        guard let task = tasks.rows.first(where: { $0.title == String(parts[0]) }),
          let section = shown.first(where: { $0.id == String(parts[1]) })
        else { return }
        beginDrag(task.id, at: nil, in: shown)
        guard let frames = frozen else { return }
        let others = section.rows.filter { $0.id != task.id }
        let row = index < others.count ? frames.rows[others[index].id].map { CGPoint(x: $0.midX, y: $0.minY + 2) }
          : (others.last.flatMap { frames.rows[$0.id] } ?? frames.titles[section.id]).map { CGPoint(x: $0.midX, y: $0.maxY - 2) }
        guard let point = row else { return }
        hover(at: point, in: shown)
        pointer = CGPoint(x: point.x, y: point.y + 6)
        try? await Task.sleep(for: .seconds(3))
        land(task, at: target(at: point, for: task, in: shown), in: shown)
      }
      // `-QaliTaskSelect "<title>"` puts the keyboard on that row, as ↑
      // would; with `-QaliTaskArm YES` a first ⌫ has been pressed on it.
      .task {
        guard let title = UserDefaults.standard.string(forKey: "QaliTaskSelect") else { return }
        try? await Task.sleep(for: .milliseconds(800))
        guard let task = tasks.rows.first(where: { $0.title == title }) else { return }
        selected = task.id
        listFocused = true
        if UserDefaults.standard.bool(forKey: "QaliTaskArm") { armed = task.id }
      }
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

  /// What the tab shows, as sections a drop can land in.
  private func panelSections(_ sections: TasksData.Sections, now: Date) -> [PanelSection] {
    unsorted(sections, now: now).map { section in
      // Done rows settle at the foot of their section, in the order they
      // had; one ticked a moment ago stays put until `holding` lets it go.
      var section = section
      let (open, done) = section.rows.reduce(into: ([TaskItem](), [TaskItem]())) { out, task in
        if task.isDone && !holding.contains(task.id) { out.1.append(task) } else { out.0.append(task) }
      }
      section.rows = open + done
      return section
    }
  }

  private func unsorted(_ sections: TasksData.Sections, now: Date) -> [PanelSection] {
    switch tab {
    case .today:
      let today = zone.startOfDay(now)
      return [
        PanelSection(
          id: "overdue", title: "Overdue", count: sections.overdue.count { !$0.isDone },
          tint: Palette.event(.event1), rows: sections.overdue, day: nil, overdue: true
        ),
        // Kept while anything is overdue, so there is somewhere to drop it.
        PanelSection(
          id: "today", title: "Today", count: sections.today.count { !$0.isDone }, rows: sections.today,
          day: today, keepTitle: !sections.overdue.isEmpty
        ),
        PanelSection(
          id: "undated", title: "No date", count: sections.undated.count { !$0.isDone },
          // Kept, filter and all, so lists turned off can come back on.
          rows: sections.undated, day: nil, keepTitle: true
        ),
      ]
    case .upcoming:
      return sections.upcoming.map { section in
        let name = taskDueLabel(
          dueMs: section.day.ms, allDay: false, now: now, zone: zone, use24h: navigation.use24h, withTime: false
        )
        return PanelSection(
          id: "day:\(Int64(section.day.ms))",
          title: name == "Tomorrow" ? name : "\(name) · \(zone.format(section.day, "d MMM"))",
          count: nil, rows: section.tasks, day: section.day
        )
      }
    }
  }

  private func rows(_ section: PanelSection) -> some View {
    let others = section.rows.filter { $0.id != dragId }
    let gap = self.gap?.section == section.id ? self.gap?.index : nil
    return ForEach(section.rows) { task in
      let lifted = task.id == dragId
      let position = others.firstIndex { $0.id == task.id }
      let asking = armed == task.id
      TaskRow(
        task: task,
        list: tasks.list(id: task.listId),
        detail: asking ? "Press ⌫ again to delete" : detail(task, overdue: section.overdue),
        detailTint: asking ? Palette.destructive : section.overdue && !task.isDone ? Palette.event(.event1) : nil,
        selected: listFocused && selected == task.id,
        toggle: { tick(task) },
        open: { island.open(.task(task.id)) }
      )
      .id(task.id)
      .taskDraggable(task, tasks: tasks)
      // The dragged row folds away (kept, so the drag it started lives on);
      // the rows either side of the gap make room for it.
      .frame(height: lifted ? 0 : TaskRow.height)
      .opacity(lifted ? 0 : 1)
      // Clipped only while folded, so a tick's confetti can fly past the row.
      .clipShape(.rect.inset(by: lifted ? 0 : -48))
      .padding(.top, gap != nil && gap == position ? TaskRow.height : 0)
      .padding(.bottom, gap != nil && gap == others.count && position == others.count - 1 ? TaskRow.height : 0)
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { layout.rows[task.id] = $0 }
    }
  }

  // MARK: Ticking and keys

  /// Ticks a task off (or back on). A ticked row holds still for a moment,
  /// then sinks below the open ones; an unticked one rises straight away.
  private func tick(_ task: TaskItem) {
    let done = !task.isDone
    guard done else {
      withAnimation(Self.reflow) { tasks.setDone(task, false, zone: zone, use24h: navigation.use24h) }
      return
    }
    holding.insert(task.id)
    tasks.setDone(task, true, zone: zone, use24h: navigation.use24h)
    Task {
      try? await Task.sleep(for: .seconds(1.1))
      withAnimation(Self.reflow) { _ = holding.remove(task.id) }
    }
  }

  /// The list's keys, as a native list has them. Typing anything else goes
  /// back to the add line, so a new task can be started from anywhere.
  private func key(_ press: KeyPress, order: [String]) -> KeyPress.Result {
    let index = selected.flatMap { order.firstIndex(of: $0) }
    let task = selected.flatMap { tasks.task(id: $0) }
    if press.key != .delete && press.key != .deleteForward { armed = nil }
    switch press.key {
    case .upArrow:
      guard !order.isEmpty else { return .handled }
      selected = order[max((index ?? order.count) - 1, 0)]
      return .handled
    case .downArrow:
      // Past the last row is the add line.
      if let index, index + 1 < order.count {
        selected = order[index + 1]
      } else {
        focused = true
      }
      return .handled
    case .space:
      if let task { tick(task) }
      return .handled
    case .return:
      if let task { island.open(.task(task.id)) }
      return .handled
    case .delete, .deleteForward:
      guard let task, tasks.list(id: task.listId)?.writable == true else { return .handled }
      if armed == task.id { remove(task) } else { arm(task.id) }
      return .handled
    default:
      // Plain typing (no ⌘ or ⌃): carry on in the add line.
      guard press.modifiers.isDisjoint(with: [.command, .control]),
        !press.characters.isEmpty,
        // Not a control character, nor a function key's private-use one.
        press.characters.unicodeScalars.allSatisfy({
          !CharacterSet.controlCharacters.contains($0) && !(0xF700...0xF8FF).contains($0.value)
        })
      else { return .ignored }
      text += press.characters
      focused = true
      return .handled
    }
  }

  private func arm(_ id: String) {
    armed = id
    Task {
      try? await Task.sleep(for: .seconds(3))
      if armed == id { armed = nil }
    }
  }

  private func remove(_ task: TaskItem) {
    armed = nil
    Task {
      do {
        try await tasks.trash(task.id)
      } catch {
        data.announce(TasksData.failure("delete the task", error))
      }
    }
  }

  // MARK: Dropping

  /// A task's drag came over the list: its row folds away and the layout
  /// is frozen as it will be without it.
  private func beginDrag(_ id: String, at location: CGPoint?, in sections: [PanelSection]) {
    guard dragId != id else { return }
    // Held where it was picked up; a task from the grid is held by its middle.
    if let location, let row = layout.rows[id], row.minY <= location.y, location.y <= row.maxY {
      grab = location.y - row.minY
    } else {
      grab = TaskRow.height / 2
    }
    liftSpan = layout.rows[id] ?? layout.viewport
    frozen = layout.without(id)
    home = sections.lazy.compactMap { section in
      section.rows.firstIndex { $0.id == id }.map { TaskInsertion(section: section.id, index: $0) }
    }.first
    // Folding the row and opening its gap in one step leaves the list still.
    var still = Transaction()
    still.disablesAnimations = true
    withTransaction(still) {
      dragId = id
      // The lifted copy appears in the same frame the row folds, where it was.
      if let location { pointer = location }
    }
  }

  /// Let go: the lifted row glides into the gap and lowers onto the list,
  /// then becomes the real row there (moved, when `target` is set; back
  /// where it was, when not).
  private func land(_ task: TaskItem?, at target: TaskInsertion?, in sections: [PanelSection]) {
    let commit = {
      var still = Transaction()
      still.disablesAnimations = true
      withTransaction(still) {
        if let task, let target { place(task, at: target, in: sections) }
        endDrag()
      }
    }
    // The gap on screen now: the target's, else the row's own.
    guard pointer != nil, let gap = target ?? home, let top = gapTop(gap, in: sections) else {
      withAnimation(Self.reflow) {
        if let task, let target { place(task, at: target, in: sections) }
        endDrag()
      }
      return
    }
    if target != insertion { withAnimation(Self.reflow) { insertion = target } }
    withAnimation(Self.settle) {
      settling = true
      pointer = CGPoint(x: pointer?.x ?? 0, y: top + grab)
    } completion: {
      commit()
    }
  }

  /// The top of the gap the rows hold open, in `Self.space`.
  private func gapTop(_ gap: TaskInsertion, in sections: [PanelSection]) -> CGFloat? {
    guard let section = sections.first(where: { $0.id == gap.section }) else { return nil }
    let others = section.rows.filter { $0.id != dragId }
    // A row's frame takes in the room held above it (or, the last one,
    // below it; with no rows, under the title).
    if gap.index < others.count { return layout.rows[others[gap.index].id]?.minY }
    if let last = others.last { return layout.rows[last.id].map { $0.maxY - TaskRow.height } }
    return layout.titles[section.id].map { $0.maxY - TaskRow.height }
  }

  private func endDrag() {
    settling = false
    insertion = nil
    pointer = nil
    home = nil
    dragId = nil
    frozen = nil
  }

  /// Follows the pointer: opens the gap it would drop into, with a light
  /// tap on the trackpad each time the gap moves, as a native list does.
  private func hover(at point: CGPoint, in sections: [PanelSection]) {
    guard !settling else { return }
    pointer = point
    let next = dragId.flatMap { tasks.task(id: $0) }.flatMap { target(at: point, for: $0, in: sections) }
    guard next != insertion else { return }
    let moved = (next ?? home) != (insertion ?? home)
    insertion = next
    if moved, EventDrag.hapticsEnabled {
      NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
    }
  }

  /// Where a task let go at `point` would go: the section under it, and the
  /// gap between the rows nearest it. Nil over the header, over Overdue,
  /// and in No date for a task with a date.
  private func target(at point: CGPoint, for task: TaskItem, in sections: [PanelSection]) -> TaskInsertion? {
    let frames = frozen ?? layout.without(task.id)
    guard frames.viewport.contains(point) else { return nil }
    let open = sections.filter { (!$0.rows.isEmpty || $0.keepTitle) && frames.titles[$0.id] != nil }
    guard let section = open.last(where: { frames.titles[$0.id]!.minY <= point.y }) ?? open.first,
      accepts(section, task)
    else { return nil }
    // Done rows sit at the foot and take no drops: only the open ones count.
    let others = section.rows.filter { $0.id != task.id && !($0.isDone && !holding.contains($0.id)) }
    // Timed rows come first, by time: a timed task can only go at its time,
    // and an untimed one only among the untimed rows after them.
    let timed = others.filter { !$0.isUntimed }
    var index = others.count { (frames.rows[$0.id]?.midY ?? .infinity) < point.y }
    if task.isUntimed || section.day == nil {
      index = max(index, timed.count)
    } else if let dueMs = task.dueMs {
      let minute = { (ms: Double) in ms - self.zone.startOfDay(Date(ms: ms)).ms }
      index = timed.count { ($0.dueMs.map(minute) ?? 0) <= minute(dueMs) }
    }
    return TaskInsertion(section: section.id, index: index)
  }

  private func accepts(_ section: PanelSection, _ task: TaskItem) -> Bool {
    guard tasks.canSchedule(task), !section.overdue else { return false }
    if section.day == nil { return task.dueMs == nil }
    return true
  }

  /// Applies a drop: a dated section gives the task its day (a timed task
  /// keeps its time), and an untimed task sits between the untimed rows
  /// either side of the gap.
  private func place(_ task: TaskItem, at target: TaskInsertion, in sections: [PanelSection]) {
    guard let section = sections.first(where: { $0.id == target.section }) else { return }
    var due: TaskDue?
    if let day = section.day {
      let current = task.dueMs.map { taskDueDay(dueMs: $0, allDay: task.isAllDay, zone: zone) }
      if current.map({ !zone.isSameDay($0, day) }) ?? true {
        if let dueMs = task.dueMs, !task.isAllDay {
          due = TaskDue(ms: day.ms + (dueMs - zone.startOfDay(Date(ms: dueMs)).ms), allDay: false)
        } else {
          due = TaskDue(ms: utcMidnight(of: day, zone: zone), allDay: true)
        }
      }
    }
    // No date holds every list's undated tasks; a task is ordered among its
    // own list's.
    let peer = { (other: TaskItem) in section.day != nil || other.listId == task.listId }
    let others = section.rows.filter { $0.id != task.id }
    let prev = others[..<target.index].last { $0.isUntimed && peer($0) }?.id
    let next = others[target.index...].first { $0.isUntimed && peer($0) }?.id
    if due == nil {
      // Already on this day: only an untimed task has an order to change.
      guard task.isUntimed else { return }
      let index = section.rows.firstIndex { $0.id == task.id } ?? 0
      let wasPrev = section.rows[..<index].last { $0.isUntimed && peer($0) }?.id
      let wasNext = section.rows[(index + 1)...].first { $0.isUntimed && peer($0) }?.id
      guard prev != wasPrev || next != wasNext else { return }
    }
    tasks.place(task, due: due, prev: prev, next: next, zone: zone)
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
    // The Inbox goes unsaid; other lists name themselves.
    guard let list = tasks.list(id: task.listId), !list.isInbox else { return "" }
    return list.name
  }

  // MARK: No date's lists

  private var noDateOverrides: [String: Bool] {
    Dictionary(
      noDateChoices.split(separator: ",").compactMap { pair -> (String, Bool)? in
        let parts = pair.split(separator: "=")
        guard parts.count == 2 else { return nil }
        return (String(parts[0]), parts[1] == "1")
      },
      uniquingKeysWith: { _, last in last })
  }

  /// Whether `list`'s undated tasks show under No date: as chosen, else on,
  /// except Todoist's, whose projects often hold a long undated backlog.
  private func inNoDate(_ list: TaskList) -> Bool {
    noDateOverrides[list.id] ?? Self.noDateDefault(list)
  }

  private static func noDateDefault(_ list: TaskList) -> Bool { list.provider != "todoist" }

  private func setInNoDate(_ list: TaskList, _ on: Bool) {
    var overrides = noDateOverrides
    overrides[list.id] = on == Self.noDateDefault(list) ? nil : on
    noDateChoices = overrides.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value ? 1 : 0)" }
      .joined(separator: ",")
  }

  /// The filter beside No date's title: a list per line, ticked when its
  /// undated tasks show. It inks darker once the lists differ from the
  /// default.
  private var noDateFilter: some View {
    let lists = tasks.lists
    let filtered = lists.contains { inNoDate($0) != Self.noDateDefault($0) }
    return Menu {
      Section("Show undated tasks from") {
        ForEach(lists) { list in
          Toggle(
            list.provider == "todoist" ? "\(list.name) · Todoist" : list.name,
            isOn: Binding(get: { inNoDate(list) }, set: { setInNoDate(list, $0) })
          )
        }
      }
    } label: {
      Glyph("line.3.horizontal.decrease", size: 11)
        .foregroundStyle(filtered ? Palette.foreground : Palette.mutedForeground)
        .frame(width: 24, height: 18)
        .contentShape(.rect)
    }
    .menuStyle(.button)
    .buttonStyle(.plain)
    .menuIndicator(.hidden)
    .fixedSize()
    .padding(.trailing, 4)
    .help("Lists shown under No date")
    .accessibilityLabel("Lists shown under No date")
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
        // "#name" for a list that doesn't exist yet makes it first.
        var listId: String?
        if let name = parsed.newListName {
          listId = try await tasks.createList(name: name, color: tasks.nextListColor())
        }
        try await tasks.create(parsed, listId: listId, zone: zone)
        text = ""
        // A task due on a later day is in Upcoming: say where it went.
        let later = parsed.dueMs.map {
          tab == .today
            && daysBetween(zone.startOfDay(.now), taskDueDay(dueMs: $0, allDay: parsed.dueAllDay, zone: zone), zone: zone) > 0
        } ?? false
        switch (later, parsed.newListName) {
        case (true, let name?): data.announce("Added to Upcoming, in the new list “\(name)”.")
        case (false, let name?): data.announce("Added to the new list “\(name)”.")
        case (true, nil): data.announce("Added to Upcoming.")
        case (false, nil): break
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
  /// An example of what it reads: a date, a time, a list and a priority.
  var placeholder = "New task, e.g. “call Sam fri 3pm #work !”"
  var busy = false
  var focused: FocusState<Bool>.Binding
  let submit: () -> Void
  /// ↑ in the line: into the list above it.
  var up: (() -> Void)?

  @State private var hovering = false

  /// The row being written: a ring like the rows above once there is text,
  /// else the add button.
  private var drafting: Bool { !text.isEmpty }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 10) {
        ZStack {
          if busy {
            ProgressView().controlSize(.mini)
          } else if drafting {
            Circle()
              .strokeBorder(Palette.mutedForeground.opacity(0.6), lineWidth: 1.5)
              .frame(width: 16, height: 16)
              .transition(.scale(scale: 0.6).combined(with: .opacity))
          } else {
            Glyph("plus.circle.fill", size: 17)
              .foregroundStyle(Palette.primary.opacity(hovering || focused.wrappedValue ? 1 : 0.85))
              .transition(.scale(scale: 0.6).combined(with: .opacity))
          }
        }
        // Lined up with the rows' ticks and titles.
        .frame(width: 24, height: 24)
        .contentShape(.rect)
        .onTapGesture { focused.wrappedValue = true }
        .accessibilityHidden(true)
        TextField(placeholder, text: $text)
          .textFieldStyle(.plain)
          .font(.sans(TextSize.sm))
          .focused(focused)
          .onSubmit(submit)
          .onKeyPress(.upArrow) {
            guard let up else { return .ignored }
            up()
            return .handled
          }
          .help("Type a date, time, #list, @tag or ! for high priority: “call Sam fri 3pm #work !”")
          .accessibilityLabel("New task")
      }
      .padding(.horizontal, 10)
      .frame(height: TaskRow.height)
      .contentShape(.rect)
      .onHover { hovering = $0 }
      .onTapGesture { focused.wrappedValue = true }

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
        // Under the title, as a row's details would be.
        .padding(.leading, 44)
        .padding(.bottom, 8)
        .transition(.opacity.combined(with: .offset(y: -3)))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Reads as " + tokens.map(\.label).joined(separator: ", "))
      }
    }
    // A soft well, the shape of a row's hover fill, says "write here"
    // without a rule across the panel; it deepens while you type in it.
    .background(
      Palette.foreground.opacity(focused.wrappedValue ? 0.075 : hovering ? 0.06 : 0.04),
      in: .rect(cornerRadius: 10, style: .continuous)
    )
    .padding(.top, 2)
    .animation(.easeOut(duration: 0.12), value: focused.wrappedValue)
    .animation(.easeOut(duration: 0.12), value: hovering)
    .animation(.snappy(duration: 0.18), value: drafting)
    .animation(.snappy(duration: 0.18), value: busy)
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
/// A section of the Tasks panel, as a drop sees it.
private struct PanelSection: Identifiable {
  let id: String
  let title: String
  let count: Int?
  var tint: Color = Palette.mutedForeground
  var rows: [TaskItem]
  /// The day a task dropped here is due; nil for Overdue and No date.
  let day: Date?
  var overdue = false
  /// Shown even with no rows, as somewhere to drop.
  var keepTitle = false
}

/// A task picked up off its row: the row itself, which then rises off the
/// list (a little larger, on a deepening shadow) as a native list's does.
private struct LiftedTaskRow: View {
  let task: TaskItem
  let list: TaskList?
  let detail: String
  let detailTint: Color?
  /// Gliding into its gap: lowers back onto the list on the way.
  let settling: Bool
  @State private var picked = false

  private var raised: Bool { picked && !settling }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    TaskRow(task: task, list: list, detail: detail, detailTint: detailTint, toggle: {}, open: {})
      // Solid, so the rows it passes over don't show through; on the same
      // inset as a row's hover fill.
      .background {
        shape.fill(Palette.background)
          .overlay { shape.fill(Palette.popover) }
          .overlay { shape.strokeBorder(.primary.opacity(raised ? 0.1 : 0)) }
          .shadow(color: .black.opacity(raised ? 0.24 : 0), radius: raised ? 12 : 0, y: raised ? 6 : 0)
          .padding(.horizontal, 8)
      }
      .scaleEffect(raised ? 1.03 : 1)
      .onAppear {
        withAnimation(.spring(response: 0.28, dampingFraction: 0.72)) { picked = true }
      }
  }
}

/// The gap a dragged task would drop into.
private struct TaskInsertion: Equatable {
  let section: String
  /// Among the section's rows, the dragged one left out.
  let index: Int
}

/// Where the panel's rows and section titles are, and the visible part of
/// its list, in `TasksPanel.space`.
private struct PanelLayout {
  var rows: [String: CGRect] = [:]
  var titles: [String: CGRect] = [:]
  var viewport: CGRect = .zero

  /// As it will be with `id`'s row folded away: everything below it moves
  /// up by its height. Unchanged for a task from elsewhere (a grid pill).
  func without(_ id: String) -> PanelLayout {
    guard let gone = rows[id], gone.height > 0 else { return self }
    let lift = { (frame: CGRect) in frame.minY >= gone.maxY - 0.5 ? frame.offsetBy(dx: 0, dy: -gone.height) : frame }
    var out = self
    out.rows = rows.filter { $0.key != id }.mapValues(lift)
    out.titles = titles.mapValues(lift)
    return out
  }
}

/// The panel's side of a task drag: following it while it is inside,
/// dropping it, and noticing when it leaves for the calendar.
private struct TaskPanelDropDelegate: DropDelegate {
  let tasks: TasksData
  let enter: (CGPoint) -> Void
  let update: (CGPoint) -> Void
  let drop: (CGPoint) -> Void
  let leave: () -> Void

  func validateDrop(info: DropInfo) -> Bool {
    tasks.draggingTaskId != nil && info.hasItemsConforming(to: [.plainText])
  }

  func dropEntered(info: DropInfo) {
    enter(info.location)
    update(info.location)
  }

  func dropUpdated(info: DropInfo) -> DropProposal? {
    update(info.location)
    return DropProposal(operation: .move)
  }

  func performDrop(info: DropInfo) -> Bool {
    drop(info.location)
    tasks.draggingTaskId = nil
    return true
  }

  func dropExited(info: DropInfo) {
    // Still in flight: it left for the calendar. (A drop here clears it.)
    guard tasks.draggingTaskId != nil else { return }
    leave()
  }
}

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
  /// A row (by its `.id`) to keep in view: the keyboard's selection.
  var reveal: String?
  @ViewBuilder var content: Content
  @State private var height: CGFloat = 0

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) { content }
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
      }
      .onChange(of: reveal) { _, id in
        guard let id else { return }
        withAnimation(.snappy(duration: 0.2)) { proxy.scrollTo(id) }
      }
    }
    .scrollIndicators(.automatic)
    .frame(height: min(height, maxHeight))
    .padding(.horizontal, -8)
  }
}

/// One task: its tick, its title and a short detail. The tick completes it;
/// anywhere else opens it.
struct TaskRow: View {
  static let height: CGFloat = 34

  let task: TaskItem
  let list: TaskList?
  let detail: String
  var detailTint: Color?
  /// The keyboard's row in the list.
  var selected = false
  let toggle: () -> Void
  let open: () -> Void

  @State private var hovering = false

  var body: some View {
    HStack(spacing: 10) {
      TaskTick(done: task.isDone, tint: Palette.event(list?.colorKey ?? .neutral), selected: selected, action: toggle)
      Button(action: open) {
        HStack(spacing: 8) {
          Text(task.title)
            .font(.sans(TextSize.sm))
            .strikethrough(task.isDone, color: Palette.mutedForeground)
            .foregroundStyle(task.isDone ? Palette.mutedForeground : Palette.foreground)
            .lineLimit(1)
          Spacer(minLength: 4)
          if task.priority >= 3, !task.isDone {
            Glyph("flag.fill", size: 10)
              .foregroundStyle(Palette.event(.event2))
              .accessibilityLabel("High priority")
          }
          if task.recurrence != nil {
            Glyph("repeat", size: 10)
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
    .frame(height: Self.height)
    .background(
      Palette.foreground.opacity(selected ? 0.11 : hovering ? 0.07 : 0),
      in: .rect(cornerRadius: 10, style: .continuous)
    )
    .padding(.horizontal, 8)
    .onHover { hovering = $0 }
    .animation(.easeOut(duration: 0.12), value: hovering)
    .animation(.easeOut(duration: 0.08), value: selected)
    .animation(.easeOut(duration: 0.18), value: task.isDone)
  }
}

/// A task's round tick in its list's colour: a ring while open, filled with
/// a check once done. Hovering an open one previews the check. Ticking one
/// done pops it, throws a little confetti and taps the trackpad.
struct TaskTick: View {
  let done: Bool
  let tint: Color
  var size: CGFloat = 16
  var disabled = false
  /// Room around the ring that still takes the click.
  var inset: CGFloat = 4
  /// The keyboard's row: a tick done from the keyboard celebrates too.
  var selected = false
  let action: () -> Void

  @State private var hovering = false
  /// Set by a click on an open tick, until the task turns done.
  @State private var clicked = false
  @State private var burst: (start: Date, seed: UInt64)?
  @State private var pop: CGFloat = 1
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Button {
      clicked = !done
      action()
    } label: {
      ZStack {
        Circle()
          .strokeBorder(tint, lineWidth: 1.5)
          .background(Circle().fill(done ? tint : tint.opacity(hovering ? 0.18 : 0)))
        if done || hovering {
          Glyph("checkmark", size: size * 0.5)
            .foregroundStyle(done ? Palette.background : tint)
        }
      }
      .frame(width: size, height: size)
      .scaleEffect(pop)
      .padding(inset)
      .contentShape(.circle)
    }
    .buttonStyle(.plain)
    .overlay {
      if let burst {
        ConfettiBurst(start: burst.start, seed: burst.seed, tint: tint, reach: max(18, size * 1.6))
      }
    }
    .disabled(disabled)
    .onHover { hovering = $0 && !disabled }
    // Only a tick done here (a click, or the keyboard on its row)
    // celebrates, not one that turns done in a sync.
    .onChange(of: done) { was, now in
      defer { clicked = false }
      guard now, !was, clicked || selected else { return }
      celebrate()
    }
    #if DEBUG
      .onAppear {
        if done, TaskConfetti.frozen != nil { burst = (.now, UInt64(abs(size.hashValue))) }
      }
    #endif
    .accessibilityLabel(done ? "Mark as not done" : "Mark as done")
    .help(done ? "Mark as not done" : "Mark as done")
  }

  private func celebrate() {
    TaskConfetti.tap()
    guard !reduceMotion else { return }
    let started = Date.now
    burst = (started, UInt64.random(in: 1...UInt64.max))
    pop = 0.8
    withAnimation(.spring(response: 0.3, dampingFraction: 0.45)) { pop = 1 }
    Task {
      try? await Task.sleep(for: .seconds(TaskConfetti.duration))
      if burst?.start == started { burst = nil }
    }
  }
}
