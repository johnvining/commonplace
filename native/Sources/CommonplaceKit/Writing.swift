import Foundation

// MARK: - Writing pieces (web Writing surface, site/WRITING.md)
//
// One editable draft, frozen versions, multiple scrap pages —
// all markdown, whole-piece upsert to the server
// (`writingpieces` collection). Value-type model + pure
// transforms ported from site/Writing.tsx so the Mac app and
// the web agree on the semantics (freeze names, restore
// snapshots, scrap separators). Dates ride the wire as ISO8601
// strings exactly like the web payload (`toPiece`); the shared
// API encoder would emit reference-date numbers, so encoding
// here is explicit.

public enum WritingFileKind: String, Codable, Sendable {
    case draft, version, scrap
}

public struct WritingFile: Equatable, Identifiable, Sendable {
    public var id: String
    public var kind: WritingFileKind
    public var name: String
    public var text: String
    public var createdAt: Date

    public init(id: String, kind: WritingFileKind, name: String,
                text: String, createdAt: Date) {
        self.id = id
        self.kind = kind
        self.name = name
        self.text = text
        self.createdAt = createdAt
    }
}

public struct WritingPiece: Equatable, Identifiable, Sendable {
    /// Client id (the server's `clientId`, `id` on the wire).
    public var id: String
    public var title: String
    /// idea | drafting | revising | done | published (server enum).
    public var status: String
    /// Commonplace pile for this piece; nil/empty = `Piece: <title>`.
    public var pileName: String?
    public var draftVersion: Int
    public var files: [WritingFile]
    public var updatedAt: Date

    public init(id: String, title: String, status: String = "drafting",
                pileName: String? = nil, draftVersion: Int = 1,
                files: [WritingFile], updatedAt: Date) {
        self.id = id
        self.title = title
        self.status = status
        self.pileName = pileName
        self.draftVersion = draftVersion
        self.files = files
        self.updatedAt = updatedAt
    }

    public static let statuses = ["idea", "drafting", "revising", "done", "published"]

    public var draft: WritingFile? { files.first { $0.kind == .draft } }
    public var versions: [WritingFile] { files.filter { $0.kind == .version } }
    public var scraps: [WritingFile] { files.filter { $0.kind == .scrap } }
    public func file(_ id: String) -> WritingFile? { files.first { $0.id == id } }

    /// The pile this piece browses material from (web default).
    public var effectivePileName: String {
        let trimmed = (pileName ?? "").trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? "Piece: \(title)" : trimmed
    }

    /// A fresh piece: one Main draft and one Scrap page (web newPiece).
    public static func newPiece(now: Date = Date(),
                                makeID: () -> String = { UUID().uuidString }) -> WritingPiece {
        WritingPiece(
            id: makeID(), title: "Untitled piece", draftVersion: 1,
            files: [
                WritingFile(id: "draft", kind: .draft, name: "Main draft",
                            text: "# Untitled piece\n\n", createdAt: now),
                WritingFile(id: makeID(), kind: .scrap, name: "Scrap page",
                            text: "", createdAt: now),
            ], updatedAt: now)
    }

    /// Web date stamp used in frozen version names
    /// (`toLocaleDateString()` in the writer's locale).
    static func freezeDateStamp(_ date: Date) -> String {
        let f = DateFormatter()
        f.dateStyle = .short
        f.timeStyle = .none
        return f.string(from: date)
    }

    /// New draft (web newDraft): freeze the current draft AND
    /// every scrap page as versions; the new editable draft and
    /// scrap pages start from that same text. Returns the new
    /// piece and the frozen draft's id (the web shows it in the
    /// material pane). Nil when there is no draft.
    public func freezingDraft(now: Date = Date(),
                              makeID: () -> String = { UUID().uuidString })
        -> (piece: WritingPiece, frozenDraftID: String)? {
        guard let source = draft else { return nil }
        let stamp = Self.freezeDateStamp(now)
        let frozen = WritingFile(
            id: makeID(), kind: .version,
            name: "\(source.name) v\(draftVersion) — \(stamp)",
            text: source.text, createdAt: now)
        let next = WritingFile(
            id: makeID(), kind: .draft, name: "Main draft",
            text: source.text, createdAt: now)
        let frozenScraps = scraps.map {
            WritingFile(id: makeID(), kind: .version,
                        name: "\($0.name) v\(draftVersion) — \(stamp)",
                        text: $0.text, createdAt: now)
        }
        let nextScraps = scraps.map {
            WritingFile(id: makeID(), kind: .scrap, name: $0.name,
                        text: $0.text, createdAt: now)
        }
        var copy = self
        copy.draftVersion += 1
        copy.files = versions + [frozen] + frozenScraps + [next] + nextScraps
        copy.updatedAt = now
        return (copy, frozen.id)
    }

    /// Restore a version into the draft (web restoreVersion):
    /// snapshot the current draft as a version first, then the
    /// draft takes the version's text. Draft version bumps.
    public func restoring(versionID: String, now: Date = Date(),
                          makeID: () -> String = { UUID().uuidString }) -> WritingPiece? {
        guard let version = file(versionID), version.kind == .version,
              let current = draft else { return nil }
        let snapshot = WritingFile(
            id: makeID(), kind: .version,
            name: "v\(draftVersion) — before restore",
            text: current.text, createdAt: now)
        var copy = self
        copy.draftVersion += 1
        copy.files = files.map {
            $0.id == current.id
                ? WritingFile(id: $0.id, kind: $0.kind, name: $0.name,
                              text: version.text, createdAt: $0.createdAt)
                : $0
        } + [snapshot]
        copy.updatedAt = now
        return copy
    }

