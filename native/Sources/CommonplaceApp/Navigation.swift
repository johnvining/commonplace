import SwiftUI
import CommonplaceKit

/// The one router (plan §2.5/U5): a current `SectionID` plus a
/// per-section `[Route]` stack. The Mac split view and the compact
/// tab bar share it; each section root binds its `NavigationStack`
/// path here and renders pushes through `RouteDestination`. This
/// replaces section strings, tab integers, the single-slot
/// entity route, the pending-find / pending-time-subject /
/// pending-route string slots, and the string Notifications that
/// used to move the shells around.
@MainActor
final class AppRouter: ObservableObject {
    @Published var section: SectionID = .notes
    @Published var stacks: [SectionID: [Route]] = [:]

    /// A find the QuickBar or a deep link asked the Search section
    /// to run; the token makes a repeat of the same query re-fire.
    struct FindRequest: Equatable {
        var query: String
        var category: String?
        var token: Int
    }
    @Published var findRequest: FindRequest?
    private var findToken = 0

    /// Pile/idea seeds for the Filter section (Narrow buttons know
    /// the names; a deep-linked filter carries ids only, and the
    /// pill then shows the id until the list loads).
    @Published var filterSeed: (piles: [PickOption], ideas: [PickOption])?
    @Published var filterSeedToken = 0

    /// Time subject handed in by a route or a starred time pin.
    @Published var timePreselect: String?

    /// New-note requests (menu ⌘N, global `c`): the Notes section
    /// creates and opens the note when the token changes.
    @Published var newNoteToken = 0

    /// Exact route queued while signed out (deep link or a 401),
    /// persisted as its web path and restored after login.
    @Published var pendingRoute: Route? {
        didSet {
            if let pendingRoute {
                UserDefaults.standard.set(pendingRoute.path, forKey: Self.pendingKey)
            } else {
                UserDefaults.standard.removeObject(forKey: Self.pendingKey)
            }
        }
    }
    private static let pendingKey = "pending_route"

    init() {
        // didSet does not fire in init; assign the stored value
        // (web path from this build, or a legacy string) directly.
        pendingRoute = UserDefaults.standard.string(forKey: Self.pendingKey)
            .flatMap { Route(path: $0) }
    }

    func pathBinding(_ section: SectionID) -> Binding<[Route]> {
        Binding(
            get: { self.stacks[section] ?? [] },
            set: { self.stacks[section] = $0 }
        )
    }

    var currentStack: [Route] { stacks[section] ?? [] }

    /// Where the user is now, for the 401 exact-restore save: the
    /// top of the current stack, else the current section's root.
    var currentRoute: Route {
        if let top = currentStack.last { return top }
        switch section {
        case .time: return .time(subject: timePreselect)
        case .timeline: return .timeline()
        case .piles: return .piles
        case .search: return .search
        case .flip: return .flip
        case .starred: return .starred
        case .files: return .files
        case .importLoad: return .load
        case .maintenance: return .maintenance
        case .settings: return .settings
        case .listen: return .listen
        case .writing: return .writing
        case .edition: return .edition()
        default: return .notes
        }
    }

    /// Compact shells have fewer stacks than sections: the tab
    /// shell redirects tab-less sections (works, authors, …) onto
    /// the More stack, and Filter onto Notes. Empty on regular
    /// width, where every section owns a visible stack.
    var sectionRedirect: [SectionID: SectionID] = [:]

    private func isSectionRoot(_ route: Route) -> Bool {
        switch route {
        case .notes, .piles, .search, .flip, .files, .load,
             .maintenance, .starred, .settings, .find, .filter, .time, .listen,
             .writing:
            return true
        case .edition(let date):
            // Today's paper is the section root; a dated edition
            // pushes over it (archive taps, deep links).
            return date == nil
        default:
            return false
        }
    }

    /// Cross-section navigation (QuickBar, deep links, menus,
    /// sidebar recents/pins): section roots switch section; entity
    /// and recent routes push onto their home section's stack.
    func navigate(to route: Route) {
        // Seeded section roots first.
        switch route {
        case .find(let query, let category):
            findToken += 1
            findRequest = FindRequest(query: query, category: category, token: findToken)
        case .filter(let pileIds, let ideaIds):
            filterSeed = (
                pileIds.map { PickOption(id: $0, name: $0) },
                ideaIds.map { PickOption(id: $0, name: $0) }
            )
            filterSeedToken += 1
        case .time(let subject):
            timePreselect = subject
        default:
            break
        }
        let home = route.section
        if let redirect = sectionRedirect[home], redirect != home {
            section = redirect
            // A redirected root whose view is not the redirect
            // target's root pushes instead (Flip under More);
            // Filter is the exception — its seed applies at the
            // Notes tab root itself.
            if case .filter = route { return }
            if stacks[redirect]?.last != route {
                stacks[redirect, default: []].append(route)
            }
            return
        }
        section = home
        if !isSectionRoot(route), stacks[home]?.last != route {
            stacks[home, default: []].append(route)
        }
    }

    /// Narrow buttons: a filter seeded with display names.
    func navigateFilter(piles: [PickOption], ideas: [PickOption]) {
        filterSeed = (piles, ideas)
        filterSeedToken += 1
        section = sectionRedirect[.filter] ?? .filter
    }

    /// In-section push (a tapped row): the visible list lives on
    /// the current section's stack by definition.
    func push(_ route: Route) {
        stacks[section, default: []].append(route)
    }

