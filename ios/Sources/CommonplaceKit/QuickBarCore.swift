import Foundation

// MARK: - QuickBar raw-text commands (web SearchBar handleExecute)
//
// Direct and view commands compare against the text exactly as
// typed — no trimming, no case folding (web: `includes(currentText)`
// on the raw field value). "Slim" and "slim " are searches, not
// commands. Only `logout` and `list pile(s)` go through the
// trimmed/lowercased text on the web, so those stay in the view.

/// Exact raw direct-navigation commands: flip / file / home /
/// load / maintenance (caller requires no active modifier).
public func quickBarDirectRoute(rawText: String) -> Route? {
    switch rawText {
    case "flip": return .flip
    case "file": return .files
    case "home": return .notes
    case "time", "writing time", "reading time", "time log": return .time(subject: nil)
    case "load": return .load
    case "maintenance": return .maintenance
    default: return nil
    }
}

/// Exact raw view-mode commands: slim / full / grid / tile. The
/// returned string is the `notesViewMode` storage value; web sets
/// the view and closes the bar without navigating.
public func quickBarViewMode(rawText: String) -> String? {
    switch rawText {
    case "slim", "full", "grid", "tile": return rawText
    default: return nil
    }
}

/// Web `openOrSearchEntity` exact test: an option whose trimmed
/// name equals the trimmed text, case-insensitively. Returns the
/// match's id, or nil (→ category find).
public func quickBarExactMatchId(_ options: [(id: String, name: String)], text: String) -> String? {
    let wanted = text.trimmingCharacters(in: .whitespaces).lowercased()
    guard !wanted.isEmpty else { return nil }
    return options.first {
        $0.name.trimmingCharacters(in: .whitespaces).lowercased() == wanted
    }?.id
}
