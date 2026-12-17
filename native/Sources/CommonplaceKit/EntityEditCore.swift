import Foundation

// MARK: - EntityEditor (plan §2.4/U9, web useEntityEditor)
//
// The one staged-edit state machine every entity page shares:
// `load` seeds saved + values from the fetched record, edits
// mutate `values` only, `cancel()` restores the saved values (an
// abandoned edit must not ride along with the next save), and a
// successful save promotes values to saved. Failure handling is
// the caller's: pages stay in edit mode and keep `values` intact
// so the user can retry (web saveAndExitEdit).

public struct EntityEditor<Draft: Equatable & Sendable>: Equatable, Sendable {
    public var saved: Draft
    public var values: Draft
    public var editing: Bool

    public init(empty: Draft) {
        saved = empty
        values = empty
        editing = false
    }

    /// Seed both copies from a freshly loaded record.
    public mutating func load(_ draft: Draft) {
        saved = draft
        values = draft
    }

    public mutating func begin() {
        values = saved
        editing = true
    }

    /// Discard the draft: the form again shows the saved record.
    public mutating func cancel() {
        values = saved
        editing = false
    }

    /// The PUT landed: the draft is now the saved record. The
    /// server echo is never trusted for this (the work PUT
    /// returns the pre-update document; auth/idea/pile return
    /// null), exactly as web `setSaved(values)`.
    public mutating func markSaved() {
        saved = values
        editing = false
    }

    public var isDirty: Bool { values != saved }
}

/// Whether a load failure means "this record does not exist".
/// Only a real 404 may render the Missing page (plan §2.6);
/// transport and decoding failures must not.
public func isNotFoundError(_ error: Error) -> Bool {
    if case APIError.notFound = error { return true }
    return false
}

// MARK: - Edited-fields-only PUT bodies
//
// Entity PUTs send only the fields the draft changed (plan
// §2.6), never the whole stale record: the server rejects
// unknown keys with a 400 (`pickAllowed`), so echoing back a
// fetched model (note_count, openCount, …) fails the save.
// A changed year field encodes its number, or explicit null
// when cleared; an unparseable year is omitted so the stored
// value survives (the note editor's rule).

private enum YearChange {
    case omit, clear, value(Int)

    init(draft: String, saved: String) {
        guard draft != saved else { self = .omit; return }
        let trimmed = draft.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { self = .clear }
        else if let year = Int(trimmed) { self = .value(year) }
        else { self = .omit }
    }
}

private func encodeYear<K: CodingKey>(_ container: inout KeyedEncodingContainer<K>,
                                      _ change: YearChange, forKey key: K) throws {
    switch change {
    case .omit: break
    case .clear: try container.encodeNil(forKey: key)
    case .value(let year): try container.encode(year, forKey: key)
    }
}

private func entityYearText(_ year: Int?) -> String { year.map(String.init) ?? "" }

private func parsedYear(_ text: String) -> Int? {
    Int(text.trimmingCharacters(in: .whitespaces))
}

// MARK: Work

public struct WorkDraft: Equatable, Sendable {
    public var name: String
    public var originalName: String
    public var authors: [PopulatedRef]
    public var editors: [PopulatedRef]
    public var translators: [PopulatedRef]
    public var citationInformation: String
    public var url: String
    public var yearText: String
    public var summary: String

    public init(name: String = "", originalName: String = "",
                authors: [PopulatedRef] = [], editors: [PopulatedRef] = [],
                translators: [PopulatedRef] = [], citationInformation: String = "",
                url: String = "", yearText: String = "", summary: String = "") {
        self.name = name
        self.originalName = originalName
        self.authors = authors
        self.editors = editors
        self.translators = translators
        self.citationInformation = citationInformation
        self.url = url
        self.yearText = yearText
        self.summary = summary
    }

