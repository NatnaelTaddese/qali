import SwiftUI

/// The dock's four buttons, as faces of the island's nav row.
enum DockFace: Equatable {
  case calendar, tasks, newEvent, booking

  /// The dock button an island face belongs to, so closing a face can hand
  /// its fill back to Calendar. Faces opened from elsewhere (an event, the
  /// account, search) have none.
  init?(_ view: IslandView) {
    switch view {
    case .tasks, .task: self = .tasks
    case .create: self = .newEvent
    case .booking, .bookingRequest: self = .booking
    default: return nil
    }
  }
}

/// Fixed colours of the dock glyphs; everything else is the button's ink.
enum DockInk {
  /// The app icon's red header: the one accent each line glyph carries.
  static let red = Color(red: 239 / 255, green: 55 / 255, blue: 61 / 255)
  /// `--event-4`, the Tasks card.
  static let green = Palette.event(4)
  /// The dark ink drawn on the solid green card.
  static let greenInk = Color(red: 20 / 255, green: 48 / 255, blue: 29 / 255)
  /// The resting ink: the text colour 72% of the way from the background,
  /// as one solid colour. Translucent ink doubled up wherever a glyph's
  /// lines crossed or met its fills.
  static let rest = Palette.foreground.mix(with: Palette.background, by: 0.28)
}

/// One dock glyph, drawn on a 24pt grid like the design canvas: round 2pt
/// outlines at rest (2.6 once filled) in the button's colour with
/// a Qali-red accent ("Soft line"), and Tasks as a green card ("Gummy"). `fill` crossfades the outline into a
/// solid version that pops in from 0.78 (a spring may carry it past 1, which
/// is the overshoot); `beat` plays the face's own flourish after it fills.
/// Calendar also melts into a ring spinner (`morph`) while a sync runs.
///
/// Filled shapes punch their inner lines out of the glyph, so the island's
/// glass shows through whatever is behind it.
struct DockGlyph: View, Animatable {
  let face: DockFace
  /// 0 outline, 1 filled.
  var fill: Double
  /// 0 → 1 after the glyph fills: the dot drops, the card wiggles, the plus
  /// turns, the clock hand sweeps.
  var beat: Double
  /// Calendar only: 0 the calendar, 1 the ring spinner.
  var morph: Double = 0
  /// Calendar only: how much of the ring is drawn (open while spinning,
  /// closed just before it turns back into the calendar).
  var arc: Double = 1
  /// Calendar only: the spinner's turn, from a timeline.
  var spin: Angle = .zero

  var animatableData: AnimatablePair<AnimatablePair<Double, Double>, AnimatablePair<Double, Double>> {
    get { AnimatablePair(AnimatablePair(fill, beat), AnimatablePair(morph, arc)) }
    set {
      fill = newValue.first.first
      beat = newValue.first.second
      morph = newValue.second.first
      arc = newValue.second.second
    }
  }

  var body: some View {
    Canvas { context, size in
      context.scaleBy(x: size.width / 24, y: size.height / 24)
      let shown = min(max(fill, 0), 1)
      let beat = min(max(beat, 0), 1)
      if shown < 1 {
        var line = context
        line.opacity = 1 - shown
        drawLine(in: &line)
      }
      if shown > 0 {
        var solid = context
        solid.opacity = shown
        // The pop: grow about the centre from 0.78, overshooting with the spring.
        let scale = 0.78 + 0.22 * max(fill, 0)
        solid.translateBy(x: 12, y: 12)
        solid.scaleBy(x: scale, y: scale)
        solid.translateBy(x: -12, y: -12)
        drawSolid(in: &solid, beat: beat)
      }
    }
    .accessibilityHidden(true)
  }

  // MARK: Outline ("Soft line")

  /// The outline's stroke, lighter than the filled glyph's 2.6 so the
  /// active button stands out from the rest. The plus, having nothing but
  /// its two lines, draws half a point heavier.
  static let line: CGFloat = 2

