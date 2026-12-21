import Foundation

// MARK: - Footnotes (web `site/safeMarkdown.ts` renderWithFootnotes)
//
// `[^label]` references and `[^label]:` definitions, plus the
// legacy stored shapes (Substack, WordPress endnote, Instapaper,
// generic dead anchors) normalized at render time where pairing
// is provable. `splitFootnotes` returns the body markdown with
// every reference rewritten as a `commonplace-footnote://` link
// (paired: `fn/N`; unpaired: `sup/N`, a plain superscript with no
// destination) and the definitions in display order: referenced
// ones in first-reference order, then orphans in definition
// order. The reading app styles those links as superscripts,
// appends the definitions as a smaller-type section at the end,
// and jumps between reference and definition on tap.

public struct FootnoteDefinition: Equatable, Sendable {
    public var number: Int
    public var label: String
    public var text: String
    public var hasReference: Bool

    public init(number: Int, label: String, text: String, hasReference: Bool) {
        self.number = number
        self.label = label
        self.text = text
        self.hasReference = hasReference
    }
}

public struct FootnoteSplit: Equatable, Sendable {
    public var body: String
    public var definitions: [FootnoteDefinition]

    public init(body: String, definitions: [FootnoteDefinition]) {
        self.body = body
        self.definitions = definitions
    }
}

public enum FootnoteLink: Equatable, Sendable {
    /// A reference paired with a definition: jump to it.
    case definition(Int)
    /// A reference with no definition: plain superscript, no jump.
    case plainSuperscript(Int)
    /// A definition's backlink: jump to the first reference.
    case backToReference(Int)
}

public func footnoteLinkURL(_ link: FootnoteLink) -> URL {
    switch link {
    case .definition(let n):
        return URL(string: "commonplace-footnote://fn/\(n)")!
    case .plainSuperscript(let n):
        return URL(string: "commonplace-footnote://sup/\(n)")!
    case .backToReference(let n):
        return URL(string: "commonplace-footnote://fnref/\(n)")!
    }
}

public func parseFootnoteLink(_ url: URL) -> FootnoteLink? {
    guard url.scheme == "commonplace-footnote",
          let host = url.host,
          let n = Int(url.lastPathComponent) else { return nil }
    switch host {
    case "fn": return .definition(n)
    case "sup": return .plainSuperscript(n)
    case "fnref": return .backToReference(n)
    default: return nil
    }
}

// MARK: - Regex plumbing

private func footRegex(_ pattern: String,
                       options: NSRegularExpression.Options = []) -> NSRegularExpression {
    try! NSRegularExpression(pattern: pattern, options: options)
}

private func footReplace(_ pattern: String, in string: String, template: String,
                         options: NSRegularExpression.Options = []) -> String {
    footRegex(pattern, options: options).stringByReplacingMatches(
        in: string, range: NSRange(string.startIndex..., in: string),
        withTemplate: template)
}

private func footReplaceAll(
    _ pattern: String, in string: String,
    options: NSRegularExpression.Options = [],
    _ transform: (NSTextCheckingResult, String) -> String
) -> String {
    let re = footRegex(pattern, options: options)
    let matches = re.matches(in: string, range: NSRange(string.startIndex..., in: string))
    guard !matches.isEmpty else { return string }
    var result = string
    for match in matches.reversed() {
        // Replacements happen back-to-front, so earlier ranges in
        // the original stay valid in `result` (same prefix).
        guard let resultRange = Range(match.range, in: result) else { continue }
        result.replaceSubrange(resultRange, with: transform(match, string))
    }
    return result
}

private func footGroup(_ match: NSTextCheckingResult, _ index: Int, in string: String) -> String {
    guard index < match.numberOfRanges,
          let range = Range(match.range(at: index), in: string) else { return "" }
    return String(string[range])
}

