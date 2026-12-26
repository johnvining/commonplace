import Foundation

/// One navigation vocabulary for the whole app (plan §2.5/U5).
/// `Route` mirrors the web paths in `site/App.tsx` one-for-one, so a
/// web URL, a `commonplace://` link, and a saved post-login restore
/// point are the same value. `SectionID` names the shell sections
/// (Mac sidebar / iPad split / compact tabs) that own the stacks.

public enum SectionID: String, CaseIterable, Hashable, Sendable {
    case notes, time, timeline, piles, works, authors, ideas, filter, search
    case flip, starred, files, listen, edition, writing
    case importLoad = "import"
    case maintenance, settings, more
}

public enum Route: Hashable, Sendable {
    case notes
    /// A note page. `editFirst` is the web `/note/:id/edit` deep
    /// link (open in EDIT); `startMode` names any other entry
    /// mode (U8: list Ctrl+P/T/L land in edit-piles/ideas/links).
    /// Resolution in the destination: an editing `startMode`
    /// wins, then `editFirst`, else Selected.
    case note(id: String, editFirst: Bool, startMode: NoteMode = .selected)
    case noteByNick(String)
    case work(id: String)
    case read(workId: String)
    /// The work page, opening its page-scan capture at once.
    case scan(workId: String)
    case author(id: String)
    case authorNotes(id: String)
    case idea(id: String)
    case pile(id: String)
    case pileNotes(id: String)
    case piles
    case find(query: String, category: String?)
    case filter(pileIds: [String], ideaIds: [String])
    case recent(type: String)
    case time(subject: String?)
    /// The timeline; a pile id scopes it (web `/timeline?pile=`).
    case timeline(pileId: String? = nil)
    case flip, files, load, maintenance, starred, search, settings, listen
    /// Writing pieces inside Commonplace (#612): list + one piece.
    case writing
    case writingPiece(id: String)
    /// The daily Edition newspaper: today's front page (nil) or
    /// a frozen past edition by YYYY-MM-DD date key (#555/#556).
    case edition(date: String? = nil)
    case editionArchive, editionFeeds
    /// Retired web reader route: saves the story to Read Later
    /// and opens it there, replacing itself in the stack.
    case editionStory(id: String)
    /// A saved Read Later article opened from the edition.
    case editionArticle(id: String)

    /// The shell section whose stack shows this route.
    public var section: SectionID {
        switch self {
        case .notes, .note, .noteByNick: return .notes
        case .work, .read, .scan: return .works
        case .author, .authorNotes: return .authors
        case .idea: return .ideas
        case .pile, .pileNotes, .piles: return .piles
        case .find, .search: return .search
        case .filter: return .filter
        case .recent(let type):
            switch type {
            case "works": return .works
            case "authors": return .authors
            case "ideas": return .ideas
            case "piles": return .piles
            default: return .notes
            }
        case .time: return .time
        case .timeline(_): return .timeline
        case .flip: return .flip
        case .files: return .files
        case .load: return .importLoad
        case .maintenance: return .maintenance
        case .starred: return .starred
        case .settings: return .settings
        case .listen: return .listen
        case .writing, .writingPiece: return .writing
        case .edition, .editionArchive, .editionFeeds,
             .editionStory, .editionArticle: return .edition
        }
    }

    /// Web-style path, also the persisted form of a pending route.
    public var path: String {
        switch self {
        case .notes: return "/"
        case .note(let id, let editFirst, let startMode):
            return (editFirst || startMode == .edit) ? "/note/\(id)/edit" : "/note/\(id)"
        case .noteByNick(let nick): return "/nick/\(nick)"
        case .work(let id): return "/work/\(id)"
        case .read(let id): return "/read/\(id)"
        case .scan(let id): return "/work/\(id)?scan=1"
        case .author(let id): return "/auth/\(id)"
        case .authorNotes(let id): return "/auth/\(id)/notes"
        case .idea(let id): return "/idea/\(id)"
        case .pile(let id): return "/pile/\(id)"
        case .pileNotes(let id): return "/pile/\(id)/notes"
        case .piles: return "/piles"
        case .find(let query, let category):
            let q = query.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? query
            return category.map { "/find/\(q)/\($0)" } ?? "/find/\(q)"
        case .filter(let pileIds, let ideaIds):
            var parts: [String] = []
            if !pileIds.isEmpty { parts.append("piles=\(pileIds.joined(separator: ","))") }
            if !ideaIds.isEmpty { parts.append("ideas=\(ideaIds.joined(separator: ","))") }
            return parts.isEmpty ? "/filter" : "/filter?\(parts.joined(separator: "&"))"
        case .recent(let type): return "/recent/\(type)"
        case .time(let subject):
            guard let subject else { return "/time" }
            let s = subject.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? subject
            return "/time?subject=\(s)"
        case .timeline(let pileId):
            guard let pileId else { return "/timeline" }
            let p = pileId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? pileId
            return "/timeline?pile=\(p)"
        case .flip: return "/flip"
        case .files: return "/file"
        case .load: return "/load"
        case .maintenance: return "/maintenance"
        case .starred: return "/starred"
        case .search: return "/search"
        case .settings: return "/settings"
        case .listen: return "/articles?listen=1"
        case .writing: return "/writing"
        case .writingPiece(let id): return "/writing/\(id)"
        case .edition(let date): return date.map { "/edition/\($0)" } ?? "/edition"
        case .editionArchive: return "/edition/archive"
        case .editionFeeds: return "/edition/feeds"
        case .editionStory(let id): return "/edition/story/\(id)"
        case .editionArticle(let id): return "/edition/article/\(id)"
        }
    }

