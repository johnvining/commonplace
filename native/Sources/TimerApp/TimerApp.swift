import CommonplaceKit
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Timer: the separate, dead-simple app for the Commonplace
/// timer component. One screen: the current (server-shared)
/// timer with start/stop, and today's logged total. It talks to
/// the existing timer endpoints through CommonplaceKit
/// (`time/timer`, `time/`, `time/summary`,
/// `time/recent-subjects`), so a timer started here is the same
/// timer the web, Commonplace, and menu bar see.
///
/// Style is the Commonplace design system (DS in
/// DesignSystem.swift), copied because the targets share only
/// CommonplaceKit: 20pt content margin, standard 28pt buttons,
/// edit inputs, hairlines, one blue accent.
enum TDS {
    static func dynamic(light: (Double, Double, Double),
                        dark: (Double, Double, Double)) -> Color {
        #if os(iOS)
        return Color(UIColor { traits in
            let c = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        })
        #elseif os(macOS)
        return Color(NSColor(name: nil) { appearance in
            let c = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        })
        #else
        return Color(red: light.0, green: light.1, blue: light.2)
        #endif
    }

    static let background = dynamic(light: (0.984, 0.984, 0.980),
                                    dark: (0.067, 0.071, 0.078))
    static let surface = dynamic(light: (1, 1, 1),
                                 dark: (0.090, 0.094, 0.106))
    static let hover = dynamic(light: (0.949, 0.949, 0.937),
                               dark: (0.114, 0.122, 0.137))
    /// The one blue accent.
    static let accent = dynamic(light: (0.145, 0.341, 0.788),
                                dark: (0.494, 0.643, 1.0))
    /// One left edge on iPhone/iPad/Mac.
    static let contentMargin: CGFloat = 20
    /// The shared 44pt header row, hairline included
    /// (DS.Layout.topbarHeight in the main app).
    static let topbarHeight: CGFloat = 44
    /// Right-aligned totals column, the main Time view's width.
    static let totalColumnWidth: CGFloat = 56
    static let ink = dynamic(light: (0.106, 0.106, 0.102),
                             dark: (0.894, 0.894, 0.878))
    static let muted = dynamic(light: (0.431, 0.431, 0.420),
                               dark: (0.608, 0.608, 0.588))
    static let hairline = dynamic(light: (0.906, 0.906, 0.890),
                                  dark: (0.149, 0.153, 0.165))
    static let danger = dynamic(light: (0.702, 0.149, 0.118),
                                dark: (0.949, 0.722, 0.710))
    static let disabledOpacity: Double = 0.45

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
    static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }
}

/// The one standard button (DSButtonStyle standard): height
/// 28, pad 0/10, 13/500 ink, 1px hairline, r5, hover ground
/// when pressed (or always, for the primary action, as the
/// selected state), disabled 0.45.
struct TimerButtonStyle: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(TDS.ui(13, weight: .medium))
            .foregroundStyle(TDS.ink)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .background(primary || configuration.isPressed
                        ? TDS.hover : Color.clear,
                        in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5)
                .strokeBorder(TDS.hairline, lineWidth: 1))
            .opacity(isEnabled ? 1 : TDS.disabledOpacity)
    }
}

extension APIError {
    var timerMessage: String? {
        switch self {
        case .unauthorized(let m), .forbidden(let m), .notFound(let m):
            return m
        case .clientError(_, let m), .serverError(_, let m):
            return m
        case .decoding(let m), .transport(let m):
            return m
        }
    }
}

/// Session + timer state. The server owns the running timer;
/// this mirrors it and polls every 5 seconds, like the main
/// app's TimerStore, so starting/stopping on another client
/// shows up here.
@MainActor
final class TimerState: ObservableObject {
    @Published var serverURLString: String {
        didSet { UserDefaults.standard.set(serverURLString, forKey: "serverURL") }
    }
    @Published var portOverrideString: String {
        didSet { UserDefaults.standard.set(portOverrideString, forKey: "serverPortOverride") }
    }

    /// The standard server form, composed by the one Kit rule.
    var serverConfig: ServerURLConfig {
        ServerURLConfig(base: serverURLString, portOverride: portOverrideString)
    }

    var serverIdentity: String {
        serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)
            + "\n" + portOverrideString.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The session's durable store.
    let sessionKeychain = SessionKeychain(service: "com.commonplacejv.timer")
    @Published var username: String {
        didSet { UserDefaults.standard.set(username, forKey: "username") }
    }
    @Published var isSignedIn = false { didSet { refreshMenuBarText() } }
    @Published var authChecking = true
    @Published var error: String?

