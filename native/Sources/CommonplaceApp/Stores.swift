import Combine
import Foundation
import SwiftUI
import CommonplaceKit
#if os(macOS)
import AppKit
#endif
#if canImport(ActivityKit)
import ActivityKit
#endif

// U14: AppState split into focused stores (plan §2.6, no wire
// change). AppState remains the coordinator the views already
// know — it owns one of each store, forwards their state, and
// re-emits their `objectWillChange` — so this is a code-move,
// not a view rewrite. Pure rules (pin overlay, entity cache,
// TTL, cancellation, MIME) live in the Kit's DataStoresCore.

// MARK: - Session

/// Server URL, username, auth flags, and the API client.
/// Server-switch *orchestration* (dropping every other store's
/// server-bound state) stays in AppState; this store only owns
/// the fields, their persistence, and the debounced switch hook.
@MainActor
final class SessionStore: ObservableObject {
    @Published var serverURLString: String {
        didSet {
            UserDefaults.standard.set(serverURLString, forKey: "serverURL")
            guard oldValue != serverURLString else { return }
            onServerURLEdited?()
        }
    }
    /// Standard-form port override (blank = port in base URL,
    /// else the scheme default).
    @Published var portOverrideString: String {
        didSet {
            UserDefaults.standard.set(portOverrideString, forKey: "serverPortOverride")
            guard oldValue != portOverrideString else { return }
            onServerURLEdited?()
        }
    }

    /// The standard server form, composed by the one Kit rule.
    var serverConfig: ServerURLConfig {
        ServerURLConfig(base: serverURLString, portOverride: portOverrideString)
    }

    /// Base + override as one comparable identity string.
    var serverIdentity: String {
        serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)
            + "\n" + portOverrideString.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    /// No stored username (#618): the fixed account name is sent
    /// internally; a previously edited wrong value must not break
    /// sign-in, so the old preference is deleted in init.
    var username: String { APIClient.fixedAccountUsername }
    @Published var isSignedIn = false
    @Published var authChecking = true
    @Published var authError: String?
    @Published var unreachable = false

    /// AppState installs the debounced server-switch here.
    var onServerURLEdited: (() -> Void)?

    init() {
        let stored = UserDefaults.standard.string(forKey: "serverURL")
        // Fresh install: no server entered yet (Kit ServerConfig
        // rule) — the unreachable gate's editable field is the
        // first-run setup prompt. No localhost is substituted.
        serverURLString = UITestConfig.serverURLString ?? stored ?? ""
        portOverrideString = UserDefaults.standard.string(forKey: "serverPortOverride") ?? ""
        // Upgrade cleanup (#618): drop any stored username.
        UserDefaults.standard.removeObject(forKey: "username")
    }

    private var cachedClient: (url: URL, client: APIClient)?
    var client: APIClient {
        let url = serverConfig.resolved?.apiURL
            ?? URL(string: "https://example.invalid/api")!
        if let cachedClient, cachedClient.url == url { return cachedClient.client }
        let made = APIClient(baseURL: url)
        cachedClient = (url, made)
        return made
    }

    /// The web app for this server (base + resolved port).
    var webURL: URL? { serverConfig.resolved?.webOrigin }

    func webURL(path: String) -> URL? {
        webURL?.appendingPathComponent(path)
    }
}

// MARK: - Preferences

/// Client-owned display preferences. Appearance is the OS
/// setting only (design-system v0.40): no stored theme override
/// is honored, and any `app_theme` left by an older build is
/// cleared on launch (#588). The theme mode survives only as
/// the UI-test seam's fixed appearance, in memory.
@MainActor
final class PrefsStore: ObservableObject {
    @Published var themeMode: String

    init() {
        UserDefaults.standard.removeObject(forKey: "app_theme")
        themeMode = UITestConfig.themeMode ?? "system"
    }

    var preferredColorScheme: ColorScheme? {
        switch themeMode {
        case "day": return .light
        case "night": return .dark
        default: return nil
        }
    }

}

// MARK: - Pins

/// Stars: optimistic queue + last-write-wins sync (web
/// pinned-items store). Both the server-confirmed list **and**
/// the pending queue persist, so an offline launch still shows
/// confirmed stars with queued changes on top, and an offline
/// star is never silently dropped.
@MainActor
final class PinStore: ObservableObject {
    @Published var pins: [PinItem] = []
    @Published var lastPinError: String?