  private func drawLine(in context: inout GraphicsContext) {
    switch face {
    case .calendar:
      var path = Path(roundedRect: CGRect(x: 3.5, y: 5, width: 17, height: 15.5), cornerRadius: 5, style: .continuous)
      path.addLines([CGPoint(x: 8, y: 3), CGPoint(x: 8, y: 6.5)])
      path.addLines([CGPoint(x: 16, y: 3), CGPoint(x: 16, y: 6.5)])
      path.addLines([CGPoint(x: 3.5, y: 10.5), CGPoint(x: 20.5, y: 10.5)])
      context.stroke(path, with: .foreground, style: Self.stroke(Self.line))
      context.fill(Self.circle(15.5, 15.5, 2), with: .color(DockInk.red))

    case .tasks:
      let card = Path(roundedRect: CGRect(x: 3.5, y: 3, width: 17, height: 18), cornerRadius: 5.5, style: .continuous)
      context.fill(card, with: .color(DockInk.green.opacity(0.35)))
      context.fill(Self.circle(8.6, 9, 2.4), with: .color(DockInk.green))
      var lines = card
      lines.addPath(Self.circle(8.6, 15, 2.1))
      lines.addLines([CGPoint(x: 12.8, y: 9), CGPoint(x: 17, y: 9)])
      lines.addLines([CGPoint(x: 12.8, y: 15), CGPoint(x: 16, y: 15)])
      context.stroke(lines, with: .foreground, style: Self.stroke(Self.line))

    case .newEvent:
      var plus = Path()
      plus.addLines([CGPoint(x: 12, y: 5.5), CGPoint(x: 12, y: 18.5)])
      plus.addLines([CGPoint(x: 5.5, y: 12), CGPoint(x: 18.5, y: 12)])
      context.stroke(plus, with: .foreground, style: Self.stroke(Self.line + 0.5))
      context.fill(Self.circle(19.3, 4.7, 1.7), with: .color(DockInk.red))

    case .booking:
      // The calendar's outline, left open where the clock sits.
      var body = Path()
      body.move(to: CGPoint(x: 11.5, y: 20))
      body.addArc(tangent1End: CGPoint(x: 3.5, y: 20), tangent2End: CGPoint(x: 3.5, y: 5), radius: 5)
      body.addArc(tangent1End: CGPoint(x: 3.5, y: 5), tangent2End: CGPoint(x: 20.5, y: 5), radius: 5)
      body.addArc(tangent1End: CGPoint(x: 20.5, y: 5), tangent2End: CGPoint(x: 20.5, y: 20), radius: 5)
      body.addLine(to: CGPoint(x: 20.5, y: 11))
      body.addLines([CGPoint(x: 8, y: 3), CGPoint(x: 8, y: 6.5)])
      body.addLines([CGPoint(x: 15.5, y: 3), CGPoint(x: 15.5, y: 6.5)])
      context.stroke(body, with: .foreground, style: Self.stroke(Self.line))
      var clock = Self.circle(17, 17, 4.6)
      clock.addLines([CGPoint(x: 17, y: 15), CGPoint(x: 17, y: 17.2), CGPoint(x: 18.4, y: 18.2)])
      context.stroke(clock, with: .color(DockInk.red), style: Self.stroke(Self.line))
    }
  }

  // MARK: Filled (the active button)

