import SwiftUI
import CommonplaceKit
#if os(iOS)
import UIKit
#endif

@main
struct CommonplaceApp: App {
    @StateObject private var state = AppState()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        // Test-only seam (-UITesting): also still UIKit-driven animations
        // (tab/sheet transitions) that the SwiftUI transaction can't reach.
        #if os(iOS)
        if UITestConfig.isUITesting { UIView.setAnimationsEnabled(false) }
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
                        // shows Retry, not a login form.
                        VStack(spacing: 12) {
                            Text("Can't reach the Commonplace server.")
                                .font(DS.ui(13)).foregroundStyle(DS.muted)
                            DSButton(title: "Retry") {
                                Task {
                                    await state.validateSession()
                                    if state.isSignedIn { await state.warmupAfterLogin() }
                                }
                            }
                        }
                        .padding(24)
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
                ToastHostView().environmentObject(state)
            }
            .preferredColorScheme(state.preferredColorScheme)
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
                ShortcutID.globalHelpQuestion: { state.helpOpen.toggle() },
                ShortcutID.globalHelpCtrlSlash: { state.helpOpen.toggle() },
                ShortcutID.globalTheme: { state.cycleTheme() },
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
            // Pins resync on foreground/focus (plan §2.6): stars made
            // on another client land without a relaunch; sidebar
            // counts/recents revalidate only when stale (U14 TTL).
            .onChange(of: scenePhase) { _, phase in
                if phase == .active && state.isSignedIn {
                    state.resyncOnForeground()
                }
            }
            }
        }
        .defaultSize(width: DS.maxContentWidth, height: 760)
        .commands {
            #if os(macOS)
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
                }
            }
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
                    .padding(.horizontal, 14)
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

/// Visible Theme control (web ThemeToggle): sun/moon/half icon,
/// "Theme: … (d)" help, cycles follow-system → day → night. The
/// `d` key itself stays with the App-level global scope.
struct ThemeToggleButton: View {
    @EnvironmentObject var state: AppState

    var body: some View {
        Button {
            state.cycleTheme()
        } label: {
            Image(systemName: themeSymbol(mode: state.themeMode))
        }
        .help("\(themeLabel(mode: state.themeMode)) (d)")
        .accessibilityLabel(themeLabel(mode: state.themeMode))
    }
}

/// Wordmark/home affordance per the native-toolbar default (§6.3):
/// the web's "commonplace" title-link as a toolbar item, beside
/// the visible Theme control. Applied to section/tab roots only.
struct ChromeToolbarModifier: ViewModifier {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    /// MacRoot keeps visited sections mounted (hidden) for speed;
    /// SwiftUI still merges their toolbar items into the window,
    /// so only the active section may contribute the wordmark and
    /// Theme control — otherwise each prewarmed section adds a pair.
    var isActive: Bool = true

    func body(content: Content) -> some View {
        if isActive {
            content.toolbar {
                ToolbarItemGroup(placement: .automatic) {
                    Button("commonplace") { router.navigate(to: .notes) }
                        .font(DS.ui(DS.FontSize.md, weight: .semibold))
                        .help("Home (h)")
                    ThemeToggleButton()
                }
            }
        } else {
            content
        }
    }
}

extension View {
    func chromeToolbar(isActive: Bool = true) -> some View {
        modifier(ChromeToolbarModifier(isActive: isActive))
    }
}
