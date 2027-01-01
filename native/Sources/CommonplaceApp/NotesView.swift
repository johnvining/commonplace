import SwiftUI
import CommonplaceKit
#if os(iOS)
import UIKit
import PhotosUI
#elseif os(macOS)
import AppKit
import UniformTypeIdentifiers
#endif

/// Recent notes home (web RecentList) + the Filter section's
/// second instance: a search/filter header over the shared
/// NoteListView. Changing the search or filters remounts the
/// list (web Filter key-remount), so paging/selection reset.
struct NotesView: View {
    var initialPile: PickOption? = nil
    var startFilterOpen: Bool = false
    var initialIdea: PickOption? = nil
    /// Which router section this instance is the root of (the Mac
    /// Filter section is a second instance; pushed instances are
    /// neither new-note handlers nor filter-seed consumers).
    var sectionID: SectionID = .notes
    var handlesNewNote: Bool = true
    /// The pushed Filter page (web /filter, U10): "Notes in all
    /// of" over always-open pile/idea pickers. The Mac Filter
    /// section root gets the same shape from `sectionID`.
    var filterPage: Bool = false
    /// Ids from a `/filter?piles=&ideas=` route: pills start as
    /// "…" placeholders and backfill their names (web Filter).
    var initialFilterPiles: [String] = []
    var initialFilterIdeas: [String] = []
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    /// False while mounted-but-hidden (MacRoot visited section /
    /// unselected tab): keep this instance's toolbar out of the
    /// active section's window toolbar. Defaults true elsewhere.
    @Environment(\.isKeyboardScopeActive) private var isActiveSection
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var search = ""
    @State private var appliedSearch = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var pileSel: [PickOption] = []
    @State private var ideaSel: [PickOption] = []
    @State private var error: String?
    @AppStorage("notesViewMode") private var viewMode = "full"
    @FocusState private var searchFocused: Bool
    @State private var filterExpanded = false

    /// Filter seeds land on the Mac Filter instance, or on the
    /// compact Notes tab (compact has no Filter section).
    private var acceptsFilterSeed: Bool {
        sectionID == .filter || (sectionID == .notes && sizeClass != .regular && handlesNewNote)
    }

    /// This instance IS the Filter page (pushed, or the Filter
    /// section root): web Filter shape instead of the home header.
    private var isFilterPage: Bool { filterPage || sectionID == .filter }

    /// Remount key: a new applied search / filter set is a new
    /// list (page 1, no selection), like the web's key-remount.
    private var listKey: String {
        [appliedSearch,
         pileSel.map(\.id).joined(separator: ","),
         ideaSel.map(\.id).joined(separator: ",")].joined(separator: "|")
    }

    var body: some View {
        VStack(spacing: 0) {
            // Home is the bare recent list, as on web (RecentList):
            // search lives in QuickBar/Find and filtering on the
            // Filter section, so no search field, New Note button,
            // or filter disclosure sits above the list here.
            if isFilterPage {
                filterHeader
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.md)
            }
            if let error {
                Text(error).font(DS.ui(12)).foregroundStyle(DS.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.bottom, DS.Space.sm)
            }
            if isFilterPage && pileSel.isEmpty && ideaSel.isEmpty {
                Text("Add piles and ideas to see the notes that have all of them.")
                    .font(DS.ui(13)).foregroundStyle(DS.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
                Spacer()
            } else {
                noteList
                    .id(listKey)
            }
        }
        .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: router.newNoteToken) {
            if handlesNewNote { createNote() }
        }
        .onChange(of: router.filterSeedToken) { applyFilterSeed() }
        .navigationTitle(isFilterPage ? "Filter notes" : "Notes")
        .keyboardTextInput(searchFocused)
        .toolbar {
            if isActiveSection {
                if sizeClass == .regular {
                    ToolbarItem(placement: .primaryAction) {
                        Button { createNote() } label: {
                            Label("New Note", systemImage: "square.and.pencil")
                        }
                        .accessibilityIdentifier(A11yID.notesNew)
                        .help("Create a new note (Cmd+N)")
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    UnifiedViewSelector(mode: $viewMode)
                }
                // The segmented picker draws its own outline; the
                // toolbar's shared glass pill behind it read as a
                // second one (#428, iOS 26+).
                .sharedBackgroundVisibilityIfAvailable(.hidden)
            }
        }
        .task {
            if startFilterOpen { filterExpanded = true }
            if let initialPile, pileSel.isEmpty { pileSel = [initialPile] }
            else if let initialIdea, ideaSel.isEmpty { ideaSel = [initialIdea] }
            if isFilterPage && pileSel.isEmpty && ideaSel.isEmpty
                && (!initialFilterPiles.isEmpty || !initialFilterIdeas.isEmpty) {
                pileSel = initialFilterPiles.map { PickOption(id: $0, name: "…") }
                ideaSel = initialFilterIdeas.map { PickOption(id: $0, name: "…") }
            }
            backfillFilterNames()
        }
    }

    /// The list for the applied search/filters. Plain home pages
    /// open-ended through `note/all/:page`; pile/idea filters
    /// page by skip at 500 with totals; a text search is one
    /// unpaged result set (web findNotes), locally intersected
    /// with the filters when both are set.
    @ViewBuilder
    private var noteList: some View {
        let piles = pileSel.map(\.id)
        let ideas = ideaSel.map(\.id)
        let query = appliedSearch
        if !piles.isEmpty || !ideas.isEmpty {
            if query.isEmpty {
                NoteListView(
                    fetchPage: { page in
                        let r = try await state.client.filterNotesPaged(
                            piles: piles, ideas: ideas,
                            skip: (page - 1) * entityNotesPageSize, limit: entityNotesPageSize)
                        return (r.value, r.total)
                    },
                    pageSize: entityNotesPageSize,
                    keyboardActive: !searchFocused
                )
            } else {
                NoteListView(
                    fetchPage: { _ in
                        let all = try await state.client.filterNotes(piles: piles, ideas: ideas)
                        let q = query.lowercased()
                        return (all.filter {
                            ($0.title ?? "").lowercased().contains(q)
                                || ($0.text ?? "").lowercased().contains(q)
                                || ($0.take ?? "").lowercased().contains(q)
                        }, nil)
                    },
                    noPaging: true,
                    keyboardActive: !searchFocused
                )
            }
        } else if !query.isEmpty {
            NoteListView(
                fetchPage: { _ in (try await state.client.findNotes(searchString: query), nil) },
                noPaging: true,
                keyboardActive: !searchFocused
            )
        } else {
            NoteListView(
                fetchPage: { page in
                    let r = try await state.client.recentNotesPaged(page: page)
                    return (r.value, r.total)
                },
                seedNotes: state.recentNotesCache,
                keyboardActive: !searchFocused,
                onFirstPageLoaded: { state.recentNotesCache = $0 }
            )
        }
    }

    private var headerControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                TextField("Search notes", text: $search)
                    .accessibilityIdentifier(A11yID.notesSearch)
                    .focused($searchFocused)
                    .font(DS.ui(14))
                    .onSubmit { appliedSearch = search }
                    .onChange(of: search) { scheduleSearch() }
                #if os(macOS)
                Button("＋ Note") { createNote() }
                    .accessibilityIdentifier(A11yID.notesNew)
                    .font(DS.ui(13, weight: .medium))
                    .buttonStyle(.borderless)
                #else
                Button("＋ Note") { createNote() }
                    .accessibilityIdentifier(A11yID.notesNew)
                    .keyboardShortcut("n", modifiers: .command)
                    .font(DS.ui(13, weight: .medium))
                    .buttonStyle(.borderless)
                #endif
            }
            DisclosureGroup("Filter by pile / idea", isExpanded: $filterExpanded) {
                VStack(alignment: .leading, spacing: 8) {
                    DSLabel(text: "Piles")
                    pilePicker
                    DSLabel(text: "Ideas")
                    ideaPicker
                    DSButton(title: "Clear filters") {
                        search = ""; appliedSearch = ""; pileSel = []; ideaSel = []
                    }
                    .font(DS.ui(12))
                }
                .padding(.top, 6)
            }
            .font(DS.ui(13))
            .foregroundStyle(DS.muted)
        }
    }

    /// The Filter page header (web Filter): the "Notes in all
    /// of" title over the two pickers, always open. The pickers
    /// only ever add existing records — with no create handler,
    /// typing a new name does nothing (web `ignoreNew`).
    private var filterHeader: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            Text("Notes in all of")
                .font(DS.pageTitle())
                .foregroundStyle(DS.ink)
            DSLabel(text: "Piles")
            pilePicker
            DSLabel(text: "Ideas")
            ideaPicker
        }
    }

    private var pilePicker: some View {
        PillEditor(
            placeholder: "Add a pile…",
            tint: DS.pileSoft,
            selected: $pileSel,
            load: { q in
                ((try? await state.client.autocompletePiles(q)) ?? [])
                    .compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "", subtitle: yearsLabel(p)) } }
            },
            onAdd: { pileSel.append($0) },
            onRemove: { opt in pileSel.removeAll { $0.id == opt.id } },
            pileLabels: true
        )
    }

    private var ideaPicker: some View {
        PillEditor(
            placeholder: "Add an idea…",
            tint: DS.accentSoft,
            selected: $ideaSel,
            load: { q in
                ((try? await state.client.autocompleteIdeas(q)) ?? [])
                    .compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "", subtitle: yearsLabel(i)) } }
            },
            onAdd: { ideaSel.append($0) },
            onRemove: { opt in ideaSel.removeAll { $0.id == opt.id } }
        )
    }

    /// A router filter seed (Narrow / deep-linked filter): adopt
    /// its piles/ideas, on the instance that owns Filter.
    private func applyFilterSeed() {
        guard acceptsFilterSeed, let seed = router.filterSeed else { return }
        filterExpanded = true
        pileSel = seed.piles
        ideaSel = seed.ideas
        backfillFilterNames()
    }

    /// Names for filter pills that arrived by id only (web
    /// Filter's lookup effect): pills show "…" until the name
    /// lands, "?" if the record can't be fetched.
    private func backfillFilterNames() {
        let pileIds = pileSel.filter { $0.name == "…" || $0.name == $0.id }.map(\.id)
        let ideaIds = ideaSel.filter { $0.name == "…" || $0.name == $0.id }.map(\.id)
        guard !pileIds.isEmpty || !ideaIds.isEmpty else { return }
        if !pileIds.isEmpty {
            pileSel = pileSel.map { pileIds.contains($0.id) ? PickOption(id: $0.id, name: "…") : $0 }
        }
        if !ideaIds.isEmpty {
            ideaSel = ideaSel.map { ideaIds.contains($0.id) ? PickOption(id: $0.id, name: "…") : $0 }
        }
        Task {
            for id in pileIds {
                let name = (try? await state.client.pile(id: id))?.name ?? "?"
                await MainActor.run {
                    pileSel = pileSel.map { $0.id == id ? PickOption(id: id, name: name) : $0 }
                }
            }
            for id in ideaIds {
                let name = (try? await state.client.idea(id: id))?.name ?? "?"
                await MainActor.run {
                    ideaSel = ideaSel.map { $0.id == id ? PickOption(id: id, name: name) : $0 }
                }
            }
        }
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            await MainActor.run { appliedSearch = search }
        }
    }

    private func createNote() {
        Task {
            do {
                let created = try await state.client.createNote()
                guard let id = created._id else { return }
                await MainActor.run {
                    state.entities.upsert(created)
                    state.invalidateLibraryData()
                    router.push(.note(id: id, editFirst: true))
                }
            } catch {
                await MainActor.run { self.error = "Could not create note — retry." }
            }
        }
    }
}

/// Human-readable API failure for list footers.
func describe(_ error: Error) -> String {
    if let api = error as? APIError {
        switch api {
        case .unauthorized(let m): return m ?? "signed out — log in again"
        case .forbidden(let m): return m ?? "forbidden"
        case .notFound(let m): return m ?? "not found"
        case .clientError(_, let m): return m ?? "request failed"
        case .serverError(let s, let m): return m ?? "server error \(s)"
        case .decoding(let d): return "bad response (\(d.prefix(90)))"
        case .transport(let t): return "unreachable (\(t.prefix(60)))"
        }
    }
    return error.localizedDescription
}

private extension Note {
    /// Stable across renders (no fresh UUID per evaluation).
    var stableId: String { _id ?? ["n", title, text].compactMap { $0 }.joined(separator: "|") }
}

/// Pin/star label (web Note.getNoteLabel): the title, else the
/// first 80 chars of text, else "Untitled Note".
func notePinLabel(_ note: Note) -> String {
    if let t = note.title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty { return t }
    if let t = note.text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
        return t.count > 80 ? String(t.prefix(80)) + "..." : t
    }
    return "Untitled Note"
}

// MARK: - Shared note list (web NoteList)

