import Foundation

// MARK: - Testable timer state machine
//
// Mirrors the `site/Time.tsx` timer: Start records a subject + kind +
// timestamp (persisted by the web client in `time_timer_v1`), Stop logs the
// elapsed time to today. Rounding matches the web client exactly:
// `Math.max(1, Math.round((Date.now() - timerStartedAt) / 60000))` —
// nearest-minute, minimum one minute. No UI, no persistence here; the host
// app owns storage.

public struct TimerState: Equatable, Sendable {
    public var subjectKey: String?
    public var kind: String
    public var startedAt: Date?

    public init(subjectKey: String? = nil, kind: String = "reading",
                startedAt: Date? = nil) {
        self.subjectKey = subjectKey
        self.kind = kind
        self.startedAt = startedAt
    }

    public var isRunning: Bool { startedAt != nil }

    public mutating func start(subjectKey: String, kind: String, at date: Date = Date()) {
        self.subjectKey = subjectKey
        self.kind = kind
        self.startedAt = date
    }

    /// Elapsed seconds at `date` (nil when stopped).
    public func elapsed(at date: Date = Date()) -> TimeInterval? {
        guard let startedAt else { return nil }
        return max(0, date.timeIntervalSince(startedAt))
    }

    /// Whole minutes to log for a stop at `date`: nearest minute, minimum 1.
    public func minutesToLog(at date: Date = Date()) -> Int? {
        guard let elapsed = elapsed(at: date) else { return nil }
        return max(1, Int((elapsed / 60).rounded()))
    }

    /// Stop the timer, returning the minutes to log (nil when not running).
    @discardableResult
    public mutating func stop(at date: Date = Date()) -> Int? {
        guard let minutes = minutesToLog(at: date) else { return nil }
        startedAt = nil
        return minutes
    }

    public mutating func cancel() {
        startedAt = nil
    }
}

// MARK: - Server reconciliation
//
// The server holds the one shared running timer; every client
// keeps a local mirror of it. The mirror is display state, never
// a source of truth: when the server answers, its answer wins
// (a timer stopped on another client clears the mirror instead
// of being pushed back up — #417), and when the server cannot
// be reached the mirror stays on screen but must not be
// re-asserted to the Live Activity / widget as if it were
// freshly confirmed. That second rule is the foreground
// "restart": returning to the app used to reconcile the Live
// Activity from the stale mirror before asking the server, so
// a timer stopped elsewhere visibly came back to life.

/// One running timer as a client mirrors it (or as the server
/// reports it, once `startedAt` is parsed).
public struct TimerMirrorState: Equatable, Sendable {
    public var key: String
    public var label: String?
    public var kind: String
    public var startedAt: Date
    /// Which application started this timer; nil = unknown.
    public var startedBy: String?

    public init(key: String, label: String? = nil, kind: String, startedAt: Date,
                startedBy: String? = nil) {
        self.key = key
        self.label = label
        self.kind = kind
        self.startedAt = startedAt
        self.startedBy = startedBy
    }

    /// Same timer, allowing the server's millisecond round-trip
    /// of `startedAt` (see `timerActivityStartMatches`).
    public func isSameTimer(as other: TimerMirrorState) -> Bool {
        key == other.key && kind == other.kind && label == other.label
            && timerActivityStartMatches(startedAt, other.startedAt)
    }
}

/// What a `GET time/timer` attempt established.
public enum TimerServerAnswer: Equatable, Sendable {
    case running(TimerMirrorState)
    /// The server answered: no timer is running.
    case stopped
    /// Transport failure / unreadable answer: nothing established.
    case unreachable
}

public enum TimerReconciliationAction: Equatable, Sendable {
    /// Replace the mirror with the server's timer.
    case adoptServer
    /// Drop the mirror; never push it back to the server.
    case clearLocal
    /// Leave the mirror as it is.
    case keepLocal
}

public struct TimerReconciliation: Equatable, Sendable {
    public var action: TimerReconciliationAction
    /// True only when the server actually answered. Live
    /// Activity / widget reconciliation may re-assert the
    /// mirror only then; on an unreachable server the existing
    /// activity is left alone rather than recreated from a
    /// mirror that may already be stopped elsewhere.
    public var serverAnswered: Bool

    public init(action: TimerReconciliationAction, serverAnswered: Bool) {
        self.action = action
        self.serverAnswered = serverAnswered
    }

