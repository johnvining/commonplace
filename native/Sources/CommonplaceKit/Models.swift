import Foundation

// MARK: - Response envelopes

/// Success envelope used by `asyncWrapper` (`server/src/utils/requests.ts`):
/// every JSON success body is `{ data: <payload> }`.
public struct APIEnvelope<T: Decodable>: Decodable {
    public var data: T
}

/// Error body: `{ message: <string> }`.
public struct APIErrorBody: Decodable {
    public var message: String?
}

// MARK: - Shared reference

/// An entity reference that arrives either as a bare id string or as a
/// populated `{ _id, name }` object (note/work/time payloads populate refs).
public struct PopulatedRef: Codable, Equatable, Sendable {
    public var id: String
    public var name: String?

    public init(id: String, name: String? = nil) {
        self.id = id
        self.name = name
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let id = try? container.decode(String.self) {
            self.id = id
            self.name = nil
            return
        }
        struct Obj: Decodable { var _id: String; var name: String? }
        let obj = try container.decode(Obj.self)
        self.id = obj._id
        self.name = obj.name
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(id)
    }
}

// MARK: - Note

/// Wrapper that drops array elements which fail to decode (e.g. null
/// populated refs left behind by deleted entities in old data).
private struct FailableRef: Decodable {
    var value: PopulatedRef?
    init(from decoder: Decoder) throws {
        value = try? PopulatedRef(from: decoder)
    }
}

private func tolerantRefs(_ container: KeyedDecodingContainer<Note.CodingKeys>,
                          _ key: Note.CodingKeys) -> [PopulatedRef]? {
    guard let raw = try? container.decodeIfPresent([FailableRef].self, forKey: key) else { return nil }
    return raw.compactMap(\.value)
}

private func tolerantInt(_ container: KeyedDecodingContainer<Note.CodingKeys>,
                         _ key: Note.CodingKeys) -> Int? {
    if let v = try? container.decodeIfPresent(Int.self, forKey: key) { return v }
    if let v = try? container.decodeIfPresent(Double.self, forKey: key) { return Int(v) }
    if let v = try? container.decodeIfPresent(String.self, forKey: key) { return Int(v) }
    return nil
}

private func tolerantString(_ container: KeyedDecodingContainer<Note.CodingKeys>,
                            _ key: Note.CodingKeys) -> String? {
    if let v = try? container.decodeIfPresent(String.self, forKey: key) { return v }
    if let v = try? container.decodeIfPresent(Int.self, forKey: key) { return String(v) }
    return nil
}

/// A note's populated work, including its authors (the API populates
/// `work.authors` so a note with no authors of its own can inherit
/// them for display, like the web's authorsWithWorkFallback).
public struct WorkRef: Codable, Equatable, Sendable {
    public var id: String
    public var name: String?
    public var authors: [PopulatedRef]?
    public var year: Int?
    public var url: String?

    public init(id: String, name: String? = nil, authors: [PopulatedRef]? = nil, year: Int? = nil, url: String? = nil) {
        self.id = id
        self.name = name
        self.authors = authors
        self.year = year
        self.url = url
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let id = try? container.decode(String.self) {
            self.id = id
            self.name = nil
            self.authors = nil
            self.year = nil
            self.url = nil
            return
        }
        struct Obj: Decodable {
            var _id: String
            var name: String?
            var authors: [PopulatedRef]?
            var year: Int?
            var url: String?
        }
        let obj = try container.decode(Obj.self)
        self.id = obj._id
        self.name = obj.name
        self.authors = obj.authors
        self.year = obj.year
        self.url = obj.url
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(id)
    }
}

public struct Note: Codable, Sendable {
    public var _id: String?
    public var title: String?
    public var text: String?
    public var take: String?
    public var url: String?
    public var year: Int?
    public var page: String?
    public var authors: [PopulatedRef]?
    public var people: [PopulatedRef]?
    public var work: WorkRef?
    public var ideas: [PopulatedRef]?
    public var piles: [PopulatedRef]?
    public var images: [String]?
    public var nick: String?
    public var reviewState: String?
    public var openCount: Int?
    public var reviewCount: Int?
    public var reviewedAt: Date?
    public var reviewDueAt: Date?
    public var lastOpenedAt: Date?
    public var embeddingHash: String?
    public var embeddingStale: Bool?
    /// Attached-PDF anchors stamped onto note payloads by the
    /// server (#509/#510); empty or absent on unanchored notes
    /// and older payloads.
    public var pdfAnchors: [PdfNoteAnchor]?

