import SwiftUI
import CommonplaceKit

/// Root tab bar. Web parity: Home/Recent (Notes), Time, Piles, Search, More.
struct ContentView: View {
    @EnvironmentObject var state: AppState
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var tab = 0
    @State private var timePreselect: String?
    @State private var showingCompactRoute = false

    var body: some View {
        VStack(spacing: 0) {
            if state.unreachable {
                HStack {
                    Text("Server unreachable — showing last known data.")
                        .font(DS.ui(12)).foregroundStyle(DS.danger)
                    Spacer()
                    Button("Retry") { Task { await state.validateSession(); await state.refreshPins() } }
                        .font(DS.ui(12, weight: .medium))
                }
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(DS.hover)
            }
            if state.authChecking {
                Text("Checking session…").font(DS.ui(11)).foregroundStyle(DS.muted)
            }
        tabView
        }
        // No animations anywhere: instant state changes.
        .transaction { $0.animation = nil }
    }

    private var tabView: some View {
        Group {
        if sizeClass == .regular {
            MacRootView()
        } else {
        TabView(selection: $tab) {
            NotesView()
                .tabItem { Label("Notes", systemImage: "note.text") }
                .tag(0)
            TimeView(preselectSubject: timePreselect)
                .tabItem { Label("Time", systemImage: "timer") }
                .tag(1)
            PileListView()
                .tabItem { Label("Piles", systemImage: "tray.full") }
                .tag(2)
            SearchView()
                .tabItem { Label("Search", systemImage: "magnifyingglass") }
                .tag(3)
            MoreView()
                .tabItem { Label("More", systemImage: "ellipsis.circle") }
                .tag(4)
        }
        }
        }
        // Ctrl+O opens the quick bar, like the web (hardware keyboards).
        // iOS only: on macOS the menu command owns this shortcut.
        .background {
            #if os(iOS)
            Button("") { state.quickBarOpen = true }
                .keyboardShortcut("o", modifiers: .control)
                .hidden()
            #endif
        }
        // Cmd+K opens the quick bar (hardware keyboards).
        .background {
            Button("") { state.quickBarOpen = true }
                .keyboardShortcut("k", modifiers: .command)
                .hidden()
        }
        .task {
            await state.validateSession()
            await state.refreshPins()
            consumePendingRoute()
        }
        .onChange(of: state.isSignedIn) { if state.isSignedIn { consumePendingRoute() } }
        .onChange(of: state.pendingFind) { newValue in
            if newValue != nil, sizeClass != .regular { tab = 3 }
        }
        .onChange(of: state.entityRoute) { route in
            if route != nil, sizeClass != .regular { showingCompactRoute = true }
        }
        .sheet(isPresented: $showingCompactRoute, onDismiss: { state.entityRoute = nil }) {
            NavigationStack {
                if let route = state.entityRoute {
                    switch route.type {
                    case "note": NoteDetailView(noteId: route.id)
                    case "pile": PileDetailView(pileId: route.id)
                    case "work": WorkDetailView(workId: route.id)
                    case "idea": IdeaDetailView(ideaId: route.id)
                    case "read": ReadView(workId: route.id, title: "Read")
                    default: AuthorDetailView(authorId: route.id)
                    }
                }
            }
        }
        // Global keys on compact too (Mac gets them from MacRootView/menus).
        .background {
            Group {
                Button("") { tab = 0 }.keyboardShortcut("h", modifiers: [])
                Button("") {
                    tab = 0
                    NotificationCenter.default.post(name: .macNewNote, object: nil)
                }.keyboardShortcut("c", modifiers: [])
                Button("") { state.cycleTheme() }.keyboardShortcut("d", modifiers: [])
                Button("") { UserDefaults.standard.set("full", forKey: "notesViewMode") }
                    .keyboardShortcut("1", modifiers: [.control, .shift])
                Button("") { UserDefaults.standard.set("slim", forKey: "notesViewMode") }
                    .keyboardShortcut("2", modifiers: [.control, .shift])
                Button("") { UserDefaults.standard.set("grid", forKey: "notesViewMode") }
                    .keyboardShortcut("3", modifiers: [.control, .shift])
                Button("") { UserDefaults.standard.set("tile", forKey: "notesViewMode") }
                    .keyboardShortcut("4", modifiers: [.control, .shift])
            }
            .hidden()
        }
        // commonplace://time?subject=pile:<id> | title:<slug>
        .onOpenURL { url in openDeepLink(url) }
    }

