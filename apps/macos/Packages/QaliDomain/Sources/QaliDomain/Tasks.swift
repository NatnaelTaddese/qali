import Foundation

// Task dates and quick add. A task's due date is either an instant (a timed
// due) or a calendar date stored as that date's UTC midnight (an all-day
// due), as in packages/domain/src/tasks/model.ts.

/// The UTC midnight of `date`'s calendar day in `zone`: how an all-day due
/// date is stored.
public func utcMidnight(of date: Date, zone: WorkingZone) -> Double {
  let parts = zone.calendar.dateComponents([.year, .month, .day], from: date)
  var utc = Calendar(identifier: .gregorian)
  utc.timeZone = TimeZone(identifier: "UTC")!
  return utc.date(from: DateComponents(year: parts.year, month: parts.month, day: parts.day))!.ms
}

/// The start of the day, in `zone`, a task is due on.
public func taskDueDay(dueMs: Double, allDay: Bool, zone: WorkingZone) -> Date {
  let instant = allDay ? fromUtcMidnight(dueMs, zone: zone) : dueMs
  return zone.startOfDay(Date(ms: instant))
}

/// Whole days from `today` to `day`, both starts of days in `zone`.
public func daysBetween(_ today: Date, _ day: Date, zone: WorkingZone) -> Int {
  zone.calendar.dateComponents([.day], from: today, to: day).day ?? 0
}

/// A due date the way a task row says it: "Today", "Tomorrow", "Yesterday",
/// a weekday within the coming week, else "Mon 15 Dec" (with the year when
/// it differs); a timed due adds its time.
public func taskDueLabel(
  dueMs: Double, allDay: Bool, now: Date, zone: WorkingZone, use24h: Bool, withTime: Bool = true
) -> String {
  let day = taskDueDay(dueMs: dueMs, allDay: allDay, zone: zone)
  let offset = daysBetween(zone.startOfDay(now), day, zone: zone)
  let dayText: String =
    switch offset {
    case 0: "Today"
    case 1: "Tomorrow"
    case -1: "Yesterday"
    case 2...6: zone.format(day, "EEEE")
    default: zone.format(day, zone.isSameYear(day, now) ? "EEE d MMM" : "EEE d MMM yyyy")
    }
  guard !allDay, withTime else { return dayText }
  return "\(dayText), \(zone.format(Date(ms: dueMs), timePattern(use24h: use24h)))"
}

// MARK: - Quick add

/// What a quick-add line says beyond its title: "Call Sam fri 3pm #home @calls !"
/// is "Call Sam", due Friday at 3 PM, in the Home list, tagged "calls", high
/// priority. Each piece the parser reads becomes a token the field shows as a
/// chip, so nothing is taken silently; the words are removed from the title.
public struct QuickAddResult: Equatable, Sendable {
  public enum Token: Equatable, Sendable {
    case due(String)
    case repeats(String)
    case list(String)
    /// A `#word` that names no list, when the caller makes new ones.
    case newList(String)
    case tag(String)
    case priority(Int)

    public var label: String {
      switch self {
      case .due(let text): text
      case .repeats(let text): text
      case .list(let name): name
      case .newList(let name): "New list: \(name)"
      case .tag(let tag): "@\(tag)"
      case .priority(let level): level >= 3 ? "High priority" : level == 2 ? "Medium priority" : "Low priority"
      }
    }
  }

  public var title: String
  /// Timed: the instant. All-day: the date's UTC midnight.
  public var dueMs: Double?
  public var dueAllDay = true
  /// RRULE lines, anchored on the due date.
  public var recurrence: [String]?
  /// The name of the list a `#word` matched, as the caller gave it.
  public var listName: String?
  /// A list to make for the task: the first `#word` that matched none (with
  /// a letter in it, so "#42" stays a number), tidied into a name.
  public var newListName: String?
  public var tags: [String] = []
  /// 0 (none) … 3 (high), the backend's scale.
  public var priority = 0
  public var tokens: [Token] = []