/// One replace-paging note list for every host (plan §2.4/U7):
/// FULL/SLIM/GRID/RESULT/TILE presentations, "p. N of M · T
/// notes" pager top and bottom, two-try loads with
/// Loading/Retry/"No notes found.", the compact multi-select
/// bulk bar (visible only with a non-empty selection), j/k that
/// cross pages, `[`/`]` paging, and image prefetch as rows
/// appear. Hosts supply `fetchPage`; entity lists pass
/// `pageSize: 500` so totals become a last page; open-ended
/// lists (home) page until an empty page marks the end.
struct NoteListView: View {
    let fetchPage: (Int) async throws -> (notes: [Note], total: Int?)
    var pageSize: Int? = nil
    var noPaging: Bool = false
    var hideCitation: Bool = false
    var forcedMode: NoteViewMode? = nil
    var highlight: String? = nil
    var seedNotes: [Note] = []
    /// Host inside a List section (entity detail pages, U7):
    /// renders the same content without its own ScrollView
    /// (nested same-axis scroll views never size), eager rows
    /// instead of Lazy (a Lazy stack collapses in a List cell).
    /// Fetch/paging/freshening/bulk are unchanged; list keyboard
    /// scopes stay off because the host route is on the stack.
    var embedded: Bool = false
    /// Hosts deactivate the list scopes while their own fields
    /// (the home search field) own the keyboard.
    var keyboardActive: Bool = true
    var onFirstPageLoaded: (([Note]) -> Void)? = nil
    /// Work page PDF linkage (#479/#480): anchors by note id and
    /// whether the work has any attached PDF. Hosts without PDFs
    /// pass nothing and rows are unchanged.
    var pdfAnchors: [String: [PdfNoteAnchor]] = [:]
    var hasPdf: Bool = false
    var onOpenPdf: ((PdfNoteAnchor) -> Void)? = nil

    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.openWindow) private var openWindow
    @AppStorage("notesViewMode") private var storedMode = "full"

    @State private var notes: [Note]? = nil
    @State private var page = 1
    @State private var total: Int? = nil
    @State private var atEnd = false
    @State private var pageLoading = false
    @State private var loadFailed = false
    @State private var error: String? = nil
    @State private var notice: String? = nil
    @State private var focusedIndex: Int? = nil
    @State private var selectedIds: Set<String> = []
    @State private var anchorIndex = 0
    @State private var expandedIds: Set<String> = []
    /// True inline-in-list editing (U8): the card for this note
    /// renders the editor in place in `inlineMode` instead of
    /// navigating to the note page. Open (title/Enter/o) still
    /// pushes the detail page, as on web.
    @State private var inlineNoteId: String? = nil
    @State private var inlineMode: NoteMode = .edit
    @State private var readerRequest: ReaderRequest? = nil
    @State private var confirmingBulkDelete = false
    @State private var confirmingBulkOcr = false
    @State private var confirmingBulkSuggest = false
    @State private var confirmingSingleDelete: Note? = nil
    @State private var bulkKind: String? = nil
    @State private var showingBulkPicker = false
    @State private var loadGeneration = 0

    struct ReaderRequest: Identifiable {
        let note: Note
        let index: Int
        var id: String { (note._id ?? "") + "-\(index)" }
    }

    private var mode: NoteViewMode {
        forcedMode ?? NoteViewMode(rawValue: storedMode) ?? .full
    }

    private var pagesAllowed: Bool { !noPaging }

    private var lastPage: Int? {
        noteListLastPage(total: total, pageSize: pageSize)
    }

    private var focusedNote: Note? {
        guard let notes, let focusedIndex, notes.indices.contains(focusedIndex)
        else { return nil }
        return state.entities.freshened(notes[focusedIndex])
    }

    /// Rows render the EntityStore's freshest copy per id (U14):
    /// an edit saved in a detail (or another window) shows here
    /// without a refetch. Fetch order/selection stay local.
    private func rendered(_ notes: [Note]) -> [Note] {
        // Touch revision so store mutations re-render this list.
        _ = state.entities.revision
        return state.entities.freshened(notes)
    }

    /// The pager shows whenever there may be more than one page
    /// (web fullPager); compact lists always carry the top bar,
    /// pager included.
    private var showPager: Bool {
        guard pagesAllowed else { return false }
        if mode.isCompact { return true }
        if let lastPage { return lastPage > 1 }
        return page > 1 || (notes?.count ?? 0) > 1
    }

    private var scopesActive: Bool {
        keyboardActive && inlineNoteId == nil
            && !showingBulkPicker && !confirmingBulkDelete
            && !confirmingBulkOcr && !confirmingBulkSuggest
            && confirmingSingleDelete == nil && readerRequest == nil
            && router.currentStack.isEmpty
    }

    /// The scrollable content proper, shared by the standalone
    /// (own ScrollView) and embedded (host List section) shells.
    private var listContent: some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: 0).id("notelist-top")
            topBar
            if let error {
                Text(error).font(DS.ui(12)).foregroundStyle(DS.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
            }
            if let notice {
                Text(notice).font(DS.ui(12)).foregroundStyle(DS.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
            }
            listStates
            if let notes, !notes.isEmpty {
                let fresh = rendered(notes)
                if mode == .tile { tileBody(fresh) } else { rowsBody(fresh) }
            }
            if showPager && !(notes?.isEmpty ?? true) {
                pagerRow
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
            }
        }
        // Web measure: rows never stretch past the detail
        // column of the 1180 shell. Left-aligned, beside the
        // sidebar, like .app-content.
        .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    var body: some View {
        Group {
            if embedded {
                listContent
            } else {
                ScrollViewReader { proxy in
                    ScrollView { listContent }
                        .refreshable { await loadFirstPage() }
                        .onChange(of: focusedIndex) { _, newIndex in
                            // j/k focus must pull the list with it, not walk off-screen.
                            guard let notes, let newIndex, notes.indices.contains(newIndex) else { return }
                            proxy.scrollTo(notes[newIndex].stableId, anchor: .center)
                        }
                        .onChange(of: page) {
                            proxy.scrollTo("notelist-top", anchor: .top)
                        }
                }
            }
        }
        .task { await loadFirstPage() }
        // Silent 45s poll (#543/#544), Reader-pattern: the Kit
        // gate skips cycles while editing/confirming/picking;
        // publish-only-on-change, defer-on-focused-removal and
        // selection remapping live in silentReloadCurrentPage.
        // Embedded lists ride their host's loads, so only the
        // standalone list polls.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: !embedded,
                        isEditing: inlineNoteId != nil,
                        isConfirming: confirmingBulkDelete || confirmingBulkOcr
                            || confirmingBulkSuggest || confirmingSingleDelete != nil,
                        isPicking: showingBulkPicker || readerRequest != nil,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentReloadCurrentPage()
            }
        }
        .onChange(of: storedMode) {
            // Switching into Full keeps a focused note, or else
            // focuses the first (web componentDidUpdate). Only
            // Full pre-focuses; compact modes start unfocused.
            if mode == .full, focusedIndex == nil, let notes, !notes.isEmpty { focusedIndex = 0 }
        }
        .keyboardShortcuts(.noteList, isActive: scopesActive, actions: noteListActions)
        .keyboardShortcuts(.noteSelected, isActive: scopesActive && mode == .full && focusedNote != nil,
                           actions: noteSelectedActions)
        .confirmationDialog(
            "Do you want to permanently delete \(selectedIds.count) notes?",
            isPresented: $confirmingBulkDelete) {
            Button("Delete", role: .destructive) { deleteSelected() }
        }
        .confirmationDialog(
            "Process \(selectedIds.count) notes with OCR? This will update notes that have no text.",
            isPresented: $confirmingBulkOcr) {
            Button("OCR") { runBulkOcr() }
                .keyboardShortcut("a", modifiers: .command)
        }
        .confirmationDialog(
            "Suggest titles for \(selectedIds.count) notes?",
            isPresented: $confirmingBulkSuggest) {
            Button("Suggest titles") { runBulkSuggestTitles() }
                .keyboardShortcut("a", modifiers: .command)
        }
        .confirmationDialog(
            "Are you sure you want to delete this note?",
            isPresented: Binding(
                get: { confirmingSingleDelete != nil },
                set: { if !$0 { confirmingSingleDelete = nil } })) {
            Button("Delete", role: .destructive) {
                if let note = confirmingSingleDelete { deleteSingle(note) }
                confirmingSingleDelete = nil
            }
        }
        .sheet(isPresented: $showingBulkPicker) { bulkPickerSheet }
        .sheet(item: $readerRequest) { request in
            NoteImageReaderView(note: request.note, initialIndex: request.index)
        }
    }

    // MARK: Top bar: bulk actions, or Select All + pager

    @ViewBuilder
    private var topBar: some View {
        if mode.isCompact {
            if !selectedIds.isEmpty {
                bulkBar
            } else {
                HStack(spacing: 8) {
                    DSButton(title: "Select All") { selectAll() }
                        .help("Select All (*)")
                    Spacer()
                    if showPager { pagerRow }
                }
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.vertical, DS.Space.sm)
            }
        } else if showPager {
            pagerRow
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.vertical, DS.Space.sm)
        }
    }

    /// Visible bulk bar (web multi-select-top-bar): the actions
    /// also exist as keys, but never only as keys. Shown only
    /// with a non-empty selection.
    private var bulkBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Text("\(selectedIds.count) selected")
                    .font(DS.ui(12, weight: .semibold)).foregroundStyle(DS.muted)
                DSButton(title: "Delete") { confirmingBulkDelete = true }.help("Delete (#)")
                DSButton(title: "Idea") { startBulk("idea") }.help("Idea (Ctrl+T)")
                DSButton(title: "Work") { startBulk("work") }.help("Work (w)")
                DSButton(title: "Author") { startBulk("auth") }.help("Author (@)")
                DSButton(title: "Pile") { startBulk("pile") }.help("Pile (p)")
                DSButton(title: "OCR") { confirmingBulkOcr = true }.help("OCR (Ctrl+R)")
                DSButton(title: "Suggest Title") { confirmingBulkSuggest = true }.help("Suggest Title (Ctrl+S)")
                DSButton(title: "List to Clipboard") { copySelectedAsList() }.help("List to Clipboard (y)")
                DSButton(title: "Unselect All") { clearSelection() }.help("Unselect All (Esc or *)")
            }
            .padding(.horizontal, DS.Space.contentMargin)
        }
        .padding(.vertical, DS.Space.sm)
    }

    /// "p. N of M · T notes" + prev/next; each arrow hides at
    /// its end (web renderPager positions), both disable while
    /// a page loads.
    private var pagerRow: some View {
        HStack(spacing: 8) {
            Text(noteListPagerLabel(page: page, lastPage: lastPage, total: total,
                                    pageLoading: pageLoading))
                .font(DS.ui(12)).foregroundStyle(DS.muted).tabularDigits()
            Spacer()
            if page > 1 {
                DSButton(title: "‹") { goToPage(page - 1) }
                    .disabled(pageLoading)
                    .help("Previous page ([)")
                    .accessibilityLabel("Previous page")
            }
            if noteListCanPageForward(page: page, lastPage: lastPage, atEnd: atEnd, pageLoading: false) {
                DSButton(title: "›") { goToPage(page + 1) }
                    .disabled(pageLoading)
                    .help("Next page (])")
                    .accessibilityLabel("Next page")
            }
        }
    }

    // MARK: Load states (web: Loading / Retry / No notes found.)

    @ViewBuilder
    private var listStates: some View {
        if notes == nil && loadFailed {
            HStack(spacing: 8) {
                Text("Couldn't load notes.").font(DS.ui(13)).foregroundStyle(DS.muted)
                DSButton(title: "Retry") { Task { await loadFirstPage() } }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)
        } else if notes == nil {
            Text("Loading...").font(DS.ui(13)).foregroundStyle(DS.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.vertical, DS.Space.sm)
        } else if notes?.isEmpty == true {
            Text("No notes found.").font(DS.ui(13)).foregroundStyle(DS.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.vertical, DS.Space.sm)
        }
    }

    // MARK: Row bodies per presentation

    @ViewBuilder
    private func noteRows(_ notes: [Note]) -> some View {
        ForEach(Array(notes.enumerated()), id: \.element.stableId) { idx, n in
            HairlineRow(
                isSelected: idx == focusedIndex,
                isChecked: selectedIds.contains(n._id ?? ""),
                selectionStyle: mode == .full || mode == .result ? .standard : .slim,
                verticalPadding: mode == .full ? DS.Space.lg
                    : mode == .result ? DS.Space.buttonPadH : DS.Space.md,
                // Slim: worn stripe at the row edge, full height,
                // not jammed between the select circle and text.
                wornOpenCount: mode == .slim ? n.openCount : nil
            ) {
                focusedIndex = idx
                open(n)
            } content: {
                rowContent(note: n, index: idx)
            }
            .id(n.stableId)
            .accessibilityIdentifier(A11yID.noteRow)
            .onAppear { prefetchNoteImages(state: state, note: n) }
            .contextMenu { noteContextMenu(n, index: idx) }
        }
    }

    private func rowsBody(_ notes: [Note]) -> some View {
        Group {
            // A Lazy stack collapses inside a List cell; embedded
            // hosts render the (single, replace-paged) page eagerly.
            if embedded {
                VStack(spacing: 0) { noteRows(notes) }
            } else {
                LazyVStack(spacing: 0) { noteRows(notes) }
            }
        }
    }

    private func tileBody(_ notes: [Note]) -> some View {
        // 210 fits exactly four tiles across the capped measure
        // (962pt), so wide windows show four up like the web's
        // tiles while narrow widths still collapse to 1-2.
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 210), spacing: 12)],
            alignment: .leading, spacing: 12
        ) {
            ForEach(Array(notes.enumerated()), id: \.element.stableId) { idx, n in
                NoteTileView(
                    note: n,
                    selected: selectedIds.contains(n._id ?? ""),
                    onToggle: { markChecked(idx) },
                    onShiftToggle: { markShiftChecked(idx) },
                    onOpen: { focusedIndex = idx; open(n) },
                    pdfAnchors: pdfAnchors[n._id ?? ""] ?? [],
                    hasPdf: hasPdf,
                    onOpenPdf: onOpenPdf
                )
                .overlay(
                    RoundedRectangle(cornerRadius: DS.Radius.tag)
                        .stroke(idx == focusedIndex ? DS.accent : Color.clear, lineWidth: 2)
                )
                .id(n.stableId)
                .accessibilityIdentifier(A11yID.noteRow)
                .onAppear { prefetchNoteImages(state: state, note: n) }
                .contextMenu { noteContextMenu(n, index: idx) }
            }
        }
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.vertical, DS.Space.md)
    }

    @ViewBuilder
    private func rowContent(note: Note, index: Int) -> some View {
        switch mode {
        case .full:
            if let inlineNoteId, inlineNoteId == note._id {
                NoteInlineEditor(
                    note: note, initialMode: inlineMode,
                    onClose: { self.inlineNoteId = nil },
                    onUpdated: { updated in
                        state.entities.upsert(updated)
                        state.invalidateLibraryData()
                        if let idx = notes?.firstIndex(where: { $0._id == updated._id }) {
                            notes?[idx] = updated
                        }
                    })
            } else {
                NoteCardView(
                    note: note,
                    isSelected: index == focusedIndex,
                    hideCitation: hideCitation,
                    expanded: expandedIds.contains(note._id ?? ""),
                    onExpand: { if let id = note._id { expandedIds.insert(id) } },
                    onOpen: { focusedIndex = index; open(note) },
                    onOpenEditor: { beginInlineEdit(note, mode: $0, index: index) },
                    onOpenImage: { readerRequest = ReaderRequest(note: note, index: $0) },
                    onDelete: { confirmingSingleDelete = note },
                    pdfAnchors: pdfAnchors[note._id ?? ""] ?? [],
                    hasPdf: hasPdf,
                    onOpenPdf: onOpenPdf
                )
            }
        case .slim:
            HStack(alignment: .top, spacing: 8) {
                SelectToggle(
                    selected: selectedIds.contains(note._id ?? ""),
                    onToggle: { markChecked(index) },
                    onShiftToggle: { markShiftChecked(index) }
                )
                NoteRow(
                    note: note,
                    pdfAnchors: pdfAnchors[note._id ?? ""] ?? [],
                    hasPdf: hasPdf,
                    onOpenPdf: onOpenPdf,
                    showsWornStripe: false)
            }
        case .grid:
            NoteGridRow(
                note: note,
                selected: selectedIds.contains(note._id ?? ""),
                onToggle: { markChecked(index) },
                onShiftToggle: { markShiftChecked(index) },
                pdfAnchors: pdfAnchors[note._id ?? ""] ?? [],
                hasPdf: hasPdf,
                onOpenPdf: onOpenPdf
            )
        case .result:
            NoteResultRow(
                note: note, highlight: highlight,
                pdfAnchors: pdfAnchors[note._id ?? ""],
                hasPdf: hasPdf, onOpenPdf: onOpenPdf)
        case .tile:
            EmptyView() // tiles render in tileBody, never here
        }
    }

    // MARK: Loading + replace-paging

    /// Two tries, then Retry (web loadFirstPage/fetchPage). A
    /// seed (the home session cache) shows instantly while the
    /// first page refreshes in place.
    private func loadFirstPage() async {
        loadGeneration += 1
        let generation = loadGeneration
        loadFailed = false
        if notes == nil && !seedNotes.isEmpty {
            notes = seedNotes
            if mode == .full { focusedIndex = 0 }
        }
        let result = await fetchTwice { try await fetchPage(1) }
        // Cancellation is silent: a superseded load never paints
        // a failure (and never "unreachable").
        if Task.isCancelled { return }
        guard generation == loadGeneration else { return }
        guard let result else {
            if notes == nil { loadFailed = true }
            else { error = "Couldn't load notes." }
            return
        }
        state.entities.upsert(result.notes)
        notes = result.notes
        total = result.total
        page = 1
        atEnd = false
        clearSelection()
        focusedIndex = (result.notes.isEmpty || mode != .full) ? nil : 0
        onFirstPageLoaded?(result.notes)
    }

    /// Replace-paging (web goToPage): the new page replaces the
    /// old, selection clears, focus lands first (or last when
    /// j/k crossed backwards). An empty open-ended page means
    /// the end: stay put and remember it.
    private func goToPage(_ wanted: Int, selectAt: Int? = nil) {
        guard wanted >= 1, !pageLoading else { return }
        pageLoading = true
        loadGeneration += 1
        let generation = loadGeneration
        Task {
            let result = await fetchTwice { try await fetchPage(wanted) }
            guard generation == loadGeneration else { return }
            pageLoading = false
            guard let result else { error = "Couldn't load notes."; return }
            if result.notes.isEmpty && wanted > page {
                atEnd = true
                return
            }
            state.entities.upsert(result.notes)
            notes = result.notes
            total = result.total
            page = wanted
            atEnd = false
            clearSelection()
            if result.notes.isEmpty { focusedIndex = nil }
            else if let selectAt { focusedIndex = min(selectAt, result.notes.count - 1) }
            else { focusedIndex = 0 }
        }
    }

    private func reloadCurrentPage() {
        loadGeneration += 1
        let generation = loadGeneration
        let current = page
        Task {
            let result = await fetchTwice { try await fetchPage(current) }
            if Task.isCancelled { return }
            guard generation == loadGeneration, let result else { return }
            state.entities.upsert(result.notes)
            notes = result.notes
            total = result.total
            if let focusedIndex, focusedIndex >= result.notes.count {
                self.focusedIndex = result.notes.isEmpty ? nil : result.notes.count - 1
            }
        }
    }

    /// One silent poll cycle against the current page. A failed
    /// fetch keeps the stale page and paints nothing — no error,
    /// no banner. Publishing defers whole when it would remove
    /// the focused row; otherwise focus remaps by stable id and
    /// the multi-selection keeps only surviving ids.
    private func silentReloadCurrentPage() async {
        guard let current = notes, !pageLoading else { return }
        let generation = loadGeneration
        let currentPage = page
        guard let result = try? await fetchPage(currentPage) else { return }
        if Task.isCancelled { return }
        guard generation == loadGeneration, page == currentPage else { return }

        let oldIds = current.map(\.stableId)
        let newIds = result.notes.map(\.stableId)
        let focusedId = focusedIndex.flatMap {
            current.indices.contains($0) ? current[$0].stableId : nil
        }
        if silentWouldRemoveFocused(focusedId: focusedId, newIds: newIds) {
            return
        }
        let changed = silentShouldPublish(
            old: pageSignature(notes: current, total: total),
            new: pageSignature(notes: result.notes, total: result.total))
        guard changed else { return }

        state.entities.upsert(result.notes)
        notes = result.notes
        total = result.total
        if let focusedId,
           let remapped = silentRemappedSelection(
               selectedId: focusedId, oldIds: oldIds, newIds: newIds),
           let index = newIds.firstIndex(of: remapped) {
            focusedIndex = index
        } else if let index = focusedIndex, index >= result.notes.count {
            focusedIndex = result.notes.isEmpty ? nil : result.notes.count - 1
        }
        selectedIds.formIntersection(Set(result.notes.compactMap(\._id)))
    }

    /// Content signature for publish-only-on-change: Note is
    /// Codable but not Equatable, so compare canonical JSON of
    /// the page plus its total.
    private func pageSignature(notes: [Note], total: Int?) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        var data = (try? encoder.encode(notes)) ?? Data()
        data.append(Data("|\(total.map(String.init) ?? "nil")".utf8))
        return data
    }

    // MARK: Selection (compact circles; web markChecked)

    private func markChecked(_ index: Int) {
        guard let notes, notes.indices.contains(index), let id = notes[index]._id else { return }
        if selectedIds.contains(id) { selectedIds.remove(id) } else { selectedIds.insert(id) }
        anchorIndex = index
        focusedIndex = index
    }

    /// Shift-click selects the whole range from the anchor
    /// (either direction; the web's forward-only walk with its
    /// above-anchor TODO is not replicated).
    private func markShiftChecked(_ index: Int) {
        guard let notes, notes.indices.contains(index), notes.indices.contains(anchorIndex)
        else { markChecked(index); return }
        for i in min(anchorIndex, index)...max(anchorIndex, index) {
            if let id = notes[i]._id { selectedIds.insert(id) }
        }
        focusedIndex = index
    }

    private func selectAll() {
        selectedIds = Set((notes ?? []).compactMap(\._id))
    }

    private func clearSelection() {
        selectedIds = []
        anchorIndex = 0
    }

    private func toggleSelectAll() {
        selectedIds.isEmpty ? selectAll() : clearSelection()
    }

    /// Selected ids in page order (web getSelectedIndices order).
    private var selectedInOrder: [String] {
        (notes ?? []).compactMap { n in n._id.flatMap { selectedIds.contains($0) ? $0 : nil } }
    }

    // MARK: Opening, focus movement, reader

    private func open(_ note: Note, edit: Bool = false) {
        open(note, startMode: edit ? .edit : .selected)
    }

    /// Open the note page (reading/selected). Editing modes no
    /// longer come here from lists — they edit inline (below);
    /// deep links/QuickBar `note` still land on the page editor.
    private func open(_ note: Note, startMode: NoteMode) {
        if let id = note._id {
            router.push(.note(id: id, editFirst: startMode == .edit, startMode: startMode))
        }
    }

    /// Edit in place in the list (web Note modes): the card
    /// swaps to NoteInlineEditor; list position/selection stay.
    private func beginInlineEdit(_ note: Note, mode: NoteMode, index: Int? = nil) {
        guard let id = note._id else { return }
        if let index { focusedIndex = index }
        inlineMode = mode
        inlineNoteId = id
    }

    private func beginInlineEditFocused(mode: NoteMode) {
        if let note = focusedNote { beginInlineEdit(note, mode: mode) }
    }

    private func openFocused(edit: Bool = false) {
        if edit { beginInlineEditFocused(mode: .edit) }
        else if let note = focusedNote { open(note) }
    }

    private func openFocused(startMode: NoteMode) {
        // Editing modes edit inline; reading opens the page.
        if startMode.isEditing { beginInlineEditFocused(mode: startMode) }
        else if let note = focusedNote { open(note, startMode: startMode) }
    }

    private func moveFocus(_ step: Int) {
        guard let notes else { return }
        switch noteListMove(
            currentIndex: focusedIndex, count: notes.count, step: step,
            page: page, lastPage: lastPage, atEnd: atEnd,
            pages: pagesAllowed, pageLoading: pageLoading) {
        case .focus(let index): focusedIndex = index
        case .nextPageFirst: goToPage(page + 1, selectAt: 0)
        case .prevPageLast: goToPage(page - 1, selectAt: Int.max)
        case .none: break
        }
    }

    /// Ctrl+J/K or an arrow with no reader open opens the reader
    /// at the first (forward) or last (back) image (web
    /// moveFocusedImage from closed).
    private func stepImageFromClosed(_ step: Int) {
        guard let note = focusedNote, let images = note.images, !images.isEmpty else { return }
        readerRequest = ReaderRequest(note: note, index: step > 0 ? 0 : images.count - 1)
    }

    private func toggleReaderForFocused() {
        guard let note = focusedNote, !(note.images?.isEmpty ?? true) else { return }
        readerRequest = ReaderRequest(note: note, index: 0)
    }

    private func copyFocusedNick() {
        guard let nick = focusedNote?.nick else { return }
        #if os(iOS)
        UIPasteboard.general.string = nick
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(nick, forType: .string)
        #endif
        showNotice("Copied \(nick)")
    }

    // MARK: Row long-press / right-click menu

    /// The same actions the note page and bulk bar carry, on
    /// the row: copy the text, copy the web link, file into a
    /// pile (the bulk picker with this one note selected), and
    /// edit (inline in Full, the note page editor elsewhere).
    @ViewBuilder
    private func noteContextMenu(_ note: Note, index: Int) -> some View {
        Button("Copy text", systemImage: "doc.on.doc") {
            copyNoteText(note)
        }
        .disabled(noteCopyText(note) == nil)
        Button("Copy link", systemImage: "link") {
            copyNoteLink(note)
        }
        .disabled(noteLink(note) == nil)
        Button("Copy PNG", systemImage: "photo") {
            copyNotePng(note)
        }
        .disabled(noteCopyText(note) == nil)
        Button("Add to pile", systemImage: "tray.full") {
            addNoteToPile(note, index: index)
        }
        .disabled(note._id == nil)
        Button("Edit", systemImage: "pencil") {
            focusedIndex = index
            if mode == .full {
                beginInlineEdit(note, mode: .edit, index: index)
            } else {
                open(note, edit: true)
            }
        }
        #if os(macOS)
        Divider()
        Button("Open in New Window") {
            if let id = note._id { openWindow(value: id) }
        }
        #endif
    }

    private func noteCopyText(_ note: Note) -> String? {
        for candidate in [note.text, note.take, note.title] {
            if let candidate,
               !candidate.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return candidate
            }
        }
        return nil
    }

    private func noteLink(_ note: Note) -> URL? {
        guard let id = note._id else { return nil }
        return state.webURL(path: "note/\(id)")
    }

    private func copyToPasteboard(_ text: String, notice: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
        showNotice(notice)
    }

    private func copyNoteText(_ note: Note) {
        guard let text = noteCopyText(note) else { return }
        copyToPasteboard(text, notice: "Copied text")
    }

    private func copyNoteLink(_ note: Note) {
        guard let link = noteLink(note) else { return }
        copyToPasteboard(link.absoluteString, notice: "Copied link")
    }

    private func copyNotePng(_ note: Note) {
        showNotice(NotePngCopy.copy(note: note)
            ? "Copied PNG"
            : "Could not copy PNG: the note has no readable text.")
    }

    private func addNoteToPile(_ note: Note, index: Int) {
        guard let id = note._id else { return }
        focusedIndex = index
        selectedIds = [id]
        anchorIndex = index
        startBulk("pile")
    }

    private func showNotice(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if notice == text { notice = nil }
        }
    }

    // MARK: Keyboard (web NoteList sections 4.1/4.2 + selection bar)

    private var noteListActions: [String: () -> Void] {
        var actions: [String: () -> Void] = [
            ShortcutID.noteListNext: { moveFocus(1) },
            ShortcutID.noteListPrev: { moveFocus(-1) },
            // Ctrl+P jumps to the focused note's first pile;
            // plain p edits the assignment (#455/#458 ruling).
            ShortcutID.noteListJumpPile: {
                if let pile = focusedNote?.piles?.first { router.push(.pile(id: pile.id)) }
            },
        ]
        if pagesAllowed && showPager {
            actions[ShortcutID.noteListPrevPage] = {
                if page > 1 && !pageLoading { goToPage(page - 1) }
            }
            actions[ShortcutID.noteListNextPage] = {
                if noteListCanPageForward(page: page, lastPage: lastPage, atEnd: atEnd, pageLoading: pageLoading) {
                    goToPage(page + 1)
                }
            }
        }
        if mode == .full {
            actions[ShortcutID.noteListOpenReturn] = { openFocused() }
            actions[ShortcutID.noteListOpen] = { openFocused() }
            actions[ShortcutID.noteListEditKey] = { openFocused(edit: true) }
            actions[ShortcutID.noteListEditCtrl] = { openFocused(edit: true) }
            // Full-view p / Ctrl+T enter pile/idea modes inline
            // in the list (plain key edits assignment, #455).
            actions[ShortcutID.noteListAddIdea] = { openFocused(startMode: .editIdeas) }
            actions[ShortcutID.noteListAddPile] = { openFocused(startMode: .editPiles) }
            if focusedIndex != nil {
                actions[ShortcutID.noteListDeselect] = { focusedIndex = nil }
            }
        }
        if mode.isCompact {
            // Enter/o open the focused note in every mode; checking
            // is x. Before this, Return was bound in Full only, so a
            // focused slim/grid/tile/result row did nothing on Enter.
            actions[ShortcutID.noteListOpenReturn] = { openFocused() }
            actions[ShortcutID.noteListOpen] = { openFocused() }
            actions[ShortcutID.noteListToggleSelect] = {
                if let focusedIndex { markChecked(focusedIndex) }
            }
            actions[ShortcutID.noteListSelectRange] = {
                if let focusedIndex { markShiftChecked(focusedIndex) }
            }
            actions[ShortcutID.noteListSelectAll] = { toggleSelectAll() }
            // Bulk keys act only with a non-empty selection (web
            // handleSelectionShortcut returns early otherwise).
            if !selectedIds.isEmpty {
                actions[ShortcutID.noteListDeleteSelected] = { confirmingBulkDelete = true }
                actions[ShortcutID.noteListAddIdea] = { startBulk("idea") }
                actions[ShortcutID.noteListAddWork] = { startBulk("work") }
                actions[ShortcutID.noteListAddAuthor] = { startBulk("auth") }
                actions[ShortcutID.noteListAddPile] = { startBulk("pile") }
                actions[ShortcutID.noteListOcrSelected] = { confirmingBulkOcr = true }
                actions[ShortcutID.noteListSuggestSelected] = { confirmingBulkSuggest = true }
                actions[ShortcutID.noteListCopySelected] = { copySelectedAsList() }
                actions[ShortcutID.noteListDeselect] = { clearSelection() }
            }
        }
        return actions
    }

    /// The focused full note's own keys (web Note section 5 in
    /// SELECTED mode): star, copy nick, show more, image reader.
    private var noteSelectedActions: [String: () -> Void] {
        guard let note = focusedNote, let id = note._id else { return [:] }
        var actions: [String: () -> Void] = [
            ShortcutID.noteSelectedEdit: { openFocused(edit: true) },
            ShortcutID.noteSelectedStar: {
                if state.pins.contains(where: { $0.type == "note" && $0.id == id }) {
                    state.queueUnpin(type: "note", id: id)
                } else {
                    state.queuePin(type: "note", id: id, label: notePinLabel(note), href: "/note/\(id)")
                }
            },
            ShortcutID.noteSelectedCopyNick: { copyFocusedNick() },
            ShortcutID.noteSelectedMore: { expandedIds.insert(id) },
            ShortcutID.noteSelectedDelete: { confirmingSingleDelete = note },
            ShortcutID.noteSelectedLinks: { openFocused(startMode: .editLinks) },
            ShortcutID.noteSelectedLinksAlias: { openFocused(startMode: .editLinks) },
        ]
        if !(note.images?.isEmpty ?? true) {
            actions[ShortcutID.noteSelectedReader] = { toggleReaderForFocused() }
            actions[ShortcutID.noteSelectedPrevImage] = { stepImageFromClosed(-1) }
            actions[ShortcutID.noteSelectedNextImage] = { stepImageFromClosed(1) }
            actions[ShortcutID.noteSelectedPrevImageKey] = { stepImageFromClosed(-1) }
            actions[ShortcutID.noteSelectedNextImageKey] = { stepImageFromClosed(1) }
        }
        return actions
    }

    // MARK: Bulk + single-note mutations (web NoteList bodies)

    private func deleteSelected() {
        let ids = selectedInOrder
        guard !ids.isEmpty else { return }
        Task {
            do {
                for id in ids { try await state.client.deleteNote(id: id) }
                await MainActor.run {
                    for id in ids { state.entities.remove(noteId: id) }
                    state.invalidateLibraryData()
                    clearSelection(); reloadCurrentPage()
                }
            } catch { await MainActor.run { self.error = "Delete failed: \(describe(error))" } }
        }
    }

    private func deleteSingle(_ note: Note) {
        guard let id = note._id else { return }
        Task {
            do {
                try await state.client.deleteNote(id: id)
                await MainActor.run {
                    state.entities.remove(noteId: id)
                    state.invalidateLibraryData()
                    // No blank gap where the note was (the web
                    // leaves one; plan §1 does not replicate it).
                    notes?.removeAll { $0._id == id }
                    if let focusedIndex, let notes, focusedIndex >= notes.count {
                        self.focusedIndex = notes.isEmpty ? nil : notes.count - 1
                    }
                }
            } catch { await MainActor.run { self.error = "Delete failed: \(describe(error))" } }
        }
    }

    private func runBulkOcr() {
        let ids = selectedInOrder
        guard !ids.isEmpty else { return }
        Task {
            do {
                _ = try await state.client.bulkOcr(noteIds: ids)
                await MainActor.run { clearSelection(); reloadCurrentPage() }
            } catch {
                // Web clears the selection even when OCR fails.
                await MainActor.run { self.error = "OCR failed: \(describe(error))"; clearSelection() }
            }
        }
    }

    private func runBulkSuggestTitles() {
        let ids = selectedInOrder
        guard !ids.isEmpty else { return }
        Task {
            do {
                _ = try await state.client.bulkSuggestTitles(noteIds: ids)
                await MainActor.run { clearSelection(); reloadCurrentPage() }
            } catch {
                await MainActor.run { self.error = "Suggest titles failed: \(describe(error))"; clearSelection() }
            }
        }
    }

    private func copySelectedAsList() {
        let ids = selectedInOrder
        guard !ids.isEmpty else { return }
        let chosen = (notes ?? []).filter { selectedIds.contains($0._id ?? "") }
        Task {
            let text: String
            var exported: Int? = nil
            if let rows = try? await state.client.bulkMarkdown(noteIds: ids) {
                let lines = rows.filter { $0.success == true }.compactMap { r -> String? in
                    guard let nick = r.nick, let title = r.title else { return nil }
                    return "- `\(nick)` \(title)"
                }
                // Web keeps the selection when nothing exported.
                if lines.isEmpty {
                    await MainActor.run { self.error = "No notes could be processed for markdown export" }
                    return
                }
                text = lines.joined(separator: "\n")
                exported = lines.count
            } else {
                text = chosen.map { n in
                    n.nick.map { "- `\($0)` \(notePinLabel(n))" } ?? "- \(notePinLabel(n))"
                }.joined(separator: "\n")
                exported = chosen.count
            }
            await MainActor.run {
                #if os(iOS)
                UIPasteboard.general.string = text
                #elseif os(macOS)
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
                #endif
                if let exported { showNotice("Exported \(exported) notes to clipboard as markdown") }
                clearSelection()
            }
        }
    }

    private func startBulk(_ kind: String) {
        guard !selectedIds.isEmpty else { return }
        bulkKind = kind
        showingBulkPicker = true
    }

    private var bulkPickerSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Add \(bulkKind ?? "") to \(selectedIds.count) note(s)")
                .font(DS.ui(15, weight: .semibold))
            TypeaheadField(
                placeholder: "Type to search…", profile: .legacy, pileLabels: bulkKind == "pile",
                load: { q in
                    switch bulkKind {
                    case "idea": return ((try? await state.client.autocompleteIdeas(q)) ?? []).compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "", subtitle: yearsLabel(i)) } }
                    case "work": return ((try? await state.client.autocompleteWorks(q)) ?? []).compactMap { w in w._id.map { PickOption(id: $0, name: w.name ?? "") } }
                    case "auth": return ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { authorPickOption($0, query: q) }
                    default: return ((try? await state.client.autocompletePiles(q)) ?? []).compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "", subtitle: yearsLabel(p)) } }
                    }
                },
                onPick: { opt in applyBulkTarget(opt); showingBulkPicker = false },
                onCreate: { name in createBulkTarget(name) }
            )
            HStack { Spacer(); DSButton(title: "Close") { showingBulkPicker = false } }
        }
        .padding(20)
        .frame(minWidth: 380, minHeight: 220)
    }

    private func createBulkTarget(_ name: String) {
        Task {
            do {
                let opt: PickOption?
                switch bulkKind {
                case "idea": opt = try await state.client.createIdea(name: name)._id.map { PickOption(id: $0, name: name) }
                case "work": opt = try await state.client.createWork(name: name)._id.map { PickOption(id: $0, name: name) }
                case "auth": opt = try await state.client.createAuthor(name: name)._id.map { PickOption(id: $0, name: name) }
                default: opt = try await state.client.createPile(name: name)._id.map { PickOption(id: $0, name: name) }
                }
                if let opt { await MainActor.run { applyBulkTarget(opt); showingBulkPicker = false } }
            } catch { await MainActor.run { self.error = "Create failed: \(describe(error))" } }
        }
    }

    private func applyBulkTarget(_ opt: PickOption) {
        let ids = selectedInOrder
        guard !ids.isEmpty else { return }
        Task {
            do {
                for id in ids {
                    switch bulkKind {
                    case "idea": _ = try await state.client.addIdeaToNote(noteId: id, ideaId: opt.id)
                    case "work": _ = try await state.client.addWorkToNote(noteId: id, workId: opt.id)
                    case "pile": _ = try await state.client.addPileToNote(noteId: id, pileId: opt.id)
                    case "auth":
                        if let note = notes?.first(where: { $0._id == id }) {
                            var authorIds = note.displayAuthors.map(\.id)
                            if !authorIds.contains(opt.id) { authorIds.append(opt.id) }
                            _ = try await state.client.updateNote(id: id, NoteUpdate(authors: authorIds))
                        }
                    default: break
                    }
                }
                await MainActor.run { reloadCurrentPage() }
            } catch { await MainActor.run { self.error = "Add failed: \(describe(error))" } }
        }
    }
}

