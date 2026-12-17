import CoreGraphics
import Foundation

/// Normalized PDF highlight geometry (origin top-left), mirroring
/// site/pdfSelection.ts and the server's pdfStorage contract.
public struct PdfRect: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var w: Double
    public var h: Double

    public init(x: Double, y: Double, w: Double, h: Double) {
        self.x = x
        self.y = y
        self.w = w
        self.h = h
    }
}

public struct PdfPoint: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public struct PdfStroke: Codable, Equatable, Sendable {
    public var points: [PdfPoint]
    public var width: Double

    public init(points: [PdfPoint], width: Double) {
        self.points = points
        self.width = width
    }
}

public struct PdfHighlight: Codable, Equatable, Sendable, Identifiable {
    public var _id: String?
    public var note: String?
    public var work: String?
    public var page: Int
    public var rects: [PdfRect]
    public var quote: String
    public var color: String?
    public var kind: String?
    public var strokes: [PdfStroke]?
    public var piece: Int?
    public var createdAt: Date?
    public var take: String?
    public var ideas: [PopulatedRef]?
    public var piles: [PopulatedRef]?

    public var id: String { _id ?? "\(page)-\(quote.prefix(24))" }

    public init(
        _id: String? = nil,
        note: String? = nil,
        work: String? = nil,
        page: Int,
        rects: [PdfRect],
        quote: String,
        color: String? = nil,
        kind: String? = nil,
        strokes: [PdfStroke]? = nil,
        piece: Int? = nil,
        createdAt: Date? = nil,
        take: String? = nil,
        ideas: [PopulatedRef]? = nil,
        piles: [PopulatedRef]? = nil
    ) {
        self._id = _id
        self.note = note
        self.work = work
        self.page = page
        self.rects = rects
        self.quote = quote
        self.color = color
        self.kind = kind
        self.strokes = strokes
        self.piece = piece
        self.createdAt = createdAt
        self.take = take
        self.ideas = ideas
        self.piles = piles
    }
}

public func pdfPageRect(_ rect: PdfRect, pageBounds: CGRect) -> CGRect {
    CGRect(
        x: pageBounds.minX + rect.x * pageBounds.width,
        y: pageBounds.maxY - (rect.y + rect.h) * pageBounds.height,
        width: rect.w * pageBounds.width,
        height: rect.h * pageBounds.height)
}

public func pdfPagePoint(_ point: PdfPoint, pageBounds: CGRect) -> CGPoint {
    CGPoint(
        x: pageBounds.minX + point.x * pageBounds.width,
        y: pageBounds.maxY - point.y * pageBounds.height)
}

public func normalizedPdfPoint(_ point: CGPoint, pageBounds: CGRect) -> PdfPoint {
    guard pageBounds.width > 0, pageBounds.height > 0 else { return PdfPoint(x: 0, y: 0) }
    return PdfPoint(
        x: min(1, max(0, (point.x - pageBounds.minX) / pageBounds.width)),
        y: min(1, max(0, (pageBounds.maxY - point.y) / pageBounds.height)))
}

public func normalizedPdfRect(_ rect: CGRect, pageBounds: CGRect) -> PdfRect {
    let a = normalizedPdfPoint(CGPoint(x: rect.minX, y: rect.maxY), pageBounds: pageBounds)
    let b = normalizedPdfPoint(CGPoint(x: rect.maxX, y: rect.minY), pageBounds: pageBounds)
    return PdfRect(
        x: min(a.x, b.x), y: min(a.y, b.y),
        w: abs(b.x - a.x), h: abs(b.y - a.y))
}

/// Drop exact-ish duplicates and block-sized strays PDFKit line
/// selections can include.
public func dropStrayRects(_ rects: [PdfRect]) -> [PdfRect] {
    var deduped: [PdfRect] = []
    for rect in rects {
        let dupe = deduped.contains {
            abs($0.x - rect.x) < 0.002 && abs($0.y - rect.y) < 0.002
                && abs($0.w - rect.w) < 0.002 && abs($0.h - rect.h) < 0.002
        }
        if !dupe { deduped.append(rect) }
    }
    guard deduped.count >= 2 else { return deduped }
    let heights = deduped.map(\.h).sorted()
    let median = heights[heights.count / 2]
    let kept = deduped.filter { $0.h <= max(median * 2.5, 0.06) }
    return kept.isEmpty ? deduped : kept
}