    public init(_ work: Work) {
        self.init(
            name: work.name ?? "",
            originalName: work.original_name ?? "",
            authors: work.authors ?? [],
            editors: work.editors ?? [],
            translators: work.translators ?? [],
            citationInformation: work.citation_information ?? "",
            url: work.url ?? "",
            yearText: entityYearText(work.year),
            summary: work.summary ?? ""
        )
    }

    /// The record as edited, for local display after a save the
    /// server acknowledged without echoing the new values.
    public func applied(to work: Work) -> Work {
        var w = work
        w.name = name
        w.original_name = originalName.isEmpty ? nil : originalName
        w.authors = authors
        w.editors = editors
        w.translators = translators
        w.citation_information = citationInformation.isEmpty ? nil : citationInformation
        w.url = url.isEmpty ? nil : url
        w.year = parsedYear(yearText)
        w.summary = summary.isEmpty ? nil : summary
        return w
    }

    public func updateBody(comparedTo saved: WorkDraft) -> WorkUpdateBody {
        WorkUpdateBody(draft: self, saved: saved)
    }
}

/// Edited-fields-only work PUT body (WORK_WRITABLE: name,
/// original_name, authors, editors, translators, url, year,
/// citation_information, summary; piles/ideas are separate
/// immediate calls and are never sent here).
public struct WorkUpdateBody: Encodable, Sendable {
    let draft: WorkDraft
    let saved: WorkDraft

    enum CodingKeys: String, CodingKey {
        case name, original_name, authors, editors, translators
        case citation_information, url, year, summary
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if draft.name != saved.name { try c.encode(draft.name, forKey: .name) }
        if draft.originalName != saved.originalName {
            try c.encode(draft.originalName, forKey: .original_name)
        }
        if draft.authors != saved.authors {
            try c.encode(draft.authors.map(\.id), forKey: .authors)
        }
        if draft.editors != saved.editors {
            try c.encode(draft.editors.map(\.id), forKey: .editors)
        }
        if draft.translators != saved.translators {
            try c.encode(draft.translators.map(\.id), forKey: .translators)
        }
        if draft.citationInformation != saved.citationInformation {
            try c.encode(draft.citationInformation, forKey: .citation_information)
        }
        if draft.url != saved.url { try c.encode(draft.url, forKey: .url) }
        try encodeYear(&c, YearChange(draft: draft.yearText, saved: saved.yearText), forKey: .year)
        if draft.summary != saved.summary { try c.encode(draft.summary, forKey: .summary) }
    }
}

// MARK: Author

/// Web edits usernames as one "a, b" string and sends the list.
public func parseUsernames(_ text: String) -> [String] {
    text.split(separator: ",", omittingEmptySubsequences: false)
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty }
}

/// Header secondary line: "@a, @b" (web Author byline-secondary).
public func usernamesDisplay(_ usernames: [String]) -> String {
    usernames.map { "@\($0)" }.joined(separator: ", ")
}

public struct AuthorDraft: Equatable, Sendable {
    public var name: String
    public var birthYearText: String
    public var deathYearText: String
    public var usernamesText: String
    public var synonymsText: String

    public init(name: String = "", birthYearText: String = "",
                deathYearText: String = "", usernamesText: String = "",
                synonymsText: String = "") {
        self.name = name
        self.birthYearText = birthYearText
        self.deathYearText = deathYearText
        self.usernamesText = usernamesText
        self.synonymsText = synonymsText
    }

    public init(_ author: Author) {
        self.init(
            name: author.name ?? "",
            birthYearText: entityYearText(author.birth_year),
            deathYearText: entityYearText(author.death_year),
            usernamesText: (author.usernames ?? []).joined(separator: ", "),
            synonymsText: (author.synonyms ?? []).joined(separator: "; ")
        )
    }

    public func applied(to author: Author) -> Author {
        var a = author
        a.name = name
        a.birth_year = parsedYear(birthYearText)
        a.death_year = parsedYear(deathYearText)
        a.usernames = parseUsernames(usernamesText)
        a.synonyms = cleanAuthorSynonyms(parseAuthorSynonyms(synonymsText), canonicalName: name)
        return a
    }

