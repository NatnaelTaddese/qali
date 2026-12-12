import AppKit
import SwiftUI

/// Qali's own soft line icons, in place of SF Symbols: the dock's style
/// (round 24pt-grid outlines, solid when active) for every other icon in the
/// app. Glyphs are looked up by the SF Symbol name they replace, so call
/// sites keep their names; `".fill"` names pick a glyph's solid version.
/// A name the catalog doesn't know falls back to the SF Symbol.
///
/// Outlines draw a stroke of 2 on the 24pt grid, so it scales with the
/// glyph (see `GlyphCatalog.stroke`).
enum GlyphCatalog {
  /// What a name draws: the art, and whether it's the solid version.
  nonisolated static func resolve(_ name: String) -> (art: GlyphArt, solid: Bool)? {
    // A filled circle is a colour dot, not a done task: it stays a symbol.
    if name == "circle.fill" { return nil }
    if let art = art[name] { return (art, false) }
    if let (base, solid) = aliases[name], let art = art[base] { return (art, solid) }
    if name.hasSuffix(".fill"), let art = art[String(name.dropLast(5))] { return (art, art.solid != nil) }
    return nil
  }

  /// Names the app uses that draw another glyph.
  nonisolated private static let aliases: [String: (String, Bool)] = [
    "moon": ("moon.stars", false),
    "moon.fill": ("moon.stars", true),
    "alarm.fill": ("alarm", true),
    "checkmark.seal.fill": ("checkmark.seal", true),
    "person.fill": ("person", true),
    "person.crop.circle.badge.questionmark": ("questionmark.circle", false),
  ]

  /// The on-screen stroke, in points, for a glyph drawn at `side` points.
  /// 2 on the 24pt grid, so it scales with the glyph like a symbol's weight:
  /// about 1.3pt in a 13pt row, 1.7pt at 20pt. (The dock's own glyphs draw
  /// heavier, 2.6, to hold up over the glass.)
  nonisolated static func stroke(side: CGFloat) -> CGFloat {
    side * 2 / 24
  }
}

/// One glyph's drawing: its resting outline and, if the app shows it filled,
/// its solid version.
nonisolated struct GlyphArt: Sendable {
  let outline: [GlyphLayer]
  let solid: [GlyphLayer]?

  nonisolated init(outline: [GlyphLayer], solid: [GlyphLayer]?) {
    self.outline = outline
    self.solid = solid
  }

  nonisolated func layers(solid: Bool) -> [GlyphLayer] {
    solid ? (self.solid ?? outline) : outline
  }
}

/// One shape in a glyph, on the 24pt grid.
nonisolated struct GlyphLayer: @unchecked Sendable {
  enum Ink: Sendable { case ink, red, green, greenInk, knock }
  enum Kind: Sendable { case stroke, fill, fillStroke }

  let ink: Ink
  let kind: Kind
  /// A fixed stroke on the grid, for small solid details (sparkles).
  let width: CGFloat?
  /// Immutable once built, so safe to share.
  let path: CGPath

  /// `path` is the generator's compact form: 0 move, 1 line, 2 quad,
  /// 3 curve, 4 close, each followed by its points.
  nonisolated init(_ ink: Ink, _ kind: Kind, width: CGFloat?, path: [CGFloat]) {
    self.ink = ink
    self.kind = kind
    self.width = width
    let built = CGMutablePath()
    var index = 0
    func point() -> CGPoint {
      defer { index += 2 }
      return CGPoint(x: path[index], y: path[index + 1])
    }
    while index < path.count {
      let op = Int(path[index])
      index += 1
      switch op {
      case 0: built.move(to: point())
      case 1: built.addLine(to: point())
      case 2:
        let control = point()
        built.addQuadCurve(to: point(), control: control)
      case 3:
        let first = point(), second = point()
        built.addCurve(to: point(), control1: first, control2: second)
      default: built.closeSubpath()
      }
    }
    self.path = built
  }
}

enum GlyphInk {
  nonisolated static let red = Color(red: 239 / 255, green: 55 / 255, blue: 61 / 255)
  nonisolated static let green = Color(red: 93 / 255, green: 200 / 255, blue: 121 / 255)
  nonisolated static let greenInk = Color(red: 20 / 255, green: 48 / 255, blue: 29 / 255)
}

