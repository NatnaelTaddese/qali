import Foundation
import Testing
@testable import QaliDomain

@Suite struct TaskQuickAddTests {
  let zone = WorkingZone(identifier: "Europe/Berlin")!
  /// Friday 11 December 2026, 10:24 in Berlin.
  var now: Date { zone.calendar.date(from: DateComponents(year: 2026, month: 12, day: 11, hour: 10, minute: 24))! }

  func utc(_ year: Int, _ month: Int, _ day: Int) -> Double {
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(identifier: "UTC")!
    return utc.date(from: DateComponents(year: year, month: month, day: day))!.ms
  }

  func local(_ month: Int, _ day: Int, _ hour: Int, _ minute: Int = 0, year: Int = 2026) -> Double {
    zone.calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!.ms
  }

  func parse(_ text: String, lists: [String] = []) -> QuickAddResult {
    TaskQuickAdd.parse(text, now: now, zone: zone, lists: lists)
  }

  @Test func plainTextIsAllTitle() {
    let result = parse("  Buy   milk ")
    #expect(result.title == "Buy milk")
    #expect(result.dueMs == nil)
    #expect(result.tokens.isEmpty)
  }

  @Test func readsAWeekdayAndATime() {
    let result = parse("Call Sam fri 3pm")
    #expect(result.title == "Call Sam")
    // Today is a Friday: "fri" is today.
    #expect(result.dueMs == local(12, 11, 15))
    #expect(result.dueAllDay == false)
    #expect(result.tokens == [.due("Today, 3:00 PM")])
  }

  @Test func nextWeekdaySkipsToday() {
    #expect(parse("Pay rent next fri").dueMs == utc(2026, 12, 18))
    #expect(parse("Pay rent on mon").dueMs == utc(2026, 12, 14))
  }

  @Test func readsRelativeDays() {
    #expect(parse("x tomorrow").dueMs == utc(2026, 12, 12))
    #expect(parse("x tmr").dueMs == utc(2026, 12, 12))
    #expect(parse("x today").dueMs == utc(2026, 12, 11))
    #expect(parse("x in 3 days").dueMs == utc(2026, 12, 14))
    #expect(parse("x in 2 weeks").dueMs == utc(2026, 12, 25))
    #expect(parse("x next week").dueMs == utc(2026, 12, 14))
    let tonight = parse("Film tonight")
    #expect(tonight.title == "Film")
    #expect(tonight.dueMs == local(12, 11, 19))
  }

  @Test func readsMonthDaysRollingIntoNextYear() {
    #expect(parse("Dentist dec 15").dueMs == utc(2026, 12, 15))
    #expect(parse("Dentist 3rd jan").dueMs == utc(2027, 1, 3))
    #expect(parse("Taxes April 30 at 9:30am").dueMs == local(4, 30, 9, 30, year: 2027))
    #expect(parse("Dentist dec 1").dueMs == utc(2027, 12, 1))
  }

  @Test func readsTwentyFourHourTimesAsToday() {
    let result = parse("Standup at 15:45")
    #expect(result.title == "Standup")
    #expect(result.dueMs == local(12, 11, 15, 45))
  }

  @Test func twelveIsNoonAndMidnight() {
    #expect(parse("x tomorrow 12pm").dueMs == local(12, 12, 12))
    #expect(parse("x tomorrow 12am").dueMs == local(12, 12, 0))
  }

  @Test func readsRepeatsAndTheirFirstDay() {
    let weekly = parse("Water plants every mon, thu")
    #expect(weekly.title == "Water plants")
    #expect(weekly.recurrence == ["RRULE:FREQ=WEEKLY;BYDAY=MO,TH"])
    #expect(weekly.dueMs == utc(2026, 12, 14))
    #expect(weekly.tokens == [.due("Monday"), .repeats("Every Mon, Thu")])

    let daily = parse("Stretch daily 7am")
    #expect(daily.recurrence == ["RRULE:FREQ=DAILY"])
    #expect(daily.dueMs == local(12, 11, 7))

    #expect(parse("Review every weekday").recurrence == ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"])
    #expect(parse("Bins every other week").recurrence == ["RRULE:FREQ=WEEKLY;INTERVAL=2"])
    #expect(parse("Rent every month").dueMs == utc(2026, 12, 11))
  }

