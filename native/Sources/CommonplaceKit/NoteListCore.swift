import Foundation

// MARK: - View modes (web constants.view_modes)

/// The five note presentations (web `view_modes` FULL/SLIM/GRID/
/// RESULT/TILE). Raw values are the persisted AppStorage strings;
/// RESULT has no selector segment (Find/search hosts force it).
public enum NoteViewMode: String, CaseIterable, Sendable {
    case full, slim, grid, result, tile

    /// Slim, grid and tile select notes with circles and share
    /// the multi-select bar (web `compact_view_modes`).
    public var isCompact: Bool {
        self == .slim || self == .grid || self == .tile
    }
}

/// Entity-page note lists page at 500 (web ENTITY_NOTES_PAGE_SIZE).
public let entityNotesPageSize = 500

// MARK: - Pager (web NoteList.renderPager / lastPage)

/// The last page when the list reports a total; nil when the
/// list is open-ended (home/recent) or has no page size.
public func noteListLastPage(total: Int?, pageSize: Int?) -> Int? {
    guard let total, let pageSize, pageSize > 0 else { return nil }
    return max(1, Int(ceil(Double(total) / Double(pageSize))))
}

/// "p. N of M · T notes" (web renderPager): the page number is
/// an ellipsis while a page loads; "of M" appears only with a
/// known last page; the total only when there is more than one
/// page. Thousands are grouped like JS `toLocaleString()`.
public func noteListPagerLabel(page: Int, lastPage: Int?, total: Int?, pageLoading: Bool) -> String {
    var label = "p. \(pageLoading ? "…" : String(page))"
    if let lastPage { label += " of \(lastPage)" }
    if let total, lastPage != 1 {
        let grouped = groupedNumber(total)
        label += " · \(grouped) notes"
    }
    return label
}

func groupedNumber(_ value: Int) -> String {
    let digits = String(abs(value))
    var out = ""
    for (i, ch) in digits.enumerated() {
        if i > 0, (digits.count - i) % 3 == 0 { out += "," }
        out.append(ch)
    }
    return value < 0 ? "-" + out : out
}

/// Whether paging forward is allowed (web `[`/`]` guard + the
/// Next button's hidden-at-end rule): never while a page loads,
/// never past a known last page or an open-ended list's end.
public func noteListCanPageForward(page: Int, lastPage: Int?, atEnd: Bool, pageLoading: Bool) -> Bool {
    if pageLoading || atEnd { return false }
    if let lastPage, page >= lastPage { return false }
    return true
}

// MARK: - j/k movement across pages (web NoteList.moveSelection)

public enum NoteListMove: Equatable, Sendable {
    /// Stay on this page, focus `index`.
    case focus(Int)
    /// Load the next page and focus its first note.
    case nextPageFirst
    /// Load the previous page and focus its last note.
    case prevPageLast
    /// At the very ends (or no paging): the key falls through.
    case none
}

/// One j/k step. Past either end of the page, move to the next
/// or previous page; with no current note, start at the first.
public func noteListMove(
    currentIndex: Int?, count: Int, step: Int,
    page: Int, lastPage: Int?, atEnd: Bool, pages: Bool, pageLoading: Bool
) -> NoteListMove {
    guard count > 0 else { return .none }
    // No current note: either direction starts at the first note
    // (web `next = index === -1 ? 0 : index + step`).
    guard let currentIndex else { return .focus(0) }
    let next = currentIndex + step
    if next >= count {
        guard pages, !pageLoading, noteListCanPageForward(
            page: page, lastPage: lastPage, atEnd: atEnd, pageLoading: pageLoading)
        else { return .none }
        return .nextPageFirst
    }
    if next < 0 {
        guard pages, !pageLoading, page > 1 else { return .none }
        return .prevPageLast
    }
    return .focus(next)
}

// MARK: - Two-try load (web NoteList.fetchPage)

/// Try the fetch twice (web fetchPage); nil when both attempts
/// fail, so the caller can show Retry instead of loading forever.
public func fetchTwice<T>(_ operation: () async throws -> T) async -> T? {
    for _ in 0..<2 {
        if let value = try? await operation() { return value }
        if Task.isCancelled { return nil }
    }
    return nil
}

// MARK: - Per-presentation fallbacks (no shared cascade)
//
// Each presentation keeps its own web fallback words (plan
// §2.4): slim says "no title.", tile "no title", result falls
// back title -> text -> take -> ideas -> "Image note" ->
// "Untitled note". There is deliberately no displayTitle /
// displayText cascade shared between them.

/// "[2 images] " / "[1 image] " / "" (web imageCountLabel).
public func imageCountLabel(_ count: Int?) -> String {
    guard let count, count > 0 else { return "" }
    return "[\(count) image\(count == 1 ? "" : "s")] "
}

