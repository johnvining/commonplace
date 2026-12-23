import Foundation

// MARK: - Block-level markdown (plan §2.4/U6)
//
// The web renders note text/take, work summaries and entity
// overviews through marked (`site/safeMarkdown.ts`): block HTML
// (headings, lists, quotes, code, tables) with inline emphasis and
// links. Natively the equivalent is one block split here (Kit-
// testable) and one inline pass per block via
// `AttributedString(markdown:)` in `.inlineOnly` mode, so user text
// is parsed as the markdown it is — never interpolated into a
// markdown string the app built (flow/row text stays plain).
//
// This is the marked subset notes actually use; anything unparsed
// falls through as paragraph text with its characters intact.

public enum MarkdownBlock: Equatable, Sendable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case bulletList([String])
    case numberedList(start: Int, items: [String])
    case blockquote(String)
    case code(String)
    case table(header: [String], rows: [[String]])
    case thematicBreak
}

private func headingMatch(_ line: String) -> (level: Int, text: String)? {
    var level = 0
    for ch in line {
        if ch == "#" { level += 1 } else { break }
    }
    guard (1...6).contains(level) else { return nil }
    let rest = line.dropFirst(level)
    guard rest.first == " " || rest.first == "\t" else { return nil }
    var text = rest.trimmingCharacters(in: .whitespaces)
    while text.hasSuffix("#") { text.removeLast() }
    return (level, text.trimmingCharacters(in: .whitespaces))
}

private func isThematicBreak(_ line: String) -> Bool {
    let t = line.filter { !$0.isWhitespace }
    guard t.count >= 3, let first = t.first, "-*_".contains(first) else { return false }
    return t.allSatisfy { $0 == first }
}

private func bulletItem(_ line: String) -> String? {
    let t = line.drop(while: { $0 == " " })
    guard let first = t.first, "-*+".contains(first) else { return nil }
    let rest = t.dropFirst()
    guard rest.first == " " || rest.first == "\t" else { return nil }
    return rest.trimmingCharacters(in: .whitespaces)
}

private func numberedItem(_ line: String) -> (number: Int, text: String)? {
    let t = line.drop(while: { $0 == " " })
    var digits = ""
    for ch in t {
        if ch.isNumber { digits.append(ch) } else { break }
    }
    guard !digits.isEmpty, digits.count <= 9, let n = Int(digits) else { return nil }
    let rest = t.dropFirst(digits.count)
    guard let punct = rest.first, punct == "." || punct == ")" else { return nil }
    let tail = rest.dropFirst()
    guard tail.first == " " || tail.first == "\t" else { return nil }
    return (n, tail.trimmingCharacters(in: .whitespaces))
}

private func tableCells(_ line: String) -> [String] {
    var t = line.trimmingCharacters(in: .whitespaces)
    if t.hasPrefix("|") { t.removeFirst() }
    if t.hasSuffix("|") { t.removeLast() }
    return t.split(separator: "|", omittingEmptySubsequences: false)
        .map { $0.trimmingCharacters(in: .whitespaces) }
}

private func isTableSeparator(_ line: String) -> Bool {
    let t = line.trimmingCharacters(in: .whitespaces)
    guard t.contains("-"), t.contains("|") || t.hasPrefix("-") else { return false }
    let cells = tableCells(t)
    return !cells.isEmpty && cells.allSatisfy { cell in
        !cell.isEmpty && cell.allSatisfy { "-:".contains($0) } && cell.contains("-")
    }
}