    public var mayReconcileLiveActivity: Bool { serverAnswered }
}

public func reconcileTimer(local: TimerMirrorState?,
                           server: TimerServerAnswer) -> TimerReconciliation {
    switch server {
    case .unreachable:
        return TimerReconciliation(action: .keepLocal, serverAnswered: false)
    case .stopped:
        return TimerReconciliation(
            action: local == nil ? .keepLocal : .clearLocal,
            serverAnswered: true)
    case .running(let remote):
        if let local, local.isSameTimer(as: remote) {
            return TimerReconciliation(action: .keepLocal, serverAnswered: true)
        }
        return TimerReconciliation(action: .adoptServer, serverAnswered: true)
    }
}

/// Whether Stop may log the mirrored timer. Logging is only
/// safe when the server still holds that same timer (or when
/// this client started it and its start push never landed, so
/// the server legitimately has nothing). A mirror the server
/// no longer holds was already stopped elsewhere; logging it
/// again would double-count.
public enum TimerStopDecision: Equatable, Sendable {
    case log
    /// Already stopped (or replaced) elsewhere: clear the
    /// mirror, log nothing.
    case alreadyStoppedElsewhere
    /// Server unreachable: keep the timer running rather than
    /// risk a duplicate entry.
    case cannotVerify
}

public func timerStopDecision(local: TimerMirrorState,
                              server: TimerServerAnswer,
                              localStartPushFailed: Bool = false) -> TimerStopDecision {
    switch server {
    case .unreachable:
        return .cannotVerify
    case .stopped:
        return localStartPushFailed ? .log : .alreadyStoppedElsewhere
    case .running(let remote):
        // Identity for logging ignores the display label: the
        // same key/kind/start is the same timer even if one
        // client kept a label the server did not.
        let same = local.key == remote.key && local.kind == remote.kind
            && timerActivityStartMatches(local.startedAt, remote.startedAt)
        return same ? .log : .alreadyStoppedElsewhere
    }
}


// MARK: - Invariant: local state never authorizes a start
//
// A timer must never start because a local copy exists and the
// client has not yet learned it was ended. Only an explicit user
// start action in the current session may start one, and even then
// the client checks the server immediately before the PUT: a stale
// tap must not overwrite a timer started elsewhere, and an
// unreachable server means no start at all (no PUT, no Live
// Activity recreation from the mirror).

/// What an explicit Start tap may do once the server has been asked.
public enum TimerStartDecision: Equatable, Sendable {
    /// Server answered: nothing running. The explicit start may PUT.
    case mayStart
    /// Server answered: a timer is running. Adopt it; never PUT
    /// over it from a stale screen.
    case adoptRunning(TimerMirrorState)
    /// Server unreachable: nothing established, so no start, no PUT,
    /// no Live Activity recreation.
    case doNotStart
}

public func timerStartDecision(server: TimerServerAnswer) -> TimerStartDecision {
    switch server {
    case .stopped:
        return .mayStart
    case .running(let remote):
        return .adoptRunning(remote)
    case .unreachable:
        return .doNotStart
    }
}

/// Plain-words name for a client-app identifier; nil/unknown stays
/// "unknown app" rather than being guessed.
public func clientAppLabel(_ app: String?) -> String {
    switch app {
    case "commonplace-web": return "Commonplace web"
    case "commonplace-ios": return "Commonplace iOS"
    case "commonplace-mac": return "Commonplace Mac"
    case "timer-ios": return "Timer iOS"
    case "timer-mac": return "Timer Mac"
    case "widget": return "widget"
    case "shortcut": return "shortcut"
    case "api": return "API"
    case let other? where !other.isEmpty: return other
    default: return "unknown app"
    }
}

/// This client's provenance identity, derived from the bundle id so
/// every host app (Commonplace iOS/Mac, Timer iOS/Mac, widget)
/// identifies itself without per-call-site wiring.
public func clientAppID(bundleID: String?, isMac: Bool) -> String {
    switch bundleID {
    case "com.commonplacejv.app": return "commonplace-ios"
    case "com.commonplacejv.app.mac": return "commonplace-mac"
    case "com.commonplacejv.timer": return "timer-ios"
    case "com.commonplacejv.timer.mac": return "timer-mac"
    case "com.commonplacejv.app.widgets": return "widget"
    default: return isMac ? "commonplace-mac" : "commonplace-ios"
    }
}