    enum CodingKeys: String, CodingKey {
        case _id, title, text, take, url, year, page, authors, people, work
        case ideas, piles, images, nick, reviewState, openCount, reviewCount
        case createdAt, updatedAt, reviewedAt, reviewDueAt, lastOpenedAt
        case embeddingHash, embeddingStale, pdfAnchors
    }

    public init() {}

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        _id = try? c.decodeIfPresent(String.self, forKey: ._id)
        title = try? c.decodeIfPresent(String.self, forKey: .title)
        text = try? c.decodeIfPresent(String.self, forKey: .text)
        take = try? c.decodeIfPresent(String.self, forKey: .take)
        url = tolerantString(c, .url)
        year = tolerantInt(c, .year)
        page = tolerantString(c, .page)
        authors = tolerantRefs(c, .authors)
        people = tolerantRefs(c, .people)
        work = try? c.decodeIfPresent(WorkRef.self, forKey: .work)
        ideas = tolerantRefs(c, .ideas)
        piles = tolerantRefs(c, .piles)
        images = (try? c.decodeIfPresent([String].self, forKey: .images)) ?? nil
        nick = try? c.decodeIfPresent(String.self, forKey: .nick)
        reviewState = try? c.decodeIfPresent(String.self, forKey: .reviewState)
        openCount = tolerantInt(c, .openCount)
        reviewCount = tolerantInt(c, .reviewCount)
        reviewedAt = try? c.decodeIfPresent(Date.self, forKey: .reviewedAt)
        reviewDueAt = try? c.decodeIfPresent(Date.self, forKey: .reviewDueAt)
        lastOpenedAt = try? c.decodeIfPresent(Date.self, forKey: .lastOpenedAt)
        embeddingHash = try? c.decodeIfPresent(String.self, forKey: .embeddingHash)
        embeddingStale = try? c.decodeIfPresent(Bool.self, forKey: .embeddingStale)
        pdfAnchors = try? c.decodeIfPresent([PdfNoteAnchor].self, forKey: .pdfAnchors)
        createdAt = try? c.decodeIfPresent(Date.self, forKey: .createdAt)
        updatedAt = try? c.decodeIfPresent(Date.self, forKey: .updatedAt)
    }
    public var createdAt: Date?
    public var updatedAt: Date?

    /// Host-supplied anchors win when present; otherwise the
    /// anchors stamped onto this note's own payload are used.
    public func resolvedPdfAnchors(explicit: [PdfNoteAnchor]) -> [PdfNoteAnchor] {
        explicit.isEmpty ? (pdfAnchors ?? []) : explicit
    }
}

public struct NoteUpdate: Codable, Sendable {
    public var title: String?
    public var text: String?
    public var take: String?
    public var url: String?
    public var year: Int?
    public var page: String?
    /// Author ids — the web edits note authors through the note update.
    public var authors: [String]?
    /// People (about) ids — saved through the same note update as authors.
    public var people: [String]?

    public init(title: String? = nil, text: String? = nil, take: String? = nil,
                url: String? = nil, year: Int? = nil, page: String? = nil,
                authors: [String]? = nil, people: [String]? = nil) {
        self.title = title
        self.text = text
        self.take = take
        self.url = url
        self.year = year
        self.page = page
        self.authors = authors
        self.people = people
    }
}

public struct ReviewResult: Codable, Sendable {
    public var reviewedAt: Date?
    public var reviewDueAt: Date?
    public var reviewCount: Int?
    public var reviewState: String?
}

// MARK: - Page scans

public struct ScanBatch: Codable, Sendable {
    public var _id: String?
    public var work: String?
    public var status: String?
    public var pageCount: Int?
    public var pendingDrafts: Int?
    public var createdAt: Date?
    public var updatedAt: Date?
}

public struct ScanBBox: Codable, Sendable, Hashable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
}