/// Split markdown into renderable blocks. Inline markup stays in
/// the block strings for `markdownInline` to parse.
public func markdownBlocks(_ input: String) -> [MarkdownBlock] {
    let lines = input
        .replacingOccurrences(of: "\r\n", with: "\n")
        .components(separatedBy: "\n")
    var blocks: [MarkdownBlock] = []
    var paragraph: [String] = []
    var bullets: [String] = []
    var numbered: (start: Int, items: [String])?
    var quote: [String] = []

    func flushParagraph() {
        if !paragraph.isEmpty {
            blocks.append(.paragraph(paragraph.joined(separator: "\n")))
            paragraph = []
        }
    }
    func flushLists() {
        if !bullets.isEmpty { blocks.append(.bulletList(bullets)); bullets = [] }
        if let n = numbered { blocks.append(.numberedList(start: n.start, items: n.items)); numbered = nil }
    }
    func flushQuote() {
        if !quote.isEmpty {
            blocks.append(.blockquote(quote.joined(separator: " ")))
            quote = []
        }
    }
    func flushAll() { flushParagraph(); flushLists(); flushQuote() }

    var i = 0
    while i < lines.count {
        let line = lines[i]
        let trimmed = line.trimmingCharacters(in: .whitespaces)

        // Fenced code: verbatim until the closing fence.
        if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
            flushAll()
            let fence = String(trimmed.prefix(3))
            var code: [String] = []
            i += 1
            while i < lines.count,
                  !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                code.append(lines[i])
                i += 1
            }
            i += 1  // closing fence (or past EOF)
            blocks.append(.code(code.joined(separator: "\n")))
            continue
        }

        if trimmed.isEmpty {
            flushAll()
            i += 1
            continue
        }

        // Table: a `|` line whose next line is the separator row.
        if trimmed.contains("|"), i + 1 < lines.count, isTableSeparator(lines[i + 1]) {
            flushAll()
            let header = tableCells(trimmed)
            var rows: [[String]] = []
            i += 2
            while i < lines.count {
                let rowLine = lines[i].trimmingCharacters(in: .whitespaces)
                if rowLine.isEmpty || !rowLine.contains("|") { break }
                rows.append(tableCells(rowLine))
                i += 1
            }
            blocks.append(.table(header: header, rows: rows))
            continue
        }

        // Setext heading: a one-line paragraph underlined === / ---.
        if paragraph.count == 1, bullets.isEmpty, numbered == nil, quote.isEmpty,
           (trimmed.allSatisfy { $0 == "=" } && !trimmed.isEmpty)
            || (trimmed.count >= 3 && trimmed.allSatisfy { $0 == "-" }) {
            blocks.append(.heading(level: trimmed.first == "=" ? 1 : 2, text: paragraph[0]))
            paragraph = []
            i += 1
            continue
        }

        if isThematicBreak(line) {
            flushAll()
            blocks.append(.thematicBreak)
            i += 1
            continue
        }

        if let heading = headingMatch(line) {
            flushAll()
            blocks.append(.heading(level: heading.level, text: heading.text))
            i += 1
            continue
        }

        if trimmed.hasPrefix(">") {
            flushParagraph(); flushLists()
            quote.append(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces))
            i += 1
            continue
        }

        if let item = bulletItem(line) {
            flushParagraph(); flushQuote()
            if let n = numbered { blocks.append(.numberedList(start: n.start, items: n.items)); numbered = nil }
            bullets.append(item)
            i += 1
            continue
        }

        if let item = numberedItem(line) {
            flushParagraph(); flushQuote()
            if !bullets.isEmpty { blocks.append(.bulletList(bullets)); bullets = [] }
            if numbered == nil { numbered = (item.number, []) }
            numbered?.items.append(item.text)
            i += 1
            continue
        }

        // Indented continuation of the last list item.
        if line.hasPrefix("  ") || line.hasPrefix("\t") {
            if !bullets.isEmpty {
                bullets[bullets.count - 1] += " " + trimmed
                i += 1
                continue
            }
            if numbered != nil {
                numbered!.items[numbered!.items.count - 1] += " " + trimmed
                i += 1
                continue
            }
        }

        flushLists(); flushQuote()
        paragraph.append(trimmed)
        i += 1
    }
    flushAll()
    return blocks
}

