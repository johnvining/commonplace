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