public struct ScanPage: Codable, Sendable {
    public var _id: String?
    public var batch: String?
    public var work: String?
    public var order: Int?
    public var image: String?
    public var width: Int?
    public var height: Int?
    public var pageLabel: String?
    public var pageGuessed: Bool?
    public var duplicateSuspected: Bool?
    public var extractionStatus: String?
    public var extractionError: String?
    public var createdAt: Date?
    public var updatedAt: Date?
}

public struct ScanDraftPageRef: Codable, Sendable, Hashable {
    public var page: String?
    public var bbox: ScanBBox?
}

public struct ScanDraft: Codable, Sendable {
    public var _id: String?
    public var batch: String?
    public var order: Int?
    public var kind: String?
    public var text: String?
    public var take: String?
    public var pageLabel: String?
    public var pageGuessed: Bool?
    public var pages: [ScanDraftPageRef]?
    public var status: String?
    public var note: String?
    public var createdAt: Date?
    public var updatedAt: Date?
}

public struct ScanData: Codable, Sendable {
    public var batch: ScanBatch
    public var pages: [ScanPage]
    public var drafts: [ScanDraft]
}

// MARK: - Timeline (`GET /stats/timeline`)

public struct TimelineSpan: Codable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var start: Int
    public var end: Int?
    public var estimated: Bool?
}

public struct TimelinePoint: Codable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var year: Int
    public var estimated: Bool?
}

public struct TimelineNoteYear: Codable, Sendable {
    public var year: Int
    public var count: Int
}

public struct TimelineRange: Codable, Sendable {
    public var min: Int
    public var max: Int
}

/// A pile-scoped timeline's scope marker (web: only `pile`
/// exists; the type stays for forward compatibility).
public struct TimelineSubset: Codable, Sendable {
    public var type: String
    public var id: String
    public var name: String
}

public struct TimelineData: Codable, Sendable {
    public var authors: [TimelineSpan]
    public var ideas: [TimelineSpan]
    public var piles: [TimelineSpan]
    public var works: [TimelinePoint]
    public var noteYears: [TimelineNoteYear]
    public var derivedNoteCount: Int
    public var range: TimelineRange?
    /// Present on a pile-scoped timeline (`?pile=<id>`).
    public var subset: TimelineSubset?
    /// Works in the subset with no year, counted not plotted.
    public var undatedWorks: Int?
}

/// Web `DEFAULT_RANGE_MIN` (site/Timeline.tsx): the whole-library
/// axis defaults to 1000 BC–present so AI-filled idea origins
/// (farming, alcohol, …) do not crush everything to the right.
public let timelineDefaultRangeMin = -1000

/// Web `visibleRange`: full range on request, else clamped to
/// 1000 BC–present; a clamp that would invert the range (all
/// dates before 1000 BC) falls back to the full range.
public func timelineVisibleRange(full: TimelineRange, showFull: Bool, currentYear: Int) -> TimelineRange {
    if showFull { return full }
    let range = TimelineRange(min: max(full.min, timelineDefaultRangeMin),
                              max: min(full.max, currentYear))
    return range.max > range.min ? range : full
}

/// Web `spanVisible`: an open end runs to the present.
public func timelineSpanVisible(start: Int, end: Int?, range: TimelineRange) -> Bool {
    (end ?? .max) >= range.min && start <= range.max
}

/// Web `pointVisible`, inclusive on both ends.
public func timelinePointVisible(year: Int, range: TimelineRange) -> Bool {
    year >= range.min && year <= range.max
}

// MARK: - Author / Work / Idea / Pile

public struct Author: Codable, Sendable {
    public var _id: String?
    public var name: String?
    public var usernames: [String]?
    public var synonyms: [String]?
    public var birth_year: Int?
    public var death_year: Int?
    public var note_count: Int?
    public var work_count: Int?
    public var createdAt: Date?
    public var updatedAt: Date?
}