    @Published var running: RunningTimerState? { didSet { refreshMenuBarText() } }
    /// Menu-bar label text, kept current here so the
    /// MenuBarExtra label text, kept current here (see #566).
    @Published private(set) var menuBarText = "Timer"
    private var menuTicker: Timer?

    private func refreshMenuBarText() {
        if isSignedIn, let at = startedAt {
            menuBarText = formatElapsed(Date().timeIntervalSince(at) * 1000)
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
            menuBarText = "Timer"
        }
    }
    @Published var todayTotalMinutes = 0
    @Published var todayReadingMinutes = 0
    @Published var weekTotalMinutes = 0
    @Published var weekReadingMinutes = 0
    @Published var weekWritingMinutes = 0
    @Published var todayWritingMinutes = 0
    @Published var recents: [RecentSubject] = []
    @Published var busy = false

    /// True only when a complete server URL has been entered.
    /// Until then the app stays on the sign-in/setup screen and
    /// makes no request — nothing falls back to a placeholder
    /// or localhost address (Kit ServerConfig rule).
    var hasServer: Bool { serverConfig.resolved != nil }

    private var cachedClient: (url: URL, client: APIClient)?
    var client: APIClient {
        // Callers gate on `hasServer`; the example.invalid base
        // is inert defense-in-depth so an ungated path can never
        // reach a real host with a half-typed address.
        let url = serverConfig.resolved?.apiURL
            ?? URL(string: "https://example.invalid/api")!
        if let cachedClient, cachedClient.url == url { return cachedClient.client }
        let made = APIClient(baseURL: url)
        cachedClient = (url, made)
        return made
    }

    var startedAt: Date? {
        running.flatMap { parseServerISO8601($0.startedAt) }
    }
    var isRunning: Bool { running != nil }
    var runningLabel: String {
        guard let running else { return "" }
        return timeSubjectLabel(key: running.key, recents: recents,
                                pinLabel: running.label)
    }

    init() {
        // Fresh install: no server yet. The login screen is the
        // first-run setup prompt (its field shows the format as
        // placeholder text, never as a saved value).
        serverURLString = UserDefaults.standard.string(forKey: "serverURL")
            ?? ""
        portOverrideString = UserDefaults.standard.string(forKey: "serverPortOverride")
            ?? ""
        username = UserDefaults.standard.string(forKey: "username")
            ?? "commonplace"
    }

    // MARK: Session

    func validateSession() async {
        guard hasServer else {
            // First run (or a cleared field): show setup, make
            // no request against any substituted address.
            isSignedIn = false
            error = nil
            authChecking = false
            return
        }
        authChecking = true
        client.installSessionCookie(sessionKeychain.load())
        do {
            try await client.validateSession()
            sessionKeychain.save(client.sessionCookieValue())
            isSignedIn = true
            error = nil
        } catch let apiError as APIError {
            if case .unauthorized = apiError {
                sessionKeychain.delete()
                isSignedIn = false
                error = nil
            } else {
                error = apiError.timerMessage
                    ?? "Could not reach the server."
            }
        } catch {
            self.error = "Could not reach the server."
        }
        authChecking = false
        if isSignedIn { await refreshAll() }
    }

    func signIn(password: String) async {
        guard hasServer else {
            error = "Set the server URL first."
            return
        }
        busy = true
        defer { busy = false }
        do {
            _ = try await client.login(username: username, password: password)
            sessionKeychain.save(client.sessionCookieValue())
            isSignedIn = true
            error = nil
            await refreshAll()
        } catch let apiError as APIError {
            error = apiError.timerMessage ?? "Sign in failed."
        } catch {
            self.error = "Sign in failed."
        }
    }

    func signOut() async {
        try? await client.logout()
        sessionKeychain.delete()
        if let base = serverConfig.resolved?.apiURL {
            APIClient.purgeCookies(for: base)
        }
        isSignedIn = false
        running = nil
        recents = []
        todayTotalMinutes = 0
        todayReadingMinutes = 0
        todayWritingMinutes = 0
        weekTotalMinutes = 0
        weekReadingMinutes = 0
        weekWritingMinutes = 0
    }

    /// Changing the server drops the old server's cookie and
    /// session, like the other apps' server switch.
    func applyServerChange(oldConfig: String) {
        guard oldConfig != serverIdentity else { return }
        if let oldBase = oldConfig.split(separator: "\n").first,
           let url = ServerURLConfig(base: String(oldBase)).resolved?.apiURL
            ?? URL(string: String(oldBase)) {
            APIClient.purgeCookies(for: url)
        }
        sessionKeychain.delete()
        isSignedIn = false
        running = nil
        error = nil
    }

