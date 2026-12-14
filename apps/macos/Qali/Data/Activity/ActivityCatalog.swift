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

/// The user's own choices, kept in UserDefaults: each app's category by
/// bundle ID, and the categories themselves (the built-ins' edited names and
/// colours, and any the user added).
@Observable
final class ActivityCategories {
  static let overridesKey = "activityCategoryOverrides"
  static let stylesKey = "activityCategoryStyles"
  static let removedKey = "activityCategoriesRemoved"

  /// The store the categories' names and colours are read from
  /// (`ActivityCategory.title`, `.color`): the recorder's.
  static weak var current: ActivityCategories?

  /// Colours offered for a category, the built-ins' first.
  static let palette: [String] = [
    "#2E7DE0", "#C25BB4", "#C99A1E", "#1A9E9E", "#F08A3C", "#D93F45", "#8F9AA4",
    "#5B5BD6", "#3FA34D", "#E0559A", "#8A6A4F", "#4FB6D6",
  ]

  private(set) var overrides: [String: ActivityCategory]
  /// Every category in order: the built-ins, then those added, Other last.
  private(set) var styles: [ActivityCategoryStyle]
  /// Built-in categories the user removed (Design, Meetings).
  private(set) var removed: Set<String>
  /// Declared categories read from app bundles, cached for the session.
  @ObservationIgnored private var declaredCache: [String: String?] = [:]
  @ObservationIgnored private let defaults: UserDefaults

  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    let raw = defaults.dictionary(forKey: Self.overridesKey) as? [String: String] ?? [:]
    overrides = raw.mapValues(ActivityCategory.init(rawValue:))
    let saved = (defaults.data(forKey: Self.stylesKey))
      .flatMap { try? JSONDecoder().decode([ActivityCategoryStyle].self, from: $0) } ?? []
    let removed = Set(defaults.stringArray(forKey: Self.removedKey) ?? []).subtracting(ActivityCategory.core.map(\.rawValue))
    self.removed = removed
    styles = Self.ordered(saved, removed: removed)
    Self.current = self
  }

  /// `saved` with every built-in present (as saved, or as it came) unless
  /// removed, and Other last.
  private static func ordered(_ saved: [ActivityCategoryStyle], removed: Set<String>) -> [ActivityCategoryStyle] {
    let byId = Dictionary(saved.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let builtIns = ActivityCategory.builtIns
      .filter { $0 != .other && !removed.contains($0.rawValue) }
      .compactMap { byId[$0.rawValue] ?? $0.defaultStyle }
    let added = saved.filter { !ActivityCategory(rawValue: $0.id).isBuiltIn }
    let other = byId[ActivityCategory.other.rawValue] ?? ActivityCategory.other.defaultStyle!
    return builtIns + added + [other]
  }

  /// Every category, in order.
  var all: [ActivityCategory] { styles.map(\.category) }

  func style(_ category: ActivityCategory) -> ActivityCategoryStyle {
    styles.first { $0.id == category.rawValue }
      ?? category.defaultStyle
      ?? styles.first { $0.id == ActivityCategory.other.rawValue }!
  }

  func exists(_ category: ActivityCategory) -> Bool { styles.contains { $0.id == category.rawValue } }

  /// Adds a category and returns it.
  @discardableResult
  func add(title: String, hex: String) -> ActivityCategory {
    let style = ActivityCategoryStyle(id: "custom-" + UUID().uuidString.prefix(8).lowercased(), title: title, hex: hex)
    styles.insert(style, at: styles.count - 1)
    saveStyles()
    return style.category
  }

  /// Renames or recolours a category; a core category only takes a colour.
  func update(_ category: ActivityCategory, title: String? = nil, hex: String? = nil) {
    guard let index = styles.firstIndex(where: { $0.id == category.rawValue }) else { return }
    if let title, !category.isCore, !title.trimmingCharacters(in: .whitespaces).isEmpty {
      styles[index].title = title.trimmingCharacters(in: .whitespaces)
    }
    if let hex { styles[index].hex = hex }
    saveStyles()
  }

  /// A built-in category back to its own name and colour.
  func resetStyle(_ category: ActivityCategory) {
    guard let original = category.defaultStyle, let index = styles.firstIndex(where: { $0.id == category.rawValue })
    else { return }
    styles[index] = original
    saveStyles()
  }

  /// Removes a category that isn't core; its apps go back to their own
  /// categories (Other, for apps that came in a removed built-in).
  func remove(_ category: ActivityCategory) {
    guard !category.isCore else { return }
    styles.removeAll { $0.id == category.rawValue }
    overrides = overrides.filter { $0.value != category }
    if category.isBuiltIn {
      removed.insert(category.rawValue)
      defaults.set(removed.sorted(), forKey: Self.removedKey)
    }
    saveStyles()
    saveOverrides()
  }

  /// Brings back the built-in categories the user removed.
  func restoreRemoved() {
    removed = []
    defaults.removeObject(forKey: Self.removedKey)
    let saved = styles.filter { !ActivityCategory(rawValue: $0.id).isBuiltIn || $0 != ActivityCategory(rawValue: $0.id).defaultStyle }
    styles = Self.ordered(saved, removed: [])
  }

  func category(for bundleId: String) -> ActivityCategory {
    if let chosen = overrides[bundleId], exists(chosen) { return chosen }
    let fallback = ActivityCatalog.defaultCategory(bundleId: bundleId, declaredType: declaredType(bundleId))
    return exists(fallback) ? fallback : .other
  }

  func isOverridden(_ bundleId: String) -> Bool { overrides[bundleId] != nil }

  /// Sets an app's category; choosing its default again forgets the choice.
  func set(_ category: ActivityCategory, for bundleId: String) {
    let own = ActivityCatalog.defaultCategory(bundleId: bundleId, declaredType: declaredType(bundleId))
    let fallback = exists(own) ? own : .other
    overrides[bundleId] = category == fallback ? nil : category
    saveOverrides()
  }

  /// Every app back in its own category. Added categories and edited
  /// colours stay.
  func resetAll() {
    overrides = [:]
    defaults.removeObject(forKey: Self.overridesKey)
  }

  private func saveOverrides() {
    defaults.set(overrides.mapValues(\.rawValue), forKey: Self.overridesKey)
  }

  private func saveStyles() {
    // Built-ins as they came aren't stored, so a later change to their
    // defaults still reaches them.
    let changed = styles.filter { $0 != ActivityCategory(rawValue: $0.id).defaultStyle }
    if let data = try? JSONEncoder().encode(changed) { defaults.set(data, forKey: Self.stylesKey) }
  }

  private func declaredType(_ bundleId: String) -> String? {
    if let cached = declaredCache[bundleId] { return cached }
    let type = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
      .flatMap { Bundle(url: $0)?.object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String }
    declaredCache[bundleId] = type
    return type
  }
}
