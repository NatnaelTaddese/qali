import CoreGraphics
import Foundation
import Testing
@testable import Qali

/// The soft line glyphs: how names resolve, and that the generated catalog
/// draws something for every glyph.
struct GlyphTests {
  @Test func namesResolveToOutlineOrSolid() {
    #expect(GlyphCatalog.resolve("clock")?.solid == false)
    #expect(GlyphCatalog.resolve("bell.fill")?.solid == true)
    // A glyph with no solid version draws its outline for a `.fill` name.
    #expect(GlyphCatalog.resolve("link.fill")?.solid == false)
    #expect(GlyphCatalog.resolve("moon.fill")?.solid == true)
    #expect(GlyphCatalog.resolve("person.crop.circle.badge.questionmark") != nil)
  }

  @Test func unknownNamesAndColourDotsStaySymbols() {
    #expect(GlyphCatalog.resolve("no.such.symbol") == nil)
    #expect(GlyphCatalog.resolve("circle.fill") == nil)
  }

  @Test func everyGlyphHasPathsOnTheGrid() {
    #expect(GlyphCatalog.art.count >= 78)
    for (name, art) in GlyphCatalog.art {
      for layer in art.outline + (art.solid ?? []) {
        let box = layer.path.boundingBoxOfPath
        #expect(!box.isEmpty || box.width > 0 || box.height > 0, "\(name) has an empty layer")
        #expect(box.minX >= 0 && box.maxX <= 24 && box.minY >= 0 && box.maxY <= 24, "\(name) leaves the grid")
      }
    }
  }

  @Test func strokeStaysTwoPointsUntilSmall() {
    #expect(GlyphCatalog.stroke(side: 20) == 2)
    #expect(GlyphCatalog.stroke(side: 16) == 2)
    #expect(GlyphCatalog.stroke(side: 12) == 1.5)
  }
}