    // MARK: Timer

    func refreshAll() async {
        await syncRunningTimer()
        await refreshTodayTotal()
        if let fetched = try? await client.recentSubjects(limit: 12) {
            recents = fetched
        }
    }

    /// Poll the shared timer (and today's total) every 5s.
    func startPolling() async {
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if Task.isCancelled || !isSignedIn { continue }
            await syncRunningTimer()
            await refreshTodayTotal()
        }
    }

    func syncRunningTimer() async {
        guard isSignedIn else { return }
        // Transport failure changes nothing; the server's answer
        // (timer or none) is the truth.
        do {
            running = try await client.runningTimer()
        } catch {
            // Keep the local mirror until the server answers.
        }
    }

    func refreshTodayTotal() async {
        guard isSignedIn else { return }
        let today = localDayString()
        if let summary = try? await client.timeSummary(date: today),
           localDayString() == today {
            todayTotalMinutes = summary.daily?.totalMinutes ?? 0
            todayReadingMinutes = summary.daily?.readingMinutes ?? 0
            todayWritingMinutes = summary.daily?.writingMinutes ?? 0
            weekTotalMinutes = summary.weekly?.totalMinutes ?? 0
            weekReadingMinutes = summary.weekly?.readingMinutes ?? 0
            weekWritingMinutes = summary.weekly?.writingMinutes ?? 0
        }
    }

    func start(key: String, kind: String, label: String?,
               trigger: String = "explicit-start") async {
        guard !isRunning, !busy else { return }
        busy = true
        defer { busy = false }
        // Invariant: only this explicit tap may start a timer, and
        // only after the server confirms nothing is running. A
        // stale screen adopts the running timer; an unreachable
        // server means no start and no PUT.
        let answer: TimerServerAnswer
        do {
            if let remote = try await client.runningTimer(),
               let at = parseServerISO8601(remote.startedAt) {
                answer = .running(TimerMirrorState(
                    key: remote.key, label: remote.label, kind: remote.kind,
                    startedAt: at, startedBy: remote.startedBy))
            } else {
                answer = .stopped
            }
        } catch {
            answer = .unreachable
        }
        switch timerStartDecision(server: answer) {
        case .adoptRunning:
            await syncRunningTimer()
            error = "A timer is already running (started by \(clientAppLabel(running?.startedBy))). Stop or discard it first."
            return
        case .doNotStart:
            error = "Could not check the server timer, so nothing was started."
            return
        case .mayStart:
            break
        }
        let timer = RunningTimerState(
            key: key, kind: kind, label: label,
            startedAt: formatServerISO8601(Date()),
            startedBy: APIClient.clientApp)
        do {
            try await client.setRunningTimer(timer, trigger: trigger)
            running = timer
            error = nil
        } catch let apiError as APIError {
            error = apiError.timerMessage ?? "Could not start the timer."
            await syncRunningTimer()
        } catch {
            self.error = "Could not start the timer."
            await syncRunningTimer()
        }
    }

    func start(title: String, kind: String) async {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        await start(key: TimeSubjectKey.titleKey(title: trimmed),
                    kind: kind, label: trimmed)
    }

    func start(recent: RecentSubject, fallbackKind: String) async {
        await start(key: recent.key,
                    kind: recent.kind ?? fallbackKind,
                    label: timeSubjectLabel(recent), trigger: "recents")
    }

    /// Stop and log, the same validated path as the main app:
    /// rounded minutes (min 1, entries cap at 24 hours), the
    /// subject resolved through recents, pile/work existence
    /// checked, the entry dated to the day the timer started,
    /// and the timer cleared only after the entry saves.
    func stopAndLog() async {
        guard let running, let at = startedAt, !busy else { return }
        let elapsedMinutes = max(1, Int((Date().timeIntervalSince(at) / 60).rounded()))
        if elapsedMinutes > 1440 {
            error = "This timer ran \(formatMinutes(elapsedMinutes)) — past 24 hours, so it cannot be logged as one entry (entries cap at 24 hours). Discard it and log the real minutes in Commonplace."
            return
        }
        busy = true
        defer { busy = false }
        let freshRecents = (try? await client.recentSubjects(limit: 20)) ?? recents
        recents = freshRecents
        let pinLabel = running.key.hasPrefix("title:") ? running.label : nil
        guard let subject = resolveTimeSubject(key: running.key,
                                               recents: freshRecents,
                                               pinLabel: pinLabel),
              subject.pileId != nil || subject.workId != nil || subject.title != nil
        else {
            error = "Pick what this time was for first."
            return
        }
        if let pileId = subject.pileId,
           (try? await client.pile(id: pileId)) == nil {
            error = "That pile is gone; pick something else."
            return
        }
        if let workId = subject.workId,
           (try? await client.work(id: workId)) == nil {
            error = "That work is gone; pick something else."
            return
        }
        let body = TimeEntryBody(
            title: subject.title, pile: subject.pileId, work: subject.workId,
            kind: running.kind, minutes: elapsedMinutes,
            date: localDayString(at),
            startedAt: formatServerISO8601(at),
            endedAt: formatServerISO8601(Date()),
            startedBy: running.startedBy,
            endedBy: APIClient.clientApp)
        do {
            _ = try await client.createTimeEntry(body, trigger: "stop")
        } catch let apiError as APIError {
            error = apiError.timerMessage ?? "Could not save that entry."
            return
        } catch {
            self.error = "Could not save that entry."
            return
        }
        error = nil
        self.running = nil
        try? await client.clearRunningTimer(
            expectedStartedAt: running.startedAt, trigger: "stop")
        await refreshAll()
    }

    /// Discard without logging.
    func discard() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let discarded = running
        running = nil
        error = nil
        try? await client.clearRunningTimer(
            expectedStartedAt: discarded?.startedAt, trigger: "discard")
        await refreshAll()
    }
}