    /// Installed by AppState (avoids a store->AppState cycle).
    var clientProvider: (() -> APIClient)?
    /// Transport failures flip the app's unreachable banner;
    /// a successful sync clears it.
    var onTransportFailure: ((Bool) -> Void)?

    private let pinQueueKey = "pin_queue_v1"
    private let pinConfirmedKey = "pin_confirmed_v1"
    private var pinQueue: [PinSyncOp] = []
    private var pinSyncInFlight = false
    private var pinSyncAgain = false

    private var client: APIClient {
        // Pre-wiring transient only; inert host, never localhost.
        clientProvider?() ?? APIClient(baseURL: URL(string: "https://example.invalid/api")!)
    }

    init() {
        if let data = UserDefaults.standard.data(forKey: pinQueueKey),
           let queue = try? JSONDecoder().decode([PinSyncOp].self, from: data) {
            pinQueue = queue
        }
        if let data = UserDefaults.standard.data(forKey: pinConfirmedKey),
           let confirmed = try? JSONDecoder().decode([PinItem].self, from: data) {
            pins = applyPinOps(confirmed: confirmed, queue: pinQueue)
        }
    }

    /// Server switch: stars belong to the old server.
    func resetForServerSwitch() {
        pins = []
        pinQueue = []
        persistPinQueue()
        UserDefaults.standard.removeObject(forKey: pinConfirmedKey)
    }

    func queuePin(type: String, id: String, label: String?, href: String?) {
        pinQueue.removeAll { $0.type == type && $0.id == id }
        pinQueue.append(PinSyncOp(op: "pin", type: type, id: id, label: label, href: href,
                                  at: Date().timeIntervalSince1970 * 1000))
        persistPinQueue()
        pins = rebuiltPins()
        Task { await syncPinQueue() }
    }

    func queueUnpin(type: String, id: String) {
        pinQueue.removeAll { $0.type == type && $0.id == id }
        pinQueue.append(PinSyncOp(op: "unpin", type: type, id: id,
                                  at: Date().timeIntervalSince1970 * 1000))
        persistPinQueue()
        pins = rebuiltPins()
        Task { await syncPinQueue() }
    }

    /// Visible pins = persisted confirmed list + queue overlay.
    /// (The pre-split code overlaid onto the already-overlaid
    /// `pins`; rebuilding from confirmed is the same result
    /// without relying on that coincidence.)
    private func rebuiltPins() -> [PinItem] {
        let confirmed: [PinItem]
        if let data = UserDefaults.standard.data(forKey: pinConfirmedKey),
           let decoded = try? JSONDecoder().decode([PinItem].self, from: data) {
            confirmed = decoded
        } else {
            confirmed = pins.filter { $0.pending != true }
        }
        return applyPinOps(confirmed: confirmed, queue: pinQueue)
    }

    private func persistPinQueue() {
        if let data = try? JSONEncoder().encode(pinQueue) {
            UserDefaults.standard.set(data, forKey: pinQueueKey)
        }
    }

    func syncPinQueue() async {
        if pinSyncInFlight { pinSyncAgain = true; return }
        pinSyncInFlight = true
        defer { pinSyncInFlight = false }
        repeat {
            pinSyncAgain = false
            let sent = pinQueue
            do {
                let confirmed = try await client.syncPins(sent)
                // Drop exactly the ops sent; ops queued during the flight stay.
                let sentKeys = Set(sent.map { "\($0.op)|\($0.type)|\($0.id)|\($0.at ?? 0)" })
                pinQueue.removeAll { sentKeys.contains("\($0.op)|\($0.type)|\($0.id)|\($0.at ?? 0)") }
                persistPinQueue()
                if let data = try? JSONEncoder().encode(confirmed) {
                    UserDefaults.standard.set(data, forKey: pinConfirmedKey)
                }
                let rebuilt = applyPinOps(confirmed: confirmed, queue: pinQueue)
                if silentShouldPublish(old: pins, new: rebuilt) {
                    pins = rebuilt
                }
                onTransportFailure?(false)
                lastPinError = nil
            } catch let error as APIError {
                if case .transport = error {
                    onTransportFailure?(true)
                } else {
                    lastPinError = "Star sync failed — will retry."
                }
                break
            } catch {
                // Cancellation is silent: the queue stays queued
                // and no error is recorded (never "unreachable").
                if isCancellation(error) { break }
                lastPinError = "Star sync failed — will retry."
                break
            }
        } while pinSyncAgain
    }