  @Test func readsPriority() {
    #expect(parse("Ship it !").priority == 3)
    #expect(parse("Ship it p2").priority == 2)
    #expect(parse("Ship it p3").priority == 1)
    let excited = parse("Ship it!")
    #expect(excited.priority == 0)
    #expect(excited.title == "Ship it!")
  }

  @Test func matchesListsAndLeavesOtherHashesAlone() {
    let result = parse("Plumber #home-stuff #42", lists: ["Home stuff", "Work"])
    #expect(result.listName == "Home stuff")
    #expect(result.title == "Plumber #42")
  }

  @Test func offersAnUnknownHashAsANewList() {
    let result = TaskQuickAdd.parse(
      "Fix the sink #side-project #42", now: now, zone: zone, lists: ["Work"], offersNewList: true
    )
    #expect(result.listName == nil)
    #expect(result.newListName == "Side project")
    #expect(result.title == "Fix the sink #42")
    #expect(result.tokens == [.newList("Side project")])
  }

  @Test func aKnownListWinsOverANewOne() {
    let result = TaskQuickAdd.parse("Report #work #later", now: now, zone: zone, lists: ["Work"], offersNewList: true)
    #expect(result.listName == "Work")
    #expect(result.newListName == nil)
    #expect(result.title == "Report #later")
  }

  @Test func newListsAreOnlyOfferedWhenAsked() {
    let result = parse("Plumber #home")
    #expect(result.newListName == nil)
    #expect(result.title == "Plumber #home")
  }

  @Test func collectsEveryTag() {
    let result = parse("Book flights @trip @Family @trip")
    #expect(result.tags == ["trip", "family"])
    #expect(result.title == "Book flights")
    #expect(result.tokens == [.tag("trip"), .tag("family")])
  }

  @Test func leavesWordsInsideOtherWordsAlone() {
    #expect(parse("Email Satoshi").dueMs == nil)
    #expect(parse("Fix the 2am bug").title == "Fix the bug")
  }

  @Test func tokensComeInAFixedOrder() {
    let result = parse("! @a #Work Report fri 9am every week", lists: ["Work"])
    #expect(result.title == "Report")
    #expect(result.tokens.map(\.label) == ["Today, 9:00 AM", "Every week", "Work", "@a", "High priority"])
  }
}

@Suite struct TaskDueTests {
  let zone = WorkingZone(identifier: "America/Los_Angeles")!

  @Test func allDayDueIsTheUtcDateInAnyZone() {
    for zone in testZones {
      let day = zone.calendar.date(from: DateComponents(year: 2026, month: 3, day: 8))!
      let stored = utcMidnight(of: day, zone: zone)
      #expect(zone.isSameDay(taskDueDay(dueMs: stored, allDay: true, zone: zone), day))
    }
  }

  @Test func labelsNearDaysByName() {
    let now = zone.calendar.date(from: DateComponents(year: 2026, month: 12, day: 11, hour: 23))!
    func label(_ day: Int, hour: Int? = nil) -> String {
      let date = zone.calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour ?? 0))!
      return hour == nil
        ? taskDueLabel(dueMs: utcMidnight(of: date, zone: zone), allDay: true, now: now, zone: zone, use24h: false)
        : taskDueLabel(dueMs: date.ms, allDay: false, now: now, zone: zone, use24h: true)
    }
    #expect(label(11) == "Today")
    #expect(label(12) == "Tomorrow")
    #expect(label(10) == "Yesterday")
    #expect(label(15) == "Tuesday")
    #expect(label(18) == "Fri 18 Dec")
    #expect(label(12, hour: 9) == "Tomorrow, 09:00")
  }
}