// MARK: - Full note card (web Note, viewing modes)

/// The full note as read in a list, in web order: Title →
/// Images → Text (measured 10-line clamp + Show more) → Take →
/// Citation → piles/ideas/people/linked-note tags, with the
/// hover action bar floating top-right (26px icon buttons;
/// the title clears 150px for it at regular width). The
/// Piles/Ideas/Links/Edit buttons open the note's own page in
/// that mode (U8; web edits inline in the list — remainder).
struct NoteCardView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.horizontalSizeClass) private var sizeClass
    let note: Note
    var isSelected: Bool = false
    var hideCitation: Bool = false
    var expanded: Bool = false
    var onExpand: () -> Void = {}
    var onOpen: () -> Void = {}
    var onOpenEditor: (NoteMode) -> Void = { _ in }
    var onOpenImage: (Int) -> Void = { _ in }
    var onDelete: () -> Void = {}
    var pdfAnchors: [PdfNoteAnchor] = []
    var hasPdf: Bool = false
    var onOpenPdf: ((PdfNoteAnchor) -> Void)? = nil
    @State private var hovering = false
    @State private var linked: [Note] = []

    private var effectivePdfAnchors: [PdfNoteAnchor] {
        note.resolvedPdfAnchors(explicit: pdfAnchors)
    }

    private var starred: Bool {
        guard let id = note._id else { return false }
        return state.pins.contains { $0.type == "note" && $0.id == id }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if note.hasRawTitle {
                // The title is a real link but not a Tab stop
                // (web .title-link tabindex -1).
                Button { onOpen() } label: {
                    Text(note.title ?? "")
                        .font(DS.noteTitle())
                        .tracking(-0.075)
                        .dsLineHeight(DS.LineHeight.title, fontSize: DS.FontSize.noteTitle)
                        .foregroundStyle(DS.ink)
                        .multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain)
                .focusable(false)
                .dsHandCursor()
                .padding(.trailing, sizeClass == .regular ? 150 : 0)
            }
            if let images = note.images, !images.isEmpty, let noteId = note._id {
                // Web image row: 80 wide × 120 tall frames, the
                // image contained (not cropped to fill).
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(1...images.count, id: \.self) { i in
                            Button { onOpenImage(i - 1) } label: {
                                NoteImageThumb(noteId: noteId, index: i, filename: images[i - 1], contentMode: .fit)
                                    .frame(width: 80, height: 120)
                                    .background(DS.background)
                                    .clipShape(RoundedRectangle(cornerRadius: DS.Radius.panel))
                            }
                            .buttonStyle(.plain)
                            .dsHandCursor()
                            .focusable(isSelected)
                            .help("Image beside text (Ctrl+I)")
                            .accessibilityLabel("Open image \(i) beside text")
                        }
                    }
                }
            }
            if let text = note.text, !text.isEmpty {
                ClampedNoteText(text: text, linksFocusable: isSelected,
                                expanded: expanded, onExpand: onExpand)
            }
            if let take = note.take, !take.isEmpty {
                HStack(alignment: .top, spacing: 0) {
                    Rectangle().fill(DS.hairline).frame(width: DS.Space.takeRuleWidth)
                    NoteText(text: take, size: DS.FontSize.take,
                             linksFocusable: isSelected, color: DS.muted)
                        .italic()
                        .dsLineHeight(DS.LineHeight.take, fontSize: DS.FontSize.take)
                        .padding(.leading, DS.Space.takeInset)
                }
            }
            if Citation.isVisible(note: note, hideCitation: hideCitation) {
                Citation(note: note, tabbable: isSelected)
            }
            if hasPdf || !effectivePdfAnchors.isEmpty || !(note.piles ?? []).isEmpty || !(note.ideas ?? []).isEmpty
                || !(note.people ?? []).isEmpty || !linked.isEmpty {
                FlowLayout(spacing: 4) {
                    PdfNoteChip(anchors: effectivePdfAnchors, hasPdf: hasPdf, onOpen: onOpenPdf)
                    ForEach(note.piles ?? [], id: \.id) { p in
                        Tag(kind: .pile, name: p.name ?? "", action: { router.push(.pile(id: p.id)) }, tabbable: isSelected)
                    }
                    ForEach(note.ideas ?? [], id: \.id) { i in
                        Tag(kind: .idea, name: i.name ?? "", action: { router.push(.idea(id: i.id)) }, tabbable: isSelected)
                    }
                    ForEach(note.people ?? [], id: \.id) { a in
                        Tag(kind: .person, name: a.name ?? "", action: { router.push(.author(id: a.id)) }, tabbable: isSelected)
                    }
                    ForEach(linked, id: \.stableId) { n in
                        if let id = n._id, let nick = n.nick, !nick.isEmpty {
                            LinkedNick(nick: nick, action: {
                                router.push(.note(id: id, editFirst: false))
                            })
                            .dsTabbable(isSelected)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .topTrailing) { actionBar }
        .onHover { hovering = $0 }
        // Worn stripe as background (web wornClass): no layout shift.
        .wornBackground(openCount: note.openCount)
        .task(id: note._id) {
            // The web card fetches its linked notes on mount.
            guard let id = note._id else { return }
            linked = (try? await state.client.linkedNotes(noteId: id)) ?? []
        }
    }

    /// Top-right on hover or for the selected note (web
    /// .action-bar; opaque so it sits cleanly over text).
    private var actionBar: some View {
        HStack(spacing: 2) {
            if let nick = note.nick { CopyNickButton(nick: nick) }
            if note.embeddingHash == nil {
                Circle().fill(DS.faint).frame(width: 6, height: 6)
                    .accessibilityLabel("Not yet embedded")
            }
            StarButton(starred: starred, variant: .action, tabbable: isSelected, shortcut: "Ctrl+S") {
                guard let id = note._id else { return }
                if starred { state.queueUnpin(type: "note", id: id) }
                else { state.queuePin(type: "note", id: id, label: notePinLabel(note), href: "/note/\(id)") }
            }
            actionButton("tray.full", label: "Piles", shortcut: "p") { onOpenEditor(.editPiles) }
            actionButton("tag", label: "Ideas", shortcut: "Ctrl+T") { onOpenEditor(.editIdeas) }
            actionButton("doc.text", label: "Open note", shortcut: "o or Enter") { onOpen() }
            actionButton("link", label: "Links", shortcut: "Ctrl+L") { onOpenEditor(.editLinks) }
            actionButton("pencil", label: "Edit", shortcut: "e or Ctrl+E") { onOpenEditor(.edit) }
            actionButton("trash", label: "Delete", shortcut: "#") { onDelete() }
        }
        .padding(.leading, 8)
        .background(DS.hover)
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.panel))
        .opacity(hovering || isSelected ? 1 : 0)
        .allowsHitTesting(hovering || isSelected)
    }

    private func actionButton(_ icon: String, label: String, shortcut: String,
                              action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(DS.ui(15, weight: .medium))
        }
        .buttonStyle(DSButtonStyle(size: .icon))
        .dsTabbable(isSelected)
        .help("\(label) (\(shortcut))")
        .accessibilityLabel(label)
    }
}