    func refreshPins() async {
        await syncPinQueue()
    }
}

// MARK: - Timer

/// The one shared running timer (server-owned, mirrored here).
/// The 5-second poll and the `pushedTimerIdentity` reconciliation
/// are moved verbatim from the pre-split AppState — do not
/// "improve" them in passing; another client stopping the timer
/// must read as stopped, not resurrect on the next poll.
@MainActor
final class TimerStore: ObservableObject {
    @Published var timerSubjectKey: String? { didSet { refreshMenuBarText() } }
    @Published var timerSubjectLabel: String? { didSet { refreshMenuBarText() } }
    @Published var timerKind = "writing"
    @Published var timerStartedAt: Date? { didSet { refreshMenuBarText() } }
    /// Which application started the mirrored timer; nil = unknown.
    @Published var timerStartedBy: String?
    /// Minutes logged today (all kinds), shown next to the timer.
    @Published var todayTotalMinutes: Int = 0 { didSet { refreshMenuBarText() } }
    /// Menu-bar label text (#566), kept current here so the
    /// MenuBarExtra label is a plain Label over stored text:
    /// a custom label view (state + timer publishers + task)
    /// never materialized as a status item at all.
    @Published private(set) var menuBarText = "Timer"
    private var menuTicker: Timer?

    private func refreshMenuBarText() {
        if let at = timerStartedAt {
            let elapsed = formatElapsed(Date().timeIntervalSince(at) * 1000)
            let subject = menuBarShortSubject
            menuBarText = subject.isEmpty ? elapsed : "\(subject) \(elapsed)"
            if menuTicker == nil {
                menuTicker = Timer.scheduledTimer(
                    withTimeInterval: 1, repeats: true
                ) { [weak self] _ in
                    Task { @MainActor in self?.refreshMenuBarText() }
                }
            }
        } else {
            menuTicker?.invalidate()
            menuTicker = nil
            menuBarText = todayTotalMinutes > 0
                ? formatMinutes(todayTotalMinutes) : "Timer"
        }
    }

    private var menuBarShortSubject: String {
        // No pile-name prefix in the bar ("Piece: X" -> "X"): the
        // 18-char cap needs the characters for the value, and
        // the popover still shows the full label.
        let label = timerSubjectKey.map {
            menuBarSubjectLabel(timeSubjectLabel(key: $0, pinLabel: timerSubjectLabel))
        } ?? ""
        return label.count > 18 ? String(label.prefix(17)) + "…" : label
    }
    /// The local day (`yyyy-MM-dd`) `todayTotalMinutes` belongs to
    /// (#443): the total is zeroed the moment the day rolls over,
    /// rather than yesterday's number lingering in the menu bar
    /// until a new timer happens to run.
    private var todayTotalDay: String?
    private var dayObservers: [NSObjectProtocol] = []

    var clientProvider: (() -> APIClient)?
    var isSignedInProvider: (() -> Bool)?
    /// Pinned time-subject label for the stop path (PinStore).
    var pinLabelProvider: ((String) -> String?)?
    var showErrorToast: ((String) -> Void)?
    /// Widget snapshot publish (AppState owns the snapshot).
    var onSnapshotNeeded: (() -> Void)?

    /// Start PUT / clear DELETE currently in flight, serialized
    /// in enqueue order. Sync and Stop await it before reading
    /// the server, so a poll GET can never land ahead of our own
    /// write and re-adopt a just-discarded timer (or clear a
    /// just-started one).
    private var timerMutationTask: Task<Void, Never>?
    /// This client started the mirrored timer and its start PUT
    /// failed: the server legitimately has no timer, so a
    /// server-empty sync retries the push instead of clearing
    /// the mirror, and Stop still logs the minutes.
    private var localStartPushFailed = false
    /// A discard whose DELETE failed, by identity: if a later
    /// sync finds that same timer still on the server it
    /// retries the DELETE instead of re-adopting the timer the
    /// user already discarded here.
    private var pendingClear: TimerMirrorState?

