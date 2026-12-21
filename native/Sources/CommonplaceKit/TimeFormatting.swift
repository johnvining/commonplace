import Foundation

// MARK: - Time display & UTC day helpers
//
// Mirrors `site/Time.tsx` (`formatMinutes`, `formatElapsed`, `shiftDay`,
// `subjectKeyFor`) and the server's UTC day semantics
// (`server/src/resources/time/time.controllers.ts`: `dayString`, `parseDay`,
// `weekRange` — Monday–Sunday week containing the day, UTC).

private let utcCalendar: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}()

private func utcDateFormatter() -> DateFormatter {
    let formatter = DateFormatter()
    formatter.calendar = utcCalendar
    formatter.timeZone = TimeZone(identifier: "UTC")
    formatter.dateFormat = "yyyy-MM-dd"
    formatter.locale = Locale(identifier: "en_US_POSIX")
    return formatter
}

/// `75` → `"1h 15m"`, `60` → `"1h"`, `5` → `"5m"` (site/Time.tsx formatMinutes).
public func formatMinutes(_ minutes: Int) -> String {
    let hours = minutes / 60
    let rest = minutes % 60
    if hours <= 0 { return "\(rest)m" }
    if rest == 0 { return "\(hours)h" }
    return "\(hours)h \(rest)m"
}

/// Live timer readout: `65_000` → `"1:05"`, `3_661_000` → `"1:01:01"`.
public func formatElapsed(_ ms: Double) -> String {
    let totalSeconds = max(0, Int(ms / 1000))
    let hours = totalSeconds / 3600
    let minutes = (totalSeconds % 3600) / 60
    let seconds = totalSeconds % 60
    let pad = { (n: Int) -> String in n < 10 ? "0\(n)" : "\(n)" }
    if hours > 0 { return "\(hours):\(pad(minutes)):\(pad(seconds))" }
    return "\(minutes):\(pad(seconds))"
}

/// The UTC-midnight-normalized `YYYY-MM-DD` string for a date.
public func dayString(_ date: Date) -> String {
    utcDateFormatter().string(from: date)
}

/// Local-calendar `YYYY-MM-DD` for a date, today by default (web
/// uses the local day for new logs; a timer entry takes its start day).
public func localDayString(_ date: Date = Date()) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .current
    let c = cal.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
}

/// Parse a `YYYY-MM-DD` day to LOCAL noon (for DatePicker bindings:
/// a UTC-midnight date renders as the previous day west of UTC).
public func parseLocalDay(_ value: String) -> Date? {
    let parts = value.split(separator: "-").map { Int($0) }
    guard parts.count == 3, let y = parts[0], let m = parts[1], let d = parts[2],
          (1...12).contains(m), (1...31).contains(d) else { return nil }
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .current
    return cal.date(from: DateComponents(year: y, month: m, day: d, hour: 12))
}

/// Parse a `YYYY-MM-DD` day to its UTC midnight, or nil when unparseable.
public func parseDay(_ value: String) -> Date? {
    guard value.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else {
        return nil
    }
    return utcDateFormatter().date(from: value)
}

/// Shift a `YYYY-MM-DD` day by `delta` days (site/Time.tsx `shiftDay`).
/// Returns nil for an unparseable input.
public func shiftDay(_ date: String, by delta: Int) -> String? {
    guard let day = parseDay(date) else { return nil }
    // Noon-anchored like the web client (`T12:00:00`) so DST edges cannot
    // push the result onto the wrong day; output is the UTC calendar day.
    let noon = day.addingTimeInterval(12 * 3600)
    guard let shifted = utcCalendar.date(byAdding: .day, value: delta, to: noon) else { return nil }
    return dayString(shifted)
}

/// Monday–Sunday UTC week containing `day`: `(weekStart, weekEndExclusive)`,
/// both at UTC midnight. Mirrors the server's `weekRange`.
public func weekRange(containing day: Date) -> (start: Date, end: Date) {
    let midnight = utcCalendar.startOfDay(for: day)
    // Sunday = 1 … Saturday = 7; Monday starts the week.
    let weekday = utcCalendar.component(.weekday, from: midnight)
    let offset = (weekday + 5) % 7
    let start = utcCalendar.date(byAdding: .day, value: -offset, to: midnight)!
    let end = utcCalendar.date(byAdding: .day, value: 7, to: start)!
    return (start, end)
}

/// `YYYY-MM-DD` strings for the Monday–Sunday UTC week containing `day`.
public func weekDayStrings(containing day: Date) -> [String] {
    let (start, _) = weekRange(containing: day)
    return (0..<7).map { dayString(utcCalendar.date(byAdding: .day, value: $0, to: start)!) }
}

// MARK: - Time subject keys