/// Inline-in-list note editor (U8): the web Note mode machine
/// rendered in the card's place. Save semantics mirror
/// NoteDetailView exactly (§2.6): Edit stages scalars+authors+
/// people+work for one Kit `NotePutBody` PUT; Ideas/Piles/Links
/// save immediately per action and Done keeps them; Cancel in
/// Edit discards the staged scalars. Images, OCR, title
/// suggestion, format and focus-edit stay on the note page —
/// Open reaches them; this editor covers text and metadata.
struct NoteInlineEditor: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let note: Note
    let initialMode: NoteMode
    var onClose: () -> Void = {}
    /// Every server-adopted note (staged Save + immediates):
    /// the list upserts it so all hosts re-render (U14).
    var onUpdated: (Note) -> Void = { _ in }

    @State private var mode: NoteMode
    @State private var current: Note
    @State private var title: String
    @State private var text: String
    @State private var take: String
    @State private var urlField: String
    @State private var yearField: String
    @State private var pageField: String
    @State private var authorOptions: [PickOption]
    @State private var peopleOptions: [PickOption]
    @State private var pileOptions: [PickOption]
    @State private var ideaOptions: [PickOption]
    @State private var stagedWorkId: String?
    @State private var stagedWorkName: String
    @State private var changingWork = false
    @State private var fewerFields = true
    @State private var linked: [Note] = []
    @State private var linkNick = ""
    @State private var error: String?
    @State private var focusTickAuthors = 0
    @State private var focusTickPeople = 0
    @State private var focusTickWork = 0
    @State private var focusTickPiles = 0
    @State private var focusTickIdeas = 0
    @State private var serverText: String
    @State private var fetchingTitle = false
    @State private var fetchingOcr = false
    @State private var suggestBusy = false
    @State private var suggestedIdeas: [String] = []
    @State private var showUploader = false
    @State private var uploading = false
    @State private var showReader = false
    @State private var readerIndex = 0
    #if os(iOS)
    @State private var photoItems: [PhotosPickerItem] = []
    #endif

    private enum EditField: Hashable { case title, text, take, url, year, page }
    @FocusState private var focusedField: EditField?
    /// Links mode has no EditField stop, so its nick field needs
    /// its own focus flag in the shield condition (#454), the
    /// same split the note page already uses.
    @FocusState private var linkFocused: Bool
    private enum FormField: Hashable {
        case title, text, take, authors, people, work, url, page, year
    }
    private static let formChain = FormFocusChain<FormField>(
        order: [.title, .text, .take, .authors, .people, .work, .url, .page, .year],
        wraps: true
    )
    private var formAvailable: Set<FormField> {
        var available = Set(Self.formChain.order)
        if fewerFields { available.subtract([.take, .url, .page, .year]) }
        if stagedWorkId != nil && !changingWork { available.remove(.work) }
        return available
    }

    init(note: Note, initialMode: NoteMode,
         onClose: @escaping () -> Void = {},
         onUpdated: @escaping (Note) -> Void = { _ in }) {
        self.note = note
        self.initialMode = initialMode
        self.onClose = onClose
        self.onUpdated = onUpdated
        _mode = State(initialValue: initialMode)
        _current = State(initialValue: note)
        _title = State(initialValue: note.title ?? "")
        _text = State(initialValue: note.text ?? "")
        _take = State(initialValue: note.take ?? "")
        _urlField = State(initialValue: note.url ?? "")
        _yearField = State(initialValue: note.year.map(String.init) ?? "")
        _pageField = State(initialValue: note.page ?? "")
        _authorOptions = State(initialValue: (note.authors ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") })
        _peopleOptions = State(initialValue: (note.people ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") })
        _pileOptions = State(initialValue: (note.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") })
        _ideaOptions = State(initialValue: (note.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") })
        _stagedWorkId = State(initialValue: note.work?.id)
        _stagedWorkName = State(initialValue: note.work?.name ?? "")
        _serverText = State(initialValue: note.text ?? "")
    }

    private var noteId: String { note._id ?? "" }

    private var titleBinding: Binding<String> {
        Binding(get: { title }, set: { title = collapsedNoteTitle($0) })
    }
    private var urlBinding: Binding<String> {
        Binding(get: { urlField }, set: { newValue in
            urlField = newValue
            if yearField.isEmpty,
               let year = guessYearFromURL(newValue, currentYear: Calendar.current.component(.year, from: Date())) {
                yearField = String(year)
            }
        })
    }

    private func moveFormFocus(from field: FormField, backward: Bool) {
        let target = backward
            ? Self.formChain.previous(before: field, available: formAvailable)
            : Self.formChain.next(after: field, available: formAvailable)
        guard let target else { return }
        switch target {
        case .title: focusedField = .title
        case .text: focusedField = .text
        case .take: focusedField = .take
        case .url: focusedField = .url
        case .year: focusedField = .year
        case .page: focusedField = .page
        case .authors: focusedField = nil; focusTickAuthors += 1
        case .people: focusedField = nil; focusTickPeople += 1
        case .work: focusedField = nil; focusTickWork += 1
        }
    }

    private var inlineKeyboardActions: [String: () -> Void] {
        let imageCount = current.images?.count ?? 0
        let toggleReader: () -> Void = {
            if showReader { showReader = false }
            else if imageCount > 0 { showReader = true }
        }
        let stepImage: (Int) -> Void = { delta in
            guard imageCount > 0, !showReader else { return }
            readerIndex = delta > 0 ? 0 : imageCount - 1
            showReader = true
        }
        let prev = { stepImage(-1) }
        let next = { stepImage(1) }
        let exit: () -> Void = {
            if showReader { showReader = false } else { onClose() }
        }

        switch mode {
        case .edit:
            return [
                ShortcutID.noteEditSave: { save() },
                ShortcutID.noteEditExit: exit,
                ShortcutID.noteEditFormat: { text = formatNoteText(text) },
                ShortcutID.noteEditSuggest: { suggestTitle() },
                ShortcutID.noteEditOcr: { runOCR() },
                ShortcutID.noteEditUpload: { showUploader = true },
                ShortcutID.noteEditReader: toggleReader,
                ShortcutID.noteEditToggleFields: { fewerFields.toggle() },
                ShortcutID.noteEditPrevImage: prev,
                ShortcutID.noteEditNextImage: next,
                ShortcutID.noteEditPrevImageKey: prev,
                ShortcutID.noteEditNextImageKey: next,
            ]
        case .editIdeas:
            return [
                ShortcutID.noteIdeasSave: { save() },
                ShortcutID.noteIdeasExit: exit,
                ShortcutID.noteIdeasSuggest: { suggestIdeas() },
                ShortcutID.noteIdeasReader: toggleReader,
                ShortcutID.noteIdeasPrevImage: prev,
                ShortcutID.noteIdeasNextImage: next,
                ShortcutID.noteIdeasPrevImageKey: prev,
                ShortcutID.noteIdeasNextImageKey: next,
            ]
        case .editPiles:
            return [
                ShortcutID.notePilesModeSave: { save() },
                ShortcutID.notePilesModeExit: exit,
                ShortcutID.notePilesModeReader: toggleReader,
                ShortcutID.notePilesModePrevImage: prev,
                ShortcutID.notePilesModeNextImage: next,
                ShortcutID.notePilesModePrevImageKey: prev,
                ShortcutID.notePilesModeNextImageKey: next,
            ]
        case .editLinks:
            return [
                ShortcutID.noteLinksModeSave: { save() },
                ShortcutID.noteLinksModeExit: exit,
                ShortcutID.noteLinksModeReader: toggleReader,
                ShortcutID.noteLinksModePrevImage: prev,
                ShortcutID.noteLinksModeNextImage: next,
                ShortcutID.noteLinksModePrevImageKey: prev,
                ShortcutID.noteLinksModeNextImageKey: next,
            ]
        case .view, .selected:
            return [:]
        }
    }

    /// While the reader sheet is up it owns image stepping; the
    /// host must not offer no-op step actions that claim the keys.
    private var effectiveInlineKeyboardActions: [String: () -> Void] {
        guard showReader else { return inlineKeyboardActions }
        return inlineKeyboardActions.filter {
            !$0.key.localizedCaseInsensitiveContains("previmage")
                && !$0.key.localizedCaseInsensitiveContains("nextimage")
        }
    }

    private func suggestTitle() {
        guard !fetchingTitle else { return }
        fetchingTitle = true
        Task {
            do {
                let suggestion = try await state.client.suggestTitle(noteId: noteId)
                await MainActor.run {
                    if let suggested = suggestion.suggested_title { title = suggested }
                }
            } catch { await MainActor.run { self.error = "Title suggestion failed: \(describe(error))" } }
            await MainActor.run { fetchingTitle = false }
        }
    }

    private func runOCR() {
        guard !fetchingOcr else { return }
        fetchingOcr = true
        Task {
            do {
                let result = try await state.client.ocrText(noteId: noteId)
                await MainActor.run {
                    if !result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        text = result
                    }
                }
            } catch { await MainActor.run { self.error = "OCR failed: \(describe(error))" } }
            await MainActor.run { fetchingOcr = false }
        }
    }

    private func suggestIdeas() {
        guard !suggestBusy else { return }
        suggestBusy = true
        Task {
            do {
                let suggestion = try await state.client.suggestIdeas(noteId: noteId)
                await MainActor.run {
                    suggestedIdeas = (suggestion.suggested_ideas ?? []).filter { name in
                        !ideaOptions.contains { $0.name.lowercased() == name.lowercased() }
                    }
                }
            } catch { await MainActor.run { self.error = "Idea suggestions failed: \(describe(error))" } }
            await MainActor.run { suggestBusy = false }
        }
    }

    #if os(iOS)
    private func uploadPickedPhotos() {
        let items = photoItems
        guard !items.isEmpty else { return }
        Task {
            var files: [(data: Data, name: String)] = []
            for item in items {
                if let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty {
                    files.append((data, "photo.jpg"))
                }
            }
            await MainActor.run { photoItems = [] }
            uploadImageFiles(files)
        }
    }
    #else
    private func handleFileImport(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result, !urls.isEmpty else { return }
        var files: [(data: Data, name: String)] = []
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if let data = try? Data(contentsOf: url), !data.isEmpty {
                files.append((data, url.lastPathComponent))
            }
        }
        uploadImageFiles(files)
    }
    #endif

    private func uploadImageFiles(_ files: [(data: Data, name: String)]) {
        guard !files.isEmpty, !uploading else { return }
        uploading = true
        Task {
            do {
                for file in files {
                    let newText = try await state.client.uploadNoteImageText(
                        noteId: noteId, data: file.data, filename: file.name)
                    await MainActor.run {
                        if let adopted = ocrAdoptedText(
                            draft: text, lastServer: serverText, newServer: newText) {
                            text = adopted
                        }
                        if let newText { serverText = newText }
                    }
                }
                if let refreshed = try await state.client.note(id: noteId).first {
                    await MainActor.run { adoptImmediate(refreshed) }
                }
            } catch {
                await MainActor.run { self.error = "Photo upload failed: \(describe(error))" }
            }
            await MainActor.run { uploading = false }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            switch mode {
            case .editIdeas: ideasEditor
            case .editPiles: pilesEditor
            case .editLinks: linksEditor
            default: editForm
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .keyboardTextInput(focusedField != nil || linkFocused)
        // The list editor is a full note-edit surface, so it owns
        // the same mode scopes and action ids as the note page.
        // The surrounding list scopes are inactive while inline
        // editing, so exactly one handler claims each chord.
        .keyboardShortcuts(mode.keyboardScope ?? .noteEdit, isActive: true, actions: effectiveInlineKeyboardActions)
        #if os(iOS)
        .photosPicker(isPresented: $showUploader, selection: $photoItems, matching: .images)
        .onChange(of: photoItems) { uploadPickedPhotos() }
        #else
        .fileImporter(isPresented: $showUploader, allowedContentTypes: [.image],
                      allowsMultipleSelection: true) { result in
            handleFileImport(result)
        }
        #endif
        .sheet(isPresented: $showReader) {
            NoteImageReaderView(note: current, initialIndex: readerIndex)
        }
        .task {
            if mode == .editLinks { reloadLinked(); linkFocused = true }
            if mode == .edit { focusedField = .title }
            if mode == .editPiles { focusTickPiles += 1 }
            if mode == .editIdeas { focusTickIdeas += 1 }
        }
        .accessibilityIdentifier("note.inlineEditor")
    }

    private func field<Content: View>(_ label: String,
                                      @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            DSLabel(text: label)
            content()
        }
    }

    @ViewBuilder
    private var editForm: some View {
        field("Title") {
            TextField("Title", text: titleBinding, axis: .vertical)
                .dsInput(focused: $focusedField, equals: .title)
                .font(DS.noteTitle())
                .onTabKey { moveFormFocus(from: .title, backward: $0) }
        }
        field("Text") {
            TextField("Text", text: $text, axis: .vertical)
                .dsInput(focused: $focusedField, equals: .text)
                .font(DS.reading(15))
                .lineLimit(3...30)
                .onTabKey { moveFormFocus(from: .text, backward: $0) }
        }
        if !fewerFields {
            field("Take") {
                TextField("Take", text: $take, axis: .vertical)
                    .dsInput(focused: $focusedField, equals: .take)
                    .font(DS.reading(14)).italic()
                    .lineLimit(2...15)
                    .onTabKey { moveFormFocus(from: .take, backward: $0) }
            }
        }
        field("Authors") {
            PillEditor(
                placeholder: "Add an author…", tint: DS.accentSoft, selected: $authorOptions,
                load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { authorPickOption($0, query: q) } },
                onAdd: { opt in authorOptions.append(opt) },
                onRemove: { opt in authorOptions.removeAll { $0.id == opt.id } },
                onCreateNew: { name in createAuthorNamed(name, people: false) },
                focusSignal: $focusTickAuthors,
                onTab: { moveFormFocus(from: .authors, backward: $0) },
                onExit: onClose)
        }
        field("About (people)") {
            PillEditor(
                placeholder: "Add a person this is about…", tint: DS.accentSoft, selected: $peopleOptions,
                load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { authorPickOption($0, query: q) } },
                onAdd: { opt in peopleOptions.append(opt) },
                onRemove: { opt in peopleOptions.removeAll { $0.id == opt.id } },
                onCreateNew: { name in createAuthorNamed(name, people: true) },
                focusSignal: $focusTickPeople,
                onTab: { moveFormFocus(from: .people, backward: $0) },
                onExit: onClose)
        }
        field("Work") {
            if stagedWorkId != nil, !changingWork {
                HStack(spacing: 8) {
                    Text(stagedWorkName).font(DS.reading(DS.FontSize.lg)).italic().foregroundStyle(DS.ink)
                    Spacer()
                    DSButton(title: "Change") { changingWork = true }
                    DSButton(title: "Clear") { stagedWorkId = nil; stagedWorkName = ""; changingWork = true }
                }
            } else {
                TypeaheadField(
                    placeholder: "Link a work…", profile: .legacy,
                    load: { q in ((try? await state.client.autocompleteWorks(q)) ?? []).compactMap { w in w._id.map { PickOption(id: $0, name: w.name ?? "") } } },
                    onPick: { opt in changingWork = false; stagedWorkId = opt.id; stagedWorkName = opt.name },
                    onCreate: { name in createWorkNamed(name) },
                    focusSignal: $focusTickWork,
                    onTab: { moveFormFocus(from: .work, backward: $0) })
                if changingWork, stagedWorkId != nil {
                    DSButton(title: "Keep \"\(stagedWorkName)\"") { changingWork = false }
                }
            }
        }
        if !fewerFields {
            field("URL") {
                TextField("URL", text: urlBinding)
                    .dsInput(focused: $focusedField, equals: .url)
                    .font(DS.mono(13)).autocorrectionDisabled()
                    .onTabKey { moveFormFocus(from: .url, backward: $0) }
            }
            HStack(spacing: 12) {
                field("Page") {
                    TextField("Page", text: $pageField)
                        .dsInput(focused: $focusedField, equals: .page).font(DS.ui(13))
                        .onTabKey { moveFormFocus(from: .page, backward: $0) }
                }
                field("Year") {
                    TextField("Year", text: $yearField)
                        .dsInput(focused: $focusedField, equals: .year).font(DS.ui(13))
                        .onTabKey { moveFormFocus(from: .year, backward: $0) }
                }
            }
        }
        HStack(spacing: 8) {
            DSButton(title: "Save", submit: true) { save() }
            DSButton(title: "Cancel") { onClose() }
            DSButton(title: fewerFields ? "Show all fields" : "Show fewer fields") {
                fewerFields.toggle()
            }
            Spacer()
        }
    }

    private var pilesEditor: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            field("Piles") {
                PillEditor(
                    placeholder: "Add a pile…", tint: DS.pileSoft, selected: $pileOptions,
                    load: { q in ((try? await state.client.autocompletePiles(q)) ?? []).compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "", subtitle: yearsLabel(p)) } } },
                    onAdd: { opt in runImmediate("Add pile") { try await state.client.addPileToNote(noteId: noteId, pileId: opt.id) } },
                    onRemove: { opt in runImmediate("Remove pile") { try await state.client.removePileFromNote(noteId: noteId, pileId: opt.id) } },
                    onCreateNew: { name in runImmediate("Create pile") { try await state.client.createPileForNote(noteId: noteId, name: name) } },
                    focusSignal: $focusTickPiles, pileLabels: true,
                    onExit: onClose)
            }
            DSButton(title: "Done") { onClose() }
        }
    }

    private var ideasEditor: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            field("Ideas") {
                PillEditor(
                    placeholder: "Add an idea…", tint: DS.accentSoft, selected: $ideaOptions,
                    load: { q in ((try? await state.client.autocompleteIdeas(q)) ?? []).compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "", subtitle: yearsLabel(i)) } } },
                    onAdd: { opt in suggestedIdeas = []; runImmediate("Add idea") { try await state.client.addIdeaToNote(noteId: noteId, ideaId: opt.id) } },
                    onRemove: { opt in runImmediate("Remove idea") { try await state.client.removeIdeaFromNote(noteId: noteId, ideaId: opt.id) } },
                    onCreateNew: { name in suggestedIdeas = []; runImmediate("Create idea") { try await state.client.createIdeaForNote(noteId: noteId, name: name) } },
                    focusSignal: $focusTickIdeas,
                    extraSuggestions: suggestedIdeas.map { PickOption(id: "", name: $0, tag: "AI") },
                    onExit: onClose)
            }
            DSButton(title: "Done") { onClose() }
        }
    }

    private var linksEditor: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            DSLabel(text: "Linked notes")
            if !linked.isEmpty {
                FlowLayout(spacing: 8) {
                    ForEach(linked, id: \.stableId) { n in
                        if let id = n._id, let nick = n.nick, !nick.isEmpty {
                            LinkedNick(nick: nick, action: {
                                onClose()
                                router.push(.note(id: id, editFirst: false))
                            }, onRemove: { unlink(n) })
                        }
                    }
                }
            }
            HStack {
                TextField("Link by nick (e.g. n123456)", text: $linkNick)
                    .focused($linkFocused)
                    .accessibilityIdentifier(A11yID.noteLinkField)
                    .onSubmit { linkByNick() }
                DSButton(title: "Link") { linkByNick() }
                    .disabled(linkNick.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            DSButton(title: "Done") { onClose() }
        }
    }

    /// The one staged PUT, identical to the detail page's save.
    private func save() {
        let body = NotePutBody(
            title: title, text: text, take: take,
            urlField: urlField, yearField: yearField, pageField: pageField,
            workId: stagedWorkId,
            authorIds: authorOptions.map(\.id), peopleIds: peopleOptions.map(\.id))
        Task {
            do {
                let updated = try await state.client.updateNote(id: noteId, body: body)
                await MainActor.run { onUpdated(updated); onClose() }
            } catch {
                await MainActor.run { self.error = "Save failed — still editing: \(describe(error))" }
            }
        }
    }

    private func adoptImmediate(_ updated: Note) {
        current = updated
        pileOptions = (updated.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        ideaOptions = (updated.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        onUpdated(updated)
    }

    private func runImmediate(_ label: String, _ operation: @escaping () async throws -> Note) {
        Task {
            do { let updated = try await operation(); await MainActor.run { adoptImmediate(updated) } }
            catch {
                await MainActor.run {
                    self.error = "\(label) failed: \(describe(error))"
                    adoptImmediate(current)
                }
            }
        }
    }

    private func createAuthorNamed(_ name: String, people: Bool) {
        Task {
            do {
                let a = try await state.client.createAuthor(name: name)
                guard let id = a._id else {
                    await MainActor.run { self.error = "Author create returned no id." }; return
                }
                await MainActor.run {
                    let opt = PickOption(id: id, name: a.name ?? name)
                    if people { peopleOptions.append(opt) } else { authorOptions.append(opt) }
                }
            } catch { await MainActor.run { self.error = "Author create failed: \(describe(error))" } }
        }
    }

    private func createWorkNamed(_ name: String) {
        Task {
            do {
                let created = try await state.client.createWork(name: name)
                await MainActor.run {
                    changingWork = false; stagedWorkId = created._id; stagedWorkName = created.name ?? name
                }
            } catch { await MainActor.run { self.error = "Work create failed: \(describe(error))" } }
        }
    }

    private func reloadLinked() {
        Task {
            do { let links = try await state.client.linkedNotes(noteId: noteId); await MainActor.run { linked = links } }
            catch { await MainActor.run { self.error = "Linked notes failed: \(describe(error))" } }
        }
    }

    private func linkByNick() {
        let nick = linkNick.trimmingCharacters(in: .whitespaces)
        guard !nick.isEmpty else { return }
        Task {
            do {
                let own = try await state.client.nickFor(type: "note", id: noteId)
                guard let ownKey = own.key, !ownKey.isEmpty else {
                    await MainActor.run { self.error = "Could not resolve this note's nick." }; return
                }
                _ = try await state.client.linkNotes(leftNick: ownKey, rightNick: nick)
                await MainActor.run { linkNick = "" }
                reloadLinked()
            } catch { await MainActor.run { self.error = "Link failed — check the nick." } }
        }
    }

    private func unlink(_ n: Note) {
        guard let other = n._id else { return }
        Task {
            do { try await state.client.unlinkNotes(a: noteId, b: other); reloadLinked() }
            catch { await MainActor.run { self.error = "Unlink failed: \(describe(error))" } }
        }
    }
}

/// Note text clamped to 10 lines by measurement (web
/// .note-text.clamped + the scrollHeight overflow check): an
/// invisible full-height copy reports the natural height; the
/// visible copy clips at 10 lines and offers "Show more" only
/// when the text actually overflows.
struct ClampedNoteText: View {
    let text: String
    var linksFocusable: Bool = false
    var expanded: Bool = false
    var onExpand: () -> Void = {}
    @State private var naturalHeight: CGFloat = 0

    private var clampHeight: CGFloat {
        DS.FontSize.noteText * DS.LineHeight.noteText * 10
    }

    private var overflows: Bool { naturalHeight > clampHeight + 1 }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            NoteText(text: text, linksFocusable: linksFocusable)
                .background {
                    NoteText(text: text, linksFocusable: false)
                        .fixedSize(horizontal: false, vertical: true)
                        .hidden()
                        .background(
                            GeometryReader { geo in
                                Color.clear.preference(
                                    key: ClampHeightKey.self, value: geo.size.height)
                            }
                        )
                }
                .frame(height: (expanded || !overflows) ? nil : clampHeight,
                       alignment: .top)
                .clipped()
                .onPreferenceChange(ClampHeightKey.self) { naturalHeight = $0 }
            if overflows && !expanded {
                Button("Show more") { onExpand() }
                    .buttonStyle(.plain)
                    .dsHandCursor()
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.accent)
                    .focusable(linksFocusable)
                    .help("Show more (m)")
                    .dsHandCursor()
            }
        }
    }
}

