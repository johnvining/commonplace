import Foundation

// MARK: - Note status + worn (site/noteStatus.ts, site/utils.ts)
//
// Where a note stands, shown above it on Flip and on its own page
// only (plan U6): created / edited / reviewed / due / opened, with
// the web's largest-unit relative labels ("yesterday", "in 5
// days"). English like the rest of the app's strings; the web's
// Intl.RelativeTimeFormat is locale-driven, a noted deviation.

private let daySeconds: TimeInterval = 86_400

/// JS `Math.round`: halves round toward +∞.
private func jsRound(_ value: Double) -> Int {
    Int((value + 0.5).rounded(.down))
}

/// Fuzzy relative time in the largest unit that fits (web
/// `dateLabel`): "just now" under a minute, else numeric-auto
/// phrasing ("yesterday", "last week", "3 days ago", "in 5 days").
public func relativeTimeLabel(for date: Date, now: Date) -> String {
    let seconds = date.timeIntervalSince(now)
    let units: [(name: String, size: TimeInterval)] = [
        ("year", 365 * daySeconds),
        ("month", 30 * daySeconds),
        ("week", 7 * daySeconds),
        ("day", daySeconds),
        ("hour", daySeconds / 24),
        ("minute", daySeconds / 24 / 60),
    ]
    for unit in units where abs(seconds) >= unit.size {
        let value = jsRound(seconds / unit.size)
        switch (unit.name, value) {
        case ("day", -1): return "yesterday"
        case ("day", 1): return "tomorrow"
        case ("week", -1): return "last week"
        case ("week", 1): return "next week"
        case ("month", -1): return "last month"
        case ("month", 1): return "next month"
        case ("year", -1): return "last year"
        case ("year", 1): return "next year"
        default:
            let n = abs(value)
            let label = "\(n) \(unit.name)\(n == 1 ? "" : "s")"
            return value < 0 ? "\(label) ago" : "in \(label)"
        }
    }
    return "just now"
}

/// The web `noteStatus` string, part for part. The server names the
/// review state; notes from an older server fall back to its rule
/// (rated at least once).
public func noteStatusText(note: Note, now: Date = Date()) -> String {
    func ago(_ date: Date) -> String { relativeTimeLabel(for: date, now: now) }
    var parts: [String] = []
    if let createdAt = note.createdAt { parts.append("Created \(ago(createdAt))") }
    if let updatedAt = note.updatedAt { parts.append("edited \(ago(updatedAt))") }
    let state = note.reviewState ?? ((note.reviewCount ?? 0) > 0 ? "scheduled" : "unreviewed")
    if state == "unreviewed" {
        parts.append("never reviewed")
    } else {
        if let reviewedAt = note.reviewedAt {
            parts.append("reviewed \(ago(reviewedAt)) (\(note.reviewCount ?? 0)×)")
        } else {
            parts.append("reviewed (\(note.reviewCount ?? 0)×)")
        }
        if let due = note.reviewDueAt {
            parts.append(state == "overdue" ? "overdue (due \(ago(due)))" : "due \(ago(due))")
        }
    }
    if let opened = note.lastOpenedAt {
        parts.append("opened \(ago(opened)) (\(note.openCount ?? 0)×)")
    } else {
        parts.append("never opened")
    }
    return parts.joined(separator: " · ")
}

// MARK: - Worn stripe (web wornClass/wornTitle, #656)

/// Fibonacci open-count thresholds; the stripe starts at 1
/// and 55+ keeps the last step (web #655 amendment).
public let wornStripeThresholds = [1, 3, 5, 8, 13, 21, 34, 55]

/// Stripe step 1...8 for an open count; nil at zero, where no
/// stripe is drawn. Drawn as a background so it never shifts
/// layout. Step colors live in DS.Color.wornProgression.
public func wornStripeStep(openCount: Int?) -> Int? {
    guard let n = openCount, n >= 1 else { return nil }
    var step = 1
    for (i, t) in wornStripeThresholds.enumerated() where n >= t {
        step = i + 1
    }
    return step
}

/// The 8-step cool-to-warm progression (John's decision,
/// #656): success, mix(success, accent), accent, category,
/// mix(category, warning), warning, mix(warning, danger),
/// danger — as (light, dark) sRGB hex pairs derived from the
/// design tokens.
public let wornProgressionHex: [(light: UInt32, dark: UInt32)] = [
    (0x2E7D32, 0x81C784), // success
    (0x2A6A7E, 0x80B6C2), // mix(success, accent)
    (0x2557C9, 0x7EA4FF), // accent
    (0x7B3FA3, 0xC69AE6), // category
    (0x975552, 0xE3C99A), // mix(category, warning)
    (0xB26A00, 0xFFB74D), // warning
    (0xB3480F, 0xF9B881), // mix(warning, danger)
    (0xB3261E, 0xF2B8B5), // danger
]

/// "Opened 12 times" tooltip/accessibility text; nil at zero.
public func wornTitle(openCount: Int?) -> String? {
    guard let n = openCount, n > 0 else { return nil }
    return "Opened \(n) \(n == 1 ? "time" : "times")"
}
