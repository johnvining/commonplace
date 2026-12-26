import Foundation

/// Copy a note as a PNG (#593): just the note text, then the
/// author and the work — a neat quote card, no title, page,
/// nick, date, or stamp. This is the layout half, ported from
/// the web's notePng.ts: pure, with text measurement injected,
/// so it is unit-tested without a graphics context. Rendering
/// and the pasteboard live in the app targets.
public enum NotePng {
    public static let width: Double = 880
    public static let padding: Double = 72
    public static let bodySize: Double = 26
    public static let bodyLeading: Double = 40
    public static let paragraphGap: Double = 20
    public static let attributionGap: Double = 38
    public static let attributionSize: Double = 20
    public static let attributionLeading: Double = 30
    public static let scale: Double = 2

    public struct Segment: Equatable {
        public var text: String
        public var italic: Bool
        public init(text: String, italic: Bool = false) {
            self.text = text
            self.italic = italic
        }
    }

    public struct Line: Equatable {
        public var segments: [Segment]
        public var y: Double // baseline, 1x coordinates
        public var size: Double
        public var muted: Bool
    }

    public struct Layout: Equatable {
        public var width: Double
        public var height: Double
        public var lines: [Line]
    }

    public typealias Measure = (String, Double, Bool) -> Double

    /// "Smith, J. & Jones, A." for 2; "A, B & C" for 3+.
    /// Skips empty names; order is citation order.
    public static func joinAuthorNames(_ names: [String]) -> String {
        let names = names.filter { !$0.isEmpty }
        if names.isEmpty { return "" }
        if names.count == 1 { return names[0] }
        if names.count == 2 { return names[0] + " & " + names[1] }
        return names.dropLast().joined(separator: ", ") + " & " + names[names.count - 1]
    }

    private static func replacing(_ pattern: String, in text: String, with template: String) -> String {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return text }
        return re.stringByReplacingMatches(
            in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
    }