// MARK: - Stored-HTML cleaning for article markdown (#569)
//
// Some stored article markdown carries raw HTML the extractor left
// behind (`</p><p>` between paragraphs, `<sup>1</sup>` footnote
// markers). The web reader renders it because marked passes HTML
// through; the native markdown parser shows the tags as literal
// text and loses the paragraph breaks. Convert the HTML to the
// markdown it means before the block split, so already-saved
// articles read cleanly: block tags become paragraph breaks,
// `<sup>`/`<sub>` become real super/subscript characters, inline
// tags become their markdown equivalents, and any tag left over is
// dropped (its text stays). Fenced code and inline code spans are
// verbatim: HTML there is content, not markup. Entities are left
// alone — the inline parser already decodes them, and `&lt;`
// forms contain no literal `<` for the tag patterns to touch.

private func htmlRegex(_ pattern: String, dotAll: Bool = false) -> NSRegularExpression {
    var options: NSRegularExpression.Options = [.caseInsensitive]
    if dotAll { options.insert(.dotMatchesLineSeparators) }
    return try! NSRegularExpression(pattern: pattern, options: options)
}

private func replacingHTMLMatches(
    of regex: NSRegularExpression, in text: String,
    using transform: (NSTextCheckingResult, NSString) -> String
) -> String {
    let ns = text as NSString
    var result = ""
    var cursor = 0
    for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
        if match.range.location > cursor {
            result += ns.substring(
                with: NSRange(location: cursor, length: match.range.location - cursor))
        }
        result += transform(match, ns)
        cursor = match.range.location + match.range.length
    }
    if cursor < ns.length { result += ns.substring(from: cursor) }
    return result
}

private func htmlGroup(_ match: NSTextCheckingResult, _ ns: NSString, _ index: Int) -> String {
    let range = match.range(at: index)
    guard range.location != NSNotFound else { return "" }
    return ns.substring(with: range)
}

private func htmlTemplateReplace(_ regex: NSRegularExpression, in text: String, with template: String) -> String {
    regex.stringByReplacingMatches(
        in: text, range: NSRange(location: 0, length: (text as NSString).length),
        withTemplate: template)
}

private let superscriptMap: [Character: Character] = [
    "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴",
    "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
    "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", "n": "ⁿ", "i": "ⁱ",
]
private let subscriptMap: [Character: Character] = [
    "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄",
    "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
    "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎",
    "a": "ₐ", "e": "ₑ", "h": "ₕ", "i": "ᵢ", "j": "ⱼ", "k": "ₖ",
    "l": "ₗ", "m": "ₘ", "n": "ₙ", "o": "ₒ", "p": "ₚ", "r": "ᵣ",
    "s": "ₛ", "t": "ₜ", "u": "ᵤ", "v": "ᵥ", "x": "ₓ",
]

/// Super/subscript form of `text`, or the text itself when any
/// character has no raised/lowered form (the words still read).
private func scriptMapped(_ text: String, map: [Character: Character]) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespaces)
    guard !trimmed.isEmpty, trimmed.allSatisfy({ map[$0] != nil }) else { return text }
    return String(trimmed.map { map[$0]! })
}