    /// Parse a web path (`/note/<id>/edit`, `/find/<q>/<cat>`, …), a
    /// short nick path (`/<nick>`), or a legacy pending-route string
    /// saved by an older build (`notes`, `time?subject=pile:<id>`, …).
    public init?(path raw: String) {
        var work = raw
        // Legacy values were saved without the leading slash.
        let legacyHeads = ["notes", "piles", "search", "time"]
        if !work.hasPrefix("/"), legacyHeads.contains(where: { work == $0 || work.hasPrefix("\($0)?") }) {
            work = "/" + work
            if work == "/notes" { work = "/" }
        }
        guard let comps = URLComponents(string: work) else { return nil }
        let query = URLComponents(string: work)?.queryItems ?? []
        let segments = comps.path.split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
        self.init(segments: segments, queryItems: query)
    }

    /// Parse a `commonplace://` deep link or an http(s) universal
    /// link whose path follows the web routes.
    public init?(url: URL) {
        if url.scheme == "http" || url.scheme == "https" {
            let withQuery = url.query.map { "\(url.path)?\($0)" } ?? url.path
            self.init(path: withQuery.isEmpty ? "/" : withQuery)
            return
        }
        guard url.scheme == "commonplace", let host = url.host?.lowercased() else { return nil }
        let rest = url.path.split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if isNickShape(host) {
            self = .noteByNick(host)
            return
        }
        self.init(segments: [host] + rest, queryItems: query)
    }

    /// YYYY-MM-DD, the edition date-key shape (server route guard).
    private static func isEditionDateKey(_ s: String) -> Bool {
        let parts = s.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4,
              parts[1].count == 2, parts[2].count == 2 else { return false }
        return parts.allSatisfy { $0.allSatisfy { ("0"..."9").contains($0) } }
    }

    /// Shared segment matcher for web paths and `commonplace://`
    /// hosts (the host plays the role of the first path segment).
    private init?(segments: [String], queryItems: [URLQueryItem]) {
        func queryValue(_ name: String) -> String? {
            queryItems.first(where: { $0.name == name })?.value
        }
        func idList(_ name: String) -> [String] {
            guard let value = queryValue(name), !value.isEmpty else { return [] }
            return value.split(separator: ",").map(String.init)
        }
        switch segments.count {
        case 0:
            self = .notes
        case 1:
            switch segments[0] {
            case "notes": self = .notes
            case "piles": self = .piles
            case "flip": self = .flip
            case "file", "files": self = .files
            case "load", "import": self = .load
            case "maintenance": self = .maintenance
            case "starred": self = .starred
            case "search": self = .search
            case "settings": self = .settings
            case "edition": self = .edition()
            case "writing": self = .writing
            case "articles" where queryValue("listen") == "1": self = .listen
            case "filter": self = .filter(pileIds: idList("piles"), ideaIds: idList("ideas"))
            case "time": self = .time(subject: queryValue("subject"))
            case "timeline": self = .timeline(pileId: queryValue("pile"))
            case let only where isNickShape(only): self = .noteByNick(only)
            default: return nil
            }
        case 2:
            let (head, tail) = (segments[0], segments[1])
            guard !tail.isEmpty else { return nil }
            switch head {
            case "note": self = .note(id: tail, editFirst: queryValue("edit") == "1")
            case "nick": self = .noteByNick(tail)
            case "work":
                self = queryValue("scan") == "1" ? .scan(workId: tail) : .work(id: tail)
            case "read": self = .read(workId: tail)
            case "auth", "author": self = .author(id: tail)
            case "idea": self = .idea(id: tail)
            case "pile": self = .pile(id: tail)
            case "find": self = .find(query: tail, category: nil)
            case "writing": self = .writingPiece(id: tail)
            case "recent": self = .recent(type: tail)
            case "edition" where tail == "archive": self = .editionArchive
            case "edition" where tail == "feeds": self = .editionFeeds
            case "edition" where Self.isEditionDateKey(tail):
                self = .edition(date: tail)
            default: return nil
            }
        case 3:
            let (head, mid, tail) = (segments[0], segments[1], segments[2])
            if head == "edition", mid == "story" {
                self = .editionStory(id: tail)
                return
            }
            if head == "edition", mid == "article" {
                self = .editionArticle(id: tail)
                return
            }
            switch (head, tail) {
            case ("note", "edit"): self = .note(id: mid, editFirst: true)
            case ("auth", "notes"), ("author", "notes"): self = .authorNotes(id: mid)
            case ("pile", "notes"): self = .pileNotes(id: mid)
            case ("find", _): self = .find(query: mid, category: tail)
            default: return nil
            }
        default:
            return nil
        }
    }
}