@main
struct TimerApp: App {
    @StateObject private var state = TimerState()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup(id: "timer-main") {
            Group {
                if state.authChecking && !state.isSignedIn {
                    // No login flash for a signed-in user.
                    TDS.background
                } else if state.isSignedIn {
                    TimerView()
                } else {
                    TimerLoginView()
                }
            }
            .environmentObject(state)
            .transaction { $0.animation = nil }
            .frame(minWidth: 320, minHeight: 420)
            .task {
                await state.validateSession()
                await state.startPolling()
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active && state.isSignedIn {
                    Task { await state.refreshAll() }
                }
            }
        }
        #if os(macOS)
        .defaultSize(width: 420, height: 560)
        .commands {
            CommandGroup(replacing: .newItem) {}
        }
        #endif
        #if os(macOS)
        // Menu-bar presence (#528): elapsed at a glance, stop
        // or quick-start without raising the window. Starting
        // still goes through TimerState.start, so the
        // server-confirmed no-resurrection check applies here
        // exactly as in the window.
        MenuBarExtra {
            TimerMenuView()
                .environmentObject(state)
                .transaction { $0.animation = nil }
        } label: {
            TimerMenuLabel()
                .environmentObject(state)
        }
        .menuBarExtraStyle(.window)
        #endif
    }
}

#if os(macOS)

/// Status-item label: a bare Label over store-kept text,
/// observing through the environment (see #566: reading the
/// App @StateObject in the scene label closure binds a
/// phantom instance and renders icon-only).
private struct TimerMenuLabel: View {
    @EnvironmentObject var state: TimerState

    var body: some View {
        // Explicit stack: a SwiftUI Label resolves icon-only
        // in the menu-bar host (#566).
        HStack(spacing: 4) {
            Image(systemName: "timer")
            Text(state.menuBarText)
                .monospacedDigit()
        }
    }
}

private struct TimerMenuView: View {
    @EnvironmentObject var state: TimerState
    @Environment(\.openWindow) private var openWindow
    @State private var now = Date()
    private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !state.isSignedIn {
                Text("Sign in in the Timer window to use the timer.")
                    .font(TDS.ui(13))
                    .foregroundStyle(TDS.muted)
            } else if let at = state.startedAt {
                Text(formatElapsed(now.timeIntervalSince(at) * 1000))
                    .font(TDS.mono(28, weight: .semibold))
                    .foregroundStyle(TDS.accent)
                    .lineLimit(1)
                Text(state.runningLabel)
                    .font(TDS.ui(13, weight: .semibold))
                    .foregroundStyle(TDS.ink)
                    .lineLimit(1)
                HStack(spacing: 10) {
                    Button(state.busy ? "Stopping…" : "Stop") {
                        Task { await state.stopAndLog() }
                    }
                    .buttonStyle(TimerButtonStyle(primary: true))
                    .disabled(state.busy)
                    Button("Discard") { Task { await state.discard() } }
                        .buttonStyle(TimerButtonStyle())
                        .disabled(state.busy)
                }
            } else {
                Text("No timer running.")
                    .font(TDS.ui(13))
                    .foregroundStyle(TDS.muted)
                ForEach(Array(state.recents.prefix(5)), id: \.key) { recent in
                    Button {
                        Task { await state.start(recent: recent, fallbackKind: "writing") }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "play.fill")
                                .font(TDS.ui(10))
                                .foregroundStyle(TDS.accent)
                            Text(timeSubjectLabel(recent))
                                .font(TDS.ui(13))
                                .foregroundStyle(TDS.ink)
                                .lineLimit(1)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(state.busy)
                }
            }
            if state.isSignedIn {
                Divider().overlay(TDS.hairline)
                Text("today \(formatMinutes(state.todayTotalMinutes)) · week \(formatMinutes(state.weekTotalMinutes))")
                    .font(TDS.ui(12))
                    .foregroundStyle(TDS.muted)
                    .monospacedDigit()
                if let error = state.error {
                    Text(error)
                        .font(TDS.ui(12))
                        .foregroundStyle(TDS.danger)
                }
            }
            Button("Open Timer") { openWindow(id: "timer-main") }
                .buttonStyle(TimerButtonStyle())
        }
        .padding(14)
        .frame(width: 300, alignment: .leading)
        .background(TDS.background)
        .onReceive(ticker) { tick in
            if state.isRunning { now = tick }
        }
        .task { if state.isSignedIn { await state.refreshAll() } }
    }
}
#endif