  private func drawSolid(in context: inout GraphicsContext, beat: Double) {
    switch face {
    case .calendar:
      drawCalendar(in: &context, beat: beat)

    case .tasks:
      // A little wiggle as it lands, then both rows draw in from the left.
      let wiggle = 10 * sin(beat * .pi * 2) * (1 - beat)
      context.translateBy(x: 12, y: 12)
      context.rotate(by: .degrees(-wiggle))
      context.translateBy(x: -12, y: -12)
      let card = Path(roundedRect: CGRect(x: 3.5, y: 3, width: 17, height: 18), cornerRadius: 5.5, style: .continuous)
      context.fill(card, with: .color(DockInk.green))
      context.fill(Self.circle(8.6, 9, 2.4), with: .color(DockInk.greenInk))
      let grow = min(1, beat * 1.4)
      var lines = Self.circle(8.6, 15, 2.1)
      if grow > 0 {
        lines.addLines([CGPoint(x: 12.8, y: 9), CGPoint(x: 12.8 + 4.2 * grow, y: 9)])
        lines.addLines([CGPoint(x: 12.8, y: 15), CGPoint(x: 12.8 + 3.2 * grow, y: 15)])
      }
      context.stroke(lines, with: .color(DockInk.greenInk), style: Self.stroke(2.6))

    case .newEvent:
      let tile = Path(roundedRect: CGRect(x: 3, y: 3, width: 18, height: 18), cornerRadius: 7, style: .continuous)
      context.fill(tile, with: .foreground)
      // The plus turns a quarter as it lands, punched out of the tile.
      var plus = Path()
      plus.addLines([CGPoint(x: 12, y: 8), CGPoint(x: 12, y: 16)])
      plus.addLines([CGPoint(x: 8, y: 12), CGPoint(x: 16, y: 12)])
      let turn = CGAffineTransform(translationX: 12, y: 12)
        .rotated(by: -.pi / 2 * (1 - beat))
        .translatedBy(x: -12, y: -12)
      var punch = context
      punch.blendMode = .destinationOut
      punch.stroke(plus.applying(turn), with: .color(.black), style: Self.stroke(2.6))
      punch.fill(Self.circle(19.3, 4.7, 2.9), with: .color(.black))
      context.fill(Self.circle(19.3, 4.7, 1.8 * beat), with: .color(DockInk.red))

    case .booking:
      var body = Path(roundedRect: CGRect(x: 3.5, y: 5, width: 17, height: 15), cornerRadius: 5, style: .continuous)
      context.fill(body, with: .foreground)
      body = Path()
      body.addLines([CGPoint(x: 8, y: 3), CGPoint(x: 8, y: 6.5)])
      body.addLines([CGPoint(x: 15.5, y: 3), CGPoint(x: 15.5, y: 6.5)])
      context.stroke(body, with: .foreground, style: Self.stroke(2.6))
      var punch = context
      punch.blendMode = .destinationOut
      punch.fill(Self.circle(17, 17, 6.1), with: .color(.black))
      context.fill(Self.circle(17, 17, 4.8), with: .color(DockInk.red))
      // The hand sweeps one full turn as it lands.
      var hand = Path()
      hand.addLines([CGPoint(x: 17, y: 14.6), CGPoint(x: 17, y: 17.1), CGPoint(x: 18.5, y: 18.1)])
      let sweep = CGAffineTransform(translationX: 17, y: 17)
        .rotated(by: -2 * .pi * (1 - beat))
        .translatedBy(x: -17, y: -17)
      context.stroke(hand.applying(sweep), with: .color(.white), style: Self.stroke(2.1))
    }
  }

  /// The filled calendar, melting into a ring as `morph` goes to 1: the body
  /// rounds into a circle and hollows out into a spinning arc, the binder
  /// rings fold down and the header line and today dot fade away.
  private func drawCalendar(in context: inout GraphicsContext, beat: Double) {
    let m = min(max(morph, 0), 1)
    let rect = CGRect(x: 3.5 + 1.5 * m, y: 5, width: 17 - 3 * m, height: 15.5 - 1.5 * m)
    let body = Path(roundedRect: rect, cornerRadius: 5 + 2 * m, style: .continuous)
    if m < 1 {
      var solid = context
      solid.opacity *= 1 - m
      solid.fill(body, with: .foreground)
    }
    if m > 0 {
      let center = CGPoint(x: rect.midX, y: rect.midY)
      let turn = CGAffineTransform(translationX: center.x, y: center.y)
        .rotated(by: spin.radians)
        .translatedBy(x: -center.x, y: -center.y)
      let ring = body.trimmedPath(from: 0, to: arc).applying(turn)
      context.stroke(ring, with: .foreground, style: Self.stroke(2.7 * m))
    }
    if m < 1 {
      // Binder rings fold down into the top edge.
      let fold = 1 - m
      var rings = Path()
      rings.addLines([CGPoint(x: 8, y: 6.5 - 3.5 * fold), CGPoint(x: 8, y: 6.5)])
      rings.addLines([CGPoint(x: 16, y: 6.5 - 3.5 * fold), CGPoint(x: 16, y: 6.5)])
      var faded = context
      faded.opacity *= fold
      faded.stroke(rings, with: .foreground, style: Self.stroke(2.6))
      var header = Path()
      header.addLines([CGPoint(x: 6.5, y: 10.5), CGPoint(x: 17.5, y: 10.5)])
      var punch = faded
      punch.blendMode = .destinationOut
      punch.stroke(header, with: .color(.black), style: Self.stroke(2.6))
      // Today's dot drops in last, and tucks away for the spinner.
      let drop = 7 * (1 - beat)
      let radius = 2.2 * (0.4 + 0.6 * beat) * fold
      var dot = context
      dot.opacity *= beat * fold
      dot.fill(Self.circle(15.5, 15.5 - drop, radius), with: .color(DockInk.red))
    }
  }