private struct ClampHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

// MARK: - Slim / flow rows

/// Flowing note row for entity pages (web slim paragraph at a
/// few lines): authors, work in italics, bold title, raw text,
/// then the tag line.
struct NoteFlowRow: View {
    let note: Note
    /// On a work's own page the citation only repeats the header
    /// (web `hideCitation`).
    var hideCitation: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            NoteFlowText(note: note, size: DS.FontSize.md, lines: 4, hideCitation: hideCitation, sans: true)
            if (note.pdfAnchors?.isEmpty == false)
                || (note.ideas?.isEmpty == false) || (note.piles?.isEmpty == false) {
                NoteTagRow(note: note)
            }
        }
        .padding(.vertical, 4)
        .wornBackground(openCount: note.openCount)
    }
}

/// Slim note row (web NoteSlim): flowing paragraph clamped to three lines —
/// citation, bold "Title. "/"no title. ", "[N images] " inline,
/// raw text — then the tag line. The SelectToggle circle is
/// added by NoteListView; hosts without multi-select show the
/// row alone.
struct NoteRow: View {
    let note: Note
    var pdfAnchors: [PdfNoteAnchor] = []
    var hasPdf: Bool = false
    var onOpenPdf: ((PdfNoteAnchor) -> Void)? = nil
    /// False in the slim list, where HairlineRow draws the worn
    /// stripe at the row edge instead of in the text gutter.
    var showsWornStripe: Bool = true

