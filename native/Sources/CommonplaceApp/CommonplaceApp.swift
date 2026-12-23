import SwiftUI
import CoreSpotlight
import CommonplaceKit
#if os(iOS)
import UIKit
#endif

#if os(iOS)
/// Home-screen icon long-press actions arrive through the
/// scene delegate, not SwiftUI: cold launch carries the item
/// in the connection options, a warm app gets
/// `performActionFor`. Both queue a PendingShortcutAction,
/// which AppState consumes once signed in and warmed up
/// (cold) or at once via its queued notification (warm).
final class CommonplaceSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        if let item = connectionOptions.shortcutItem {
            PendingShortcutAction.enqueueHomeShortcut(type: item.type)
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        PendingShortcutAction.enqueueHomeShortcut(type: shortcutItem.type)
        completionHandler(true)
    }
}

final class CommonplaceAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(
            name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = CommonplaceSceneDelegate.self
        return configuration
    }
}
#endif

@main
struct CommonplaceApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(CommonplaceAppDelegate.self)
    private var appDelegate
    #endif
    @StateObject private var state = AppState()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        // Test-only seam (-UITesting): also still UIKit-driven animations
        // (tab/sheet transitions) that the SwiftUI transaction can't reach.
        #if os(iOS)
        if UITestConfig.isUITesting { UIView.setAnimationsEnabled(false) }
        // Must register before launch finishes or the scheduler
        // refuses the handler when a wake is delivered.
        BackgroundRefresh.register()
        #endif
    }

    /// Help sits above every scope: while it is open, Esc / ? /
    /// Ctrl+/ close it and nothing else sees the key (U4 host
    /// overlay layer; the web checks help first in its global
    /// handler, native scopes would otherwise exit the edit
    /// behind the card).
    private func helpOverlayKey(_ chord: KeyChord) -> Bool {
        guard state.helpOpen else { return false }
        guard chord.normalized == .escape || chord == .questionMark || chord == .ctrl("/") else {
            return false
        }
        state.helpOpen = false
        return true
    }

    var body: some Scene {
        WindowGroup {
            KeyboardRouterHost(overlayHandler: helpOverlayKey) {
            ZStack {
                Group {
                    if state.authChecking && !state.isSignedIn {
                        // Blank while checking (web AuthGate): the
                        // login page never flashes for a signed-in user.
                        DS.background
                            .environmentObject(state)
                    } else if state.unreachable && !state.isSignedIn {
                        // Cold launch offline (or a cold 5xx): the web
                        // shows Retry, not a login form. Native must
                        // ALSO let the user fix the Server URL here —
                        // a fresh install has no server entered and
                        // Settings/Login sit behind this very gate.
                        UnreachableView()
                            .environmentObject(state)
                    } else if state.isSignedIn {
                        ContentView()
                            .environmentObject(state)
                    } else {
                        LoginView()
                            .environmentObject(state)
                    }
                }
                // The quick bar is an overlay in this window, like the
                // web's — not a sheet.
                if state.quickBarOpen && state.isSignedIn {
                    QuickBarView().environmentObject(state)
                }
                if state.helpOpen && state.isSignedIn {
                    HelpOverlayView().environmentObject(state)
                }
                OfflineBannerView().environmentObject(state)
                ToastHostView().environmentObject(state)
            }
            // Pre-auth Settings access (login gear, unreachable
            // screen, Mac Settings… command): one sheet over the
            // gate so Server URL is always editable. Dismissing
            // after a URL edit reconnects immediately.
            .sheet(isPresented: $state.settingsPresented, onDismiss: {
                state.applyServerSwitch()
                Task {
                    await state.validateSession()
                    if state.isSignedIn { await state.warmupAfterLogin() }
                }
            }) {
                NavigationStack {
                    SettingsView()
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { state.settingsPresented = false }
                            }
                        }
                }
                .dialogAccept { state.settingsPresented = false }
                .environmentObject(state)
                .environmentObject(state.router)
                #if os(macOS)
                .frame(minWidth: 440, minHeight: 420)
                #endif
            }
            // Appearance follows the OS (user, 2026-12-03): no
            // manual day/night selector anywhere. DS tokens keep
            // light/dark variants keyed off the system scheme.
            .environmentObject(state.router)
            // Deep links land at the app root so a signed-out link
            // still queues its exact route for after login (U5):
            // commonplace://… and universal https links alike.
            .onOpenURL { url in state.router.open(url: url, signedIn: state.isSignedIn) }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                if let url = activity.webpageURL {
                    state.router.open(url: url, signedIn: state.isSignedIn)
                }
            }
            .onContinueUserActivity(CSSearchableItemActionType) { activity in
                if let route = SpotlightIndexer.route(forActivityInfo: activity.userInfo) {
                    if state.isSignedIn {
                        state.router.navigate(to: route)
                    } else {
                        state.router.pendingRoute = route
                    }
                }
            }
            .uiTestSeams()
            // Global scope (plan §2.7): the keys no page owns.
            // Home/Create are registered by the shells (MacRootView
            // regular, ContentView compact) because they move
            // different navigation state; ⌘0–9/⌘N/⌘⇧T stay with
            // the command menus below.
            .keyboardShortcuts(.global, isActive: state.isSignedIn, actions: [
                ShortcutID.globalToggleSearch: { state.quickBarOpen.toggle() },
                ShortcutID.globalSearch: { state.quickBarOpen = true },
                ShortcutID.globalQuickSearch: { state.quickBarOpen = true },
                ShortcutID.globalQuickSearchCtrl: { state.quickBarOpen = true },
                ShortcutID.globalHelpQuestion: { state.helpOpen.toggle() },
                ShortcutID.globalHelpCtrlSlash: { state.helpOpen.toggle() },
                ShortcutID.globalEscape: { state.escapeShortcut() },
                ShortcutID.globalViewFull: { UserDefaults.standard.set("full", forKey: "notesViewMode") },
                ShortcutID.globalViewSlim: { UserDefaults.standard.set("slim", forKey: "notesViewMode") },
                ShortcutID.globalViewGrid: { UserDefaults.standard.set("grid", forKey: "notesViewMode") },
                ShortcutID.globalViewTile: { UserDefaults.standard.set("tile", forKey: "notesViewMode") },
            ])
            .task {
                await state.validateSession()
                await state.warmupAfterLogin()
            }
            // Warm home-screen icon action: consume the queued
            // ask now (cold launches consume in warmup above).
            .onReceive(NotificationCenter.default.publisher(
                for: PendingShortcutAction.queuedNotification)) { _ in
                state.consumePendingShortcutAction()
            }
            // Pins resync on foreground/focus (plan §2.6): stars made
            // on another client land without a relaunch; sidebar
            // counts/recents revalidate only when stale (U14 TTL).
            .onChange(of: scenePhase) { _, phase in
                state.setAppActive(phase == .active)
                if phase == .active && state.isSignedIn {
                    state.resyncOnForeground()
                }
                #if os(iOS)
                if phase == .background {
                    BackgroundRefresh.schedule()
                }
                #endif
            }
            }
        }
        .defaultSize(width: DS.maxContentWidth, height: 760)
        .commands {
            #if os(macOS)
            // Standard Mac Settings… (Cmd+,) without a second
            // Settings host: signed in it opens the in-app section,
            // signed out it presents the same view as a sheet so
            // first-run server setup is always reachable.
            CommandGroup(after: .appInfo) {
                Button("Settings\u{2026}") {
                    if state.isSignedIn {
                        state.router.section = .settings
                    } else {
                        state.settingsPresented = true
                    }
                }
                .keyboardShortcut(",", modifiers: .command)
            }
            CommandGroup(replacing: .newItem) {
                Button("New Note") {
                    state.router.requestNewNote()
                }
                .keyboardShortcut("n", modifiers: .command)
            }
            CommandMenu("View") {
                // Section shortcuts in sidebar order after Time:
                // ⌘0 Time, ⌘1 Notes, then continuing down the sidebar.
                Button("Time") { state.router.navigate(to: .time(subject: nil)) }
                    .keyboardShortcut("0", modifiers: .command)
                Button("Notes") { state.router.navigate(to: .notes) }
                    .keyboardShortcut("1", modifiers: .command)
                Button("Piles") { state.router.navigate(to: .piles) }
                    .keyboardShortcut("2", modifiers: .command)
                Button("Works") { state.router.section = .works }
                    .keyboardShortcut("3", modifiers: .command)
                Button("Authors") { state.router.section = .authors }
                    .keyboardShortcut("4", modifiers: .command)
                Button("Ideas") { state.router.section = .ideas }
                    .keyboardShortcut("5", modifiers: .command)
                Button("Search") { state.router.navigate(to: .search) }
                    .keyboardShortcut("6", modifiers: .command)
                Button("Review") { state.router.navigate(to: .flip) }
                    .keyboardShortcut("7", modifiers: .command)
                Button("Starred") { state.router.navigate(to: .starred) }
                    .keyboardShortcut("8", modifiers: .command)
                Button("Notes to file") { state.router.navigate(to: .files) }
                    .keyboardShortcut("9", modifiers: .command)
                Button("Quick Search…") { state.quickBarOpen = true }
                    .keyboardShortcut("k", modifiers: .command)
                // Ctrl+O toggles the quick bar like the web — owned
                // by the keyboard router's global scope (U4), not a
                // second menu equivalent (menus keep only Cmd).
                Button("Quick Search (Ctrl+O)") { state.quickBarOpen.toggle() }
            }
            CommandMenu("Time") {
                // No own shortcut: ⌘0 in the View menu already goes
                // to Time, and two menu items sharing one shortcut is
                // undefined behaviour.
                Button("Go to Time") {
                    state.router.navigate(to: .time(subject: nil))
                }
                Button(state.timerIsRunning ? "Stop Timer" : "Start from Time section") {
                    if state.timerIsRunning {
                        Task { await state.stopAndLogTimer() }
                    }
                }
                .keyboardShortcut("t", modifiers: [.command, .shift])
                .disabled(!state.timerIsRunning)
            }
            CommandMenu("Help") {
                // ? and Ctrl+/ toggle help via the router's global
                // scope (U4); the menu item carries no equivalent.
                Button("Keyboard Shortcuts") { state.helpOpen.toggle() }
            }
            #endif
        }
        #if os(macOS)
        MenuBarExtra {
            MenuTimerView()
                .environmentObject(state)
                .environmentObject(state.router)
        } label: {
            // Dedicated label view observing via EnvironmentObject:
            // reading the App's @StateObject inside the label
            // closure evaluates against a phantom instance during
            // scene setup, and the item renders icon-only (#566).
            MenuTimerLabel()
                .environmentObject(state)
        }
        .menuBarExtraStyle(.window)
        #endif
        // Settings has ONE host: the in-app Settings section/route
        // (documented native-only surface, U11). The duplicate
        // macOS Settings scene that rendered the same view is gone.
        // Mac: each note can live in its own window (Window > Merge All
        // Windows turns them into tabs, like document tabs).
        WindowGroup("Note", for: String.self) { $noteId in
            if let noteId, !noteId.isEmpty {
                // Own router per window/scene (U4): this window's
                // note scopes never mix with the main window's.
                KeyboardRouterHost {
                    NavigationStack {
                        NoteDetailView(noteId: noteId)
                            .navigationDestination(for: Route.self) { RouteDestination(route: $0) }
                    }
                    .environmentObject(state)
                    .environmentObject(state.router)
                    .frame(minWidth: 420, minHeight: 480)
                    // The window has its own router (above), so it
                    // needs its own global registration or Ctrl+O
                    // and friends are dead here (#458). The quick
                    // bar and help themselves render in the main
                    // window, as the multiline fields' Ctrl+O
                    // forward already assumed.
                    .keyboardShortcuts(.global, isActive: state.isSignedIn, actions: [
                        ShortcutID.globalToggleSearch: { state.quickBarOpen.toggle() },
                        ShortcutID.globalSearch: { state.quickBarOpen = true },
                        ShortcutID.globalQuickSearch: { state.quickBarOpen = true },
                        ShortcutID.globalQuickSearchCtrl: { state.quickBarOpen = true },
                        ShortcutID.globalHelpQuestion: { state.helpOpen.toggle() },
                        ShortcutID.globalHelpCtrlSlash: { state.helpOpen.toggle() },
                        ShortcutID.globalEscape: { state.escapeShortcut() },
                    ])
                }
            }
        }
    }
}

