import Combine
import Foundation
import SwiftUI
import CommonplaceKit
#if canImport(WidgetKit)
import WidgetKit
#endif

/// One toast (web site/Toast.tsx): kind + message, auto-dismiss.
struct ToastItem: Identifiable, Equatable {
    enum Kind { case error, success, info }
    let id = UUID()
    var kind: Kind
    var message: String
}

/// Coordinator over the U14 stores (Stores.swift): session,
/// preferences, pins, timer, entities. Views keep talking to
/// `state.*` exactly as before the split — every forwarded
/// property below reads/writes its owning store, and each
/// store's `objectWillChange` is re-emitted here so existing
/// `@EnvironmentObject var state: AppState` observations fire.
/// What stays here: toasts, the router, server-switch
/// orchestration, the sidebar stats/recents TTL caches, nick
/// memoization, the widget snapshot, and login warmup.
@MainActor
final class AppState: ObservableObject {
    let session = SessionStore()
    let prefs = PrefsStore()
    let pinStore = PinStore()
    let timerStore = TimerStore()
    let entities = EntityStore()
    let networkMonitor = NetworkMonitor()

    var networkIsReachable: Bool { networkMonitor.isReachable }

    private var storeCancellables = Set<AnyCancellable>()
    private var serverResetTask: Task<Void, Never>?

    /// The URL the current session/caches belong to. Enter in the
    /// Server URL field only switches (and signs out) when the URL
    /// actually changed — submitting it unchanged must not log out.
    private var appliedServerURLString = ""

    // MARK: Forwarded session state

    var serverURLString: String {
        get { session.serverURLString }
        set { session.serverURLString = newValue }
    }
    var portOverrideString: String {
        get { session.portOverrideString }
        set { session.portOverrideString = newValue }
    }
    var serverConfig: ServerURLConfig { session.serverConfig }
    var serverIdentity: String { session.serverIdentity }
    /// Fixed internal account name; never user input (#618/#619).
    var username: String { session.username }
    var isSignedIn: Bool {
        get { session.isSignedIn }
        set { session.isSignedIn = newValue }
    }
    var authChecking: Bool {
        get { session.authChecking }
        set { session.authChecking = newValue }
    }
    var authError: String? {
        get { session.authError }
        set { session.authError = newValue }
    }
    var unreachable: Bool {
        get { session.unreachable }
        set { session.unreachable = newValue }
    }
    var client: APIClient { session.client }
    var webURL: URL? { session.webURL }
    func webURL(path: String) -> URL? { session.webURL(path: path) }

    // MARK: Forwarded preferences

    var themeMode: String {
        get { prefs.themeMode }
        set { prefs.themeMode = newValue }
    }
    var preferredColorScheme: ColorScheme? { prefs.preferredColorScheme }

    // MARK: Forwarded pins

    var pins: [PinItem] {
        get { pinStore.pins }
        set { pinStore.pins = newValue }
    }
    var lastPinError: String? { pinStore.lastPinError }
    func queuePin(type: String, id: String, label: String?, href: String?) {
        pinStore.queuePin(type: type, id: id, label: label, href: href)
    }
    func queueUnpin(type: String, id: String) { pinStore.queueUnpin(type: type, id: id) }
    func syncPinQueue() async { await pinStore.syncPinQueue() }
    func refreshPins() async { await pinStore.refreshPins() }

    // MARK: Forwarded timer

    var timerSubjectKey: String? {
        get { timerStore.timerSubjectKey }
        set { timerStore.timerSubjectKey = newValue }
    }
    var timerSubjectLabel: String? {
        get { timerStore.timerSubjectLabel }
        set { timerStore.timerSubjectLabel = newValue }
    }
    var timerKind: String {
        get { timerStore.timerKind }
        set { timerStore.timerKind = newValue }
    }
    var timerStartedAt: Date? {
        get { timerStore.timerStartedAt }
        set { timerStore.timerStartedAt = newValue }
    }
    var timerStartedBy: String? { timerStore.timerStartedBy }
    var todayTotalMinutes: Int { timerStore.todayTotalMinutes }
    var timerIsRunning: Bool { timerStore.timerIsRunning }
    var menuBarText: String { timerStore.menuBarText }
    func persistTimer() { timerStore.persistTimer() }
    @discardableResult
    func stopAndLogTimer(source: String? = nil) async -> String? {
        await timerStore.stopAndLogTimer(source: source)
    }
    func clearTimer(clearServer: Bool = true) { timerStore.clearTimer(clearServer: clearServer) }
    func startTimer(key: String, kind: String, label: String? = nil,
                    trigger: String = "explicit-start", source: String? = nil) {
        timerStore.startTimer(key: key, kind: kind, label: label,
                              trigger: trigger, source: source)
    }
    func startTimerPolling() { timerStore.startTimerPolling() }

