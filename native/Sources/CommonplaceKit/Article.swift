import Foundation

// MARK: - Read later articles (web /articles, /article/:id)
//
// Ports of site/Database.ts Article types, site/articleHighlights.ts,
// site/articleSelection.ts, site/articleText.ts,
// site/articlesBookmarkletSection.ts and site/articleBookmarklet.ts.
// The server model is server/src/resources/article/article.model.ts:
// the Article holds extracted markdown and reading state, queue state
// is derived server-side from the Work's "Read Later" /
// "Read Later: Archive" piles, and highlights anchor to real Notes.

/// One saved highlight: an anchor to the Note it created.
public struct ArticleHighlight: Codable, Sendable, Equatable, Identifiable {
    public var _id: String?
    /// An id, or a populated `{ _id, name }` object.
    public var note: PopulatedRef?
    public var text: String
    public var prefix: String?
    public var suffix: String?
    public var createdAt: Date?

    public var id: String { _id ?? "" }
    public var noteId: String? { note?.id }

    public init(_id: String? = nil, note: PopulatedRef? = nil, text: String,
                prefix: String? = nil, suffix: String? = nil, createdAt: Date? = nil) {
        self._id = _id
        self.note = note
        self.text = text
        self.prefix = prefix
        self.suffix = suffix
        self.createdAt = createdAt
    }
}

public struct Article: Codable, Sendable, Equatable, Identifiable {
    public var _id: String?
    /// The article's Work: an id, or a populated work object.
    public var work: PopulatedRef?
    public var url: String
    public var canonicalUrl: String?
    public var title: String?
    public var byline: String?
    public var siteName: String?
    public var excerpt: String?
    /// Full text; present only on the single-article response.
    public var markdown: String?
    public var wordCount: Int?
    /// Server sends whole minutes; the web rounds again at display.
    public var readingMinutes: Double?
    public var progress: Double?
    /// Unified reading/listening position (full payload only).
    public var position: ArticlePosition?
    public var savedAt: Date?
    public var publishedAt: Date?
    public var fetchedAt: Date?
    /// ok | partial | failed
    public var fetchStatus: String?
    public var fetchError: String?
    /// Listening summary the list payload carries (full contract
    /// is GET /article/:id/tts).
    public var tts: ArticleTtsSummary?
    public var highlights: [ArticleHighlight]?
    public var createdAt: Date?
    public var updatedAt: Date?
    /// Derived server-side from the Work's piles: unread | archived | null.
    public var state: String?
    public var highlightCount: Int?
    public var workName: String?
    public var workYear: Int?
    public var workOutlet: String?
    /// Full responses only: the Work's piles, ideas and authors.
    public var workPiles: [PopulatedRef]?
    public var workIdeas: [PopulatedRef]?
    public var workAuthors: [PopulatedRef]?
    /// Save responses only: the URL was already in the queue.
    public var existed: Bool?
    public var keptExisting: Bool?
    /// Save responses only (server b2e3cc0, #615): the re-save
    /// upgraded the stored article in place. `outcome` is the
    /// server's word: created | upgraded | already-saved.
    public var upgraded: Bool?
    public var outcome: String?

    public var id: String { _id ?? url }
    public var workId: String? { work?.id }
    public var isArchived: Bool { state == "archived" }
    /// Web: state null (in neither pile) renders as not-archived.
    public var displayHighlightCount: Int { highlightCount ?? highlights?.count ?? 0 }

    public init(url: String = "") {
        self.url = url
    }
}

/// The `tts` summary on article payloads (server serializer):
/// enough for a queue row to show audio state with no extra fetch.
public struct ArticleTtsSummary: Codable, Sendable, Equatable {
    public var status: String?
    public var mock: Bool?
    public var voiceId: String?
    public var voiceName: String?
    public var voiceAge: Int?
    public var authorGender: String?
    public var authorAge: Int?
    public var ageBasis: String?
    public var introText: String?
    public var durationSeconds: Double?
    public var positionSeconds: Double?
    public var error: String?
    public var chunksReady: Int?
    public var chunksTotal: Int?

    public init(status: String? = nil, mock: Bool? = nil,
                voiceId: String? = nil, voiceName: String? = nil,
                voiceAge: Int? = nil, authorGender: String? = nil,
                authorAge: Int? = nil, ageBasis: String? = nil,
                introText: String? = nil,
                durationSeconds: Double? = nil, positionSeconds: Double? = nil,
                error: String? = nil, chunksReady: Int? = nil, chunksTotal: Int? = nil) {
        self.status = status
        self.mock = mock
        self.voiceId = voiceId
        self.voiceName = voiceName
        self.voiceAge = voiceAge
        self.authorGender = authorGender
        self.authorAge = authorAge
        self.ageBasis = ageBasis
        self.introText = introText
        self.durationSeconds = durationSeconds
        self.positionSeconds = positionSeconds
        self.error = error
        self.chunksReady = chunksReady
        self.chunksTotal = chunksTotal
    }

    public var isPreparing: Bool { status == "queued" || status == "rendering" }
}

// MARK: - Queue audio row (web articleAudioStatus.ts)

public enum ArticleAudioView: Equatable, Sendable {
    case prepare
    case preparing(label: String)
    case ready(label: String)
    case failed(label: String, error: String?)

    public var label: String {
        switch self {
        case .prepare: return "Prepare audio"
        case .preparing(let label), .ready(let label), .failed(let label, _): return label
        }
    }
}

public func audioDurationLabel(seconds: Double?) -> String? {
    guard let seconds, seconds.isFinite, seconds > 0 else { return nil }
    let minutes = max(1, Int((seconds / 60).rounded()))
    if minutes < 60 { return "\(minutes) min" }
    let hours = minutes / 60
    let rest = minutes % 60
    return rest != 0 ? "\(hours) hr \(rest) min" : "\(hours) hr"
}

public func articleAudioView(_ tts: ArticleTtsSummary?) -> ArticleAudioView {
    switch tts?.status {
    case "queued", "rendering":
        // Still preparing until fully ready, even though early
        // chunks are playable in the reader.
        let base = tts?.mock == true ? "Preparing mock audio…" : "Preparing audio…"
        if let total = tts?.chunksTotal, total > 1 {
            return .preparing(label: "\(base) \(tts?.chunksReady ?? 0)/\(total)")
        }
        return .preparing(label: base)
    case "ready":
        let base = tts?.mock == true ? "Mock audio ready" : "Audio ready"
        if let duration = audioDurationLabel(seconds: tts?.durationSeconds) {
            return .ready(label: "\(base) · \(duration)")
        }
        return .ready(label: base)
    case "failed":
        return .failed(label: "Retry audio", error: tts?.error)
    default:
        return .prepare
    }
}

/// "Read article" label states (web ReadArticleLink): a
/// failed-fetch shell or a wordless article still links — the
/// reader is where the text gets pasted or refetched — but
/// says so; partial text is named; anything else is plain.
public func readArticleLabel(fetchStatus: String?, wordCount: Int?) -> String {
    if fetchStatus == "failed" || (wordCount ?? 0) == 0 {
        return "Read article (no text yet)"
    }
    if fetchStatus == "partial" { return "Read article (partial text)" }
    return "Read article"
}