    /// Replace-redirect (nick resolution): the nick route leaves
    /// the stack, so Back never lands on it and re-redirects.
    func replaceTop(with route: Route, in home: SectionID) {
        guard var stack = stacks[home], !stack.isEmpty else {
            stacks[home] = [route]
            return
        }
        stack[stack.count - 1] = route
        stacks[home] = stack
    }

    func requestNewNote() {
        section = .notes
        newNoteToken += 1
    }

    /// One deep-link entry point for `commonplace://` and universal
    /// links: signed out, the exact route queues for after login.
    func open(url: URL, signedIn: Bool) {
        guard let route = Route(url: url) else { return }
        if signedIn { navigate(to: route) } else { pendingRoute = route }
    }

    func consumePendingRoute() {
        guard let route = pendingRoute else { return }
        pendingRoute = nil
        navigate(to: route)
    }

    /// The session dropped (401): save the exact location.
    func saveCurrentAsPending() {
        if pendingRoute == nil { pendingRoute = currentRoute }
    }
}

/// Renders any pushed `Route`. Registered once per shell stack via
/// `.navigationDestination(for: Route.self)`.
struct RouteDestination: View {
    let route: Route

    var body: some View {
        switch route {
        case .note(let id, let editFirst, let startMode):
            NoteDetailView(noteId: id, editFirst: editFirst, startMode: startMode)
        case .noteByNick(let nick):
            NickResolutionView(nick: nick)
        case .work(let id):
            WorkDetailView(workId: id)
        case .read(let id):
            ReadView(workId: id, title: "Read")
        case .scan(let id):
            WorkDetailView(workId: id, startScanOnAppear: true)
        case .author(let id):
            AuthorDetailView(authorId: id)
        case .authorNotes(let id):
            AuthorAllNotesView(authorId: id, authorName: "")
        case .idea(let id):
            IdeaDetailView(ideaId: id)
        case .pile(let id):
            PileDetailView(pileId: id)
        case .pileNotes(let id):
            PileDetailView(pileId: id, startNotesOnly: true)
        case .recent(let type):
            RecentListView(type: type)
        case .time(let subject):
            TimeView(preselectSubject: subject)
        case .timeline(let pileId):
            LibraryTimelineView(pileId: pileId)
        case .find(let query, let category):
            FindView(query: query, category: category)
        case .filter(let pileIds, let ideaIds):
            NotesView(handlesNewNote: false, filterPage: true,
                      initialFilterPiles: pileIds, initialFilterIdeas: ideaIds)
        case .notes:
            NotesView()
        case .piles:
            PileListView()
        case .flip:
            FlipView()
        case .files:
            FileListView()
        case .load:
            ImportView()
        case .maintenance:
            MaintenanceView()
        case .starred:
            PinsView()
        case .search:
            SearchView()
        case .settings:
            SettingsView()
        case .listen:
            ListenPlaylistView()
        case .writing:
            WritingListView()
        case .writingPiece(let id):
            WritingPieceView(pieceId: id)
        case .edition(let date):
            EditionView(date: date)
        case .editionArchive:
            EditionArchiveView()
        case .editionFeeds:
            EditionFeedsView()
        case .editionStory(let id):
            EditionStoryRedirectView(storyId: id)
        case .editionArticle(let id):
            MacArticleReaderView(articleId: id)
        }
    }
}

/// Web NickView: resolve, then replace-redirect so Back skips the
/// nick. States: resolving / retired (key, name, medium-format
/// date) / not-a-nick ("Page not found") / invalid + not found
/// ("Nick not found"), plus a transport retry.
struct NickResolutionView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let nick: String

    private enum Phase {
        case resolving, retired(String), notANick, notFound, failed
    }
    @State private var phase: Phase = .resolving
    @State private var homeSection: SectionID = .notes

    var body: some View {
        Group {
            switch phase {
            case .resolving:
                Text("Resolving nick...").font(DS.ui(13)).foregroundStyle(DS.muted)
            case .retired(let message):
                Text(message).font(DS.ui(13)).foregroundStyle(DS.muted)
                    .textSelection(.enabled)
            case .notANick:
                Text("Page not found").font(DS.ui(13)).foregroundStyle(DS.muted)
            case .notFound:
                Text("Nick not found").font(DS.ui(13)).foregroundStyle(DS.muted)
            case .failed:
                VStack(spacing: 8) {
                    Text("Nick lookup failed.").font(DS.ui(13)).foregroundStyle(DS.muted)
                    DSButton(title: "Retry") { Task { await resolve() } }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.top, DS.Space.lg)
        .navigationTitle(navigationTitle)
        .task {
            homeSection = router.section
            await resolve()
        }
    }

    private var navigationTitle: String {
        if case .resolving = phase { return "Resolving nick" }
        return nick
    }

    private func resolve() async {
        guard isNickShape(nick) else { phase = .notANick; return }
        phase = .resolving
        do {
            let lookup = try await state.client.nickLookup(nick)
            switch resolveNick(nick, lookup: lookup) {
            case .resolved(let route):
                router.replaceTop(with: route, in: homeSection)
            case .retired(let key, let name, let retiredAt):
                phase = .retired(retiredNickMessage(key: key, name: name, retiredAt: retiredAt))
            case .notANick:
                phase = .notANick
            case .invalid, .notFound:
                phase = .notFound
            }
        } catch {
            phase = .failed
        }
    }
}