    // MARK: Silent sidebar poll (#543/#544)
    //
    // One 45s loop for the app-wide sidebar surfaces (pins,
    // recents, counts, maintenance dot): the contract's first
    // native surface set. Publish-only-on-change happens in the
    // refresh functions themselves; failures are silent and keep
    // the stale values; cycles never overlap (one task, serial
    // awaits). Per-list/detail surfaces adopt the same Kit gate
    // as they are wired.
    private var sidebarPollTask: Task<Void, Never>?
    private var lastSidebarPollAt: Date?
    /// Fed by the shells' scenePhase; hidden apps skip cycles.
    private var appIsActive = true

    func setAppActive(_ active: Bool) { appIsActive = active }

    func startSilentSidebarPoll() {
        guard sidebarPollTask == nil else { return }
        sidebarPollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                guard let self, !Task.isCancelled else { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: self.appIsActive && self.isSignedIn,
                        lastRunAt: self.lastSidebarPollAt),
                    now: Date())
                if blocked != nil { continue }
                self.lastSidebarPollAt = Date()
                await self.refreshPins()
                await self.refreshCounts()
                await self.refreshRecents()
                await self.refreshMaintenancePending()
            }
            self?.sidebarPollTask = nil
        }
    }
    @discardableResult
    func syncRunningTimer() async -> Bool { await timerStore.syncRunningTimer() }
    func syncRunningTimerDetailed() async -> (changed: Bool, serverAnswered: Bool) {
        await timerStore.syncRunningTimerDetailed()
    }
    func refreshTodayTotal() async { await timerStore.refreshTodayTotal() }
    func syncLiveActivity() { timerStore.syncLiveActivity() }

    // MARK: Spotlight

    private var spotlightIndexedAt: Date? {
        get {
            let t = UserDefaults.standard.double(forKey: "spotlightIndexedAt")
            return t > 0 ? Date(timeIntervalSince1970: t) : nil
        }
        set {
            if let newValue {
                UserDefaults.standard.set(newValue.timeIntervalSince1970, forKey: "spotlightIndexedAt")
            } else {
                UserDefaults.standard.removeObject(forKey: "spotlightIndexedAt")
            }
        }
    }

    func refreshSpotlightIndexIfStale() {
        guard isSignedIn else { return }
        if let at = spotlightIndexedAt, Date().timeIntervalSince(at) < 6 * 3600 { return }
        Task {
            if await SpotlightIndexer.refresh(client: client) {
                spotlightIndexedAt = Date()
            }
        }
    }

    func clearSpotlightIndex() {
        spotlightIndexedAt = nil
        SpotlightIndexer.clear()
    }

    /// One pending App Shortcut ask, run now that the app is in
    /// front and signed in. Cleared before running so it fires
    /// exactly once even if the action re-enters foreground code.
    func consumePendingShortcutAction() {
        guard isSignedIn,
              let data = UserDefaults.standard.data(forKey: PendingShortcutAction.defaultsKey),
              let pending = try? JSONDecoder().decode(PendingShortcutAction.self, from: data)
        else { return }
        UserDefaults.standard.removeObject(forKey: PendingShortcutAction.defaultsKey)
        switch pending.action {
        case "new-note":
            quickBarOpen = false
            helpOpen = false
            router.requestNewNote()
        case "search":
            // Home-screen Search lands on the Search section
            // root, not wherever its stack was left.
            quickBarOpen = false
            helpOpen = false
            router.stacks[.search] = []
            router.navigate(to: .search)
        case "recent":
            // Home-screen Recent is the Notes home (recent
            // list) at its root.
            quickBarOpen = false
            helpOpen = false
            router.stacks[.notes] = []
            router.navigate(to: .notes)
        case "quick-search":
            quickBarOpen = true
        case "review":
            router.navigate(to: .flip)
        case "start-timer":
            // A queued shortcut is an explicit ask, but it may be
            // stale by consumption time: startTimer checks the
            // server immediately before any PUT and adopts a
            // running timer instead of overwriting it. The queued
            // ask itself never authorizes a start on its own.
            if let key = pending.subjectKey {
                startTimer(key: key, kind: pending.kind ?? "reading",
                           label: pending.subjectLabel,
                           trigger: "shortcut", source: "shortcut")
            }
        case "stop-timer":
            Task { await stopAndLogTimer(source: "shortcut") }
        default:
            break
        }
    }

    // MARK: Toasts

    /// ToastHost items (web Toast): the one error/success surface.
    /// APIClient's error delegate feeds API failures in here;
    /// surfaces add explicit toasts (web double-surfacing kept).
    @Published var toasts: [ToastItem] = []
    private var toastTimers: [UUID: Task<Void, Never>] = [:]

    func showToast(_ kind: ToastItem.Kind, _ message: String) {
        // Coalesce an identical live toast (polls repeat the same
        // transport error; the web stacks them, native refreshes).
        if let existing = toasts.first(where: { $0.kind == kind && $0.message == message }) {
            toastTimers[existing.id]?.cancel()
            armToastDismiss(existing.id)
            return
        }
        let item = ToastItem(kind: kind, message: message)
        toasts.append(item)
        armToastDismiss(item.id)
    }

    private func armToastDismiss(_ id: UUID) {
        toastTimers[id] = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if !Task.isCancelled { self.dismissToast(id) }
        }
    }

    func dismissToast(_ id: UUID) {
        toastTimers[id]?.cancel()
        toastTimers[id] = nil
        toasts.removeAll { $0.id == id }
    }

    /// The one router (plan §2.5/U5): sections + per-section
    /// stacks + the exact pending route restored after login.
    /// Injected beside `state` as its own environment object.
    let router = AppRouter()

    // MARK: Sidebar caches (5-min stale-while-revalidate)

    /// Open (pending) maintenance tasks, for the sidebar dot.
    @Published var maintenancePending: Int = 0
    /// Library totals shown grey beside sidebar sections.
    @Published var counts: StatsCounts?
    /// Sidebar recents (web Sidebar: 15 recent ideas + piles).
    @Published var recentIdeasList: [Idea] = []
    @Published var recentPiles: [Pile] = []
    private var countsFetchedAt: Date?
    private var recentsFetchedAt: Date?

    /// Manual refresh asks (Mac refresh button, #431): shells
    /// key their detail stack's identity on this so the current
    /// view is rebuilt and re-fetched, and sidebar data resyncs
    /// alongside, like a foreground resync without the TTL.
    @Published var refreshToken = 0

    func requestRefresh() {
        refreshToken += 1
        guard isSignedIn else { return }
        Task { await refreshNotesWidgetSnapshot() }
        Task { await refreshPins() }
        countsFetchedAt = nil
        recentsFetchedAt = nil
        refreshCountsIfStale()
        refreshRecentsIfStale()
        Task { await refreshMaintenancePending() }
    }

    /// Quick-bar overlay visibility (Cmd+K).
    @Published var quickBarOpen = false
    /// Quick app navigation overlay (#613).
    @Published var appNavOpen = false
    /// Keyboard-shortcuts help overlay (? / Ctrl+/).
    @Published var helpOpen = false
    /// Settings sheet for the pre-auth gates (login + unreachable):
    /// the in-app Settings section is unreachable until signed in,
    /// so a fresh install with no server entered could never fix
    /// its Server URL. The sheet hosts the same SettingsView;
    /// once signed in, the section/route remains the one host.
    @Published var settingsPresented = false

    /// Cmd+. / Ctrl+[ — the web's Escape substitutes.
    func escapeShortcut() {
        if helpOpen { helpOpen = false }
        else if appNavOpen { appNavOpen = false }
        else if quickBarOpen { quickBarOpen = false }
    }

    /// Last unfiltered recent-notes page, so returning to the Notes
    /// section shows instantly instead of re-querying from scratch.
    var recentNotesCache: [Note] = []

    init() {
        appliedServerURLString = session.serverIdentity
        // Migration: older builds kept the session cookie in the
        // App Group widget snapshot. Move it to the Keychain once
        // and scrub the snapshot copy.
        #if os(iOS)
        if var legacy = TimerWidgetSnapshot.load(), let jwt = legacy.jwt, !jwt.isEmpty {
            if WidgetSharing.sessionKeychain.load() == nil {
                WidgetSharing.sessionKeychain.save(jwt)
            }
            legacy.jwt = nil
            legacy.save()
        }
        #endif
        // Re-emit every store's changes as our own so views
        // observing only AppState keep re-rendering.
        session.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &storeCancellables)
        prefs.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &storeCancellables)
        pinStore.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &storeCancellables)
        timerStore.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &storeCancellables)
        entities.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &storeCancellables)
        // Store dependencies (closures, no AppState cycles).
        session.onServerURLEdited = { [weak self] in
            guard let self else { return }
            // Everything server-bound belongs to the OLD server.
            // Debounced so typing the URL doesn't reset mid-word.
            self.serverResetTask?.cancel()
            self.serverResetTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 800_000_000)
                if !Task.isCancelled { self.applyServerSwitch() }
            }
        }
        pinStore.clientProvider = { [weak self] in
            self?.client ?? APIClient(baseURL: URL(string: "https://example.invalid/api")!)
        }
        pinStore.onTransportFailure = { [weak self] failed in self?.unreachable = failed }
        timerStore.clientProvider = { [weak self] in
            self?.client ?? APIClient(baseURL: URL(string: "https://example.invalid/api")!)
        }
        timerStore.isSignedInProvider = { [weak self] in self?.isSignedIn ?? false }
        timerStore.pinLabelProvider = { [weak self] key in
            self?.pins.first { $0.type == "time" && $0.id == key }?.label
        }
        timerStore.showErrorToast = { [weak self] message in self?.showToast(.error, message) }
        timerStore.onSnapshotNeeded = { [weak self] in self?.publishWidgetSnapshot() }
        // API error delegate → ToastHost (the interceptor analog).
        APIClient.errorReporter = { [weak self] error in
            guard let message = toastMessage(for: error) else { return }
            Task { @MainActor in self?.showToast(.error, message) }
        }
    }

    // MARK: Server switch

    /// The server changed: drop everything cached from the old one and
    /// require a fresh sign-in. No network calls against either server.
    /// Cookies for the old host are purged so its `jwt` can never
    /// ride to the new server (or linger in the widget snapshot).
    func resetServerBoundState() {
        if let oldBase = appliedServerURLString.split(separator: "\n").first,
           let old = ServerURLConfig(base: String(oldBase)).resolved?.apiURL
            ?? URL(string: String(oldBase)) {
            APIClient.purgeCookies(for: old)
        }
        WidgetSharing.sessionKeychain.delete()
        timerStore.resetForServerSwitch()
        counts = nil
        countsFetchedAt = nil
        recentIdeasList = []
        recentPiles = []
        recentsFetchedAt = nil
        nickMemo = [:]
        Task { await nickInFlight.removeAll() }
        entities.removeAll()
        recentNotesCache = []
        pinStore.resetForServerSwitch()
        isSignedIn = false
        // The verdicts below belong to the OLD server: clearing
        // them drops the unreachable gate so the login form (with
        // its Server URL field) shows for the new server instead
        // of trapping a fresh install behind Retry-forever.
        unreachable = false
        authError = nil
        publishWidgetSnapshot()
    }

    /// Settings/Login submitted the URL: switch now, not after the debounce.
    func applyServerSwitch() {
        let submitted = serverIdentity
        guard submitted != appliedServerURLString else { return }
        serverResetTask?.cancel()
        resetServerBoundState()
        appliedServerURLString = submitted
    }

    // MARK: Nicks (memoized + one in-flight fetch per entity)

    private var nickMemo: [String: String] = [:]
    private let nickInFlight = InFlightCache<String>()

    /// The standard nick fetch for entity pages (nil on any
    /// failure). Concurrent callers share one request; a failed
    /// fetch is evicted, never memoized, so a later caller retries.
    func nick(type: String, id: String) async -> String? {
        let cacheKey = "\(type):\(id)"
        if let cached = nickMemo[cacheKey] { return cached }
        let client = self.client
        let value = await nickInFlight.value(for: cacheKey) {
            (try? await client.nickFor(type: type, id: id))?.key
        }
        if let value { nickMemo[cacheKey] = value }
        return value
    }

    // MARK: Sidebar refresh + mutation invalidation

    /// Refresh the open-maintenance count behind the sidebar dot.
    func refreshMaintenancePending() async {
        guard isSignedIn else { return }
        if let tasks = try? await client.maintenanceList() {
            let fresh = tasks.filter { $0.pending == true }.count
            if silentShouldPublish(old: maintenancePending, new: fresh) {
                maintenancePending = fresh
            }
        }
    }

    /// Refresh library totals for the sidebar counts.
    func refreshCounts() async {
        guard isSignedIn else { return }
        if let fresh = try? await client.stats() {
            if silentShouldPublish(old: counts, new: fresh) {
                counts = fresh
            }
            countsFetchedAt = Date()
        }
    }

    /// Stale-while-revalidate (plan §2.6): cached counts paint
    /// immediately; only a stale (>5 min) cache revalidates.
    func refreshCountsIfStale() {
        guard isSignedIn, sidebarCacheIsStale(fetchedAt: countsFetchedAt) else { return }
        Task { await refreshCounts() }
    }

    /// Sidebar recent ideas/piles (web Sidebar, 15 each).
    func refreshRecents() async {
        guard isSignedIn else { return }
        async let ideas = try? client.recentIdeas()
        async let piles = try? client.recentPilesList()
        var landed = false
        if let ideas = await ideas {
            let fresh = Array(ideas.prefix(15))
            if silentShouldPublish(old: recentIdeasList, new: fresh) {
                recentIdeasList = fresh
            }
            landed = true
        }
        if let piles = await piles {
            let fresh = Array(piles.prefix(15))
            if silentShouldPublish(old: recentPiles, new: fresh) {
                recentPiles = fresh
            }
            landed = true
        }
        if landed { recentsFetchedAt = Date() }
    }

    func refreshRecentsIfStale() {
        guard isSignedIn, sidebarCacheIsStale(fetchedAt: recentsFetchedAt) else { return }
        Task { await refreshRecents() }
    }

    /// A mutation landed (note/entity create, edit, delete):
    /// counts/recents/totals are stale by definition. The TTL
    /// timestamps clear and one revalidation runs now; views
    /// never wait on it.
    func invalidateLibraryData() {
        countsFetchedAt = nil
        recentsFetchedAt = nil
        guard isSignedIn else { return }
        Task {
            await refreshCounts()
            await refreshRecents()
        }
    }

    /// Foreground/focus resync (plan §2.6): pins always, sidebar
    /// caches only when stale.
    func resyncOnForeground() {
        guard isSignedIn else { return }
        // Server first, Live Activity second. A timer stopped
        // on another client while this app was backgrounded
        // leaves a stale local mirror; reconciling the Live
        // Activity from that mirror before asking the server
        // visibly restarted the stopped timer on return. Only
        // a server answer may re-assert the mirror — when the
        // server is unreachable on wake, the existing activity
        // is left exactly as it is. Pending shortcuts run
        // after the sync too, so a queued start/stop acts on
        // the server's timer, not the stale mirror.
        Task {
            let result = await syncRunningTimerDetailed()
            if result.serverAnswered {
                // Reconcile even when the server timer and
                // local mirror already agree: an app update,
                // relaunch, or a timer started from the widget
                // can leave no Live Activity behind for an
                // otherwise unchanged running timer.
                syncLiveActivity()
            }
            consumePendingShortcutAction()
        }
        Task { await refreshPins() }
        Task { await refreshNotesWidgetSnapshot() }
        refreshSpotlightIndexIfStale()
        refreshCountsIfStale()
        refreshRecentsIfStale()
    }

    // MARK: Opened-counts (best-effort, silent)

    func recordOpened(noteId: String) async {
        _ = try? await client.recordNoteOpened(id: noteId)
    }

    func recordOpened(workId: String) async {
        _ = try? await client.recordWorkOpened(id: workId)
    }

    // MARK: Widgets

    /// Capture the live session cookie into the Keychain (the
    /// session's durable store), clearing it when signed out so
    /// logout/change-password never leave a stale session behind.
    func captureSession() {
        if isSignedIn {
            WidgetSharing.sessionKeychain.save(client.sessionCookieValue())
        } else {
            WidgetSharing.sessionKeychain.delete()
        }
    }

    /// Write the widget snapshot (server, recents, running timer)
    /// into the App Group and refresh widget timelines. No secret
    /// rides along — widgets read the session from the Keychain;
    /// any legacy snapshot JWT is scrubbed by this write.
    /// `includeRunningTimer: false` refreshes server/recents but
    /// leaves the snapshot's running-timer fields untouched —
    /// used before the timer has been synced, so a stale local
    /// mirror is never published as current.
    func publishWidgetSnapshot(recents: [WidgetRecent]? = nil,
                               includeRunningTimer: Bool = true) {
        captureSession()
        #if os(iOS)
        var snap = TimerWidgetSnapshot.load()
            ?? TimerWidgetSnapshot(serverURL: serverURLString)
        snap.serverURL = serverURLString
        snap.portOverride = portOverrideString.isEmpty ? nil : portOverrideString
        snap.jwt = nil
        if let recents { snap.recents = recents }
        if includeRunningTimer {
            snap.runningKey = timerSubjectKey
            snap.runningLabel = timerSubjectLabel
            snap.runningKind = timerStartedAt == nil ? nil : timerKind
            snap.runningStartedAt = timerStartedAt.map { ISO8601DateFormatter().string(from: $0) }
            snap.runningStartedBy = timerStartedAt == nil ? nil : timerStartedBy
        }
        snap.save()
        WidgetCenter.shared.reloadAllTimelines()
        #endif
    }

    /// Notes widget snapshot: today's review deck first (the
    /// widget rotates it hourly and can rate from the home
    /// screen), then the latest notes. Display strings are
    /// flattened here so the extension only renders.
    /// A rating made in the app leaves the widget deck at once,
    /// without waiting for the next snapshot refresh.
    func removeFromNotesWidgetSnapshot(noteId: String) {
        #if os(iOS)
        guard var snapshot = NotesWidgetSnapshot.load() else { return }
        let before = snapshot.reviewNotes.count
        snapshot.removeReviewNote(id: noteId)
        guard snapshot.reviewNotes.count != before else { return }
        snapshot.save()
        WidgetCenter.shared.reloadTimelines(ofKind: "NotesHomeWidget")
        #endif
    }

    func refreshNotesWidgetSnapshot() async {
        #if os(iOS)
        guard isSignedIn else { return }
        _ = await NotesWidgetRefresher.refresh(client: client)
        _ = await PilesWidgetRefresher.refresh(client: client)
        #endif
    }

    // MARK: Session check + warmup

    func validateSession() async {
        guard session.serverConfig.resolved != nil else {
            // First run: no server entered yet, so there is
            // nothing to validate. Show the setup gate (its
            // field is the prompt) without any network attempt.
            unreachable = true
            authChecking = false
            return
        }
        authChecking = true
        defer { authChecking = false }
        client.installSessionCookie(WidgetSharing.sessionKeychain.load())
        do {
            try await client.validateSession()
            isSignedIn = true
            // Session only: the local timer mirror has not been
            // synced yet on a cold launch, and publishing it
            // would re-assert a timer stopped elsewhere into
            // the widget. Warmup publishes the full snapshot
            // after `syncRunningTimer()`.
            publishWidgetSnapshot(includeRunningTimer: false)
            authError = nil
            unreachable = false
        } catch let error as APIError {
            // Web validateAuth: only a real 401 goes to login; a
            // cold 5xx / transport failure is "unreachable", so a
            // signed-in user is never sent to log in again.
            switch authCheckOutcome(for: error) {
            case .unreachable:
                unreachable = true
            case .signedOut:
                WidgetSharing.sessionKeychain.delete()
                // The server answered (401), so it IS reachable:
                // drop the unreachable gate and show the login form.
                unreachable = false
                // Save the exact location (route top of stack), not
                // just "notes" — sign-in restores it verbatim.
                if isSignedIn { router.saveCurrentAsPending() }
                isSignedIn = false
                authError = "Signed out — log in again."
            }
        } catch {
            // Cancellation is silent — never "unreachable".
            if isCancellation(error) { return }
            unreachable = true
        }
    }

    /// Post-login warmup (U11): everything the shell shows first —
    /// stars, sidebar counts/recents, the maintenance dot, and the
    /// shared timer (+ its 5s poll). One owner so cold launch and
    /// a fresh login warm exactly the same state.
    func warmupAfterLogin() async {
        guard isSignedIn else { return }
        await refreshPins()
        await refreshCounts()
        await refreshRecents()
        await refreshMaintenancePending()
        let timerSync = await syncRunningTimerDetailed()
        if timerSync.serverAnswered { syncLiveActivity() }
        // Unreachable: leave the snapshot's timer fields as
        // they are rather than re-asserting the stale mirror.
        publishWidgetSnapshot(includeRunningTimer: timerSync.serverAnswered)
        await refreshTodayTotal()
        await refreshNotesWidgetSnapshot()
        refreshSpotlightIndexIfStale()
        startTimerPolling()
        startSilentSidebarPoll()
        consumePendingShortcutAction()
    }
}
