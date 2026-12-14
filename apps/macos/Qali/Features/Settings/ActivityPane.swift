import AppKit
import SwiftUI

/// Settings › Activity: the week at a glance, turning the recorder on or
/// pausing it, what it can see, each app's category (grouped by category)
/// and the history kept on this Mac.
struct ActivityPane: View {
  @Bindable var activity: ActivityRecorder
  @State private var confirmDelete = false
  /// Category groups opened to move their apps.
  @State private var expanded: Set<ActivityCategory> = []

  var body: some View {
    let apps = activity.recentApps()
    Form {
      if !apps.isEmpty {
        Section {
          WeekSummary(totals: activity.totals())
        }
      }

      Section {
        SettingsRow(
          "Track how you use this Mac",
          detail: "A strip beside each day shows which apps were in front, sorted into categories"
        ) {
          Toggle("Track how you use this Mac", isOn: $activity.isEnabled)
            .toggleStyle(.switch)
            .labelsHidden()
        }
        SettingsRow("Count as away after", detail: "No typing or pointer movement for this long") {
          Picker("Count as away after", selection: $activity.awayMinutes) {
            Text("2 minutes").tag(2)
            Text("5 minutes").tag(5)
            Text("10 minutes").tag(10)
            Text("15 minutes").tag(15)
          }
          .labelsHidden()
          .fixedSize()
        }
        .disabled(!activity.isEnabled)
        pauseRow
          .disabled(!activity.isEnabled)
      } header: {
        Text("Tracking")
      } footer: {
        Text("Recording runs while qali is open. Open at login is in Menu Bar settings.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }

      Section("What Qali can see") {
        SettingsRow("App names", detail: "Which app is in front, and for how long. No permission needed.") {
          StatusTag(on: activity.isEnabled && !activity.isPaused, text: activity.isPaused ? "Paused" : nil)
        }
        SettingsRow(
          "Calls keep counting",
          detail: "While the microphone is in use you never count as away, even with the call in another app. Qali sees only that it's in use, never what it hears."
        ) {
          Toggle("Calls keep counting", isOn: $activity.microphoneKeepsPresent)
            .toggleStyle(.switch)
            .labelsHidden()
        }
        .disabled(!activity.isEnabled)
      }

      Section {
        ForEach(groups(apps), id: \.category) { group in
          CategoryGroup(
            category: group.category,
            apps: group.apps,
            activity: activity,
            isExpanded: Binding(
              get: { expanded.contains(group.category) },
              set: { open in
                withAnimation(.snappy(duration: 0.2)) {
                  if open { expanded.insert(group.category) } else { expanded.remove(group.category) }
                }
              }
            )
          )
        }
        AddCategoryRow(categories: activity.categories)
      } header: {
        Text("Categories")
      } footer: {
        let unsorted = apps.filter { activity.categories.category(for: $0.bundleId) == .other }.count
        HStack(alignment: .firstTextBaseline) {
          if unsorted > 0 {
            Text(unsorted == 1 ? "1 app is in Other. Give it a category to count its time." : "\(unsorted) apps are in Other. Give them a category to count their time.")
          }
          Spacer()
          if !activity.categories.removed.isEmpty {
            Button("Bring Back Design & Meetings") { activity.categories.restoreRemoved() }
              .buttonStyle(.link)
          }
          if !activity.categories.overrides.isEmpty {
            Button("Reset to Default Categories") { activity.categories.resetAll() }
              .buttonStyle(.link)
          }
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
      }

      Section {
        SettingsRow("Keep detailed history for", detail: "Older days are deleted from this Mac") {
          Picker("Keep detailed history for", selection: $activity.historyDays) {
            Text("30 days").tag(30)
            Text("90 days").tag(90)
            Text("1 year").tag(365)
          }
          .labelsHidden()
          .fixedSize()
        }
        SettingsRow("Never record", detail: neverRecordSummary) {
          neverRecordMenu
        }
        SettingsRow("Delete activity history", detail: "Everything recorded so far, on this Mac") {
          Button("Delete…", role: .destructive) { confirmDelete = true }
        }
      } header: {
        Text("Privacy")
      } footer: {
        Text("App names and times never leave this Mac.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
    }
    .formStyle(.grouped)
    #if DEBUG
      // `-QaliActivityExpand build` opens that category and
      // `-QaliSettingsBottom YES` starts scrolled to the end, for captures.
      .defaultScrollAnchor(UserDefaults.standard.bool(forKey: "QaliSettingsBottom") ? .bottom : .top)
      .onAppear {
        if let raw = UserDefaults.standard.string(forKey: "QaliActivityExpand") {
          expanded.insert(ActivityCategory(rawValue: raw))
        }
      }
    #endif
    .confirmationDialog("Delete all activity history?", isPresented: $confirmDelete) {
      Button("Delete History", role: .destructive) { activity.deleteAll() }
    } message: {
      Text("This removes every recorded app and time from this Mac. It can't be undone.")
    }
    .task {
      // The week the categories and summary sum.
      let now = Date.now.timeIntervalSince1970 * 1000
      activity.load(from: now - 7 * ActivityLog.dayMs, to: now)
    }
  }

  // MARK: Pause

  @ViewBuilder private var pauseRow: some View {
    if activity.isPaused, let until = activity.pausedUntil {
      SettingsRow("Paused", detail: "Until \(until.formatted(pausedFormat(until)))") {
        Button("Resume") { activity.resumeRecording() }
      }
    } else {
      SettingsRow("Pause tracking", detail: "Nothing is recorded until then") {
        HStack(spacing: 6) {
          Button("1 Hour") { activity.pause(until: .now.addingTimeInterval(3600)) }
          Button("Until Tomorrow") {
            let tomorrow = Calendar.current.startOfDay(for: .now.addingTimeInterval(86_400))
            activity.pause(until: tomorrow)
          }
        }
      }
    }
  }

  private func pausedFormat(_ date: Date) -> Date.FormatStyle {
    Calendar.current.isDateInToday(date)
      ? .dateTime.hour().minute()
      : .dateTime.weekday(.abbreviated).hour().minute()
  }

  // MARK: Never record

  /// The listed apps installed here; the rest (a password manager you
  /// don't have) stay listed but aren't worth showing.
  private var neverRecorded: [(id: String, name: String)] {
    activity.excluded
      .filter { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) != nil }
      .map { (id: $0, name: ActivityRecorder.appName($0)) }
      .sorted { $0.name < $1.name }
  }

  private var neverRecordSummary: String {
    let names = neverRecorded.map(\.name)
    if names.isEmpty { return "Apps on this list count as away" }
    return names.joined(separator: ", ")
  }

  /// Ticks the listed apps; the rest are this week's apps, to add.
  private var neverRecordMenu: some View {
    let listed = neverRecorded
    let recent = activity.recentApps().filter { !activity.excluded.contains($0.bundleId) }
    return Menu("Edit") {
      if !listed.isEmpty {
        Section("Never recorded") {
          ForEach(listed, id: \.id) { app in
            Button {
              activity.setNeverRecord(app.id, false)
            } label: {
              Label(app.name, systemImage: "checkmark")
            }
          }
        }
      }
      if !recent.isEmpty {
        Section("Used this week") {
          ForEach(recent.prefix(20), id: \.bundleId) { app in
            Button(app.name) { activity.setNeverRecord(app.bundleId, true) }
          }
        }
      }
    }
    .fixedSize()
  }

  // MARK: Categories

  private struct Group {
    let category: ActivityCategory
    let apps: [(bundleId: String, name: String, ms: Double)]
  }

  /// Every category with this week's apps in it, in the categories' own
  /// order, Other last; a category with none is still listed, to edit.
  private func groups(_ apps: [(bundleId: String, name: String, ms: Double)]) -> [Group] {
    let by = Dictionary(grouping: apps) { activity.categories.category(for: $0.bundleId) }
    return activity.categories.all.map { Group(category: $0, apps: by[$0] ?? []) }
  }
}

/// A bar of the week's time by category, with each one's total beneath.
private struct WeekSummary: View {
  let totals: [(category: ActivityCategory, ms: Double)]

  var body: some View {
    let sum = max(totals.reduce(0) { $0 + $1.ms }, 1)
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline) {
        Text("This week").font(.headline)
        Spacer()
        Text(activityDuration(sum)).monospacedDigit().foregroundStyle(.secondary)
      }
      GeometryReader { proxy in
        let gap: CGFloat = 2
        let width = proxy.size.width - gap * CGFloat(max(totals.count - 1, 0))
        HStack(spacing: gap) {
          ForEach(totals, id: \.category) { item in
            RoundedRectangle(cornerRadius: 3, style: .continuous)
              .fill(item.category.color)
              .frame(width: max(width * item.ms / sum, 3))
          }
        }
      }
      .frame(height: 10)
      // A legend that wraps: colour, name, time.
      FlowLayout(spacing: 10) {
        ForEach(totals, id: \.category) { item in
          HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 2).fill(item.category.color).frame(width: 8, height: 8)
            Text(item.category.title)
            Text(activityDuration(item.ms)).monospacedDigit().foregroundStyle(.secondary)
          }
          .font(.subheadline)
        }
      }
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .combine)
  }
}

