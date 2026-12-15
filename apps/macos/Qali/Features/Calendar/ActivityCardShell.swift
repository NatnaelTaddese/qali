import AppKit
import SwiftUI

/// The activity card's outline: a rounded card with room on one side for a
/// nub that points at the bar. The nub grows out while the card is focused
/// (`nub` 1) and folds back into the edge while it only previews a hover
/// (`nub` 0), so the card keeps its place and size either way.
nonisolated struct ActivityCardShape: Shape {
  /// 0 for a plain rounded card, 1 for the full nub.
  var nub: CGFloat
  /// The nub's middle, down from the card's top.
  var nubY: CGFloat
  /// The nub on the card's leading edge (the card right of the bar).
  var leading: Bool

  static let corner: CGFloat = 16
  /// The room kept beside the card for the nub, and its reach and half height.
  static let room: CGFloat = 10
  static let reach: CGFloat = 8
  static let halfHeight: CGFloat = 9

  var animatableData: AnimatablePair<CGFloat, CGFloat> {
    get { AnimatablePair(nub, nubY) }
    set {
      nub = newValue.first
      nubY = newValue.second
    }
  }

  func path(in rect: CGRect) -> Path {
    let body = CGRect(
      x: leading ? rect.minX + Self.room : rect.minX, y: rect.minY,
      width: rect.width - Self.room, height: rect.height)
    let path = Path(roundedRect: body, cornerRadius: Self.corner, style: .continuous)
    guard nub > 0.01 else { return path }
    // Kept off the corners.
    let h = Self.halfHeight
    let y = min(max(rect.minY + nubY, body.minY + Self.corner + h), body.maxY - Self.corner - h)
    // Drawn for the leading edge, mirrored for the trailing one.
    let edge = leading ? body.minX : body.maxX
    let out: CGFloat = leading ? -1 : 1
    let tip = Self.reach * nub
    func p(_ dx: CGFloat, _ dy: CGFloat) -> CGPoint { CGPoint(x: edge + out * dx, y: y + dy) }
    var tail = Path()
    // Flared into the edge, a soft rounded tip.
    tail.move(to: p(-1, -h - 3))
    tail.addCurve(to: p(tip - 1.4, -1.6), control1: p(0.4, -h * 0.55), control2: p(tip * 0.55, -h * 0.3))
    tail.addQuadCurve(to: p(tip - 1.4, 1.6), control: p(tip + 0.2, 0))
    tail.addCurve(to: p(-1, h + 3), control1: p(tip * 0.55, h * 0.3), control2: p(0.4, h * 0.55))
    tail.closeSubpath()
    // One outline, so the glass reads card and nub as a single piece.
    return Path(path.cgPath.union(tail.cgPath))
  }
}

/// Closes the focused activity card on a click anywhere but the card or a
/// bar (a bar's own click moves the card there instead), or on Escape.
@MainActor
final class ActivityClickAway {
  /// Kept current by the card's and the bars' hover.
  var overCard = false
  var overBar = false
  var close: (() -> Void)?

  private var mouse: Any?
  private var keys: Any?

  func start(close: @escaping () -> Void) {
    self.close = close
    if mouse == nil {
      mouse = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
        if let self, !self.overCard, !self.overBar { self.close?() }
        return event
      }
    }
    if keys == nil {
      keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
        guard event.keyCode == 53, let close = self?.close else { return event }
        close()
        return nil
      }
    }
  }

  func stop() {
    if let mouse { NSEvent.removeMonitor(mouse) }
    if let keys { NSEvent.removeMonitor(keys) }
    mouse = nil
    keys = nil
    close = nil
    overCard = false
  }
}
