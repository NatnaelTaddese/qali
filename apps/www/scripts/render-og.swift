// Renders the link-preview cards drawn by og.html into public/, one image per
// card (src/seo.ts lists them). Run from apps/www with the dev server up:
//
//   bun run dev   # in another terminal
//   bun run og    # or: swift scripts/render-og.swift [base-url]
//
// Each card loads in an off-screen WebKit view (WebKit draws the WebGL sky
// that a plain screenshot tool would miss) and is saved at 1200×630.

import AppKit
import WebKit

let base = CommandLine.arguments.dropFirst().first ?? "http://localhost:3002"
let outDir = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
  .appendingPathComponent("public")
let size = NSSize(width: 1200, height: 630)
/// Long enough for the sky's image to load and the mascot to land.
let settle: TimeInterval = 4

@MainActor
final class Renderer: NSObject, WKNavigationDelegate {
  let window: NSWindow
  let web: WKWebView
  var onLoad: (() -> Void)?

  override init() {
    // Off screen, never key: nothing shows or takes focus.
    window = NSWindow(
      contentRect: NSRect(origin: NSPoint(x: -20_000, y: -20_000), size: size),
      styleMask: [.borderless], backing: .buffered, defer: false)
    web = WKWebView(frame: NSRect(origin: .zero, size: size))
    super.init()
    web.navigationDelegate = self
    window.contentView = web
    window.orderBack(nil)
  }

  func load(_ url: URL) async {
    await withCheckedContinuation { done in
      onLoad = { done.resume() }
      web.load(URLRequest(url: url))
    }
    try? await Task.sleep(for: .seconds(settle))
  }

  nonisolated func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    MainActor.assumeIsolated {
      onLoad?()
      onLoad = nil
    }
  }

  nonisolated func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    FileHandle.standardError.write("Could not load \(base): \(error.localizedDescription)\nIs the dev server running (bun run dev)?\n".data(using: .utf8)!)
    exit(1)
  }

  func cardNames() async throws -> [String] {
    await load(URL(string: "\(base)/og.html")!)
    let names = try await web.evaluateJavaScript(
      "[...document.querySelectorAll('[data-og-card]')].map(e => e.dataset.ogCard)")
    return names as? [String] ?? []
  }

  func render(_ name: String) async throws {
    await load(URL(string: "\(base)/og.html?card=\(name)")!)
    let config = WKSnapshotConfiguration()
    config.rect = NSRect(origin: .zero, size: size)
    let image = try await web.takeSnapshot(configuration: config)

    // Redraw at exactly 1200×630 pixels, whatever the screen's scale.
    let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    image.draw(in: NSRect(origin: .zero, size: size))
    NSGraphicsContext.restoreGraphicsState()

    let file = outDir.appendingPathComponent(name == "home" ? "og.jpg" : "og-\(name).jpg")
    let data = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.86])!
    try data.write(to: file)
    print("\(file.lastPathComponent)  \(data.count / 1024) KB")
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

Task { @MainActor in
  do {
    let renderer = Renderer()
    let names = try await renderer.cardNames()
    guard !names.isEmpty else {
      FileHandle.standardError.write("og.html drew no cards.\n".data(using: .utf8)!)
      exit(1)
    }
    for name in names { try await renderer.render(name) }
    exit(0)
  } catch {
    FileHandle.standardError.write("\(error)\n".data(using: .utf8)!)
    exit(1)
  }
}
app.run()