/// One category: its colour (click to edit it), name, apps' icons and
/// total, opening to move each app. With no apps this week it is a plain
/// row, still there to edit.
private struct CategoryGroup: View {
  let category: ActivityCategory
  let apps: [(bundleId: String, name: String, ms: Double)]
  let activity: ActivityRecorder
  @Binding var isExpanded: Bool
  @State private var editing = false

  var body: some View {
    if apps.isEmpty {
      label
        .padding(.leading, 12)
    } else {
      DisclosureGroup(isExpanded: $isExpanded) {
        ForEach(apps, id: \.bundleId) { app in
          AppCategoryRow(bundleId: app.bundleId, name: app.name, ms: app.ms, activity: activity)
            .padding(.leading, 18)
        }
      } label: {
        label
          .contentShape(.rect)
          .onTapGesture { isExpanded.toggle() }
      }
    }
  }

  private var label: some View {
    HStack(spacing: 10) {
      Button {
        editing = true
      } label: {
        RoundedRectangle(cornerRadius: 4, style: .continuous)
          .fill(category.color)
          .frame(width: 14, height: 14)
          .padding(3)
          .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .help("Edit \(category.title)")
      #if DEBUG
        // `-QaliActivityEdit build` opens that category's editor, for captures.
        .task {
          if UserDefaults.standard.string(forKey: "QaliActivityEdit") == category.rawValue {
            try? await Task.sleep(for: .seconds(1.5))
            editing = true
          }
        }
      #endif
      .popover(isPresented: $editing, arrowEdge: .bottom) {
        CategoryEditor(categories: activity.categories, category: category) { editing = false }
      }
      VStack(alignment: .leading, spacing: 1) {
        Text(category.title)
        Text(
          apps.isEmpty
            ? "No apps this week"
            : apps.prefix(3).map(\.name).joined(separator: ", ") + (apps.count > 3 ? " and \(apps.count - 3) more" : "")
        )
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .lineLimit(1)
      }
      Spacer(minLength: 8)
      // The apps' icons, overlapping like a meeting's guests.
      HStack(spacing: -5) {
        ForEach(apps.prefix(4), id: \.bundleId) { app in
          AppIcon(bundleId: app.bundleId, name: app.name, size: 18)
        }
      }
      if !apps.isEmpty {
        Text(activityDuration(apps.reduce(0) { $0 + $1.ms }))
          .monospacedDigit()
          .foregroundStyle(.secondary)
          .frame(minWidth: 44, alignment: .trailing)
      }
    }
    .contextMenu {
      Button("Edit…") { editing = true }
      if !category.isCore {
        Button("Delete Category", role: .destructive) { activity.categories.remove(category) }
      }
    }
  }
}

/// The last row of the categories: adds one, named and coloured in a popover.
private struct AddCategoryRow: View {
  let categories: ActivityCategories
  @State private var adding = false