    /// Append a new scrap page (web newScrapPile).
    public func addingScrap(named name: String, now: Date = Date(),
                            makeID: () -> String = { UUID().uuidString })
        -> (piece: WritingPiece, scrapID: String) {
        let file = WritingFile(id: makeID(), kind: .scrap, name: name,
                               text: "", createdAt: now)
        var copy = self
        copy.files.append(file)
        copy.updatedAt = now
        return (copy, file.id)
    }

    /// Move `chunk` into `targetID` scrap (web sendToScrap's
    /// piece transform): appended after a `---` separator when
    /// the scrap has text; removed from the source when the
    /// source is the draft (blank runs collapse). Scrap-to-
    /// scrap copies without removing, exactly like the web.
    public func sendingToScrap(chunk: String, from sourceID: String,
                              sourceTextAfterRemoval: String?,
                              to targetID: String, now: Date = Date()) -> WritingPiece? {
        guard let target = file(targetID), target.kind == .scrap,
              targetID != sourceID, !chunk.isEmpty else { return nil }
        var copy = self
        copy.files = files.map { f in
            if f.id == targetID {
                let base = f.text.trimmingCharacters(in: .whitespacesAndNewlines)
                return WritingFile(id: f.id, kind: f.kind, name: f.name,
                                   text: (base.isEmpty ? "" : base + "\n\n---\n\n") + chunk + "\n",
                                   createdAt: f.createdAt)
            }
            if f.id == sourceID, f.kind == .draft, let after = sourceTextAfterRemoval {
                return WritingFile(id: f.id, kind: f.kind, name: f.name,
                                   text: after, createdAt: f.createdAt)
            }
            return f
        }
        copy.updatedAt = now
        return copy
    }

    /// The .md export body (web exportPiece): every file with a
    /// `<!-- file: name (kind) -->` separator.
    public var exportMarkdown: String {
        files.map { "<!-- file: \($0.name) (\($0.kind.rawValue)) -->\n\n\($0.text)" }
            .joined(separator: "\n\n")
    }

    /// Export file name (web): title slug + .md.
    public var exportFileName: String {
        let slug = title.replacingOccurrences(
            of: "[^\\w-]+", with: "-", options: .regularExpression).lowercased()
        return (slug.isEmpty ? "piece" : slug) + ".md"
    }
}

// MARK: - Wire coding (ISO8601 strings, web payload shape)

private func writingISODate(_ string: String) -> Date? {
    let withFractional = ISO8601DateFormatter()
    withFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = withFractional.date(from: string) { return d }
    let plain = ISO8601DateFormatter()
    plain.formatOptions = [.withInternetDateTime]
    return plain.date(from: string)
}

private func writingISOString(_ date: Date) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: date)
}

extension WritingFile: Codable {
    private enum CodingKeys: String, CodingKey { case id, kind, name, text, createdAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = WritingFileKind(rawValue: try c.decode(String.self, forKey: .kind)) ?? .scrap
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? "Untitled"
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        let raw = try c.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        createdAt = writingISODate(raw) ?? Date(timeIntervalSince1970: 0)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(kind.rawValue, forKey: .kind)
        try c.encode(name, forKey: .name)
        try c.encode(text, forKey: .text)
        try c.encode(writingISOString(createdAt), forKey: .createdAt)
    }
}

extension WritingPiece: Codable {
    private enum CodingKeys: String, CodingKey {
        case id, title, status, pileName, draftVersion, files, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? "Untitled piece"
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "drafting"
        pileName = try c.decodeIfPresent(String.self, forKey: .pileName)
        draftVersion = try c.decodeIfPresent(Int.self, forKey: .draftVersion) ?? 1
        files = try c.decodeIfPresent([WritingFile].self, forKey: .files) ?? []
        let raw = try c.decodeIfPresent(String.self, forKey: .updatedAt) ?? ""
        updatedAt = writingISODate(raw) ?? Date(timeIntervalSince1970: 0)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(title, forKey: .title)
        try c.encode(status, forKey: .status)
        try c.encodeIfPresent(pileName, forKey: .pileName)
        try c.encode(draftVersion, forKey: .draftVersion)
        try c.encode(files, forKey: .files)
        try c.encode(writingISOString(updatedAt), forKey: .updatedAt)
    }
}

/// Server-persisted writing config (`/api/writing/config`).
public struct WritingConfig: Codable, Equatable, Sendable {
    public var dislikedPhrases: [String]
    public init(dislikedPhrases: [String]) { self.dislikedPhrases = dislikedPhrases }
}

// MARK: - Pure text analysis (port of site/writingPure.ts)
//
// Offsets are UTF-16 code units throughout, so they index
// NSString / NSTextView ranges directly, exactly as JS string
// offsets index the web editor's document.

public enum WritingText {