/// Unread articles whose audio is ready, in queue order: the
/// Reader listen playlist. List-payload summaries can be replaced
/// by fresher polled summaries through `audioOverrides`.
public func listenPlaylistArticles(
    _ articles: [Article],
    audioOverrides: [String: ArticleTtsSummary] = [:]
) -> [Article] {
    var seen: Set<String> = []
    return articles.compactMap { article in
        guard let id = article._id, !id.isEmpty, !seen.contains(id) else { return nil }
        guard article.fetchStatus != "failed", article.state != "archived" else { return nil }
        let summary = audioOverrides[id] ?? article.tts
        guard summary?.status == "ready" else { return nil }
        seen.insert(id)
        var copy = article
        copy.tts = summary
        return copy
    }
}

public func listenPlaylistDurationSeconds(_ articles: [Article]) -> Double {
    articles.reduce(0) { $0 + max(0, $1.tts?.durationSeconds ?? 0) }
}

/// Unified reading/listening position: one canonical spot in the
/// body plain text, stamped by whichever activity happened last.
public struct ArticlePosition: Codable, Sendable, Equatable {
    public var charOffset: Int
    public var anchorText: String?
    public var source: String
    public var updatedAt: Date
    public var progress: Double?
    public var positionSeconds: Double?
    public var derived: Bool?

    public init(
        charOffset: Int,
        anchorText: String? = nil,
        source: String,
        updatedAt: Date,
        progress: Double? = nil,
        positionSeconds: Double? = nil,
        derived: Bool? = nil
    ) {
        self.charOffset = charOffset
        self.anchorText = anchorText
        self.source = source
        self.updatedAt = updatedAt
        self.progress = progress
        self.positionSeconds = positionSeconds
        self.derived = derived
    }

    public var updatedAtMilliseconds: Int64 {
        Int64((updatedAt.timeIntervalSince1970 * 1_000).rounded())
    }
}

/// Pure anchor helpers mirroring site/articlePosition.ts.
public enum ArticlePositionSync {
    /// One reading spot captured while the article body is on
    /// screen. Reports use this captured value and stamp, never
    /// a later live scroll value.
    public struct PositionSnapshot: Equatable, Sendable {
        public var anchorText: String
        public var progress: Double
        public var capturedAt: Date
        /// This device's exact scroll offset in points (#647),
        /// local only: relaunch lands on the same spot, not
        /// merely the same fraction. Never sent to the server.
        public var scrollY: Double?

        public init(anchorText: String, progress: Double, capturedAt: Date,
                    scrollY: Double? = nil) {
            self.anchorText = anchorText
            self.progress = progress
            self.capturedAt = capturedAt
            self.scrollY = scrollY.map { max(0, $0) }
        }
    }

    public struct PositionReport: Equatable, Sendable {
        public var anchorText: String
        public var progress: Double
        public var updatedAt: Date
        /// Exact local scroll offset (#647); stays on device.
        public var scrollY: Double?

        public init(anchorText: String, progress: Double, updatedAt: Date,
                    scrollY: Double? = nil) {
            self.anchorText = anchorText
            self.progress = progress
            self.updatedAt = updatedAt
            self.scrollY = scrollY.map { max(0, $0) }
        }
    }

    public static func snapshotToReport(
        _ snapshot: PositionSnapshot?
    ) -> PositionReport? {
        guard let snapshot, snapshot.progress.isFinite else { return nil }
        return PositionReport(
            anchorText: snapshot.anchorText,
            progress: min(1, max(0, snapshot.progress)),
            updatedAt: snapshot.capturedAt,
            scrollY: snapshot.scrollY)
    }

    public static func progressPercent(_ progress: Double) -> Int {
        guard progress.isFinite else { return 0 }
        return Int((min(1, max(0, progress)) * 100).rounded(.down))
    }

    public static func headerScrolledOff(
        isIntersecting: Bool, headerTop: Double
    ) -> Bool {
        !isIntersecting && headerTop < 0
    }
    public static func findAnchorOffset(
        in text: String, anchorText: String?, hintProgress: Double? = nil
    ) -> Int? {
        guard let anchorText else { return nil }
        let snippet = String(normalizedWhitespace(anchorText).prefix(120))
        guard !snippet.isEmpty, !text.isEmpty else { return nil }
        let normalized = normalizedWithMap(text)
        let hint = hintProgress.map {
            Int((min(1, max(0, $0)) * Double(text.count)).rounded())
        }
        var searchRange = normalized.text.startIndex..<normalized.text.endIndex
        var best: Int?
        var bestDistance = Int.max
        while let range = normalized.text.range(of: snippet, range: searchRange) {
            let normalizedIndex = normalized.text.distance(
                from: normalized.text.startIndex, to: range.lowerBound)
            let offset = normalizedIndex < normalized.map.count
                ? normalized.map[normalizedIndex] : normalizedIndex
            guard let hint else { return offset }
            let distance = abs(offset - hint)
            if distance < bestDistance {
                bestDistance = distance
                best = offset
            }
            guard range.upperBound < normalized.text.endIndex else { break }
            searchRange = range.upperBound..<normalized.text.endIndex
        }
        return best
    }

    public static func fraction(
        in text: String, anchorText: String?, fallbackProgress: Double
    ) -> Double {
        let fallback = min(1, max(0, fallbackProgress))
        guard !text.isEmpty,
              let offset = findAnchorOffset(
                in: text, anchorText: anchorText, hintProgress: fallback)
        else { return fallback }
        return min(1, max(0, Double(offset) / Double(text.count)))
    }

    /// Paragraph containing the scroll fraction, normalized and
    /// capped like the web's top-block anchor.
    public static func topAnchorText(in text: String, progress: Double) -> String {
        guard !text.isEmpty else { return "" }
        let target = min(text.count - 1, max(0, Int(
            (min(1, max(0, progress)) * Double(text.count)).rounded())))
        var start = 0
        var chosen = ""
        for paragraph in text.components(separatedBy: "\n\n") {
            let end = start + paragraph.count
            if target <= end {
                chosen = paragraph
                break
            }
            start = end + 2
            chosen = paragraph
        }
        return String(normalizedWhitespace(chosen).prefix(160))
    }

    public static func anchorText(in text: String, at charOffset: Int) -> String {
        guard !text.isEmpty else { return "" }
        let chars = Array(text)
        let start = min(max(charOffset, 0), chars.count)
        return String(normalizedWhitespace(String(chars[start...])).prefix(120))
    }

    private static func normalizedWhitespace(_ text: String) -> String {
        text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    private static func normalizedWithMap(_ text: String) -> (text: String, map: [Int]) {
        var normalized = ""
        var map: [Int] = []
        var pendingSpaceAt: Int?
        for (index, character) in text.enumerated() {
            if character.isWhitespace {
                if !normalized.isEmpty, pendingSpaceAt == nil {
                    pendingSpaceAt = index
                }
                continue
            }
            if let pendingSpaceAt {
                normalized.append(" ")
                map.append(pendingSpaceAt)
            }
            pendingSpaceAt = nil
            normalized.append(character)
            map.append(index)
        }
        return (normalized, map)
    }
}

/// Reading-progress restore choice. A pending same-device write
/// recorded after the server payload was updated is newer than
/// that payload and wins (the caller then pushes it to the
/// server). Otherwise the server value is authoritative. The
/// local fallback also rescues a payload with no progress.
public enum ReaderProgressRecovery {
    public static func restoreProgress(
        serverProgress: Double?,
        localProgress: Double?,
        localSavedAt: Date?,
        articleUpdatedAt: Date?
    ) -> Double {
        let server = min(1, max(0, serverProgress ?? 0))
        guard let localProgress else { return server }
        let local = min(1, max(0, localProgress))
        if let localSavedAt, let articleUpdatedAt {
            return localSavedAt > articleUpdatedAt ? local : server
        }
        return server > 0.01 ? server : local
    }

