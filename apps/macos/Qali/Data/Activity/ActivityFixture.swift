#if DEBUG
  import Foundation

  /// `-QaliActivityFixture YES` shows two made-up weeks of app use (the 13
  /// days before today, and today up to now, local time) instead of what was
  /// recorded, for captures. Weekends are lighter. The same seed gives the
  /// same days every launch.
  nonisolated enum ActivityFixture {
    private static let apps: [ActivityCategory: [(String, String)]] = [
      .build: [("com.apple.dt.Xcode", "Xcode"), ("com.apple.Terminal", "Terminal"), ("com.todesktop.230313mzl4w4u92", "Cursor")],
      .design: [("com.figma.Desktop", "Figma"), ("com.apple.Preview", "Preview")],
      .research: [("com.apple.Safari", "Safari"), ("company.thebrowser.Browser", "Arc")],
      .meetings: [("us.zoom.xos", "zoom.us")],
      .communicate: [("com.tinyspeck.slackmacgap", "Slack"), ("com.apple.mail", "Mail"), ("com.apple.MobileSMS", "Messages")],
      .distraction: [("com.apple.TV", "TV"), ("com.spotify.client", "Spotify")],
    ]

    static func days(now: Date = .now) -> [Int: [ActivitySpan]] {
      let calendar = Calendar(identifier: .gregorian)
      let today = calendar.startOfDay(for: now)
      let nowMs = now.timeIntervalSince1970 * 1000
      var result: [Int: [ActivitySpan]] = [:]
      var seed: UInt64 = 0x51A1
      func random() -> Double {
        seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return Double(seed >> 11) / Double(1 << 53)
      }
      for offset in -13...0 {
        let date = calendar.date(byAdding: .day, value: offset, to: today)!
        let dayStart = date.timeIntervalSince1970 * 1000
        let weekend = calendar.isDateInWeekend(date)
        var minute = (weekend ? 10 * 60 + 30 : 8 * 60 + 45) + Int(random() * 25)
        let close = weekend ? 13 * 60 + Int(random() * 90) : 18 * 60 + Int(random() * 60)
        let end = min(close, Int((nowMs - dayStart) / 60_000))
        while minute < end {
          // Standup, and lunch away from the Mac.
          if minute >= 12 * 60 + 30, minute < 13 * 60 + 15 { minute = 13 * 60 + 15; continue }
          let roll = random()
          let category: ActivityCategory
          if weekend {
            category = roll < 0.35 ? .distraction : roll < 0.6 ? .research : roll < 0.8 ? .communicate : .build
          } else if minute >= 9 * 60 + 30, minute < 9 * 60 + 45 {
            category = .meetings
          } else if minute >= 14 * 60, minute < 16 * 60 + 30 {
            category = roll < 0.8 ? .build : roll < 0.9 ? .research : roll < 0.96 ? .communicate : .distraction
          } else {
            category = roll < 0.32 ? .build : roll < 0.54 ? .communicate : roll < 0.68 ? .research : roll < 0.8 ? .design : roll < 0.9 ? .distraction : .meetings
          }
          if random() < 0.06 { minute += 5 + Int(random() * 10); continue }
          let length =
            switch category {
            case .build: 12 + Int(random() * 40)
            case .meetings: 15 + Int(random() * 30)
            case .distraction: 3 + Int(random() * 12)
            default: 5 + Int(random() * 20)
            }
          let stop = min(minute + length, end)
          let choices = apps[category] ?? []
          // A block flips between its apps a few times.
          var at = minute
          while at < stop {
            let (id, name) = choices[Int(random() * Double(choices.count)) % choices.count]
            let next = min(stop, at + 3 + Int(random() * 15))
            let span = ActivitySpan(
              startMs: dayStart + Double(at) * 60_000, endMs: dayStart + Double(next) * 60_000, bundleId: id, appName: name
            )
            result[ActivityLog.dayNumber(span.startMs), default: []].append(span)
            at = next
          }
          minute = stop
        }
      }
      return result
    }
  }
#endif