/// Merge same-line rects, never across a column gutter.
public func mergeLineRects(_ rects: [PdfRect]) -> [PdfRect] {
    let sorted = rects.sorted { $0.y == $1.y ? $0.x < $1.x : $0.y < $1.y }
    var lines: [PdfRect] = []
    for rect in sorted {
        var merged = false
        for index in lines.indices {
            var line = lines[index]
            let overlap = min(line.y + line.h, rect.y + rect.h) - max(line.y, rect.y)
            if overlap <= min(line.h, rect.h) / 2 { continue }
            let gap = max(rect.x - (line.x + line.w), line.x - (rect.x + rect.w))
            let maxGap = max(0.04, min(line.h, rect.h) * 3)
            if gap > maxGap { continue }
            let x = min(line.x, rect.x)
            let y = min(line.y, rect.y)
            line.w = max(line.x + line.w, rect.x + rect.w) - x
            line.h = max(line.y + line.h, rect.y + rect.h) - y
            line.x = x
            line.y = y
            lines[index] = line
            merged = true
            break
        }
        if !merged { lines.append(rect) }
    }
    return lines.sorted { $0.y == $1.y ? $0.x < $1.x : $0.y < $1.y }
}

public let inkStrokeWidth = 0.006
public let inkMinimumStrokeLength = 0.008

public func simplifyStroke(_ points: [PdfPoint], minDistance: Double = 0.0015) -> [PdfPoint] {
    guard points.count > 2 else { return points }
    var kept = [points[0]]
    for point in points.dropFirst().dropLast() {
        let last = kept[kept.count - 1]
        if hypot(point.x - last.x, point.y - last.y) >= minDistance { kept.append(point) }
    }
    kept.append(points[points.count - 1])
    return kept
}

public func strokeLength(_ points: [PdfPoint]) -> Double {
    zip(points, points.dropFirst()).reduce(0) {
        $0 + hypot($1.1.x - $1.0.x, $1.1.y - $1.0.y)
    }
}

public func isUsableInkStroke(_ stroke: PdfStroke) -> Bool {
    stroke.points.count >= 2 && strokeLength(stroke.points) >= inkMinimumStrokeLength
}

public func strokeBoundsRect(_ strokes: [PdfStroke]) -> PdfRect {
    var minX = 1.0, minY = 1.0, maxX = 0.0, maxY = 0.0, pad = 0.0
    for stroke in strokes {
        pad = max(pad, stroke.width / 2)
        for point in stroke.points {
            minX = min(minX, point.x); minY = min(minY, point.y)
            maxX = max(maxX, point.x); maxY = max(maxY, point.y)
        }
    }
    let x = max(0, minX - pad)
    let y = max(0, minY - pad)
    return PdfRect(
        x: x, y: y,
        w: max(0.002, min(1 - x, maxX + pad - x)),
        h: max(0.002, min(1 - y, maxY + pad - y)))
}

private func distanceToSegment(
    x: Double, y: Double, a: PdfPoint, b: PdfPoint
) -> Double {
    let dx = b.x - a.x
    let dy = b.y - a.y
    let lengthSq = dx * dx + dy * dy
    let t = lengthSq == 0 ? 0 : min(1, max(0, ((x - a.x) * dx + (y - a.y) * dy) / lengthSq))
    return hypot(x - (a.x + t * dx), y - (a.y + t * dy))
}

public func pointNearStrokes(_ strokes: [PdfStroke], x: Double, y: Double) -> Bool {
    for stroke in strokes {
        let threshold = max(0.012, stroke.width)
        if stroke.points.count == 1 {
            if hypot(x - stroke.points[0].x, y - stroke.points[0].y) <= threshold {
                return true
            }
            continue
        }
        for index in 1..<stroke.points.count
        where distanceToSegment(
            x: x, y: y, a: stroke.points[index - 1], b: stroke.points[index]) <= threshold {
            return true
        }
    }
    return false
}

/// Later highlights win overlaps; ink uses strokes, not bounds.
public func highlightAtPoint(
    _ highlights: [PdfHighlight], page: Int, x: Double, y: Double
) -> PdfHighlight? {
    for highlight in highlights.reversed() where highlight.page == page {
        if highlight.kind == "ink", let strokes = highlight.strokes, !strokes.isEmpty {
            if pointNearStrokes(strokes, x: x, y: y) { return highlight }
            continue
        }
        if highlight.rects.contains(where: {
            x >= $0.x && x <= $0.x + $0.w && y >= $0.y && y <= $0.y + $0.h
        }) {
            return highlight
        }
    }
    return nil
}