    public static func fraction(
        scrollOffset: Double, contentHeight: Double, viewportHeight: Double
    ) -> Double {
        let span = contentHeight - viewportHeight
        guard span > 0 else { return 0 }
        return min(1, max(0, -scrollOffset / span))
    }

    /// Exact-spot restore (#647, web articlePosition): this
    /// device's saved scroll offset wins when the local copy
    /// is the same activity as the server's (stamp >= the
    /// server's) — an older copy means another device read
    /// since and the offset would be stale. Returns the body
    /// fraction to scroll to, or nil to use the anchor path.
    public static func exactRestoreFraction(
        scrollY: Double?, localSavedAt: Date?, serverStamp: Date?,
        contentHeight: Double, viewportHeight: Double
    ) -> Double? {
        guard let scrollY, scrollY.isFinite else { return nil }
        if let localSavedAt, let serverStamp, localSavedAt < serverStamp {
            return nil
        }
        return fraction(scrollOffset: -scrollY,
                        contentHeight: contentHeight,
                        viewportHeight: viewportHeight)
    }
}

/// Highlight creation answers `{ highlight, existed }` in the envelope.
public struct ArticleHighlightResult: Codable, Sendable {
    public var highlight: ArticleHighlight?
    public var existed: Bool?
}

/// Highlight deletion answers `{ deleted, highlightId, note, noteDeleted }`.
public struct ArticleHighlightDeleteResult: Codable, Sendable {
    public var deleted: Bool?
    public var highlightId: String?
    public var note: PopulatedRef?
    public var noteDeleted: Bool?
}

/// Scoped bookmarklet save token status. Plaintext (`token`) comes
/// back only on create/rotate; status never includes it.
public struct ArticleSaveTokenStatus: Codable, Sendable, Equatable {
    public var exists: Bool?
    public var label: String?
    public var createdAt: Date?
    public var lastUsedAt: Date?
    public var token: String?

    public init(exists: Bool? = nil, label: String? = nil, createdAt: Date? = nil,
                lastUsedAt: Date? = nil, token: String? = nil) {
        self.exists = exists
        self.label = label
        self.createdAt = createdAt
        self.lastUsedAt = lastUsedAt
        self.token = token
    }
}

/// The public bookmarklet save endpoint answers bare `{ ok, … }`
/// JSON (no `{ data }` envelope), which the share extension reads.
public struct ArticlePublicSaveResult: Codable, Sendable {
    public var ok: Bool?
    public var title: String?
    public var state: String?
    public var existed: Bool?
    public var keptExisting: Bool?
    public var articleId: String?
    public var readerPath: String?
    public var message: String?
}

// MARK: - Queue row text (web Articles.tsx savedDate / metaLine)

/// The web's `toLocaleDateString({year, short month, day})` form.
public func articleDateString(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "MMM d, yyyy"
    return formatter.string(from: date)
}

public func articleSavedDateString(_ article: Article) -> String {
    guard let raw = article.savedAt ?? article.createdAt else { return "" }
    return articleDateString(raw)
}

/// Save feedback wording (#615, web Articles.tsx): an upgrade
/// is not "already saved". Returns the message and whether it
/// is an error (the fetch-failed case keeps its own wording).
public func articleSaveFeedback(_ article: Article) -> (message: String, isError: Bool) {
    if article.fetchStatus == "failed" {
        return ("Saved, but fetching the article failed. Open it to paste the text.", true)
    }
    if article.outcome == "upgraded" || article.upgraded == true {
        return ("Upgraded the existing article.", false)
    }
    if article.existed == true {
        return ("Already in your queue.", false)
    }
    return ("Saved to read later.", false)
}

/// Author records with a displayable name, in citation order
/// (#599): these link to /auth/:id in the reader; when this is
/// empty the raw byline renders as plain text instead.
public func articleAuthorRecords(_ article: Article) -> [PopulatedRef] {
    (article.workAuthors ?? []).filter { !($0.name ?? "").isEmpty }
}

/// Markdown for the tappable byline: "[Name](commonplace://auth/id)".
public func articleAuthorLinksMarkdown(_ records: [PopulatedRef]) -> String {
    records.map { record in
        let name = (record.name ?? "")
            .replacingOccurrences(of: "[", with: "")
            .replacingOccurrences(of: "]", with: "")
        return "[\(name)](commonplace://auth/\(record.id))"
    }.joined(separator: ", ")
}

/// Author-record names win over the raw extracted byline,
/// same as the web meta line and the reader header; the raw
/// byline is only a fallback when no author is attached.
public func articleAuthorLine(_ article: Article) -> String? {
    let names = (article.workAuthors ?? [])
        .compactMap { $0.name }
        .filter { !$0.isEmpty }
    if !names.isEmpty { return names.joined(separator: ", ") }
    if let byline = article.byline, !byline.isEmpty { return byline }
    return nil
}

/// `authors · outlet · N min · saved … · published … · K highlights · archived`
public func articleMetaLine(_ article: Article) -> String {
    var parts: [String] = []
    if let authors = articleAuthorLine(article) { parts.append(authors) }
    let outlet = article.workOutlet ?? article.siteName
    if let outlet, !outlet.isEmpty { parts.append(outlet) }
    if let minutes = article.readingMinutes, minutes != 0 {
        parts.append("\(max(1, Int(minutes.rounded()))) min")
    }
    let date = articleSavedDateString(article)
    if !date.isEmpty { parts.append("saved \(date)") }
    if let publishedAt = article.publishedAt {
        parts.append("published \(articleDateString(publishedAt))")
    } else if let year = article.workYear {
        parts.append("published \(year)")
    }
    let highlights = article.displayHighlightCount
    if highlights != 0 {
        parts.append("\(highlights) highlight\(highlights == 1 ? "" : "s")")
    }
    if article.state == "archived" { parts.append("archived") }
    if article.tts?.status == "ready", let voice = article.tts?.voiceName, !voice.isEmpty {
        parts.append("voice \(voice)")
    }
    return parts.joined(separator: " · ")
}

/// The condensed queue line for the narrow app list: the same
/// facts as the web row minus the saved and published dates, so
/// a phone row stays to one or two short lines.
public func articleQueueMetaLine(_ article: Article) -> String {
    var parts: [String] = []
    if let authors = articleAuthorLine(article) { parts.append(authors) }
    let outlet = article.workOutlet ?? article.siteName
    if let outlet, !outlet.isEmpty { parts.append(outlet) }
    if let minutes = article.readingMinutes, minutes != 0 {
        parts.append("\(max(1, Int(minutes.rounded()))) min")
    }
    let highlights = article.displayHighlightCount
    if highlights != 0 {
        parts.append("\(highlights) highlight\(highlights == 1 ? "" : "s")")
    }
    if article.state == "archived" { parts.append("archived") }
    if article.tts?.status == "ready", let voice = article.tts?.voiceName, !voice.isEmpty {
        parts.append("voice \(voice)")
    }
    return parts.joined(separator: " · ")
}

// MARK: - Highlight anchoring (web articleHighlights.ts)
//
// Character-offset ranges in the rendered plain text. Matching is
// whitespace-insensitive and folds curly quotes and dashes, because
// saved text may have passed through markdown rendering.

public struct HighlightAnchor: Equatable, Sendable {
    public var text: String
    public var prefix: String?
    public var suffix: String?
    /// The selection touches an existing highlight mark.
    public var overlapsMark: Bool

