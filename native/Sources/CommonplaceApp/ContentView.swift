import SwiftUI
import CommonplaceKit

/// Root shell. Regular width gets the split view (MacRootView);
/// compact gets a tab bar (Notes, Time, Piles, Search, More). Both
/// drive the one router: compact tabs are router sections, each
/// tab root binds its NavigationStack to that section's stack, and
/// sections without a tab (works, authors, …) land on More, whose
/// stack carries their pushed routes.
struct ContentView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.horizontalSizeClass) private var sizeClass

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
                .padding(.horizontal, DS.Space.contentMargin).padding(.vertical, DS.Space.sm)
                .background(DS.hover)
            }
            // Compact widths have no sidebar timer: the running
            // timer rides under the banner instead (U12).
            if sizeClass != .regular { CompactTimerStrip() }
            shell
        }
        // No animations anywhere: instant state changes.
        .transaction { $0.animation = nil }
        .task {
            await state.validateSession()
            await state.refreshPins()
            if state.isSignedIn { router.consumePendingRoute() }
        }
        .onChange(of: state.isSignedIn) {
            if state.isSignedIn { router.consumePendingRoute() }
        }
    }

    @ViewBuilder
    private var shell: some View {
        if sizeClass == .regular {
            MacRootView()
                .onAppear { router.sectionRedirect = [:] }
        } else {
            compactTabs
                .onAppear {
                    router.sectionRedirect = [
                        .works: .more, .authors: .more, .ideas: .more,
                        .flip: .more, .files: .more, .timeline: .more, .listen: .more,
                        .edition: .more,
                        .importLoad: .more, .maintenance: .more,
                        .settings: .more, .filter: .notes,
                    ]
                }
        }
    }

    /// Compact tab for a router section: five tabs, everything
    /// else lives under More.
    private func tabSection(_ section: SectionID) -> SectionID {
        switch section {
        case .notes, .filter: return .notes
        case .time: return .time
        case .starred: return .starred
        case .search: return .search
        default: return .more
        }
    }

    private var tabBinding: Binding<SectionID> {
        Binding(
            get: { tabSection(router.section) },
            set: { router.section = $0 }
        )
    }

    private var compactTabs: some View {
        TabView(selection: tabBinding) {
            // Inactive tabs stay mounted: their keyboard scopes
            // unregister via active visibility (U4).
            tabStack(.notes) { NotesView() }
                .tabItem { Label("Notes", systemImage: "note.text") }
                .tag(SectionID.notes)
            tabStack(.time) { TimeView(preselectSubject: router.timePreselect) }
                .tabItem { Label("Time", systemImage: "timer") }
                .tag(SectionID.time)
            // Starred owns this tab slot (user, 2026-12-03);
            // Piles stays one tap away in More > Library.
            tabStack(.starred) { PinsView() }
                .tabItem { Label("Starred", systemImage: "star") }
                .tag(SectionID.starred)
            tabStack(.search) { SearchView() }
                .tabItem { Label("Search", systemImage: "magnifyingglass") }
                .tag(SectionID.search)
            tabStack(.more) { MoreView() }
                .tabItem { Label("More", systemImage: "ellipsis.circle") }
                .tag(SectionID.more)
        }
        // One thumb-reachable compose action over every tab root
        // (#435). Pushed pages keep their own toolbars, so it
        // retires whenever any section has a page pushed.
        .overlay(alignment: .bottomTrailing) {
            if state.isSignedIn && router.stacks.values.allSatisfy(\.isEmpty) {
                newNoteButton
                    .padding(.trailing, DS.Space.contentMargin)
                    .padding(.bottom, 64)
            }
        }
        // Ctrl+O / ⌘K / view modes / theme live in the App-level
        // global scope (U4 router); the compact shell owns only
        // Home/Create, which move its tab state via the router.
        .keyboardShortcuts(.global, isActive: sizeClass != .regular, actions: [
            ShortcutID.globalHome: { router.navigate(to: .notes) },
            ShortcutID.globalCreateNote: { router.requestNewNote() },
        ])
    }

    /// The compose button is glass, not a solid disc: the
    /// system glass style on OS 26, and a thin-material circle
    /// with a hairline edge before it.
    @ViewBuilder private var newNoteButton: some View {
        if #available(iOS 26.0, macOS 26.0, *) {
            Button { router.requestNewNote() } label: {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(DS.ink)
                    .frame(width: 34, height: 34)
            }
            .buttonStyle(.glass)
            .buttonBorderShape(.circle)
            .controlSize(.large)
            .accessibilityLabel("New Note")
        } else {
            Button { router.requestNewNote() } label: {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(DS.ink)
                    .frame(width: 52, height: 52)
                    .background(.ultraThinMaterial, in: Circle())
                    .overlay { Circle().strokeBorder(DS.hairline, lineWidth: 1) }
                    .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New Note")
        }
    }

    private func tabStack<Root: View>(_ section: SectionID, @ViewBuilder root: () -> Root) -> some View {
        NavigationStack(path: router.pathBinding(section)) {
            root()
                .navigationDestination(for: Route.self) { RouteDestination(route: $0) }
        }
        .environment(\.isKeyboardScopeActive, tabSection(router.section) == section)
    }
}

/// Overflow tab: counts, entity lists, starred pins + settings.
struct MoreView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter

    var body: some View {
        List {
            // One Library list, counts from the shared sidebar fetch.
            Section("Library") {
                NavigationLink { NotesView(handlesNewNote: false) } label: { Text("Notes: \(groupedCount(state.counts?.notes ?? 0))") }
                NavigationLink { AuthorsListView() } label: { Text("Authors: \(groupedCount(state.counts?.authors ?? 0))") }
                NavigationLink { IdeasListView() } label: { Text("Ideas: \(groupedCount(state.counts?.ideas ?? 0))") }
                NavigationLink { WorksListView() } label: { Text("Works: \(groupedCount(state.counts?.works ?? 0))") }
                NavigationLink { PileListView() } label: { Text("Piles: \(groupedCount(state.counts?.piles ?? 0))") }
            }
            NavigationLink(value: Route.flip) { Text("Review (Flip)") }
            NavigationLink(value: Route.timeline()) { Text("Timeline") }
            NavigationLink(value: Route.listen) { Text("Listen playlist") }
            NavigationLink(value: Route.edition()) { Text("Edition") }
            NavigationLink(value: Route.files) { Text("Notes to file") }
            NavigationLink(value: Route.load) { Text("Import / Load") }
            NavigationLink(value: Route.maintenance) { Text("Maintenance") }
            NavigationLink(value: Route.starred) { Text("Starred") }
            Button("Help & shortcuts") { state.helpOpen = true }
            NavigationLink(value: Route.settings) { Text("Settings") }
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
        .dsListContentMargin()
        .navigationTitle("More")
    }
}