// MARK: - Nicks

/// A nick is a type letter and six digits: n/w/i/p/a (web NickView).
public func isNickShape(_ s: String) -> Bool {
    guard s.count == 7, let first = s.first, "nwipa".contains(first) else { return false }
    return s.dropFirst().allSatisfy { ("0"..."9").contains($0) }
}

public enum NickResolution: Equatable, Sendable {
    case resolved(Route)
    case retired(key: String, name: String?, retiredAt: Date?)
    case notANick
    case invalid
    case notFound
}

/// Web NickView semantics: replace-redirect dispatching on the
/// returned key's first character; retired explains itself; a
/// non-nick-shaped string never reaches the server.
public func resolveNick(_ nick: String, lookup: NickLookup?) -> NickResolution {
    guard isNickShape(nick) else { return .notANick }
    guard let lookup else { return .notFound }
    if lookup.retired == true || lookup.state == "retired" {
        return .retired(key: lookup.key ?? nick, name: lookup.name, retiredAt: lookup.retiredAt)
    }
    switch (lookup.key ?? nick).first {
    case "n": return lookup.note.map { .resolved(.note(id: $0, editFirst: false)) } ?? .invalid
    case "w": return lookup.work.map { .resolved(.work(id: $0)) } ?? .invalid
    case "i": return lookup.idea.map { .resolved(.idea(id: $0)) } ?? .invalid
    case "p": return lookup.pile.map { .resolved(.pile(id: $0)) } ?? .invalid
    case "a": return lookup.auth.map { .resolved(.author(id: $0)) } ?? .invalid
    default: return .invalid
    }
}

/// Web `retiredNickMessage` (site/utils.ts), medium-format date.
public func retiredNickMessage(key: String, name: String?, retiredAt: Date?) -> String {
    var when = ""
    if let retiredAt {
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeStyle = .none
        when = " on " + f.string(from: retiredAt)
    }
    if let name {
        return "\(key) pointed to “\(name)”, which was deleted\(when)."
    }
    return "\(key) pointed to something that has since been deleted."
}

// MARK: - Titles and counts (web site/utils.ts)

/// Page/window title: the name alone. Nicks stay on the page
/// (copy-nick chips), not prefixed to every title
/// (user, 2026-12-03). Name kept so call sites read the same.
public func titleWithNick(_ title: String, nick: String?) -> String {
    title
}

/// Note navigation title: title, else text, else "Untitled Note".
/// No nick prefix — the page already shows the nick chip in its
/// action bar (user, 2026-12-03). `nick` stays in the signature
/// so call sites read the same; standalone window titles keep
/// `titleWithNick` where finding-by-nick was the point.
public func notePageTitle(title: String?, text: String?, nick: String?) -> String {
    if let title, !title.isEmpty { return title }
    if let text, !text.isEmpty { return text }
    return "Untitled Note"
}

/// Grouped count for sidebar stats (web uses locale grouping).
public func groupedCount(_ n: Int) -> String {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.usesGroupingSeparator = true
    return f.string(from: NSNumber(value: n)) ?? "\(n)"
}