    private var localMirror: TimerMirrorState? {
        guard let key = timerSubjectKey, let at = timerStartedAt else { return nil }
        return TimerMirrorState(key: key, label: timerSubjectLabel,
                                kind: timerKind, startedAt: at,
                                startedBy: timerStartedBy)
    }

    private func enqueueTimerMutation(_ operation: @escaping @MainActor () async -> Void) {
        let previous = timerMutationTask
        timerMutationTask = Task {
            await previous?.value
            await operation()
        }
    }

    /// One `GET time/timer`, classified for the Kit
    /// reconciliation. An unparseable start time establishes
    /// nothing, exactly like a transport failure.
    private func fetchServerTimerAnswer() async -> TimerServerAnswer {
        do {
            guard let remote = try await client.runningTimer() else { return .stopped }
            guard let at = parseServerISO8601(remote.startedAt) else { return .unreachable }
            return .running(TimerMirrorState(key: remote.key, label: remote.label,
                                             kind: remote.kind, startedAt: at,
                                             startedBy: remote.startedBy))
        } catch {
            return .unreachable
        }
    }

    private var client: APIClient {
        // Pre-wiring transient only; inert host, never localhost.
        clientProvider?() ?? APIClient(baseURL: URL(string: "https://example.invalid/api")!)
    }
    private var isSignedIn: Bool { isSignedInProvider?() ?? false }

    var timerIsRunning: Bool { timerStartedAt != nil }

