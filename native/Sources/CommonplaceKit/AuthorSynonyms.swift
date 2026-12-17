import Foundation

/// Author synonym rules mirroring site/authorSynonyms.ts.
public func normalizeAuthorName(_ name: String?) -> String {
    (name ?? "")
        .split(whereSeparator: { $0.isWhitespace })
        .joined(separator: " ")
        .lowercased()
}

public func cleanAuthorSynonyms(
    _ values: [String], canonicalName: String? = nil
) -> [String] {
    let canonical = normalizeAuthorName(canonicalName)
    var seen = Set<String>()
    var cleaned: [String] = []
    for value in values {
        let display = value
            .split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
        let key = display.lowercased()
        guard !key.isEmpty, key != canonical, !seen.contains(key) else { continue }
        seen.insert(key)
        cleaned.append(display)
    }
    return Array(cleaned.prefix(20))
}

public func parseAuthorSynonyms(_ text: String) -> [String] {
    cleanAuthorSynonyms(text.split(separator: ";").map(String.init))
}

private func authorLabelWords(_ label: String) -> [String] {
    label.lowercased()
        .split { character in
            character.isWhitespace
                || "-–—/([{\\\"“‘:,.;&".contains(character)
        }
        .map(String.init)
}

private func authorQueryWords(_ query: String) -> [String] {
    query.split(whereSeparator: { $0.isWhitespace }).compactMap { raw in
        let stripped = String(raw).trimmingCharacters(
            in: CharacterSet(charactersIn: ".,:;!?\"'“”‘’`~@#$%^&*+=<>/\\|()[]{}—–-"))
        return stripped.isEmpty ? nil : stripped.lowercased()
    }
}

public func authorLabelMatchesQuery(_ label: String?, query: String) -> Bool {
    guard let label, !label.isEmpty else { return false }
    let words = authorQueryWords(query)
    guard !words.isEmpty else { return false }
    let labelWords = authorLabelWords(label)
    return words.allSatisfy { word in labelWords.contains { $0.hasPrefix(word) } }
}

public func matchedAuthorSynonym(_ author: Author, query: String) -> String? {
    guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !authorLabelMatchesQuery(author.name, query: query) else { return nil }
    return (author.synonyms ?? []).first { authorLabelMatchesQuery($0, query: query) }
}

public func isExactAuthorLabel(_ author: Author, text: String) -> Bool {
    let wanted = normalizeAuthorName(text)
    guard !wanted.isEmpty else { return false }
    if normalizeAuthorName(author.name) == wanted { return true }
    return (author.synonyms ?? []).contains { normalizeAuthorName($0) == wanted }
}