    public struct Heading: Equatable, Sendable {
        public var level: Int
        public var text: String
        public var offset: Int
        public var line: Int
    }

    public struct Marker: Equatable, Sendable {
        public var kind: String // "TODO" | "TK"
        public var text: String
        public var offset: Int
        public var line: Int
    }

    private static func lines(_ markdown: String) -> [(text: String, offset: Int)] {
        var out: [(String, Int)] = []
        var offset = 0
        for part in markdown.components(separatedBy: "\n") {
            out.append((part, offset))
            offset += (part as NSString).length + 1
        }
        return out
    }

    private static func regex(_ pattern: String) -> NSRegularExpression {
        try! NSRegularExpression(pattern: pattern)
    }

    public static func parseHeadings(_ markdown: String) -> [Heading] {
        var out: [Heading] = []
        var inFence = false
        let fence = regex(#"^\s*(```|~~~)"#)
        let heading = regex(#"^(#{1,6})\s+(.+?)\s*#*\s*$"#)
        for (i, line) in lines(markdown).enumerated() {
            let ns = line.text as NSString
            let range = NSRange(location: 0, length: ns.length)
            if fence.firstMatch(in: line.text, range: range) != nil { inFence.toggle() }
            if !inFence, let m = heading.firstMatch(in: line.text, range: range) {
                out.append(Heading(
                    level: ns.substring(with: m.range(at: 1)).count,
                    text: ns.substring(with: m.range(at: 2)),
                    offset: line.offset, line: i + 1))
            }
        }
        return out
    }

    public static func parseMarkers(_ markdown: String) -> [Marker] {
        var out: [Marker] = []
        var inFence = false
        let fence = regex(#"^\s*(```|~~~)"#)
        let doneBox = regex(#"^\s*[-*]\s*\[[xX]\]"#)
        let struck = regex(#"~~[^~]*(TODO|TK)[^~]*~~"#)
        let marker = regex(#"\b(TODO|TK)\b[:\s—-]*(.*)$"#)
        for (i, line) in lines(markdown).enumerated() {
            let ns = line.text as NSString
            let range = NSRange(location: 0, length: ns.length)
            if fence.firstMatch(in: line.text, range: range) != nil { inFence.toggle() }
            if inFence { continue }
            let done = doneBox.firstMatch(in: line.text, range: range) != nil
                || struck.firstMatch(in: line.text, range: range) != nil
            if done { continue }
            for m in marker.matches(in: line.text, range: range) {
                let rest = ns.substring(with: m.range(at: 2))
                    .trimmingCharacters(in: .whitespaces)
                out.append(Marker(
                    kind: ns.substring(with: m.range(at: 1)),
                    text: rest.isEmpty ? line.text.trimmingCharacters(in: .whitespaces) : rest,
                    offset: line.offset + m.range.location, line: i + 1))
            }
        }
        return out
    }

    /// One `![alt](src)` occurrence (render-only image parity, #591:
    /// the web renders these inline via renderMarkdown; there is no
    /// upload anywhere, so src is a URL or a server-relative path).
    public struct ImageRef: Equatable, Sendable {
        public var alt: String
        public var src: String
        public var offset: Int // utf16 offset of the `!`
        public var length: Int // utf16 length of the whole syntax
        public var line: Int
    }

    public static func parseImages(_ markdown: String) -> [ImageRef] {
        var out: [ImageRef] = []
        var inFence = false
        let fence = regex(#"^\s*(```|~~~)"#)
        let image = regex(#"!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+\"[^\"]*\")?\s*\)"#)
        for (i, line) in lines(markdown).enumerated() {
            let ns = line.text as NSString
            let range = NSRange(location: 0, length: ns.length)
            if fence.firstMatch(in: line.text, range: range) != nil { inFence.toggle() }
            if inFence { continue }
            for m in image.matches(in: line.text, range: range) {
                out.append(ImageRef(
                    alt: ns.substring(with: m.range(at: 1)),
                    src: ns.substring(with: m.range(at: 2)),
                    offset: line.offset + m.range.location,
                    length: m.range.length, line: i + 1))
            }
        }
        return out
    }

    /// Offset map between canonical markdown and the editor's
    /// display text, where each image syntax collapses to one
    /// attachment character (#620). Pure math so highlights, jumps,
    /// footnotes, and selection stay in canonical coordinates in
    /// the pane while the view works in display coordinates.
    public struct ImageLayout: Equatable, Sendable {
        public var images: [ImageRef]
        public init(images: [ImageRef]) { self.images = images }
        public init(markdown: String) { self.init(images: parseImages(markdown)) }

        /// Display position of each image's attachment character.
        public func displayOffset(ofImage index: Int) -> Int {
            let image = images[index]
            var shift = 0
            for prior in images[..<index] { shift += prior.length - 1 }
            return image.offset - shift
        }

        public func canonicalToDisplay(_ offset: Int) -> Int {
            var shift = 0
            for image in images {
                if offset <= image.offset { break }
                if offset >= image.offset + image.length {
                    shift += image.length - 1
                } else {
                    // Inside the syntax: clamp to the attachment start.
                    return image.offset - shift
                }
            }
            return offset - shift
        }

        public func displayToCanonical(_ offset: Int) -> Int {
            var shift = 0
            for (index, image) in images.enumerated() {
                let start = displayOffset(ofImage: index)
                if offset <= start { break }
                if offset >= start + 1 { shift += image.length - 1 }
            }
            return offset + shift
        }

        public func canonicalRangeToDisplay(_ range: NSRange) -> NSRange {
            let start = canonicalToDisplay(range.location)
            let end = canonicalToDisplay(range.location + range.length)
            return NSRange(location: start, length: max(0, end - start))
        }

        public func displayRangeToCanonical(_ range: NSRange) -> NSRange {
            let start = displayToCanonical(range.location)
            let end = displayToCanonical(range.location + range.length)
            return NSRange(location: start, length: max(0, end - start))
        }
    }

    /// Absolute http(s)/data sources pass through; a relative source
    /// resolves against the server origin (scheme + host + port).
    public static func resolveImageURL(_ src: String, serverBase: URL?) -> URL? {
        let trimmed = src.trimmingCharacters(in: .whitespaces)
        if let url = URL(string: trimmed), url.scheme != nil { return url }
        guard let base = serverBase,
              var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else { return URL(string: trimmed) }
        parts.path = trimmed.hasPrefix("/") ? trimmed : "/" + trimmed
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }

    public static func wordCount(_ markdown: String) -> Int {
        let cleaned = markdown.replacingOccurrences(
            of: "[#>*_`-]", with: " ", options: .regularExpression)
        return cleaned.split(whereSeparator: { $0.isWhitespace }).count
    }

    // MARK: Footnotes

    public struct FootnoteRef: Equatable, Sendable {
        public var label: String
        public var offset: Int
        public var line: Int
        public var number: Int
    }

    public struct FootnoteDefinition: Equatable, Sendable {
        public var label: String
        public var text: String
        public var offset: Int
        public var textOffset: Int
        public var endOffset: Int
        public var line: Int
        public var number: Int
        public var orphan: Bool
        public var duplicate: Bool
    }

    public struct Footnotes: Equatable, Sendable {
        public var refs: [FootnoteRef]
        public var definitions: [FootnoteDefinition]
        public var missing: [(label: String, number: Int, offset: Int)]

        public static func == (a: Footnotes, b: Footnotes) -> Bool {
            a.refs == b.refs && a.definitions == b.definitions
                && a.missing.count == b.missing.count
                && zip(a.missing, b.missing).allSatisfy {
                    $0.label == $1.label && $0.number == $1.number && $0.offset == $1.offset
                }
        }
    }

    public static func parseFootnotes(_ markdown: String) -> Footnotes {
        let allLines = lines(markdown)
        let defRE = regex(#"^[ \t]{0,3}\[\^([^\]\s]+)\]:[ \t]?"#)
        // Web uses a lookbehind for "not backslash-escaped";
        // ICU rejects that lookbehind spelling, so capture the
        // optional backslash and skip escaped matches below.
        let refRE = regex(#"(\\?)\[\^([^\]\s]+)\](?!:)"#)
        let fenceRE = regex(#"^\s*(```|~~~)"#)
        let codeSpan = regex(#"`[^`\n]*`"#)
        var refs: [FootnoteRef] = []
        var definitions: [FootnoteDefinition] = []
        var seenDefLabels = Set<String>()
        var inFence = false
        var i = 0
        while i < allLines.count {
            let raw = allLines[i].text
            let ns = raw as NSString
            let range = NSRange(location: 0, length: ns.length)
            if fenceRE.firstMatch(in: raw, range: range) != nil {
                inFence.toggle()
                i += 1
                continue
            }
            if inFence { i += 1; continue }
            if let def = defRE.firstMatch(in: raw, range: range) {
                var parts = [ns.substring(from: def.range.length)]
                var end = i
                while end + 1 < allLines.count {
                    let next = allLines[end + 1].text
                    if next.hasPrefix("    ") || next.hasPrefix("\t") {
                        parts.append(String(next.dropFirst(next.hasPrefix("\t") ? 1 : 4)))
                        end += 1
                    } else if next.trimmingCharacters(in: .whitespaces).isEmpty,
                              end + 2 < allLines.count,
                              allLines[end + 2].text.hasPrefix("    ")
                                || allLines[end + 2].text.hasPrefix("\t") {
                        parts.append("")
                        end += 1
                    } else { break }
                }
                let label = ns.substring(with: def.range(at: 1))
                definitions.append(FootnoteDefinition(
                    label: label,
                    text: parts.joined(separator: "\n")
                        .trimmingCharacters(in: .whitespacesAndNewlines),
                    offset: allLines[i].offset,
                    textOffset: allLines[i].offset + def.range.length,
                    endOffset: allLines[end].offset + (allLines[end].text as NSString).length,
                    line: i + 1, number: 0, orphan: false,
                    duplicate: seenDefLabels.contains(label)))
                seenDefLabels.insert(label)
                i = end + 1
                continue
            }
            // References, skipping inline code spans (blanked, offsets kept).
            var scrubbed = raw
            for m in codeSpan.matches(in: raw, range: range).reversed() {
                let blank = String(repeating: " ", count: m.range.length)
                scrubbed = (scrubbed as NSString)
                    .replacingCharacters(in: m.range, with: blank)
            }
            let scrubNS = scrubbed as NSString
            for m in refRE.matches(
                in: scrubbed, range: NSRange(location: 0, length: scrubNS.length)) {
                if scrubNS.substring(with: m.range(at: 1)) == "\\" { continue }
                refs.append(FootnoteRef(
                    label: scrubNS.substring(with: m.range(at: 2)),
                    offset: allLines[i].offset + m.range.location,
                    line: i + 1, number: 0))
            }
            i += 1
        }
        var numbers: [String: Int] = [:]
        func numberFor(_ label: String) -> Int {
            if let n = numbers[label] { return n }
            let n = numbers.count + 1
            numbers[label] = n
            return n
        }
        for idx in refs.indices { refs[idx].number = numberFor(refs[idx].label) }
        let referenced = Set(refs.map(\.label))
        for idx in definitions.indices {
            definitions[idx].orphan = !referenced.contains(definitions[idx].label)
            definitions[idx].number = numberFor(definitions[idx].label)
        }
        let defined = Set(definitions.map(\.label))
        var missing: [(label: String, number: Int, offset: Int)] = []
        for ref in refs where !defined.contains(ref.label)
            && !missing.contains(where: { $0.label == ref.label }) {
            missing.append((ref.label, ref.number, ref.offset))
        }
        return Footnotes(refs: refs, definitions: definitions, missing: missing)
    }

    /// Append a definition at the end; returns new text and the
    /// UTF-16 offset where its text starts (web parity).
    public static func addFootnoteDefinition(
        _ markdown: String, label: String
    ) -> (text: String, textOffset: Int) {
        let sep = markdown.isEmpty || markdown.hasSuffix("\n\n") ? ""
            : markdown.hasSuffix("\n") ? "\n" : "\n\n"
        let text = markdown + sep + "[^\(label)]: "
        return (text, (text as NSString).length)
    }

    // MARK: Marker-only reveal (#660, web d9de418)

    public enum WritingMarkerKind: Equatable, Sendable {
        case heading, quote, list, footnoteDef, rule, fence
        case bold, strike, italic, code, link, image, footnoteRef, nick
    }

    /// One decorated construct: the marker character ranges the
    /// reveal test watches, and the whole decorated extent.
    public struct WritingMarker: Equatable, Sendable {
        public var kind: WritingMarkerKind
        public var markerRanges: [NSRange]
        public var wholeRange: NSRange
        /// Rule/fence/hidden-heading: the whole line is marker.
        public var revealByLine: Bool
        public var lineRange: NSRange

        public init(kind: WritingMarkerKind, markerRanges: [NSRange],
                    wholeRange: NSRange, revealByLine: Bool = false,
                    lineRange: NSRange) {
            self.kind = kind
            self.markerRanges = markerRanges
            self.wholeRange = wholeRange
            self.revealByLine = revealByLine
            self.lineRange = lineRange
        }
    }

    private static func markerRegex(_ pattern: String) -> NSRegularExpression {
        try! NSRegularExpression(pattern: pattern)
    }

    /// Every marker construct in the text (UTF-16 offsets):
    /// line constructs first, then the web INLINE scan.
    public static func markerTokens(in text: String) -> [WritingMarker] {
        let ns = text as NSString
        var tokens: [WritingMarker] = []
        var inFence = false
        var cursor = 0
        while cursor <= ns.length {
            let nl = ns.range(of: "\n", options: [],
                              range: NSRange(location: cursor,
                                             length: ns.length - cursor))
            let lineEnd = nl.location == NSNotFound ? ns.length : nl.location
            let lineRange = NSRange(location: cursor, length: lineEnd - cursor)
            let line = ns.substring(with: lineRange)
            let lineLen = (line as NSString).length
            defer { cursor = lineEnd + 1 }
            if cursor > ns.length { break }

            // Whole-line constructs.
            if markerRegex(#"^\s*(```|~~~)"#).firstMatch(
                in: line, range: NSRange(location: 0, length: lineLen)) != nil {
                tokens.append(WritingMarker(
                    kind: .fence, markerRanges: [lineRange],
                    wholeRange: lineRange, revealByLine: true,
                    lineRange: lineRange))
                inFence.toggle()
                continue
            }
            if inFence { continue }
            if markerRegex(#"^ {0,3}(-[ \t]*){3,}$|^ {0,3}(\*[ \t]*){3,}$|^ {0,3}(_[ \t]*){3,}$"#)
                .firstMatch(in: line, range: NSRange(location: 0, length: lineLen)) != nil {
                tokens.append(WritingMarker(
                    kind: .rule, markerRanges: [lineRange],
                    wholeRange: lineRange, revealByLine: true,
                    lineRange: lineRange))
                continue
            }
            // Heading: hashes plus following spaces.
            if let m = markerRegex(#"^(#{1,6})([ \t]+)"#).firstMatch(
                in: line, range: NSRange(location: 0, length: lineLen)) {
                tokens.append(WritingMarker(
                    kind: .heading,
                    markerRanges: [NSRange(location: cursor, length: m.range.length)],
                    wholeRange: lineRange, lineRange: lineRange))
                continue
            }
            // Footnote definition: [^label]: marker.
            if let m = markerRegex(#"^\[\^([^\]\s]+)\]:[ \t]?"#).firstMatch(
                in: line, range: NSRange(location: 0, length: lineLen)) {
                tokens.append(WritingMarker(
                    kind: .footnoteDef,
                    markerRanges: [NSRange(location: cursor, length: m.range.length)],
                    wholeRange: lineRange, lineRange: lineRange))
                continue
            }
            // Quote: leading > plus one space.
            if let m = markerRegex(#"^(\s*>[ \t]?)"#).firstMatch(
                in: line, range: NSRange(location: 0, length: lineLen)) {
                tokens.append(WritingMarker(
                    kind: .quote,
                    markerRanges: [NSRange(location: cursor, length: m.range.length)],
                    wholeRange: lineRange, lineRange: lineRange))
                continue
            }
            // List: indent excluded; dash/number plus checkbox.
            if let m = markerRegex(#"^(\s*)([-*+]|[0-9]{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?"#)
                .firstMatch(in: line, range: NSRange(location: 0, length: lineLen)) {
                let indent = m.range(at: 1).length
                tokens.append(WritingMarker(
                    kind: .list,
                    markerRanges: [NSRange(location: cursor + indent,
                                           length: m.range.length - indent)],
                    wholeRange: lineRange, lineRange: lineRange))
                continue
            }
            tokens += inlineTokens(in: line, lineRange: lineRange)
            if lineEnd >= ns.length { break }
        }
        return tokens
    }

    /// The web INLINE scan over one line's text.
    private static func inlineTokens(in line: String,
                                     lineRange: NSRange) -> [WritingMarker] {
        let base = lineRange.location
        let pattern = #"!\[([^\]]*)\]\((?:<([^>]+)>|([^\)\s]+))(?:\s+"[^"]*")?\)|(`[^`]+`)|\[\^([^\]\s]+)\](?![ \t]*:)|(\[[^\]]*\]\([^)]*\))|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\n]+\*|_[^_\n]+_)|(\~\~[^~]+\~\~)|(:?\b[nwipa][0-9]{6}\b)"#
        let re = markerRegex(pattern)
        let lineLen = (line as NSString).length
        var tokens: [WritingMarker] = []
        for m in re.matches(in: line, range: NSRange(location: 0, length: lineLen)) {
            let whole = NSRange(location: base + m.range.location,
                                length: m.range.length)
            func twoEnds(_ kind: WritingMarkerKind, _ width: Int) -> WritingMarker {
                WritingMarker(
                    kind: kind,
                    markerRanges: [
                        NSRange(location: whole.location, length: width),
                        NSRange(location: whole.location + whole.length - width,
                                length: width),
                    ],
                    wholeRange: whole, lineRange: lineRange)
            }
            if m.range(at: 1).location != NSNotFound || m.range(at: 3).location != NSNotFound {
                // Image (alt or src group present): any character.
                tokens.append(WritingMarker(
                    kind: .image, markerRanges: [whole], wholeRange: whole,
                    lineRange: lineRange))
            } else if m.range(at: 4).location != NSNotFound {
                tokens.append(twoEnds(.code, 1))
            } else if m.range(at: 5).location != NSNotFound {
                tokens.append(WritingMarker(
                    kind: .footnoteRef, markerRanges: [whole], wholeRange: whole,
                    lineRange: lineRange))
            } else if m.range(at: 6).location != NSNotFound {
                // Link: reveal on the opening bracket or the
                // ](url) tail.
                let full = m.range(at: 6)
                let openBracket = NSRange(location: base + full.location, length: 1)
                let tailStart = base + full.location + full.length
                // Find "](" tail relative to whole text.
                let text = (line as NSString).substring(with: full)
                let close = (text as NSString).range(of: "](")
                let tail = close.location == NSNotFound
                    ? NSRange(location: tailStart, length: 0)
                    : NSRange(location: base + full.location + close.location,
                              length: full.length - close.location)
                tokens.append(WritingMarker(
                    kind: .link, markerRanges: [openBracket, tail],
                    wholeRange: whole, lineRange: lineRange))
            } else if m.range(at: 7).location != NSNotFound {
                tokens.append(twoEnds(.bold, 2))
            } else if m.range(at: 8).location != NSNotFound {
                tokens.append(twoEnds(.italic, 1))
            } else if m.range(at: 9).location != NSNotFound {
                tokens.append(twoEnds(.strike, 2))
            } else if m.range(at: 10).location != NSNotFound {
                tokens.append(WritingMarker(
                    kind: .nick, markerRanges: [whole], wholeRange: whole,
                    lineRange: lineRange))
            }
        }
        return tokens
    }

    /// Web onMarker: a caret reveals when it sits before one of
    /// the marker characters (at `to` is the decorated text's
    /// start and keeps the preview); a selection reveals when it
    /// covers any marker character. Whole-line constructs use
    /// the line test; hide-headers headings reveal by line.
    public static func onMarker(_ range: NSRange, selection: NSRange,
                                focused: Bool) -> Bool {
        guard focused else { return false }
        if selection.length == 0 {
            return selection.location >= range.location
                && selection.location < range.location + range.length
        }
        return selection.location < range.location + range.length
            && selection.location + selection.length > range.location
    }

    public static func revealedMarkers(
        in text: String, selection: NSRange, focused: Bool,
        hideHeaders: Bool = false
    ) -> [WritingMarker] {
        markerTokens(in: text).filter { token in
            if token.revealByLine {
                return onMarker(token.lineRange, selection: selection,
                                focused: focused)
            }
            if token.kind == .heading && hideHeaders {
                return onMarker(token.lineRange, selection: selection,
                                focused: focused)
            }
            return token.markerRanges.contains {
                onMarker($0, selection: selection, focused: focused)
            }
        }
    }

    // MARK: Bullet list toggle (#646, web toggleBulletList)

    public enum BulletListState: Equatable, Sendable {
        case bulleted, plain, mixed
    }

    private static let bulletMarker = try! NSRegularExpression(
        pattern: #"^(\s*)[-*+]\s+"#)

    /// Line spans the selection touches (UTF-16 offsets). A
    /// selection ending exactly at a line start does not touch
    /// that line, unless the selection is empty.
    private static func bulletLines(
        _ ns: NSString, from: Int, to: Int
    ) -> [(start: Int, end: Int, text: String)] {
        let length = ns.length
        let start: Int
        if from <= 0 {
            start = 0
        } else {
            let back = ns.range(of: "\n", options: .backwards,
                                range: NSRange(location: 0,
                                               length: min(from, length)))
            start = back.location == NSNotFound ? 0 : back.location + 1
        }
        var end: Int
        let nl = ns.range(of: "\n",
                          range: NSRange(location: min(to, length),
                                         length: max(0, length - to)))
        end = nl.location == NSNotFound ? length : nl.location
        if to > from && to == start { end = to }
        var lines: [(Int, Int, String)] = []
        var at = start
        while at <= end {
            let next = ns.range(of: "\n",
                                range: NSRange(location: at,
                                               length: max(0, length - at)))
            var lineEnd = next.location == NSNotFound ? length : next.location
            if lineEnd > end { lineEnd = end }
            if !(to > from && at == to) {
                lines.append((at, lineEnd,
                              ns.substring(with: NSRange(location: at,
                                                         length: lineEnd - at))))
            }
            if lineEnd >= end { break }
            at = lineEnd + 1
        }
        return lines
    }

    public static func bulletListState(
        _ text: String, selection: NSRange
    ) -> BulletListState {
        let ns = text as NSString
        let lines = bulletLines(ns, from: selection.location,
                                to: selection.location + selection.length)
            .filter { !$0.text.trimmingCharacters(in: .whitespaces).isEmpty }
        guard !lines.isEmpty else { return .plain }
        let marked = lines.filter {
            bulletMarker.firstMatch(in: $0.text,
                                    range: NSRange(location: 0,
                                                   length: ($0.text as NSString).length)) != nil
        }.count
        if marked == lines.count { return .bulleted }
        return marked > 0 ? .mixed : .plain
    }

    /// Toggle "- " markers over every non-blank line the
    /// selection touches: all-marked unmakes, mixed makes
    /// first. The selection maps through the marker edits so
    /// the same words stay selected.
    public static func toggleBulletList(
        _ text: String, selection: NSRange
    ) -> (text: String, selection: NSRange, bulleted: Bool) {
        let ns = text as NSString
        let from = selection.location
        let to = selection.location + selection.length
        let lines = bulletLines(ns, from: from, to: to)
        let unmake = bulletListState(text, selection: selection) == .bulleted
        var edits: [(at: Int, delta: Int)] = []
        var out = ""
        var cursor = 0
        for line in lines {
            out += ns.substring(with: NSRange(location: cursor,
                                              length: line.start - cursor))
            let lineNS = line.text as NSString
            let match = bulletMarker.firstMatch(
                in: line.text, range: NSRange(location: 0, length: lineNS.length))
            if line.text.trimmingCharacters(in: .whitespaces).isEmpty {
                out += line.text
            } else if unmake, let match {
                let marker = lineNS.substring(with: match.range)
                let indent = lineNS.substring(with: match.range(at: 1))
                out += indent + lineNS.substring(
                    from: (marker as NSString).length)
                edits.append((line.start + (indent as NSString).length,
                              -((marker as NSString).length
                                - (indent as NSString).length)))
            } else if match != nil {
                out += line.text
            } else {
                let indentMatch = try! NSRegularExpression(pattern: #"^\s*"#)
                    .firstMatch(in: line.text,
                                range: NSRange(location: 0, length: lineNS.length))
                let indentLen = indentMatch?.range.length ?? 0
                out += lineNS.substring(with: NSRange(location: 0, length: indentLen))
                out += "- "
                out += lineNS.substring(from: indentLen)
                edits.append((line.start + indentLen, 2))
            }
            cursor = line.end
        }
        out += ns.substring(from: cursor)
        func map(_ pos: Int) -> Int {
            pos + edits.filter { $0.at < pos || ($0.at == pos && $0.delta > 0) }
                .reduce(0) { $0 + $1.delta }
        }
        let anchor = max(0, map(from))
        let head = max(anchor, map(to))
        return (out, NSRange(location: anchor, length: head - anchor), !unmake)
    }

    /// Insert a footnote at a UTF-16 offset; label is one past
    /// the largest numeric label in use (existing labels stable).
    public static func insertFootnote(
        _ markdown: String, at offset: Int
    ) -> (text: String, label: String, refOffset: Int, textOffset: Int) {
        let parsed = parseFootnotes(markdown)
        let used = Set(parsed.refs.map(\.label) + parsed.definitions.map(\.label))
        var n = 1
        for label in used {
            if let num = Int(label), num >= n { n = num + 1 }
        }
        while used.contains(String(n)) { n += 1 }
        let label = String(n)
        let ns = markdown as NSString
        let clamped = max(0, min(offset, ns.length))
        let withRef = ns.replacingCharacters(
            in: NSRange(location: clamped, length: 0), with: "[^\(label)]")
        let added = addFootnoteDefinition(withRef, label: label)
        return (added.text, label, clamped, added.textOffset)
    }

    // MARK: Disliked phrases + repeated words

    public static let defaultDislikedPhrases = [
        "quite", "quiet", "quietly", "seems", "on the one hand", "hone",
        "pivot", "proactive", "icon", "iconic", "issues", "awesome",
        "aura", "arguably", "reach out", "went viral",
        "take it to the next level", "the fact that",
    ]

    /// Trim, collapse whitespace, drop empties and
    /// case-insensitive duplicates, cap at 200 (web/server rule).
    public static func normalizeDislikedPhrases(_ input: [String]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for item in input {
            var phrase = item.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            if phrase.count > 100 { phrase = String(phrase.prefix(100)) }
            if phrase.isEmpty || seen.contains(phrase.lowercased()) { continue }
            seen.insert(phrase.lowercased())
            out.append(phrase)
            if out.count >= 200 { break }
        }
        return out
    }

    public struct TextMatch: Equatable, Sendable {
        public var from: Int
        public var to: Int
        public var phrase: String
    }

    /// Case-insensitive word-boundary matches; longest phrase
    /// wins overlaps (web findDislikedPhrases).
    public static func findDislikedPhrases(_ text: String, phrases: [String]) -> [TextMatch] {
        let list = normalizeDislikedPhrases(phrases)
            .sorted { $0.count > $1.count }
        let ns = text as NSString
        let full = NSRange(location: 0, length: ns.length)
        var matches: [TextMatch] = []
        for phrase in list {
            let pattern = phrase.split(separator: " ")
                .map { NSRegularExpression.escapedPattern(for: String($0)) }
                .joined(separator: "\\s+")
            let re = try! NSRegularExpression(
                pattern: "(?<![A-Za-z0-9])\(pattern)(?![A-Za-z0-9])",
                options: [.caseInsensitive])
            for m in re.matches(in: text, range: full) {
                let from = m.range.location
                let to = from + m.range.length
                if !matches.contains(where: { from < $0.to && to > $0.from }) {
                    matches.append(TextMatch(from: from, to: to, phrase: phrase))
                }
            }
        }
        return matches.sorted { $0.from < $1.from }
    }

    private static let commonWords: Set<String> = Set((
        "about above across actually after again against along already also although " +
        "always among another anyone anything around because become becomes before " +
        "being below between beyond both cannot change changed changes children company " +
        "computer computers consider country could course different does doing done " +
        "down during each either enough even every example except family first from " +
        "further general getting given goes going gone good government great having " +
        "here history however important into itself just kept kind know known later " +
        "least leave less like likely little long made make many matter might more " +
        "most much must national never next often once only other others ought over " +
        "part people perhaps place rather really right same second seems should " +
        "since small social software some something still such sure system take taken " +
        "than that their them then there these they thing things think third this " +
        "those though three through thus together too toward towards under until " +
        "upon used using very want wanted wants way ways well were what when where " +
        "which while whole whose will with within without word words work working " +
        "world would writing written year years young your yours"
    ).split(separator: " ").map(String.init))

    public struct RepeatedWord: Equatable, Sendable {
        public var from: Int
        public var to: Int
        public var word: String
        public var count: Int
    }

    /// Distinctive words (7+ letters, not common, seen
    /// lowercase at least once) used more than once — web
    /// findRepeatedWords, deliberately insensitive.
    public static func findRepeatedWords(_ text: String) -> [RepeatedWord] {
        let re = regex(#"[A-Za-z][A-Za-z'’\-]*[A-Za-z]|[A-Za-z]"#)
        let ns = text as NSString
        var counts: [String: Int] = [:]
        var seenLowercase = Set<String>()
        var occurrences: [(from: Int, to: Int, word: String)] = []
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            var raw = ns.substring(with: m.range)
            if raw.lowercased().hasSuffix("'s") || raw.lowercased().hasSuffix("’s") {
                raw = String(raw.dropLast(2))
            }
            let word = raw.lowercased()
            if word.count < 7 || commonWords.contains(word) { continue }
            if raw == word { seenLowercase.insert(word) }
            counts[word, default: 0] += 1
            occurrences.append((m.range.location, m.range.location + (raw as NSString).length, word))
        }
        return occurrences
            .filter { (counts[$0.word] ?? 0) > 1 && seenLowercase.contains($0.word) }
            .map { RepeatedWord(from: $0.from, to: $0.to, word: $0.word, count: counts[$0.word]!) }
    }
}