    init() {
        if let data = UserDefaults.standard.data(forKey: "time_timer_v1"),
           let obj = try? JSONDecoder().decode([String: String].self, from: data),
           let key = obj["key"], let kind = obj["kind"],
           let at = obj["startedAt"], let date = parseServerISO8601(at) {
            timerSubjectKey = key
            timerSubjectLabel = obj["label"]
            timerKind = kind
            timerStartedAt = date
            timerStartedBy = obj["startedBy"]
            localStartPushFailed = obj["unpushed"] == "1"
        }
        // #443: midnight (and waking up the next day, which can
        // carry a machine past it) refreshes the today's total
        // even while no polling task is running. The store lives
        // for the app's lifetime, so the tokens are never removed.
        let refresh: @Sendable (Notification) -> Void = { [weak self] _ in
            Task { @MainActor in await self?.refreshTodayTotal() }
        }
        refreshMenuBarText()
        // The menu bar lives even with no window open (#566):
        // the poll that keeps the mirror current is owned here,
        // not by any view's lifetime. Idempotent start.
        startTimerPolling()
        dayObservers.append(NotificationCenter.default.addObserver(
            forName: .NSCalendarDayChanged, object: nil, queue: .main, using: refresh))
        #if os(macOS)
        dayObservers.append(NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main, using: refresh))
        #endif
    }

    /// Server switch: the persisted timer belongs to the old server.
    func resetForServerSwitch() {
        timerMutationTask?.cancel()
        timerMutationTask = nil
        localStartPushFailed = false
        pendingClear = nil
        timerSubjectKey = nil
        timerSubjectLabel = nil
        timerStartedAt = nil
        timerStartedBy = nil
        todayTotalMinutes = 0
        todayTotalDay = nil
        UserDefaults.standard.removeObject(forKey: "time_timer_v1")
    }

    func persistTimer() {
        guard let key = timerSubjectKey, let at = timerStartedAt else { return }
        let s = formatServerISO8601(at)
        var obj = ["key": key, "kind": timerKind, "startedAt": s]
        if let label = timerSubjectLabel { obj["label"] = label }
        if let timerStartedBy { obj["startedBy"] = timerStartedBy }
        if localStartPushFailed { obj["unpushed"] = "1" }
        if let data = try? JSONEncoder().encode(obj) {
            UserDefaults.standard.set(data, forKey: "time_timer_v1")
        }
    }

    /// The ONE validated stop path (U12; web `stopTimer`), used by
    /// the Time page, the sidebar timer, the menu-bar extra and
    /// Cmd+Shift+T. Resolves through the Kit subject service
    /// (recents refreshed here so a recent's title/ids are exact),
    /// checks a pile/work subject still exists, and only clears
    /// the timer after the entry saves. Returns the error to
    /// show — and also toasts it — or nil on success; a failed
    /// stop keeps the timer running. The subject's display label
    /// never enters the entry title (web sends only the recent's
    /// own title).
    @discardableResult
    func stopAndLogTimer(source: String? = nil) async -> String? {
        guard let key = timerSubjectKey, let at = timerStartedAt,
              let mirror = localMirror else { return nil }
        // Phantom-stop guard: a mirror the server no longer
        // holds was already stopped on another client, and
        // logging it here would double-count. Verify against
        // the server before logging anything; our own start
        // PUT (if still in flight) lands first.
        await timerMutationTask?.value
        // The timer may have been cleared while awaiting.
        guard timerStartedAt == at, timerSubjectKey == key else { return nil }
        switch timerStopDecision(local: mirror,
                                 server: await fetchServerTimerAnswer(),
                                 localStartPushFailed: localStartPushFailed) {
        case .alreadyStoppedElsewhere:
            // Adopt whatever the server actually holds (or its
            // absence) and log nothing.
            await syncRunningTimer()
            return nil
        case .cannotVerify:
            return timerStopFailed("Could not check the server timer, so nothing was logged. The timer is still running; try Stop again when the server is reachable.")
        case .log:
            break
        }
        // Entries cap at 1440 minutes (#418): past 24 hours Stop
        // refuses instead of logging, exactly as the web now does.
        // Discard stays the way out; real minutes go in by hand.
        let elapsedMinutes = max(1, Int((Date().timeIntervalSince(at) / 60).rounded()))
        if elapsedMinutes > 1440 {
            return timerStopFailed("This timer ran \(formatMinutes(elapsedMinutes)) — past 24 hours, so it cannot be logged as one entry (entries cap at 24 hours). Discard it and log the real minutes below.")
        }
        let recents = (try? await client.recentSubjects(limit: 20)) ?? []
        // For title subjects the label kept at Start IS the
        // original-case title; for pile/work it never feeds the
        // entry title (the recent's own title does, via resolve).
        let pinLabel = pinLabelProvider?(key)
            ?? (key.hasPrefix("title:") ? timerSubjectLabel : nil)
        guard let subject = resolveTimeSubject(key: key, recents: recents, pinLabel: pinLabel),
              subject.pileId != nil || subject.workId != nil || subject.title != nil else {
            return timerStopFailed("Pick what this time was for first.")
        }
        if let pileId = subject.pileId {
            do { _ = try await client.pile(id: pileId) }
            catch {
                if isCancellation(error) { return nil }
                return timerStopFailed("That pile is gone; pick something else.")
            }
        }
        if let workId = subject.workId {
            do { _ = try await client.work(id: workId) }
            catch {
                if isCancellation(error) { return nil }
                return timerStopFailed("That work is gone; pick something else.")
            }
        }
        // The whole entry belongs to the day the timer started, so
        // a timer that crosses midnight does not move last night's
        // minutes into the new day's total.
        let body = TimeEntryBody(title: subject.title, pile: subject.pileId, work: subject.workId,
                                 kind: timerKind, minutes: elapsedMinutes, date: localDayString(at),
                                 startedAt: formatServerISO8601(at), endedAt: formatServerISO8601(Date()),
                                 startedBy: timerStartedBy,
                                 endedBy: source ?? APIClient.clientApp)
        do {
            _ = try await client.createTimeEntry(body, trigger: "stop", clientApp: source)
        } catch {
            if isCancellation(error) { return nil }
            return timerStopFailed(serverMessage(error) ?? "Could not save that entry.")
        }
        clearTimer(trigger: "stop", source: source)
        await refreshTodayTotal()
        return nil
    }

    private func timerStopFailed(_ message: String) -> String {
        showErrorToast?(message)
        return message
    }

    /// The server's own error text, when the failure carries one
    /// (web: `e.response.data.message`).
    private func serverMessage(_ error: Error) -> String? {
        guard let api = error as? APIError else { return nil }
        switch api {
        case .unauthorized(let m), .forbidden(let m), .notFound(let m),
             .clientError(_, let m), .serverError(_, let m):
            return m
        case .decoding, .transport:
            return nil
        }
    }

    func clearTimer(clearServer: Bool = true, trigger: String = "discard",
                    source: String? = nil) {
        let discarded = localMirror
        timerSubjectKey = nil
        timerSubjectLabel = nil
        timerStartedAt = nil
        timerStartedBy = nil
        localStartPushFailed = false
        UserDefaults.standard.removeObject(forKey: "time_timer_v1")
        if clearServer {
            let client = self.client
            enqueueTimerMutation { [weak self] in
                do {
                    try await client.clearRunningTimer(
                        expectedStartedAt: discarded.map { formatServerISO8601($0.startedAt) },
                        trigger: trigger, clientApp: source)
                    if self?.pendingClear == discarded { self?.pendingClear = nil }
                } catch {
                    // Remember the discard so the next sync
                    // retries it instead of re-adopting the
                    // timer as if it had restarted.
                    self?.pendingClear = discarded
                }
            }
        }
        onSnapshotNeeded?()
        syncLiveActivity()
    }

    /// Start refuses while a timer is running (web `startTimerFor`
    /// guards on `timerStartedAt !== null`); switching subjects
    /// stops-and-logs first (menu-bar recents do exactly that).
    ///
    /// Invariant: only this explicit start action may start a
    /// timer, and only after the server confirms nothing is
    /// running (`timerStartDecision`). A stale screen adopts the
    /// running timer instead of overwriting it; an unreachable
    /// server means no start and no PUT. The mirror is optimistic
    /// for responsiveness and rolled back if the server check or
    /// the PUT refuses.
    func startTimer(key: String, kind: String, label: String? = nil,
                    trigger: String = "explicit-start", source: String? = nil) {
        guard timerStartedAt == nil else { return }
        let startedBy = source ?? APIClient.clientApp
        timerSubjectKey = key
        timerSubjectLabel = label
        timerKind = kind
        timerStartedAt = Date()
        timerStartedBy = startedBy
        localStartPushFailed = false
        persistTimer()
        let started = timerStartedAt!
        let client = self.client
        enqueueTimerMutation { [weak self] in
            guard let self else { return }
            switch timerStartDecision(server: await self.fetchServerTimerAnswer()) {
            case .adoptRunning(let remote):
                // Already running elsewhere: adopt it, never PUT
                // over it from this stale screen.
                self.timerSubjectKey = remote.key
                self.timerSubjectLabel = remote.label
                self.timerKind = remote.kind
                self.timerStartedAt = remote.startedAt
                self.timerStartedBy = remote.startedBy
                self.persistTimer()
                self.onSnapshotNeeded?()
                self.syncLiveActivity()
                self.showErrorToast?(
                    "A timer is already running (started by \(clientAppLabel(remote.startedBy))). Stop or discard it first.")
            case .doNotStart:
                // Server unreachable: no start, no PUT, no Live
                // Activity from a local copy.
                if self.timerStartedAt == started {
                    self.clearTimer(clearServer: false)
                    self.showErrorToast?(
                        "Could not check the server timer, so nothing was started.")
                }
            case .mayStart:
                do {
                    try await client.setRunningTimer(
                        RunningTimerState(key: key, kind: kind, label: label,
                                          startedAt: formatServerISO8601(started),
                                          startedBy: startedBy),
                        trigger: trigger, clientApp: source)
                    self.onSnapshotNeeded?()
                    self.syncLiveActivity()
                } catch {
                    // Refused (409: another timer won) or unreachable:
                    // the local copy must not pretend to be running.
                    // Adopt the server's truth directly (not via
                    // syncRunningTimer, which awaits this mutation).
                    if case .running(let remote) = await self.fetchServerTimerAnswer() {
                        self.timerSubjectKey = remote.key
                        self.timerSubjectLabel = remote.label
                        self.timerKind = remote.kind
                        self.timerStartedAt = remote.startedAt
                        self.timerStartedBy = remote.startedBy
                        self.persistTimer()
                        self.onSnapshotNeeded?()
                        self.syncLiveActivity()
                    } else if self.timerStartedAt == started {
                        self.clearTimer(clearServer: false)
                    }
                }
            }
        }
        // No widget/Live Activity publish until the server confirms
        // the start: a local copy alone must not paint a running
        // timer anywhere.
    }

    private var timerPollTask: Task<Void, Never>?

    /// Poll the shared timer every 5s so a timer started/stopped on
    /// another client (web, phone, Mac) shows up here without a relaunch.
    func startTimerPolling() {
        guard timerPollTask == nil else { return }
        timerPollTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                if Task.isCancelled { break }
                let synced = await syncRunningTimer()
                // A day rollover also refreshes (#443): the poll
                // keeps running across sleep, so within seconds of
                // waking on a new day the menu bar drops yesterday.
                if synced || todayTotalDay != localDayString() {
                    await refreshTodayTotal()
                }
            }
            timerPollTask = nil
        }
    }

    /// Reconcile with the server's running timer. Returns true
    /// when local timer state changed. The server is the source
    /// of truth (#417): its timer replaces the local copy, and
    /// its absence drops the local copy instead of pushing a
    /// stale mirror back up. Transport failures change nothing.
    @discardableResult
    func syncRunningTimer() async -> Bool {
        await syncRunningTimerDetailed().changed
    }

    /// As `syncRunningTimer`, plus whether the server actually
    /// answered. Foreground resync needs the distinction: the
    /// Live Activity may only be re-asserted from the mirror
    /// after a server answer, never from a stale mirror while
    /// the server is unreachable on wake (the phantom restart).
    func syncRunningTimerDetailed() async -> (changed: Bool, serverAnswered: Bool) {
        guard isSignedIn else { return (false, false) }
        // Our own start PUT / clear DELETE lands before the
        // read, so the answer can never predate our write.
        await timerMutationTask?.value
        let answer = await fetchServerTimerAnswer()

        // A discard whose DELETE failed: the server still
        // holding that exact timer means retry the DELETE, not
        // re-adopt a timer the user already threw away here.
        if let pendingClear {
            switch answer {
            case .running(let remote) where remote.isSameTimer(as: pendingClear):
                do {
                    try await client.clearRunningTimer(
                        expectedStartedAt: formatServerISO8601(pendingClear.startedAt),
                        trigger: "discard-retry")
                    self.pendingClear = nil
                } catch {
                    // Still pending; the next sync retries.
                }
                if localMirror?.isSameTimer(as: pendingClear) == true {
                    clearTimer(clearServer: false)
                    return (true, true)
                }
                return (false, true)
            case .stopped:
                self.pendingClear = nil
            case .running:
                // A different timer now: the discard is moot.
                self.pendingClear = nil
            case .unreachable:
                break
            }
        }

        let result = reconcileTimer(local: localMirror, server: answer)
        switch result.action {
        case .adoptServer:
            guard case .running(let remote) = answer else { return (false, result.serverAnswered) }
            timerSubjectKey = remote.key
            timerSubjectLabel = remote.label
            timerKind = remote.kind
            timerStartedAt = remote.startedAt
            timerStartedBy = remote.startedBy
            localStartPushFailed = false
            persistTimer()
            onSnapshotNeeded?()
            syncLiveActivity()
            return (true, true)
        case .clearLocal:
            // Server has no timer: the local copy is a stale
            // mirror of one stopped or discarded elsewhere (or an
            // old unpushed start). Invariant: local state never
            // authorizes a start — drop it (#417), never PUT it
            // back up.
            clearTimer(clearServer: false)
            return (true, true)
        case .keepLocal:
            if case .running = answer { localStartPushFailed = false }
            return (false, result.serverAnswered)
        }
    }

    /// Today's logged total for the menu bar / timer displays.
    func refreshTodayTotal() async {
        // Zero a stale day's total first (#443), signed in or not
        // and whether the fetch below succeeds: yesterday's number
        // is never the right thing to show today.
        let today = localDayString()
        if todayTotalDay != today {
            todayTotalDay = today
            todayTotalMinutes = 0
        }
        guard isSignedIn else { return }
        if let summary = try? await client.timeSummary(date: today) {
            // A fetch straddling midnight reports on the day it
            // asked about; drop it if that day is already over.
            guard localDayString() == today else { return }
            todayTotalMinutes = summary.daily?.totalMinutes ?? 0
        }
    }

    // MARK: Live Activity

    #if os(iOS)
    private var liveActivityId: String?
    private var liveActivitySyncTask: Task<Void, Never>?

    /// Keep the Live Activity in step with the local timer state.
    /// Reconciliation is serialized: a newer sync cancels the one
    /// in flight, and a cancelled sync re-checks the timer after
    /// every ActivityKit await. Without that, overlapping
    /// foreground/poll syncs could end each other's activities or
    /// resurrect one for a timer that had already stopped. A
    /// restart with a new start time still ends the old activity
    /// and recreates it (its `startedAt` is immutable attributes).
    func syncLiveActivity() {
        guard #available(iOS 16.2, *) else { return }
        let startedAt = timerStartedAt
        let kind = timerKind
        let startedBy = timerStartedBy
        var label = ""
        if startedAt != nil {
            label = timerSubjectLabel
                ?? timeSubjectLabel(key: timerSubjectKey ?? "",
                                    pinLabel: timerSubjectLabel)
        }
        liveActivitySyncTask?.cancel()
        liveActivitySyncTask = Task {
            await reconcileLiveActivity(startedAt: startedAt, kind: kind, label: label,
                                        startedBy: startedBy)
            if !Task.isCancelled { liveActivitySyncTask = nil }
        }
    }

    private func liveActivityStillWants(_ startedAt: Date?) -> Bool {
        guard !Task.isCancelled else { return false }
        switch (startedAt, timerStartedAt) {
        case (nil, nil):
            return true
        case let (wanted?, current?):
            return timerActivityStartMatches(wanted, current)
        default:
            return false
        }
    }

    private func reconcileLiveActivity(startedAt: Date?, kind: String, label: String,
                                       startedBy: String?) async {
        guard #available(iOS 16.2, *) else { return }
        guard liveActivityStillWants(startedAt) else { return }
        if startedAt != nil && !ActivityAuthorizationInfo().areActivitiesEnabled {
            Log.widgets.notice("Live Activities are disabled for Commonplace in Settings")
            return
        }
        let activities = Activity<TimerActivityAttributes>.activities
        if let startedAt {
            // Stale at start + 24h: entries cap at 24 hours
            // (#418), so past that the activity can only be a
            // phantom or an unloggable timer, never a live one
            // the user can still stop-and-log as one entry.
            let state = TimerActivityAttributes.ContentState(kind: kind, label: label,
                                                             startedBy: startedBy)
            if let existing = activities.first(where: {
                timerActivityStartMatches($0.attributes.startedAt, startedAt)
            }) {
                liveActivityId = existing.id
                for activity in activities where activity.id != existing.id {
                    await activity.end(nil, dismissalPolicy: .immediate)
                    guard liveActivityStillWants(startedAt) else { return }
                }
                await existing.update(ActivityContent(state: state,
                                staleDate: startedAt.addingTimeInterval(24 * 60 * 60)))
                return
            }
            for activity in activities {
                await activity.end(nil, dismissalPolicy: .immediate)
                guard liveActivityStillWants(startedAt) else { return }
            }
            guard liveActivityStillWants(startedAt) else { return }
            do {
                let activity = try Activity.request(
                    attributes: TimerActivityAttributes(startedAt: startedAt),
                    content: ActivityContent(state: state,
                                staleDate: startedAt.addingTimeInterval(24 * 60 * 60)))
                liveActivityId = activity.id
            } catch {
                Log.widgets.error("Live Activity could not start: \(error.localizedDescription, privacy: .public)")
                liveActivityId = nil
            }
        } else {
            for activity in activities {
                await activity.end(nil, dismissalPolicy: .immediate)
                guard liveActivityStillWants(nil) else { return }
            }
            liveActivityId = nil
        }
    }
    #else
    func syncLiveActivity() {}
    #endif
}

// MARK: - Entities

/// The entity cache (Kit EntityCache) as an observable store:
/// lists upsert what they fetch, details upsert what they save,
/// deletes remove — so an edit propagates to every list/detail
/// already on screen without a refetch (the U14 staleness fix).
/// `revision` bumps on every mutation so observers that only
/// watch AppState still re-render freshened rows.
@MainActor
final class EntityStore: ObservableObject {
    @Published private(set) var cache = EntityCache()
    @Published private(set) var revision = 0

    func upsert(_ notes: [Note]) {
        guard !notes.isEmpty else { return }
        cache.upsert(notes)
        revision += 1
    }

    func upsert(_ note: Note) { upsert([note]) }

    func remove(noteId: String) {
        cache.remove(noteId: noteId)
        revision += 1
    }

    func removeAll() {
        cache.removeAll()
        revision += 1
    }

    func note(id: String) -> Note? { cache.note(id: id) }

    func freshened(_ notes: [Note]) -> [Note] { cache.freshened(notes) }

    func freshened(_ note: Note) -> Note { cache.freshened(note) }
}
