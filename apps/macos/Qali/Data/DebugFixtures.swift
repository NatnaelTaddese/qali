#if DEBUG
  import Foundation

  /// `-QaliFixture events` swaps the live events for a fixed set in the
  /// current week that exercises what real data may not: overlapping events
  /// (cascade, tiled and fanned), a 15-minute event, a video call, guests, and
  /// all-day events stacked deeper than the band shows. `-QaliFixture agenda`
  /// fills today and tomorrow instead, more than the menu bar panel holds.
  enum DebugFixtures {
    static let events: [CalendarEvent]? = {
      // `events,tasks` combines this with the tasks fixture.
      let kind = UserDefaults.standard.string(forKey: "QaliFixture")?.split(separator: ",").map(String.init).first { $0 != "tasks" }
      if kind == "agenda" { return agenda }
      if kind == "crowded" { return crowded }
      guard kind == "events" else { return nil }
      var local = Calendar(identifier: .gregorian)
      local.firstWeekday = 2
      var utc = Calendar(identifier: .gregorian)
      utc.timeZone = TimeZone(identifier: "UTC")!
      let monday = local.dateInterval(of: .weekOfYear, for: .now)!.start

      /// A timed event on `day` (0 = Monday) between two wall-clock hours.
      func timed(
        _ id: String, _ title: String, day: Int, _ from: Double, _ to: Double, color: String, call: Bool = false,
        guests: [String] = []
      ) -> [String: Any] {
        let start = local.date(byAdding: .day, value: day, to: monday)!.timeIntervalSince1970 * 1000
        var row: [String: Any] = [
          "_id": id, "summary": title, "allDay": false, "status": "confirmed", "color": color,
          "startMs": start + from * 3_600_000, "endMs": start + to * 3_600_000,
        ]
        if call { row["conferenceUrl"] = "https://meet.google.com/example" }
        if !guests.isEmpty {
          row["attendees"] = guests.map { name in
            ["email": "\(name.lowercased())@example.com", "displayName": name, "responseStatus": "accepted"]
          }
        }
        return row
      }

      /// An all-day event covering `days` days from `day`, as UTC midnights.
      func allDay(_ id: String, _ title: String, day: Int, days: Int, color: String) -> [String: Any] {
        let parts = local.dateComponents([.year, .month, .day], from: local.date(byAdding: .day, value: day, to: monday)!)
        let start = utc.date(from: parts)!.timeIntervalSince1970 * 1000
        return [
          "_id": id, "summary": title, "allDay": true, "status": "confirmed", "color": color,
          "startMs": start, "endMs": start + Double(days) * 86_400_000,
        ]
      }

      let rows: [[String: Any]] = [
        allDay("a1", "Conference", day: 1, days: 3, color: "9"),
        allDay("a2", "Birthday", day: 2, days: 1, color: "4"),
        allDay("a3", "Offsite", day: 2, days: 1, color: "5"),
        allDay("a4", "Public holiday", day: 0, days: 1, color: "10"),
        // Spans that run across week rows in the month, and a crowded
        // Wednesday that overflows into "+N more".
        allDay("a5", "Sprint", day: 1, days: 3, color: "7"),
        allDay("a6", "Ski trip", day: 5, days: 4, color: "2"),
        allDay("a7", "Release freeze", day: -2, days: 4, color: "11"),
        timed("t9", "Planning", day: 2, 9, 10, color: "9"),
        timed("t10", "1:1", day: 2, 11, 11.5, color: "6"),
        timed("t11", "Retro", day: 2, 15, 16.5, color: "3", guests: ["Hana", "Ivo"]),
        timed("t1", "Roadmap review", day: 0, 9, 11, color: "9", guests: ["Ana", "Ben", "Cleo"]),
        timed("t2", "Design critique", day: 0, 9.5, 10.5, color: "6"),
        timed("t3", "Interview loop", day: 0, 10, 12, color: "3"),
        timed("t4", "Standup", day: 0, 14, 15, color: "2"),
        timed("t5", "Vendor call", day: 0, 14, 15, color: "11", call: true),
        timed("t6", "Check-in", day: 0, 16, 16.25, color: "7"),
        timed(
          "t7", "Workshop with the whole product and design group", day: 3, 13, 16, color: "5", call: true,
          guests: ["Dana", "Eli", "Fatima", "Gus"]
        ),
        timed("t8", "Lunch", day: 3, 12.5, 13.5, color: "4"),
      ]
      let data = try! JSONSerialization.data(withJSONObject: rows)
      return try! JSONDecoder().decode([CalendarEvent].self, from: data)
    }()

    /// `-QaliFixture crowded`: five weeks around 29 Nov 2026, eight timed
    /// events a day and fourteen on 29 Nov – 3 Dec, overlapping, with
    /// guests and calls, plus stacked all-day events, for timing scrolls
    /// over a busy page.
    private static let crowded: [CalendarEvent] = {
      var local = Calendar(identifier: .gregorian)
      local.timeZone = .current
      var utc = Calendar(identifier: .gregorian)
      utc.timeZone = TimeZone(identifier: "UTC")!
      let first = local.date(from: DateComponents(year: 2026, month: 11, day: 15))!
      let names = ["Ana", "Ben", "Cleo", "Dana", "Eli", "Fatima", "Gus", "Hana", "Ivo"]
      let titles = [
        "Standup", "Design critique", "Roadmap review with the product group", "1:1", "Interview loop",
        "Vendor call", "Planning", "Lunch", "Retro", "Focus block", "Workshop", "Check-in", "Sync", "Hiring panel",
      ]
      var rows: [[String: Any]] = []
      var seed: UInt64 = 42
      func next(_ bound: Int) -> Int {
        seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return Int((seed >> 33) % UInt64(bound))
      }
      for day in 0..<35 {
        let date = local.date(byAdding: .day, value: day, to: first)!
        let parts = local.dateComponents([.year, .month, .day], from: date)
        let busy = parts.month == 11 && parts.day! >= 29 || parts.month == 12 && parts.day! <= 3
        let start = date.timeIntervalSince1970 * 1000
        for index in 0..<(busy ? 14 : 8) {
          let from = 8 + Double(next(20)) * 0.5
          let length = [0.25, 0.5, 1, 1, 1.5, 2][next(6)]
          var row: [String: Any] = [
            "_id": "c\(day)-\(index)", "summary": titles[next(titles.count)], "allDay": false,
            "status": "confirmed", "color": "\(1 + next(11))",
            "startMs": start + from * 3_600_000, "endMs": start + (from + length) * 3_600_000,
          ]
          if next(3) == 0 { row["conferenceUrl"] = "https://meet.google.com/example" }
          let guests = next(5)
          if guests > 0 {
            row["attendees"] = (0..<guests).map { _ in
              let name = names[next(names.count)]
              return ["email": "\(name.lowercased())@example.com", "displayName": name, "responseStatus": "accepted"]
            }
          }
          rows.append(row)
        }
        if busy || day % 3 == 0 {
          let midnight = utc.date(from: parts)!.timeIntervalSince1970 * 1000
          for lane in 0..<(busy ? 3 : 1) {
            rows.append([
              "_id": "ca\(day)-\(lane)", "summary": "All-day \(lane + 1)", "allDay": true, "status": "confirmed",
              "color": "\(2 + lane)", "startMs": midnight, "endMs": midnight + Double(1 + lane) * 86_400_000,
            ])
          }
        }
      }
      let data = try! JSONSerialization.data(withJSONObject: rows)
      return try! JSONDecoder().decode([CalendarEvent].self, from: data)
        .sorted { ($0.startMs, $0.endMs, $0.id) < ($1.startMs, $1.endMs, $1.id) }
    }()

    /// Eleven timed events today and twelve tomorrow, one with a call under
    /// way at 10:00, plus an all-day event each day.
    private static let agenda: [CalendarEvent] = {
      let today = Calendar.current.startOfDay(for: .now).timeIntervalSince1970 * 1000
      var utc = Calendar(identifier: .gregorian)
      utc.timeZone = TimeZone(identifier: "UTC")!
      let parts = Calendar.current.dateComponents([.year, .month, .day], from: .now)
      let todayUTC = utc.date(from: parts)!.timeIntervalSince1970 * 1000
      var rows: [[String: Any]] = [
        [
          "_id": "ad1", "summary": "Release freeze", "allDay": true, "status": "confirmed", "color": "11",
          "startMs": todayUTC, "endMs": todayUTC + 2 * 86_400_000,
        ]
      ]
      let slots: [(Int, Double, Double, String, String)] = [
        (0, 0, 3.75, "Night shift handover", "7"), (0, 3.75, 6.5, "Deploy window", "7"),
        (0, 6.5, 10, "Focus block", "7"), (0, 10, 11, "Weekly sync", "11"), (0, 11, 11.25, "Standup", "7"),
        (0, 11.5, 13.75, "Roadmap review with the whole product group", "5"), (0, 11.5, 13.75, "Interviews", "7"),
        (0, 14, 15, "1:1", "7"), (0, 15, 16.5, "Design critique", "7"), (0, 15, 19, "Workshop", "7"),
        (0, 19, 20, "Dinner", "4"),
        (1, 0, 1.25, "Early call", "7"), (1, 1, 4.25, "Migration", "7"), (1, 4.25, 5.5, "Same time", "7"),
        (1, 4.25, 7.25, "Planning", "3"), (1, 7.5, 7.75, "Check-in", "7"), (1, 8, 8.5, "Coffee", "2"),
        (1, 8.5, 10, "Vendor call", "6"), (1, 10, 12, "Offsite prep", "11"), (1, 12, 12.5, "Lunch", "7"),
        (1, 12, 14.25, "Retro", "4"), (1, 14.75, 16.75, "London", "8"), (1, 21.25, 23.25, "Late review", "2"),
      ]
      for (index, slot) in slots.enumerated() {
        let start = today + Double(slot.0) * 86_400_000
        var row: [String: Any] = [
          "_id": "ag\(index)", "summary": slot.3, "allDay": false, "status": "confirmed", "color": slot.4,
          "startMs": start + slot.1 * 3_600_000, "endMs": start + slot.2 * 3_600_000,
        ]
        if slot.3 == "Weekly sync" { row["conferenceUrl"] = "https://meet.google.com/example" }
        rows.append(row)
      }
      let data = try! JSONSerialization.data(withJSONObject: rows)
      return try! JSONDecoder().decode([CalendarEvent].self, from: data)
    }()
  }
#endif
