import ConvexMobile
import Foundation
import Observation
import QaliDomain

/// The signed-in user's tasks for the island: their lists, the coming week
/// (overdue, today, the next seven days) and every list's undated tasks.
/// Ticking a task off shows at once; the subscriptions catch up behind it.
@Observable
final class TasksData {
  @ObservationIgnored let client: ConvexClient
  private let listsQuery: LiveQuery<[TaskList]>
  private let planQuery: LiveQuery<[TaskItem]>
  private let inboxQuery: LiveQuery<[TaskItem]>
  /// Every other list's tasks, for their undated ones: the backend has no
  /// undated scope, so each list is followed on its own (`followLists`).
  private var listQueries: [String: LiveQuery<[TaskItem]>] = [:]
  /// The calendar's strip of days, in whole weeks.
  private let calendarQuery: LiveQuery<[TaskItem]>
  /// Connected to-do apps and the ones that could be, for Settings.
  private let connectionsQuery: LiveQuery<[TaskConnection]>
  private let providersQuery: LiveQuery<[TaskProvider]>
  /// Ticks and unticks still on their way to the server.
  private var statusOverrides: [String: Bool] = [:]
  /// Time blocks set here and still on their way to the backend; nil inside
  /// takes a block away.
  private var scheduleOverrides: [String: TaskSchedule?] = [:]
  /// Drops in the Tasks panel still on their way: a new due date, and the
  /// rows the task now sits between.
  private struct Placement {
    var due: TaskDue?
    var prev: String?
    var next: String?
  }
  private var placements: [String: Placement] = [:]
  /// Tasks deleted here, hidden until the server drops them.
  private var trashed: Set<String> = []
  /// Lists in the order they were just dragged into, until the server's
  /// keys catch up.
  private var listOrder: [String]?
  /// Lists deleted here, hidden until the server drops them.
  private var deletedLists: Set<String> = []
  /// Shows a line above the island (CalendarData's notice).
  @ObservationIgnored var announce: ((String) -> Void)?
  #if DEBUG
    /// `-QaliFixture tasks`: sample lists and tasks held in memory, edited in
    /// place, with no backend.
    let fixture = TaskFixture.make()
  #endif

  init(client: ConvexClient) {
    self.client = client
    #if DEBUG
      let live = fixture == nil
    #else
      let live = true
    #endif
    listsQuery = LiveQuery(client, ConvexAPI.listTaskLists, args: live ? [:] : nil)
    planQuery = LiveQuery(client, ConvexAPI.listTasks, args: nil)
    inboxQuery = LiveQuery(client, ConvexAPI.listTasks, args: live ? ["scope": ["kind": "list", "listId": "inbox"]] : nil)
    calendarQuery = LiveQuery(client, ConvexAPI.listTasks, args: nil)
    connectionsQuery = LiveQuery(client, ConvexAPI.listTaskConnections, args: live ? [:] : nil)
    providersQuery = LiveQuery(client, ConvexAPI.listTaskProviders, args: live ? [:] : nil)
  }

  // MARK: - Connected apps

  /// The user's connected to-do apps; nil until the first result.
  var connections: [TaskConnection]? {
    #if DEBUG
      if let fixture { return fixture.connections }
    #endif
    return connectionsQuery.value
  }

  /// The to-do apps qali can sync with; nil until the first result.
  var providers: [TaskProvider]? {
    #if DEBUG
      if fixture != nil { return [TaskProvider(id: "todoist", name: "Todoist", connectable: true)] }
    #endif
    return providersQuery.value
  }

  /// Turns any newly linked to-do app account into a connection and starts
  /// its first pull (call after the link's browser leg). Returns how many
  /// were added.
  func connectLinkedApps() async throws -> Int {
    let result: ConnectTaskAccountsResult = try await Self.run(client, ConvexAPI.connectTaskAccounts) { [:] }
    return Int(result.created)
  }

  /// Pulls from the app now.
  func sync(_ connection: TaskConnection) async throws {
    let id = connection.id
    let _: IgnoredResult = try await Self.call(client, ConvexAPI.syncTaskConnection) { ["connectionId": id] }
  }