/// Starred time subjects are pins of type `time` whose id is the subject key:
/// `pile:<pileId>` for pile-linked time, `title:<lowercased title>` otherwise.
public enum TimeSubjectKey: Equatable, Sendable {
    case pile(id: String)
    case work(id: String)
    case title(slug: String)

    public var key: String {
        switch self {
        case .pile(let id): return "pile:\(id)"
        case .work(let id): return "work:\(id)"
        case .title(let slug): return "title:\(slug)"
        }
    }

    public static func pileKey(pileId: String) -> String {
        "pile:\(pileId)"
    }

    public static func workKey(workId: String) -> String {
        "work:\(workId)"
    }

    public static func titleKey(title: String) -> String {
        "title:\(title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())"
    }

    /// Split a stored key back into its subject. Returns nil for malformed keys.
    public static func parse(_ key: String) -> TimeSubjectKey? {
        if key.hasPrefix("pile:") {
            let id = String(key.dropFirst(5))
            guard !id.isEmpty else { return nil }
            return .pile(id: id)
        }
        if key.hasPrefix("work:") {
            let id = String(key.dropFirst(5))
            guard !id.isEmpty else { return nil }
            return .work(id: id)
        }
        if key.hasPrefix("title:") {
            let slug = String(key.dropFirst(6))
            guard !slug.isEmpty else { return nil }
            return .title(slug: slug)
        }
        return nil
    }
}

// MARK: - One subject-resolution + label service (U12)
//
// Mirrors site/Time.tsx `resolveTimerSubject` / `subjectLabelForKey` /
// `subjectKeyFor`. Every surface (Time page, sidebar timer, menu-bar
// extra, the one validated stop path) resolves through here: recents
// first, then the pin label, then the key's own slug — a pile/work
// key whose record is unknown labels as "Pile"/"Work" until the host
// fetches the name, never the raw `pile:<hex>` key.

/// True for a 24-char hex record id (web /^[0-9a-f]{24}$/i).
public func isHex24(_ value: String) -> Bool {
    value.count == 24 && value.allSatisfy(\.isHexDigit)
}

/// A timer/entry subject after resolution: the ids to log against
/// plus the original-case title (web `resolveTimerSubject`).
public struct ResolvedTimeSubject: Equatable, Sendable {
    public var key: String
    public var title: String?
    public var pileId: String?
    public var workId: String?

    public init(key: String, title: String? = nil, pileId: String? = nil, workId: String? = nil) {
        self.key = key
        self.title = title
        self.pileId = pileId
        self.workId = workId
    }
}

/// Resolve a subject key to what a stop/log may send. Nil when the
/// key is empty or a pile/work key does not carry a 24-hex id.
public func resolveTimeSubject(
    key: String,
    recents: [RecentSubject] = [],
    pinLabel: String? = nil
) -> ResolvedTimeSubject? {
    if key.isEmpty { return nil }
    if let recent = recents.first(where: { $0.key == key }) {
        return ResolvedTimeSubject(key: key, title: recent.title,
                                   pileId: recent.pile?.id, workId: recent.work?.id)
    }
    switch TimeSubjectKey.parse(key) {
    case .work(let id):
        guard isHex24(id) else { return nil }
        return ResolvedTimeSubject(key: key, workId: id)
    case .pile(let id):
        guard isHex24(id) else { return nil }
        return ResolvedTimeSubject(key: key, pileId: id)
    case .title(let slug):
        return ResolvedTimeSubject(key: key, title: pinLabel ?? slug)
    case nil:
        return nil
    }
}

/// The composite display label for a recent subject (web:
/// `pile.name — title` / `work.name — title` / title).
public func timeSubjectLabel(_ subject: RecentSubject) -> String {
    // Pile/work IS the subject: appending its title reads the
    // subject twice (#407). Titles show only for title subjects.
    if let pile = subject.pile?.name {
        return pile
    }
    if let work = subject.work?.name {
        return work
    }
    return subject.title ?? subject.key
}

/// Display label for a subject key: recents, then pin label, then
/// the title slug. Pile/work fall back to "Pile"/"Work" (web
/// `subjectKeyFor` labels) — the raw key never leaks.
public func timeSubjectLabel(
    key: String,
    recents: [RecentSubject] = [],
    pinLabel: String? = nil
) -> String {
    if let recent = recents.first(where: { $0.key == key }) {
        return timeSubjectLabel(recent)
    }
    if let pinLabel, !pinLabel.isEmpty { return pinLabel }
    switch TimeSubjectKey.parse(key) {
    case .title(let slug): return slug
    case .pile: return "Pile"
    case .work: return "Work"
    case nil: return key
    }
}

/// One timer-subject typeahead row (web `timerOptions` / native
/// Time picker): `display` is the row text, `label` the clean
/// subject name a pick keeps.
public struct TimeTypeaheadOption: Hashable, Sendable {
    public var key: String
    public var display: String
    public var label: String
    public var isTypedName: Bool

