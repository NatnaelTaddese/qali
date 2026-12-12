import SwiftUI

/// Your task lists, then the to-do apps qali syncs tasks with: each
/// connected account with its sync state, and a Connect row for each app
/// not connected yet.
struct TasksPane: View {
  let tasks: TasksData
  @Environment(AppModel.self) private var model
  @State private var error: String?

  var body: some View {
    Form {
      if !tasks.unavailable {
        TaskListsSection(tasks: tasks, error: $error)
      }
      if let connections = tasks.connections, let providers = tasks.providers {
        ForEach(connections) { connection in
          TaskConnectionSection(tasks: tasks, connection: connection, error: $error)
        }
        let unconnected = providers.filter { provider in !connections.contains { $0.provider == provider.id } }
        if !unconnected.isEmpty {
          Section {
            ForEach(unconnected) { provider in connectRow(provider) }
          } header: {
            Text(connections.isEmpty ? "Sync with a to-do app" : "Other apps")
          } footer: {
            Text("Tasks sync both ways. Disconnecting removes them from qali, never from the app.")
              .foregroundStyle(.secondary)
          }
        }
      } else {
        Section { ProgressView().frame(maxWidth: .infinity) }
      }
    }
    .formStyle(.grouped)
    .saveErrors($error)
  }

  @ViewBuilder
  private func connectRow(_ provider: TaskProvider) -> some View {
    let linking = model.linkingTaskApp == provider.id
    SettingsRow {
      if linking {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          // A browser other than Safari may not report its window being
          // closed, so the wait needs a way out.
          Button("Cancel") { model.cancelLinkAccount() }
        }
      } else {
        Button("Connect…") { connect(provider) }
          .disabled(!provider.connectable || model.linkingTaskApp != nil)
      }
    } title: {
      HStack(spacing: 10) {
        TaskAppMark(provider: provider.id, size: 22)
        Text(provider.name)
      }
    } detail: {
      Text(
        linking
          ? "Sign in to \(provider.name) in your browser, then come back here."
          : provider.connectable
            ? "Brings your \(provider.name) projects and tasks into qali"
            : "Not available yet"
      )
    }
  }

  private func connect(_ provider: TaskProvider) {
    Task {
      do {
        try await model.linkTaskApp(provider.id)
      } catch AuthError.callback(let code) {
        error = Self.linkErrorMessage(code, app: provider.name)
      } catch AuthError.browserUnavailable {
        error = AuthError.browserUnavailable.localizedDescription
      } catch {
        self.error = "Couldn't connect \(provider.name). Please try again."
      }
    }
  }

  /// The link callback's error codes, worded for a to-do app.
  static func linkErrorMessage(_ code: String, app: String) -> String {
    switch code {
    case "account_already_linked_to_different_user":
      "That \(app) account is already connected to a different qali user."
    case "link_session_mismatch":
      "Sign out and back in, then connect \(app) again."
    case "access_denied":
      "\(app) didn't grant access, so nothing was connected."
    default:
      "Couldn't connect \(app). Please try again."
    }
  }
}

/// One connected to-do app account.
private struct TaskConnectionSection: View {
  let tasks: TasksData
  let connection: TaskConnection
  @Binding var error: String?

  @State private var confirmDisconnect = false
  @State private var disconnecting = false
  @State private var syncing = false

  private var errored: Bool { connection.status == "error" }
  private var paused: Bool { connection.status == "paused" }

  var body: some View {
    Section {
      HStack(spacing: 12) {
        TaskAppMark(provider: connection.provider, size: 36)
        VStack(alignment: .leading, spacing: 2) {
          Text(connection.providerName).font(.headline)
          Text(connection.displayName ?? "Connected").foregroundStyle(.secondary)
        }
        .lineLimit(1)
        .truncationMode(.middle)
        Spacer()
      }
      .padding(.vertical, 2)

      SettingsRow {
        Button {
          syncing = true
          save("Couldn't sync \(connection.providerName).", into: $error) {
            defer { syncing = false }
            try await tasks.sync(connection)
          }
        } label: {
          if syncing {
            HStack(spacing: 6) {
              ProgressView().controlSize(.mini)
              Text("Syncing…")
            }
          } else {
            Label("Sync Now", systemImage: "arrow.clockwise")
          }
        }
        .disabled(paused || syncing)
      } title: {
        HStack(spacing: 6) {
          Text("Sync")
          Circle()
            .fill(errored ? Color.red : paused ? Color.secondary.opacity(0.5) : Color.green)
            .frame(width: 7, height: 7)
        }
      } detail: {
        TimelineView(.everyMinute) { context in
          Text(syncDescription(now: context.date))
            .foregroundStyle(errored ? Color.red : Color.secondary)
        }
      }

      SettingsRow("Disconnect", detail: "Removes its lists and tasks from qali") {
        Button(disconnecting ? "Disconnecting…" : "Disconnect…", role: .destructive) {
          confirmDisconnect = true
        }
        .disabled(disconnecting)
      }
    }
    .confirmationDialog("Disconnect \(connection.providerName)?", isPresented: $confirmDisconnect) {
      Button("Disconnect", role: .destructive) {
        disconnecting = true
        Task {
          do { try await tasks.disconnect(connection) } catch {
            self.error = "Couldn't disconnect \(connection.providerName)."
          }
          disconnecting = false
        }
      }
    } message: {
      Text("Its lists and tasks are removed from qali. Nothing is deleted from \(connection.providerName).")
    }
  }

  private func syncDescription(now: Date) -> String {
    if errored { return connection.lastError ?? "Needs attention" }
    if paused { return "Paused, not syncing" }
    guard let last = connection.lastSyncAt else { return "Not synced yet" }
    let date = Date(timeIntervalSince1970: last / 1000)
    if now.timeIntervalSince(date) < 60 { return "Synced just now" }
    let formatter = RelativeDateTimeFormatter()
    formatter.unitsStyle = .full
    return "Synced \(formatter.localizedString(for: date, relativeTo: now))"
  }
}

/// A to-do app's mark: its logo where qali has one (Todoist's, from the
/// thesvg package), else its initial on a grey tile.
struct TaskAppMark: View {
  let provider: String
  var size: CGFloat = 22

  /// The asset-catalog logo for a provider.
  static func logo(_ provider: String) -> String? {
    provider == "todoist" ? "Todoist" : nil
  }

  var body: some View {
    Group {
      if let logo = Self.logo(provider) {
        Image(logo).resizable().interpolation(.high).scaledToFit()
      } else {
        let tile = RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
        Text(provider.prefix(1).uppercased())
          .font(.system(size: size * 0.55, weight: .bold, design: .rounded))
          .foregroundStyle(.white)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Color.gray.gradient, in: tile)
          .overlay(tile.strokeBorder(.white.opacity(0.18), lineWidth: 0.5))
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}