  /// Stops syncing and removes what the app brought in (the app keeps it).
  func disconnect(_ connection: TaskConnection) async throws {
    let id = connection.id
    let _: IgnoredResult = try await Self.run(client, ConvexAPI.disconnectTaskConnection) { ["connectionId": id] }
  }

  /// Points the calendar's tasks at the weeks holding `first` through
  /// `last`, so a swipe re-subscribes only when it crosses into a new week.
  func setCalendarWindow(first: Date, last: Date, zone: WorkingZone) {
    #if DEBUG
      if fixture != nil { return }
    #endif
    let from = zone.startOfWeek(first, weekStartsOn: .monday)
    let to = zone.addingWeeks(1, to: zone.startOfWeek(last, weekStartsOn: .monday))
    let scope: [String: ConvexEncodable?] = ["kind": "plan", "fromMs": from.ms, "toMs": to.ms]
    calendarQuery.setArgs(["scope": scope])
  }

  /// The tasks the calendar draws: its window's, with local changes applied.
  var calendarRows: [TaskItem] {
    #if DEBUG
      if let fixture { return local(fixture.tasks) }
    #endif
    return local(calendarQuery.value ?? [])
  }

  /// Follows each list other than the Inbox (which has its own query from
  /// the start) that `shown` lets into No date, and stops following the
  /// rest. Call it when the lists or the choice change.
  func followLists(shown: (TaskList) -> Bool) {
    #if DEBUG
      if fixture != nil { return }
    #endif
    let wanted = Set(lists.filter { !$0.isInbox && shown($0) }.map(\.id))
    for id in listQueries.keys where !wanted.contains(id) {
      listQueries[id]?.setArgs(nil)
      listQueries[id] = nil
    }
    for id in wanted where listQueries[id] == nil {
      listQueries[id] = LiveQuery(client, ConvexAPI.listTasks, args: ["scope": ["kind": "list", "listId": id]])
    }
  }

  /// Points the week at the days from `now`'s, in `zone`. Calling it again
  /// on the same day changes nothing.
  func setWindow(now: Date = .now, zone: WorkingZone) {
    #if DEBUG
      if fixture != nil { return }
    #endif
    let from = zone.startOfDay(now)
    let to = zone.addingDays(8, to: from)
    let scope: [String: ConvexEncodable?] = ["kind": "plan", "fromMs": from.ms, "toMs": to.ms]
    planQuery.setArgs(["scope": scope])
  }

  /// True until the first lists and week have arrived.
  var isLoading: Bool {
    #if DEBUG
      if fixture != nil { return false }
    #endif
    return listsQuery.value == nil || planQuery.value == nil
  }

  /// Set when the backend has no tasks yet (an older deployment).
  var unavailable: Bool { listsQuery.error != nil && listsQuery.value == nil }

  var lists: [TaskList] {
    #if DEBUG
      if let fixture { return ordered(fixture.lists) }
    #endif
    return ordered(listsQuery.value ?? [])
  }