struct TimerLoginView: View {
    @EnvironmentObject var state: TimerState
    @State private var password = ""
    @State private var serverAtFocus = ""
    @State private var testResult: String?
    @State private var testing = false
    @FocusState private var passwordFocused: Bool
    @FocusState private var serverFocused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Timer")
                    .font(TDS.ui(20, weight: .semibold))
                    .foregroundStyle(TDS.ink)
                field("Server URL") {
                    TextField(ServerURLConfig.placeholder, text: $state.serverURLString)
                        .font(TDS.mono(13))
                        .autocorrectionDisabled()
                        .focused($serverFocused)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        #endif
                        .onSubmit { state.applyServerChange(oldConfig: serverAtFocus) }
                }
                field("Port override (optional)") {
                    TextField("Port", text: $state.portOverrideString)
                        .font(TDS.mono(13))
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.numberPad)
                        #endif
                }
                switch state.serverConfig.resolve() {
                case .success(let resolved):
                    Text("Port \(resolved.effectivePort) · \(resolved.apiURL.absoluteString)")
                        .font(TDS.mono(12)).foregroundStyle(TDS.muted)
                case .failure(let problem) where state.serverConfig.isConfigured:
                    Text(problem.message)
                        .font(TDS.ui(12)).foregroundStyle(TDS.danger)
                case .failure:
                    EmptyView()
                }
                field("Username") {
                    TextField("Username", text: $state.username)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                }
                field("Password") {
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .focused($passwordFocused)
                        .onSubmit { signIn() }
                }
                if !state.hasServer {
                    Text("First time here? Set your server above, then sign in.")
                        .font(TDS.ui(12)).foregroundStyle(TDS.muted)
                }
                if let error = state.error {
                    Text(error).font(TDS.ui(12)).foregroundStyle(TDS.danger)
                }
                HStack(spacing: 6) {
                    Button(state.busy ? "Signing in…" : "Sign In") { signIn() }
                        .buttonStyle(TimerButtonStyle(primary: true))
                        .disabled(state.busy || password.isEmpty || !state.hasServer)
                    Button(testing ? "Testing…" : "Test connection") {
                        guard let resolved = state.serverConfig.resolved else { return }
                        testing = true
                        testResult = nil
                        Task {
                            testResult = await APIClient(baseURL: resolved.apiURL).testConnection().message
                            testing = false
                        }
                    }
                    .buttonStyle(TimerButtonStyle())
                    .disabled(testing || !state.hasServer)
                    Button("Reset") {
                        // The documented default is unconfigured.
                        state.serverURLString = ""
                        state.portOverrideString = ""
                        state.applyServerChange(oldConfig: serverAtFocus)
                        serverAtFocus = state.serverIdentity
                    }
                    .buttonStyle(TimerButtonStyle())
                    Spacer()
                }
                if let testResult {
                    Text(testResult).font(TDS.ui(12)).foregroundStyle(TDS.muted)
                }
            }
            .padding(24)
            .frame(maxWidth: 420, alignment: .leading)
            .background(TDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8)
                .strokeBorder(TDS.hairline, lineWidth: 1))
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(TDS.background)
        .onAppear {
            serverAtFocus = state.serverIdentity
            // First run starts in the server field; a returning
            // user with a saved server goes straight to password.
            if state.hasServer {
                passwordFocused = true
            } else {
                serverFocused = true
            }
        }
    }

    private func field<Content: View>(
        _ label: String, @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label.uppercased()).font(TDS.ui(12))
                .tracking(12 * 0.04)
                .foregroundStyle(TDS.muted)
            content()
                .textFieldStyle(.plain)
                .font(TDS.ui(14))
                .foregroundStyle(TDS.ink)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(TDS.background, in: RoundedRectangle(cornerRadius: 3))
                .overlay(RoundedRectangle(cornerRadius: 3)
                    .strokeBorder(TDS.hairline, lineWidth: 1))
        }
    }

    private func signIn() {
        state.applyServerChange(oldConfig: serverAtFocus)
        serverAtFocus = state.serverIdentity
        Task { await state.signIn(password: password) }
    }
}