  // MARK: Helpers

  private static func stroke(_ width: CGFloat) -> StrokeStyle {
    StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)
  }

  private static func circle(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat) -> Path {
    Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
  }
}

/// Qali's ghost for the assistant's corner button, in the dock's style: a
/// round outline as heavy as the dock glyphs with solid eyes at rest, and a
/// solid ghost (eyes punched out) while the panel is out. It pops in like a dock glyph and blinks as it lands.
struct MascotGlyph: View, Animatable {
  /// 0 outline, 1 solid; a spring may carry it past 1 for the pop.
  var fill: Double
  /// 0 → 1 after it fills: one blink.
  var beat: Double

  var animatableData: AnimatablePair<Double, Double> {
    get { AnimatablePair(fill, beat) }
    set {
      fill = newValue.first
      beat = newValue.second
    }
  }

  /// The dock's resting outline (2-on-24) on the mascot's 236 grid, a touch
  /// lighter because the ghost is drawn larger.
  private static let stroke = StrokeStyle(lineWidth: 24 * DockGlyph.line / 2.6, lineCap: .round, lineJoin: .round)

  var body: some View {
    Canvas { context, size in
      let grid = Mascot.size
      context.scaleBy(x: size.width / grid, y: size.height / grid)
      let shown = min(max(fill, 0), 1)
      let beat = min(max(beat, 0), 1)
      // Inset so the outline's stroke stays inside the frame.
      let inset = CGAffineTransform(translationX: grid / 2, y: grid / 2)
        .scaledBy(x: 0.92, y: 0.92)
        .translatedBy(x: -grid / 2, y: -grid / 2)
      let body = Mascot.body.applying(inset)
      if shown < 1 {
        var line = context
        line.opacity = 1 - shown
        line.stroke(body, with: .foreground, style: Self.stroke)
        line.fill(eyes(open: 1).applying(inset), with: .foreground)
      }
      if shown > 0 {
        var solid = context
        solid.opacity = shown
        let scale = 0.78 + 0.22 * max(fill, 0)
        solid.translateBy(x: grid / 2, y: grid / 2)
        solid.scaleBy(x: scale, y: scale)
        solid.translateBy(x: -grid / 2, y: -grid / 2)
        solid.fill(body, with: .foreground)
        var punch = solid
        punch.blendMode = .destinationOut
        // One blink: the eyes close halfway through the beat and open again.
        punch.fill(eyes(open: 1 - 0.85 * sin(beat * .pi)).applying(inset), with: .color(.black))
      }
    }
    .accessibilityHidden(true)
  }

  /// The eyes, squashed toward their middles by `open` (1 wide open).
  private func eyes(open: Double) -> Path {
    var path = Path()
    for eye in Mascot.eyes {
      let height = max(eye.height * open, 6)
      let rect = CGRect(x: eye.minX, y: eye.midY - height / 2, width: eye.width, height: height)
      path.addRoundedRect(in: rect, cornerSize: CGSize(width: 14, height: min(14, height / 2)))
    }
    return path
  }
}

