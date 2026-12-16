import CoreGraphics
import Foundation

// MARK: - PDFs attached to Works (web /pdf/:id)
//
// Ports of site/Database.ts PdfFileRecord/PdfHighlight, the pure
// logic in site/pdfReader.ts (paging, saved position) and
// site/pdfSelection.ts (rect geometry, quote cleanup,
// pin-to-append). The server model is
// server/src/resources/pdf/pdf.model.ts: bytes on disk
// content-addressed, highlights embedded as anchors to Notes,
// nothing ever written into the PDF file itself.

/// One line of a highlight in normalized page coordinates
/// (0-1 fractions, origin top-left).
public struct PdfRect: Codable, Sendable, Equatable {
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

/// One saved PDF highlight: geometry plus an anchor to the Note
/// it created. List responses enrich it with the Note's
/// take/ideas/piles.
public struct PdfHighlight: Codable, Sendable, Equatable, Identifiable {
    public var _id: String?
    public var note: PopulatedRef?
    public var work: PopulatedRef?
    public var page: Int
    public var rects: [PdfRect]
    public var quote: String?
    public var color: String?
    /// text | ocr
    public var kind: String?
    public var piece: Int?
    public var createdAt: Date?
    public var take: String?
    public var ideas: [PopulatedRef]?
    public var piles: [PopulatedRef]?

    public var id: String { _id ?? "" }
    public var noteId: String? { note?.id }
    public var isOcr: Bool { kind == "ocr" }
    /// Optimistic marks not yet confirmed by the server.
    public var isPending: Bool { (_id ?? "").hasPrefix("temp-") }

    public init(
        _id: String? = nil, note: PopulatedRef? = nil, work: PopulatedRef? = nil,
        page: Int, rects: [PdfRect] = [], quote: String? = nil,
        color: String? = nil, kind: String? = nil, piece: Int? = nil,
        createdAt: Date? = nil, take: String? = nil,
        ideas: [PopulatedRef]? = nil, piles: [PopulatedRef]? = nil
    ) {
        self._id = _id
        self.note = note
        self.work = work
        self.page = page
        self.rects = rects
        self.quote = quote
        self.color = color
        self.kind = kind
        self.piece = piece
        self.createdAt = createdAt
        self.take = take
        self.ideas = ideas
        self.piles = piles
    }
}

public struct PdfFileRecord: Codable, Sendable, Equatable, Identifiable {
    public var _id: String?
    public var sha256: String
    public var filename: String
    public var size: Int64?
    /// Null until the viewer reports the true count.
    public var pageCount: Int?
    public var works: [PopulatedRef]?
    /// Detail/list-with-works responses only: linked Work names.
    public var workRecords: [PopulatedRef]?
    public var highlightCount: Int?
    /// Only when the server is asked for highlights inline.
    public var highlights: [PdfHighlight]?
    public var createdAt: Date?
    public var updatedAt: Date?

    public var id: String { _id ?? sha256 }

    /// Linked Works merged from both server shapes — bare or
    /// populated refs under works, named refs under
    /// workRecords — deduped by id, a named ref winning over a
    /// bare one, in link order. Responses disagree about which
    /// field carries the names; the library must not care.
    public var resolvedWorkRefs: [PopulatedRef] {
        var byId: [String: PopulatedRef] = [:]
        var order: [String] = []
        for ref in (works ?? []) + (workRecords ?? []) {
            if let existing = byId[ref.id] {
                if (existing.name ?? "").isEmpty, !(ref.name ?? "").isEmpty {
                    byId[ref.id] = ref
                }
            } else {
                byId[ref.id] = ref
                order.append(ref.id)
            }
        }
        return order.compactMap { byId[$0] }
    }

    /// Every linked Work name this record knows.
    public var workNames: [String] {
        resolvedWorkRefs.compactMap(\.name).filter { !$0.isEmpty }
    }

    public var displayWorkName: String {
        workNames.first ?? ""
    }

