import AppKit
import SwiftUI

/// How tall the hours are drawn, as a multiple of the height that fits the
/// whole day in the window. A trackpad pinch over the hours changes it; it
/// stays as set across launches, and follows the window's height so a taller
/// window keeps the same share of the day in view.
enum HourZoom {
  static let key = "hourZoom"
  /// The tallest an hour gets, however short the window.
  static let maxHour: CGFloat = 200

  /// The zoom kept between the fitted day and the tallest hour.
  static func clamp(_ zoom: CGFloat, fit: CGFloat) -> CGFloat {
    min(max(zoom, 1), max(maxHour / max(fit, 1), 1))
  }
}

/// A pinch in progress: the time under the fingers and where they are in the
/// hours' viewport, so the zoom grows around that point. Kept out of
/// observation; only `zoom` drives the grid.
final class HourPinchAnchor {
  /// Hours since midnight under the pinch when it began.
  var time: CGFloat = 0
  /// The pinch's distance from the viewport's top.
  var y: CGFloat = 0
  var zoom: CGFloat = 1
}

/// Feeds the hours the trackpad's pinch (magnify) events that land inside
/// its frame. Like `StripScrollCatcher`, it takes them through a local event
/// monitor bounded to its own frame, so the cards and the hour scroll view
/// underneath never see them, and it lets alone pinches over a panel that
/// floats on the grid.
struct HourPinchCatcher: NSViewRepresentable {
  enum Phase { case began, changed, ended }

  /// Whether the hours are showing (not under the month grid).
  let isEnabled: Bool
  /// The phase, the change in magnification since the last event, and the
  /// pinch's distance from the catcher's top.
  let onPinch: (Phase, CGFloat, CGFloat) -> Void

  func makeNSView(context: Context) -> CatcherView {
    let view = CatcherView()
    view.isEnabled = isEnabled
    view.onPinch = onPinch
    return view
  }

  func updateNSView(_ view: CatcherView, context: Context) {
    view.isEnabled = isEnabled
    view.onPinch = onPinch
  }

  static func dismantleNSView(_ view: CatcherView, coordinator: ()) {
    view.stop()
  }

  final class CatcherView: NSView {
    var isEnabled = true
    var onPinch: ((Phase, CGFloat, CGFloat) -> Void)?
    private var monitor: Any?
    /// Whether this view took the pinch's first event, so it also takes the
    /// rest wherever the fingers drift.
    private var pinching = false

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      stop()
      guard window != nil else { return }
      monitor = NSEvent.addLocalMonitorForEvents(matching: .magnify) { [weak self] event in
        guard let self else { return event }
        return self.handle(event) ? nil : event
      }
      #if DEBUG
        if let script = UserDefaults.standard.string(forKey: "QaliPinch") { DebugPinch.run(script, in: self) }
      #endif
    }

    func stop() {
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
      pinching = false
    }

    /// Hands the event on as a phase; true if it was this view's.
    private func handle(_ event: NSEvent) -> Bool {
      guard let window, event.window === window else { return false }
      let point = convert(event.locationInWindow, from: nil)
      if event.phase.contains(.began) {
        guard isEnabled, bounds.contains(point), !ScrollShield.covers(event.locationInWindow, in: window) else {
          return false
        }
        pinching = true
        onPinch?(.began, event.magnification, point.y)
        return true
      }
      guard pinching else { return false }
      if event.phase.contains(.ended) || event.phase.contains(.cancelled) {
        pinching = false
        onPinch?(.ended, event.magnification, point.y)
      } else {
        onPinch?(.changed, event.magnification, point.y)
      }
      return true
    }
  }
}

#if DEBUG
  /// `-QaliPinch 1.8` pinches the hours open to 1.8 times their height (below
  /// 1 pinches them closed), over the viewport's middle, three seconds after
  /// launch; `-QaliPinch 1.8@120` pinches 120 points down from the
  /// viewport's top instead. The steps go straight to the catcher's handler,
  /// never through the system's event queue.
  enum DebugPinch {
    static func run(_ script: String, in view: HourPinchCatcher.CatcherView) {
      let parts = script.split(separator: "@").compactMap { Double($0) }
      guard let factor = parts.first, factor > 0 else { return }
      Task { @MainActor [weak view] in
        try? await Task.sleep(for: .seconds(3))
        guard let view, view.isEnabled else { return }
        let y = parts.count > 1 ? CGFloat(parts[1]) : view.bounds.midY
        let steps = 30
        // Equal ratios each step, given as the deltas a trackpad reports.
        let ratio = pow(factor, 1 / Double(steps))
        view.onPinch?(.began, 0, y)
        for _ in 0..<steps {
          try? await Task.sleep(for: .microseconds(8333))
          view.onPinch?(.changed, CGFloat(ratio - 1), y)
        }
        view.onPinch?(.ended, 0, y)
      }
    }
  }
#endif