  /// The Inbox first, then by key, or as just dragged.
  private func ordered(_ source: [TaskList]) -> [TaskList] {
    let live = source.filter { !deletedLists.contains($0.id) }
    let rank = Dictionary((listOrder ?? []).enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
    return live.sorted { a, b in
      if a.isInbox != b.isInbox { return a.isInbox }
      if let x = rank[a.id], let y = rank[b.id], x != y { return x < y }
      return a.sortKey < b.sortKey
    }
  }

  /// Lists a new task may go to.
  var writableLists: [TaskList] { lists.filter(\.writable) }

  func list(id: String) -> TaskList? { lists.first { $0.id == id } }

  /// Every task the island knows, newest state first: the week, the Inbox
  /// and the other lists' undated tasks, with ticks still in flight applied
  /// and deleted ones gone. (A list's dated tasks come from the week.)
  var rows: [TaskItem] {
    #if DEBUG
      if let fixture { return local(fixture.tasks) }
    #endif
    let undated = listQueries.values.flatMap { ($0.value ?? []).filter { $0.dueMs == nil } }
    return local((planQuery.value ?? []) + (inboxQuery.value ?? []) + undated)
  }

  /// Rows once each, with ticks still in flight applied and deleted ones gone.
  private func local(_ source: [TaskItem]) -> [TaskItem] {
    var seen = Set<String>()
    return source.compactMap { row in
      guard seen.insert(row.id).inserted, !trashed.contains(row.id) else { return nil }
      var row = row
      if let due = placements[row.id]?.due {
        row.dueMs = due.ms
        row.dueAllDay = due.allDay
      }
      if let schedule = scheduleOverrides[row.id] {
        row.scheduledStartMs = schedule?.startMs
        row.scheduledEndMs = schedule?.endMs
      }
      if let done = statusOverrides[row.id] {
        row.status = done ? "completed" : "open"
        if done, row.completedAt == nil { row.completedAt = Date.now.ms }
      }
      return row
    }
  }

  func task(id: String) -> TaskItem? { rows.first { $0.id == id } ?? calendarRows.first { $0.id == id } }

  // MARK: Sections

  struct DaySection: Identifiable, Hashable {
    var day: Date
    var tasks: [TaskItem]
    var id: Double { day.ms }
  }

  struct Sections: Hashable {
    var overdue: [TaskItem] = []
    var today: [TaskItem] = []
    /// The next seven days that have tasks, in order.
    var upcoming: [DaySection] = []
    /// Undated tasks from every list, the Inbox's first, then list by list.
    var undated: [TaskItem] = []
  }

  /// The island's sections as of `now`. Top-level tasks only; a completed
  /// task stays where it was due for the rest of the day it was ticked, so
  /// ticking one never moves it.
  /// `undatedFrom` picks the lists whose undated tasks show.
  func sections(now: Date = .now, zone: WorkingZone, undatedFrom: (TaskList) -> Bool = { _ in true }) -> Sections {
    let today = zone.startOfDay(now)
    let tomorrow = zone.addingDays(1, to: today)
    let lists = lists
    let listOrder = Dictionary(lists.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
    var out = Sections()
    var upcoming: [Date: [TaskItem]] = [:]
    for task in rows where task.parentTaskId == nil {
      if task.isDone {
        guard let done = task.completedAt, done >= today.ms, done < tomorrow.ms else { continue }
      }
      guard let dueMs = task.dueMs else {
        if lists.first(where: { $0.id == task.listId }).map(undatedFrom) ?? true { out.undated.append(task) }
        continue
      }
      let day = taskDueDay(dueMs: dueMs, allDay: task.isAllDay, zone: zone)
      let offset = daysBetween(today, day, zone: zone)
      if offset < 0 {
        out.overdue.append(task)
      } else if offset == 0 {
        out.today.append(task)
      } else if offset <= 7 {
        upcoming[day, default: []].append(task)
      }
    }
    out.overdue.sort(by: Self.dueOrder)
    out.today = placed(out.today.sorted(by: Self.dueOrder))
    out.undated = placed(
      out.undated.sorted { a, b in
        let (orderA, orderB) = (listOrder[a.listId] ?? .max, listOrder[b.listId] ?? .max)
        return orderA != orderB ? orderA < orderB : a.sortKey < b.sortKey
      })
    out.upcoming = upcoming.keys.sorted().map { DaySection(day: $0, tasks: placed(upcoming[$0]!.sorted(by: Self.dueOrder))) }
    return out
  }

  /// `rows` with tasks dropped here but not yet synced moved to where they
  /// were let go.
  private func placed(_ rows: [TaskItem]) -> [TaskItem] {
    guard !placements.isEmpty else { return rows }
    var out = rows
    for (id, placement) in placements {
      guard let from = out.firstIndex(where: { $0.id == id }), out[from].isUntimed else { continue }
      let task = out.remove(at: from)
      if let prev = placement.prev, let index = out.firstIndex(where: { $0.id == prev }) {
        out.insert(task, at: index + 1)
      } else if let next = placement.next, let index = out.firstIndex(where: { $0.id == next }) {
        out.insert(task, at: index)
      } else {
        out.insert(task, at: from)
      }
    }
    return out
  }

  /// Open tasks due today or before: the nav button's count.
  func dueCount(now: Date = .now, zone: WorkingZone) -> Int {
    let sections = sections(now: now, zone: zone)
    return (sections.overdue + sections.today).count { !$0.isDone }
  }

  /// Timed tasks by their time, then all-day ones by date and then in the
  /// order they were dragged into (their sort keys).
  private static func dueOrder(_ a: TaskItem, _ b: TaskItem) -> Bool {
    let aDay = a.isAllDay, bDay = b.isAllDay
    if aDay != bDay { return !aDay }
    if let x = a.dueMs, let y = b.dueMs, x != y { return x < y }
    return a.sortKey < b.sortKey
  }

  // MARK: Lists

  /// Makes a list, in `connectionId`'s app when set, and returns its id.
  @discardableResult
  func createList(name: String, color: String, connectionId: String? = nil) async throws -> String {
    #if DEBUG
      if let fixture { return fixture.createList(name: name, color: color, provider: connectionId == nil ? nil : "todoist") }
    #endif
    return try await Self.call(client, ConvexAPI.createTaskList) {
      var args: [String: ConvexEncodable?] = ["name": name, "color": color]
      if let connectionId { args["connectionId"] = connectionId }
      return args
    }
  }

  /// Renames or recolours a list.
  func updateList(_ list: TaskList, name: String? = nil, color: String? = nil) async throws {
    #if DEBUG
      if let fixture {
        fixture.updateList(list.id, name: name, color: color)
        return
      }
    #endif
    let id = list.id
    let _: IgnoredResult = try await Self.call(client, ConvexAPI.updateTaskList) {
      var args: [String: ConvexEncodable?] = ["listId": id]
      if let name { args["name"] = name }
      if let color { args["color"] = color }
      return args
    }
  }

  /// Puts lists in `order` (ids, the Inbox left out): it shows at once, and
  /// the moved list is keyed between its new neighbours.
  func reorderLists(_ order: [String], moved id: String) async throws {
    let before = listOrder
    listOrder = order
    guard let index = order.firstIndex(of: id) else { return }
    let prev = index > 0 ? order[index - 1] : nil
    let next = index + 1 < order.count ? order[index + 1] : nil
    #if DEBUG
      if let fixture {
        fixture.reorderLists(order)
        listOrder = nil
        return
      }
    #endif
    do {
      let _: IgnoredResult = try await Self.call(client, ConvexAPI.updateTaskList) {
        ["listId": id, "prevListId": prev, "nextListId": next]
      }
      // The lists' new keys arrive with the subscription just behind.
      try? await Task.sleep(for: .seconds(1))
      if listOrder == order { listOrder = nil }
    } catch {
      listOrder = before
      throw error
    }
  }

  /// Deletes a list; its tasks move to the Inbox, or go with it.
  func deleteList(_ list: TaskList, moveTasksToInbox: Bool) async throws {
    deletedLists.insert(list.id)
    #if DEBUG
      if let fixture {
        fixture.deleteList(list.id, moveTasksToInbox: moveTasksToInbox)
        return
      }
    #endif
    let id = list.id
    do {
      let _: IgnoredResult = try await Self.call(client, ConvexAPI.deleteTaskList) {
        ["listId": id, "tasks": moveTasksToInbox ? "moveToInbox" : "delete"]
      }
    } catch {
      deletedLists.remove(list.id)
      throw error
    }
  }

  /// A colour for a new list: the first no list has yet, else the next in turn.
  func nextListColor() -> String {
    let used = Set(lists.map(\.color))
    let hues = TaskList.colors.dropFirst()
    return hues.first { !used.contains($0) } ?? hues[hues.startIndex + lists.count % hues.count]
  }

  // MARK: Writing

  /// Adds a task from a quick-add line. Returns its id.
  @discardableResult
  func create(
    _ parsed: QuickAddResult, listId: String?, parentId: String? = nil, zone: WorkingZone
  ) async throws -> String {
    let listId = parsed.listName.flatMap { name in lists.first { $0.name == name }?.id } ?? listId
    #if DEBUG
      if let fixture { return fixture.create(parsed, listId: listId, parentId: parentId) }
    #endif
    let title = parsed.title
    let due = parsed.dueMs.map { TaskDue(ms: $0, allDay: parsed.dueAllDay) }
    let recurrence = parsed.recurrence
    let tags = parsed.tags
    let priority = parsed.priority
    let zoneId = zone.identifier
    return try await Self.call(client, ConvexAPI.createTask) {
      var args: [String: ConvexEncodable?] = ["title": title]
      if let listId, parentId == nil { args["listId"] = listId }
      if let parentId { args["parentTaskId"] = parentId }
      if let due { args["due"] = ["ms": due.ms, "allDay": due.allDay] as [String: ConvexEncodable?] }
      if due != nil { args["timeZone"] = zoneId }
      if let recurrence { args["recurrence"] = recurrence.map { $0 as ConvexEncodable? } }
      if !tags.isEmpty { args["tags"] = tags.map { $0 as ConvexEncodable? } }
      if priority > 0 { args["priority"] = Double(priority) }
      return args
    }
  }

  /// Ticks a task off or back on. A repeating task moves on to its next
  /// date, and the line above the island says which.
  func setDone(_ task: TaskItem, _ done: Bool, zone: WorkingZone, use24h: Bool) {
    statusOverrides[task.id] = done
    let id = task.id
    let repeats = task.recurrence != nil && done
    Task {
      do {
        #if DEBUG
          if let fixture {
            fixture.setDone(id: id, done)
            try? await Task.sleep(for: .milliseconds(150))
          } else {
            let _: String? = try await Self.call(client, ConvexAPI.setTaskStatus) {
              ["taskId": id, "completed": done]
            }
          }
        #else
          let _: String? = try await Self.call(client, ConvexAPI.setTaskStatus) {
            ["taskId": id, "completed": done]
          }
        #endif
        statusOverrides[id] = nil
        if repeats, let next = self.task(id: id), !next.isDone, let dueMs = next.dueMs {
          let label = taskDueLabel(dueMs: dueMs, allDay: next.isAllDay, now: .now, zone: zone, use24h: use24h)
          announce?("“\(next.title)” is next due \(label.prefix(1).lowercased() + label.dropFirst()).")
        }
      } catch {
        statusOverrides[id] = nil
        announce?(Self.failure(done ? "complete the task" : "reopen the task", error))
      }
    }
  }

  /// Changes a task's fields. Failures are announced.
  func update(_ taskId: String, _ edit: TaskEdit, zone: WorkingZone) {
    #if DEBUG
      if let fixture {
        fixture.update(taskId, edit)
        return
      }
    #endif
    let zoneId = zone.identifier
    Task {
      do {
        let _: IgnoredResult = try await Self.call(client, ConvexAPI.updateTask) {
          var args: [String: ConvexEncodable?] = ["taskId": taskId]
          if let title = edit.title { args["title"] = title }
          if let listId = edit.listId { args["listId"] = listId }
          if let notes = edit.notes { args.updateValue(notes, forKey: "notes") }
          if let priority = edit.priority { args["priority"] = Double(priority) }
          if let due = edit.due {
            args.updateValue(due.map { ["ms": $0.ms, "allDay": $0.allDay] as [String: ConvexEncodable?] }, forKey: "due")
            if due != nil { args["timeZone"] = zoneId }
          }
          if let recurrence = edit.recurrence {
            args.updateValue(recurrence.map { $0.map { $0 as ConvexEncodable? } }, forKey: "recurrence")
          }
          if let tags = edit.tags { args["tags"] = tags.map { $0 as ConvexEncodable? } }
          if let schedule = edit.schedule {
            args.updateValue(
              schedule.map { ["startMs": $0.startMs, "endMs": $0.endMs] as [String: ConvexEncodable?] },
              forKey: "schedule"
            )
          }
          return args
        }
      } catch {
        announce?(Self.failure("save the task", error))
      }
    }
  }

  /// Puts a task dropped in the Tasks panel where it was let go: on `due`'s
  /// day when that is set, and (an untimed one) between `prev` and `next`.
  func place(_ task: TaskItem, due: TaskDue?, prev: String?, next: String?, zone: WorkingZone) {
    let reorder = due.map(\.allDay) ?? task.isUntimed
    placements[task.id] = Placement(due: due, prev: prev, next: next)
    #if DEBUG
      if let fixture {
        if let due { fixture.update(task.id, TaskEdit(due: .some(due))) }
        if reorder { fixture.move(task.id, prev: prev, next: next) }
        placements[task.id] = nil
        return
      }
    #endif
    let zoneId = zone.identifier
    let client = client
    Task {
      // The synced rows have caught up by the time both calls return.
      defer { placements[task.id] = nil }
      do {
        if let due {
          let _: IgnoredResult = try await Self.call(client, ConvexAPI.updateTask) {
            ["taskId": task.id, "due": ["ms": due.ms, "allDay": due.allDay] as [String: ConvexEncodable?], "timeZone": zoneId]
          }
        }
        if reorder {
          let _: IgnoredResult = try await Self.call(client, ConvexAPI.moveTask) {
            ["taskId": task.id, "prevTaskId": prev, "nextTaskId": next]
          }
        }
      } catch {
        announce?(Self.failure("move \(task.title)", error))
      }
    }
  }

  /// The task being dragged out of a list or off a pill, so the grid can
  /// show where it would land before the drop says which task it is.
  @ObservationIgnored var draggingTaskId: String?

  /// Whether a task can be put on the calendar from here.
  func canSchedule(_ task: TaskItem) -> Bool {
    !task.isDone && task.occurrenceOf == nil && list(id: task.listId)?.writable == true
  }

  /// The drag payload for a task, noting it as the one in flight.
  func dragItem(_ task: TaskItem) -> NSItemProvider {
    draggingTaskId = task.id
    return NSItemProvider(object: (Self.dragPrefix + task.id) as NSString)
  }

  static let dragPrefix = "qali-task:"

  /// Puts a task on the calendar at a time, or (nil) takes it off. Throws,
  /// so a dragged block can go back where it was when the save fails.
  func schedule(_ taskId: String, _ schedule: TaskSchedule?) async throws {
    // Shown at once; the synced row has caught up by the time the
    // mutation returns, so the override can go either way.
    scheduleOverrides[taskId] = .some(schedule)
    defer { scheduleOverrides[taskId] = nil }
    #if DEBUG
      if let fixture {
        fixture.update(taskId, TaskEdit(schedule: .some(schedule)))
        return
      }
    #endif
    let _: IgnoredResult = try await Self.call(client, ConvexAPI.updateTask) {
      [
        "taskId": taskId,
        "schedule": schedule.map { ["startMs": $0.startMs, "endMs": $0.endMs] as [String: ConvexEncodable?] },
      ]
    }
  }

  /// Moves a task (and its subtasks) to the Trash.
  func trash(_ taskId: String) async throws {
    #if DEBUG
      if let fixture {
        fixture.trash(taskId)
        return
      }
    #endif
    trashed.insert(taskId)
    do {
      let _: IgnoredResult = try await Self.call(client, ConvexAPI.trashTask) { ["taskId": taskId] }
    } catch {
      trashed.remove(taskId)
      throw error
    }
  }

  /// "Couldn't save the task. This list has no subtasks": what failed, in
  /// the server's words where it gave some.
  static func failure(_ what: String, _ error: Error) -> String {
    "Couldn't \(what). \(bookingErrorMessage(error))"
  }

  /// Runs a mutation off the main actor and decodes its result (the
  /// arguments are built there, as a dictionary of `ConvexEncodable` is not
  /// Sendable).
  private nonisolated static func call<T: Decodable & Sendable>(
    _ client: ConvexClient, _ name: String, _ args: @Sendable () -> [String: ConvexEncodable?]
  ) async throws -> T {
    try await client.mutation(name, with: args())
  }

  /// `call` for an action.
  private nonisolated static func run<T: Decodable & Sendable>(
    _ client: ConvexClient, _ name: String, _ args: @Sendable () -> [String: ConvexEncodable?]
  ) async throws -> T {
    try await client.action(name, with: args())
  }
}
