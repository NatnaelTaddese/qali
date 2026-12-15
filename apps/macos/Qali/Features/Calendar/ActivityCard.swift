import AppKit
import QaliDomain
import SwiftUI

/// The calendar event a block of activity fell in, as its card names it.
struct ActivityDuring: Equatable {
  let title: String
  let range: String
  let color: Color
}

/// A block's card, laid out like the island's event detail: a header with
/// the category, a ribbon of the apps in the order they came up (its ends
/// give the times), then the event it fell in and the apps. On the hover card it is
/// read-only; in the popover (`categories` given) each app's name is a menu
/// that moves it to another category.
struct ActivityBlockDetail: View {
  let block: ActivityBlock
  let navigation: CalendarNavigation
  var during: ActivityDuring?
  let categories: ActivityCategories?

  /// The most apps listed; the ribbon still shows them all.
  static let appLimit = 5

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      header

      ActivityRibbon(block: block, navigation: navigation)

      VStack(alignment: .leading, spacing: 10) {
        if let during {
          VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 6) {
              Capsule().fill(during.color).frame(width: 3, height: 12)
              Text("During \(during.title)")
                .font(.sans(TextSize.sm))
                .foregroundStyle(Palette.foreground)
                .lineLimit(1)
            }
            // Under the title, past the event's colour mark.
            Text(during.range).font(.sans(TextSize.xs)).padding(.leading, 9)
          }
        }
        VStack(alignment: .leading, spacing: 7) {
          ForEach(Array(block.apps.prefix(Self.appLimit).enumerated()), id: \.element.bundleId) { index, app in
            appRow(app, shade: ActivityRibbon.shade(block.category.color, index))
          }
          if block.apps.count > Self.appLimit {
            Text("\(block.apps.count - Self.appLimit) more")
              .font(.sans(TextSize.xs))
          }
        }
        if !block.checks.isEmpty { quickChecks }
      }
      .foregroundStyle(Palette.mutedForeground)
    }
    .font(.sans(TextSize.sm))
    .foregroundStyle(Palette.foreground)
    .frame(width: ActivityStrip.cardWidth - 28, alignment: .leading)
  }

  private var header: some View {
    HStack(spacing: 8) {
      RoundedRectangle(cornerRadius: 3, style: .continuous)
        .fill(block.category.color)
        .frame(width: 10, height: 10)
      Text(block.category.title).font(.sans(TextSize.sm, .semibold))
      Text(switches)
        .font(.sans(TextSize.xs))
        .foregroundStyle(Palette.mutedForeground)
      Spacer(minLength: 12)
      Text(activityDuration(block.activeMs))
        .font(.sans(TextSize.sm))
        .monospacedDigit()
        .foregroundStyle(Palette.mutedForeground)
    }
  }

  /// The visits folded into the block, busiest apps first: "3 quick
  /// checks · Telegram 1m, Discord <1m".
  private var quickChecks: some View {
    var times: [String: (name: String, ms: Double)] = [:]
    for app in block.checks.flatMap(\.apps) { times[app.bundleId, default: (app.name, 0)].ms += app.ms }
    let apps = times.values.sorted { $0.ms > $1.ms }.prefix(3)
      .map { "\($0.name) \(activityDuration($0.ms))" }
      .joined(separator: ", ")
    let count = block.checks.count
    return HStack(alignment: .firstTextBaseline, spacing: 7) {
      // One mark per category checked, like the bar's nubs.
      HStack(spacing: 2) {
        ForEach(Array(Set(block.checks.map(\.category))).sorted { $0.title < $1.title }, id: \.self) { category in
          Capsule().fill(category.color).frame(width: 3, height: 8)
        }
      }
      (Text(count == 1 ? "1 quick check" : "\(count) quick checks").foregroundStyle(Palette.foreground)
        + Text(" · \(apps)"))
        .font(.sans(TextSize.xs))
        .lineLimit(2)
    }
  }

  private var switches: String {
    switch block.switches {
    case 0: block.apps.count == 1 ? "One app" : ""
    case 1: "1 switch"
    case let n: "\(n) switches"
    }
  }

  private func appRow(_ app: ActivityBlock.AppTime, shade: Color) -> some View {
    let stints = block.stintCount(app.bundleId)
    return HStack(spacing: 7) {
      RoundedRectangle(cornerRadius: 2, style: .continuous)
        .fill(shade)
        .frame(width: 8, height: 8)
      AppIcon(bundleId: app.bundleId, name: app.name, size: 16)
      if let categories {
        Menu {
          ForEach(categories.all) { category in
            Button {
              categories.set(category, for: app.bundleId)
            } label: {
              if categories.category(for: app.bundleId) == category {
                Label(category.title, systemImage: "checkmark")
              } else {
                Text(category.title)
              }
            }
          }
        } label: {
          Text(app.name).font(.sans(TextSize.sm)).foregroundStyle(Palette.foreground)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .fixedSize()
        .help("Change \(app.name)'s category")
      } else {
        Text(app.name).font(.sans(TextSize.sm)).foregroundStyle(Palette.foreground).lineLimit(1)
      }
      Spacer(minLength: 8)
      Text(stints > 1 ? "\(activityDuration(app.ms)) · \(stints) stints" : activityDuration(app.ms))
        .font(.sans(TextSize.xs))
        .monospacedDigit()
    }
  }
}