    public func updateBody(comparedTo saved: AuthorDraft) -> AuthorUpdateBody {
        AuthorUpdateBody(draft: self, saved: saved)
    }
}

public struct AuthorUpdateBody: Encodable, Sendable {
    let draft: AuthorDraft
    let saved: AuthorDraft

    enum CodingKeys: String, CodingKey { case name, birth_year, death_year, usernames, synonyms }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if draft.name != saved.name { try c.encode(draft.name, forKey: .name) }
        try encodeYear(&c, YearChange(draft: draft.birthYearText, saved: saved.birthYearText),
                       forKey: .birth_year)
        try encodeYear(&c, YearChange(draft: draft.deathYearText, saved: saved.deathYearText),
                       forKey: .death_year)
        if parseUsernames(draft.usernamesText) != parseUsernames(saved.usernamesText) {
            try c.encode(parseUsernames(draft.usernamesText), forKey: .usernames)
        }
        let synonyms = cleanAuthorSynonyms(
            parseAuthorSynonyms(draft.synonymsText), canonicalName: draft.name)
        let savedSynonyms = cleanAuthorSynonyms(
            parseAuthorSynonyms(saved.synonymsText), canonicalName: saved.name)
        if synonyms != savedSynonyms {
            try c.encode(synonyms, forKey: .synonyms)
        }
    }
}

/// The author page's own note list: notes attributed to the
/// author directly, excluding notes whose work already appears
/// in the works section above (web Author authorOnlyNotes).
public func authorOnlyNotes(_ notes: [Note], workIds: Set<String>) -> [Note] {
    notes.filter { note in
        guard let wid = note.work?.id else { return true }
        return !workIds.contains(wid)
    }
}

/// Notes the server holds beyond the fetched page (web
/// unfetchedNoteCount): 0 when no total came back.
public func unfetchedCount(total: Int?, fetched: Int) -> Int {
    guard let total else { return 0 }
    return max(0, total - fetched)
}

// MARK: Idea

public struct IdeaDraft: Equatable, Sendable {
    public var name: String
    public var startYearText: String
    public var endYearText: String
    public var person: Bool
    public var text: String

    public init(name: String = "", startYearText: String = "", endYearText: String = "",
                person: Bool = false, text: String = "") {
        self.name = name
        self.startYearText = startYearText
        self.endYearText = endYearText
        self.person = person
        self.text = text
    }

    public init(_ idea: Idea) {
        self.init(
            name: idea.name ?? "",
            startYearText: entityYearText(idea.start_year),
            endYearText: entityYearText(idea.end_year),
            person: idea.person ?? false,
            text: idea.text ?? ""
        )
    }

    public func applied(to idea: Idea) -> Idea {
        var i = idea
        i.name = name
        i.start_year = parsedYear(startYearText)
        i.end_year = parsedYear(endYearText)
        i.person = person
        i.text = text
        return i
    }

    public func updateBody(comparedTo saved: IdeaDraft) -> IdeaUpdateBody {
        IdeaUpdateBody(draft: self, saved: saved)
    }
}

public struct IdeaUpdateBody: Encodable, Sendable {
    let draft: IdeaDraft
    let saved: IdeaDraft

    enum CodingKeys: String, CodingKey { case name, start_year, end_year, person, text }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if draft.name != saved.name { try c.encode(draft.name, forKey: .name) }
        try encodeYear(&c, YearChange(draft: draft.startYearText, saved: saved.startYearText),
                       forKey: .start_year)
        try encodeYear(&c, YearChange(draft: draft.endYearText, saved: saved.endYearText),
                       forKey: .end_year)
        if draft.person != saved.person { try c.encode(draft.person, forKey: .person) }
        if draft.text != saved.text { try c.encode(draft.text, forKey: .text) }
    }
}

// MARK: Pile

public struct PileDraft: Equatable, Sendable {
    public var name: String
    public var startYearText: String
    public var endYearText: String
    public var text: String

