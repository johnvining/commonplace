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

private func quickBarNormalizedTitlePart(_ value: String) -> String {
    value
        .trimmingCharacters(in: .whitespaces)
        .lowercased()
        .trimmingCharacters(in: CharacterSet(charactersIn: "?.!\"'"))
}

/// Web `openOrSearchEntity` exact test, plus one deliberate
/// extension: a unique exact subtitle after a title's colon is
/// also exact ("what went wrong" → "Israel: What Went Wrong?").
/// This is how people actually name a work whose main title is a
/// place or person. An ambiguous subtitle never guesses.
public func quickBarExactMatchId(_ options: [(id: String, name: String)], text: String) -> String? {
    let wanted = quickBarNormalizedTitlePart(text)
    guard !wanted.isEmpty else { return nil }
    if let full = options.first(where: {
        quickBarNormalizedTitlePart($0.name) == wanted
    }) {
        return full.id
    }
    let subtitleMatches = options.filter { option in
        guard let colon = option.name.firstIndex(of: ":") else { return false }
        return quickBarNormalizedTitlePart(String(option.name[option.name.index(after: colon)...])) == wanted
    }
    return subtitleMatches.count == 1 ? subtitleMatches[0].id : nil
}

/// One arrow press in the QuickBar. The first press chooses the
/// row already shown highlighted (Down keeps the first row; Up
/// goes to the last); only later presses move. Advancing on the
/// first Down skipped straight past the visible top result.
public func quickBarArrowHighlight(
    current: Int,
    delta: Int,
    count: Int,
    chosen: Bool
) -> (highlighted: Int, chosen: Bool) {
    guard count > 0 else { return (current, false) }
    if !chosen {
        return (delta < 0 ? count - 1 : min(max(current, 0), count - 1), true)
    }
    return (min(max(0, current + delta), count - 1), true)
}