  var body: some View {
    Button {
      adding = true
    } label: {
      Label("Add Category…", systemImage: "plus")
    }
    .buttonStyle(.link)
    .popover(isPresented: $adding, arrowEdge: .bottom) {
      CategoryEditor(categories: categories, category: nil) { adding = false }
    }
  }
}

/// A category's name and colour: one of the palette's, or any picked. Edits
/// to an existing category apply as they're made; a new one is added on Add.
private struct CategoryEditor: View {
  let categories: ActivityCategories
  /// Nil to add a new category.
  let category: ActivityCategory?
  let done: () -> Void

  @State private var title = ""
  @State private var hex = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(category == nil ? "New Category" : "Edit Category").font(.headline)
      if let category, category.isCore {
        // Qali sorts apps into the core categories and reasons about them,
        // so their names stay; only the colour is the user's.
        VStack(alignment: .leading, spacing: 3) {
          Text(title)
          Text("Qali sorts apps into this one itself, so only its colour changes.")
            .font(.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(width: 248, alignment: .leading)
      } else {
        TextField("Name", text: $title, prompt: Text("Name, like Writing"))
          .textFieldStyle(.roundedBorder)
          .frame(width: 248)
          .onSubmit(commit)
          .onChange(of: title) { _, new in
            if let category { categories.update(category, title: new) }
          }
      }
      LazyVGrid(columns: Array(repeating: GridItem(.fixed(24), spacing: 8), count: 7), alignment: .leading, spacing: 8) {
        ForEach(ActivityCategories.palette, id: \.self) { swatch in
          Button {
            choose(swatch)
          } label: {
            Circle()
              .fill(Color(activityHex: swatch))
              .frame(width: 22, height: 22)
              .overlay {
                if swatch == hex {
                  Circle().strokeBorder(Color.primary, lineWidth: 2).padding(-3)
                }
              }
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Colour \(swatch)")
        }
        // Any other colour, from the system colour panel; ringed when the
        // colour is one of its own.
        Button {
          ColorPanelBridge.shared.open(hex) { choose($0) }
        } label: {
          Circle()
            .fill(AngularGradient(colors: [.red, .yellow, .green, .cyan, .blue, .purple, .red], center: .center))
            .frame(width: 22, height: 22)
            .overlay {
              if !ActivityCategories.palette.contains(hex) {
                Circle().strokeBorder(Color.primary, lineWidth: 2).padding(-3)
              }
            }
        }
        .buttonStyle(.plain)
        .help("Other colour")
      }
      HStack {
        if let category, category.isBuiltIn, categories.style(category) != category.defaultStyle {
          Button("Restore Original") {
            categories.resetStyle(category)
            load()
          }
        }
        if let category, !category.isCore {
          Button("Delete Category", role: .destructive) {
            categories.remove(category)
            done()
          }
        }
        Spacer()
        if category == nil {
          Button("Cancel", action: done).keyboardShortcut(.cancelAction)
          Button("Add", action: commit)
            .keyboardShortcut(.defaultAction)
            .disabled(title.trimmingCharacters(in: .whitespaces).isEmpty)
        } else {
          Button("Done", action: done).keyboardShortcut(.defaultAction)
        }
      }
    }
    .padding(16)
    .onAppear(perform: load)
    .onDisappear { ColorPanelBridge.shared.stop() }
  }

  private func load() {
    if let category {
      let style = categories.style(category)
      title = style.title
      hex = style.hex
    } else {
      // The first palette colour no category has yet.
      let used = Set(categories.styles.map(\.hex))
      hex = ActivityCategories.palette.first { !used.contains($0) } ?? ActivityCategories.palette[0]
    }
  }

  private func choose(_ swatch: String) {
    hex = swatch
    if let category { categories.update(category, hex: swatch) }
  }

  private func commit() {
    if category == nil {
      guard !title.trimmingCharacters(in: .whitespaces).isEmpty else { return }
      categories.add(title: title.trimmingCharacters(in: .whitespaces), hex: hex)
    }
    done()
  }
}

/// One app with its time this week and a menu to move it to another
/// category or stop recording it.
private struct AppCategoryRow: View {
  let bundleId: String
  let name: String
  let ms: Double
  let activity: ActivityRecorder