    public init(name: String = "", startYearText: String = "",
                endYearText: String = "", text: String = "") {
        self.name = name
        self.startYearText = startYearText
        self.endYearText = endYearText
        self.text = text
    }

    public init(_ pile: Pile) {
        self.init(
            name: pile.name ?? "",
            startYearText: entityYearText(pile.start_year),
            endYearText: entityYearText(pile.end_year),
            text: pile.text ?? ""
        )
    }

    public func applied(to pile: Pile) -> Pile {
        var p = pile
        p.name = name
        p.start_year = parsedYear(startYearText)
        p.end_year = parsedYear(endYearText)
        p.text = text
        return p
    }

    public func updateBody(comparedTo saved: PileDraft) -> PileUpdateBody {
        PileUpdateBody(draft: self, saved: saved)
    }
}

public struct PileUpdateBody: Encodable, Sendable {
    let draft: PileDraft
    let saved: PileDraft

    enum CodingKeys: String, CodingKey { case name, start_year, end_year, text }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if draft.name != saved.name { try c.encode(draft.name, forKey: .name) }
        try encodeYear(&c, YearChange(draft: draft.startYearText, saved: saved.startYearText),
                       forKey: .start_year)
        try encodeYear(&c, YearChange(draft: draft.endYearText, saved: saved.endYearText),
                       forKey: .end_year)
        if draft.text != saved.text { try c.encode(draft.text, forKey: .text) }
    }
}

/// A pile's time line (web Pile): the total is reading +
/// writing only; the count is every entry fetched.
public func pileTimeTotals(_ entries: [TimeEntry]) -> (reading: Int, writing: Int, total: Int, count: Int) {
    var reading = 0
    var writing = 0
    for entry in entries {
        if entry.kind == "reading" { reading += entry.minutes ?? 0 }
        else if entry.kind == "writing" { writing += entry.minutes ?? 0 }
    }
    return (reading, writing, reading + writing, entries.count)
}

// MARK: - Work page modes (web Work.tsx)
//
// The scalar edit, the two immediate pill modes, and import are
// separate modes so Cancel never lies: piles/ideas hit the
// server per action in their modes and survive leaving them,
// while the scalar draft is staged until Done.

public enum WorkPageMode: Equatable, Sendable {
    case viewing, editing, editPiles, editIdeas, importing

    /// Web `isEditing` for the entity keyboard scopes
    /// (edit || editPiles || editIdeas; import binds its own
    /// Ctrl+Enter inside the edit scope as well).
    public var keyboardIsEditing: Bool { self != .viewing }
}

// MARK: - Read (web Read.tsx)

/// "Quick Photo Note — Fri Nov 29 2026 1:45:30 PM": web
/// `toDateString() + ' ' + toLocaleTimeString('en-US')`.
public func quickPhotoNoteTitle(_ date: Date) -> String {
    let day = DateFormatter()
    day.locale = Locale(identifier: "en_US_POSIX")
    day.dateFormat = "EEE MMM dd yyyy"
    let time = DateFormatter()
    time.locale = Locale(identifier: "en_US_POSIX")
    time.dateFormat = "h:mm:ss a"
    return "Quick Photo Note — \(day.string(from: date)) \(time.string(from: date))"
}

// MARK: - Missing (web Missing.whatBecameOf)

public enum FormerOutcome: Equatable, Sendable {
    /// Merged into another record: forward there with replace.
    case forward(String)
    /// Deleted (or never was): its kept name, when the nick has one.
    case gone(name: String?)
}

/// What became of a record that 404s, from its former nick.
public func formerOutcome(_ lookup: NickLookup?, type: String) -> FormerOutcome {
    guard let lookup else { return .gone(name: nil) }
    if lookup.state == "alias" {
        let forward: String?
        switch type {
        case "work": forward = lookup.work
        case "idea": forward = lookup.idea
        case "pile": forward = lookup.pile
        case "auth": forward = lookup.auth
        default: forward = lookup.note
        }
        if let forward { return .forward(forward) }
    }
    return .gone(name: lookup.name)
}
