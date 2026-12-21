import Foundation

/// The canonical shortcut registry (repo-root `shortcuts.json`,
/// synced byte-identical into Kit resources by
/// `native/scripts/gen_shortcuts.py`, like the site copy).
/// Native help renders from this file (#550/#551,
/// SHORTCUT_SYSTEM.md principle 5): chords and concepts come
/// from the registry, never from a hand-kept list.
public struct ShortcutRegistryFile: Decodable, Sendable {
    public struct Binding: Decodable, Hashable, Sendable {
        public let apps: [String]
        public let chord: String
        public let concept: String
        public let display: String?
        public let note: String?
        public let scope: String
    }

    public struct Scope: Decodable, Hashable, Sendable {
        public let id: String
        public let priority: Int
    }

    public let version: Int
    public let updated: String?
    public let bindings: [Binding]
    public let scopes: [Scope]

    public init(version: Int, updated: String? = nil,
                bindings: [Binding], scopes: [Scope]) {
        self.version = version
        self.updated = updated
        self.bindings = bindings
        self.scopes = scopes
    }

    /// Concepts registered for any Commonplace surface. Which
    /// surface a concept is implemented on stays with
    /// `ShortcutTable` (a binding exists in the table only
    /// where a handler does); the registry gates whether the
    /// concept exists at all.
    public var commonplaceConcepts: Set<String> {
        Set(bindings
            .filter { $0.apps.contains { $0.hasPrefix("commonplace") } }
            .map(\.concept))
    }

    /// Load the bundled copy without `Bundle.module`: the
    /// SwiftPM-generated accessor traps when the resource
    /// bundle is not embedded where it expects, which would
    /// turn opening help into a crash. Search the bundles that
    /// are actually present; a missing file is a packaging bug
    /// the Kit tests catch, and help falls back to the table.
    public static func bundled() -> ShortcutRegistryFile? {
        for url in resourceCandidates() {
            if let data = try? Data(contentsOf: url),
               let file = try? JSONDecoder().decode(ShortcutRegistryFile.self, from: data) {
                return file
            }
        }
        return nil
    }

    private final class BundleAnchor {}

    private static func resourceCandidates() -> [URL] {
        var urls: [URL] = []
        var seen = Set<String>()
        func add(_ url: URL?) {
            guard let url, seen.insert(url.path).inserted else { return }
            urls.append(url)
        }
        let ownBundle = Bundle(for: BundleAnchor.self)
        for bundle in [Bundle.main, ownBundle] + Bundle.allBundles + Bundle.allFrameworks {
            add(bundle.url(forResource: "shortcuts", withExtension: "json"))
        }
        let roots = [Bundle.main.bundleURL,
                     Bundle.main.resourceURL,
                     Bundle.main.bundleURL.appendingPathComponent("Contents/Resources"),
                     Bundle.main.bundleURL.appendingPathComponent("Contents/Frameworks"),
                     ownBundle.bundleURL,
                     ownBundle.bundleURL.deletingLastPathComponent()]
            .compactMap { $0 }
        let fm = FileManager.default
        for root in roots {
            add(root.appendingPathComponent("shortcuts.json"))
            let children = (try? fm.contentsOfDirectory(
                at: root, includingPropertiesForKeys: nil)) ?? []
            for child in children where child.pathExtension == "bundle" {
                if let bundle = Bundle(url: child) {
                    add(bundle.url(forResource: "shortcuts", withExtension: "json"))
                }
                add(child.appendingPathComponent("shortcuts.json"))
                add(child.appendingPathComponent("Contents/Resources/shortcuts.json"))
            }
        }
        return urls
    }
}