    var body: some View {
        let effectivePdfAnchors = note.resolvedPdfAnchors(explicit: pdfAnchors)
        VStack(alignment: .leading, spacing: 4) {
            NoteFlowText(note: note, size: DS.FontSize.md, lines: 3, sans: true)
            if hasPdf || !effectivePdfAnchors.isEmpty || (note.ideas?.isEmpty == false) || (note.piles?.isEmpty == false) {
                NoteTagRow(note: note, slim: true, pdfAnchors: effectivePdfAnchors, hasPdf: hasPdf, onOpenPdf: onOpenPdf)
            }
        }
        .padding(.vertical, 2)
        .wornBackground(openCount: note.openCount, showsStripe: showsWornStripe)
    }
}

// MARK: - Grid table row (web NoteGrid)

/// A real table row: select circle 20, nick 64 (mono 11,
/// plain — no copy button), author 14%, title 22% at medium
/// weight, then the text (with "[N images] ") muted at 13/1.6.
struct NoteGridRow: View {
    let note: Note
    var selected: Bool = false
    var onToggle: () -> Void = {}
    var onShiftToggle: () -> Void = {}
    var pdfAnchors: [PdfNoteAnchor] = []
    var hasPdf: Bool = false
    var onOpenPdf: ((PdfNoteAnchor) -> Void)? = nil