    public init(_id: String? = nil, sha256: String = "", filename: String = "") {
        self._id = _id
        self.sha256 = sha256
        self.filename = filename
    }
}

public struct PdfUploadResult: Codable, Sendable, Equatable {
    public var pdf: PdfFileRecord?
    public var existed: Bool?
}

public struct PdfHighlightCreateResult: Codable, Sendable, Equatable {
    public var highlight: PdfHighlight?
    public var note: PopulatedRef?
    public var existed: Bool?
}

public struct PdfDeleteResult: Codable, Sendable, Equatable {
    public var deleted: Bool?
    public var id: String?
    public var fileDeleted: Bool?
}

public struct PdfHighlightDeleteResult: Codable, Sendable, Equatable {
    public var deleted: Bool?
    public var highlightId: String?
    public var note: PopulatedRef?
    public var noteDeleted: Bool?
}

/// Body for POST /pdf/:id/highlight. Nil fields are omitted.
public struct PdfHighlightInput: Encodable, Sendable, Equatable {
    public var page: Int
    public var rects: [PdfRect]
    public var quote: String
    public var color: String?
    public var kind: String?
    public var noteId: String?
    public var piece: Int?
    public var workId: String?
    public var take: String?
    public var ideaIds: [String]?
    public var newIdeaNames: [String]?
    public var pileIds: [String]?
    public var newPileNames: [String]?

    public init(page: Int, rects: [PdfRect], quote: String,
                kind: String? = nil, noteId: String? = nil,
                piece: Int? = nil, workId: String? = nil) {
        self.page = page
        self.rects = rects
        self.quote = quote
        self.kind = kind
        self.noteId = noteId
        self.piece = piece
        self.workId = workId
    }
}

/// One Note anchor in a Work payload's `pdfAnchors` map.
/// The server emits anchors in page order, deduped to one per
/// PDF+page, so the native page chip does not need to rebuild
/// anchors from every attached document.
public struct PdfNoteAnchor: Codable, Sendable, Equatable, Identifiable {
    public var pdfId: String
    public var anchorId: String
    public var page: Int

    public var id: String { "\(pdfId):\(anchorId)" }

    public init(pdfId: String, anchorId: String, page: Int) {
        self.pdfId = pdfId
        self.anchorId = anchorId
        self.page = page
    }
}

public struct PdfNoteCounts: Codable, Sendable, Equatable {
    public var total: Int
    public var linked: Int

    public var unlinked: Int { max(0, total - linked) }

    public init(total: Int, linked: Int) {
        self.total = total
        self.linked = linked
    }
}

/// Work-notes PDF filter accepted by the server as `?pdf=`.
public enum WorkPdfNoteFilter: String, Codable, Sendable, Equatable, CaseIterable {
    case all
    case linked
    case unlinked

    public var queryValue: String? {
        self == .all ? nil : rawValue
    }
}

/// "p. 46" / "p. 46, 112": pages only, even across several
/// PDFs, matching site/PdfNoteChip.tsx.
public func pdfChipLabel(_ anchors: [PdfNoteAnchor]) -> String {
    let pages = Set(anchors.map(\.page)).sorted()
    return "p. " + pages.map(String.init).joined(separator: ", ")
}

public extension Work {
    var hasAttachedPdf: Bool { (pdfCount ?? 0) > 0 }

    func pdfAnchors(for noteId: String) -> [PdfNoteAnchor] {
        pdfAnchors?[noteId] ?? []
    }
}

/// A request to open the separate Read Later app on one PDF,
/// optionally at a page with a mark flashed. This is the one
/// URL contract shared by Commonplace (Work rows/page chips)
/// and Read Later (the receiving app):
/// `commonplacereader://pdf/<id>?page=N&highlight=<anchorId>`.
public struct ReaderPdfOpenRequest: Codable, Sendable, Equatable, Hashable {
    public var pdfId: String
    public var page: Int?
    public var highlightId: String?

    public init(pdfId: String, page: Int? = nil, highlightId: String? = nil) {
        self.pdfId = pdfId
        self.page = page.flatMap { $0 > 0 ? $0 : nil }
        self.highlightId = highlightId.flatMap { $0.isEmpty ? nil : $0 }
    }

    public init(anchor: PdfNoteAnchor) {
        self.init(pdfId: anchor.pdfId, page: anchor.page, highlightId: anchor.anchorId)
    }

    public init?(url: URL) {
        guard url.scheme?.lowercased() == "commonplacereader",
              url.host?.lowercased() == "pdf",
              let pdfId = url.pathComponents.dropFirst().first,
              !pdfId.isEmpty,
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        let query = components.queryItems ?? []
        let page = query.first(where: { $0.name == "page" })?.value.flatMap(Int.init)
        let highlight = query.first(where: { $0.name == "highlight" })?.value
        self.init(pdfId: pdfId, page: page, highlightId: highlight)
    }

