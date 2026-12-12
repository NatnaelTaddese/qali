import QaliDomain
import SwiftUI

/// Settings > Tasks' lists: the Inbox, then every other list in order, each
/// with its colour and name. The dot recolours a list, a double-click (or the
/// pencil) renames it, dragging reorders it, and New List adds one, in qali
/// or in a connected app that keeps lists.
struct TaskListsSection: View {
  let tasks: TasksData
  @Binding var error: String?

  @State private var adding = false
  @State private var deleting: TaskList?

  var body: some View {
    let lists = tasks.lists
    Section {
      ForEach(lists) { list in
        TaskListRow(
          tasks: tasks,
          list: list,
          error: $error,
          canMoveUp: !list.isInbox && lists.firstIndex(of: list).map { $0 > 1 } == true,
          canMoveDown: !list.isInbox && list.id != lists.last?.id,
          move: { offset in step(list, by: offset) },
          delete: { deleting = list }
        )
        .moveDisabled(list.isInbox)
      }
      .onMove(perform: drag)

      if adding {
        NewTaskListRow(tasks: tasks, error: $error) { adding = false }
      } else {
        Button {
          adding = true
        } label: {
          Label("New List", systemImage: "plus")
        }
        .buttonStyle(.borderless)
      }
    } header: {
      Text("Lists")
    } footer: {
      Text("New tasks go to the Inbox. Type #name in the add line to put one in a list, or make a new one.")
        .foregroundStyle(.secondary)
    }
    #if DEBUG
      // `-QaliNewTaskList YES` opens the New List row.
      .task { if UserDefaults.standard.bool(forKey: "QaliNewTaskList") { adding = true } }
    #endif
    .confirmationDialog(
      "Delete “\(deleting?.name ?? "")”?",
      isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
      presenting: deleting
    ) { list in
      Button("Move Tasks to Inbox") { remove(list, moveTasksToInbox: true) }
      Button("Delete List and Tasks", role: .destructive) { remove(list, moveTasksToInbox: false) }
    } message: { list in
      if let app = list.providerName {
        Text("The project is deleted in \(app) too, with its tasks there. Moving keeps them in qali's Inbox.")
      } else {
        Text("Its tasks can move to the Inbox, or be deleted with it.")
      }
    }
  }

  // MARK: Ordering

  /// A drag in the list. The Inbox stays first.
  private func drag(_ source: IndexSet, _ destination: Int) {
    let lists = tasks.lists
    guard let from = source.first, !lists[from].isInbox else { return }
    var ids = lists.map(\.id)
    ids.move(fromOffsets: source, toOffset: max(destination, lists.first?.isInbox == true ? 1 : 0))
    reorder(ids, moved: lists[from].id)
  }

  /// Move Up / Move Down.
  private func step(_ list: TaskList, by offset: Int) {
    var ids = tasks.lists.map(\.id)
    guard let from = ids.firstIndex(of: list.id) else { return }
    let to = from + offset
    guard ids.indices.contains(to), tasks.list(id: ids[to])?.isInbox != true else { return }
    ids.swapAt(from, to)
    reorder(ids, moved: list.id)
  }

  private func reorder(_ ids: [String], moved: String) {
    let order = ids.filter { tasks.list(id: $0)?.isInbox != true }
    Task {
      do { try await tasks.reorderLists(order, moved: moved) } catch {
        self.error = TasksData.failure("move the list", error)
      }
    }
  }

  private func remove(_ list: TaskList, moveTasksToInbox: Bool) {
    Task {
      do { try await tasks.deleteList(list, moveTasksToInbox: moveTasksToInbox) } catch {
        self.error = TasksData.failure("delete “\(list.name)”", error)
      }
    }
  }
}

// MARK: - Rows

private struct TaskListRow: View {
  let tasks: TasksData
  let list: TaskList
  @Binding var error: String?
  let canMoveUp: Bool
  let canMoveDown: Bool
  let move: (Int) -> Void
  let delete: () -> Void

  @State private var editing = false
  @State private var draft = ""
  @State private var hovering = false
  @FocusState private var fieldFocused: Bool

  var body: some View {
    HStack(spacing: 10) {
      ListColorButton(color: list.color, editable: list.writable) { color in
        guard color != list.color else { return }
        Task {
          do { try await tasks.updateList(list, color: color) } catch {
            self.error = TasksData.failure("recolour “\(list.name)”", error)
          }
        }
      }

      if editing {
        TextField("Name", text: $draft, prompt: Text("Name"))
          .labelsHidden()
          .textFieldStyle(.roundedBorder)
          .focused($fieldFocused)
          .onSubmit(commit)
          .onExitCommand { editing = false }
          .onChange(of: fieldFocused) { _, focused in if !focused && editing { commit() } }
      } else {
        Text(list.name)
          .lineLimit(1)
          .truncationMode(.tail)
          .onTapGesture(count: 2) { if list.canRename { startEditing() } }
      }

      Spacer(minLength: 8)

      if !editing && list.canRename {
        Button("Rename", systemImage: "pencil", action: startEditing)
          .labelStyle(.iconOnly)
          .buttonStyle(.borderless)
          .foregroundStyle(.secondary)
          .opacity(hovering ? 1 : 0)
          .help("Rename")
      }

      trailing
    }
    .contentShape(.rect)
    .onHover { hovering = $0 }
    .contextMenu {
      if list.canRename { Button("Rename…", action: startEditing) }
      if list.writable {
        Menu("Colour") {
          ForEach(TaskList.colors, id: \.self) { color in
            Button {
              Task { try? await tasks.updateList(list, color: color) }
            } label: {
              Text(color == "neutral" ? "Grey" : "Colour \(color)")
              if color == list.color { Image(systemName: "checkmark") }
            }
          }
        }
      }
      if !list.isInbox {
        Divider()
        Button("Move Up") { move(-1) }.disabled(!canMoveUp)
        Button("Move Down") { move(1) }.disabled(!canMoveDown)
      }
      if list.canDelete {
        Divider()
        Button("Delete…", role: .destructive, action: delete)
      }
    }
  }