    /// Restore where the user was when the session dropped (401), or a
    /// time-subject deep link, once signed in.
    private func consumePendingRoute() {
        guard state.isSignedIn, let route = state.pendingRoute, !route.isEmpty else { return }
        state.pendingRoute = nil
        applyRoute(route)
    }

    private func openDeepLink(_ url: URL) {
        guard url.scheme == "commonplace", let host = url.host else { return }
        if host == "time" {
            let subject = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "subject" })?.value
            // Regular width (Mac/iPad): the split view listens for
            // .macSection; the compact tab switch alone left the new
            // window sitting on Notes.
            state.pendingTimeSubject = subject
            NotificationCenter.default.post(name: .macSection, object: "time")
            applyRoute(subject.map { "time?subject=\($0)" } ?? "time")
            return
        }
        // commonplace://note/<id>, work/<id>, idea/<id>, pile/<id>,
        // auth/<id>, nick/<n123456>
        let ident = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !ident.isEmpty else { return }
        if host == "nick" {
            Task {
                guard let nick = try? await state.client.nickLookup(ident), nick.retired != true else { return }
                let route: AppState.QuickRoute?
                switch ident.first {
                case "n": route = nick.note.map { .init(type: "note", id: $0) }
                case "w": route = nick.work.map { .init(type: "work", id: $0) }
                case "i": route = nick.idea.map { .init(type: "idea", id: $0) }
                case "p": route = nick.pile.map { .init(type: "pile", id: $0) }
                case "a": route = nick.auth.map { .init(type: "auth", id: $0) }
                default: route = nil
                }
                if let route { await MainActor.run { state.entityRoute = route } }
            }
            return
        }
        if ["note", "work", "idea", "pile", "auth"].contains(host) {
            state.entityRoute = AppState.QuickRoute(type: host, id: ident)
        }
    }

    private func applyRoute(_ route: String) {
        if route.hasPrefix("time") {
            tab = 1
            if let q = route.split(separator: "?", maxSplits: 1).last, route.contains("subject=") {
                timePreselect = String(q).replacingOccurrences(of: "subject=", with: "")
            }
            return
        }
        switch route {
        case "piles": tab = 2
        case "search": tab = 3
        case "more": tab = 4
        default: tab = 0
        }
    }
}

/// Overflow tab: counts, entity lists, starred pins + settings.
struct MoreView: View {
    @EnvironmentObject var state: AppState

    var body: some View {
        NavigationStack {
            List {
                // One Library list, counts from the shared sidebar fetch.
                Section("Library") {
                    NavigationLink { NotesView() } label: { Text("Notes: \(state.counts?.notes ?? 0)") }
                    NavigationLink { AuthorsListView() } label: { Text("Authors: \(state.counts?.authors ?? 0)") }
                    NavigationLink { IdeasListView() } label: { Text("Ideas: \(state.counts?.ideas ?? 0)") }
                    NavigationLink { WorksListView() } label: { Text("Works: \(state.counts?.works ?? 0)") }
                    NavigationLink { PileListView() } label: { Text("Piles: \(state.counts?.piles ?? 0)") }
                }
                NavigationLink("Review (Flip)") { FlipView() }
                NavigationLink("Notes to file") { FileListView() }
                NavigationLink("Import / Load") { ImportView() }
                NavigationLink("Maintenance") { MaintenanceView() }
                NavigationLink("Starred") { PinsView() }
                Button("Help & shortcuts") { state.helpOpen = true }
                NavigationLink("Settings") { SettingsView() }
                if let web = state.webURL {
                    Link(destination: web) {
                        HStack {
                            Text("Open web version")
                            Spacer()
                            Image(systemName: "safari").foregroundStyle(DS.muted)
                        }
                    }
                }
            }
            .navigationTitle("More")
        }
    }
}