public struct Work: Codable, Sendable {
    public var _id: String?
    public var name: String?
    public var url: String?
    /// Publication/outlet name for saved articles (server outlet).
    public var outlet: String?
    public var year: Int?
    public var authors: [PopulatedRef]?
    public var editors: [PopulatedRef]?
    public var translators: [PopulatedRef]?
    public var piles: [PopulatedRef]?
    public var ideas: [PopulatedRef]?
    public var note_count: Int?
    /// Times opened (web ResultWork worn stripe, #333).
    public var openCount: Int?
    public var summary: String?
    public var original_name: String?
    public var citation_information: String?
    public var createdAt: Date?
    public var updatedAt: Date?
    /// Attached-PDF summary on the Work detail payload (#479/#480):
    /// how many PDFs, each note's page anchors into them, and the
    /// linked/total counts behind the In PDF filter. Absent on
    /// list payloads.
    public var pdfCount: Int?
    public var pdfAnchors: [String: [PdfNoteAnchor]]?
    public var pdfNoteCounts: PdfNoteCounts?
}

/// One note's anchor into an attached PDF (server
/// buildPdfNoteAnchors): page order, one per pdf+page.
public struct PdfNoteAnchor: Codable, Equatable, Sendable {
    public var pdfId: String
    public var anchorId: String
    public var page: Int

    public init(pdfId: String, anchorId: String, page: Int) {
        self.pdfId = pdfId
        self.anchorId = anchorId
        self.page = page
    }
}

public struct PdfNoteCounts: Codable, Equatable, Sendable {
    public var total: Int
    public var linked: Int
    public var unlinked: Int { max(0, total - linked) }
}

/// "p. 46" / "p. 46, 112" — distinct pages ascending, even
/// across several PDFs (web pdfChipLabel).
public func pdfChipLabel(_ anchors: [PdfNoteAnchor]) -> String {
    let pages = Array(Set(anchors.map(\.page))).sorted()
    return "Show in PDF · p. " + pages.map(String.init).joined(separator: ", ")
}

public struct Idea: Codable, Sendable, Equatable {
    public var _id: String?
    public var name: String?
    public var text: String?
    public var note_count: Int?
    public var start_year: Int?
    public var end_year: Int?
    public var person: Bool?
    public var createdAt: Date?
    public var updatedAt: Date?
}

public struct Pile: Codable, Sendable, Equatable {
    public var _id: String?
    public var name: String?
    public var text: String?
    public var note_count: Int?
    public var work_count: Int?
    public var start_year: Int?
    public var end_year: Int?
    public var createdAt: Date?
    public var updatedAt: Date?

    public init() {}
}

// MARK: - Nick

/// `GET /api/nick/:nick` returns null or one of: an active entity nick, an
/// alias (`state` + `mergedFrom`), or a retired nick (`retired: true`).
public struct NickLookup: Codable, Sendable {
    public var key: String?
    public var state: String?
    public var note: String?
    public var work: String?
    public var idea: String?
    public var pile: String?
    public var auth: String?
    public var mergedFrom: String?
    public var retired: Bool?
    public var name: String?
    public var retiredAt: Date?
}

public struct NickKey: Codable, Sendable {
    public var key: String?
}

// MARK: - Pin

/// Wire shape used by the site: `{ type, id, label, href, pinnedAt(ms) }`
/// (`server/src/resources/pin/pin.controllers.ts` `toItem`).
public struct PinItem: Codable, Sendable, Equatable {
    public var type: String
    public var id: String
    public var label: String?
    public var href: String?
    public var pinnedAt: Double?
    /// Local-only: queued but not yet confirmed by the server.
    public var pending: Bool?

    /// SF Symbol describing what kind of thing this pin is, matching
    /// the sidebar section icons — used wherever starred items list.
    public var typeIcon: String {
        switch type {
        case "note": return "note.text"
        case "pile": return "tray.full"
        case "work": return "book"
        case "auth", "author": return "person.2"
        case "idea": return "lightbulb"
        case "time": return "timer"
        default: return "star.fill"
        }
    }

    public init(type: String, id: String, label: String? = nil,
                href: String? = nil, pinnedAt: Double? = nil, pending: Bool? = nil) {
        self.type = type
        self.id = id
        self.label = label
        self.href = href
        self.pinnedAt = pinnedAt
        self.pending = pending
    }
}

