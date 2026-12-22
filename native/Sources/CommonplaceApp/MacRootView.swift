import SwiftUI
import CommonplaceKit
#if os(macOS)
import AppKit

/// Captures the hosting NSWindow so section shortcuts can bring the
/// main window forward from anywhere in the app.
private struct WindowCapture: NSViewRepresentable {
    @Binding var window: NSWindow?

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        DispatchQueue.main.async { window = view.window }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        DispatchQueue.main.async { window = nsView.window }
    }
}
#endif

/// Split shell for wide screens (iPad landscape / Mac): sidebar
/// sections + detail, instead of the iPhone tab bar. Each section
/// reuses the same screens as iPhone.
struct MacRootView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.keyboardRouter) private var keyboardRouter
    @Environment(\.openWindow) private var openWindow
    @Environment(\.scenePhase) private var scenePhase
    @State private var query = ""
    @State private var confirmingRefresh = false
    #if os(macOS)
    @State private var mainWindow: NSWindow?
    #endif

    private let sections: [(id: SectionID, label: String, icon: String)] = [
        (.notes, "Notes", "note.text"),
        (.time, "Time", "timer"),
        (.piles, "Piles", "tray.full"),
        (.works, "Works", "book"),
        (.authors, "Authors", "person.2"),
        (.ideas, "Ideas", "lightbulb"),
        (.filter, "Filter", "line.3.horizontal.decrease.circle"),
        (.search, "Search", "magnifyingglass"),
        (.flip, "Review", "rectangle.stack"),
        (.starred, "Starred", "star"),
        // After the digit-shortcut first ten, so adding Timeline
        // doesn't renumber existing section shortcuts.
        (.timeline, "Timeline", "chart.bar.xaxis"),
        (.listen, "Listen", "headphones"),
        (.edition, "Edition", "newspaper"),
        (.files, "Notes to file", "tray"),
        (.importLoad, "Import", "square.and.arrow.down"),
        (.maintenance, "Maintenance", "wrench"),
        (.settings, "Settings", "gear"),
    ]

    private var timeSection: (id: SectionID, label: String, icon: String) {
        sections.first { $0.id == .time }!
    }

    private var mainSections: [(id: SectionID, label: String, icon: String)] {
        sections.filter { $0.id != .time }
    }

    private func sidebarRow(_ s: (id: SectionID, label: String, icon: String)) -> some View {
        // A real Button, NOT a List(selection:) row: on iPadOS a
        // plain tagged row in a selection List never updates the
        // selection outside edit mode (macOS does), so every
        // sidebar tap was dead on iPad while working on Mac.
        // The button drives the router directly on both platforms;
        // selection chrome is painted from router.section.
        Button {
            router.section = s.id
            keyboardRouter?.requestRootFocus()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: s.icon).frame(width: 16)
                Text(s.label).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 4)
                // Grey total beside countable sections, grouped.
                if let count = sectionCount(s.id) {
                    Text(groupedCount(count))
                        .font(DS.ui(11))
                        .tabularDigits()
                        .foregroundStyle(DS.faint)
                }
                // Dot when maintenance has open tasks.
                if s.id == .maintenance, state.maintenancePending > 0 {
                    Circle()
                        .fill(DS.accent)
                        .frame(width: 7, height: 7)
                        .help("\(state.maintenancePending) open maintenance tasks")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .dsHandCursor()
        .foregroundStyle(router.section == s.id ? DS.accent : DS.ink)
        .listRowBackground(router.section == s.id ? DS.accentSoft : Color.clear)
        .accessibilityIdentifier("sidebar.\(s.id.rawValue)")
        .accessibilityAddTraits(router.section == s.id ? [.isSelected] : [])
    }

    var body: some View {
        NavigationSplitView {
            // Plain List (no selection binding): rows are Buttons
            // (sidebarRow) because iPadOS List selection ignores
            // taps on plain tagged rows outside edit mode.
            List {
                // Time sits alone at the top, like the website. The
                // app still opens on Notes below the break.
                Section {
                    sidebarRow(timeSection)
                }
                Section {
                    ForEach(mainSections, id: \.id) { s in
                        sidebarRow(s)
                    }
                }
                if state.pins.isEmpty {
                    // Reconciled empty copy (U13): the sidebar reads
                    // web's "No pinned items"; the Starred page reads
                    // "Nothing starred yet."
                    Section("Starred") {
                        Text("No pinned items")
                            .font(DS.ui(12)).foregroundStyle(DS.faint)
                    }
                } else {
                    Section("Starred") {
                        ForEach(state.pins, id: \.id) { pin in
                            // The unstar sits OUTSIDE the open button:
                            // nested, a star tap also navigated.
                            HStack(spacing: 6) {
                                Button {
                                    openPin(pin)
                                } label: {
                                    HStack(spacing: 6) {
                                        // Fixed frame: symbols have different
                                        // intrinsic sizes, without it the text
                                        // column starts at a different x per row.
                                        Image(systemName: pin.typeIcon)
                                            .font(DS.ui(11)).foregroundStyle(DS.muted)
                                            .frame(width: 16, height: 16)
                                        sidebarPinLabel(pin)
                                        Spacer()
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .dsHandCursor()
                                if pin.pending == true {
                                    Text("Not synced yet")
                                        .font(DS.ui(DS.FontSize.micro)).foregroundStyle(DS.faint)
                                }
                                StarButton(starred: true, variant: .iconOnly) {
                                    state.queueUnpin(type: pin.type, id: pin.id)
                                }
                            }
                        }
                    }
                }
                // Sibling sections (previously misnested inside the
                // Maintenance row's view builder, where they only
                // rendered by accident while tasks were pending).
                if !state.recentIdeasList.isEmpty {
                    Section("Recent Ideas") {
                        ForEach(state.recentIdeasList, id: \._id) { idea in
                            Button {
                                if let id = idea._id { router.navigate(to: .idea(id: id)) }
                            } label: {
                                HStack(spacing: 6) {
                                    Text(idea.name ?? "").font(DS.ui(12)).lineLimit(1)
                                    Spacer()
                                    if let n = idea.note_count {
                                        Text(groupedCount(n)).font(DS.ui(11)).tabularDigits().foregroundStyle(DS.faint)
                                    }
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(DSButtonStyle(size: .labelOnly))
                        }
                    }
                }
                if !state.recentPiles.isEmpty {
                    Section("Recent Piles") {
                        ForEach(state.recentPiles, id: \._id) { pile in
                            Button {
                                if let id = pile._id { router.navigate(to: .pile(id: id)) }
                            } label: {
                                HStack(spacing: 6) {
                                    PileSidebarLabel(name: pile.name ?? "")
                                    Spacer()
                                    if let n = pile.note_count {
                                        Text(groupedCount(n)).font(DS.ui(11)).tabularDigits().foregroundStyle(DS.faint)
                                    }
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(DSButtonStyle(size: .labelOnly))
                        }
                    }
                }
                if state.maintenancePending > 0 {
                    Section {
                        Button {
                            router.navigate(to: .maintenance)
                        } label: {
                            Text("\(state.maintenancePending) maintenance task(s) to run")
                                .font(DS.ui(12)).underline().foregroundStyle(DS.accent)
                        }
                        .buttonStyle(DSButtonStyle(size: .labelOnly))
                    }
                }
            }
            // Ideal is the shared sidebar token (250): counts +
            // long labels ("Notes to file") need the room, and
            // finger targets on iPad read better. The token also
            // anchors detailContentMaxWidth's web math.
            .navigationSplitViewColumnWidth(min: 215, ideal: DS.Space.sidebarWidth, max: 300)
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 0) {
                    // No New Note / Refresh entries on Mac (#469):
                    // Cmd+N (menu) and Cmd+R (nav.reload, wired in
                    // the global shortcut actions below) cover both,
                    // and the rows crowded the starred/timer lines
                    // above them. iPad keeps the visible buttons.
                    #if !os(macOS)
                    Button {
                        router.requestNewNote()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "square.and.pencil")
                                .font(DS.ui(11)).foregroundStyle(DS.muted)
                                .frame(width: 16, height: 16)
                            Text("New Note").font(DS.ui(12)).foregroundStyle(DS.ink)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .dsHandCursor()
                    .help("Create a new note (Cmd+N)")
                    .accessibilityLabel("New Note")
                    .accessibilityIdentifier("sidebar.newNote")
                    .padding(.horizontal, DS.Space.lg)
                    .padding(.vertical, DS.Space.sm)
                    // Visible refresh (#431): pull-to-refresh has
                    // no touch affordance here, and the web's button
                    // lives in its top bar. Rebuilding the detail
                    // stack (below) re-fetches the current view.
                    Button {
                        attemptRefresh()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "arrow.clockwise")
                                .font(DS.ui(11)).foregroundStyle(DS.muted)
                                .frame(width: 16, height: 16)
                            Text("Refresh").font(DS.ui(12)).foregroundStyle(DS.ink)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .dsHandCursor()
                    .help("Reload the current view from the server")
                    .accessibilityLabel("Refresh")
                    .accessibilityIdentifier("sidebar.refresh")
                    .padding(.horizontal, DS.Space.lg)
                    .padding(.vertical, DS.Space.sm)
                    #endif
                    if state.timerIsRunning {
                        SidebarTimerView()
                    }
                }
                .background(.background)
                // The reload guard, shared by the iPad button and
                // Mac Cmd+R: while a field is being edited it asks
                // first, like the web's reload guard.
                .confirmationDialog(
                    "Reload? Anything you are editing will be lost.",
                    isPresented: $confirmingRefresh
                ) {
                    // Sole primary action beside Cancel, so the
                    // dialog-accept chord may take it even though
                    // a refresh drops in-progress edits.
                    Button("Refresh") { state.requestRefresh() }
                        .keyboardShortcut("a", modifiers: .command)
                    Button("Cancel", role: .cancel) {}
                }
            }
        } detail: {
            #if os(macOS)
            detail
                .frame(minWidth: 560, minHeight: 480)
            #else
            // No Mac window minimum on iPad: forcing 560pt in a
            // narrow split (portrait / Slide Over) squeezes the
            // sidebar column the user is trying to tap.
            detail
            #endif
        }
        .onChange(of: scenePhase) { _, phase in
            state.setAppActive(phase == .active)
            // Cmd-Tab back: restore list focus so J/K work immediately.
            if phase == .active { keyboardRouter?.requestRootFocus() }
        }
        .onChange(of: router.section) { _, _ in
            keyboardRouter?.requestRootFocus()
            // Bring this (main) window forward: menu shortcuts
            // (Ctrl+O, Cmd+1…) also fire while a detached note
            // window has focus, and switching an invisible window
            // reads as "shortcut doesn't work".
            #if os(macOS)
            NSApp.activate(ignoringOtherApps: true)
            mainWindow?.makeKeyAndOrderFront(nil)
            #endif
        }
        #if os(macOS)
        .background(WindowCapture(window: $mainWindow))
        #endif
        // No animations anywhere: instant state changes.
        .transaction { $0.animation = nil }
        // Global Home/Create for the regular shell (U4 router);
        // theme, view modes, /, and the Escape substitutes are
        // the App-level global scope's. The router's input shield
        // keeps plain letters typing inside fields.
        .keyboardShortcuts(.global, actions: [
            ShortcutID.globalHome: { router.navigate(to: .notes) },
            ShortcutID.globalCreateNote: { router.requestNewNote() },
            // Cmd+R reload (registry nav.reload) resolves only
            // on Mac, where the sidebar Refresh row is gone (#469).
            ShortcutID.nativeRefresh: { attemptRefresh() },
        ])
    }

    /// Reload the current view, asking first while a field is
    /// being edited (the web's reload guard).
    private func attemptRefresh() {
        if keyboardRouter?.inTextInput == true {
            confirmingRefresh = true
        } else {
            state.requestRefresh()
        }
    }

    /// Starred clicks open the item itself, in this window — not a new
    /// window, and not just the section's list.
    private func sectionCount(_ id: SectionID) -> Int? {
        guard let c = state.counts else { return nil }
        switch id {
        case .notes: return c.notes
        case .works: return c.works
        case .authors: return c.authors
        case .ideas: return c.ideas
        case .piles: return c.piles
        default: return nil
        }
    }

    private func PileSidebarLabel(name: String) -> some View {
        let parts = pileNameParts(name)
        return HStack(spacing: 6) {
            if let pre = parts.pre {
                Text(pre.uppercased()).font(DS.ui(10, weight: .semibold)).tracking(0.6).foregroundStyle(DS.faint)
            }
            Text(parts.value).font(DS.ui(12)).lineLimit(1)
        }
    }

    @ViewBuilder
    private func sidebarPinLabel(_ pin: PinItem) -> some View {
        let label = (pin.label?.isEmpty == false ? pin.label : nil) ?? "Untitled"
        if pin.type == "pile" {
            let parts = pileNameParts(label)
            HStack(spacing: 6) {
                if let pre = parts.pre {
                    Text(pre.uppercased()).font(DS.ui(10, weight: .semibold)).tracking(0.6).foregroundStyle(DS.faint)
                }
                Text(parts.value).font(DS.ui(12)).lineLimit(1)
            }
            .opacity(pin.pending == true ? 0.55 : 1)
        } else if pin.type == "work" {
            Text(label).font(DS.ui(12)).italic().lineLimit(1)
                .opacity(pin.pending == true ? 0.55 : 1)
        } else {
            Text(label).font(DS.ui(12)).lineLimit(1)
                .opacity(pin.pending == true ? 0.55 : 1)
        }
    }

    private func openPin(_ pin: PinItem) {
        switch pin.type {
        case "note": router.navigate(to: .note(id: pin.id, editFirst: false))
        case "pile": router.navigate(to: .pile(id: pin.id))
        case "work": router.navigate(to: .work(id: pin.id))
        case "idea": router.navigate(to: .idea(id: pin.id))
        case "auth", "author": router.navigate(to: .author(id: pin.id))
        case "time":
            // Time pins are select-only on every surface (U13):
            // navigate to the subject, never start a timer.
            router.navigate(to: .time(subject: pin.id))
        default:
            router.navigate(to: .starred)
        }
    }

    private var detail: some View {
        // One stack for the active section only. Keeping every
        // visited section mounted (hidden) preserved scroll/state,
        // but NavigationSplitView merges title, searchable, and
        // toolbar chrome from ALL mounted NavigationStacks in the
        // detail column regardless of opacity/hit-testing — so
        // Notes showed the Time title, PileList's "Search piles",
        // and one wordmark+Theme pair per prewarmed section.
        // Per-section paths live in the router, so back stacks
        // survive; only the active root contributes chrome.
        NavigationStack(path: router.pathBinding(router.section)) {
            sectionView(router.section)
                .navigationDestination(for: Route.self) { RouteDestination(route: $0) }
        }
        // A refresh (#431) rebuilds the stack's views so the
        // current screen re-fetches; the router's per-section
        // paths survive, so Back still goes where it did.
        .id("\(router.section.rawValue)-\(state.refreshToken)")
    }

    @ViewBuilder
    private func sectionView(_ id: SectionID) -> some View {
        switch id {
        case .time: TimeView(preselectSubject: router.timePreselect)
        case .timeline: LibraryTimelineView()
        case .piles: PileListView()
        case .works: WorksListView()
        case .authors: AuthorsListView()
        case .ideas: IdeasListView()
        case .filter: NotesView(startFilterOpen: true, sectionID: .filter, handlesNewNote: false)
        case .search: SearchView()
        case .flip: FlipView()
        case .starred: PinsView()
        case .listen: ListenPlaylistView()
        case .edition: EditionView()
        case .files: FileListView()
        case .importLoad: ImportView()
        case .maintenance: MaintenanceView()
        case .settings: SettingsView()
        default: NotesView()
        }
    }

}

/// Running timer at the foot of the sidebar: live elapsed, subject,
/// kind, and Stop & log — visible from every section.
struct SidebarTimerView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var subjectName = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                // Clicking the display jumps to the Time section to
                // modify the running entry. Stop stays separate.
                Button {
                    router.navigate(to: .time(subject: nil))
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "timer")
                            .font(DS.ui(12)).foregroundStyle(DS.accent)
                        if let at = state.timerStartedAt {
                            TimelineView(.periodic(from: Date(), by: 1)) { ctx in
                                Text(formatElapsed(ctx.date.timeIntervalSince(at) * 1000))
                                    .font(DS.ui(DS.FontSize.xl, weight: .semibold))
                                    .tabularDigits()
                            }
                        }
                    }
                }
                .buttonStyle(.plain)
                .dsHandCursor()
                .help("Open the Time section")
                Spacer()
                Button("Stop") {
                    Task { await state.stopAndLogTimer() }
                }
                .controlSize(.small)
            }
            Button {
                router.navigate(to: .time(subject: nil))
            } label: {
                KindSubjectLine(
                    kind: state.timerKind,
                    subject: subjectName.isEmpty ? (state.timerSubjectKey ?? "") : subjectName
                )
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .dsHandCursor()
            .help("Open the Time section")
            if let at = state.timerStartedAt {
                Text("Started \(at.formatted(date: .omitted, time: .shortened)) by \(clientAppLabel(state.timerStartedBy))")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, DS.Space.lg)
        .padding(.vertical, DS.Space.md)
        .background(DS.hover)
        .overlay(Rectangle().fill(DS.hairline).frame(height: 1), alignment: .top)
        .task(id: state.timerSubjectKey) { await resolveSubject() }
    }

    /// Labels via the one Kit subject service (U12); a pile/work
    /// name is fetched only when the service has no label beyond
    /// its "Pile"/"Work" fallback — the raw key never shows.
    private func resolveSubject() async {
        guard let key = state.timerSubjectKey else { return }
        let label = state.timerSubjectLabel
            ?? timeSubjectLabel(key: key, pinLabel: state.timerSubjectLabel)
        subjectName = label
        guard label == "Pile" || label == "Work" else { return }
        if case .pile(let id) = TimeSubjectKey.parse(key),
           let pile = try? await state.client.pile(id: id), let name = pile.name {
            subjectName = name
        } else if case .work(let id) = TimeSubjectKey.parse(key),
                  let work = try? await state.client.work(id: id), let name = work.name {
            subjectName = name
        }
    }
}