/// The toolbar's notification bell in the dock's style: a round 2pt outline
/// at rest and a solid bell while the feed is open, with a red dot (punched
/// clear of the bell) for unread notifications. It swings as it fills and
/// whenever a new notification arrives.
struct BellGlyph: View, Animatable {
  /// 0 outline, 1 solid; a spring may carry it past 1 for the pop.
  var fill: Double
  /// 0 → 1: one swing, dying away.
  var beat: Double
  /// 0 → 1: the unread dot, popping in.
  var dot: Double

  var animatableData: AnimatablePair<AnimatablePair<Double, Double>, Double> {
    get { AnimatablePair(AnimatablePair(fill, beat), dot) }
    set {
      fill = newValue.first.first
      beat = newValue.first.second
      dot = newValue.second
    }
  }

  /// The resting outline, as light as the dock's; the solid bell keeps 2.6.
  private static let stroke = StrokeStyle(lineWidth: DockGlyph.line, lineCap: .round, lineJoin: .round)
  private static let solidStroke = StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round)

  /// The bell's cup, flaring at the rim.
  private static let cup: Path = {
    var path = Path()
    path.move(to: CGPoint(x: 5, y: 17.5))
    path.addLine(to: CGPoint(x: 6.5, y: 15.8))
    path.addArc(tangent1End: CGPoint(x: 6.5, y: 5.5), tangent2End: CGPoint(x: 17.5, y: 5.5), radius: 5.5)
    path.addArc(tangent1End: CGPoint(x: 17.5, y: 5.5), tangent2End: CGPoint(x: 17.5, y: 15.8), radius: 5.5)
    path.addLine(to: CGPoint(x: 17.5, y: 15.8))
    path.addLine(to: CGPoint(x: 19, y: 17.5))
    path.closeSubpath()
    return path
  }()

  /// The handle on top and the clapper under the rim.
  private static let parts: Path = {
    var path = Path()
    path.addLines([CGPoint(x: 12, y: 3), CGPoint(x: 12, y: 5.5)])
    path.move(to: CGPoint(x: 9.8, y: 20.3))
    path.addQuadCurve(to: CGPoint(x: 14.2, y: 20.3), control: CGPoint(x: 12, y: 22.9))
    return path
  }()

  var body: some View {
    Canvas { context, size in
      context.scaleBy(x: size.width / 24, y: size.height / 24)
      let shown = min(max(fill, 0), 1)
      let beat = min(max(beat, 0), 1)
      // A swing from the handle that dies away.
      let swing = 16 * sin(beat * .pi * 3) * (1 - beat)
      var bell = context
      bell.translateBy(x: 12, y: 3)
      bell.rotate(by: .degrees(swing))
      bell.translateBy(x: -12, y: -3)
      if shown < 1 {
        var line = bell
        line.opacity *= 1 - shown
        line.stroke(Self.cup, with: .foreground, style: Self.stroke)
        line.stroke(Self.parts, with: .foreground, style: Self.stroke)
      }
      if shown > 0 {
        var solid = bell
        solid.opacity *= shown
        let scale = 0.78 + 0.22 * max(fill, 0)
        solid.translateBy(x: 12, y: 12)
        solid.scaleBy(x: scale, y: scale)
        solid.translateBy(x: -12, y: -12)
        solid.fill(Self.cup, with: .foreground)
        solid.stroke(Self.cup, with: .foreground, style: Self.solidStroke)
        solid.stroke(Self.parts, with: .foreground, style: Self.solidStroke)
      }
      let dot = max(dot, 0)
      if dot > 0 {
        var punch = context
        punch.blendMode = .destinationOut
        punch.fill(Self.circle(18.6, 5.4, 4.1 * min(dot, 1)), with: .color(.black))
        context.fill(Self.circle(18.6, 5.4, 2.6 * dot), with: .color(DockInk.red))
      }
    }
    .accessibilityHidden(true)
  }

  private static func circle(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat) -> Path {
    Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
  }
}