/// Offline banner: bottom-leading (toasts own bottom-trailing),
/// non-interactive, and only while signed in with no network path.
/// The server can still be down on a healthy path — that stays
/// the Retry screen's and toasts' job.
struct OfflineBannerView: View {
    @EnvironmentObject var state: AppState

    var body: some View {
        if state.isSignedIn && !state.networkIsReachable {
            VStack {
                Spacer()
                HStack {
                    Label("Offline — changes can't reach the server", systemImage: "wifi.slash")
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.ink)
                        .padding(.horizontal, DS.Space.md)
                        .padding(.vertical, 7)
                        .background(DS.surface, in: RoundedRectangle(cornerRadius: DS.Radius.focusRing))
                        .overlay(
                            RoundedRectangle(cornerRadius: DS.Radius.focusRing)
                                .strokeBorder(DS.hairline, lineWidth: 1)
                        )
                    Spacer()
                }
            }
            .padding(DS.Space.contentMargin)
            .allowsHitTesting(false)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Offline. Changes can't reach the server.")
        }
    }
}

/// ToastHost (web site/Toast.tsx): bottom-trailing stack, tap to
/// dismiss, auto-dismiss after 5s (AppState owns the timers).
struct ToastHostView: View {
    @EnvironmentObject var state: AppState