    var body: some View {
        GeometryReader { geo in
            HStack(spacing: 0) {
                SelectToggle(selected: selected, onToggle: onToggle, onShiftToggle: onShiftToggle)
                    .frame(width: 20)
                CopyNickButton(nick: note.nick ?? "", plain: true)
                    .frame(width: 64, alignment: .leading)
                    .lineLimit(1)
                Text(joinAuthorNames(note.displayAuthors))
                    .font(DS.ui(DS.FontSize.md))
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
                    .frame(width: geo.size.width * 0.14, alignment: .leading)
                Text(note.title ?? "")
                    .font(DS.ui(DS.FontSize.md, weight: .medium))
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
                    .frame(width: geo.size.width * 0.22, alignment: .leading)
                Text(imageCountLabel(note.images?.count) + (note.text ?? ""))
                    .font(DS.ui(DS.FontSize.md))
                    .foregroundStyle(DS.muted)
                    .dsLineHeight(1.6, fontSize: DS.FontSize.md)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                PdfNoteChip(
                    anchors: note.resolvedPdfAnchors(explicit: pdfAnchors),
                    hasPdf: hasPdf, onOpen: onOpenPdf)
            }
        }
        .frame(height: 28)
        .textSelection(.enabled)
    }
}

// MARK: - Tile (web NoteTile)

/// 290pt card: toggle + bold "Title."/"no title." header, up
/// to 4 images in 2 columns, raw text clamped (9 lines with
/// no images, 2 with), tag line, plain citation footer.
struct NoteTileView: View {
    let note: Note
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #endif
    var selected: Bool = false
    var onToggle: () -> Void = {}
    var onShiftToggle: () -> Void = {}
    var onOpen: () -> Void = {}
    var pdfAnchors: [PdfNoteAnchor] = []
    var hasPdf: Bool = false
    var onOpenPdf: ((PdfNoteAnchor) -> Void)? = nil

    private var hasImages: Bool { !(note.images?.isEmpty ?? true) }

    var body: some View {
        let effectivePdfAnchors = note.resolvedPdfAnchors(explicit: pdfAnchors)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 6) {
                SelectToggle(selected: selected, onToggle: onToggle, onShiftToggle: onShiftToggle)
                Text(note.tileTitle)
                    .font(DS.noteTitle())
                    .tracking(-0.075)
                    .foregroundStyle(DS.ink)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if hasImages, let images = note.images, let noteId = note._id {
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 4), GridItem(.flexible(), spacing: 4)],
                          spacing: 4) {
                    ForEach(1...min(images.count, 4), id: \.self) { i in
                        NoteImageThumb(noteId: noteId, index: i, filename: images[i - 1])
                            .frame(height: 70)
                            .frame(maxWidth: .infinity)
                            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.panel))
                    }
                }
            }
            if let text = note.text, !text.isEmpty {
                // Tiles preview raw text (web NoteTile), not markdown.
                Text(text)
                    .font(DS.ui(DS.FontSize.lg))
                    .foregroundStyle(DS.ink)
                    .dsLineHeight(DS.LineHeight.noteText, fontSize: DS.FontSize.lg)
                    .textSelection(.enabled)
                    .lineLimit(hasImages ? 2 : 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Spacer(minLength: 0)
            if hasPdf || !effectivePdfAnchors.isEmpty || (note.ideas?.isEmpty == false) || (note.piles?.isEmpty == false) {
                NoteTagRow(note: note, pdfAnchors: effectivePdfAnchors, hasPdf: hasPdf, onOpenPdf: onOpenPdf)
            }
            if !note.displayAuthors.isEmpty || note.work?.name != nil {
                Citation(authors: note.displayAuthors, workTitle: note.work?.name, plain: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .frame(height: 290)
        .background(selected ? DS.accentSoft : DS.surface)
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.tag).stroke(DS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.tag))
        .contentShape(Rectangle())
        .onTapGesture { onOpen() }
        #if os(macOS)
        // Cmd-click opens the note in a new window in the
        // background (#662): no selection change, no load.
        .gesture(
            TapGesture().modifiers(.command).onEnded {
                if LinkActivation.resolve(command: true) == .background,
                   let id = note._id {
                    openWindow(value: id)
                }
            }
        )
        #endif
    }
}

// MARK: - Result row (web NoteResult)

/// Search result: note icon, plain citation + primary
/// (title|text|take) with the first match snippeted 40-before/
/// 80-after and highlighted; a secondary snippet line only
/// when the title misses the query; fallbacks ideas →
/// "Image note" → "Untitled note" (Kit NoteResultText).
struct NoteResultRow: View {
    @EnvironmentObject var state: AppState
    #if os(macOS)
    @State private var showHoverPreview = false
    @State private var hoverWork: Task<Void, Never>?
    #endif
    let note: Note
    var highlight: String? = nil
    /// Semantic (embedding) match: web NoteResult's "~" badge,
    /// shown on Find for hits with no keyword match.
    var semantic: Bool = false
    /// Host-supplied anchor override; nil uses the anchors
    /// stamped onto the note payload itself.
    var pdfAnchors: [PdfNoteAnchor]? = nil
    var hasPdf: Bool = false
    var onOpenPdf: ((PdfNoteAnchor) -> Void)? = nil

