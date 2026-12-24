import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif

// Sharing between the app and its widget extension: the App Group
// suite carries a small snapshot (server, session cookie, recents,
// running timer) so widgets can show and start timers without the
// app's in-memory state.
public enum WidgetSharing {
    public static let appGroup = "group.com.commonplacejv.app"
    public static let snapshotKey = "timer_widget_snapshot_v1"
    public static let notesSnapshotKey = "notes_widget_snapshot_v1"
    public static let pilesSnapshotKey = "piles_widget_snapshot_v1"
    /// Keychain service for the session (shared with the widget
    /// extension via the keychain-access-groups entitlement).
    public static let keychainService = "com.commonplacejv.app"

    public static var defaults: UserDefaults? {
        UserDefaults(suiteName: appGroup)
    }

    public static var sessionKeychain: SessionKeychain {
        SessionKeychain(service: keychainService)
    }
}

/// One startable subject in the widget (a recent or starred timer).
public struct WidgetRecent: Codable, Sendable, Hashable {
    public var key: String
    public var label: String
    public var kind: String

    public init(key: String, label: String, kind: String) {
        self.key = key
        self.label = label
        self.kind = kind
    }
}

/// Everything the widgets need, written by the app, read by the
/// extension. No session secret rides in the snapshot: widget
/// intents read the `jwt` from the shared Keychain
/// (WidgetSharing.sessionKeychain). The `jwt` field below is a
/// legacy decode-only remnant, scrubbed on the next publish.
public struct TimerWidgetSnapshot: Codable, Sendable {
    public var serverURL: String
    /// Standard-form port override, so the extension composes
    /// the same API base as the app.
    public var portOverride: String?
    public var jwt: String?
    public var recents: [WidgetRecent]
    public var runningKey: String?
    public var runningLabel: String?
    public var runningKind: String?
    public var runningStartedAt: String?
    /// Which application started the running timer; nil = unknown.
    public var runningStartedBy: String?

    public init(serverURL: String, portOverride: String? = nil, jwt: String? = nil, recents: [WidgetRecent] = [],
                runningKey: String? = nil, runningLabel: String? = nil,
                runningKind: String? = nil, runningStartedAt: String? = nil,
                runningStartedBy: String? = nil) {
        self.serverURL = serverURL
        self.portOverride = portOverride
        self.jwt = jwt
        self.recents = recents
        self.runningKey = runningKey
        self.runningLabel = runningLabel
        self.runningKind = runningKind
        self.runningStartedAt = runningStartedAt
        self.runningStartedBy = runningStartedBy
    }

    public static func load() -> TimerWidgetSnapshot? {
        guard let data = WidgetSharing.defaults?.data(forKey: WidgetSharing.snapshotKey)
        else { return nil }
        return try? JSONDecoder().decode(TimerWidgetSnapshot.self, from: data)
    }

    /// The API base intents should call: base + resolved port
    /// + /api, composed by the one Kit rule.
    public var apiBaseURL: URL? {
        ServerURLConfig(base: serverURL, portOverride: portOverride ?? "").resolved?.apiURL
    }

    public func save() {
        // Never persist a legacy session copy, whoever loaded
        // this snapshot: secrets live in the Keychain only.
        var copy = self
        copy.jwt = nil
        guard let data = try? JSONEncoder().encode(copy) else { return }
        WidgetSharing.defaults?.set(data, forKey: WidgetSharing.snapshotKey)
    }
}

/// One note as the home-screen widget shows it: display strings
/// are computed by the app (title fallback, excerpt), so the
/// extension only renders.
public struct WidgetNote: Codable, Sendable, Hashable {
    public var id: String
    public var title: String
    public var excerpt: String
    public var workName: String?

    public init(id: String, title: String, excerpt: String, workName: String? = nil) {
        self.id = id
        self.title = title
        self.excerpt = excerpt
        self.workName = workName
    }
}

/// Snapshot for the notes home-screen widget, written by the app
/// at warmup/refresh: today's review deck (featured, rotating
/// hourly) and the latest notes. No network in the extension for
/// display; review intents reuse the timer snapshot's session.
public struct NotesWidgetSnapshot: Codable, Sendable {
    public var updatedAt: Date
    public var reviewNotes: [WidgetNote]
    public var recentNotes: [WidgetNote]

    public init(updatedAt: Date, reviewNotes: [WidgetNote], recentNotes: [WidgetNote]) {
        self.updatedAt = updatedAt
        self.reviewNotes = reviewNotes
        self.recentNotes = recentNotes
    }

    public static func load() -> NotesWidgetSnapshot? {
        guard let data = WidgetSharing.defaults?.data(forKey: WidgetSharing.notesSnapshotKey)
        else { return nil }
        return try? JSONDecoder().decode(NotesWidgetSnapshot.self, from: data)
    }

    public func save() {
        guard let data = try? JSONEncoder().encode(self) else { return }
        WidgetSharing.defaults?.set(data, forKey: WidgetSharing.notesSnapshotKey)
    }

    public mutating func removeReviewNote(id: String) {
        reviewNotes.removeAll { $0.id == id }
    }
}

