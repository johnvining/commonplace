import Foundation

// MARK: - Note editing core (plan U8, §2.6 mutation timing)
//
// Pure, Kit-testable mirror of the web note editor's decisions
// (`site/Note.tsx`, `site/utils.ts`): the mode state machine, the
// one-PUT staged save body, Format, title collapse, the URL year
// guess, and the auto-OCR merge guard. The app target owns the
// SwiftUI form; every rule that can be tested without a window
// lives here.

/// The web `note_modes` (site/constants.ts) as one state machine.
/// `view` covers web NO_SELECTION/NOT_SELECTED (no keyboard scope);
/// `selected` is web SELECTED. Ideas/piles/links edit in their own
/// modes and save immediately per action; only `edit` stages the
/// scalar form for the single PUT (§2.6).
public enum NoteMode: Hashable, Sendable {
    case view
    case selected
    case edit
    case editIdeas
    case editPiles
    case editLinks

    public var isEditing: Bool {
        switch self {
        case .edit, .editIdeas, .editPiles, .editLinks: return true
        case .view, .selected: return false
        }
    }

    public var keyboardScope: KeyboardScopeID? {
        switch self {
        case .view: return nil
        case .selected: return .noteSelected
        case .edit: return .noteEdit
        case .editIdeas: return .noteEditIdeas
        case .editPiles: return .noteEditPiles
        case .editLinks: return .noteEditLinks
        }
    }
}

/// The mode a note page opens in (Route carries both the web
/// edit deep link and U8's list mode entries): an editing start
/// mode wins, then the edit link, else Selected — the note's own
/// page auto-selects its note (web NoteView → NoteList).
public func noteStartMode(editFirst: Bool, startMode: NoteMode) -> NoteMode {
    if startMode.isEditing { return startMode }
    return editFirst ? .edit : .selected
}

/// Where the title in the editor came from (web `titleOrigin`):
/// the saved value, typed here, or an AI suggestion fetched here.
/// Nothing about the origin is saved.
public enum TitleOrigin: Hashable, Sendable {
    case saved
    case typed
    case suggestion
}

/// Web `isAiTitle`: the title showing is the AI suggestion, not
/// typed over since.
public func isAiTitle(origin: TitleOrigin, title: String) -> Bool {
    !title.isEmpty && origin == .suggestion
}

/// Web `formatMainText`, exactly: every newline becomes a space,
/// then one non-overlapping pass turns each double space into a
/// single one. No trim and no full collapse — three spaces become
/// two, leading/trailing spaces stay.
public func formatNoteText(_ text: String) -> String {
    text.replacingOccurrences(of: "\n", with: " ")
        .replacingOccurrences(of: "  ", with: " ")
}

/// Web `handleTitleChange`: a title is one paragraph, so a line
/// break (and the whitespace around it) becomes one space.
public func collapsedNoteTitle(_ title: String) -> String {
    title.replacingOccurrences(
        of: "\\s*[\\r\\n]+\\s*", with: " ", options: .regularExpression)
}

/// Web `guessYearFromURL` (site/utils.ts): the single `/YYYY/`
/// match, 1900...next year, else nil. `currentYear` is injected
/// for tests; callers pass the current calendar year.
public func guessYearFromURL(_ url: String?, currentYear: Int) -> Int? {
    guard let url, !url.isEmpty else { return nil }
    let full = NSRange(url.startIndex..<url.endIndex, in: url)
    guard let regex = try? NSRegularExpression(pattern: "/(\\d{4})(?=\\D|$)") else {
        return nil
    }
    let matches = regex.matches(in: url, range: full)
    guard matches.count == 1,
          let range = Range(matches[0].range(at: 1), in: url),
          let value = Int(url[range]) else { return nil }
    guard value >= 1900, value <= currentYear + 1 else { return nil }
    return value
}

/// What the save does with the year field, web `handleAccept`:
/// the year rides the PUT only when -5000 < year < 2100; an
/// out-of-range or non-numeric value is omitted, so the server
/// keeps the stored year. An emptied field clears (§2.6
/// explicit-null encoding for cleared fields).
public enum NoteYearDecision: Equatable, Sendable {
    case value(Int)
    case clear
    case omit

    public init(field: String) {
        let trimmed = field.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty {
            self = .clear
        } else if let year = Int(trimmed), year > -5000, year < 2100 {
            self = .value(year)
        } else {
            self = .omit
        }
    }
}

/// The one staged PUT body (web `handleAccept` updateObject):
/// title/text/take + authors/people/work, with `work: null` to
/// clear and explicit nulls for cleared url/page/year. Server
/// contract (read, not changed): `reqUpdateNote` copies only the
/// keys present (`pickAllowed`) and applies them with
/// `findOneAndUpdate`, so an omitted key keeps its stored value
/// and an explicit null clears it — which synthesized Codable
/// cannot express (nil optionals are dropped), hence the custom
/// encoder. Ideas/piles never ride this body; they save
/// immediately in their own modes.
public struct NotePutBody: Encodable, Sendable {
    public var title: String
    public var text: String
    public var take: String
    public var urlField: String
    public var year: NoteYearDecision
    public var pageField: String
    public var workId: String?
    public var authorIds: [String]
    public var peopleIds: [String]

    public init(title: String, text: String, take: String,
                urlField: String, yearField: String, pageField: String,
                workId: String?, authorIds: [String], peopleIds: [String]) {
        self.title = title
        self.text = text
        self.take = take
        self.urlField = urlField
        self.year = NoteYearDecision(field: yearField)
        self.pageField = pageField
        self.workId = workId
        self.authorIds = authorIds
        self.peopleIds = peopleIds
    }

    private enum CodingKeys: String, CodingKey {
        case title, text, take, url, year, page, work, authors, people
    }

    public func encode(to encoder: Encoder) throws {
        var box = encoder.container(keyedBy: CodingKeys.self)
        try box.encode(title, forKey: .title)
        try box.encode(text, forKey: .text)
        try box.encode(take, forKey: .take)
        if urlField.isEmpty {
            try box.encodeNil(forKey: .url)
        } else {
            try box.encode(urlField, forKey: .url)
        }
        switch year {
        case .value(let year): try box.encode(year, forKey: .year)
        case .clear: try box.encodeNil(forKey: .year)
        case .omit: break
        }
        if pageField.isEmpty {
            try box.encodeNil(forKey: .page)
        } else {
            try box.encode(pageField, forKey: .page)
        }
        if let workId {
            try box.encode(workId, forKey: .work)
        } else {
            try box.encodeNil(forKey: .work)
        }
        try box.encode(authorIds, forKey: .authors)
        try box.encode(peopleIds, forKey: .people)
    }
}

/// The auto-OCR merge guard (web `_serverText`, Note.tsx
/// onImageUpload): after an upload the server may have filled the
/// note's text from the image. The editor adopts that text only
/// while it has no unsaved edits — the draft still equals the
/// last server text — so saving never writes stale text back
/// over the OCR, and typed text is never overwritten. Returns
/// the text to adopt, or nil to keep the draft.
public func ocrAdoptedText(draft: String, lastServer: String, newServer: String?) -> String? {
    guard let newServer, newServer != lastServer, draft == lastServer else { return nil }
    return newServer
}

/// Web ImageUploader's busy label: a count only for several files.
public func uploadingLabel(done: Int, total: Int) -> String {
    total > 1 ? "Uploading \(done)/\(total)" : "Uploading..."
}