/// The one screen: current timer (or start controls), with
/// today's totals as system details in the header.
struct TimerView: View {
    @EnvironmentObject var state: TimerState
    @State private var subject = ""
    @State private var kind = "writing"
    @State private var now = Date()
    // Typeahead (#553): the picked subject behind the field text.
    // Editing the text clears the pick (free text again), like
    // the web picker clearing its key on type.
    @State private var picked: TimeTypeaheadOption?
    @State private var picking = false
    @State private var highlight = 0
    @State private var serverHits: [RecentSubject] = []
    @State private var searchTask: Task<Void, Never>?
    @FocusState private var subjectFocused: Bool
    private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if state.isRunning {
                        runningCard
                    } else {
                        startCard
                        if !state.recents.isEmpty { recentsList }
                    }
                    if let error = state.error {
                        Text(error).font(TDS.ui(13)).foregroundStyle(TDS.danger)
                    }
                    totalsBlock
                }
                .padding(.horizontal, TDS.contentMargin)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .refreshable { await state.refreshAll() }
        }
        .background(TDS.background)
        .onReceive(ticker) { tick in
            if state.isRunning { now = tick }
        }
    }

    // The shared header (#552, #568): one 44pt row pinned above
    // the scroll, hairline included and confined to the content
    // edges. Lowercase brand at 15/600 with one glanceable
    // system detail beside it, the one global action right —
    // kind splits live in the totals block, not crammed in here.
    // The window title already says the product name at title
    // size, so the view never repeats it underneath.
    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("timer")
                .font(TDS.ui(15, weight: .semibold))
                .foregroundStyle(TDS.ink)
            Text(headerDetails)
                .font(TDS.ui(12))
                .foregroundStyle(TDS.muted)
                .monospacedDigit()
                .lineLimit(1)
            Spacer()
            Button("Sign Out") { Task { await state.signOut() } }
                .buttonStyle(.plain)
                .font(TDS.ui(13))
                .foregroundStyle(TDS.muted)
        }
        .frame(height: TDS.topbarHeight)
        .padding(.horizontal, TDS.contentMargin)
        .frame(maxWidth: .infinity)
        .background(TDS.background)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(TDS.hairline)
                .frame(height: 1)
                .padding(.horizontal, TDS.contentMargin)
        }
    }

    private var headerDetails: String {
        "today \(formatMinutes(state.todayTotalMinutes))"
    }

    // Today / this week on shared tracks (#568): the label
    // column and the right-aligned total column line up with
    // the recent rows above, so every total on the screen
    // shares one right edge. Kind splits sit muted between.
    private var totalsBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            totalRow("Today", total: state.todayTotalMinutes,
                     writing: state.todayWritingMinutes,
                     reading: state.todayReadingMinutes)
            totalRow("This week", total: state.weekTotalMinutes,
                     writing: state.weekWritingMinutes,
                     reading: state.weekReadingMinutes)
        }
        .padding(.top, 2)
    }

    private func totalRow(_ label: String, total: Int, writing: Int, reading: Int) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(label)
                .font(TDS.ui(13, weight: .semibold))
                .foregroundStyle(TDS.ink)
                .frame(width: 72, alignment: .leading)
            if total > 0 {
                Text("\(formatMinutes(writing)) writing · \(formatMinutes(reading)) reading")
                    .font(TDS.ui(12))
                    .foregroundStyle(TDS.muted)
                    .monospacedDigit()
                    .lineLimit(1)
            }
            Spacer()
            Text(formatMinutes(total))
                .font(TDS.ui(13, weight: .semibold))
                .foregroundStyle(TDS.ink)
                .monospacedDigit()
                .frame(minWidth: TDS.totalColumnWidth, alignment: .trailing)
        }
    }

    private var runningCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let at = state.startedAt {
                Text(formatElapsed(now.timeIntervalSince(at) * 1000))
                    .font(TDS.mono(56, weight: .semibold))
                    .foregroundStyle(TDS.accent)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
            Text(state.runningLabel)
                .font(TDS.ui(15, weight: .semibold))
                .foregroundStyle(TDS.ink)
            Text("\(state.running?.kind.capitalized ?? "") · started \(startedTimeText) by \(clientAppLabel(state.running?.startedBy))")
                .font(TDS.ui(13))
                .foregroundStyle(TDS.muted)
            HStack(spacing: 10) {
                Button(state.busy ? "Stopping…" : "Stop") {
                    Task { await state.stopAndLog() }
                }
                .buttonStyle(TimerButtonStyle(primary: true))
                .disabled(state.busy)
                .keyboardShortcut(.return, modifiers: [])
                Button("Discard") { Task { await state.discard() } }
                    .buttonStyle(TimerButtonStyle())
                    .disabled(state.busy)
                    .help("Discard the running timer without logging it")
            }
            .padding(.top, 6)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(TDS.surface, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8)
            .strokeBorder(TDS.hairline, lineWidth: 1))
    }

    private var startedTimeText: String {
        guard let at = state.startedAt else { return "" }
        let formatter = DateFormatter()
        formatter.timeStyle = .short
        formatter.dateStyle = .none
        return formatter.string(from: at)
    }

    private var startCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("No timer running.")
                .font(TDS.ui(13))
                .foregroundStyle(TDS.muted)
            TextField("What is this time for?", text: $subject)
                .textFieldStyle(.plain)
                .font(TDS.ui(13))
                .foregroundStyle(TDS.ink)
                .autocorrectionDisabled()
                .focused($subjectFocused)
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(TDS.background, in: RoundedRectangle(cornerRadius: 3))
                .overlay(RoundedRectangle(cornerRadius: 3)
                    .strokeBorder(TDS.hairline, lineWidth: 1))
                .onChange(of: subjectFocused) { _, focused in
                    // Open on focus; close only on pick / Escape /
                    // start, so tapping a row cannot lose the
                    // panel to the focus change first.
                    if focused { picking = true }
                }
                .onChange(of: subject) { _, text in
                    if let picked, text != picked.label { self.picked = nil }
                    highlight = 0
                    scheduleSearch()
                }
                .onKeyPress(phases: .down) { press in
                    let options = typeaheadOptions
                    if press.key == .downArrow {
                        guard !options.isEmpty else { return .ignored }
                        picking = true
                        highlight = min(options.count - 1, highlight + 1)
                        return .handled
                    }
                    if press.key == .upArrow {
                        guard !options.isEmpty else { return .ignored }
                        highlight = max(0, highlight - 1)
                        return .handled
                    }
                    if press.key == .escape, picking {
                        picking = false
                        return .handled
                    }
                    if press.key == .return, picking,
                       options.indices.contains(highlight) {
                        pick(options[highlight])
                        return .handled
                    }
                    return .ignored
                }
                .onSubmit { startTyped() }
                // Suggestions overlay the controls below instead
                // of pushing them down: no layout shift (#553).
                .overlay(alignment: .topLeading) {
                    if picking { suggestionPanel.offset(y: 32) }
                }
                .zIndex(1)
            // Full-width controls on one 28pt track (#568): the
            // segmented kind takes every point the primary action
            // does not, and Start sits directly beside it — no
            // fixed 220pt segment with the button stranded at
            // the far edge. Both edges stay flush with the field
            // above at any window width.
            HStack(spacing: 10) {
                Picker("Kind", selection: $kind) {
                    Text("Writing").tag("writing")
                    Text("Reading").tag("reading")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(maxWidth: .infinity)
                Button(state.busy ? "Starting…" : "Start") { startTyped() }
                    .buttonStyle(TimerButtonStyle(primary: true))
                    .disabled(state.busy
                        || subject.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(TDS.surface, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8)
            .strokeBorder(TDS.hairline, lineWidth: 1))
    }

    // MARK: - Typeahead (#553)

    private var typeaheadOptions: [TimeTypeaheadOption] {
        timeTypeaheadOptions(query: subject, recents: state.recents,
                             serverHits: serverHits)
    }

    private var suggestionPanel: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(typeaheadOptions.enumerated()), id: \.offset) { idx, option in
                Button { pick(option) } label: {
                    HStack(spacing: 0) {
                        if idx == highlight {
                            Rectangle().fill(TDS.accent).frame(width: 2)
                        }
                        Text(option.display)
                            .font(TDS.ui(13))
                            .foregroundStyle(option.isTypedName ? TDS.accent : TDS.ink)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 8).padding(.vertical, 5)
                    }
                    .background(idx == highlight ? TDS.hover : Color.clear)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .focusable(false)
                #if os(macOS)
                .onHover { if $0 { highlight = idx } }
                #endif
            }
            if typeaheadOptions.isEmpty {
                Text("No matches — type a name and press Enter.")
                    .font(TDS.ui(13))
                    .foregroundStyle(TDS.muted)
                    .padding(.horizontal, 8).padding(.vertical, 5)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(TDS.surface, in: RoundedRectangle(cornerRadius: 3))
        .overlay(RoundedRectangle(cornerRadius: 3)
            .strokeBorder(TDS.hairline, lineWidth: 1))
        .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
    }

    /// Fills the field with the clean label and keeps the key
    /// behind it (web `pickTimerSubject`); a picked recent also
    /// carries its kind, like tapping it in the list below.
    private func pick(_ option: TimeTypeaheadOption) {
        picked = option
        subject = option.label
        if let recent = state.recents.first(where: { $0.key == option.key }),
           let recentKind = recent.kind {
            kind = recentKind
        }
        picking = false
    }

    /// Debounced pile/work search (≥2 chars, 250ms — web and
    /// the main Time picker's profile). Recents filter locally
    /// in `timeTypeaheadOptions` meanwhile.
    private func scheduleSearch() {
        searchTask?.cancel()
        let query = subject.trimmingCharacters(in: .whitespaces)
        guard picked == nil, query.count >= 2 else { serverHits = []; return }
        let client = state.client
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if Task.isCancelled { return }
            async let piles = (try? await client.autocompletePiles(query)) ?? []
            async let works = (try? await client.autocompleteWorks(query)) ?? []
            let (pp, ww) = await (piles, works)
            if Task.isCancelled { return }
            let hits =
                pp.compactMap { p in p._id.map { RecentSubject(key: "pile:\($0)", pile: .init(id: $0, name: p.name)) } } +
                ww.compactMap { w in w._id.map { RecentSubject(key: "work:\($0)", work: .init(id: $0, name: w.name)) } }
            await MainActor.run { serverHits = hits }
        }
    }

    private func startTyped() {
        picking = false
        if let picked {
            let option = picked
            let startKind = kind
            Task {
                await state.start(key: option.key, kind: startKind,
                                  label: option.label, trigger: "typeahead")
                if state.isRunning { subject = ""; self.picked = nil }
            }
            return
        }
        let title = subject
        Task {
            await state.start(title: title, kind: kind)
            if state.isRunning { subject = "" }
        }
    }

    // Recent rows (#568): the name owns the first line, kind and
    // span drop to a muted second line, and the 7-day total sits
    // in the shared right-aligned column — names no longer
    // truncate against an inline total while the category
    // crowds the right edge.
    private var recentsList: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("RECENT")
                .font(TDS.ui(11, weight: .semibold))
                .tracking(11 * 0.04)
                .foregroundStyle(TDS.muted)
                .padding(.bottom, 6)
            ForEach(state.recents, id: \.key) { recent in
                Button {
                    Task { await state.start(recent: recent, fallbackKind: kind) }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "play.fill")
                            .font(TDS.ui(11))
                            .foregroundStyle(TDS.accent)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(timeSubjectLabel(recent))
                                .font(TDS.ui(14))
                                .foregroundStyle(TDS.ink)
                                .lineLimit(1)
                            if let detail = recentDetail(recent) {
                                Text(detail)
                                    .font(TDS.ui(12))
                                    .foregroundStyle(TDS.muted)
                                    .lineLimit(1)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        // Per-subject total, main Time parity.
                        if let minutes = recent.minutes, minutes > 0 {
                            Text(formatMinutes(minutes))
                                .font(TDS.ui(13))
                                .foregroundStyle(TDS.ink)
                                .monospacedDigit()
                                .lineLimit(1)
                                .frame(minWidth: TDS.totalColumnWidth, alignment: .trailing)
                        }
                    }
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(state.busy)
                Divider().overlay(TDS.hairline)
            }
        }
    }

    /// "Writing · last 7 days" under the name — the total's span
    /// stated once per row beside its kind, instead of trailing
    /// the name inline.
    private func recentDetail(_ recent: RecentSubject) -> String? {
        var parts: [String] = []
        if let kind = recent.kind, !kind.isEmpty { parts.append(kind.capitalized) }
        if let minutes = recent.minutes, minutes > 0 { parts.append("last 7 days") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

}
