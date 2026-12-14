import AppKit
import Foundation

/// Which category an app belongs to: the user's choice if they made one,
/// else a built-in list of common apps, else the category the app declares
/// for itself in its Info.plist (`LSApplicationCategoryType`), else Other.
///
/// Browsers count as Research & web until Qali can read the site in front.
nonisolated enum ActivityCatalog {
  static let builtIn: [String: ActivityCategory] = {
    var map: [String: ActivityCategory] = [:]
    func add(_ category: ActivityCategory, _ ids: [String]) {
      for id in ids { map[id] = category }
    }
    add(.build, [
      "com.apple.dt.Xcode", "com.apple.dt.instruments", "com.apple.Terminal", "com.googlecode.iterm2",
      "com.mitchellh.ghostty", "dev.warp.Warp-Stable", "net.kovidgoyal.kitty", "com.microsoft.VSCode",
      "com.todesktop.230313mzl4w4u92", "dev.zed.Zed", "com.sublimetext.4", "com.github.GitHubClient",
      "com.anthropic.claudefordesktop", "com.openai.chat", "com.exafunction.windsurf", "com.panic.Nova",
      "com.apple.CoreSimulator.SimulatorTrampoline", "com.apple.iphonesimulator", "com.docker.docker",
      "com.postmanlabs.mac", "com.tinyapp.TablePlus", "com.sequel-ace.sequel-ace", "com.apple.ScriptEditor2",
      "com.rex.Rex",
    ])
    add(.design, [
      "com.figma.Desktop", "com.bohemiancoding.sketch3", "com.pixelmatorteam.pixelmator.x",
      "com.pixelmatorteam.pixelmator.touch.x.photo", "com.seriflabs.affinitydesigner2", "com.seriflabs.affinityphoto2",
      "com.adobe.Photoshop", "com.adobe.illustrator", "com.adobe.AfterEffects", "com.apple.FinalCut",
      "com.apple.motionapp", "com.apple.Keynote", "com.framer.electron", "com.lukilabs.lukiapp",
      "com.apple.Photos", "com.apple.SFSymbols", "com.apple.iconcomposer",
    ])
    add(.research, [
      "com.apple.Safari", "company.thebrowser.Browser", "company.thebrowser.dia", "com.google.Chrome",
      "org.mozilla.firefox", "app.zen-browser.zen", "com.brave.Browser", "com.microsoft.edgemac",
      "com.vivaldi.Vivaldi", "com.operasoftware.Opera", "com.kagi.kagimacOS", "com.apple.Preview",
      "com.apple.iBooksX", "md.obsidian", "notion.id", "com.apple.Notes", "com.apple.Dictionary",
      "com.readdle.PDFExpert-Mac", "com.apple.helpviewer", "com.kapeli.dashdoc",
    ])
    add(.meetings, [
      "us.zoom.xos", "com.microsoft.teams2", "com.microsoft.teams", "com.apple.FaceTime",
      "com.cisco.webexmeetingsapp", "com.cisco.webex.meetings", "co.teamport.around", "com.loom.desktop",
    ])
    add(.communicate, [
      "com.tinyspeck.slackmacgap", "com.apple.mail", "com.apple.MobileSMS", "com.hnc.Discord",
      "ru.keepcoder.Telegram", "net.whatsapp.WhatsApp", "desktop.WhatsApp", "com.readdle.SparkDesktop",
      "com.superhuman.electron", "com.microsoft.Outlook", "com.facebook.archon", "org.whispersystems.signal-desktop",
      "com.linear", "com.apple.AddressBook",
    ])
    add(.distraction, [
      "com.apple.TV", "com.apple.Music", "com.spotify.client", "com.apple.podcasts", "com.netflix.Netflix",
      "com.valvesoftware.steam", "com.apple.Arcade", "com.apple.news", "com.apple.stocks", "tv.twitch.studio",
      "com.reddit.Reddit",
    ])
    return map
  }()

  /// The category an app declares for itself, mapped onto Qali's.
  static func declared(_ type: String?) -> ActivityCategory? {
    guard let type else { return nil }
    switch type.replacingOccurrences(of: "public.app-category.", with: "") {
    case "developer-tools": return .build
    case "graphics-design", "photography", "video": return .design
    case "reference", "education", "news", "books", "medical": return .research
    case "social-networking": return .communicate
    case "games", "entertainment", "music", "sports":
      return .distraction
    default:
      // Every game genre is "public.app-category.<genre>-games".
      return type.hasSuffix("-games") ? .distraction : nil
    }
  }

  /// The category from what is known without the user's say: the built-in
  /// list, then the app's declared category.
  static func defaultCategory(bundleId: String, declaredType: String?) -> ActivityCategory {
    if let known = builtIn[bundleId] { return known }
    if bundleId.hasPrefix("com.jetbrains.") { return .build }
    if bundleId.hasPrefix("com.adobe.") { return .design }
    return declared(declaredType) ?? .other
  }
}

/// The user's own choices, kept in UserDefaults as bundle ID → category.
@Observable
final class ActivityCategories {
  static let overridesKey = "activityCategoryOverrides"

  private(set) var overrides: [String: ActivityCategory]
  /// Declared categories read from app bundles, cached for the session.
  @ObservationIgnored private var declaredCache: [String: String?] = [:]

  init(defaults: UserDefaults = .standard) {
    let raw = defaults.dictionary(forKey: Self.overridesKey) as? [String: String] ?? [:]
    overrides = raw.compactMapValues(ActivityCategory.init(rawValue:))
  }

  func category(for bundleId: String) -> ActivityCategory {
    if let chosen = overrides[bundleId] { return chosen }
    return ActivityCatalog.defaultCategory(bundleId: bundleId, declaredType: declaredType(bundleId))
  }

  func isOverridden(_ bundleId: String) -> Bool { overrides[bundleId] != nil }

  /// Sets an app's category; choosing its default again forgets the choice.
  func set(_ category: ActivityCategory, for bundleId: String) {
    let fallback = ActivityCatalog.defaultCategory(bundleId: bundleId, declaredType: declaredType(bundleId))
    overrides[bundleId] = category == fallback ? nil : category
    UserDefaults.standard.set(overrides.mapValues(\.rawValue), forKey: Self.overridesKey)
  }

  func resetAll() {
    overrides = [:]
    UserDefaults.standard.removeObject(forKey: Self.overridesKey)
  }

  private func declaredType(_ bundleId: String) -> String? {
    if let cached = declaredCache[bundleId] { return cached }
    let type = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
      .flatMap { Bundle(url: $0)?.object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String }
    declaredCache[bundleId] = type
    return type
  }
}