  /// What kind of list it is, at the row's end.
  @ViewBuilder private var trailing: some View {
    if list.isInbox {
      Text("Default").foregroundStyle(.secondary)
    } else if let provider = list.provider {
      HStack(spacing: 6) {
        if !list.writable {
          Image(systemName: "lock")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.secondary)
        }
        if TaskAppMark.logo(provider) != nil {
          TaskAppMark(provider: provider, size: 16)
        } else {
          Text(list.providerName ?? provider).foregroundStyle(.secondary)
        }
      }
      .help(list.writable ? "Synced with \(list.providerName ?? provider)" : "Read-only in \(list.providerName ?? provider)")
    }
  }

  private func startEditing() {
    draft = list.name
    editing = true
    fieldFocused = true
  }

  private func commit() {
    editing = false
    let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed != list.name else { return }
    Task {
      do { try await tasks.updateList(list, name: String(trimmed.prefix(TaskList.maxNameLength))) } catch {
        self.error = TasksData.failure("rename “\(list.name)”", error)
      }
    }
  }
}

/// The row a new list is written in: its colour, its name and, with an app
/// connected that keeps lists, where it lives. Return makes it; Escape, or
/// leaving it empty, puts it away.
private struct NewTaskListRow: View {
  let tasks: TasksData
  @Binding var error: String?
  let done: () -> Void

  @State private var name = ""
  @State private var color = "1"
  /// The connection it is made in; nil for qali's own.
  @State private var connectionId: String?
  @State private var busy = false
  @FocusState private var focused: Bool

  /// Connected apps a list can be made in.
  private var apps: [TaskConnection] {
    (tasks.connections ?? []).filter { $0.status == "active" && $0.provider == "todoist" }
  }

  var body: some View {
    HStack(spacing: 10) {
      ListColorButton(color: color) { color = $0 }
      TextField("List name", text: $name, prompt: Text("List name"))
        .labelsHidden()
        .textFieldStyle(.roundedBorder)
        .focused($focused)
        .onSubmit(create)
        .onExitCommand(perform: done)
        .disabled(busy)
      if !apps.isEmpty {
        Picker("In", selection: $connectionId) {
          Text("qali").tag(String?.none)
          ForEach(apps) { app in
            Text(app.providerName).tag(String?.some(app.id))
          }
        }
        .labelsHidden()
        .fixedSize()
        .help("Where the list lives")
      }
      if busy {
        ProgressView().controlSize(.small)
      } else {
        Button("Add", action: create)
          .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
      }
    }
    .onAppear {
      color = tasks.nextListColor()
      focused = true
    }
    .onChange(of: focused) { _, now in
      if !now, !busy, name.trimmingCharacters(in: .whitespaces).isEmpty { done() }
    }
  }

  private func create() {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !busy else { return }
    busy = true
    Task {
      defer { busy = false }
      do {
        try await tasks.createList(
          name: String(trimmed.prefix(TaskList.maxNameLength)), color: color, connectionId: connectionId
        )
        done()
      } catch {
        self.error = TasksData.failure("make the list", error)
      }
    }
  }
}

// MARK: - Colour

/// A list's colour as a dot that opens the nine swatches.
struct ListColorButton: View {
  let color: String
  var editable = true
  let pick: (String) -> Void
  @State private var open = false

  var body: some View {
    Button {
      open.toggle()
    } label: {
      Circle()
        .fill(Palette.event(TaskList.colorKey(color)))
        .frame(width: 12, height: 12)
        .frame(width: 20, height: 20)
        .contentShape(.circle)
    }
    .buttonStyle(.plain)
    .disabled(!editable)
    .help("List colour")
    .accessibilityLabel("List colour")
    .popover(isPresented: $open, arrowEdge: .bottom) {
      ListColorSwatches(selected: color) { choice in
        pick(choice)
        open = false
      }
      .padding(10)
    }
  }
}

/// The colours a list can take, the chosen one ticked.
struct ListColorSwatches: View {
  let selected: String
  let pick: (String) -> Void

  var body: some View {
    HStack(spacing: 6) {
      ForEach(TaskList.colors, id: \.self) { color in
        let label = color == "neutral" ? "Grey" : "Colour \(color)"
        Button {
          pick(color)
        } label: {
          Circle()
            .fill(Palette.event(TaskList.colorKey(color)))
            .frame(width: 18, height: 18)
            .overlay {
              if color == selected {
                Image(systemName: "checkmark")
                  .font(.system(size: 9, weight: .bold))
                  .foregroundStyle(.white)
              }
            }
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .help(label)
        .accessibilityLabel(label)
        .accessibilityAddTraits(color == selected ? .isSelected : [])
      }
    }
  }
}
