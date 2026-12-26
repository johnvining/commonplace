import Foundation

/// Picker ranking + cap, mirroring web Autocomplete #461 as
/// adopted by #607: exact name first, then name prefix, surname
/// prefix, word prefix, then the rest — synonyms (aliases) slot
/// in just behind the name they stand for. Stable within a
/// rank. Rendered matches cap at `maxVisibleMatches` so a short
/// common prefix cannot bury the create row.
public enum PickerRank {
    public static let maxVisibleMatches = 25

    public struct Candidate {
        public var name: String
        public var aliases: [String]
        public init(name: String, aliases: [String] = []) {
            self.name = name
            self.aliases = aliases
        }
    }

    private static func rank(_ candidate: Candidate, query q: String) -> Int {
        let name = normalizeAuthorName(candidate.name)
        let synonyms = candidate.aliases.map(normalizeAuthorName)
        if name == q { return 0 }
        if synonyms.contains(q) { return 1 }
        if name.hasPrefix(q) { return 2 }
        if synonyms.contains(where: { $0.hasPrefix(q) }) { return 3 }
        func surnameRank(_ label: String, _ rank: Int) -> Int? {
            let words = label.split(whereSeparator: { $0.isWhitespace })
            guard let last = words.last, last.hasPrefix(q) else { return nil }
            return rank
        }
        func wordRank(_ label: String, _ rank: Int) -> Int? {
            label.split(whereSeparator: { $0.isWhitespace })
                .contains { $0.hasPrefix(q) } ? rank : nil
        }
        if let r = surnameRank(name, 4) { return r }
        for s in synonyms { if let r = surnameRank(s, 5) { return r } }
        if let r = wordRank(name, 6) { return r }
        for s in synonyms { if let r = wordRank(s, 7) { return r } }
        return 8
    }

    /// Indices of `candidates` in display order for `query`.
    public static func rankedIndices(_ candidates: [Candidate], query: String) -> [Int] {
        let q = normalizeAuthorName(query)
        if q.isEmpty { return Array(candidates.indices) }
        return candidates.enumerated()
            .map { (index: $0.offset, rank: rank($0.element, query: q)) }
            .sorted { $0.rank != $1.rank ? $0.rank < $1.rank : $0.index < $1.index }
            .map(\.index)
    }

    /// Whether an exact visible record already answers to the
    /// typed text (by name or alias), so no Create row is
    /// offered. Exact matches rank first, so checking the ranked
    /// head is enough.
    public static func hasExactMatch(_ candidates: [Candidate], query: String) -> Bool {
        let q = normalizeAuthorName(query)
        guard !q.isEmpty else { return false }
        return candidates.contains {
            rank($0, query: q) <= 1
        }
    }
}