    public init(text: String, prefix: String? = nil, suffix: String? = nil,
                overlapsMark: Bool = false) {
        self.text = text
        self.prefix = prefix
        self.suffix = suffix
        self.overlapsMark = overlapsMark
    }
}

public struct HighlightRange: Equatable, Sendable {
    /// Character offsets into the full text (start..<end).
    public var start: Int
    public var end: Int
    public init(start: Int, end: Int) { self.start = start; self.end = end }
}

private func foldArticleChar(_ ch: Character) -> Character {
    switch ch {
    case "\u{2018}", "\u{2019}": return "'"
    case "\u{201C}", "\u{201D}": return "\""
    case "\u{2013}", "\u{2014}": return "-"
    case "\u{00A0}": return " "
    default: return ch
    }
}

private func normalizeArticleWithMap(_ input: [Character]) -> (text: [Character], map: [Int]) {
    var text: [Character] = []
    var map: [Int] = []
    var pendingSpaceAt = -1
    for (i, ch) in input.enumerated() {
        if ch.isWhitespace {
            if !text.isEmpty, pendingSpaceAt < 0 { pendingSpaceAt = i }
            continue
        }
        if pendingSpaceAt >= 0 {
            text.append(" ")
            map.append(pendingSpaceAt)
            pendingSpaceAt = -1
        }
        text.append(foldArticleChar(ch))
        map.append(i)
    }
    return (text, map)
}

private func normalizeArticle(_ input: String) -> [Character] {
    normalizeArticleWithMap(Array(input)).text
}

private func articleContextScore(full: [Character], start: Int, end: Int,
                                 prefix: [Character], suffix: [Character]) -> Int {
    var score = 0
    var i = start - 1
    var j = prefix.count - 1
    if i >= 0, full[i] == " " { i -= 1 }
    if j >= 0, prefix[j] == " " { j -= 1 }
    while i >= 0, j >= 0, full[i] == prefix[j] { score += 1; i -= 1; j -= 1 }
    i = end
    j = 0
    if i < full.count, full[i] == " " { i += 1 }
    if j < suffix.count, suffix[j] == " " { j += 1 }
    while i < full.count, j < suffix.count, full[i] == suffix[j] { score += 1; i += 1; j += 1 }
    return score
}

/// The highlight's range in `fullText`, or nil. Repeated text is
/// disambiguated by prefix/suffix context; ties take the earliest.
public func findHighlightRange(in fullText: String, anchor: HighlightAnchor) -> HighlightRange? {
    if fullText.isEmpty || anchor.text.isEmpty { return nil }
    let needle = normalizeArticle(anchor.text)
    if needle.isEmpty { return nil }
    let (full, map) = normalizeArticleWithMap(Array(fullText))
    let prefix = normalizeArticle(anchor.prefix ?? "")
    let suffix = normalizeArticle(anchor.suffix ?? "")
    var bestStart = -1
    var bestScore = -1
    var from = 0
    while from + needle.count <= full.count {
        var at = -1
        var k = from
        while k + needle.count <= full.count {
            if Array(full[k..<(k + needle.count)]) == needle { at = k; break }
            k += 1
        }
        if at < 0 { break }
        let score = articleContextScore(full: full, start: at, end: at + needle.count,
                                        prefix: prefix, suffix: suffix)
        if score > bestScore { bestScore = score; bestStart = at }
        from = at + 1
    }
    if bestStart < 0 { return nil }
    return HighlightRange(start: map[bestStart], end: map[bestStart + needle.count - 1] + 1)
}

public func findHighlightRange(in fullText: String, highlight: ArticleHighlight) -> HighlightRange? {
    findHighlightRange(in: fullText, anchor: HighlightAnchor(
        text: highlight.text, prefix: highlight.prefix, suffix: highlight.suffix))
}

/// Start character offset of the highlight, or -1 (web findHighlightIndex).
public func findHighlightIndex(in fullText: String, anchor: HighlightAnchor) -> Int {
    findHighlightRange(in: fullText, anchor: anchor)?.start ?? -1
}

// MARK: - Highlight-on-select (web articleSelection.ts + Article.tsx)

public let minHighlightChars = 2
/// Web Article.tsx CONTEXT_CHARS.
public let highlightContextChars = 80

/// How long a touch selection must sit unchanged, with every
/// finger up, before it becomes a highlight. The web settles on
/// mouseup/touchend; iOS selection handles invite a second drag
/// after the first lift, so native waits out this grace period
/// (any new touch or selection change restarts it) rather than
/// saving the first word a long press happened to land on.
public let selectionSettleDelay: TimeInterval = 2.0

/// The settle gate: no active touches, a non-empty selection,
/// and the full delay elapsed with the selection unchanged.
public func selectionIsReadyToSettle(activeTouches: Int, selectionLength: Int,
                                     stableFor: TimeInterval) -> Bool {
    activeTouches == 0 && selectionLength > 0 && stableFor >= selectionSettleDelay
}

public enum MarkClickDecision: Equatable, Sendable {
    case openBar
    case ignore
}

public enum HighlightBarAction: Equatable, Sendable {
    case undo
    case delete
}

/// Whether a click/tap on article text opens the highlight bar.
public func decideMarkClick(
    hasHighlight: Bool, selectionCollapsed: Bool
) -> MarkClickDecision {
    hasHighlight && selectionCollapsed ? .openBar : .ignore
}

public func highlightBarAction(isNew: Bool) -> HighlightBarAction {
    isNew ? .undo : .delete
}

public func canUndoHighlightWithKeyboard(isNew: Bool) -> Bool {
    isNew
}

/// Listening automation must yield while the reader is touching
/// the article or holding a selection (#513/#514): current-word
/// paint, auto-follow scrolling, and paused scroll-to-audio sync
/// all fight selection handles and the back gesture.
public func listeningAutomationIsBlocked(activeTouches: Int, selectionLength: Int) -> Bool {
    activeTouches > 0 || selectionLength > 0
}

public func anchorKey(_ anchor: HighlightAnchor) -> String {
    [anchor.text, anchor.prefix ?? "", anchor.suffix ?? ""].joined(separator: "\u{0}")
}

public enum SelectionDecision: Equatable, Sendable {
    case create
    case ignore
    case alreadyHighlighted
    case inFlight
    case handled
    case failed
}

public struct SelectionState: Equatable, Sendable {
    public var savingKey: String?
    public var handledKey: String?
    public var failedKey: String?
    public var existingTexts: [String]