public struct PinSyncOp: Codable, Sendable {
    public var op: String // "pin" | "unpin"
    public var type: String
    public var id: String
    public var label: String?
    public var href: String?
    public var at: Double?

    public init(op: String, type: String, id: String, label: String? = nil,
                href: String? = nil, at: Double? = nil) {
        self.op = op
        self.type = type
        self.id = id
        self.label = label
        self.href = href
        self.at = at
    }
}

// MARK: - Link

public struct Link: Codable, Sendable {
    public var _id: String?
    public var left_note: String?
    public var right_note: String?
}

// MARK: - Stats

public struct StatsCounts: Codable, Sendable, Equatable {
    public var notes: Int?
    public var authors: Int?
    public var ideas: Int?
    public var works: Int?
    public var piles: Int?
}

public struct StatsResponse: Codable, Sendable {
    public var success: Bool?
    public var data: StatsCounts?
}

// MARK: - Search

/// Wire shape: `{ type, item: { _id, title?, name?, … }, score }`.
public struct UnifiedSearchItem: Codable, Sendable {
    public var type: String?
    public var score: Double?
    public var item: Item?

    public struct Item: Codable, Sendable {
        public var _id: String?
        public var title: String?
        public var name: String?
        public var text: String?
        public var take: String?
        public var year: Int?
        public var authors: [PopulatedRef]?
        /// Note hits only: the note's work (populated, with its
        /// authors), ideas, image filenames, and nick. Confirmed
        /// against the server's unified-search payload (U10):
        /// `hybridSearch` returns populated lean notes
        /// (`LIST_OMIT = '-embedding -ocrText'`), so these ride
        /// along with every note result — no per-row refetch.
        public var work: WorkRef?
        public var ideas: [PopulatedRef]?
        public var images: [String]?
        public var nick: String?
        /// Times opened, when the payload carries it (result-row
        /// worn stripe; absent on older payloads).
        public var openCount: Int?
        /// True when this hit came from semantic (embedding) match.
        public var _semantic: Bool?
        /// PDF passage hits only (`type == "pdf"`, #484/#485): the
        /// attached PDF, 1-based page, file name, matched snippet,
        /// and the linked work in `work` above when there is one.
        public var pdfId: String?
        /// The wire `page` key is one slot with two types (#562):
        /// an Int page number on pdf hits, the note citation
        /// String ("Page: 86", often "") on note hits. Decoding
        /// splits them; `note` below carries the citation through.
        public var page: Int?
        public var notePage: String?
        public var filename: String?
        public var snippet: String?
        public var _hybridScore: Double?

        enum CodingKeys: String, CodingKey {
            case _id, title, name, text, take, year, authors
            case work, ideas, images, nick, openCount, _semantic
            case pdfId, page, filename, snippet, _hybridScore
        }
    }

    /// A PDF passage hit, ready to render and open at its page.
    public struct PdfPassage: Sendable, Equatable {
        public var pdfId: String
        public var page: Int
        public var filename: String?
        public var snippet: String?
        public var work: WorkRef?
        public var semantic: Bool
    }

    public var pdfPassage: PdfPassage? {
        guard type == "pdf", let item, let pdfId = item.pdfId, let page = item.page
        else { return nil }
        return PdfPassage(
            pdfId: pdfId, page: page, filename: item.filename,
            snippet: item.snippet, work: item.work,
            semantic: item._semantic == true)
    }

    public var itemId: String? { item?._id }
    public var displayName: String { item?.title ?? item?.name ?? "(unnamed)" }

    /// A note hit as a `Note`, for the shared note presentations
    /// (web Find passes the unified-search item straight to
    /// NoteResult / NoteList). Only the fields the payload carries
    /// are set; the rest stay nil.
    public var note: Note? {
        guard type == "note", let item else { return nil }
        var note = Note()
        note._id = item._id
        note.title = item.title
        note.text = item.text
        note.take = item.take
        note.year = item.year
        note.authors = item.authors
        note.work = item.work
        note.ideas = item.ideas
        note.images = item.images
        note.nick = item.nick
        note.page = item.notePage
        note.openCount = item.openCount
        return note
    }
}