public extension Note {
    /// Web checks raw length (not trimmed) for these fallbacks.
    var hasRawTitle: Bool { !(title ?? "").isEmpty }

    /// Slim/grid bold title chunk: "Title. " or "no title. "
    /// (web NoteSlim; grid shows the raw title with no fallback).
    var slimTitleChunk: String {
        hasRawTitle ? (title ?? "") + ". " : "no title. "
    }

    /// Tile header: "Title." or "no title." (web NoteTile prints
    /// the title-or-"no title" then a literal period).
    var tileTitle: String {
        (hasRawTitle ? (title ?? "") : "no title") + "."
    }
}

// MARK: - Result rows (web NoteResult)

/// A search snippet: up to 40 chars before the first match and
/// 80 after it, ellipses marking cut ends (web snippetAround).
public struct NoteSnippet: Equatable, Sendable {
    public var leadingEllipsis: Bool
    public var before: String
    public var highlight: String
    public var after: String
    public var trailingEllipsis: Bool

    public init(text: String, query: String?) {
        guard let query, !query.isEmpty,
              let range = text.range(of: query, options: [.caseInsensitive])
        else {
            leadingEllipsis = false
            before = text
            highlight = ""
            after = ""
            trailingEllipsis = false
            return
        }
        let chars = Array(text)
        let matchStart = text.distance(from: text.startIndex, to: range.lowerBound)
        let matchEnd = text.distance(from: text.startIndex, to: range.upperBound)
        let start = max(0, matchStart - 40)
        let end = min(chars.count, matchEnd + 80)
        leadingEllipsis = start > 0
        before = String(chars[start..<matchStart])
        highlight = String(chars[matchStart..<matchEnd])
        after = String(chars[matchEnd..<end])
        trailingEllipsis = end < chars.count
    }
}

/// The result row's text plan (web NoteResult): primary is the
/// title, else text, else take; a secondary snippet line shows
/// only when the title exists but misses the highlight while
/// the body hits it. With no primary and no attribution, fall
/// back to the idea names, then "Image note" / "Untitled note".
public struct NoteResultText: Equatable, Sendable {
    public var primary: String?
    public var secondary: String?
    /// Muted placeholder line ("Image note", idea names…);
    /// set only when there is no primary and no attribution.
    public var fallback: String?
    /// Idea names still shown as tags (nil once used as fallback).
    public var ideaNames: [String]?

    public init(note: Note, highlight: String?, hasAttribution: Bool) {
        let title = (note.title?.isEmpty == false) ? note.title : nil
        let body = (note.text?.isEmpty == false) ? note.text
            : (note.take?.isEmpty == false) ? note.take : nil
        primary = title ?? body
        secondary = nil
        if let title, let highlight, !highlight.isEmpty, let body,
           title.range(of: highlight, options: [.caseInsensitive]) == nil,
           body.range(of: highlight, options: [.caseInsensitive]) != nil {
            secondary = body
        }
        var ideas = (note.ideas?.isEmpty == false)
            ? note.ideas?.compactMap(\.name) : nil
        fallback = nil
        if primary == nil && !hasAttribution {
            if let ideas {
                fallback = ideas.joined(separator: ", ")
            } else {
                let count = note.images?.count ?? 0
                fallback = count == 1 ? "Image note"
                    : count > 1 ? "Image note (\(count) images)"
                    : "Untitled note"
            }
            // Web clears the tag line once ideas became the row.
            if ideas != nil { ideas = nil }
        }
        ideaNames = ideas
    }
}

// MARK: - Related notes (web site/RelatedNotes.tsx)

/// How many related previews the note page shows (web
/// `RELATED_COUNT`). The fetch asks for more (`relatedLimit`)
/// so dropping self and linked duplicates still fills the list
/// (the fetch limit is `relatedNotesLimit`).
public let relatedNotesCount = 10
public let relatedNotesLimit = 40

/// Web `pickRelated`: candidates (nearest first) minus the
/// excluded ids (the note itself, anything already shown as
/// linked), deduped, order preserved, cut to `count` — removing
/// a duplicate pulls the next-nearest match up into the ten.
public func pickRelatedNotes(candidates: [Note], excludeIds: Set<String>,
                             count: Int = relatedNotesCount) -> [Note] {
    var seen = Set<String>()
    var picked: [Note] = []
    for note in candidates {
        guard let id = note._id, !id.isEmpty,
              !excludeIds.contains(id), !seen.contains(id) else { continue }
        seen.insert(id)
        picked.append(note)
        if picked.count >= count { break }
    }
    return picked
}
