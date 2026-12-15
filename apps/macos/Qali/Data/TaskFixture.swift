#if DEBUG
  import Foundation
  import Observation
  import QaliDomain

  /// `-QaliFixture tasks`: lists and tasks held in memory, so the island's
  /// Tasks faces can be seen and used without the tasks backend. Edits change
  /// them in place; a repeating task moves on when ticked, roughly as the
  /// server does.
  @Observable
  final class TaskFixture {
    var lists: [TaskList]
    var tasks: [TaskItem]
    private var nextId = 100

    static func make() -> TaskFixture? {
      let kinds = UserDefaults.standard.string(forKey: "QaliFixture")?.split(separator: ",") ?? []
      guard kinds.contains("tasks") else { return nil }
      return TaskFixture()
    }

    /// `-QaliTodoist connected|error` adds a Todoist connection for
    /// Settings captures.
    var connections: [TaskConnection] {
      switch UserDefaults.standard.string(forKey: "QaliTodoist") {
      case "connected":
        [TaskConnection(id: "c1", provider: "todoist", providerName: "Todoist", displayName: "sam@example.com",
                        status: "active", lastSyncAt: (Date.now.timeIntervalSince1970 - 180) * 1000)]
      case "error":
        [TaskConnection(id: "c1", provider: "todoist", providerName: "Todoist", displayName: "sam@example.com",
                        status: "error", lastError: "Todoist needs you to sign in again")]
      default: []
      }
    }

    private init() {
      let zone = WorkingZone(.current)
      let today = zone.startOfDay(.now)
      func day(_ offset: Int) -> Double { utcMidnight(of: zone.addingDays(offset, to: today), zone: zone) }
      func at(_ offset: Int, _ hour: Int, _ minute: Int = 0) -> Double {
        zone.calendar.date(byAdding: DateComponents(day: offset, hour: hour, minute: minute), to: today)!.ms
      }
      let todoist = TaskCapabilities(
        dueTime: true, priority: true, tags: true, subtasks: "native", recurrence: true,
        maxReminders: 0, richNotes: false, manageLists: true
      )
      lists = [
        TaskList(id: "inbox", name: "Inbox", color: "neutral", sortKey: "a0", isInbox: true, writable: true, capabilities: .qali),
        TaskList(id: "work", name: "Work", color: "6", sortKey: "a1", isInbox: false, writable: true, capabilities: .qali),
        TaskList(id: "personal", name: "Personal", color: "4", sortKey: "a2", isInbox: false, writable: true, capabilities: .qali),
        TaskList(id: "travel", name: "Travel", color: "2", sortKey: "a3", isInbox: false, writable: true, provider: "todoist", capabilities: todoist),
        TaskList(id: "home", name: "Home", color: "5", sortKey: "a4", isInbox: false, writable: true, provider: "todoist", capabilities: todoist),
        TaskList(id: "flat", name: "Flat 4B", color: "8", sortKey: "a5", isInbox: false, writable: false, provider: "todoist", capabilities: todoist),
      ]
      func task(
        _ id: String, _ title: String, list: String, due: Double? = nil, allDay: Bool = true, priority: Double = 0,
        done: Bool = false, parent: String? = nil, tags: [String] = [], repeats: String? = nil, notes: String? = nil,
        subtasks: (Double, Double)? = nil, key: String
      ) -> TaskItem {
        TaskItem(
          id: id, listId: list, parentTaskId: parent, title: title, notes: notes, status: done ? "completed" : "open",
          completedAt: done ? Date.now.ms - 3_600_000 : nil, priority: priority, tags: tags, dueMs: due,
          dueAllDay: due == nil ? nil : allDay, recurrence: repeats.map { ["RRULE:\($0)"] }, sortKey: key,
          subtaskCount: subtasks?.0, subtaskDoneCount: subtasks?.1, createdAt: Date.now.ms
        )
      }
      tasks = [
        task("t1", "Renew passport", list: "personal", due: day(-1), priority: 2, key: "a1"),
        task("t2", "Send invoice to Northwind", list: "work", due: day(0), priority: 3, key: "a2"),
        task("t3", "Review PR #118", list: "work", due: at(0, 10, 30), allDay: false, done: true, key: "a3"),
        task("t4", "Reply to Ana", list: "work", due: day(0), key: "a4"),
        task(
          "t5", "Book flights to Lisbon", list: "travel", due: day(0), priority: 3, tags: ["trip", "family"],
          notes: "14 – 18 Jan. Aisle seats, one checked bag.", subtasks: (3, 1), key: "a5"
        ),
        task("t5a", "Check dates with Mum", list: "travel", done: true, parent: "t5", key: "b1"),
        task("t5b", "Compare TAP and easyJet", list: "travel", parent: "t5", key: "b2"),
        task("t5c", "Pick seats", list: "travel", parent: "t5", key: "b3"),
        task("t6", "Water the plants", list: "home", due: at(0, 18), allDay: false, repeats: "FREQ=WEEKLY;BYDAY=MO,TH", key: "a6"),
        task("t7", "Write Q1 plan", list: "work", due: day(1), priority: 2, tags: ["deep-work"], key: "a7"),
        task("t8", "Pay the cleaner", list: "flat", due: day(2), key: "a8"),
        task("t9", "Quarterly review prep", list: "work", due: day(4), repeats: "FREQ=MONTHLY", key: "a9"),
        task("t12", "Submit expenses", list: "work", due: at(0, 17), allDay: false, priority: 2, key: "a12"),
        task("t13", "Call Mum", list: "personal", due: at(1, 11, 30), allDay: false, key: "a13"),
        task("t14", "Send deck to Lena", list: "work", due: at(-1, 9), allDay: false, key: "a14"),
        task("t15", "Pick up dry cleaning", list: "personal", due: at(2, 16), allDay: false, key: "a15"),
        task("t16", "Book the dentist", list: "home", due: at(2, 16), allDay: false, key: "a16"),
        task("t17", "Draft the Q1 roadmap", list: "work", priority: 2, key: "a17"),
        task("t18", "Inbox zero", list: "work", done: true, key: "a18"),
        // Undated in a Todoist list: off under No date until switched on.
        task("t19", "Try the kayak tour", list: "travel", key: "a19"),
        task("t10", "Groceries", list: "inbox", key: "a10"),
        task("t11", "Call the bank about the card", list: "inbox", key: "a11"),
      ]
      scheduleSamples(today: today, zone: zone)
    }

    /// Blocks on the calendar for a couple of the samples.
    private func scheduleSamples(today: Date, zone: WorkingZone) {
      func at(_ offset: Int, _ hour: Double) -> Double {
        zone.addingDays(offset, to: today).ms + hour * 3_600_000
      }
      for (id, day, from, to) in [("t17", 0, 15.0, 16.5), ("t18", 0, 8.5, 9.0), ("t7", 1, 10.0, 12.0)] {
        guard let index = tasks.firstIndex(where: { $0.id == id }) else { continue }
        tasks[index].scheduledStartMs = at(day, from)
        tasks[index].scheduledEndMs = at(day, to)
      }
    }

    /// Moves a task between two others, as moveTask does: the samples are
    /// put in key order with it moved, then numbered afresh.
    func move(_ id: String, prev: String?, next: String?) {
      var order = tasks.sorted { $0.sortKey < $1.sortKey }.map(\.id)
      guard let from = order.firstIndex(of: id) else { return }
      order.remove(at: from)
      if let prev, let index = order.firstIndex(of: prev) {
        order.insert(id, at: index + 1)
      } else if let next, let index = order.firstIndex(of: next) {
        order.insert(id, at: index)
      } else {
        order.insert(id, at: from)
      }
      for (rank, taskId) in order.enumerated() {
        if let index = tasks.firstIndex(where: { $0.id == taskId }) {
          tasks[index].sortKey = String(format: "k%04d", rank)
        }
      }
    }

    func createList(name: String, color: String, provider: String?) -> String {
      nextId += 1
      let id = "l\(nextId)"
      let key = (lists.map(\.sortKey).max() ?? "a") + "1"
      lists.append(TaskList(
        id: id, name: name, color: color, sortKey: key, isInbox: false, writable: true, provider: provider,
        capabilities: .qali
      ))
      return id
    }

    func updateList(_ id: String, name: String?, color: String?) {
      guard let index = lists.firstIndex(where: { $0.id == id }) else { return }
      if let name { lists[index].name = name }
      if let color { lists[index].color = color }
    }

    func reorderLists(_ order: [String]) {
      for (rank, id) in order.enumerated() {
        if let index = lists.firstIndex(where: { $0.id == id }) { lists[index].sortKey = String(format: "a%04d", rank) }
      }
    }

    func deleteList(_ id: String, moveTasksToInbox: Bool) {
      lists.removeAll { $0.id == id }
      if moveTasksToInbox {
        for index in tasks.indices where tasks[index].listId == id { tasks[index].listId = "inbox" }
      } else {
        tasks.removeAll { $0.listId == id }
      }
    }

    func create(_ parsed: QuickAddResult, listId: String?, parentId: String?) -> String {
      nextId += 1
      let id = "f\(nextId)"
      let parent = parentId.flatMap { id in tasks.first { $0.id == id } }
      let row = TaskItem(
        id: id, listId: parent?.listId ?? listId ?? "inbox", parentTaskId: parentId, title: parsed.title,
        status: "open", priority: Double(parsed.priority), tags: parsed.tags, dueMs: parsed.dueMs,
        dueAllDay: parsed.dueMs == nil ? nil : parsed.dueAllDay, recurrence: parsed.recurrence,
        sortKey: parentId == nil ? "a0\(1000 - nextId)" : "z\(nextId)", createdAt: Date.now.ms
      )
      tasks.append(row)
      if let parentId { recount(parentId) }
      return id
    }

    func setDone(id: String, _ done: Bool) {
      guard let index = tasks.firstIndex(where: { $0.id == id }) else { return }
      var task = tasks[index]
      if done, let rule = task.recurrence?.first, let due = task.dueMs {
        // Keep a record of this one and move the task on.
        nextId += 1
        var record = task
        record.id = "f\(nextId)"
        record.status = "completed"
        record.completedAt = Date.now.ms
        record.occurrenceOf = task.id
        record.recurrence = nil
        tasks.append(record)
        let zone = WorkingZone(.current)
        let days = rule.contains("DAILY") ? 1 : rule.contains("MONTHLY") ? 30 : rule.contains("YEARLY") ? 365 : 7
        let instant = task.isAllDay ? fromUtcMidnight(due, zone: zone) : due
        let next = zone.addingDays(days, to: Date(ms: instant))
        task.dueMs = task.isAllDay ? utcMidnight(of: next, zone: zone) : next.ms
      } else {
        task.status = done ? "completed" : "open"
        task.completedAt = done ? Date.now.ms : nil
      }
      tasks[index] = task
      if let parent = task.parentTaskId { recount(parent) }
    }

    func update(_ id: String, _ edit: TaskEdit) {
      guard let index = tasks.firstIndex(where: { $0.id == id }) else { return }
      var task = tasks[index]
      if let title = edit.title { task.title = title }
      if let listId = edit.listId {
        task.listId = listId
        for sub in tasks.indices where tasks[sub].parentTaskId == id { tasks[sub].listId = listId }
      }
      if let notes = edit.notes { task.notes = notes }
      if let priority = edit.priority { task.priority = Double(priority) }
      if let due = edit.due {
        task.dueMs = due?.ms
        task.dueAllDay = due?.allDay
        if due == nil, edit.recurrence == nil { task.recurrence = nil }
      }
      if let recurrence = edit.recurrence { task.recurrence = recurrence }
      if let tags = edit.tags { task.tags = tags }
      if let schedule = edit.schedule {
        task.scheduledStartMs = schedule?.startMs
        task.scheduledEndMs = schedule?.endMs
      }
      tasks[index] = task
    }

    func trash(_ id: String) {
      let parent = tasks.first { $0.id == id }?.parentTaskId
      tasks.removeAll { $0.id == id || $0.parentTaskId == id }
      if let parent { recount(parent) }
    }

    func detail(_ id: String) -> TaskDetail? {
      guard let task = tasks.first(where: { $0.id == id }) else { return nil }
      let subtasks = tasks.filter { $0.parentTaskId == id }.sorted { $0.sortKey < $1.sortKey }
      return TaskDetail(task: task, subtasks: subtasks, parentTitle: tasks.first { $0.id == task.parentTaskId }?.title)
    }

    private func recount(_ parentId: String) {
      guard let index = tasks.firstIndex(where: { $0.id == parentId }) else { return }
      let subs = tasks.filter { $0.parentTaskId == parentId }
      tasks[index].subtaskCount = Double(subs.count)
      tasks[index].subtaskDoneCount = Double(subs.count { $0.isDone })
    }
  }
#endif