    public var url: URL {
        var components = URLComponents()
        components.scheme = "commonplacereader"
        components.host = "pdf"
        let allowed = CharacterSet.urlPathAllowed
            .subtracting(CharacterSet(charactersIn: "/?#"))
        components.percentEncodedPath = "/" + (pdfId.addingPercentEncoding(withAllowedCharacters: allowed) ?? pdfId)
        var query: [URLQueryItem] = []
        if let page { query.append(URLQueryItem(name: "page", value: String(page))) }
        if let highlightId { query.append(URLQueryItem(name: "highlight", value: highlightId)) }
        components.queryItems = query.isEmpty ? nil : query
        return components.url ?? URL(fileURLWithPath: "/")
    }
}

// MARK: - Paging + saved position (site/pdfReader.ts)

public func clampPdfPage(_ page: Double, pageCount: Int) -> Int {
    if !page.isFinite { return 1 }
    return min(max(1, Int(page.rounded())), max(1, pageCount))
}

/// Typed page box: accepts "12", " 12 ", "p. 12"; rejects junk.
public func parsePdfPageInput(_ text: String, pageCount: Int) -> Int? {
    let trimmed = text.trimmingCharacters(in: .whitespaces)
    let pattern = #"^(?:p\.?\s*)?(\d+)$"#
    guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
          let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
          let range = Range(match.range(at: 1), in: trimmed),
          let number = Double(trimmed[range]) else { return nil }
    return clampPdfPage(number, pageCount: pageCount)
}

public func pdfPositionKey(_ pdfId: String) -> String {
    "commonplace-pdf-position:\(pdfId)"
}

public func serializePdfPosition(_ page: Int) -> String {
    "{\"page\":\(max(1, page))}"
}

public func parsePdfPosition(_ raw: String?, pageCount: Int) -> Int {
    guard let raw else { return 1 }
    if let data = raw.data(using: .utf8),
       let value = try? JSONSerialization.jsonObject(with: data) {
        if let number = value as? NSNumber {
            return clampPdfPage(number.doubleValue, pageCount: pageCount)
        }
        if let dict = value as? [String: Any], let page = dict["page"] as? NSNumber {
            return clampPdfPage(page.doubleValue, pageCount: pageCount)
        }
    }
    return clampPdfPage(Double(raw) ?? 1, pageCount: pageCount)
}

// MARK: - Selection geometry (site/pdfSelection.ts)

/// Convert PDFKit line bounds (page points, bottom-left
/// origin) to normalized anchors (0-1, top-left), then drop
/// strays and merge same-line runs exactly like the web.
public func pdfRectsFromLineBounds(_ lineBounds: [CGRect], pageBounds: CGRect) -> [PdfRect] {
    if pageBounds.size.width <= 0 || pageBounds.size.height <= 0 { return [] }
    var normalized: [PdfRect] = []
    for rect in lineBounds {
        let x = Double(rect.origin.x - pageBounds.origin.x) / Double(pageBounds.size.width)
        let y = 1 - Double((rect.origin.y + rect.size.height) - pageBounds.origin.y) / Double(pageBounds.size.height)
        let w = Double(rect.size.width) / Double(pageBounds.size.width)
        let h = Double(rect.size.height) / Double(pageBounds.size.height)
        let cx = x + w / 2
        let cy = y + h / 2
        if cx < 0 || cx > 1 || cy < 0 || cy > 1 { continue }
        let clampedX = min(1, max(0, x))
        let clampedY = min(1, max(0, y))
        let clamped = PdfRect(
            x: clampedX, y: clampedY,
            w: min(1 - clampedX, w), h: min(1 - clampedY, h))
        if clamped.w < 0.002 || clamped.h < 0.002 { continue }
        normalized.append(clamped)
    }
    return mergePdfLineRects(dropStrayPdfRects(normalized))
}

/// Convert a normalized anchor (0-1, top-left) back to PDFKit
/// page-point bounds (bottom-left).
public func pdfHighlightAnnotationBounds(
    for rect: PdfRect,
    pageBounds: CGRect
) -> CGRect {
    let width: CGFloat = CGFloat(rect.w) * pageBounds.size.width
    let height: CGFloat = CGFloat(rect.h) * pageBounds.size.height
    let x: CGFloat = pageBounds.origin.x + (CGFloat(rect.x) * pageBounds.size.width)
    let pageTop: CGFloat = pageBounds.origin.y + pageBounds.size.height
    let y: CGFloat = pageTop - (CGFloat(rect.y + rect.h) * pageBounds.size.height)
    return CGRect(x: x, y: y, width: width, height: height)
}

/// Points for `PDFAnnotation.quadrilateralPoints`, in PDFKit's
/// Z order. PDFKit expects these points relative to the
/// annotation bounds' origin, unlike the bounds themselves.
public func pdfHighlightQuadrilateralPoints(for bounds: CGRect) -> [CGPoint] {
    let width = bounds.size.width
    let height = bounds.size.height
    return [
        CGPoint(x: 0, y: height),
        CGPoint(x: width, y: height),
        CGPoint(x: 0, y: 0),
        CGPoint(x: width, y: 0),
    ]
}

public func dropStrayPdfRects(_ rects: [PdfRect]) -> [PdfRect] {
    var deduped: [PdfRect] = []
    for rect in rects {
        let dupe = deduped.contains {
            abs($0.x - rect.x) < 0.002 && abs($0.y - rect.y) < 0.002
                && abs($0.w - rect.w) < 0.002 && abs($0.h - rect.h) < 0.002
        }
        if !dupe { deduped.append(rect) }
    }
    if deduped.count < 2 { return deduped }
    let heights = deduped.map(\.h).sorted()
    let median = heights[heights.count / 2]
    let kept = deduped.filter { $0.h <= max(median * 2.5, 0.06) }
    return kept.isEmpty ? deduped : kept
}

public func mergePdfLineRects(_ rects: [PdfRect]) -> [PdfRect] {
    let sorted = rects.sorted { $0.y != $1.y ? $0.y < $1.y : $0.x < $1.x }
    var lines: [PdfRect] = []
    for rect in sorted {
        var merged = false
        for index in lines.indices {
            let line = lines[index]
            let overlap = min(line.y + line.h, rect.y + rect.h) - max(line.y, rect.y)
            if overlap <= min(line.h, rect.h) / 2 { continue }
            let gap = max(rect.x - (line.x + line.w), line.x - (rect.x + rect.w))
            let maxGap = max(0.04, min(line.h, rect.h) * 3)
            if gap > maxGap { continue }
            let x = min(line.x, rect.x)
            let y = min(line.y, rect.y)
            lines[index].w = max(line.x + line.w, rect.x + rect.w) - x
            lines[index].h = max(line.y + line.h, rect.y + rect.h) - y
            lines[index].x = x
            lines[index].y = y
            merged = true
            break
        }
        if !merged { lines.append(rect) }
    }
    return lines.sorted { $0.y != $1.y ? $0.y < $1.y : $0.x < $1.x }
}

/// The highlight under a point; later highlights win overlaps.
public func pdfHighlightAtPoint(_ highlights: [PdfHighlight], page: Int, x: Double, y: Double) -> PdfHighlight? {
    for highlight in highlights.reversed() where highlight.page == page {
        if highlight.rects.contains(where: { x >= $0.x && x <= $0.x + $0.w && y >= $0.y && y <= $0.y + $0.h }) {
            return highlight
        }
    }
    return nil
}

// MARK: - Quote cleanup (site/pdfSelection.ts cleanQuote)

private let pdfLigatures: [Character: String] = [
    "\u{FB00}": "ff", "\u{FB01}": "fi", "\u{FB02}": "fl",
    "\u{FB03}": "ffi", "\u{FB04}": "ffl", "\u{FB05}": "st", "\u{FB06}": "st",
]

private let pdfHyphenStopwords: Set<String> = [
    "a", "an", "the", "of", "to", "in", "on", "and", "or", "by",
    "for", "with", "at", "as", "is", "it",
]

private func pdfRegexReplace(
    _ text: String, pattern: String,
    _ replacement: (NSTextCheckingResult, NSString) -> String?
) -> String {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
    let source = text as NSString
    var result = ""
    var lastEnd = 0
    for match in regex.matches(in: text, range: NSRange(location: 0, length: source.length)) {
        guard let substitute = replacement(match, source) else { continue }
        result += source.substring(with: NSRange(location: lastEnd, length: match.range.location - lastEnd))
        result += substitute
        lastEnd = match.range.location + match.range.length
    }
    result += source.substring(from: lastEnd)
    return result
}

private func pdfGroup(_ match: NSTextCheckingResult, _ source: NSString, _ index: Int) -> String {
    let range = match.range(at: index)
    return range.location == NSNotFound ? "" : source.substring(with: range)
}

/// PDF text layers carry hard line breaks, doubled spaces,
/// ligature glyphs, soft hyphens, and words broken across
/// lines. The Note quote should read as prose.
public func cleanPdfQuote(_ text: String) -> String {
    var out = ""
    for character in text {
        if let expanded = pdfLigatures[character] {
            out += expanded
        } else if character == "\u{00AD}" || ("\u{200B}"..."\u{200D}").contains(character) || character == "\u{FEFF}" {
            continue
        } else if character == "\u{00A0}" {
            out.append(" ")
        } else {
            out.append(character)
        }
    }
    out = pdfRegexReplace(out, pattern: #"(\p{L}{2,})-\s*\n\s*(\p{Ll})"#) { match, source in
        pdfGroup(match, source, 1) + pdfGroup(match, source, 2)
    }
    out = pdfRegexReplace(out, pattern: #"(\p{L}{3,})- (\p{Ll}{2,})"#) { match, source in
        let before = pdfGroup(match, source, 1)
        let after = pdfGroup(match, source, 2)
        return pdfHyphenStopwords.contains(after.lowercased())
            ? source.substring(with: match.range) : before + after
    }
    out = pdfRegexReplace(out, pattern: #"\s+"#) { _, _ in " " }
    out = pdfRegexReplace(out, pattern: #" ([,.;:!?%])"#) { match, source in pdfGroup(match, source, 1) }
    out = pdfRegexReplace(out, pattern: #"([(\u201C\u2018]) "#) { match, source in pdfGroup(match, source, 1) }
    out = pdfRegexReplace(out, pattern: #" ([\])\u201D\u2019])"#) { match, source in pdfGroup(match, source, 1) }
    return out.trimmingCharacters(in: .whitespacesAndNewlines)
}

// MARK: - Pin-to-append (site/pdfSelection.ts)

public func appendPdfPieceText(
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

/// Remove one piece's appended chunk: exact suffix first,
/// then first exact occurrence.
public func excisePdfAppended(_ text: String, appended: String) -> String {
    if appended.isEmpty { return text }
    if text.hasSuffix(appended) { return String(text.dropLast(appended.count)) }
    if let range = text.range(of: appended) {
        return String(text[..<range.lowerBound]) + String(text[range.upperBound...])
    }
    return text
}

public struct PdfHighlightGroup: Sendable, Equatable, Identifiable {
    public var note: String
    public var pieces: [PdfHighlight]
    public var id: String { note }
}

/// Highlights panel grouping: one entry per Note, pieces in
/// pin order (piece index, then creation, then page).
public func groupPdfHighlightsByNote(_ highlights: [PdfHighlight]) -> [PdfHighlightGroup] {
    var byNote: [String: [PdfHighlight]] = [:]
    var order: [String] = []
    for highlight in highlights {
        let key = highlight.noteId ?? highlight._id ?? ""
        if byNote[key] == nil { order.append(key) }
        byNote[key, default: []].append(highlight)
    }
    let groups = order.map { note in
        PdfHighlightGroup(note: note, pieces: (byNote[note] ?? []).sorted {
            if ($0.piece ?? 0) != ($1.piece ?? 0) { return ($0.piece ?? 0) < ($1.piece ?? 0) }
            if $0.createdAt != $1.createdAt { return ($0.createdAt ?? .distantPast) < ($1.createdAt ?? .distantPast) }
            return $0.page < $1.page
        })
    }
    return groups.sorted {
        let a = $0.pieces.first
        let b = $1.pieces.first
        if (a?.page ?? 0) != (b?.page ?? 0) { return (a?.page ?? 0) < (b?.page ?? 0) }
        return (a?.createdAt ?? .distantPast) < (b?.createdAt ?? .distantPast)
    }
}