/// Flexible `page` decoding (#562): an Int on pdf hits goes to
/// `page`, a String on note hits goes to `notePage`; when the
/// key is absent both stay nil. Encoding writes whichever is
/// set back under the same wire key. (In an extension so the
/// memberwise initializer survives.)
extension UnifiedSearchItem.Item {
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        _id = try c.decodeIfPresent(String.self, forKey: ._id)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        text = try c.decodeIfPresent(String.self, forKey: .text)
        take = try c.decodeIfPresent(String.self, forKey: .take)
        year = try c.decodeIfPresent(Int.self, forKey: .year)
        authors = try c.decodeIfPresent([PopulatedRef].self, forKey: .authors)
        work = try c.decodeIfPresent(WorkRef.self, forKey: .work)
        ideas = try c.decodeIfPresent([PopulatedRef].self, forKey: .ideas)
        images = try c.decodeIfPresent([String].self, forKey: .images)
        nick = try c.decodeIfPresent(String.self, forKey: .nick)
        openCount = try c.decodeIfPresent(Int.self, forKey: .openCount)
        _semantic = try c.decodeIfPresent(Bool.self, forKey: ._semantic)
        pdfId = try c.decodeIfPresent(String.self, forKey: .pdfId)
        if let intPage = try? c.decodeIfPresent(Int.self, forKey: .page) {
            page = intPage
            notePage = nil
        } else {
            page = nil
            notePage = try? c.decodeIfPresent(String.self, forKey: .page)
        }
        filename = try c.decodeIfPresent(String.self, forKey: .filename)
        snippet = try c.decodeIfPresent(String.self, forKey: .snippet)
        _hybridScore = try c.decodeIfPresent(Double.self, forKey: ._hybridScore)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(_id, forKey: ._id)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(name, forKey: .name)
        try c.encodeIfPresent(text, forKey: .text)
        try c.encodeIfPresent(take, forKey: .take)
        try c.encodeIfPresent(year, forKey: .year)
        try c.encodeIfPresent(authors, forKey: .authors)
        try c.encodeIfPresent(work, forKey: .work)
        try c.encodeIfPresent(ideas, forKey: .ideas)
        try c.encodeIfPresent(images, forKey: .images)
        try c.encodeIfPresent(nick, forKey: .nick)
        try c.encodeIfPresent(openCount, forKey: .openCount)
        try c.encodeIfPresent(_semantic, forKey: ._semantic)
        try c.encodeIfPresent(pdfId, forKey: .pdfId)
        if let page {
            try c.encode(page, forKey: .page)
        } else if let notePage {
            try c.encode(notePage, forKey: .page)
        }
        try c.encodeIfPresent(filename, forKey: .filename)
        try c.encodeIfPresent(snippet, forKey: .snippet)
        try c.encodeIfPresent(_hybridScore, forKey: ._hybridScore)
    }
}

// MARK: - Time

public struct TimeEntry: Codable, Sendable {
    public var _id: String?
    public var title: String?
    public var pile: PopulatedRef?
    public var work: PopulatedRef?
    public var startedAt: Date?
    public var endedAt: Date?
    /// Which application started/ended the session; nil = unknown
    /// (legacy or manual entry), never guessed.
    public var startedBy: String?
    public var endedBy: String?
    public var kind: String?
    public var minutes: Int?
    public var date: Date?
    public var notes: String?
    public var createdAt: Date?
    public var updatedAt: Date?
}

public struct TimeEntryBody: Codable, Sendable {
    public var title: String?
    public var pile: String?
    public var work: String?
    public var pileIsNull: Bool
    /// Explicit-null clears (web sends `title: ''`/`pile: null`/
    /// `work: null` from the shared editor; native sends JSON null
    /// so an emptied field really clears instead of being omitted).
    public var titleIsNull: Bool
    public var workIsNull: Bool
    public var kind: String?
    public var minutes: Int?
    public var date: String?
    public var startedAt: String?
    public var endedAt: String?
    public var startedBy: String?
    public var endedBy: String?
    public var notes: String?

