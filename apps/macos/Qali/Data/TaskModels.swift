import Foundation
import QaliDomain

/// The tasks domain's functions (packages/backend/convex/domains/tasks).
extension ConvexAPI {
  static let listTaskLists = "domains/tasks/queries:listLists"
  static let listTasks = "domains/tasks/queries:listTasks"
  static let getTask = "domains/tasks/queries:getTask"
  static let createTask = "domains/tasks/mutations:createTask"
  static let updateTask = "domains/tasks/mutations:updateTask"
  static let moveTask = "domains/tasks/mutations:moveTask"
  static let setTaskStatus = "domains/tasks/mutations:setTaskStatus"
  static let trashTask = "domains/tasks/mutations:trashTask"
  static let restoreTask = "domains/tasks/mutations:restoreTask"
  static let createTaskList = "domains/tasks/mutations:createList"
  static let updateTaskList = "domains/tasks/mutations:updateList"
  static let deleteTaskList = "domains/tasks/mutations:deleteList"
  static let listTaskConnections = "domains/tasks/connections:listConnections"
  static let listTaskProviders = "domains/tasks/connections:listProviders"
  static let connectTaskAccounts = "domains/tasks/connections:connectTaskAccounts"
  static let syncTaskConnection = "domains/tasks/connections:syncConnection"
  static let disconnectTaskConnection = "domains/tasks/connections:disconnectConnection"
}

/// A to-do app that can be connected (`listProviders`).
nonisolated struct TaskProvider: Decodable, Hashable, Identifiable, Sendable {
  /// "todoist".
  var id: String
  var name: String
  /// False where the deployment has no OAuth credentials for it. A backend
  /// from before the flag existed leaves it out; it then counts as true.
  var connectable: Bool

  init(id: String, name: String, connectable: Bool) {
    self.id = id
    self.name = name
    self.connectable = connectable
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    name = try container.decode(String.self, forKey: .name)
    connectable = try container.decodeIfPresent(Bool.self, forKey: .connectable) ?? true
  }

  private enum CodingKeys: String, CodingKey { case id, name, connectable }
}

/// A connected to-do app account (`listConnections`).
nonisolated struct TaskConnection: Decodable, Hashable, Identifiable, Sendable {
  var id: String
  var provider: String
  var providerName: String
  var displayName: String?
  /// "active" | "paused" | "error".
  var status: String
  var lastError: String?
  var lastSyncAt: Double?

  enum CodingKeys: String, CodingKey {
    case id = "_id"
    case provider, providerName, displayName, status, lastError, lastSyncAt
  }
}

nonisolated struct ConnectTaskAccountsResult: Decodable, Sendable {
  var created: Double
}

/// What a list's fields can hold (`TaskCapabilities`): a synced list holds
/// only what its app does.
nonisolated struct TaskCapabilities: Codable, Hashable, Sendable {
  var dueTime: Bool
  var priority: Bool
  var tags: Bool
  /// "native" | "checklist" | "none".
  var subtasks: String
  var recurrence: Bool
  var maxReminders: Double
  var richNotes: Bool
  var manageLists: Bool

  static let qali = TaskCapabilities(
    dueTime: true, priority: true, tags: true, subtasks: "native", recurrence: true,
    maxReminders: 5, richNotes: true, manageLists: true
  )

  var hasSubtasks: Bool { subtasks != "none" }
}

/// One row of `listLists`.
nonisolated struct TaskList: Codable, Hashable, Identifiable, Sendable {
  var id: String
  var name: String
  /// "neutral" or a hue "1"…"8".
  var color: String
  var sortKey: String
  var isInbox: Bool
  /// False for a synced list the account may only tick off.
  var writable: Bool
  /// The app a synced list lives in ("todoist"); nil for Qali's own.
  var provider: String?
  var capabilities: TaskCapabilities

  enum CodingKeys: String, CodingKey {
    case id = "_id"
    case name, color, sortKey, isInbox, writable, provider, capabilities
  }

  /// The colours a list can take (the backend's TASK_LIST_COLORS), in the
  /// order the picker shows them.
  static let colors = ["neutral", "1", "2", "3", "4", "5", "6", "7", "8"]
  /// The backend's MAX_LIST_NAME_LENGTH.
  static let maxNameLength = 80

  /// The name can be changed here: not the Inbox's, nor a synced list's
  /// whose app keeps its own names.
  var canRename: Bool { !isInbox && writable && capabilities.manageLists }
  /// The list can be deleted here (its tasks moved to the Inbox or deleted).
  var canDelete: Bool { !isInbox && writable && capabilities.manageLists }

  static func colorKey(_ color: String) -> EventPaletteKey {
    Int(color).flatMap { (1...8).contains($0) ? EventPaletteKey(rawValue: "--event-\($0)") : nil } ?? .neutral
  }

  var colorKey: EventPaletteKey { Self.colorKey(color) }

  /// "Todoist" for a synced list, nil for Qali's own.
  var providerName: String? {
    provider.map { $0 == "todoist" ? "Todoist" : $0.prefix(1).uppercased() + $0.dropFirst() }
  }
}

/// A task row (`tasks`), with the fields the app reads.
nonisolated struct TaskItem: Codable, Hashable, Identifiable, Sendable {
  var id: String
  var listId: String
  var parentTaskId: String?
  var title: String
  var notes: String?
  /// "open" | "completed".
  var status: String
  var completedAt: Double?
  /// 0 (none) … 3 (high).
  var priority: Double
  var tags: [String]
  /// Timed: the instant. All-day: the date's UTC midnight.
  var dueMs: Double?
  var dueAllDay: Bool?
  var timeZone: String?
  var recurrence: [String]?
  var sortKey: String
  var scheduledStartMs: Double?
  var scheduledEndMs: Double?
  /// Set on a recurring task's record of one completed occurrence.
  var occurrenceOf: String?
  var subtaskCount: Double?
  var subtaskDoneCount: Double?
  var createdAt: Double

  enum CodingKeys: String, CodingKey {
    case id = "_id"
    case listId, parentTaskId, title, notes, status, completedAt, priority, tags, dueMs, dueAllDay
    case timeZone, recurrence, sortKey, scheduledStartMs, scheduledEndMs, occurrenceOf
    case subtaskCount, subtaskDoneCount, createdAt
  }

  var isDone: Bool { status == "completed" }
  /// The time block, when the task has one.
  var schedule: TaskSchedule? {
    guard let start = scheduledStartMs, let end = scheduledEndMs, end > start else { return nil }
    return TaskSchedule(startMs: start, endMs: end)
  }
  var isAllDay: Bool { dueAllDay ?? true }
  /// Undated, or due on a day rather than at a time: ordered by hand.
  var isUntimed: Bool { dueMs == nil || isAllDay }
}

/// `getTask`: a task with its subtasks.
nonisolated struct TaskDetail: Codable, Hashable, Sendable {
  var task: TaskItem
  var subtasks: [TaskItem]
  var parentTitle: String?
}

/// A due date as the backend takes it.
nonisolated struct TaskDue: Hashable, Sendable {
  var ms: Double
  var allDay: Bool
}

/// A task's time block on the calendar.
nonisolated struct TaskSchedule: Hashable, Sendable {
  var startMs: Double
  var endMs: Double
}

/// The fields an edit changes; a nil field is left alone, and `.some(nil)`
/// clears it.
nonisolated struct TaskEdit: Sendable {
  var title: String?
  var listId: String?
  var notes: String??
  var priority: Int?
  var due: TaskDue??
  var recurrence: [String]??
  var tags: [String]?
  var schedule: TaskSchedule??
}