/// The block as a strip of its app stints, left to right in time, each in
/// its app's shade of the category, with the start and end beneath: the
/// back-and-forth between Xcode and Cursor, not just the totals.
struct ActivityRibbon: View {
  let block: ActivityBlock
  let navigation: CalendarNavigation

  static let height: CGFloat = 12
  static let gap: CGFloat = 2

  /// An app's shade of the category, by its place in the block's apps
  /// (longest first): the category's own colour, then lighter, darker,
  /// lighter still, and grey for the rest.
  static func shade(_ base: Color, _ index: Int) -> Color {
    switch index {
    case 0: base
    case 1: base.mix(with: .white, by: 0.45)
    case 2: base.mix(with: .black, by: 0.35)
    case 3: base.mix(with: .white, by: 0.72)
    default: base.mix(with: .gray, by: 0.65)
    }
  }

  var body: some View {
    let order = Dictionary(uniqueKeysWithValues: block.apps.enumerated().map { ($0.element.bundleId, $0.offset) })
    let total = max(block.duration, 1)
    VStack(spacing: 4) {
      GeometryReader { proxy in
        let width = proxy.size.width
        ZStack(alignment: .topLeading) {
          ForEach(Array(block.stints.enumerated()), id: \.offset) { index, stint in
            let x = (stint.startMs - block.startMs) / total * width
            let last = index == block.stints.count - 1
            let length = (stint.endMs - stint.startMs) / total * width - (last ? 0 : Self.gap)
            RoundedRectangle(cornerRadius: 3, style: .continuous)
              // A quick check from another category wears that colour.
              .fill(
                stint.category == block.category
                  ? Self.shade(block.category.color, order[stint.bundleId] ?? 4) : stint.category.color
              )
              .frame(width: max(length, 2), height: Self.height)
              .offset(x: x)
          }
        }
      }
      .frame(height: Self.height)

      HStack {
        Text(clock(block.startMs))
        Spacer()
        Text(clock(block.endMs))
      }
      .font(.sans(TextSize.xs))
      .monospacedDigit()
      .foregroundStyle(Palette.mutedForeground)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      block.stints.map { block.name(of: $0.bundleId) }
        .joined(separator: ", then ")
    )
  }

  private func clock(_ ms: Double) -> String {
    navigation.zone.format(
      Date(timeIntervalSince1970: ms / 1000), timePattern(use24h: navigation.use24h, withDayPeriod: false)
    )
  }
}

/// An app's own icon, found through Launch Services (no permission needed);
/// an app that isn't installed here gets its initial on a tile.
struct AppIcon: View {
  let bundleId: String
  let name: String
  var size: CGFloat = 16

  var body: some View {
    if let image = AppIcons.icon(for: bundleId) {
      Image(nsImage: image)
        .resizable()
        .interpolation(.high)
        .frame(width: size, height: size)
    } else {
      RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        .fill(Palette.accent)
        .overlay {
          Text(String(name.prefix(1)).uppercased())
            .font(.sans(size * 0.55, .semibold))
            .foregroundStyle(Palette.foreground)
        }
        .frame(width: size, height: size)
    }
  }
}

/// Icons looked up once per app.
@MainActor
private enum AppIcons {
  private static var cache: [String: NSImage?] = [:]

  static func icon(for bundleId: String) -> NSImage? {
    if let cached = cache[bundleId] { return cached }
    let icon = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
      .map { NSWorkspace.shared.icon(forFile: $0.path) }
    cache[bundleId] = icon
    return icon
  }
}
