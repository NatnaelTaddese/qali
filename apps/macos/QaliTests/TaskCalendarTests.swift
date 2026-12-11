import Foundation
import QaliDomain
import Testing
@testable import Qali

/// Where tasks land on the time grid: blocks with the events, pills by due
/// time, day pills in the header, each task in one place.
struct TaskCalendarTests {
  let zone = WorkingZone(identifier: "Europe/Berlin")!
  /// Wed 18 Nov 2026, midnight in Berlin.
  var wednesday: Date { zone.startOfDay(Date(ms: 1_795_510_800_000)) }
  var days: [Date] { [wednesday, zone.addingDays(1, to: wednesday)] }

  private func task(
    _ id: String,
    due: Double? = nil,
    allDay: Bool? = nil,
    schedule: TaskSchedule? = nil,
    done: Bool = false,
    priority: Double = 0,
    occurrenceOf: String? = nil
  ) -> TaskItem {
    TaskItem(
      id: id, listId: "inbox", parentTaskId: nil, title: id, notes: nil, status: done ? "completed" : "open",
      completedAt: nil, priority: priority, tags: [], dueMs: due, dueAllDay: allDay, timeZone: nil, recurrence: nil,
      sortKey: id, scheduledStartMs: schedule?.startMs, scheduledEndMs: schedule?.endMs, occurrenceOf: occurrenceOf,
      subtaskCount: nil, subtaskDoneCount: nil, createdAt: 0
    )
  }

  private func at(_ day: Int, _ hour: Double) -> Double {
    days[day].ms + hour * 3_600_000
  }

  @Test func timedTasksSortByDueTimeOnTheirDay() {
    let buckets = TaskCalendarBuckets.make(
      days: days,
      tasks: [task("late", due: at(0, 17), allDay: false), task("early", due: at(0, 9), allDay: false),
        task("thursday", due: at(1, 12), allDay: false)],
      zone: zone
    )
    #expect(buckets.timed[0].map(\.id) == ["early", "late"])
    #expect(buckets.timed[1].map(\.id) == ["thursday"])
    #expect(buckets.allDay.allSatisfy { $0.isEmpty })
  }

  @Test func allDayTasksUseTheirDateAndPutOpenOnesFirst() {
    // An all-day due is the date's UTC midnight, an hour after Berlin's.
    let thursdayUTC = utcMidnight(of: days[1], zone: zone)
    let buckets = TaskCalendarBuckets.make(
      days: days,
      tasks: [task("done", due: thursdayUTC, done: true), task("low", due: thursdayUTC),
        task("high", due: thursdayUTC, priority: 3)],
      zone: zone
    )
    #expect(buckets.allDay[0].isEmpty)
    #expect(buckets.allDay[1].map(\.id) == ["high", "low", "done"])
  }

  @Test func aBlockedTaskShowsOnlyAsItsBlock() {
    let blocked = task("blocked", due: at(0, 17), allDay: false, schedule: TaskSchedule(startMs: at(0, 10), endMs: at(0, 11)))
    let buckets = TaskCalendarBuckets.make(days: days, tasks: [blocked], zone: zone)
    #expect(buckets.timed[0].isEmpty)
    let events = TaskCalendarBuckets.blockEvents([blocked])
    #expect(events.count == 1)
    #expect(events[0].taskId == "blocked")
    #expect(events[0].startMs == at(0, 10))
    #expect(events[0].allDay == false)
  }

  @Test func historyRecordsAndEmptyBlocksMakeNoEvents() {
    let record = task("record", schedule: TaskSchedule(startMs: at(0, 10), endMs: at(0, 11)), done: true, occurrenceOf: "series")
    let empty = task("empty", schedule: TaskSchedule(startMs: at(0, 10), endMs: at(0, 10)))
    #expect(TaskCalendarBuckets.blockEvents([record, empty]).isEmpty)
  }

  @Test func allDayTasksFillTheLanesEventsLeaveFree() {
    let span = CalendarEvent(id: "trip", startMs: 0, endMs: 1, allDay: true, status: "confirmed")
    let single = CalendarEvent(id: "holiday", startMs: 0, endMs: 1, allDay: true, status: "confirmed")
    // The trip covers both days in lane 0; the holiday takes lane 1 on day 1.
    let events = [
      AllDayEventLayout(event: span, startIdx: 0, endIdx: 1, lane: 0),
      AllDayEventLayout(event: single, startIdx: 1, endIdx: 1, lane: 1),
    ]
    let thursdayUTC = utcMidnight(of: days[1], zone: zone)
    let layouts = TaskCalendarBuckets.bandLayouts(
      [[task("a")], [task("b", due: thursdayUTC), task("c", due: thursdayUTC)]],
      events: events
    )
    #expect(layouts.map { "\($0.event.taskId!)@\($0.startIdx):\($0.lane)" } == ["a@0:1", "b@1:2", "c@1:3"])
    #expect(layouts[1].event.allDay)
    #expect(layouts[1].event.startMs == thursdayUTC)
  }

  @Test func realEventsAreNotTaskBlocks() {
    let event = CalendarEvent(id: "task:abc", startMs: 0, endMs: 1, allDay: false, status: "confirmed")
    #expect(event.taskId == nil)
  }

  @Test func pillsDueTogetherStackDownwards() {
    let items = [task("a", due: at(0, 10), allDay: false), task("b", due: at(0, 10), allDay: false),
      task("c", due: at(0, 15), allDay: false)]
    let tops = TaskMarkers.tops(items, dayStartMs: days[0].ms, dayHeight: 960)
    #expect(tops[0] == 400 - TaskPill.height / 2)
    #expect(tops[1] == tops[0] + TaskPill.height + 2)
    #expect(tops[2] == 600 - TaskPill.height / 2)
  }
}