    public init(savingKey: String? = nil, handledKey: String? = nil,
                failedKey: String? = nil, existingTexts: [String] = []) {
        self.savingKey = savingKey
        self.handledKey = handledKey
        self.failedKey = failedKey
        self.existingTexts = existingTexts
    }
}

public func decideSelection(_ anchor: HighlightAnchor?, state: SelectionState) -> SelectionDecision {
    guard let anchor else { return .ignore }
    let text = anchor.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.count < minHighlightChars { return .ignore }
    if anchor.overlapsMark { return .alreadyHighlighted }
    let existing = Set(state.existingTexts)
    if existing.contains(anchor.text) || existing.contains(text) {
        return .alreadyHighlighted
    }
    let key = anchorKey(anchor)
    if state.savingKey == key { return .inFlight }
    if state.handledKey == key { return .handled }
    if state.failedKey == key { return .failed }
    return .create
}

/// An anchor from a selection in the rendered plain text (web
/// selectionAnchor): selected range trimmed of edge whitespace,
/// with 80 chars of context on each side.
public func makeSelectionAnchor(fullText: String, range: HighlightRange,
                                overlapsMark: Bool) -> HighlightAnchor? {
    let chars = Array(fullText)
    var start = min(max(0, range.start), chars.count)
    var end = min(max(start, range.end), chars.count)
    while start < end, chars[start].isWhitespace { start += 1 }
    while end > start, chars[end - 1].isWhitespace { end -= 1 }
    if end <= start { return nil }
    return HighlightAnchor(
        text: String(chars[start..<end]),
        prefix: String(chars[max(0, start - highlightContextChars)..<start]),
        suffix: String(chars[end..<min(chars.count, end + highlightContextChars)]),
        overlapsMark: overlapsMark
    )
}

// MARK: - Highlight-as-it-reads mapping (web ArticleListen.tsx)
//
// Alignment words index the normalized spoken text (title first,
// numbers expanded), not the rendered body. Map each word to a
// span of the body's text by sequential matching over word
// PIECES: maximal [a-z0-9'] runs after folding curly quotes to
// straight ones. Pieces are what make the walk survive real
// articles (#467 video): the body keeps curly apostrophes,
// hyphenated compounds, "U.S.", and Chinese parentheticals,
// while the alignment splits and expands differently ("open
// source" for "open-source", "U S" for "U.S.", straight
// quotes). Whole-token equality misses on every one of those,
// one curly quote desynced the old walk for good, and its
// forward-only recovery then painted stray common words far
// down the page.
//
// Locking needs a verified run, not a first triple: the spoken
// title's key phrase usually reappears in the body ("China's
// New Age Conspiracy Theories…" over a body that soon says
// "conspiracy theories and…"), so a bare triple can latch the
// title mid-article and displace everything after it. The
// first lock therefore takes the earliest spoken piece with
// a verified run of five or more, every re-lock requires six
// consecutive matching pieces, and re-lock takes
// the NEAREST qualifying spot — the true continuation sits
// just past the gap, while a later repeated phrase is the
// trap. Six also keeps spoken image descriptions (manual
// Listen, server utils/ttsImages.ts) from jumping the
// highlight: their words stay unmapped and the walk re-locks
// when real body text resumes.

/// One piece character after folding, or nil for a separator:
/// lowercase a-z, digits, and apostrophes (curly folded too).
private func ttsPieceChar(_ ch: Character) -> Character? {
    if ch == "\u{2019}" || ch == "\u{2018}" { return "'" }
    let lowered = Character(ch.lowercased())
    if ("a"..."z").contains(lowered) || ("0"..."9").contains(lowered) || lowered == "'" {
        return lowered
    }
    return nil
}

/// Fold a spoken word into its pieces' normalized forms.
private func ttsPieces(of word: String) -> [String] {
    var pieces: [String] = []
    var current = ""
    for ch in word {
        if let piece = ttsPieceChar(ch) {
            current.append(piece)
        } else if !current.isEmpty {
            pieces.append(current)
            current = ""
        }
    }
    if !current.isEmpty { pieces.append(current) }
    // A piece of nothing but apostrophes carries no signal.
    return pieces.filter { $0.contains { $0 != "'" } }
}

public func mapTtsWordsToBody(words: [APIClient.ArticleTtsWord],
                              bodyText: String,
                              introText: String? = nil) -> [HighlightRange?] {
    // Body pieces with Character-offset ranges into the body.
    // A piece's range stretches to its whitespace token's edges
    // (first piece from the token start, last to the token end)
    // so a mapped word paints "Hello," whole, comma included,
    // exactly as the old whole-token mapping did.
    let chars = Array(bodyText)
    var bodyPieces: [(norm: String, range: HighlightRange)] = []
    var index = 0
    while index < chars.count {
        if chars[index].isWhitespace { index += 1; continue }
        let tokenStart = index
        while index < chars.count, !chars[index].isWhitespace { index += 1 }
        let tokenEnd = index
        var pieceStart = -1
        var pieceNorm = ""
        var tokenPieces: [(norm: String, start: Int, end: Int)] = []
        for offset in tokenStart..<tokenEnd {
            if let piece = ttsPieceChar(chars[offset]) {
                if pieceStart < 0 { pieceStart = offset; pieceNorm = "" }
                pieceNorm.append(piece)
            } else if pieceStart >= 0 {
                tokenPieces.append((pieceNorm, pieceStart, offset))
                pieceStart = -1
            }
        }
        if pieceStart >= 0 { tokenPieces.append((pieceNorm, pieceStart, tokenEnd)) }
        for (pieceIndex, piece) in tokenPieces.enumerated()
        where piece.norm.contains(where: { $0 != "'" }) {
            bodyPieces.append((piece.norm, HighlightRange(
                start: pieceIndex == 0 ? tokenStart : piece.start,
                end: pieceIndex == tokenPieces.count - 1 ? tokenEnd : piece.end)))
        }
    }

    // Spoken pieces, each tagged with its word index.
    var spokenPieces: [(word: Int, norm: String)] = []
    var firstPieceOfWord: [Int] = []
    for (index, word) in words.enumerated() {
        firstPieceOfWord.append(spokenPieces.count)
        if word.imageDescription == true { continue }
        for piece in ttsPieces(of: word.w) {
            spokenPieces.append((index, piece))
        }
    }
    firstPieceOfWord.append(spokenPieces.count)

    var mapping: [HighlightRange?] = Array(repeating: nil, count: words.count)
    guard !spokenPieces.isEmpty, !bodyPieces.isEmpty else { return mapping }

    // A new render opens with spoken metadata ("By …, published
    // …") that has no body text. Skip that exact leading piece
    // run so the author/outlet header cannot catch the highlight
    // before the title/body starts. Legacy renders have no
    // introText and keep the old opening walk.
    var firstSpokenPiece = 0
    if let introText, !introText.isEmpty {
        let introPieces = introText
            .split(whereSeparator: { $0.isWhitespace })
            .flatMap { ttsPieces(of: String($0)) }
        if !introPieces.isEmpty, introPieces.count <= spokenPieces.count,
           zip(introPieces, spokenPieces).allSatisfy({ $0 == $1.norm }) {
            firstSpokenPiece = introPieces.count
        }
    }
    guard firstSpokenPiece < spokenPieces.count else { return mapping }

    func forwardRun(_ s: Int, _ b: Int) -> Int {
        var run = 0
        while run < 24, s + run < spokenPieces.count, b + run < bodyPieces.count,
              bodyPieces[b + run].norm == spokenPieces[s + run].norm {
            run += 1
        }
        return run
    }

    // Nearest body piece at or after `fromB` (within `limit`)
    // where the spoken pieces at `s` run at least `minRun` long.
    func findLock(_ s: Int, fromB: Int, limit: Int, minRun: Int) -> Int? {
        let needed = min(minRun, spokenPieces.count - s)
        guard needed > 0 else { return nil }
        let end = min(bodyPieces.count, fromB + limit)
        guard fromB < end else { return nil }
        for b in fromB..<end where bodyPieces[b].norm == spokenPieces[s].norm {
            if forwardRun(s, b) >= needed { return b }
        }
        return nil
    }

    // First lock: the earliest spoken piece (in the opening
    // stretch) that has a run of five or more somewhere in the
    // body, taking that piece's strongest candidate. Five is
    // above the coincidental-triple traps (a repeated heading
    // diverges at three, a title phrase reappears for three)
    // yet short enough for a brief opening paragraph before an
    // image description. A three-run fallback covers tiny or
    // expansion-heavy texts. Picking by earliest spoken piece
    // keeps a later long run from stranding the whole opening.
    var anchorS = -1
    var anchorB = -1
    for minRun in [5, 3] where anchorS < 0 {
        for s in firstSpokenPiece..<min(spokenPieces.count, firstSpokenPiece + 80) where anchorS < 0 {
            var best: (b: Int, score: Int)?
            for b in 0..<bodyPieces.count where bodyPieces[b].norm == spokenPieces[s].norm {
                let run = forwardRun(s, b)
                guard run >= minRun else { continue }
                let score = run * 4 - b
                if best == nil || score > best!.score { best = (b, score) }
            }
            if let best {
                anchorS = s
                anchorB = best.b
            }
        }
    }
    if anchorS < 0 { return mapping }

    var b = anchorB
    var misses = 0
    var s = anchorS
    while s < spokenPieces.count {
        let wordIndex = spokenPieces[s].word
        let wordEnd = firstPieceOfWord[wordIndex + 1]
        var wordMatched = false
        while s < wordEnd {
            for look in 0...5 where b + look < bodyPieces.count {
                if bodyPieces[b + look].norm == spokenPieces[s].norm {
                    let range = bodyPieces[b + look].range
                    if let existing = mapping[wordIndex] {
                        mapping[wordIndex] = HighlightRange(
                            start: min(existing.start, range.start),
                            end: max(existing.end, range.end))
                    } else {
                        mapping[wordIndex] = range
                    }
                    b = b + look + 1
                    wordMatched = true
                    break
                }
            }
            s += 1
        }
        if wordMatched {
            misses = 0
            continue
        }
        misses += 1
        if misses >= 4, s < spokenPieces.count,
           let found = findLock(s, fromB: b, limit: 400, minRun: 6) {
            // Lost sync (unspoken block, description, expansion
            // cluster): re-lock at the nearest verified phrase.
            b = found
            misses = 0
        }
    }
    return mapping
}

/// Words spoken within `window` seconds of `time`, for the
/// mark-this-moment note (#482): every word that overlaps
/// [time - window, time + window]. Contiguous by construction.
public func listenMarkWordRange(
    words: [APIClient.ArticleTtsWord],
    at time: Double,
    window: Double = 12
) -> Range<Int>? {
    guard !words.isEmpty else { return nil }
    let lo = time - window
    let hi = time + window
    var first: Int?
    var last: Int?
    for (i, word) in words.enumerated() where word.end >= lo && word.start <= hi {
        if first == nil { first = i }
        last = i
    }
    guard let first, let last else { return nil }
    return first..<(last + 1)
}

/// The body span covering a marked word range: first mapped
/// word's start through the last mapped word's end. Unmapped
/// words inside the span ride along; nil when none mapped.
public func listenMarkBodyRange(
    mapping: [HighlightRange?],
    wordRange: Range<Int>
) -> HighlightRange? {
    var start: Int?
    var end: Int?
    for i in wordRange where i >= 0 && i < mapping.count {
        guard let range = mapping[i] else { continue }
        if start == nil { start = range.start }
        end = range.end
    }
    guard let start, let end, end > start else { return nil }
    return HighlightRange(start: start, end: end)
}

/// The first spoken word at or after a body character offset:
/// where playback should resume when the reader scrolls while
/// paused and presses play again.
public func ttsWordIndexForBodyOffset(_ mapping: [HighlightRange?],
                                      charOffset: Int) -> Int? {
    for (index, range) in mapping.enumerated() {
        if let range, range.end > charOffset { return index }
    }
    return nil
}

/// Index of the word being spoken at `seconds` (last started).
public func ttsWordIndex(words: [APIClient.ArticleTtsWord], at seconds: Double) -> Int? {
    guard !words.isEmpty else { return nil }
    var lo = 0
    var hi = words.count - 1
    var found: Int?
    while lo <= hi {
        let mid = (lo + hi) >> 1
        if words[mid].start <= seconds {
            found = mid
            lo = mid + 1
        } else {
            hi = mid - 1
        }
    }
    return found
}

// MARK: - Plain text (web articleText.ts)

public struct ArticlePlainText: Equatable, Sendable {
    public var text: String
    public var paragraphs: [String]
}

private func articleRegex(_ pattern: String) -> NSRegularExpression {
    try! NSRegularExpression(pattern: pattern)
}

private func replaceAll(_ pattern: String, in string: String,
                        template: String, options: NSRegularExpression.Options = []) -> String {
    let re = try! NSRegularExpression(pattern: pattern, options: options)
    return re.stringByReplacingMatches(
        in: string, range: NSRange(string.startIndex..., in: string), withTemplate: template)
}

private func stripArticleInline(_ line: String) -> String {
    var s = line
    s = replaceAll(#"!\[[^\]]*\]\([^)]*\)"#, in: s, template: "")
    // Footnote references are not spoken: neither the markdown
    // form nor legacy stored anchors, whose bare numbers would
    // otherwise be read as body text (web articleText.ts).
    s = replaceAll(#"\[\^[^\]]+\]"#, in: s, template: "")
    s = replaceAll(
        "\\[(?:\\\\.|[^\\]])*\\]\\([^)]*#[^)]*(?:footnote|ipfootnote|_edn|cite_note)[^)]*\\)",
        in: s, template: "", options: [.caseInsensitive])
    s = replaceAll(#"\[([^\]]+)\]\([^)]*\)"#, in: s, template: "$1")
    s = replaceAll(#"\[([^\]]+)\]\[[^\]]*\]"#, in: s, template: "$1")
    s = replaceAll(#"`([^`]*)`"#, in: s, template: "$1")
    s = replaceAll(#"(\*\*|__)(.*?)\1"#, in: s, template: "$2")
    s = replaceAll(#"(\*|_)(.*?)\1"#, in: s, template: "$2")
    s = replaceAll(#"~~(.*?)~~"#, in: s, template: "$1")
    s = replaceAll(#"<[^>]+>"#, in: s, template: "")
    s = replaceAll(#"\\([\\`*_{}\[\]()#+\-.!|])"#, in: s, template: "$1")
    s = replaceAll(#"\s+"#, in: s, template: " ")
    return s.trimmingCharacters(in: .whitespaces)
}

/// Reading-view cleanup for extracted markdown. The saved copy
/// is never changed; this only shapes what the reader shows:
/// linked images (`[![alt](img)](page)`, Substack's figure form,
/// which the inline parser would otherwise drop to a text link)
/// become plain images, newsletter boilerplate that is a whole
/// paragraph of button ("Subscribe", "Share", "Leave a
/// comment", tracking pixels) goes away, and a link whose only
/// text is its own long Substack action URL goes with it.
/// Raw HTML image tags become markdown images. Extracted
/// articles from some sources keep `<img src="…" alt="…">`
/// verbatim; the inline parser shows that whole tag as text
/// (the "long markdown link" readers see instead of a
/// picture), while the markdown form renders, loads, and is
/// what the TTS image extraction already understands.
private func htmlImagesToMarkdown(_ text: String) -> String {
    let tagPattern = articleRegex(#"(?i)<img\b[^>]*>"#)
    let range = NSRange(text.startIndex..., in: text)
    var result = text
    for match in tagPattern.matches(in: text, range: range).reversed() {
        guard let tagRange = Range(match.range, in: text) else { continue }
        let tag = String(text[tagRange])
        func attr(_ name: String) -> String? {
            let pattern = articleRegex(#"(?i)\#(name)\s*=\s*(?:"([^"]*)"|'([^']*)')"#)
            guard let m = pattern.firstMatch(in: tag, range: NSRange(tag.startIndex..., in: tag))
            else { return nil }
            for group in 1...2 {
                if let r = Range(m.range(at: group), in: tag) { return String(tag[r]) }
            }
            return nil
        }
        guard let src = attr("src"), !src.isEmpty else {
            result.replaceSubrange(tagRange, with: "")
            continue
        }
        let alt = (attr("alt") ?? "")
            .replacingOccurrences(of: "[", with: "(")
            .replacingOccurrences(of: "]", with: ")")
        result.replaceSubrange(tagRange, with: "![\(alt)](\(src))")
    }
    return result
}

public func cleanedArticleMarkdown(_ markdown: String?) -> String {
    guard let markdown, !markdown.isEmpty else { return "" }
    var text = htmlImagesToMarkdown(markdown)
    text = replaceAll(
        #"\[!\[([^\]]*)\]\(([^)]+)\)\]\((?:[^()]|\([^()]*\))+\)"#,
        in: text, template: "![$1]($2)")
    // Tracking and spacer pixels are images in name only.
    text = replaceAll(
        #"!\[[^\]]*\]\((?:[^)]*(?:pixel|spacer|tracking|/open\?|open\.substack)[^)]*)\)"#,
        in: text, template: "")
    let buttonLabels: Set<String> = [
        "subscribe", "subscribe now", "share", "share this post",
        "leave a comment", "view comments", "like", "restack",
        "sign in", "join now", "get the app",
    ]
    func isBoilerplate(_ raw: String) -> Bool {
        var line = raw.trimmingCharacters(in: .whitespaces)
        if line.hasPrefix("**"), line.hasSuffix("**"), line.count > 4 {
            line = String(line.dropFirst(2).dropLast(2))
        }
        let linkOnly = articleRegex(#"^\[([^\]]+)\]\(([^)]+)\)$"#)
        guard let m = linkOnly.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
              let labelRange = Range(m.range(at: 1), in: line),
              let urlRange = Range(m.range(at: 2), in: line)
        else { return false }
        let label = String(line[labelRange]).trimmingCharacters(in: .whitespaces).lowercased()
        let url = String(line[urlRange]).lowercased()
        if buttonLabels.contains(label) { return true }
        // A "link" that is just its own Substack action URL as text.
        return label.hasPrefix("http") && url.contains("substack")
            && (url.contains("subscribe") || url.contains("action=share")
                || url.contains("/share") || url.contains("comments"))
    }
    let kept = text.components(separatedBy: "\n").filter { !isBoilerplate($0) }
    var cleaned = kept.joined(separator: "\n")
    cleaned = replaceAll(#"\n{3,}"#, in: cleaned, template: "\n\n")
    return cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// Image targets in article markdown, in document order, so a
/// reader can fetch and inline them (the web renders the images
/// in the body; the plain text form drops them).
public func markdownImageURLs(_ markdown: String?) -> [String] {
    guard let markdown, !markdown.isEmpty else { return [] }
    let pattern = articleRegex(#"!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)"#)
    let range = NSRange(markdown.startIndex..., in: markdown)
    return pattern.matches(in: markdown, range: range).compactMap { match in
        guard let r = Range(match.range(at: 1), in: markdown) else { return nil }
        return String(markdown[r])
    }
}

public func markdownToPlainText(_ markdown: String?) -> ArticlePlainText {
    guard let markdown, !markdown.isEmpty else { return ArticlePlainText(text: "", paragraphs: []) }
    var paragraphs: [String] = []
    var current: [String] = []
    var inFence = false
    func flush() {
        if current.isEmpty { return }
        let paragraph = stripArticleInline(current.joined(separator: " "))
        if !paragraph.isEmpty { paragraphs.append(paragraph) }
        current = []
    }
    for rawLine in markdown.components(separatedBy: "\n") {
        let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
        if articleRegex(#"^(```|~~~)"#).firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil {
            flush()
            inFence.toggle()
            continue
        }
        if inFence {
            if !line.isEmpty { current.append(line) }
            continue
        }
        if line.isEmpty { flush(); continue }
        if articleRegex(#"^(-{3,}|\*{3,}|_{3,})$"#).firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil {
            flush()
            continue
        }
        if articleRegex(#"^\|?[\s:|-]+\|?$"#).firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil,
           line.contains("-") {
            continue
        }
        if let match = articleRegex(#"^#{1,6}\s+(.*)$"#).firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
           let range = Range(match.range(at: 1), in: line) {
            flush()
            let heading = replaceAll(#"\s+#+\s*$"#, in: String(line[range]), template: "")
            let text = stripArticleInline(heading)
            if !text.isEmpty { paragraphs.append(text) }
            continue
        }
        var cleaned = line
        cleaned = replaceAll(#"^>\s?"#, in: cleaned, template: "")
        cleaned = replaceAll(#"^[-*+]\s+"#, in: cleaned, template: "")
        cleaned = replaceAll(#"^\d+[.)]\s+"#, in: cleaned, template: "")
        // Footnote definition marker: keep the note text (read
        // where the definitions sit), never the "[^1]:" label.
        cleaned = replaceAll(#"^\[\^[^\]]+\]:\s?"#, in: cleaned, template: "")
        cleaned = replaceAll(#"^\||\|$"#, in: cleaned, template: "")
        cleaned = replaceAll(#"\s*\|\s*"#, in: cleaned, template: ", ")
        current.append(cleaned)
    }
    flush()
    return ArticlePlainText(text: paragraphs.joined(separator: "\n\n"), paragraphs: paragraphs)
}

// MARK: - Bookmarklet section (web articlesBookmarkletSection.ts)

public enum BookmarkletSectionMode: Equatable, Sendable {
    case loading, compact, expanded
}

public func bookmarkletSectionMode(statusLoaded: Bool, tokenExists: Bool,
                                   newToken: String, managing: Bool) -> BookmarkletSectionMode {
    if !statusLoaded { return .loading }
    if !tokenExists { return .expanded }
    if !newToken.isEmpty || managing { return .expanded }
    return .compact
}

/// Web: `Bookmarklet ready · created M/D/YYYY · last used M/D/YYYY`,
/// with `not used yet` when there is no last use.
public func bookmarkletStatusLine(_ status: ArticleSaveTokenStatus) -> String {
    let day: (Date?) -> String? = { raw in
        guard let raw else { return nil }
        let calendar = Calendar.current
        return "\(calendar.component(.month, from: raw))/\(calendar.component(.day, from: raw))/\(calendar.component(.year, from: raw))"
    }
    var parts = ["Bookmarklet ready"]
    if let created = day(status.createdAt) { parts.append("created \(created)") }
    if let used = day(status.lastUsedAt) { parts.append("last used \(used)") }
    else { parts.append("not used yet") }
    return parts.joined(separator: " · ")
}

// MARK: - Save bookmarklet (web articleBookmarklet.ts)

private func jsStringLiteral(_ value: String) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
          let string = String(data: data, encoding: .utf8) else {
        return "\"\(value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\""))\""
    }
    // JSON.stringify does not escape forward slashes.
    return string.replacingOccurrences(of: "\\/", with: "/")
}

/// Builds the "Save to Commonplace" bookmarklet exactly as the web
/// does: a plain string with origin and token embedded as JSON
/// string literals, posting the stripped page HTML to the
/// scoped-token save endpoint.
public func buildSaveBookmarklet(origin: String, token: String) -> String {
    let script = [
        "(function(){",
        "var ORIGIN=" + jsStringLiteral(origin) + ";",
        "var TOKEN=" + jsStringLiteral(token) + ";",
        "var old=document.getElementById(\"commonplace-save-overlay\");",
        "if(old)old.remove();",
        "var box=document.createElement(\"div\");",
        "box.id=\"commonplace-save-overlay\";",
        "box.style.cssText=\"position:fixed;top:16px;right:16px;z-index:2147483647;max-width:340px;padding:12px 14px;background:#1c1c1e;color:#f5f5f5;font:14px/1.45 -apple-system,Helvetica,Arial,sans-serif;border-radius:8px;box-shadow:0 4px 24px rgba(0,0,0,.35);cursor:pointer\";",
        "box.textContent=\"Saving to Commonplace...\";",
        "box.onclick=function(){box.remove()};",
        "document.body.appendChild(box);",
        "function show(msg,path){box.textContent=\"\";var s=document.createElement(\"span\");s.textContent=msg;box.appendChild(s);",
        "if(path){var a=document.createElement(\"a\");a.href=ORIGIN+path;a.target=\"_blank\";a.rel=\"noreferrer\";a.textContent=\" Open\";a.style.color=\"#8ab4ff\";a.onclick=function(e){e.stopPropagation()};box.appendChild(a);}}",
        "try{",
        "var clone=document.documentElement.cloneNode(true);",
        "var strip=clone.querySelectorAll(\"script,style,link,iframe,noscript,svg,form,button,input,select,textarea\");",
        "for(var i=0;i<strip.length;i++)strip[i].remove();",
        "var walker=document.createTreeWalker(clone,128);var comments=[];",
        "while(walker.nextNode())comments.push(walker.currentNode);",
        "for(var j=0;j<comments.length;j++)comments[j].remove();",
        "var html=\"<!doctype html>\\n\"+clone.outerHTML;",
        "if(html.length>3500000){",
        "var cands=document.querySelectorAll(\"article,main,[role=main]\");var best=null;",
        "for(var k=0;k<cands.length;k++){if(!best||(cands[k].textContent||\"\").length>(best.textContent||\"\").length)best=cands[k];}",
        "var metas=\"\";var metaEls=document.querySelectorAll(\"head meta\");",
        "for(var m=0;m<metaEls.length;m++)metas+=metaEls[m].outerHTML;",
        "var title=(document.title||\"\").replace(/&/g,\"&amp;\").replace(/</g,\"&lt;\");",
        "html=\"<!doctype html><html><head><meta charset=\\\"utf-8\\\"><title>\"+title+\"</title>\"+metas+\"</head><body>\"+(best?best.outerHTML:document.body.innerHTML)+\"</body></html>\";}",
        "}catch(e){show(\"Could not read this page: \"+e.message);return;}",
        "fetch(ORIGIN+\"/api/article/save\",{method:\"POST\",headers:{\"Content-Type\":\"application/json\",\"X-Commonplace-Save-Token\":TOKEN},body:JSON.stringify({url:location.href,html:html})})",
        ".then(function(r){return r.json().catch(function(){return{ok:false,message:\"HTTP \"+r.status}}).then(function(d){return{status:r.status,data:d}});})",
        ".then(function(res){var d=res.data;",
        "if(d&&d.ok){show((d.existed?\"Already saved: \":\"Saved: \")+(d.title||\"article\"),d.readerPath);}",
        "else{show(\"Save failed: \"+((d&&d.message)||(\"HTTP \"+res.status)));}})",
        ".catch(function(e){show(\"Save failed: \"+e.message);});",
        "})();",
    ].joined()
    return "javascript:" + script
}

// MARK: - Reader app / share extension handoff
//
// The separate Read Later app and its share extension share one
// App Group snapshot (the same pattern as WidgetSharing): the app
// writes the server URL, the session cookie and, when created in
// the app, the scoped save-token plaintext; the extension only
// reads. The save token can save articles and nothing else, and
// the cookie is for the reader's own server on their own device.

public enum ReaderSharing {
    public static let appGroup = "group.com.commonplacejv.reader"
    public static let snapshotKey = "reader_share_snapshot_v1"
    /// Keychain service for the session + save token (shared with
    /// the extensions via the keychain-access-groups entitlement).
    public static let keychainService = "com.commonplacejv.reader"

    public static var defaults: UserDefaults? {
        UserDefaults(suiteName: appGroup)
    }

    public static var sessionKeychain: SessionKeychain {
        SessionKeychain(service: keychainService)
    }

    public static var saveTokenKeychain: SessionKeychain {
        .saveToken(service: keychainService)
    }
}

/// One queued article as the home-screen widget shows it:
/// display strings flattened by the app, like WidgetPileWork.
public struct ReaderQueueItem: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var title: String
    public var detail: String?

    public init(id: String, title: String, detail: String? = nil) {
        self.id = id
        self.title = title
        self.detail = detail
    }
}

public struct ReaderShareSnapshot: Codable, Sendable, Equatable {
    public var serverURL: String
    /// Standard-form port override, carried so extensions compose
    /// the same API base as the app. Optional for old snapshots.
    public var portOverride: String?
    /// Legacy plaintext session copy. No longer written or read —
    /// the session lives in the Keychain (ReaderSharing.sessionKeychain).
    /// Kept only so snapshots written by older builds still decode;
    /// `scrubbed()` removes it on the next publish.
    public var jwt: String?
    /// Legacy plaintext save-token copy; same treatment as `jwt`
    /// (Keychain: ReaderSharing.saveTokenKeychain).
    public var saveToken: String?
    /// Next unread articles for the widget, written by the app
    /// after a queue load. Optional so older snapshots decode.
    public var queueItems: [ReaderQueueItem]?
    public var queueCount: Int?

    public init(serverURL: String, portOverride: String? = nil,
                jwt: String? = nil, saveToken: String? = nil,
                queueItems: [ReaderQueueItem]? = nil, queueCount: Int? = nil) {
        self.serverURL = serverURL
        self.portOverride = portOverride
        self.jwt = jwt
        self.saveToken = saveToken
        self.queueItems = queueItems
        self.queueCount = queueCount
    }

    /// This snapshot with any legacy secret copies removed.
    public func scrubbed() -> ReaderShareSnapshot {
        var copy = self
        copy.jwt = nil
        copy.saveToken = nil
        return copy
    }

    public static func load() -> ReaderShareSnapshot? {
        guard let data = ReaderSharing.defaults?.data(forKey: ReaderSharing.snapshotKey)
        else { return nil }
        return try? JSONDecoder().decode(ReaderShareSnapshot.self, from: data)
    }

    public func save() {
        // Never persist legacy secret copies, whoever loaded
        // this snapshot: secrets live in the Keychain only.
        guard let data = try? JSONEncoder().encode(scrubbed()) else { return }
        ReaderSharing.defaults?.set(data, forKey: ReaderSharing.snapshotKey)
    }

    /// The standard-form configuration this snapshot carries.
    public var serverConfig: ServerURLConfig {
        ServerURLConfig(base: serverURL, portOverride: portOverride ?? "")
    }

    /// The API base the extension should call: base + resolved
    /// port + /api, composed by the one Kit rule.
    public var apiBaseURL: URL? { serverConfig.resolved?.apiURL }

    /// The web origin for bookmarklet building and web links.
    public var webOrigin: String {
        if let origin = serverConfig.resolved?.webOrigin {
            return origin.absoluteString
        }
        var s = serverURL
        if s.hasSuffix("/api") { s = String(s.dropLast(4)) }
        if s.hasSuffix("/") { s = String(s.dropLast()) }
        return s
    }
}