  /// A bare title, nothing read from it.
  public init(title: String) {
    self.title = title
  }
}

public enum TaskQuickAdd {
  private static let weekdays: [(names: [String], weekday: Int, code: String, short: String)] = [
    (["sunday", "sun"], 1, "SU", "Sun"),
    (["monday", "mon"], 2, "MO", "Mon"),
    (["tuesday", "tues", "tue"], 3, "TU", "Tue"),
    (["wednesday", "wed"], 4, "WE", "Wed"),
    (["thursday", "thurs", "thur", "thu"], 5, "TH", "Thu"),
    (["friday", "fri"], 6, "FR", "Fri"),
    (["saturday", "sat"], 7, "SA", "Sat"),
  ]
  private static let months = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
  ]
  private static let dayPattern =
    "(?:monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)"
  private static let monthPattern =
    "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"

  /// Reads `text` as of `now` in `zone`. `lists` are the names a `#word` may
  /// pick (matched ignoring case, spaces and dashes); a `#word` that names
  /// none stays in the title, unless `offersNewList`, when the first such one
  /// becomes `newListName`.
  public static func parse(
    _ text: String, now: Date, zone: WorkingZone, lists: [String] = [], use24h: Bool = false,
    offersNewList: Bool = false
  ) -> QuickAddResult {
    var work = text
    var result = QuickAddResult(title: "")
    let today = zone.startOfDay(now)

    var day: Date?
    var time: (hour: Int, minute: Int)?
    var repeatRule: String?
    var repeatLabel: String?
    /// Weekdays a weekly repeat falls on, for its first date.
    var repeatDays: [Int] = []

    /// Finds the first match of `pattern`, blanks it out of `work` and hands
    /// its capture groups to `read` (nil for a group that didn't take part).
    func take(_ pattern: String, _ read: ([String?]) -> Bool) {
      guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return }
      var searchFrom = work.startIndex
      while searchFrom < work.endIndex {
        let range = NSRange(searchFrom..<work.endIndex, in: work)
        guard let match = regex.firstMatch(in: work, range: range), let whole = Range(match.range, in: work) else {
          return
        }
        let groups = (0..<match.numberOfRanges).map { index -> String? in
          Range(match.range(at: index), in: work).map { String(work[$0]) }
        }
        if read(groups) {
          work.replaceSubrange(whole, with: String(repeating: " ", count: work[whole].count))
          return
        }
        searchFrom = whole.upperBound
      }
    }

    func weekday(named name: String) -> (weekday: Int, code: String, short: String)? {
      let lower = name.lowercased()
      return weekdays.first { $0.names.contains(lower) }.map { ($0.weekday, $0.code, $0.short) }
    }

    /// The next `weekday` on or after `from`.
    func upcoming(_ weekday: Int, from: Date) -> Date {
      let current = zone.calendar.component(.weekday, from: from)
      return zone.addingDays((weekday - current + 7) % 7, to: from)
    }

    // Repeats first: "every mon" must not leave "mon" for the date reader.
    take("(?<![\\w@#])every\\s+(other\\s+)?(day|weekday|week|month|year|\(dayPattern)(?:\\s*(?:,|and|&)\\s*\(dayPattern))*)\\b") {
      groups in
      let other = groups[1] != nil
      let what = groups[2]!.lowercased()
      let interval = other ? ";INTERVAL=2" : ""
      let every = other ? "Every other" : "Every"
      switch what {
      case "day":
        repeatRule = "FREQ=DAILY\(interval)"
        repeatLabel = other ? "Every other day" : "Every day"
      case "weekday":
        guard !other else { return false }
        repeatRule = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"
        repeatLabel = "Every weekday"
        repeatDays = [2, 3, 4, 5, 6]
      case "week", "month", "year":
        let freq = ["week": "WEEKLY", "month": "MONTHLY", "year": "YEARLY"][what]!
        repeatRule = "FREQ=\(freq)\(interval)"
        repeatLabel = "\(every) \(what)"
      default:
        let names = what.split(whereSeparator: { ", &".contains($0) }).map(String.init).filter { $0 != "and" && !$0.isEmpty }
        let days = names.compactMap(weekday(named:))
        guard !days.isEmpty else { return false }
        let sorted = days.sorted { ($0.weekday + 5) % 7 < ($1.weekday + 5) % 7 }
        var seen = Set<Int>()
        let unique = sorted.filter { seen.insert($0.weekday).inserted }
        repeatRule = "FREQ=WEEKLY\(interval);BYDAY=\(unique.map(\.code).joined(separator: ","))"
        repeatLabel = "\(every) \(unique.map(\.short).joined(separator: ", "))"
        repeatDays = unique.map(\.weekday)
      }
      return true
    }
    if repeatRule == nil {
      take("(?<![\\w@#])(daily|weekly|monthly|yearly)\\b") { groups in
        let word = groups[1]!.lowercased()
        let freq = ["daily": "DAILY", "weekly": "WEEKLY", "monthly": "MONTHLY", "yearly": "YEARLY"][word]!
        repeatRule = "FREQ=\(freq)"
        repeatLabel = ["daily": "Every day", "weekly": "Every week", "monthly": "Every month", "yearly": "Every year"][word]
        return true
      }
    }

    // Dates.
    take("(?<![\\w@#])(today|tod|tonight|tomorrow|tmrw|tmr)\\b") { groups in
      let word = groups[1]!.lowercased()
      day = word.hasPrefix("to") && !word.hasPrefix("tom") ? today : zone.addingDays(1, to: today)
      if word == "tonight", time == nil { time = (19, 0) }
      return true
    }
    if day == nil {
      take("(?<![\\w@#])in\\s+(\\d{1,3})\\s+(days?|weeks?)\\b") { groups in
        guard let count = Int(groups[1]!) else { return false }
        let weeks = groups[2]!.lowercased().hasPrefix("week")
        day = zone.addingDays(weeks ? count * 7 : count, to: today)
        return true
      }
    }
    if day == nil {
      take("(?<![\\w@#])next\\s+week\\b") { _ in
        // The coming Monday, a week's start for planning.
        day = upcoming(2, from: zone.addingDays(1, to: today))
        return true
      }
    }
    if day == nil {
      take("(?<![\\w@#])(?:on\\s+)?(next\\s+)?(\(dayPattern))\\b") { groups in
        guard let found = weekday(named: groups[2]!) else { return false }
        let from = groups[1] != nil ? zone.addingDays(1, to: today) : today
        day = upcoming(found.weekday, from: from)
        return true
      }
    }
    if day == nil {
      func monthDay(month: String, dayOfMonth: String) -> Bool {
        guard
          let index = months.firstIndex(where: { month.lowercased().hasPrefix($0) }),
          let number = Int(dayOfMonth), (1...31).contains(number)
        else { return false }
        let year = zone.calendar.component(.year, from: today)
        for candidate in [year, year + 1] {
          let parts = DateComponents(year: candidate, month: index + 1, day: number)
          guard parts.isValidDate(in: zone.calendar), let date = zone.calendar.date(from: parts) else { continue }
          if date >= today {
            day = date
            return true
          }
        }
        return false
      }
      take("(?<![\\w@#])(?:on\\s+)?(\(monthPattern))\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b") { groups in
        monthDay(month: groups[1]!, dayOfMonth: groups[2]!)
      }
      if day == nil {
        take("(?<![\\w@#])(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(\(monthPattern))\\b") { groups in
          monthDay(month: groups[2]!, dayOfMonth: groups[1]!)
        }
      }
    }

    // Times: "3pm", "3:30 pm", "at 15:00".
    take("(?<![\\w@#:])(?:at\\s+)?(\\d{1,2})(?::([0-5]\\d))?\\s*(am|pm)\\b") { groups in
      guard var hour = Int(groups[1]!), (1...12).contains(hour) else { return false }
      let pm = groups[3]!.lowercased().hasPrefix("p")
      if hour == 12 { hour = 0 }
      time = (hour + (pm ? 12 : 0), Int(groups[2] ?? "0") ?? 0)
      return true
    }
    if time == nil {
      take("(?<![\\w@#:])(?:at\\s+)?([01]?\\d|2[0-3]):([0-5]\\d)\\b") { groups in
        time = (Int(groups[1]!)!, Int(groups[2]!)!)
        return true
      }
    }

    // Priority: "!" (or "!!", "!!!") is high; p1…p3 as in Todoist.
    take("(?<![\\w!])(!{1,3})(?![\\w!])") { _ in
      result.priority = 3
      return true
    }
    if result.priority == 0 {
      take("(?<![\\w@#])p([1-3])\\b") { groups in
        result.priority = 4 - Int(groups[1]!)!
        return true
      }
    }

    // A list by name.
    let wanted = Dictionary(lists.map { (listKey($0), $0) }, uniquingKeysWith: { first, _ in first })
    take("(?<![\\w@#])#([\\p{L}\\p{N}_-]+)") { groups in
      guard let name = wanted[listKey(groups[1]!)] else { return false }
      result.listName = name
      return true
    }
    if offersNewList, result.listName == nil {
      take("(?<![\\w@#])#([\\p{L}\\p{N}_-]*\\p{L}[\\p{L}\\p{N}_-]*)") { groups in
        result.newListName = listName(fromHash: groups[1]!)
        return true
      }
    }

    // Tags, every one.
    while true {
      var found = false
      take("(?<![\\w@#])@([\\p{L}\\p{N}_-]+)") { groups in
        let tag = groups[1]!.lowercased()
        if !result.tags.contains(tag) { result.tags.append(tag) }
        found = true
        return true
      }
      if !found { break }
    }

    // A repeat with no date of its own starts on its first day.
    if day == nil, repeatRule != nil {
      day = repeatDays.isEmpty ? today : repeatDays.map { upcoming($0, from: today) }.min()
    }
    // A time with no date is today's.
    if day == nil, time != nil { day = today }

    if let day {
      if let time {
        let parts = zone.calendar.dateComponents([.year, .month, .day], from: day)
        let instant = zone.calendar.date(
          from: DateComponents(year: parts.year, month: parts.month, day: parts.day, hour: time.hour, minute: time.minute)
        )!
        result.dueMs = instant.ms
        result.dueAllDay = false
      } else {
        result.dueMs = utcMidnight(of: day, zone: zone)
        result.dueAllDay = true
      }
      result.tokens.append(
        .due(taskDueLabel(dueMs: result.dueMs!, allDay: result.dueAllDay, now: now, zone: zone, use24h: use24h))
      )
    }
    if let repeatRule, let repeatLabel {
      result.recurrence = ["RRULE:\(repeatRule)"]
      result.tokens.append(.repeats(repeatLabel))
    }
    if let listName = result.listName { result.tokens.append(.list(listName)) }
    if let newListName = result.newListName { result.tokens.append(.newList(newListName)) }
    for tag in result.tags { result.tokens.append(.tag(tag)) }
    if result.priority > 0 { result.tokens.append(.priority(result.priority)) }

    result.title = work.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return result
  }

  /// "#side-project" as a list name: "Side project". Dashes and underscores
  /// become spaces and the first letter is capitalised; the rest is kept as
  /// typed, so "#NYC" stays "NYC".
  static func listName(fromHash word: String) -> String {
    let spaced = word.replacingOccurrences(of: "[-_]+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespaces)
    return spaced.prefix(1).uppercased() + spaced.dropFirst()
  }

  /// A list name as a `#word` can spell it: no case, spaces or dashes.
  static func listKey(_ name: String) -> String {
    name.lowercased().filter { !$0.isWhitespace && $0 != "-" && $0 != "_" }
  }
}