    /// Markdown -> plain readable text, paragraph breaks kept.
    /// Emphasis and code markers go, links keep their text,
    /// headings and quotes become plain lines, list items get
    /// a bullet. Mirrors the web stripMarkdown line for line.
    public static func stripMarkdown(_ text: String) -> String {
        let normalized = text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var out: [String] = []
        var inFence = false
        for raw in normalized.components(separatedBy: "\n") {
            var line = raw
            if line.range(of: "^\\s*(```|~~~)", options: .regularExpression) != nil {
                inFence.toggle()
                continue
            }
            if !inFence {
                if line.range(of: "^\\s*(-{3,}|\\*{3,}|_{3,})\\s*$", options: .regularExpression) != nil {
                    continue // rule
                }
                line = replacing("^\\s{0,3}#{1,6}\\s+", in: line, with: "")
                line = replacing("^(\\s*>\\s?)+", in: line, with: "")
                line = replacing("^(\\s*)[-*+]\\s+", in: line, with: "$1• ")
                line = replacing("!\\[([^\\]]*)\\]\\([^)]*\\)", in: line, with: "$1")
                line = replacing("\\[([^\\]]+)\\]\\([^)]*\\)", in: line, with: "$1")
                line = replacing("\\[([^\\]]+)\\]\\[[^\\]]*\\]", in: line, with: "$1")
                line = replacing("\\[\\^[^\\]]+\\]", in: line, with: "")
                line = replacing("(\\*\\*|__)(.+?)\\1", in: line, with: "$2")
                line = replacing("(\\*|_)([^*_]+?)\\1", in: line, with: "$2")
                line = replacing("~~(.+?)~~", in: line, with: "$1")
                line = replacing("`([^`]+)`", in: line, with: "$1")
                line = replacing("<[^>]+>", in: line, with: "")
                line = line
                    .replacingOccurrences(of: "&nbsp;", with: " ")
                    .replacingOccurrences(of: "&lt;", with: "<")
                    .replacingOccurrences(of: "&gt;", with: ">")
                    .replacingOccurrences(of: "&quot;", with: "\"")
                    .replacingOccurrences(of: "&#039;", with: "'")
                    .replacingOccurrences(of: "&#39;", with: "'")
                    .replacingOccurrences(of: "&apos;", with: "'")
                    .replacingOccurrences(of: "&amp;", with: "&")
                line = replacing("\\\\([\\\\`*_{}\\[\\]()#+\\-.!>])", in: line, with: "$1")
            }
            // Trailing whitespace goes (web: /\s+$/), leading stays.
            var trimmed = line
            while trimmed.hasSuffix(" ") || trimmed.hasSuffix("\t") { trimmed.removeLast() }
            out.append(trimmed)
        }
        let joined = out.joined(separator: "\n")
        let collapsed = replacing("\\n{3,}", in: joined, with: "\n\n")
        return collapsed.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // Greedy word wrap over styled segments. A word longer than
    // the line is broken by character so nothing is ever clipped.
    private static func wrapSegments(
        _ segments: [Segment], maxWidth: Double, size: Double, measure: Measure
    ) -> [[Segment]] {
        var words: [Segment] = []
        for seg in segments {
            for word in seg.text.components(separatedBy: .whitespaces) where !word.isEmpty {
                words.append(Segment(text: word, italic: seg.italic))
            }
        }
        func hugsPrevious(_ text: String) -> Bool {
            text.range(of: "^[,.;:!?)\\]]", options: .regularExpression) != nil
        }
        var lines: [[Segment]] = []
        var line: [Segment] = []
        var lineWidth: Double = 0
        let spaceWidth = measure(" ", size, false)

        func pushWord(_ word: Segment) {
            let sep = !line.isEmpty && !hugsPrevious(word.text) ? " " : ""
            if var last = line.last, last.italic == word.italic {
                last.text += sep + word.text
                line[line.count - 1] = last
            } else {
                line.append(Segment(text: sep + word.text, italic: word.italic))
            }
        }

        for word in words {
            var rest = word.text
            while !rest.isEmpty {
                let sep = !line.isEmpty && !hugsPrevious(rest) ? spaceWidth : 0
                let w = measure(rest, size, word.italic)
                if lineWidth + sep + w <= maxWidth {
                    pushWord(Segment(text: rest, italic: word.italic))
                    lineWidth += sep + w
                    rest = ""
                } else if line.isEmpty {
                    var n = rest.count
                    while n > 1,
                          measure(String(rest.prefix(n)), size, word.italic) > maxWidth {
                        n -= 1
                    }
                    pushWord(Segment(text: String(rest.prefix(n)), italic: word.italic))
                    lines.append(line)
                    line = []
                    lineWidth = 0
                    rest = String(rest.dropFirst(n))
                } else {
                    lines.append(line)
                    line = []
                    lineWidth = 0
                }
            }
        }
        if !line.isEmpty { lines.append(line) }
        return lines
    }

    /// Lay the card out; nil when the note has no readable text.
    /// `authors` is the note's author names with the work
    /// fallback already applied by the caller.
    public static func layout(
        text: String, authors: [String], work: String?, measure: Measure
    ) -> Layout? {
        let plain = stripMarkdown(text)
        if plain.isEmpty { return nil }

        let maxWidth = width - padding * 2
        var lines: [Line] = []
        var y = padding + bodySize // first baseline

        let paragraphs = plain.components(separatedBy: "\n\n")
        for (pi, paragraph) in paragraphs.enumerated() {
            if pi > 0 { y += paragraphGap }
            // Single line breaks inside a paragraph stay line
            // breaks (verse, lists); each source line wraps alone.
            for sourceLine in paragraph.components(separatedBy: "\n") {
                if sourceLine.trimmingCharacters(in: .whitespaces).isEmpty { continue }
                let wrapped = wrapSegments(
                    [Segment(text: sourceLine)], maxWidth: maxWidth, size: bodySize, measure: measure)
                for segments in wrapped {
                    lines.append(Line(segments: segments, y: y, size: bodySize, muted: false))
                    y += bodyLeading
                }
            }
        }
        y -= bodyLeading // back to the last body baseline

        let authorText = joinAuthorNames(authors)
        let workText = (work ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !authorText.isEmpty || !workText.isEmpty {
            var segments = [Segment(text: "— ")]
            if !authorText.isEmpty { segments.append(Segment(text: authorText)) }
            if !authorText.isEmpty && !workText.isEmpty { segments.append(Segment(text: ", ")) }
            if !workText.isEmpty { segments.append(Segment(text: workText, italic: true)) }
            y += attributionGap + attributionSize
            let wrapped = wrapSegments(
                segments, maxWidth: maxWidth, size: attributionSize, measure: measure)
            for segs in wrapped {
                lines.append(Line(segments: segs, y: y, size: attributionSize, muted: true))
                y += attributionLeading
            }
            y -= attributionLeading
        }

        return Layout(width: width, height: (y + padding).rounded(.up), lines: lines)
    }
}