/// A soft line glyph in place of `Image(systemName:)`. `size` is the point
/// size the SF Symbol was set at: the glyph takes that much room and draws a
/// touch larger, as symbols do. It inks in the foreground style; its red and
/// green accents keep their colours.
struct Glyph: View {
  let name: String
  var size: CGFloat = 13

  init(_ name: String, size: CGFloat = 13) {
    self.name = name
    self.size = size
  }

  var body: some View {
    if let (art, solid) = GlyphCatalog.resolve(name) {
      let side = (size * 1.25).rounded()
      GlyphCanvas(layers: art.layers(solid: solid), side: side)
        .frame(width: side, height: side)
        .frame(width: size, height: size)
    } else {
      Image(systemName: name).font(.system(size: size))
    }
  }
}

private struct GlyphCanvas: View {
  let layers: [GlyphLayer]
  let side: CGFloat

  var body: some View {
    Canvas { context, size in
      let scale = size.width / 24
      context.scaleBy(x: scale, y: scale)
      let line = GlyphCatalog.stroke(side: size.width) / scale
      for layer in layers {
        var layerContext = context
        let shading: GraphicsContext.Shading
        switch layer.ink {
        case .ink: shading = .foreground
        case .red: shading = .color(GlyphInk.red)
        case .green: shading = .color(GlyphInk.green)
        case .greenInk: shading = .color(GlyphInk.greenInk)
        case .knock:
          layerContext.blendMode = .destinationOut
          shading = .color(.black)
        }
        let path = Path(layer.path)
        let style = StrokeStyle(lineWidth: layer.width ?? line, lineCap: .round, lineJoin: .round)
        if layer.kind != .stroke { layerContext.fill(path, with: shading) }
        if layer.kind != .fill { layerContext.stroke(path, with: shading, style: style) }
      }
    }
  }
}

extension Image {
  /// A soft line glyph as a template image, for menus, pickers and toolbars,
  /// which only take images: it inks in one colour (accents included), at
  /// the SF Symbol point size `size`.
  init(glyph name: String, size: CGFloat = 13) {
    if let image = GlyphImages.image(name, size: size) {
      self.init(nsImage: image)
    } else {
      self.init(systemName: name)
    }
  }
}

extension Label where Title == Text, Icon == Image {
  /// `Label(_:systemImage:)` with a soft line glyph.
  init(_ title: some StringProtocol, glyph name: String, size: CGFloat = 13) {
    self.init { Text(title) } icon: { Image(glyph: name, size: size).renderingMode(.template) }
  }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
  /// `Button(_:systemImage:action:)` with a soft line glyph.
  init(_ title: some StringProtocol, glyph name: String, size: CGFloat = 13, action: @escaping () -> Void) {
    self.init(action: action) { SwiftUI.Label(title, glyph: name, size: size) }
  }
}

@MainActor
private enum GlyphImages {
  private static var cache: [String: NSImage] = [:]

  static func image(_ name: String, size: CGFloat) -> NSImage? {
    let key = "\(name)@\(size)"
    if let hit = cache[key] { return hit }
    guard let (art, solid) = GlyphCatalog.resolve(name) else { return nil }
    let layers = art.layers(solid: solid)
    let side = (size * 1.25).rounded()
    let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { rect in
      guard let context = NSGraphicsContext.current?.cgContext else { return false }
      let scale = rect.width / 24
      context.scaleBy(x: scale, y: scale)
      let line = GlyphCatalog.stroke(side: rect.width) / scale
      context.setLineCap(.round)
      context.setLineJoin(.round)
      for layer in layers {
        context.saveGState()
        // One ink: the template's colour, with knockouts (and the dark tick
        // on a green disc) cut clear.
        let clear = layer.ink == .knock || layer.ink == .greenInk
        context.setBlendMode(clear ? .destinationOut : .normal)
        context.setFillColor(.black)
        context.setStrokeColor(.black)
        context.setLineWidth(layer.width ?? line)
        context.addPath(layer.path)
        switch layer.kind {
        case .stroke: context.strokePath()
        case .fill: context.fillPath()
        case .fillStroke: context.drawPath(using: .fillStroke)
        }
        context.restoreGState()
      }
      return true
    }
    image.isTemplate = true
    image.accessibilityDescription = name
    cache[key] = image
    return image
  }
}