/// Fenced-code ranges in `md`, mirroring the web segment split.
private func fenceRanges(in md: String) -> [NSRange] {
    let re = footRegex(#"```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)"#)
    return re.matches(in: md, range: NSRange(md.startIndex..., in: md)).map(\.range)
}

/// Apply `transform` to the segments of `md` outside fenced code.
private func outsideFences(_ md: String, _ transform: (String) -> String) -> String {
    let ns = md as NSString
    var out = ""
    var cursor = 0
    for fence in fenceRanges(in: md) {
        if fence.location > cursor {
            out += transform(ns.substring(
                with: NSRange(location: cursor, length: fence.location - cursor)))
        }
        out += ns.substring(with: fence)
        cursor = fence.location + fence.length
    }
    if cursor < ns.length {
        out += transform(ns.substring(
            with: NSRange(location: cursor, length: ns.length - cursor)))
    }
    return out
}

// MARK: - Legacy normalization

/// Pair a trailing numbered list with Instapaper references when
/// it is exactly the definition list (web pairTrailingNumberedList).
private func pairTrailingNumberedList(_ md: String) -> String {
    guard md.contains("#ipfootnote") else { return md }
    if footRegex(#"^[ \t]*\d+[.)][ \t]+\[\d+\.\]\(#ipfootnote\d+\)"#,
                 options: [.anchorsMatchLines]).firstMatch(
                    in: md, range: NSRange(md.startIndex..., in: md)) != nil {
        return md
    }
    let fences = fenceRanges(in: md)
    func inFence(_ index: Int) -> Bool {
        fences.contains { index >= $0.location && index < $0.location + $0.length }
    }
    let junkRanges = footRegex(
        #"^[ \t]*\d+[.)][ \t]+\[\d+\]\(#ipfootnote\d+\)[ \t]*$"#,
        options: [.anchorsMatchLines])
        .matches(in: md, range: NSRange(md.startIndex..., in: md)).map(\.range)
    let refMatches = footRegex(#"\[(\d+)\]\(#ipfootnote\d+\)"#)
        .matches(in: md, range: NSRange(md.startIndex..., in: md))
        .filter { match in
            !inFence(match.range.location)
                && !junkRanges.contains {
                    match.range.location >= $0.location
                        && match.range.location < $0.location + $0.length
                }
        }
    guard let lastRef = refMatches.last else { return md }
    let want = Set(refMatches.map { Int(footGroup($0, 1, in: md)) ?? -1 })
        .sorted()
    let lastRefEnd = lastRef.range.location + lastRef.range.length

    // Blocks split on blank lines, with UTF-16 start offsets.
    let ns = md as NSString
    var blocks: [String] = []
    var starts: [Int] = []
    var cursor = 0
    for sep in footRegex(#"\n{2,}"#).matches(
        in: md, range: NSRange(md.startIndex..., in: md)) {
        blocks.append(ns.substring(
            with: NSRange(location: cursor, length: sep.range.location - cursor)))
        starts.append(cursor)
        cursor = sep.range.location + sep.range.length
    }
    blocks.append(ns.substring(from: cursor))
    starts.append(cursor)

    // Every tail block must *start* with a numbered item.
    let itemStart = footRegex(#"^[ \t]{0,3}\d+[.)][ \t]"#)
    let itemNumber = footRegex(#"^[ \t]{0,3}(\d+)[.)][ \t]+"#,
                               options: [.anchorsMatchLines])
    for s in blocks.indices {
        if starts[s] <= lastRefEnd || inFence(starts[s]) { continue }
        let tail = blocks[s...].filter {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        guard !tail.isEmpty, tail.allSatisfy({
            itemStart.firstMatch(
                in: $0, range: NSRange($0.startIndex..., in: $0)) != nil
        }) else { continue }
        let numbers = tail.flatMap { block in
            itemNumber.matches(
                in: block, range: NSRange(block.startIndex..., in: block))
                .map { Int(footGroup($0, 1, in: block)) ?? -1 }
        }
        guard numbers == want else { continue }
        let lineItem = footRegex(#"^[ \t]{0,3}(\d+)[.)][ \t]+(.*)$"#)
        let converted = tail.map { block in
            block.components(separatedBy: "\n").map { line -> String in
                if let m = lineItem.firstMatch(
                    in: line, range: NSRange(line.startIndex..., in: line)) {
                    return "[^\(footGroup(m, 1, in: line))]: \(footGroup(m, 2, in: line))"
                }
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                return trimmed.isEmpty ? line : "    \(trimmed)"
            }.joined(separator: "\n")
        }
        return (Array(blocks[..<s]) + converted).joined(separator: "\n\n")
    }
    return md
}

private func normalizeLegacyFootnotes(_ md: String) -> String {
    var out = md

    // Instapaper.
    let ipMarkedDefs = footRegex(
        #"^[ \t]*\d+[.)][ \t]+\[\d+\.\]\(#ipfootnote\d+\)"#,
        options: [.anchorsMatchLines])
        .firstMatch(in: out, range: NSRange(out.startIndex..., in: out)) != nil
    let ipRefs = !footRegex(#"\[(\d+)\]\(#ipfootnote\d+\)"#)
        .matches(in: out, range: NSRange(out.startIndex..., in: out)).isEmpty
    if ipRefs || ipMarkedDefs {
        out = footReplace(
            #"^[ \t]*\d+[.)][ \t]+\[(\d+)\.\]\(#ipfootnote\d+\)[ \t]*"#,
            in: out, template: "[^$1]: ", options: [.anchorsMatchLines])
        out = footReplace(
            #"^[ \t]*\d+[.)][ \t]+\[\d+\]\(#ipfootnote\d+\)[ \t]*\n?"#,
            in: out, template: "", options: [.anchorsMatchLines])
        out = footReplace(#"\[(\d+)\]\(#ipfootnote\d+\)"#, in: out, template: "[^$1]")
    }
    if out.contains("#ipfootnote") {
        out = footReplace(#"[ \t]*\[↩\]\(#ipfootnote\d+\)"#, in: out, template: "")
    }

    // WordPress endnotes. ICU has no \1 inside a character class
    // context problem, but pattern backreferences work as in JS.
    out = footReplaceAll(
        #"^[ \t]*\[\\\[(\d+)\\\]\]\([^)]*#_ednref(\d+)\)[ \t]*"#, in: out,
        options: [.anchorsMatchLines]) { match, s in
        footGroup(match, 1, in: s) == footGroup(match, 2, in: s)
            ? "[^\(footGroup(match, 1, in: s))]: "
            : footGroup(match, 0, in: s)
    }
    out = footReplace(
        #"\[\\?\[?(\d+)\\?\]?\]\([^)]*#_edn(\d+)\)"#, in: out, template: "[^$2]")

    // Substack inline references.
    out = footReplaceAll(
        #"\[(\d+)\]\((?:https?://[^)\s]*)?#footnote-(\d+)-[^)\s]*\)"#, in: out) { match, s in
        "[^\(footGroup(match, 2, in: s))]"
    }

    // Generic dead anchors [1](#footnote-1) (same number both sides).
    out = footReplaceAll(#"\[(\d+)\]\(#footnote-(\d+)\)"#, in: out) { match, s in
        footGroup(match, 1, in: s) == footGroup(match, 2, in: s)
            ? "[^\(footGroup(match, 1, in: s))]"
            : footGroup(match, 0, in: s)
    }

    // Substack definition markers: a marker paragraph, then the
    // note paragraph (exactly one following block).
    if out.contains("#footnote-anchor-") {
        let blocks = out.components(separatedBy: "\n\n")
        var kept: [String] = []
        var i = 0
        let marker = footRegex(#"^\[(\d+)\]\([^)]*#footnote-anchor-(\d+)-[^)]*\)[ \t]*([\s\S]*)$"#)
        while i < blocks.count {
            let trimmed = blocks[i].trimmingCharacters(in: .whitespacesAndNewlines)
            if let m = marker.firstMatch(
                in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
               footGroup(m, 1, in: trimmed) == footGroup(m, 2, in: trimmed) {
                let inlineText = footGroup(m, 3, in: trimmed)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if !inlineText.isEmpty {
                    kept.append("[^\(footGroup(m, 1, in: trimmed))]: \(inlineText)")
                } else if i + 1 < blocks.count {
                    kept.append("[^\(footGroup(m, 1, in: trimmed))]: "
                        + blocks[i + 1].trimmingCharacters(in: .whitespacesAndNewlines))
                    i += 1
                }
            } else {
                kept.append(blocks[i])
            }
            i += 1
        }
        out = kept.joined(separator: "\n\n")
    }
    return out
}

// MARK: - Definition extraction

private func extractFootnoteDefinitions(
    _ md: String
) -> (body: String, definitions: [(label: String, text: String)]) {
    var definitions: [(label: String, text: String)] = []
    var seen = Set<String>()
    var bodyLines: [String] = []
    let lines = md.components(separatedBy: "\n")
    var inFence = false
    let defStart = footRegex(#"^[ \t]{0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$"#)
    var i = 0
    while i < lines.count {
        let line = lines[i]
        let lstripped = line.drop(while: { $0 == " " || $0 == "\t" })
        if lstripped.hasPrefix("```") || lstripped.hasPrefix("~~~") {
            inFence.toggle()
        }
        let match = inFence ? nil : defStart.firstMatch(
            in: line, range: NSRange(line.startIndex..., in: line))
        guard let match else {
            bodyLines.append(line)
            i += 1
            continue
        }
        var parts = [footGroup(match, 2, in: line)]
        while i + 1 < lines.count {
            let next = lines[i + 1]
            if next.hasPrefix("    ") || next.hasPrefix("\t") {
                parts.append(String(next.dropFirst(next.hasPrefix("\t") ? 1 : 4)))
                i += 1
            } else if next.trimmingCharacters(in: .whitespaces).isEmpty,
                      i + 2 < lines.count,
                      lines[i + 2].hasPrefix("    ") || lines[i + 2].hasPrefix("\t") {
                parts.append("")
                i += 1
            } else {
                break
            }
        }
        let label = footGroup(match, 1, in: line)
        if seen.insert(label).inserted {
            definitions.append((
                label,
                parts.joined(separator: "\n")
                    .trimmingCharacters(in: .whitespacesAndNewlines)))
        }
        i += 1
    }
    return (bodyLines.joined(separator: "\n"), definitions)
}

// MARK: - Split

public func splitFootnotes(_ markdown: String) -> FootnoteSplit {
    let paired = pairTrailingNumberedList(markdown)
    let normalized = outsideFences(paired) { normalizeLegacyFootnotes($0) }
    let (body, rawDefinitions) = extractFootnoteDefinitions(normalized)
    let definedLabels = Set(rawDefinitions.map(\.label))

    var numbers: [String: Int] = [:]
    var refCounts: [String: Int] = [:]
    func numberFor(_ label: String) -> Int {
        if let n = numbers[label] { return n }
        let n = numbers.count + 1
        numbers[label] = n
        return n
    }

    // References, skipping fenced code and inline code spans.
    // Numbering is by first reference in document order, so it
    // gets its own forward pass: the rewrite pass below replaces
    // back-to-front and must only read the assigned numbers.
    let refPattern = #"(?<!\\)\[\^([^\]\s]+)\](?!:)"#
    let refRegex = footRegex(refPattern)
    _ = outsideFences(body) { segment in
        inlineCodeSegments(segment) { plain in
            for match in refRegex.matches(
                in: plain, range: NSRange(plain.startIndex..., in: plain)) {
                let label = footGroup(match, 1, in: plain)
                _ = numberFor(label)
                if definedLabels.contains(label) {
                    refCounts[label, default: 0] += 1
                }
            }
            return plain
        }
    }
    let rewritten = outsideFences(body) { segment in
        inlineCodeSegments(segment) { plain in
            footReplaceAll(refPattern, in: plain) { match, s in
                let label = footGroup(match, 1, in: s)
                let n = numbers[label] ?? 0
                if definedLabels.contains(label) {
                    return "[\(n)](\(footnoteLinkURL(.definition(n)).absoluteString))"
                }
                return "[\(n)](\(footnoteLinkURL(.plainSuperscript(n)).absoluteString))"
            }
        }
    }

    for definition in rawDefinitions { _ = numberFor(definition.label) }
    let definitions = rawDefinitions
        .map { definition in
            FootnoteDefinition(
                number: numbers[definition.label] ?? 0,
                label: definition.label,
                text: definition.text,
                hasReference: (refCounts[definition.label] ?? 0) > 0)
        }
        .sorted { $0.number < $1.number }
    return FootnoteSplit(body: rewritten, definitions: definitions)
}

/// Apply `transform` outside inline code spans (`` `…` `` on one line).
private func inlineCodeSegments(_ segment: String, _ transform: (String) -> String) -> String {
    let re = footRegex(#"`[^`\n]*`"#)
    let ns = segment as NSString
    var out = ""
    var cursor = 0
    for span in re.matches(in: segment, range: NSRange(segment.startIndex..., in: segment)) {
        if span.range.location > cursor {
            out += transform(ns.substring(
                with: NSRange(location: cursor, length: span.range.location - cursor)))
        }
        out += ns.substring(with: span.range)
        cursor = span.range.location + span.range.length
    }
    if cursor < ns.length {
        out += transform(ns.substring(
            with: NSRange(location: cursor, length: ns.length - cursor)))
    }
    return out
}