    public init(title: String? = nil, pile: String? = nil, work: String? = nil, pileIsNull: Bool = false,
                titleIsNull: Bool = false, workIsNull: Bool = false,
                kind: String? = nil, minutes: Int? = nil, date: String? = nil,
                startedAt: String? = nil, endedAt: String? = nil,
                startedBy: String? = nil, endedBy: String? = nil,
                notes: String? = nil) {
        self.title = title
        self.pile = pile
        self.work = work
        self.pileIsNull = pileIsNull
        self.titleIsNull = titleIsNull
        self.workIsNull = workIsNull
        self.kind = kind
        self.minutes = minutes
        self.date = date
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.startedBy = startedBy
        self.endedBy = endedBy
        self.notes = notes
    }

    enum CodingKeys: String, CodingKey {
        case title, pile, work, kind, minutes, date, startedAt, endedAt, startedBy, endedBy, notes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        work = try c.decodeIfPresent(String.self, forKey: .work)
        minutes = try c.decodeIfPresent(Int.self, forKey: .minutes)
        kind = try c.decodeIfPresent(String.self, forKey: .kind)
        date = try c.decodeIfPresent(String.self, forKey: .date)
        startedAt = try c.decodeIfPresent(String.self, forKey: .startedAt)
        endedAt = try c.decodeIfPresent(String.self, forKey: .endedAt)
        startedBy = try c.decodeIfPresent(String.self, forKey: .startedBy)
        endedBy = try c.decodeIfPresent(String.self, forKey: .endedBy)
        notes = try c.decodeIfPresent(String.self, forKey: .notes)
        if let p = try? c.decodeIfPresent(String.self, forKey: .pile) {
            pile = p
        } else {
            pile = nil
        }
        pileIsNull = false
        titleIsNull = false
        workIsNull = false
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if titleIsNull {
            try c.encodeNil(forKey: .title)
        } else {
            try c.encodeIfPresent(title, forKey: .title)
        }
        if pileIsNull {
            try c.encodeNil(forKey: .pile)
        } else {
            try c.encodeIfPresent(pile, forKey: .pile)
        }
        if workIsNull {
            try c.encodeNil(forKey: .work)
        } else {
            try c.encodeIfPresent(work, forKey: .work)
        }
        try c.encodeIfPresent(kind, forKey: .kind)
        try c.encodeIfPresent(minutes, forKey: .minutes)
        try c.encodeIfPresent(date, forKey: .date)
        try c.encodeIfPresent(startedAt, forKey: .startedAt)
        try c.encodeIfPresent(endedAt, forKey: .endedAt)
        try c.encodeIfPresent(startedBy, forKey: .startedBy)
        try c.encodeIfPresent(endedBy, forKey: .endedBy)
        try c.encodeIfPresent(notes, forKey: .notes)
    }
}

public struct SubjectRow: Codable, Sendable {
    public var minutes: Int?
    public var readingMinutes: Int?
    public var writingMinutes: Int?
    public var entryCount: Int?
}

public struct PileSubjectRow: Codable, Sendable {
    public var pile: String?
    public var name: String?
    public var minutes: Int?
    public var readingMinutes: Int?
    public var writingMinutes: Int?
    public var entryCount: Int?
}

public struct TitleSubjectRow: Codable, Sendable {
    public var title: String?
    public var minutes: Int?
    public var readingMinutes: Int?
    public var writingMinutes: Int?
    public var entryCount: Int?
}

public struct WorkSubjectRow: Codable, Sendable {
    public var work: String?
    public var name: String?
    public var minutes: Int?
    public var readingMinutes: Int?
    public var writingMinutes: Int?
    public var entryCount: Int?
}

public struct DaySummary: Codable, Sendable {
    public var date: String?
    public var totalMinutes: Int?
    public var readingMinutes: Int?
    public var writingMinutes: Int?
    public var entryCount: Int?
    public var byPile: [PileSubjectRow]?
    public var byWork: [WorkSubjectRow]?
    public var byTitle: [TitleSubjectRow]?
}

public struct WeeklySummary: Codable, Sendable {
    public var weekStart: String?
    public var weekEnd: String?
    public var totalMinutes: Int?
    public var readingMinutes: Int?
    public var writingMinutes: Int?
    public var entryCount: Int?
    public var byPile: [PileSubjectRow]?
    public var byWork: [WorkSubjectRow]?
    public var byTitle: [TitleSubjectRow]?
    public var byDay: [DaySummary]?
}