  var body: some View {
    let current = activity.categories.category(for: bundleId)
    HStack(spacing: 10) {
      AppIcon(bundleId: bundleId, name: name, size: 20)
      VStack(alignment: .leading, spacing: 1) {
        Text(name)
        Text(activityDuration(ms) + " this week")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
      Spacer(minLength: 8)
      Menu {
        ForEach(activity.categories.all) { category in
          Button {
            activity.categories.set(category, for: bundleId)
          } label: {
            if category == current {
              Label(category.title, systemImage: "checkmark")
            } else {
              Text(category.title)
            }
          }
        }
        Divider()
        Button("Never Record \(name)") { activity.setNeverRecord(bundleId, true) }
      } label: {
        Text(current.title)
      }
      .fixedSize()
    }
  }
}

/// "On" in green, or a quieter word when off.
private struct StatusTag: View {
  let on: Bool
  var text: String?

  var body: some View {
    Text(text ?? (on ? "On" : "Off"))
      .font(.subheadline.weight(.medium))
      .foregroundStyle(on ? Color.green : .secondary)
      .padding(.horizontal, 8)
      .padding(.vertical, 2)
      .background((on ? Color.green : Color.secondary).opacity(0.15), in: .capsule)
  }
}

/// The system colour panel, reporting each colour picked as "#RRGGBB"
/// until stopped.
@MainActor
private final class ColorPanelBridge: NSObject {
  static let shared = ColorPanelBridge()
  private var picked: ((String) -> Void)?

  func open(_ hex: String, picked: @escaping (String) -> Void) {
    self.picked = picked
    let panel = NSColorPanel.shared
    panel.showsAlpha = false
    panel.color = NSColor(Color(activityHex: hex))
    panel.setTarget(self)
    panel.setAction(#selector(changed(_:)))
    panel.orderFront(nil)
  }

  func stop() {
    guard picked != nil else { return }
    picked = nil
    NSColorPanel.shared.setTarget(nil)
    NSColorPanel.shared.setAction(nil)
  }

  @objc private func changed(_ panel: NSColorPanel) {
    picked?(Color(nsColor: panel.color).activityHex)
  }
}