    var body: some View {
        VStack(alignment: .trailing, spacing: DS.Space.sm) {
            Spacer()
            ForEach(state.toasts) { toast in
                Text(toast.message)
                    .font(DS.ui(DS.FontSize.lg))
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, DS.Space.toastPadH)
                    .padding(.vertical, 10)
                    .background(DS.toastColor(toast.kind), in: RoundedRectangle(cornerRadius: DS.Radius.focusRing))
                    .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
                    .onTapGesture { state.dismissToast(toast.id) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(DS.Space.contentMargin)
        .allowsHitTesting(!state.toasts.isEmpty)
        .accessibilityElement(children: .contain)
    }
}

/// Cold-launch unreachable gate. Unlike the web's bare Retry, this
/// is also the first-run setup screen: a fresh install has no
/// server entered, so the Server URL must be editable right here
/// (and via Settings) or the app can never be configured at all.
/// Editing the URL debounces into a server switch, which clears
/// `unreachable` and reveals the login form; Retry/Enter applies
/// the switch at once and re-checks the session.
struct UnreachableView: View {
    @EnvironmentObject var state: AppState
    @FocusState private var serverFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Can't reach the Commonplace server.")
                .font(DS.ui(13)).foregroundStyle(DS.muted)
            VStack(alignment: .leading, spacing: 4) {
                DSLabel(text: "Server URL", variant: .topLevel)
                TextField("Server URL", text: Binding(get: { state.serverURLString }, set: { state.serverURLString = $0 }))
                    .dsInput(.topLevel, focused: $serverFocused).font(DS.mono(13))
                    .autocorrectionDisabled()
                    .onSubmit { retry() }
                #if os(iOS)
                    .textInputAutocapitalization(.never)
                #endif
            }
            Text("First time here? Set your server above (include /api), then Retry.")
                .font(DS.ui(12)).foregroundStyle(DS.muted)
            HStack(spacing: 6) {
                DSButton(title: "Retry") { retry() }
                DSButton(title: "Settings\u{2026}") { state.settingsPresented = true }
                DSButton(title: "Go to sign-in") {
                    state.applyServerSwitch()
                    state.unreachable = false
                }
                Spacer()
            }
        }
        .padding(24)
        .frame(maxWidth: 460, alignment: .leading)
        .background(DS.surface)
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.overlay).stroke(DS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.overlay))
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(DS.background)
        .keyboardTextInput(serverFocused)
        .onAppear { serverFocused = true }
    }

    private func retry() {
        state.applyServerSwitch()
        Task {
            await state.validateSession()
            if state.isSignedIn { await state.warmupAfterLogin() }
        }
    }
}