private func cleanArticleHTMLSegment(_ segment: String) -> String {
    var text = segment

    // Verbatim inline code spans out first, restored last.
    var codeSpans: [String] = []
    text = replacingHTMLMatches(
        of: htmlRegex(#"(`+)(.+?)\1"#, dotAll: true), in: text
    ) { match, ns in
        codeSpans.append(ns.substring(with: match.range))
        return "\u{E000}\(codeSpans.count - 1)\u{E001}"
    }

    // Comments, and script/style with their contents, never render.
    text = htmlTemplateReplace(htmlRegex(#"<!--.*?-->"#, dotAll: true), in: text, with: "")
    text = htmlTemplateReplace(
        htmlRegex(#"<(?:script|style)\b[^>]*>.*?</(?:script|style)\s*>"#, dotAll: true),
        in: text, with: "")

    // Images and links keep their targets as markdown.
    let imgTag = htmlRegex(#"<img\b[^>]*>"#)
    let srcAttr = htmlRegex(#"\bsrc\s*=\s*["']([^"']*)["']"#)
    let altAttr = htmlRegex(#"\balt\s*=\s*["']([^"']*)["']"#)
    text = replacingHTMLMatches(of: imgTag, in: text) { match, ns in
        let tag = ns.substring(with: match.range)
        let tagNS = tag as NSString
        func attr(_ regex: NSRegularExpression) -> String {
            guard let m = regex.firstMatch(
                in: tag, range: NSRange(location: 0, length: tagNS.length)) else { return "" }
            return htmlGroup(m, tagNS, 1)
        }
        let src = attr(srcAttr)
        let alt = attr(altAttr)
        return src.isEmpty ? alt : "![\(alt)](\(src))"
    }
    text = replacingHTMLMatches(
        of: htmlRegex(#"<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>(.*?)</a\s*>"#, dotAll: true),
        in: text
    ) { match, ns in
        let href = htmlGroup(match, ns, 1)
        let label = htmlGroup(match, ns, 2)
        return href.isEmpty || label.isEmpty ? label : "[\(label)](\(href))"
    }

    // Inline emphasis/code tags become their markdown markers.
    for (pattern, marker) in [
        (#"</?(?:strong|b)(?:\s[^>]*)?>"#, "**"),
        (#"</?(?:em|i)(?:\s[^>]*)?>"#, "*"),
        (#"</?(?:s|del|strike)(?:\s[^>]*)?>"#, "~~"),
        (#"</?code(?:\s[^>]*)?>"#, "`"),
    ] {
        text = htmlTemplateReplace(htmlRegex(pattern), in: text, with: marker)
    }

    // Footnote markers and friends: raised/lowered characters.
    text = replacingHTMLMatches(
        of: htmlRegex(#"<sup(?:\s[^>]*)?>(.*?)</sup\s*>"#, dotAll: true), in: text
    ) { match, ns in scriptMapped(htmlGroup(match, ns, 1), map: superscriptMap) }
    text = replacingHTMLMatches(
        of: htmlRegex(#"<sub(?:\s[^>]*)?>(.*?)</sub\s*>"#, dotAll: true), in: text
    ) { match, ns in scriptMapped(htmlGroup(match, ns, 1), map: subscriptMap) }

    // Headings keep their level.
    text = replacingHTMLMatches(
        of: htmlRegex(#"<h([1-6])(?:\s[^>]*)?>(.*?)</h\1\s*>"#, dotAll: true), in: text
    ) { match, ns in
        let level = Int(htmlGroup(match, ns, 1)) ?? 2
        let inner = htmlGroup(match, ns, 2).trimmingCharacters(in: .whitespacesAndNewlines)
        return "\n\n\(String(repeating: "#", count: level)) \(inner)\n\n"
    }

    // Line and block structure: breaks, rules, list items, then
    // every remaining block tag as a paragraph boundary.
    text = htmlTemplateReplace(htmlRegex(#"<br(?:\s[^>]*)?/?>"#), in: text, with: "\n")
    text = htmlTemplateReplace(htmlRegex(#"<hr(?:\s[^>]*)?/?>"#), in: text, with: "\n\n---\n\n")
    text = htmlTemplateReplace(htmlRegex(#"<li(?:\s[^>]*)?>"#), in: text, with: "\n- ")
    text = htmlTemplateReplace(htmlRegex(#"</li\s*>"#), in: text, with: "")
    text = htmlTemplateReplace(
        htmlRegex(#"</?(?:p|div|section|article|header|footer|main|figure|figcaption|blockquote|pre|table|thead|tbody|tfoot|tr|ul|ol|dl|dt|dd|fieldset|form|address|h[1-6])(?:\s[^>]*)?/?>"#),
        in: text, with: "\n\n")
    text = htmlTemplateReplace(
        htmlRegex(#"</?(?:td|th)(?:\s[^>]*)?/?>"#), in: text, with: " ")

    // Any other tag is dropped; its text stays. A `<` that does not
    // start a tag name (prose like "a < b", "<3") never matches.
    text = htmlTemplateReplace(htmlRegex(#"<![^>]*>"#), in: text, with: "")
    text = htmlTemplateReplace(
        htmlRegex(#"</?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>]*)?/?>"#), in: text, with: "")

    // Paragraph boundaries inserted next to existing blank lines
    // collapse to exactly one blank line.
    text = htmlTemplateReplace(htmlRegex(#"[ \t]*(\n[ \t]*){2,}"#), in: text, with: "\n\n")

    for (index, span) in codeSpans.enumerated() {
        text = text.replacingOccurrences(of: "\u{E000}\(index)\u{E001}", with: span)
    }
    return text
}

/// Article markdown with any stored HTML converted to the markdown
/// it means (see the note above). Markdown without a literal `<`
/// is returned untouched, and fenced code blocks are verbatim.
public func articleMarkdownCleaningHTML(_ markdown: String) -> String {
    guard markdown.contains("<") else { return markdown }
    let lines = markdown
        .replacingOccurrences(of: "\r\n", with: "\n")
        .components(separatedBy: "\n")
    var output: [String] = []
    var segment: [String] = []
    var fence: String?

    func flushSegment() {
        if !segment.isEmpty {
            output.append(cleanArticleHTMLSegment(segment.joined(separator: "\n")))
            segment = []
        }
    }

    for line in lines {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        if let open = fence {
            output.append(line)
            if trimmed.hasPrefix(open) { fence = nil }
            continue
        }
        if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
            flushSegment()
            fence = String(trimmed.prefix(3))
            output.append(line)
            continue
        }
        segment.append(line)
    }
    flushSegment()
    return output.joined(separator: "\n")
}

// MARK: - Inline rendering

private let nickPattern = try! NSRegularExpression(pattern: #"^[nwipa][0-9]+$"#)
private let bareNickPattern = try! NSRegularExpression(pattern: #"\b[nwipa][0-9]+\b"#)

/// True for a whole-string nick (`n123456`, `w42`, …), matching the
/// web summary rewriter's `[nwipa]\d+`.
public func isBareNick(_ value: String) -> Bool {
    nickPattern.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil
}

/// Parse one block's inline markdown. With `rewriteNicks`, bare
/// nicks in runs that are not already links become
/// `commonplace://<nick>` links (web Work summary behavior, code
/// included). With `linksFocusable == false` every link attribute
/// is stripped (web `tabindex="-1"` for an unselected note) while
/// the text stays.
public func markdownInline(_ text: String, linksFocusable: Bool, rewriteNicks: Bool) -> AttributedString {
    var result = (try? AttributedString(
        markdown: text,
        options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    )) ?? AttributedString(text)

    if rewriteNicks {
        var rebuilt = AttributedString()
        for run in result.runs {
            let piece = String(result[run.range].characters)
            guard run.link == nil else {
                rebuilt += result[run.range]
                continue
            }
            let ns = piece as NSString
            var cursor = 0
            for match in bareNickPattern.matches(in: piece, range: NSRange(location: 0, length: ns.length)) {
                if match.range.location > cursor {
                    var seg = AttributedString(ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor)))
                    seg.mergeAttributes(run.attributes)
                    rebuilt += seg
                }
                let nick = ns.substring(with: match.range)
                var seg = AttributedString(nick)
                seg.mergeAttributes(run.attributes)
                seg.link = URL(string: "commonplace://\(nick)")
                rebuilt += seg
                cursor = match.range.location + match.range.length
            }
            if cursor < ns.length {
                var seg = AttributedString(ns.substring(with: NSRange(location: cursor, length: ns.length - cursor)))
                seg.mergeAttributes(run.attributes)
                rebuilt += seg
            } else if cursor == 0 {
                rebuilt += result[run.range]
            }
        }
        result = rebuilt
    }

    if !linksFocusable {
        for run in result.runs where run.link != nil {
            // Kit is Foundation-only: the app re-underlines these
            // runs so an inert link still reads as one.
            result[run.range].link = nil
        }
    }
    return result
}