    private var effectivePdfAnchors: [PdfNoteAnchor] {
        pdfAnchors ?? (note.pdfAnchors ?? [])
    }

    private var hasAttribution: Bool {
        !note.displayAuthors.isEmpty || (note.work?.name?.isEmpty == false)
    }

    private var plan: NoteResultText {
        NoteResultText(note: note, highlight: highlight, hasAttribution: hasAttribution)
    }

    private var starred: Bool {
        guard let id = note._id else { return false }
        return state.pins.contains { $0.type == "note" && $0.id == id }
    }

    var body: some View {
        let plan = self.plan
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "doc.text").font(DS.ui(12)).foregroundStyle(DS.faint)
                primaryLine(plan)
                    .font(DS.ui(DS.FontSize.lg))
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if semantic {
                    Text("~").font(DS.ui(11, weight: .semibold)).foregroundStyle(DS.accent)
                        .help("Semantic match")
                }
                PdfNoteChip(
                    anchors: effectivePdfAnchors,
                    hasPdf: hasPdf,
                    onOpen: onOpenPdf)
                StarButton(starred: starred, variant: .iconOnly) {
                    guard let id = note._id else { return }
                    if starred { state.queueUnpin(type: "note", id: id) }
                    else { state.queuePin(type: "note", id: id, label: notePinLabel(note), href: "/note/\(id)") }
                }
            }
            if let secondary = plan.secondary {
                snippetText(secondary)
                    .font(DS.ui(DS.FontSize.md))
                    .foregroundStyle(DS.muted)
                    .lineLimit(2)
                    .padding(.leading, 20)
            }
            if let ideaNames = plan.ideaNames, !ideaNames.isEmpty {
                HStack(spacing: DS.Space.tagGap) {
                    ForEach(ideaNames, id: \.self) { Tag(kind: .idea, name: $0, slim: true) }
                }
                .padding(.leading, 20)
            }
        }
        .wornBackground(openCount: note.openCount)
        #if os(macOS)
        // Full-note hover preview (#606, web .note-hover-preview):
        // the row stays one line, so the untruncated citation,
        // title, text, take, and opened count live in this card.
        // Mac only; a short delay keeps row sweeps quiet.
        .onHover { inside in
            hoverWork?.cancel()
            if inside {
                hoverWork = Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 450_000_000)
                    if !Task.isCancelled { showHoverPreview = true }
                }
            } else {
                showHoverPreview = false
            }
        }
        .overlay(alignment: .topLeading) {
            if showHoverPreview, hasHoverPreview {
                hoverPreviewCard
                    .offset(y: 22)
                    .zIndex(10)
                    .allowsHitTesting(false)
            }
        }
        #endif
    }

    #if os(macOS)
    private var hasHoverPreview: Bool {
        hasAttribution || (note.title?.isEmpty == false)
            || (note.text?.isEmpty == false) || (note.take?.isEmpty == false)
    }

    /// Same sheet as the note page: citation, title, text, then
    /// the take apart, and the worn opened line.
    private var hoverPreviewCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            if hasAttribution {
                HStack(spacing: 0) {
                    Text(joinAuthorNames(note.displayAuthors))
                    if let work = note.work?.name, !work.isEmpty {
                        if !note.displayAuthors.isEmpty { Text(", ") }
                        Text(work).italic()
                    }
                }
                .font(DS.ui(12, weight: .medium)).foregroundStyle(DS.muted)
            }
            if let title = note.title, !title.isEmpty {
                Text(title).font(DS.ui(DS.FontSize.lg, weight: .medium)).foregroundStyle(DS.ink)
            }
            if let text = note.text, !text.isEmpty {
                Text(text).font(DS.reading(DS.FontSize.lg)).foregroundStyle(DS.ink)
                    .dsLineHeight(DS.LineHeight.body, fontSize: DS.FontSize.lg)
                    .lineLimit(12)
            }
            if let take = note.take, !take.isEmpty, take != note.text {
                Text(take).font(DS.reading(DS.FontSize.md)).italic().foregroundStyle(DS.muted)
                    .lineLimit(6)
            }
            if let opened = wornTitle(openCount: note.openCount) {
                Text(opened).font(DS.ui(11)).foregroundStyle(DS.faint)
            }
        }
        .padding(12)
        .frame(width: 480, alignment: .leading)
        .background(DS.surface)
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.overlay).stroke(DS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.overlay))
        .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
    }
    #endif

    private func primaryLine(_ plan: NoteResultText) -> Text {
        var result = Text("")
        if hasAttribution {
            let names = joinAuthorNames(note.displayAuthors)
            if !names.isEmpty { result = result + Text(names) }
            if let work = note.work?.name, !work.isEmpty {
                if !names.isEmpty { result = result + Text(", ") }
                result = result + Text(work).italic()
            }
            if plan.primary != nil { result = result + Text(": ") }
        }
        if let primary = plan.primary {
            result = result + snippetText(primary)
        }
        if let fallback = plan.fallback {
            result = result + Text(fallback).foregroundColor(DS.muted)
        }
        return result
    }

    /// The 40/80 snippet with the match highlighted (web <mark>).
    private func snippetText(_ text: String) -> Text {
        let s = NoteSnippet(text: text, query: highlight)
        var result = Text(s.leadingEllipsis ? "…" : "") + Text(s.before)
        if !s.highlight.isEmpty {
            var marked = AttributedString(s.highlight)
            marked.backgroundColor = DS.accentSoft
            result = result + Text(marked)
        }
        return result + Text(s.after) + Text(s.trailingEllipsis ? "…" : "")
    }
}

// MARK: - Image reader + lightbox (web Note overlayMode/lightbox)

/// The image-beside-text reader (web Ctrl+I): image on the
/// left, the note's text in a 320–420 column on the right
/// (stacked on compact widths). Clicking the image — or `z` —
/// opens the lightbox over it; Ctrl+I toggles the reader,
/// Ctrl+J/K and the arrows step, Esc closes lightbox first,
/// then the reader. Shared by the list card and the note page.
struct NoteImageReaderView: View {
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass
    let note: Note
    var initialIndex: Int = 0
    @State private var index = 0
    @State private var imageDatas: [Data] = []
    @State private var lightboxOpen = false

    private var imageCount: Int { note.images?.count ?? imageDatas.count }

    var body: some View {
        ZStack {
            DS.background.ignoresSafeArea()
            if sizeClass == .regular {
                HStack(alignment: .top, spacing: 0) {
                    imageSide
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(DS.hover)
                    Divider()
                    textSide
                        .frame(width: 380)
                        .frame(minWidth: 320, maxWidth: 420)
                }
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        imageSide
                            .background(DS.hover)
                        textSide
                    }
                }
            }
            if lightboxOpen {
                NoteLightboxView(
                    imageDatas: imageDatas, index: $index,
                    onClose: { lightboxOpen = false })
            }
        }
        #if os(macOS)
        .frame(minWidth: 900, minHeight: 600)
        #endif
        #if os(iOS)
        .presentationDetents([.large])
        #endif
        .task(id: note._id) {
            index = min(max(0, initialIndex), max(0, imageCount - 1))
            await loadImages()
        }
        .keyboardShortcuts(.noteSelected, isActive: true, actions: readerActions)
    }

    private var imageSide: some View {
        VStack(spacing: 8) {
            Group {
                if imageDatas.indices.contains(index) {
                    NoteImageView(data: imageDatas[index], contentMode: .fit)
                        .frame(maxWidth: 1100, maxHeight: .infinity)
                        .onTapGesture { lightboxOpen = true }
                        .help("Zoom (z)")
                } else if let noteId = note._id, imageCount > 0 {
                    // The prefetched thumb stands in until the
                    // full-size bytes land.
                    NoteImageThumb(noteId: noteId, index: index + 1, filename: note.images.flatMap { $0.indices.contains(index) ? $0[index] : nil }, contentMode: .fit)
                        .frame(maxWidth: 1100, maxHeight: .infinity)
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if imageCount > 1 {
                HStack(spacing: 10) {
                    DSButton(title: "‹") { step(-1) }
                        .disabled(index == 0)
                        .help("Previous image (←)")
                        .accessibilityLabel("Previous image")
                    Text("\(index + 1) / \(imageCount)")
                        .font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted).tabularDigits()
                    DSButton(title: "›") { step(1) }
                        .disabled(index >= imageCount - 1)
                        .help("Next image (→)")
                        .accessibilityLabel("Next image")
                }
                .padding(.bottom, 8)
            }
        }
        .padding(16)
    }

    private var textSide: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    if note.hasRawTitle {
                        Text(note.title ?? "")
                            .font(DS.ui(DS.FontSize.xl, weight: .semibold))
                            .foregroundStyle(DS.ink)
                            .textSelection(.enabled)
                    }
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(DS.ui(DS.FontSize.md))
                            .frame(width: 28, height: 28)
                    }
                    .buttonStyle(DSButtonStyle(size: .icon))
                    .keyboardShortcut(.escape)
                    .help("Close (Esc)")
                    .accessibilityLabel("Close reader")
                }
                // The web image reader shows the citation too.
                if Citation.isVisible(note: note, hideCitation: false) {
                    Citation(note: note)
                }
                if let text = note.text, !text.isEmpty {
                    NoteText(text: text, linksFocusable: true)
                }
                if let take = note.take, !take.isEmpty {
                    NoteText(text: take, size: DS.FontSize.take, linksFocusable: true, color: DS.muted)
                        .italic()
                        .dsLineHeight(DS.LineHeight.take, fontSize: DS.FontSize.take)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
    }

    private func step(_ delta: Int) {
        let next = index + delta
        guard next >= 0 && next < imageCount else { return }
        index = next
    }

    /// Reader keys (web Note section 5.3 + Esc ladder):
    /// Ctrl+I closes the lightbox if open, else the reader;
    /// `z` toggles the lightbox; Ctrl+J/K and arrows step.
    private var readerActions: [String: () -> Void] {
        [
            ShortcutID.noteSelectedReader: {
                if lightboxOpen { lightboxOpen = false } else { dismiss() }
            },
            ShortcutID.noteSelectedZoom: { lightboxOpen.toggle() },
            ShortcutID.noteSelectedPrevImage: { step(-1) },
            ShortcutID.noteSelectedNextImage: { step(1) },
            ShortcutID.noteSelectedPrevImageKey: { step(-1) },
            ShortcutID.noteSelectedNextImageKey: { step(1) },
        ]
    }

    private func loadImages() async {
        guard let noteId = note._id, imageCount > 0, imageDatas.isEmpty else { return }
        var datas: [Data] = []
        for i in 1...imageCount {
            if let data = try? await state.client.noteImageData(noteId: noteId, index: i) {
                datas.append(data)
            }
        }
        imageDatas = datas
        if index >= imageDatas.count { index = max(0, imageDatas.count - 1) }
    }
}

/// Full-screen lightbox (web .lightbox-*): 88% black backdrop,
/// the image contained, flanking 48pt round nav buttons
/// disabled at the ends, a counter, tap backdrop or Esc out.
struct NoteLightboxView: View {
    let imageDatas: [Data]
    @Binding var index: Int
    var onClose: () -> Void = {}

    var body: some View {
        ZStack {
            Color.black.opacity(0.88).ignoresSafeArea()
                .onTapGesture { onClose() }
            HStack(spacing: 12) {
                if imageDatas.count > 1 {
                    navButton("‹", label: "Previous image (←)", disabled: index == 0) {
                        index = max(0, index - 1)
                    }
                }
                if imageDatas.indices.contains(index) {
                    NoteImageView(data: imageDatas[index], contentMode: .fit)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                if imageDatas.count > 1 {
                    navButton("›", label: "Next image (→)", disabled: index >= imageDatas.count - 1) {
                        index = min(imageDatas.count - 1, index + 1)
                    }
                }
            }
            .padding(20)
            VStack {
                HStack {
                    Spacer()
                    Button { onClose() } label: {
                        Text("×").font(DS.ui(DS.FontSize.xxl)).foregroundStyle(.white)
                            .frame(width: 40, height: 40)
                            .background(Circle().fill(.white.opacity(0.12)))
                    }
                    .buttonStyle(.plain)
                    .dsHandCursor()
                    .keyboardShortcut(.escape)
                    .help("Close (Esc)")
                    .accessibilityLabel("Close lightbox")
                }
                Spacer()
                if imageDatas.count > 1 {
                    Text("\(index + 1) / \(imageDatas.count)")
                        .font(DS.ui(13)).foregroundStyle(.white.opacity(0.6)).tabularDigits()
                }
            }
            .padding(20)
        }
    }

    private func navButton(_ glyph: String, label: String, disabled: Bool,
                           action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(glyph).font(DS.ui(40)).foregroundStyle(.white)
                .frame(width: 48, height: 48)
                .background(Circle().fill(.white.opacity(0.12)))
        }
        .buttonStyle(.plain)
        .dsHandCursor(enabled: !disabled)
        .disabled(disabled)
        .opacity(disabled ? 0.2 : 1)
        .help(label)
        .accessibilityLabel(label)
    }
}

