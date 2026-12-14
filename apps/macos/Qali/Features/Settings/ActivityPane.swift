import SwiftUI

/// Settings › Activity: turning the recorder on, when the Mac counts as
/// away, each app's category, and the history kept on this Mac.
struct ActivityPane: View {
  @Bindable var activity: ActivityRecorder
  @State private var confirmDelete = false

  var body: some View {
    Form {
      Section {
        SettingsRow(
          "Track how you use this Mac",
          detail: "A strip beside each day shows which apps were in front, sorted into categories"
        ) {
          Toggle("Track how you use this Mac", isOn: $activity.isEnabled)
            .toggleStyle(.switch)
            .labelsHidden()
        }
        SettingsRow("Count as away after", detail: "No typing or pointer movement for this long; calls keep counting") {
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
      } footer: {
        Text("Recording runs while qali is open. Open at login is in Menu Bar settings.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }

      Section("App categories") {
        let apps = activity.recentApps()
        if apps.isEmpty {
          Text(activity.isEnabled ? "Apps you use this week will show here." : "Turn on tracking to sort your apps.")
            .foregroundStyle(.secondary)
        } else {
          ForEach(apps.prefix(30), id: \.bundleId) { app in
            CategoryRow(bundleId: app.bundleId, name: app.name, ms: app.ms, categories: activity.categories)
          }
        }
        if !activity.categories.overrides.isEmpty {
          Button("Reset to Default Categories") { activity.categories.resetAll() }
        }
      }

      Section("Privacy") {
        SettingsRow(
          "Kept on this Mac",
          detail: "App names and times never leave this Mac. Detailed history is kept for \(ActivityLog.retentionDays) days."
        ) {
          EmptyView()
        }
        SettingsRow("Delete activity history", detail: "Everything recorded so far, on this Mac") {
          Button("Delete…", role: .destructive) { confirmDelete = true }
        }
      }
    }
    .formStyle(.grouped)
    .confirmationDialog("Delete all activity history?", isPresented: $confirmDelete) {
      Button("Delete History", role: .destructive) { activity.deleteAll() }
    } message: {
      Text("This removes every recorded app and time from this Mac. It can't be undone.")
    }
    .task {
      // The week the category list sums.
      let now = Date.now.timeIntervalSince1970 * 1000
      activity.load(from: now - 7 * ActivityLog.dayMs, to: now)
    }
  }
}

/// One app with its time this week and a picker for its category.
private struct CategoryRow: View {
  let bundleId: String
  let name: String
  let ms: Double
  let categories: ActivityCategories

  var body: some View {
    let current = categories.category(for: bundleId)
    HStack(spacing: 10) {
      RoundedRectangle(cornerRadius: 3).fill(current.color).frame(width: 10, height: 10)
      VStack(alignment: .leading, spacing: 1) {
        Text(name)
        Text(activityDuration(ms) + " this week")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
      Spacer(minLength: 8)
      Picker(
        name,
        selection: Binding(get: { categories.category(for: bundleId) }, set: { categories.set($0, for: bundleId) })
      ) {
        ForEach(ActivityCategory.allCases) { category in
          Text(category.title).tag(category)
        }
      }
      .labelsHidden()
      .fixedSize()
    }
  }
}