/// One work as the Show Pile widget lists it.
public struct WidgetPileWork: Codable, Sendable, Hashable {
    public var id: String
    public var name: String
    /// Pre-joined author byline (`A & B`), computed where the work
    /// is fetched so the extension only renders. Optional so
    /// snapshots written before this field still decode.
    public var authorLine: String?

    public init(id: String, name: String, authorLine: String? = nil) {
        self.id = id
        self.name = name
        self.authorLine = authorLine
    }
}

/// "A & B" / "A, B & C" from raw author names, or nil when there
/// are none worth showing. One joining rule for the app refresh,
/// the pile page cache, and the widget's own fetch.
public func widgetAuthorLine(_ names: [String?]) -> String? {
    let clean = names.compactMap { $0?.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty }
    if clean.isEmpty { return nil }
    if clean.count == 1 { return clean[0] }
    if clean.count == 2 { return clean[0] + " & " + clean[1] }
    return clean.dropLast().joined(separator: ", ") + " & " + clean[clean.count - 1]
}

/// A pile the user can choose in the Show Pile widget's
/// configuration, with its works cached from the last fetch.
public struct WidgetPile: Codable, Sendable, Hashable {
    public var id: String
    public var name: String
    public var works: [WidgetPileWork]

    public init(id: String, name: String, works: [WidgetPileWork] = []) {
        self.id = id
        self.name = name
        self.works = works
    }

    /// A status pile by the reader's naming convention: the raw
    /// pile name literally starts with "status" (case-insensitive,
    /// ignoring leading whitespace), as in `status: reading`.
    public var isStatusPile: Bool {
        name.trimmingCharacters(in: .whitespaces).lowercased().hasPrefix("status")
    }
}

/// Snapshot for the configurable Show Pile widget. The app keeps
/// pile names fresh (the configuration picker reads them); works
/// are cached per pile after the widget first fetches them.
public struct PilesWidgetSnapshot: Codable, Sendable {
    public var updatedAt: Date
    public var piles: [WidgetPile]

    public init(updatedAt: Date, piles: [WidgetPile]) {
        self.updatedAt = updatedAt
        self.piles = piles
    }

    public static func load() -> PilesWidgetSnapshot? {
        guard let data = WidgetSharing.defaults?.data(forKey: WidgetSharing.pilesSnapshotKey)
        else { return nil }
        return try? JSONDecoder().decode(PilesWidgetSnapshot.self, from: data)
    }

    public func save() {
        guard let data = try? JSONEncoder().encode(self) else { return }
        WidgetSharing.defaults?.set(data, forKey: WidgetSharing.pilesSnapshotKey)
    }

    public func pile(id: String?) -> WidgetPile? {
        guard let id else { return piles.first }
        return piles.first { $0.id == id } ?? piles.first
    }

    /// Piles offered in the Show Pile widget's picker: the
    /// reader's status piles (`status: …`) only, so configuration
    /// is a short list of shelves rather than every pile.
    public var statusPiles: [WidgetPile] {
        piles.filter(\.isStatusPile)
    }

    /// Resolve a configured pile within the status piles, falling
    /// back to the first of them when the saved choice is missing
    /// or no longer a status pile.
    public func statusPile(id: String?) -> WidgetPile? {
        guard let id else { return statusPiles.first }
        return statusPiles.first { $0.id == id } ?? statusPiles.first
    }

    public mutating func setWorks(_ works: [WidgetPileWork], forPile id: String) {
        guard let index = piles.firstIndex(where: { $0.id == id }) else { return }
        piles[index].works = works
        updatedAt = Date()
    }
}

/// The featured review note rotates hourly so the widget keeps
/// offering a next card without the app running.
public func featuredReviewNote(
    in snapshot: NotesWidgetSnapshot?,
    at date: Date
) -> WidgetNote? {
    guard let notes = snapshot?.reviewNotes, !notes.isEmpty else { return nil }
    let hour = Int(date.timeIntervalSince1970 / 3600)
    return notes[((hour % notes.count) + notes.count) % notes.count]
}

/// Whether a Live Activity's immutable start and the app's
/// current timer start identify the same timer. Local starts
/// carry sub-millisecond precision while the server round-trips
/// milliseconds, so exact `Date` equality can make recovery end
/// and recreate the activity for the timer already on screen.
/// Starts under a second apart are that round-trip, not a new
/// timer (a real restart has a stop in between).
public func timerActivityStartMatches(_ lhs: Date, _ rhs: Date) -> Bool {
    abs(lhs.timeIntervalSince(rhs)) < 1
}

#if os(iOS)
/// Live Activity for the running timer: started by the app when a
/// timer starts, ended when it stops. Elapsed time is computed from
/// `startedAt` at render time, so the lock screen ticks without any
/// updates from the app.
@available(iOS 16.2, *)
public struct TimerActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var kind: String
        public var label: String
        /// Which application started the timer; nil = unknown.
        public var startedBy: String?

        public init(kind: String, label: String, startedBy: String? = nil) {
            self.kind = kind
            self.label = label
            self.startedBy = startedBy
        }
    }

    public var startedAt: Date

    public init(startedAt: Date) {
        self.startedAt = startedAt
    }
}
#endif