/// One analysis scope (last 7 days / this month) from the summary API.
public struct ScopeSummary: Codable, Sendable {
    public var start: String?
    public var end: String?
    public var totalMinutes: Int?
    public var readingMinutes: Int?
    public var writingMinutes: Int?
    public var entryCount: Int?
    public var byPile: [PileSubjectRow]?
    public var byWork: [WorkSubjectRow]?
    public var byTitle: [TitleSubjectRow]?
    public var byDay: [DaySummary]?
}

/// The shared running timer (server state, one per account).
public struct RunningTimerState: Codable, Sendable {
    public var key: String
    public var kind: String
    public var label: String?
    public var startedAt: String
    /// Which application started this timer; nil = unknown.
    public var startedBy: String?

    public init(key: String, kind: String, label: String? = nil, startedAt: String,
                startedBy: String? = nil) {
        self.key = key
        self.kind = kind
        self.label = label
        self.startedAt = startedAt
        self.startedBy = startedBy
    }
}

/// One row of the timer audit trail (`GET time/timer-audit`): every
/// start/replace/discard/rejection/entry with the application and
/// trigger that did it, so a weird restart is attributable.
public struct TimerAuditEntry: Codable, Sendable {
    public var _id: String?
    public var at: Date?
    public var action: String?
    public var clientApp: String?
    public var trigger: String?
    public var oldTimer: RunningTimerState?
    public var newTimer: RunningTimerState?
    public var entryId: String?
    public var reason: String?
}

public struct RunningTimerResponse: Codable, Sendable {
    public var timer: RunningTimerState?
}

public struct TimeSummary: Codable, Sendable {
    public var daily: DaySummary?
    public var weekly: WeeklySummary?
    public var last7: ScopeSummary?
    public var monthly: ScopeSummary?
}

public struct RecentSubjectPile: Codable, Sendable {
    public var id: String?
    public var name: String?

    public init(id: String? = nil, name: String? = nil) {
        self.id = id
        self.name = name
    }
}

public struct RecentSubject: Codable, Sendable {
    public var key: String
    public var title: String?
    public var pile: RecentSubjectPile?
    public var work: RecentSubjectPile?
    public var kind: String?
    public var minutes: Int?
    public var lastDate: String?

    public init(key: String, title: String? = nil, pile: RecentSubjectPile? = nil,
                work: RecentSubjectPile? = nil, kind: String? = nil,
                minutes: Int? = nil, lastDate: String? = nil) {
        self.key = key
        self.title = title
        self.pile = pile
        self.work = work
        self.kind = kind
        self.minutes = minutes
        self.lastDate = lastDate
    }
}

public struct TimeImportRow: Codable, Sendable {
    public var row: Int?
    public var ok: Bool?
    public var error: String?
    public var id: String?
}

public struct TimeImportResult: Codable, Sendable {
    public var imported: Int?
    public var failed: Int?
    public var rows: [TimeImportRow]?
}

// MARK: - Maintenance

/// A task's last real run (web Maintenance `lastRun`): it may still
/// be going, or have been cut off by a restart, as well as finished.
public struct MaintenanceLastRun: Codable, Sendable {
    public var status: String?
    public var ok: Bool?
    public var startedAt: Date?
    public var finishedAt: Date?
}

public struct MaintenanceItem: Codable, Sendable {
    public var id: String?
    public var title: String?
    /// GitHub issue number (the API sends a number, not a string).
    public var issue: Int?
    public var description: String?
    public var pending: Bool?
    public var lastRun: MaintenanceLastRun?
}

public struct MaintenanceJobRef: Codable, Sendable {
    public var jobId: String?
}

public struct MaintenanceJob: Codable, Sendable {
    public var status: String?
    public var dryRun: Bool?
    public var output: [String]?

    public init(status: String? = nil, dryRun: Bool? = nil, output: [String]? = nil) {
        self.status = status
        self.dryRun = dryRun
        self.output = output
    }
}

/// Works a person edited or translated (GET auth/:id/credits).
public struct AuthorCredits: Codable, Sendable {
    public var edited: [Work]?
    public var translated: [Work]?
}
