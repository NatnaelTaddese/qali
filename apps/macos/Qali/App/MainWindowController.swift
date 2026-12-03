import AppKit
import SwiftUI

/// The app's one window: an AppKit window whose content view is SwiftUI.
///
/// The content runs under a transparent titlebar, so each screen draws edge to
/// edge and the traffic lights float over it, which is what lets glass in the
/// content sit against the window's own backdrop instead of under a title bar.
final class MainWindowController: NSWindowController {
  init(model: AppModel) {
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered,
      defer: false
    )
    window.title = "Qali"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.toolbarStyle = .unified
    window.backgroundColor = Palette.AppKit.background
    window.minSize = NSSize(width: 520, height: 480)
    window.tabbingMode = .disallowed
    window.isReleasedWhenClosed = false

    let host = NSHostingView(rootView: RootView().environment(model))
    // The window owns its size; SwiftUI's ideal size must not resize it.
    host.sizingOptions = []
    // Lets a screen declare its toolbar in SwiftUI (`.toolbar`) and have it
    // become the window's real NSToolbar, glass and all.
    host.sceneBridgingOptions = [.toolbars]
    window.contentView = host

    window.center()
    window.setFrameAutosaveName(Self.autosaveName)
    super.init(window: window)

    // Entering full screen, and becoming key in it (a window restored to
    // full screen at launch may not announce the entry).
    let center = NotificationCenter.default
    for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didBecomeKeyNotification] {
      observers.append(
        center.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.fillFullScreenToolbar() }
        })
    }
  }

  private var observers: [NSObjectProtocol] = []

  /// In full screen AppKit moves the toolbar into a window of its own, whose
  /// content view paints an opaque system grey behind the items, so the
  /// toolbar no longer sits on the calendar's header colour as it does under
  /// the transparent titlebar of a window. A fill in that colour at the back
  /// of the toolbar window covers the grey; the items still draw over it.
  private func fillFullScreenToolbar() {
    guard let window, window.styleMask.contains(.fullScreen) else { return }
    for bar in NSApp.windows where bar !== window
      && NSStringFromClass(type(of: bar)).contains("ToolbarFullScreen") {
      guard let content = bar.contentView,
        !content.subviews.contains(where: { $0 is ToolbarHeaderFill })
      else { continue }
      let fill = ToolbarHeaderFill(frame: content.bounds)
      fill.autoresizingMask = [.width, .height]
      content.addSubview(fill, positioned: .below, relativeTo: nil)
    }
  }

  /// Also how the notifier knows the calendar window is the one in front.
  static let autosaveName = "QaliMainWindow"

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("MainWindowController is created in code")
  }
}

/// The calendar's header colour, filling the full-screen toolbar window.
private final class ToolbarHeaderFill: NSView {
  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override var wantsUpdateLayer: Bool { true }

  // Runs again when the appearance changes, so light and dark both match.
  override func updateLayer() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = (NSColor(named: "calendarHeader") ?? .windowBackgroundColor).cgColor
    }
  }

  // Clicks fall through to the toolbar's own views.
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
