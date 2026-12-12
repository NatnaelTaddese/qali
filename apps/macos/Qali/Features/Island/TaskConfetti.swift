import AppKit
import SwiftUI

/// The little celebration when a task is ticked done: a pop of confetti
/// around the tick and one firm trackpad tap.
enum TaskConfetti {
  /// How long a burst flies.
  static let duration: TimeInterval = 0.8

  /// The tap, when the Haptic feedback setting is on. Only a finger resting
  /// on a Force Touch trackpad feels it.
  @MainActor static func tap() {
    guard EventDrag.hapticsEnabled else { return }
    NSHapticFeedbackManager.defaultPerformer.perform(.levelChange, performanceTime: .now)
  }

  #if DEBUG
    /// `-QaliConfetti 0.3` holds every done tick's burst at that point of
    /// its flight, for still captures.
    static var frozen: Double? {
      let value = UserDefaults.standard.double(forKey: "QaliConfetti")
      return value > 0 ? value : nil
    }
  #endif
}

/// Confetti thrown out from the middle of the view, falling a little as it
/// fades. Each burst scatters differently (`seed`). It ignores clicks and
/// draws past its own frame, so it sits as an overlay on a small control.
struct ConfettiBurst: View {
  /// When the burst started.
  let start: Date
  let seed: UInt64
  /// The tick's own colour, mixed into the confetti.
  let tint: Color
  /// How far the pieces fly, in points.
  var reach: CGFloat = 26

  var body: some View {
    TimelineView(.animation) { timeline in
      let progress = progress(at: timeline.date)
      Canvas { context, size in
        guard progress < 1 else { return }
        let centre = CGPoint(x: size.width / 2, y: size.height / 2)
        for piece in Self.pieces(seed: seed) {
          draw(piece, progress: progress, from: centre, in: &context)
        }
      }
    }
    .frame(width: reach * 3.2, height: reach * 3.2)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  private func progress(at date: Date) -> Double {
    #if DEBUG
      if let frozen = TaskConfetti.frozen { return frozen }
    #endif
    return min(max(date.timeIntervalSince(start) / TaskConfetti.duration, 0), 1)
  }

  private func draw(_ piece: Piece, progress t: Double, from centre: CGPoint, in context: inout GraphicsContext) {
    // Out fast, then easing off; a touch of gravity pulls it down late on.
    let out = 1 - pow(1 - t, 3)
    let distance = reach * piece.distance * out
    let fall = 10 * t * t
    let point = CGPoint(
      x: centre.x + cos(piece.angle) * distance,
      y: centre.y + sin(piece.angle) * distance + fall
    )
    // Pops in at full size, shrinks and fades over the last stretch.
    let fade = t < 0.55 ? 1 : max(0, 1 - (t - 0.55) / 0.45)
    let scale = 0.6 + 0.4 * min(t / 0.12, 1)
    var layer = context
    layer.opacity = fade
    layer.translateBy(x: point.x, y: point.y)
    layer.rotate(by: .degrees(piece.spin * 360 * t + piece.tilt))
    layer.scaleBy(x: scale * (piece.flutter ? cos(t * 12) : 1), y: scale)
    let colour = piece.colour < 0 ? tint : Palette.event(piece.colour)
    switch piece.shape {
    case .dot:
      layer.fill(Path(ellipseIn: CGRect(x: -1.6, y: -1.6, width: 3.2, height: 3.2)), with: .color(colour))
    case .strip:
      layer.fill(Path(roundedRect: CGRect(x: -2.6, y: -1.1, width: 5.2, height: 2.2), cornerRadius: 1.1), with: .color(colour))
    case .squiggle:
      var path = Path()
      path.move(to: CGPoint(x: -3, y: 0))
      path.addCurve(to: CGPoint(x: 3, y: 0), control1: CGPoint(x: -1, y: -2.6), control2: CGPoint(x: 1, y: 2.6))
      layer.stroke(path, with: .color(colour), style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
    }
  }

  struct Piece {
    enum Shape { case dot, strip, squiggle }
    let angle: Double
    let distance: Double
    let spin: Double
    let tilt: Double
    let flutter: Bool
    let shape: Shape
    /// An event palette index, or -1 for the tick's own colour.
    let colour: Int
  }

  /// A dozen or so pieces spread evenly round the circle with a little
  /// jitter, so a burst never clumps on one side.
  static func pieces(seed: UInt64) -> [Piece] {
    var random = SplitMix(seed: seed)
    let count = 14
    let colours = [-1, 1, 3, 4, 5, 6, 7, -1]
    return (0..<count).map { index in
      let base = Double(index) / Double(count) * 2 * .pi
      return Piece(
        angle: base + random.next(in: -0.22...0.22),
        distance: random.next(in: 0.62...1.0),
        spin: random.next(in: -1.2...1.2),
        tilt: random.next(in: 0...180),
        flutter: random.next(in: 0...1) < 0.35,
        shape: [.dot, .strip, .strip, .squiggle][index % 4],
        colour: colours[Int(random.next(in: 0...0.999) * Double(colours.count))]
      )
    }
  }
}

/// A small seeded generator, so a burst's scatter is fixed once it starts.
private struct SplitMix {
  var state: UInt64

  init(seed: UInt64) { state = seed }

  mutating func next(in range: ClosedRange<Double>) -> Double {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    z ^= z >> 31
    let unit = Double(z >> 11) / Double(1 << 53)
    return range.lowerBound + unit * (range.upperBound - range.lowerBound)
  }
}