    public init(key: String, display: String, label: String, isTypedName: Bool = false) {
        self.key = key
        self.display = display
        self.label = label
        self.isTypedName = isTypedName
    }
}

/// Flat typeahead options, web order: recents whose label
/// matches the query, then pile/work search hits not already
/// listed, then the typed-name row (free text always stays
/// available). Starred pins are a main-app concern; callers
/// with pins prepend them.
public func timeTypeaheadOptions(
    query: String,
    recents: [RecentSubject],
    serverHits: [RecentSubject]
) -> [TimeTypeaheadOption] {
    var out: [TimeTypeaheadOption] = []
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    for recent in recents {
        let label = timeSubjectLabel(recent)
        if !q.isEmpty && !label.lowercased().contains(q) { continue }
        out.append(TimeTypeaheadOption(key: recent.key, display: label, label: label))
    }
    for hit in serverHits where !out.contains(where: { $0.key == hit.key }) {
        if let pile = hit.pile?.name {
            out.append(TimeTypeaheadOption(key: hit.key, display: "Pile: \(pile)", label: pile))
        } else if let work = hit.work?.name {
            out.append(TimeTypeaheadOption(key: hit.key, display: "Work: \(work)", label: work))
        }
    }
    let typed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if !typed.isEmpty {
        out.append(TimeTypeaheadOption(
            key: TimeSubjectKey.titleKey(title: typed),
            display: "Use “\(typed)” as a name", label: typed, isTypedName: true))
    }
    return out
}

/// Menu-bar form of a subject label: drop the "Prefix: Value"
/// pile-name prefix (web `splitPileName` rules: one short word
/// before the colon) because the bar has room only for the value —
/// "Piece: X" reads as "X". Full labels stay everywhere else, and
/// a label with nothing after the colon keeps its full form.
public func menuBarSubjectLabel(_ label: String) -> String {
    guard let colon = label.firstIndex(of: ":") else { return label }
    let pre = label[..<colon]
    guard !pre.isEmpty, pre.count <= 20, !pre.contains(" ") else { return label }
    let value = label[label.index(after: colon)...]
        .trimmingCharacters(in: .whitespaces)
    return value.isEmpty ? label : value
}

/// Star key + label for an entry (web `subjectKeyFor`): pile wins
/// over work over title; non-24-hex ids fall through to the title,
/// whose empty form is "Untitled".
public func timeSubjectKey(for entry: TimeEntry) -> (key: String, label: String) {
    if let pileId = entry.pile?.id, isHex24(pileId) {
        let label = entry.pile?.name
            ?? entry.title?.trimmingCharacters(in: .whitespaces).nonEmpty
            ?? "Pile"
        return (TimeSubjectKey.pileKey(pileId: pileId), label)
    }
    if let workId = entry.work?.id, isHex24(workId) {
        let label = entry.work?.name
            ?? entry.title?.trimmingCharacters(in: .whitespaces).nonEmpty
            ?? "Work"
        return (TimeSubjectKey.workKey(workId: workId), label)
    }
    let title = entry.title?.trimmingCharacters(in: .whitespaces).nonEmpty ?? "Untitled"
    return (TimeSubjectKey.titleKey(title: title), title)
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}

/// Ordered manual/edit validation (web `save`): subject, then
/// minutes, then date. Returns the first error, or nil when valid.
public func timeEntryValidationError(
    title: String, pileId: String?, workId: String?,
    minutesText: String, date: String
) -> String? {
    if title.trimmingCharacters(in: .whitespaces).isEmpty && pileId == nil && workId == nil {
        return "Give the entry a title, a pile, or a work."
    }
    guard let minutes = Int(minutesText.trimmingCharacters(in: .whitespaces)),
          minutes >= 1 else {
        return "Minutes must be a whole number of at least 1."
    }
    if date.isEmpty { return "Pick the day this time belongs to." }
    return nil
}

/// Rounded percent reading for the split bar (web KindTotals).
public func timeReadingPercent(total: Int, reading: Int) -> Int {
    total > 0 ? Int((Double(reading) / Double(total) * 100).rounded()) : 0
}

/// Parse a server instant. The server serializes dates with
/// `Date.toISOString()` — always fractional seconds (`.sssZ`) —
/// which a plain `ISO8601DateFormatter` rejects. Accepts both
/// the fractional server form and the plain form older native
/// builds persisted locally.
public func parseServerISO8601(_ string: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: string) { return date }
    return ISO8601DateFormatter().date(from: string)
}

/// Format an instant the way the server round-trips it (fractional
/// seconds), so timer identity strings compare equal by instant.
public func formatServerISO8601(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
}