private let pdfLigatures: [Character: String] = [
    "\u{FB00}": "ff", "\u{FB01}": "fi", "\u{FB02}": "fl",
    "\u{FB03}": "ffi", "\u{FB04}": "ffl",
    "\u{FB05}": "st", "\u{FB06}": "st",
]
private let pdfHyphenStopwords: Set<String> = [
    "a", "an", "the", "of", "to", "in", "on", "and", "or", "by",
    "for", "with", "at", "as", "is", "it",
]

/// Make PDF text-layer selections read as prose.
public func cleanPdfQuote(_ text: String) -> String {
    var out = ""
    for character in text {
        if let replacement = pdfLigatures[character] {
            out += replacement
        } else if character != "\u{00AD}", !"\u{200B}\u{200C}\u{200D}\u{FEFF}".contains(character) {
            out.append(character == "\u{00A0}" ? " " : character)
        }
    }
    out = replacingMatches(
        out, pattern: #"(\p{L}{2,})-\s*\n\s*(\p{Ll})"#, template: "$1$2")
    out = replaceHyphenSpaceJoins(out)
    out = out.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    out = replacingMatches(out, pattern: #" ([,.;:!?%])"#, template: "$1")
    out = replacingMatches(out, pattern: #"([(\u{201C}\u{2018}]) "#, template: "$1")
    out = replacingMatches(out, pattern: #" ([\]\u{201D}\u{2019}])"#, template: "$1")
    return out.trimmingCharacters(in: .whitespacesAndNewlines)
}

private func replacingMatches(_ text: String, pattern: String, template: String) -> String {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
    return regex.stringByReplacingMatches(
        in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
}

private func replaceHyphenSpaceJoins(_ text: String) -> String {
    guard let regex = try? NSRegularExpression(pattern: #"(\p{L}{3,})- (\p{Ll}{2,})"#)
    else { return text }
    var result = ""
    var cursor = text.startIndex
    for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
        guard let whole = Range(match.range, in: text),
              let before = Range(match.range(at: 1), in: text),
              let after = Range(match.range(at: 2), in: text) else { continue }
        result += text[cursor..<whole.lowerBound]
        let afterText = String(text[after])
        result += pdfHyphenStopwords.contains(afterText.lowercased())
            ? String(text[whole]) : String(text[before]) + afterText
        cursor = whole.upperBound
    }
    result += text[cursor...]
    return result
}

public struct PinPiece: Equatable, Sendable {
    public var highlightId: String
    public var page: Int
    public var quote: String
    public var kind: String?
    public var appended: String

    public init(highlightId: String, page: Int, quote: String, kind: String?, appended: String) {
        self.highlightId = highlightId
        self.page = page
        self.quote = quote
        self.kind = kind
        self.appended = appended
    }
}

public func appendPieceText(
    current: String, quote: String, page: Int, previousPage: Int?
) -> (text: String, appended: String) {
    let clean = quote.trimmingCharacters(in: .whitespacesAndNewlines)
    if current.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return (clean, "")
    }
    let marked = previousPage != nil && page != previousPage ? "p. \(page) — \(clean)" : clean
    let appended = "\n\n\(marked)"
    return (current + appended, appended)
}

public func exciseAppended(_ text: String, _ appended: String) -> String {
    if appended.isEmpty { return text }
    if text.hasSuffix(appended) { return String(text.dropLast(appended.count)) }
    if let range = text.range(of: appended) {
        return String(text[..<range.lowerBound]) + String(text[range.upperBound...])
    }
    return text
}

public struct PdfHighlightGroup: Equatable, Sendable {
    public var note: String
    public var pieces: [PdfHighlight]
}

public func groupHighlightsByNote(_ highlights: [PdfHighlight]) -> [PdfHighlightGroup] {
    var byNote: [String: [PdfHighlight]] = [:]
    for highlight in highlights {
        byNote[highlight.note ?? highlight.id, default: []].append(highlight)
    }
    return byNote.map {
        PdfHighlightGroup(note: $0.key, pieces: $0.value.sorted {
            ($0.piece ?? 0, $0.createdAt ?? .distantPast, $0.page)
                < ($1.piece ?? 0, $1.createdAt ?? .distantPast, $1.page)
        })
    }.sorted {
        ($0.pieces.first?.page ?? 0, $0.pieces.first?.createdAt ?? .distantPast)
            < ($1.pieces.first?.page ?? 0, $1.pieces.first?.createdAt ?? .distantPast)
    }
}
