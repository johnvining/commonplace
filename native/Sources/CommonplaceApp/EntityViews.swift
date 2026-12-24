import SwiftUI
import CommonplaceKit
import PhotosUI
import UniformTypeIdentifiers

// Works, authors, and ideas: recent lists with search, plus detail pages
// with their notes (and works, for authors/ideas). Mirrors the web entity
// pages at the speed-first level: one tap from search or More tab.

/// Web Missing page (plan U9): centered in a 480pt measure a
/// short way down the page (web: max-width 480, margin 15vh),
/// saying the deleted record's name when its retired nick kept
/// one, with a "Go home" link. Callers render this only on a
/// real 404 (plan §2.6); while the former-nick lookup runs the
/// page stays blank (no flicker of the wrong message), and a
/// record merged into another auto-forwards to it with replace,
/// so Back never lands here.
struct MissingEntityView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let type: String
    let id: String

    private enum Phase { case resolving, gone(String?) }
    @State private var phase: Phase = .resolving
    @State private var homeSection: SectionID = .notes

    private var label: String {
        switch type {
        case "auth": return "Author"
        case "work": return "Work"
        case "idea": return "Idea"
        case "pile": return "Pile"
        default: return "Note"
        }
    }

    var body: some View {
        // ~15vh down the page; a fixed offset (not a geometry
        // read) so hosts that embed this in a list get the same
        // calm placement instead of a feedback-sized row.
        VStack(spacing: DS.Space.md) {
            Spacer().frame(height: 120)
            if case .gone(let name) = phase {
                    Text(name.map { "\(label) “\($0)” was deleted" } ?? "\(label) does not exist")
                        .font(DS.ui(DS.FontSize.xl, weight: .semibold))
                        .foregroundStyle(DS.ink)
                        .multilineTextAlignment(.center)
                        .textSelection(.enabled)
                    HStack(spacing: DS.Space.xs) {
                        Text(name == nil ? "It may have been deleted." : "It is no longer here.")
                            .foregroundStyle(DS.muted)
                        Button("Go home") { goHome() }
                            .buttonStyle(DSButtonStyle(size: .labelOnly))
                            .foregroundStyle(DS.accent)
                    }
                    .font(DS.ui(DS.FontSize.md))
                }
            }
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, DS.Space.contentMargin)
        .navigationTitle("\(label) does not exist")
        .task {
            homeSection = router.section
            let former = try? await state.client.formerLookup(type: type, id: id)
            switch formerOutcome(former ?? nil, type: type) {
            case .forward(let fid):
                router.replaceTop(with: forwardRoute(fid), in: homeSection)
            case .gone(let name):
                phase = .gone(name)
            }
        }
    }

    private func forwardRoute(_ fid: String) -> Route {
        switch type {
        case "work": return .work(id: fid)
        case "idea": return .idea(id: fid)
        case "pile": return .pile(id: fid)
        case "auth": return .author(id: fid)
        default: return .note(id: fid, editFirst: false)
        }
    }

    private func goHome() {
        router.stacks[router.section] = []
        router.section = .notes
    }
}

/// Works search/recent screen: owns loading + search and hands
/// rows to the dumb WorkBrowseList (plan U9).
struct WorksListView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var works: [Work]? = nil
    @State private var query = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var error: String?
    @FocusState private var searchFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
                TextField("Search works", text: $query)
                    .font(DS.ui(14))
                    .focused($searchFocused)
                    .accessibilityIdentifier(A11yID.listSearch("works"))
                    .onChange(of: query) { scheduleSearch() }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.md)
            ScrollView {
                WorkBrowseList(works: works) { router.push(.work(id: $0)) }
            }
            .refreshable { await reload() }
        }
        .navigationTitle("Works")
        .keyboardTextInput(searchFocused)
        .task { await reload() }
        // Silent 45s poll (#543/#544): the recent list only — an
        // active query already refetches by debounce, and a
        // cycle must not publish over typing. Signature-gated;
        // failures keep the stale list with no error surface.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentReload()
            }
        }
    }

    /// Pull-to-refresh and first load (#449): re-run the active
    /// query, or the recent list when the field is empty.
    private func reload() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        do {
            works = q.isEmpty ? try await state.client.recentWorks()
                              : try await state.client.autocompleteWorks(q)
            error = nil
        } catch { self.error = "Load failed: \(describe(error))" }
    }

    /// One silent cycle: recent list only, publish on signature
    /// change, re-checked against the query after the fetch so
    /// typing that started mid-cycle is never overwritten.
    private func silentReload() async {
        guard query.trimmingCharacters(in: .whitespaces).isEmpty,
              let current = works,
              let fresh = try? await state.client.recentWorks()
        else { return }
        guard query.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            works = fresh
        }
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count >= 2 else { return }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            await MainActor.run { search() }
        }
    }

    private func search() {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        Task {
            do { works = try await state.client.autocompleteWorks(q) }
            catch { self.error = "Search failed — retry." }
        }
    }
}

/// Authors search/recent screen over the dumb AuthorBrowseList.
struct AuthorsListView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var authors: [Author]? = nil
    @State private var query = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var error: String?
    @FocusState private var searchFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
                TextField("Search authors", text: $query)
                    .font(DS.ui(14))
                    .focused($searchFocused)
                    .accessibilityIdentifier(A11yID.listSearch("authors"))
                    .onChange(of: query) { scheduleSearch() }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.md)
            ScrollView {
                AuthorBrowseList(authors: authors) { router.push(.author(id: $0)) }
            }
            .refreshable { await reload() }
        }
        .navigationTitle("Authors")
        .keyboardTextInput(searchFocused)
        .task { await reload() }
        // Silent 45s poll (#543/#544), same rule as Works:
        // recent list only, signature-gated, quiet failures.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentReload()
            }
        }
    }

    /// Pull-to-refresh and first load (#449): re-run the active
    /// query, or the recent list when the field is empty.
    private func reload() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        do {
            authors = q.isEmpty ? try await state.client.recentAuthors()
                                : try await state.client.autocompleteAuthors(q)
            error = nil
        } catch { self.error = "Load failed: \(describe(error))" }
    }

    /// One silent cycle; same rule as Works.
    private func silentReload() async {
        guard query.trimmingCharacters(in: .whitespaces).isEmpty,
              let current = authors,
              let fresh = try? await state.client.recentAuthors()
        else { return }
        guard query.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            authors = fresh
        }
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count >= 2 else { return }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            await MainActor.run { search() }
        }
    }

    private func search() {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        Task {
            do { authors = try await state.client.autocompleteAuthors(q) }
            catch { self.error = "Search failed — retry." }
        }
    }
}

/// Ideas search/recent screen over the dumb IdeaBrowseList.
struct IdeasListView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var ideas: [Idea]? = nil
    @State private var query = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var error: String?
    @FocusState private var searchFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
                TextField("Search ideas", text: $query)
                    .font(DS.ui(14))
                    .focused($searchFocused)
                    .accessibilityIdentifier(A11yID.listSearch("ideas"))
                    .onChange(of: query) { scheduleSearch() }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.md)
            ScrollView {
                IdeaBrowseList(ideas: ideas) { router.push(.idea(id: $0)) }
            }
            .refreshable { await reload() }
        }
        .navigationTitle("Ideas")
        .keyboardTextInput(searchFocused)
        .task { await reload() }
        // Silent 45s poll (#543/#544), same rule as Works:
        // recent list only, signature-gated, quiet failures.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentReload()
            }
        }
    }

    /// Pull-to-refresh and first load (#449): re-run the active
    /// query, or the recent list when the field is empty.
    private func reload() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        do {
            ideas = q.isEmpty ? try await state.client.recentIdeas()
                              : try await state.client.autocompleteIdeas(q)
            error = nil
        } catch { self.error = "Load failed: \(describe(error))" }
    }

    /// One silent cycle; same rule as Works.
    private func silentReload() async {
        guard query.trimmingCharacters(in: .whitespaces).isEmpty,
              let current = ideas,
              let fresh = try? await state.client.recentIdeas()
        else { return }
        guard query.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            ideas = fresh
        }
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count >= 2 else { return }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            await MainActor.run { search() }
        }
    }

    private func search() {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        Task {
            do { ideas = try await state.client.autocompleteIdeas(q) }
            catch { self.error = "Search failed — retry." }
        }
    }
}

/// Recent items of one type (web `/recent/:type`, the stats
/// counts' destination): hairline rows over the stats/recent APIs.
struct RecentListView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let type: String
    @State private var notes: [Note] = []
    @State private var works: [Work] = []
    @State private var authors: [Author] = []
    @State private var ideas: [Idea] = []
    @State private var piles: [Pile] = []
    @State private var loaded = false
    @State private var error: String?

    /// Web RecentItems page titles.
    private var title: String {
        switch type {
        case "works": return "Recent Works"
        case "authors": return "Recent Authors"
        case "ideas": return "Recent Ideas"
        case "piles": return "Recent Piles"
        default: return "Recent Notes"
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                if let error {
                    Text(error).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                }
                if !loaded {
                    LoadingBlock().padding(.horizontal, DS.Space.contentMargin)
                }
            }
            // Rows come from the same dumb browse lists as the
            // search screens (plan U9); until the fetch lands
            // they get nil and render nothing, like the web's.
            switch type {
            case "works":
                WorkBrowseList(works: loaded ? works : nil) { router.push(.work(id: $0)) }
            case "authors":
                AuthorBrowseList(authors: loaded ? authors : nil) { router.push(.author(id: $0)) }
            case "ideas":
                IdeaBrowseList(ideas: loaded ? ideas : nil) { router.push(.idea(id: $0)) }
            case "piles":
                PileBrowseList(piles: loaded ? piles : nil) { router.push(.pile(id: $0)) }
            default:
                LazyVStack(spacing: 0) {
                    if loaded && notes.isEmpty && error == nil {
                        BrowseEmptyRow(text: "No notes found.")
                    }
                    ForEach(notes, id: \.stableId) { n in
                        HairlineRow {
                            if let id = n._id { router.push(.note(id: id, editFirst: false)) }
                        } content: { NoteRow(note: n) }
                    }
                }
            }
        }
        .refreshable { await load() }
        .navigationTitle(title)
        .task { await load() }
        // Silent 45s poll (#543/#544): no editing on this
        // surface, so the gate is cadence-only. Signature-gated
        // publish; failures keep stale rows and say nothing.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
    }

    private func load() async {
        do {
            switch type {
            case "works": works = try await state.client.recentWorks()
            case "authors": authors = try await state.client.recentAuthors()
            case "ideas": ideas = try await state.client.recentIdeas()
            case "piles": piles = try await state.client.recentPilesList()
            default: notes = try await state.client.recentItemsNotes()
            }
        } catch {
            self.error = "Load failed: \(describe(error))"
        }
        loaded = true
    }

    /// One silent cycle: refetch this type's recents and
    /// publish only on signature change. A publish also clears
    /// a stale load error, since the data is fresh again.
    private func silentLoad() async {
        guard loaded else { return }
        switch type {
        case "works":
            guard let fresh = try? await state.client.recentWorks() else { return }
            if silentShouldPublish(old: silentContentSignature(works),
                                   new: silentContentSignature(fresh)) {
                works = fresh; error = nil
            }
        case "authors":
            guard let fresh = try? await state.client.recentAuthors() else { return }
            if silentShouldPublish(old: silentContentSignature(authors),
                                   new: silentContentSignature(fresh)) {
                authors = fresh; error = nil
            }
        case "ideas":
            guard let fresh = try? await state.client.recentIdeas() else { return }
            if silentShouldPublish(old: silentContentSignature(ideas),
                                   new: silentContentSignature(fresh)) {
                ideas = fresh; error = nil
            }
        case "piles":
            guard let fresh = try? await state.client.recentPilesList() else { return }
            if silentShouldPublish(old: silentContentSignature(piles),
                                   new: silentContentSignature(fresh)) {
                piles = fresh; error = nil
            }
        default:
            guard let fresh = try? await state.client.recentItemsNotes() else { return }
            if silentShouldPublish(old: silentContentSignature(notes),
                                   new: silentContentSignature(fresh)) {
                notes = fresh; error = nil
            }
        }
    }
}

/// After a delete the web navigates to '/'; natively the page
/// dismisses to its section home (plan U9: native dialog kept,
/// dismiss to home).
@MainActor
func dismissToHome(router: AppRouter) {
    router.stacks[router.section] = []
}

/// One "Web" link per entity page (native extra). KEPT in U9:
/// removing it is a pending user decision (§6.4) — flagged in
/// the unit report, not silently dropped.
struct EntityWebButton: View {
    let url: URL?
    var body: some View {
        if let url {
            Link(destination: url) {
                HStack(spacing: DS.Space.xs) {
                    Text("Web")
                    Image(systemName: "arrow.up.forward.square").font(DS.ui(DS.FontSize.xs))
                }
            }
            .buttonStyle(DSButtonStyle())
            .help("Open this page on the website")
        }
    }
}

/// Work page (web Work.tsx, plan U9): staged scalar editing via
/// the shared EntityEditor; Piles/Ideas/Upload/Import/Read as
/// separate modes (Kit WorkPageMode) so Cancel never lies about
/// the immediate modes' changes.
struct WorkDetailView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let workId: String
    var startScanOnAppear: Bool = false
    @State private var work: Work?
    @State private var editor = EntityEditor<WorkDraft>(empty: WorkDraft())
    @State private var mode: WorkPageMode = .viewing
    /// Bumped to remount the shared notes list (import/upload).
    @State private var listGeneration = 0
    /// Work page In PDF filter (#479/#480): nil = All.
    @State private var pdfFilter: String? = nil
    @State private var openPdfTarget: OpenPdfTarget? = nil
    @State private var pdfs: [APIClient.PdfFileItem] = []
    /// The work's saved article, if any (Read article action).
    @State private var workArticle: Article?
    @State private var missing = false
    @State private var loaded = false
    @State private var error: String?
    private enum Field: Hashable {
        case title, original, authors, editors, translators,
             citation, url, year, summary, importText
    }
    @FocusState private var focusedField: Field?
    @State private var authorFocusTick = 0
    @State private var editorFocusTick = 0
    @State private var translatorFocusTick = 0
    @State private var pileFocusTick = 0
    @State private var ideaFocusTick = 0
    @State private var pileSel: [PickOption] = []
    @State private var ideaSel: [PickOption] = []
    @State private var confirmingDelete = false
    @State private var importText = ""
    @State private var newNoteId: String?
    @State private var showingNewNote = false
    @State private var nick: String?
    @State private var summaryOpen = false
    @State private var didRecordOpen = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showUploader = false
    @State private var scanPhotoItems: [PhotosPickerItem] = []
    @State private var showScanPhotoPicker = false
    @State private var showScanImporter = false
    @State private var scanReadyBatchId: String?
    @State private var showingScanReady = false
    @Environment(\.openURL) private var openURL
    #if os(iOS)
    @State private var showCamera = false
    @State private var showDocumentScanner = false
    #endif
    @State private var uploading = false
    @State private var uploadDone = 0
    @State private var uploadTotal = 0
    @State private var showPdfImporter = false
    @State private var uploadingPdfs = false
    @State private var pdfToRemove: APIClient.PdfFileItem?
    @Environment(\.dismiss) private var dismiss

    /// Every stop in the edit form, web order (U4 FormFocus,
    /// one chain like the note form): Title → Original → Authors
    /// → Editors → Translators → Citation → URL → Year →
    /// Summary. Pill stops are driven by their focus ticks;
    /// `importText` is a separate mode, not a stop.
    private static let fieldChain = FormFocusChain<Field>(
        order: [.title, .original, .authors, .editors, .translators,
                .citation, .url, .year, .summary])

    private func moveFormFocus(from field: Field, backward: Bool) {
        let target = backward
            ? Self.fieldChain.previous(before: field)
            : Self.fieldChain.next(after: field)
        guard let target else { return }
        switch target {
        case .title: focusedField = .title
        case .original: focusedField = .original
        case .authors: focusedField = nil; authorFocusTick += 1
        case .editors: focusedField = nil; editorFocusTick += 1
        case .translators: focusedField = nil; translatorFocusTick += 1
        case .citation: focusedField = .citation
        case .url: focusedField = .url
        case .year: focusedField = .year
        case .summary: focusedField = .summary
        case .importText: focusedField = .importText
        }
    }

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger) }
            if missing {
                MissingEntityView(type: "work", id: workId)
                    .listRowSeparator(.hidden)
            } else if let w = work {
                Section {
                    if mode == .editing {
                        editFormFields
                    } else {
                        workHeader(w)
                    }
                }
                .listRowSeparator(.hidden)
                // Piles/Ideas are their own immediate modes (web
                // editPiles/editIdeas beside the header), never a
                // corner of the scalar edit — so leaving them with
                // Done/Esc keeps their changes and Cancel of the
                // scalar draft cannot pretend otherwise.
                if mode == .editPiles {
                    Section {
                        pilesModeEditor
                        modeDoneRow
                    }
                    .listRowSeparator(.hidden)
                }
                if mode == .editIdeas {
                    Section {
                        ideasModeEditor
                        modeDoneRow
                    }
                    .listRowSeparator(.hidden)
                }
                // Attached PDFs (#479/#480): open one in the
                // reader; filter the notes to anchored /
                // unanchored; chips ride the shared list.
                if (w.pdfCount ?? 0) > 0 {
                    Section {
                        ForEach(pdfs) { pdf in
                            HStack(spacing: 8) {
                                Button {
                                    if let pdfId = pdf._id {
                                        openPdfTarget = OpenPdfTarget(
                                            pdfId: pdfId, page: nil,
                                            title: pdf.filename ?? w.name, workId: workId)
                                    }
                                } label: {
                                    HStack(spacing: 8) {
                                        Image(systemName: "doc.text")
                                            .font(DS.ui(13)).foregroundStyle(DS.muted)
                                            .frame(width: 16, height: 16)
                                        Text(pdf.filename ?? "PDF")
                                            .font(DS.ui(DS.FontSize.md))
                                            .foregroundStyle(DS.ink)
                                            .lineLimit(1)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .dsHandCursor()
                                .accessibilityLabel("Open PDF \(pdf.filename ?? "")")
                                Spacer()
                                if let pages = pdf.pageCount {
                                    Text("\(pages) pp.")
                                        .font(DS.ui(12)).foregroundStyle(DS.muted)
                                        .tabularDigits()
                                }
                                if let marks = pdf.highlightCount, marks > 0 {
                                    Text("\(marks) highlights")
                                        .font(DS.ui(12)).foregroundStyle(DS.muted)
                                        .tabularDigits()
                                }
                                quietWorkButton(title: "Remove", shortcut: nil) {
                                    pdfToRemove = pdf
                                }
                                .accessibilityLabel("Remove PDF \(pdf.filename ?? "")")
                            }
                        }
                        pdfFilterBar(w)
                    }
                    .listRowSeparator(.hidden)
                }
                // The Add row sits above the notes (web
                // work-add-row), separate from the header; it
                // stays up in every mode but the scalar edit.
                if mode != .editing {
                    Section {
                        FlowLayout(spacing: DS.Space.sm) {
                            ForEach(addWorkActions) { workActionButton($0) }
                            Text("or drop a PDF here")
                                .font(DS.ui(DS.FontSize.sm))
                                .foregroundStyle(DS.muted)
                        }
                    }
                    .listRowSeparator(.hidden)
                }
                // Import is standalone (web importMode): it
                // replaces the note list until Done/Ctrl+Enter.
                if mode == .importing {
                    importSection
                } else {
                    // Shared list (U7 embedded): own fetch/retry/
                    // paging, header stands on a notes failure.
                    Section {
                        NoteListView(
                            fetchPage: { page in
                                let r = try await state.client.workNotesPaged(
                                    id: workId,
                                    skip: (page - 1) * entityNotesPageSize,
                                    limit: entityNotesPageSize,
                                    pdf: pdfFilter)
                                return (r.value, r.total)
                            },
                            pageSize: entityNotesPageSize,
                            hideCitation: true,
                            embedded: true,
                            pdfAnchors: w.pdfAnchors ?? [:],
                            hasPdf: (w.pdfCount ?? 0) > 0,
                            onOpenPdf: { anchor in
                                openPdfTarget = OpenPdfTarget(
                                    pdfId: anchor.pdfId, page: anchor.page,
                                    title: w.name, workId: workId,
                                    highlightId: anchor.anchorId)
                            }
                        )
                        .id(listGeneration)
                        .listRowInsets(EdgeInsets())
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                    }
                }
            } else if loaded {
                // A non-404 load failure is not "missing": say so
                // and offer the retry (plan §2.6).
                Section {
                    Text(error ?? "Load failed.").font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                    DSButton(title: "Retry") { Task { await load() } }
                }
                .listRowSeparator(.hidden)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .dsListContentMargin()
        .listSectionSeparator(.hidden)
        .sheet(item: $openPdfTarget) { target in
            PdfReaderView(
                pdfId: target.pdfId, page: target.page,
                title: target.title, workId: target.workId,
                highlightId: target.highlightId)
                .environmentObject(state)
                #if os(macOS)
                .frame(minWidth: 640, minHeight: 720)
                #endif
        }
        .navigationDestination(isPresented: $showingNewNote) {
            NoteDetailView(noteId: newNoteId ?? "", editFirst: true)
        }
        .background {
            EntityKeyboardScope(
                editing: mode.keyboardIsEditing,
                onEdit: { enterMode(.editing) }, onSave: saveEdit,
                onExitEdit: exitMode,
                onToggleStar: toggleStar,
                onDelete: { confirmingDelete = true },
                onNewNote: addNoteForWork,
                onEditPiles: { enterMode(.editPiles) },
                onJumpPile: {
                    if let pile = work?.piles?.first { router.push(.pile(id: pile.id)) }
                },
                onEditIdeas: { enterMode(.editIdeas) },
                onRead: { router.push(.read(workId: workId)) },
                onImport: { enterMode(mode == .importing ? .viewing : .importing) },
                onUploadImages: { showUploader = true },
                onImportDone: importForWork
            )
        }
        .keyboardTextInput(focusedField != nil)
        #if os(iOS)
        .photosPicker(isPresented: $showUploader, selection: $photoItems, matching: .images)
        #if os(iOS)
        .sheet(isPresented: $showCamera) {
            CameraPicker(isPresented: $showCamera) { data in
                Task { await createNotesFromImages([(data, "photo.jpg")], quickTitles: true) }
            }
            .ignoresSafeArea()
        }
        #endif
        .onChange(of: photoItems) { uploadPickedPhotos() }
        #else
        .fileImporter(isPresented: $showUploader, allowedContentTypes: [.image],
                      allowsMultipleSelection: true) { result in
            handleFileImport(result)
        }
        #endif
        #if os(iOS)
        .fullScreenCover(isPresented: $showDocumentScanner) {
            DocumentScanner(isPresented: $showDocumentScanner) { pages in
                Task {
                    await createScanFromPages(pages.enumerated().map {
                        (data: $0.element, name: "page-\($0.offset + 1).jpg")
                    })
                }
            } onError: { self.error = $0 }
            .ignoresSafeArea()
        }
        .photosPicker(isPresented: $showScanPhotoPicker, selection: $scanPhotoItems, matching: .images)
        .onChange(of: scanPhotoItems) { uploadPickedScanPhotos() }
        #else
        .fileImporter(isPresented: $showScanImporter, allowedContentTypes: [.image],
                      allowsMultipleSelection: true) { result in
            handleScanFileImport(result)
        }
        #endif
        .confirmationDialog("Pages scanned", isPresented: $showingScanReady) {
            Button("Review scans") { openScanReview() }
                .keyboardShortcut("a", modifiers: .command)
            Button("Later", role: .cancel) {}
        } message: {
            Text("The pages are uploaded and extraction has started. Review the drafts on the web.")
        }
        .onDrop(of: [.image], isTargeted: nil) { providers in
            loadDroppedImages(providers)
            return !providers.isEmpty
        }
        .onDrop(of: [.pdf, .fileURL], isTargeted: nil) { providers in
            loadDroppedPdfs(providers)
            return providers.contains {
                $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
                    || $0.hasItemConformingToTypeIdentifier(UTType.pdf.identifier)
            }
        }
        .fileImporter(isPresented: $showPdfImporter, allowedContentTypes: [.pdf],
                      allowsMultipleSelection: true) { result in
            handlePdfImport(result)
        }
        .confirmationDialog(
            pdfToRemove.map {
                "Remove \($0.filename ?? "this PDF") from Commonplace? Highlight notes are kept."
            } ?? "",
            isPresented: Binding(
                get: { pdfToRemove != nil },
                set: { if !$0 { pdfToRemove = nil } })
        ) {
            Button("Remove", role: .destructive) { removePdf() }
            Button("Cancel", role: .cancel) {}
        }
        .navigationTitle(work.map { titleWithNick($0.name ?? "Work", nick: nick) } ?? "Work")
        // Pull-to-refresh (#449); never over a staged edit.
        .refreshable { if mode != .editing { await load() } }
        .task {
            await load()
            if startScanOnAppear && work != nil { startScanCapture() }
        }
        // Silent 45s poll (#543/#544): the header re-fetches
        // while viewing only — every edit mode, the delete
        // confirmation, open pickers/sheets, an in-flight
        // upload, and an active text selection skip the cycle.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        isEditing: mode.keyboardIsEditing || uploading || uploadingPdfs,
                        isConfirming: confirmingDelete || pdfToRemove != nil,
                        isPicking: showUploader || showScanPhotoPicker
                            || showScanImporter || showingNewNote
                            || showingScanReady || showPdfImporter,
                        hasTextSelection: hasActiveTextSelection(),
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
        .onChange(of: mode) { focusModeField() }
    }

    // MARK: Modes

    private func enterMode(_ newMode: WorkPageMode) {
        if newMode == .editing { editor.begin() }
        if newMode == .editPiles || newMode == .editIdeas { syncSelections() }
        mode = newMode
    }

    /// Leaves any mode (web handleFinishEditing): an unsaved
    /// scalar draft is dropped; piles/ideas already saved per
    /// action stay saved.
    private func exitMode() {
        if mode == .editing { editor.cancel() }
        mode = .viewing
    }

    private func focusModeField() {
        switch mode {
        case .editing: focusedField = .title
        case .editPiles: pileFocusTick += 1
        case .editIdeas: ideaFocusTick += 1
        case .viewing, .importing: focusedField = nil
        }
    }

    private func deleteWork() {
        Task {
            do {
                try await state.client.deleteWork(id: workId)
                dismissToHome(router: router)
            } catch { self.error = "Delete failed: \(describe(error))" }
        }
    }

    private func addNoteForWork() {
        Task {
            do {
                let created = try await state.client.createNote(work: workId)
                guard let id = created._id else { self.error = "Create returned no id."; return }
                newNoteId = id; showingNewNote = true
            } catch { self.error = "Add note failed: \(describe(error))" }
        }
    }

    private func importForWork() {
        guard mode == .importing else { return }
        let text = importText
        Task {
            do {
                try await state.client.importNotesForWork(workId: workId, notesText: text)
                importText = ""
                mode = .viewing
                listGeneration += 1
            } catch { self.error = "Import failed — still importing: \(describe(error))" }
        }
    }

    private var starred: Bool { state.pins.contains { $0.type == "work" && $0.id == workId } }

    // Header/Add-row text actions as data, so the wide one-row
    // layout and the narrow flow fallback render exactly the
    // same buttons from one definition (#434).
    private struct WorkAction: Identifiable {
        let id: String
        let title: String
        var shortcut: String?
        var help: String?
        var disabled = false
        let run: () -> Void
    }

    /// The one action row's reading cluster (web work-reading-row):
    /// Read article when the work has saved reading text, Read PDF
    /// when exactly one PDF is attached, then Read notes.
    private func readingWorkActions(_ w: Work) -> [WorkAction] {
        var actions: [WorkAction] = []
        if let article = workArticle, let articleId = article._id {
            actions.append(WorkAction(
                id: "read-article",
                title: readArticleLabel(
                    fetchStatus: article.fetchStatus, wordCount: article.wordCount)
            ) {
                // Article reading lives in the Reader app; from
                // here the web reader is the destination, like
                // the Web button on other entity pages.
                if let url = state.webURL(path: "article/\(articleId)") {
                    openURL(url)
                }
            })
        }
        if pdfs.count == 1, let pdf = pdfs.first, let pdfId = pdf._id {
            actions.append(WorkAction(
                id: "read-pdf", title: "Read PDF", help: pdf.filename) {
                openPdfTarget = OpenPdfTarget(
                    pdfId: pdfId, page: nil,
                    title: pdf.filename ?? w.name, workId: workId)
            })
        }
        actions.append(WorkAction(id: "read", title: "Read notes", shortcut: "r") {
            router.push(.read(workId: workId))
        })
        return actions
    }

    /// The separate Add row above the notes (web work-add-row).
    private var addWorkActions: [WorkAction] {
        var actions = [
            WorkAction(id: "add-note", title: "Add Note", shortcut: "Ctrl+N") { addNoteForWork() },
        ]
        #if os(iOS)
        actions.append(WorkAction(
            id: "photo", title: "+ Photo",
            help: "Take a photo note for this work") { showCamera = true })
        #endif
        actions.append(contentsOf: [
            WorkAction(
                id: "upload",
                title: uploading ? uploadingLabel(done: uploadDone, total: uploadTotal) : "Upload Images",
                shortcut: "Ctrl+U", disabled: uploading) { showUploader = true },
            WorkAction(
                id: "scan", title: "Scan Pages",
                help: "Scan annotated pages into review drafts",
                disabled: uploading) { startScanCapture() },
            WorkAction(id: "import", title: "Import", shortcut: "i") {
                enterMode(mode == .importing ? .viewing : .importing)
            },
            WorkAction(
                id: "add-pdf",
                title: uploadingPdfs ? "Uploading…" : "Add PDF",
                help: "Attach a PDF to this work",
                disabled: uploadingPdfs) { showPdfImporter = true },
        ])
        return actions
    }

    private func workActionButton(_ action: WorkAction) -> some View {
        DSButton(title: action.title, shortcut: action.shortcut, help: action.help, action: action.run)
            .disabled(action.disabled)
    }

    /// One edited-fields-only PUT (plan §2.6); on failure the
    /// page stays in edit mode with the draft intact. The
    /// server's stale echo is ignored — the draft becomes the
    /// saved record locally (web setSaved(values)).
    private func saveEdit() {
        guard mode == .editing, let current = work else { return }
        let draft = editor.values
        let body = draft.updateBody(comparedTo: editor.saved)
        Task {
            do {
                try await state.client.updateWork(id: workId, body: body)
                work = draft.applied(to: current)
                editor.markSaved()
                mode = .viewing
                error = nil
            } catch { self.error = "Save failed — still editing: \(describe(error))" }
        }
    }

    /// Header and list loads are decoupled (plan §2.6): only a
    /// 404 from the work fetch renders Missing; a notes failure
    /// leaves the header standing with its own retry.
    private func load() async {
        do {
            let w = try await state.client.work(id: workId)
            work = w
            editor.load(WorkDraft(w))
            syncSelections()
            loaded = true
            missing = false
            error = nil
            nick = await state.nick(type: "work", id: workId)
            if (w.pdfCount ?? 0) > 0 {
                pdfs = (try? await state.client.pdfsForWork(id: workId)) ?? []
            }
            // Silent either way (web ReadArticleLink): no article
            // — or a failed check — simply means no Read article.
            workArticle = (try? await state.client.articleByWork(workId)) ?? nil
            if !didRecordOpen {
                didRecordOpen = true
                // Best-effort and silent (plan §2.6).
                await state.recordOpened(workId: workId)
            }
        } catch {
            loaded = true
            if isNotFoundError(error) { missing = true }
            else { self.error = "Load failed: \(describe(error))" }
            return
        }
        // Notes fetch themselves in the shared list below.
    }

    private func syncSelections() {
        pileSel = (work?.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        ideaSel = (work?.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
    }

    /// After an immediate piles/ideas change the web refetches
    /// the work; a failure refetches too, resyncing the chips
    /// to the server instead of trusting the optimistic edit.
    private func refreshWork() {
        Task {
            if let w = try? await state.client.work(id: workId) {
                work = w
                if mode != .editing { editor.load(WorkDraft(w)) }
                syncSelections()
            }
        }
    }

    /// One silent cycle: publish a changed header through the
    /// same path as refreshWork (drafts re-seed only because
    /// the gate guaranteed viewing mode; re-checked after the
    /// fetch in case editing began mid-cycle). The PDF list
    /// rides along so pdfCount changes stay truthful. A
    /// failure keeps the stale header and says nothing.
    private func silentLoad() async {
        guard loaded, !missing, let current = work,
              let fresh = try? await state.client.work(id: workId)
        else { return }
        guard mode == .viewing else { return }
        guard silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) else { return }
        work = fresh
        editor.load(WorkDraft(fresh))
        syncSelections()
        if (fresh.pdfCount ?? 0) > 0 {
            pdfs = (try? await state.client.pdfsForWork(id: workId)) ?? pdfs
        } else {
            pdfs = []
        }
    }

    private func toggleStar() {
        if starred { state.queueUnpin(type: "work", id: workId) }
        else { state.queuePin(type: "work", id: workId, label: work?.name, href: "/work/\(workId)") }
    }

    // MARK: Subviews

    /// All / In PDF (n) / Not in PDF (n) over the work's notes
    /// (#479/#480, web .work-pdf-filter). The selected button is
    /// square-cornered with a straight accent bar underneath.
    private func pdfFilterBar(_ w: Work) -> some View {
        let counts = w.pdfNoteCounts
        let linked = counts?.linked ?? (w.pdfAnchors?.count ?? 0)
        let unlinked = counts?.unlinked ?? max(0, (w.note_count ?? linked) - linked)
        return HStack(spacing: 6) {
            pdfFilterButton("All", value: nil)
            pdfFilterButton("In PDF (\(linked))", value: "linked")
            pdfFilterButton("Not in PDF (\(unlinked))", value: "unlinked")
            Spacer()
        }
    }

    private func pdfFilterButton(_ title: String, value: String?) -> some View {
        let selected = pdfFilter == value
        return Button {
            pdfFilter = value
            listGeneration += 1
        } label: {
            Text(title)
                .font(DS.ui(DS.FontSize.sm, weight: selected ? .semibold : .regular))
                .foregroundStyle(selected ? DS.accent : DS.ink)
                .tabularDigits()
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(selected ? DS.accentSoft : Color.clear)
                .overlay(alignment: .bottom) {
                    if selected {
                        Rectangle().fill(DS.accent).frame(height: 2)
                    }
                }
        }
        .buttonStyle(.plain)
        .dsHandCursor()
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// Web work-page-header: title alone, one meta line
    /// (authors · Edited · Translated · plain year · outlet
    /// link · nick), the always-present pills line with quiet
    /// Piles/Ideas, and one action row — reading actions left,
    /// quiet star/Edit/Delete right. The Add row lives above
    /// the notes, not here.
    @ViewBuilder
    private func workHeader(_ w: Work) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(editor.values.name).italic()
                .font(DS.pageTitle())
                .foregroundStyle(DS.ink)
                .textSelection(.enabled)
            if !editor.values.originalName.isEmpty {
                Text(editor.values.originalName)
                    .font(DS.ui(DS.FontSize.byline)).italic()
                    .foregroundStyle(DS.ink.opacity(0.7))
                    .textSelection(.enabled)
            }
            workMetaLine(w)
            if mode == .viewing || mode == .importing {
                workPillsLine(w)
            }
            workActionRow(w)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, DS.Space.lg)
        .overlay(alignment: .bottom) {
            Rectangle().fill(DS.hairline).frame(height: 1)
        }
        .confirmationDialog("Do you want to permanently delete '\(editor.values.name)'?",
                            isPresented: $confirmingDelete) {
            Button("Delete", role: .destructive) { deleteWork() }
            Button("Cancel", role: .cancel) {}
        }
        // Summary stays a native DisclosureGroup (plan U9
        // native-keep), closed by default like web <details>.
        if (w.citation_information?.isEmpty == false) || (w.summary?.isEmpty == false) {
            DisclosureGroup(isExpanded: $summaryOpen) {
                VStack(alignment: .leading, spacing: DS.Space.sm) {
                    if let cit = w.citation_information, !cit.isEmpty {
                        Text(cit).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted).textSelection(.enabled)
                    }
                    if let sum = w.summary, !sum.isEmpty {
                        NoteText(text: sum, size: DS.FontSize.md, rewriteNicks: true)
                    }
                }
                .padding(.top, DS.Space.xs)
            } label: {
                DSLabel(text: "Summary", variant: .topLevel)
            }
        }
    }

    /// One flowing meta line (web work-meta-line): items join
    /// with " · ", author credits link to author pages, the
    /// year is plain text, and the outlet is the link text
    /// (or "link" without an outlet, or bare outlet text with
    /// no URL). The nick copy control trails the line.
    @ViewBuilder
    private func workMetaLine(_ w: Work) -> some View {
        let meta = workMetaAttributed(w)
        if meta != nil || (nick?.isEmpty == false) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                if let meta {
                    Text(meta)
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(DS.muted)
                        .tint(DS.muted)
                        .textSelection(.enabled)
                        .environment(\.openURL, OpenURLAction { url in
                            guard url.scheme == "commonplacecite" else { return .systemAction }
                            router.push(.author(id: url.lastPathComponent))
                            return .handled
                        })
                }
                if let nick, !nick.isEmpty {
                    if meta != nil {
                        Text(" · ")
                            .font(DS.ui(DS.FontSize.md))
                            .foregroundStyle(DS.muted)
                    }
                    CopyNickButton(nick: nick)
                }
            }
        }
    }

    private func workMetaAttributed(_ w: Work) -> AttributedString? {
        var result = AttributedString()
        var first = true
        func separator() {
            if !first { result += AttributedString(" · ") }
            first = false
        }
        func credits(_ refs: [PopulatedRef], prefix: String? = nil) {
            let named = refs.filter { $0.name?.isEmpty == false }
            guard !named.isEmpty else { return }
            separator()
            if let prefix { result += AttributedString(prefix) }
            for (index, author) in named.enumerated() {
                if index > 0 {
                    result += AttributedString(index == named.count - 1 ? " & " : ", ")
                }
                var run = AttributedString(author.name ?? "")
                run.link = URL(string: "commonplacecite://author/\(author.id)")
                result += run
            }
        }
        credits(editor.values.authors)
        credits(editor.values.editors, prefix: "Edited by ")
        credits(editor.values.translators, prefix: "Translated by ")
        if let year = w.year {
            separator()
            result += AttributedString(formatYear(year))
        }
        let outlet = w.outlet.flatMap { $0.isEmpty ? nil : $0 }
        let validURL = w.url.flatMap { $0.isEmpty ? nil : URL(string: $0) }
        if let validURL {
            separator()
            var run = AttributedString(outlet ?? "link")
            run.link = validURL
            run.underlineStyle = .single
            result += run
        } else if let outlet {
            separator()
            result += AttributedString(outlet)
        }
        return first ? nil : result
    }

    /// Always-present pills line (web work-pills-line): pile
    /// and idea tags, then the quiet Piles/Ideas mode entries.
    private func workPillsLine(_ w: Work) -> some View {
        FlowLayout(spacing: 6) {
            ForEach(w.piles ?? [], id: \.id) { p in
                Tag(kind: .pile, name: p.name ?? "") { router.push(.pile(id: p.id)) }
            }
            ForEach(w.ideas ?? [], id: \.id) { i in
                Tag(kind: .idea, name: i.name ?? "") { router.push(.idea(id: i.id)) }
            }
            quietWorkButton(title: "Piles", shortcut: "p") { enterMode(.editPiles) }
            quietWorkButton(title: "Ideas", shortcut: "Ctrl+T") { enterMode(.editIdeas) }
        }
    }

    /// Borderless muted text button (web work-quiet-action).
    private func quietWorkButton(
        title: String, shortcut: String?, action: @escaping () -> Void
    ) -> some View {
        DSButton(title: title, size: .labelOnly, shortcut: shortcut, action: action)
            .font(DS.ui(DS.FontSize.md))
            .foregroundStyle(DS.muted)
    }

    /// One action row (web work-action-row): reading buttons
    /// left, quiet star/Edit/Delete right; narrow falls back
    /// to one flow of whole buttons (#434).
    private func workActionRow(_ w: Work) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DS.Space.sm) {
                HStack(spacing: DS.Space.sm) {
                    ForEach(readingWorkActions(w)) { workActionButton($0) }
                }
                Spacer(minLength: DS.Space.lg)
                HStack(spacing: 14) {
                    quietWorkActions
                }
            }
            FlowLayout(spacing: DS.Space.sm) {
                ForEach(readingWorkActions(w)) { workActionButton($0) }
                quietWorkActions
            }
        }
        .padding(.top, DS.Space.xs)
    }

    @ViewBuilder
    private var quietWorkActions: some View {
        StarButton(starred: starred, variant: .quiet, shortcut: "Ctrl+S") { toggleStar() }
        quietWorkButton(title: "Edit", shortcut: "Ctrl+E") { enterMode(.editing) }
        quietWorkButton(title: "Delete", shortcut: "#") { confirmingDelete = true }
        EntityWebButton(url: state.webURL(path: "work/\(workId)"))
    }

    /// Web field order at top-level (20px) input size:
    /// Title / Original / Authors / Editors / Translators /
    /// Citation / URL / Year / Summary, Title autofocused.
    @ViewBuilder
    private var editFormFields: some View {
        DSLabel(text: "Title", variant: .topLevel)
        TextField("Title", text: $editor.values.name)
            .dsInput(.topLevel, focused: $focusedField, equals: .title)
            .onTabKey { moveFormFocus(from: .title, backward: $0) }
        DSLabel(text: "Original title (if Title is a translation)", variant: .topLevel)
        TextField("Original title", text: $editor.values.originalName)
            .dsInput(.topLevel, focused: $focusedField, equals: .original)
            .onTabKey { moveFormFocus(from: .original, backward: $0) }
        DSLabel(text: "Authors", variant: .topLevel)
        authorPills(
            label: "Add an author…",
            binding: draftBinding(\.authors),
            focusTick: $authorFocusTick,
            onTab: { moveFormFocus(from: .authors, backward: $0) })
        DSLabel(text: "Editors", variant: .topLevel)
        authorPills(
            label: "Add an editor…",
            binding: draftBinding(\.editors),
            focusTick: $editorFocusTick,
            onTab: { moveFormFocus(from: .editors, backward: $0) })
        DSLabel(text: "Translators", variant: .topLevel)
        authorPills(
            label: "Add a translator…",
            binding: draftBinding(\.translators),
            focusTick: $translatorFocusTick,
            onTab: { moveFormFocus(from: .translators, backward: $0) })
        DSLabel(text: "Citation Information", variant: .topLevel)
        TextField("Citation Information", text: $editor.values.citationInformation, axis: .vertical)
            .dsInput(.topLevel, focused: $focusedField, equals: .citation)
            .onTabKey { moveFormFocus(from: .citation, backward: $0) }
        DSLabel(text: "URL", variant: .topLevel)
        TextField("URL", text: $editor.values.url)
            .dsInput(.topLevel, focused: $focusedField, equals: .url)
            .onTabKey { moveFormFocus(from: .url, backward: $0) }
        DSLabel(text: "Year", variant: .topLevel)
        TextField("Year", text: $editor.values.yearText)
            .dsInput(.topLevel, focused: $focusedField, equals: .year)
            .onTabKey { moveFormFocus(from: .year, backward: $0) }
        DSLabel(text: "Summary", variant: .topLevel)
        TextField("Summary", text: $editor.values.summary, axis: .vertical)
            .dsInput(.topLevel, focused: $focusedField, equals: .summary)
            .onTabKey { moveFormFocus(from: .summary, backward: $0) }
        EntityEditActions(onDone: saveEdit, onCancel: exitMode)
    }

    private func draftBinding(_ keyPath: WritableKeyPath<WorkDraft, [PopulatedRef]>) -> Binding<[PickOption]> {
        Binding(
            get: { editor.values[keyPath: keyPath].map { PickOption(id: $0.id, name: $0.name ?? "") } },
            set: { opts in
                var values = editor.values
                values[keyPath: keyPath] = opts.map { PopulatedRef(id: $0.id, name: $0.name) }
                editor.values = values
            })
    }

    /// Staged author-credit editor: picks wait in the draft;
    /// creating a name creates the author record at once (its
    /// id is then staged like any pick), as on web.
    private func authorPills(label: String, binding: Binding<[PickOption]>,
                             focusTick: Binding<Int>, onTab: @escaping (Bool) -> Void) -> some View {
        PillEditor(
            placeholder: label, tint: DS.accentSoft, selected: binding,
            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { authorPickOption($0, query: q) } },
            onAdd: { opt in binding.wrappedValue += [opt] },
            onRemove: { opt in binding.wrappedValue.removeAll { $0.id == opt.id } },
            onCreateNew: { name in
                Task {
                    if let a = try? await state.client.createAuthor(name: name), let id = a._id {
                        await MainActor.run { binding.wrappedValue += [PickOption(id: id, name: name)] }
                    }
                }
            },
            focusSignal: focusTick,
            onTab: onTab,
            onExit: exitMode
        )
    }

    private var pilesModeEditor: some View {
        PillEditor(
            placeholder: "Add a pile…", tint: DS.pileSoft, selected: $pileSel,
            load: { q in ((try? await state.client.autocompletePiles(q)) ?? []).compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "", subtitle: yearsLabel(p)) } } },
            onAdd: { opt in
                pileSel.append(opt)
                Task { _ = try? await state.client.addPileToWork(workId: workId, pileId: opt.id); refreshWork() }
            },
            onRemove: { opt in
                pileSel.removeAll { $0.id == opt.id }
                Task { _ = try? await state.client.removePileFromWork(workId: workId, pileId: opt.id); refreshWork() }
            },
            onCreateNew: { name in
                Task { _ = try? await state.client.createPileForWork(workId: workId, name: name); refreshWork() }
            },
            focusSignal: $pileFocusTick,
            pileLabels: true,
            onExit: exitMode
        )
    }

    private var ideasModeEditor: some View {
        PillEditor(
            placeholder: "Add an idea…", tint: DS.accentSoft, selected: $ideaSel,
            load: { q in ((try? await state.client.autocompleteIdeas(q)) ?? []).compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "", subtitle: yearsLabel(i)) } } },
            onAdd: { opt in
                ideaSel.append(opt)
                Task { _ = try? await state.client.addIdeaToWork(workId: workId, ideaId: opt.id); refreshWork() }
            },
            onRemove: { opt in
                ideaSel.removeAll { $0.id == opt.id }
                Task { _ = try? await state.client.removeIdeaFromWork(workId: workId, ideaId: opt.id); refreshWork() }
            },
            onCreateNew: { name in
                Task { _ = try? await state.client.createIdeaForWork(workId: workId, name: name); refreshWork() }
            },
            focusSignal: $ideaFocusTick,
            onExit: exitMode
        )
    }

    /// Visible Done for the immediate modes (Esc also leaves).
    private var modeDoneRow: some View {
        HStack {
            Spacer()
            DSButton(title: "Done", shortcut: "Esc") { exitMode() }
        }
    }

    private var importSection: some View {
        Section {
            DSLabel(text: "Import Notes", variant: .topLevel)
            TextField("Import Notes", text: $importText, axis: .vertical)
                .dsInput(.topLevel, focused: $focusedField, equals: .importText)
            HStack(spacing: DS.Space.sm) {
                DSButton(title: "Done", shortcut: "Ctrl+Enter") { importForWork() }
                    .disabled(importText.isEmpty)
                DSButton(title: "Cancel", shortcut: "Esc") { exitMode() }
                Spacer()
            }
        }
        .listRowSeparator(.hidden)
    }

    // MARK: Image upload (one note per image, web createNotesForWorkFromImages)

    private func uploadPickedPhotos() {
        guard !photoItems.isEmpty else { return }
        let items = photoItems
        photoItems = []
        Task {
            var files: [(data: Data, name: String)] = []
            for item in items {
                if let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty {
                    files.append((data, "photo.jpg"))
                }
            }
            await createNotesFromImages(files)
        }
    }

    #if os(macOS)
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
        Task { await createNotesFromImages(files) }
    }
    #endif

    private func loadDroppedImages(_ providers: [NSItemProvider]) {
        guard mode == .viewing, !uploading else { return }
        Task {
            var files: [(data: Data, name: String)] = []
            for provider in providers {
                let item: NSSecureCoding? = await withCheckedContinuation { continuation in
                    provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
                        continuation.resume(returning: item)
                    }
                }
                if let data = item as? Data, !data.isEmpty {
                    files.append((data, "photo.jpg"))
                } else if let url = item as? URL,
                          let data = try? Data(contentsOf: url), !data.isEmpty {
                    files.append((data, url.lastPathComponent))
                }
            }
            await createNotesFromImages(files)
        }
    }

    // MARK: PDF attach / remove (web WorkPdfsAdd / WorkPdfsList)

    private func handlePdfImport(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result, !urls.isEmpty else { return }
        var files: [(data: Data, name: String)] = []
        var rejected = false
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if let data = try? Data(contentsOf: url), !data.isEmpty {
                if isPdfFile(data: data, filename: url.lastPathComponent) {
                    files.append((data, url.lastPathComponent))
                } else {
                    rejected = true
                }
            }
        }
        if rejected { state.showToast(.error, "That is not a PDF.") }
        Task { await uploadPdfs(files) }
    }

    private func loadDroppedPdfs(_ providers: [NSItemProvider]) {
        guard mode == .viewing, !uploadingPdfs else { return }
        Task {
            var files: [(data: Data, name: String)] = []
            var sawFile = false
            var sawImage = false
            for provider in providers {
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    sawImage = true
                }
                let item: NSSecureCoding? = await withCheckedContinuation { continuation in
                    provider.loadItem(
                        forTypeIdentifier: UTType.fileURL.identifier, options: nil
                    ) { item, _ in
                        continuation.resume(returning: item)
                    }
                }
                var url = item as? URL
                if url == nil, let data = item as? Data {
                    url = URL(dataRepresentation: data, relativeTo: nil)
                }
                guard let url else { continue }
                sawFile = true
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                if let data = try? Data(contentsOf: url), !data.isEmpty,
                   isPdfFile(data: data, filename: url.lastPathComponent) {
                    files.append((data, url.lastPathComponent))
                }
            }
            if files.isEmpty {
                // An image drop belongs to the image handler;
                // only a file drop with no PDF in it is an error.
                if sawFile && !sawImage {
                    state.showToast(.error, "That is not a PDF.")
                }
                return
            }
            await uploadPdfs(files)
        }
    }

    /// Sequential, one toast per file (web): the server dedupes
    /// by hash, so already-stored bytes say so instead of
    /// duplicating. The list, count, and note chips refresh
    /// from the refetched work afterwards.
    private func uploadPdfs(_ files: [(data: Data, name: String)]) async {
        guard !files.isEmpty, !uploadingPdfs else { return }
        uploadingPdfs = true
        defer { uploadingPdfs = false }
        var attached = false
        for file in files {
            do {
                let result = try await state.client.uploadPdf(
                    workId: workId, data: file.data, filename: file.name)
                attached = true
                state.showToast(.success, result.existed
                    ? "That PDF was already stored; linked to this work."
                    : "Added \(file.name).")
            } catch {
                state.showToast(.error, describe(error))
            }
        }
        if attached {
            pdfs = (try? await state.client.pdfsForWork(id: workId)) ?? pdfs
            refreshWork()
        }
    }

    private func removePdf() {
        guard let pdf = pdfToRemove, let pdfId = pdf._id else {
            pdfToRemove = nil
            return
        }
        pdfToRemove = nil
        Task {
            do {
                try await state.client.deletePdf(id: pdfId)
                pdfs.removeAll { $0._id == pdfId }
                refreshWork()
            } catch { self.error = "Remove failed: \(describe(error))" }
        }
    }

    /// Sequential (web order): create a note for the work, then
    /// upload the image into it (the server auto-OCRs it into
    /// the note text); the Upload button counts "Uploading n/m".
    /// Camera shots carry the Quick Photo Note title (Read does
    /// the same); library/file uploads stay title-less.
    private func createNotesFromImages(_ files: [(data: Data, name: String)], quickTitles: Bool = false) async {
        guard !files.isEmpty, !uploading else { return }
        uploading = true
        uploadTotal = files.count
        uploadDone = 0
        for file in files {
            do {
                let created = try await state.client.createNote(
                    title: quickTitles ? quickPhotoNoteTitle(Date()) : nil, work: workId)
                if let id = created._id {
                    try await state.client.uploadNoteImage(noteId: id, data: file.data, filename: file.name)
                }
            } catch {
                self.error = "Photo note failed: \(describe(error))"
            }
            uploadDone += 1
        }
        uploading = false
        uploadDone = 0
        uploadTotal = 0
        listGeneration += 1
    }

    // MARK: Page scans (VisionKit capture on iOS, files on Mac)

    private func startScanCapture() {
        #if os(iOS)
        if DocumentScanner.canPresent {
            showDocumentScanner = true
        } else {
            showScanPhotoPicker = true
        }
        #else
        showScanImporter = true
        #endif
    }

    private func uploadPickedScanPhotos() {
        guard !scanPhotoItems.isEmpty else { return }
        let items = scanPhotoItems
        scanPhotoItems = []
        Task {
            var files: [(data: Data, name: String)] = []
            for (offset, item) in items.enumerated() {
                if let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty {
                    files.append((data, "page-\(offset + 1).jpg"))
                }
            }
            await createScanFromPages(files)
        }
    }

    #if os(macOS)
    private func handleScanFileImport(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result, !urls.isEmpty else { return }
        var files: [(data: Data, name: String)] = []
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if let data = try? Data(contentsOf: url), !data.isEmpty {
                files.append((data, url.lastPathComponent))
            }
        }
        Task { await createScanFromPages(files) }
    }
    #endif

    /// One batch for this work, pages in capture order, then
    /// extraction. A page that fails to upload does not lose the
    /// rest: whatever arrived is extracted and the error says so.
    private func createScanFromPages(_ files: [(data: Data, name: String)]) async {
        guard !files.isEmpty, !uploading else { return }
        uploading = true
        uploadTotal = files.count
        uploadDone = 0
        defer {
            uploading = false
            uploadDone = 0
            uploadTotal = 0
        }

        let batch: ScanBatch
        do {
            batch = try await state.client.createScanBatch(workId: workId)
        } catch {
            self.error = "Scan failed: \(describe(error))"
            return
        }
        guard let batchId = batch._id else {
            self.error = "Scan failed: the server returned no batch"
            return
        }

        var uploaded = 0
        var firstFailure: Error?
        for file in files {
            do {
                _ = try await state.client.addScanPage(batchId: batchId, data: file.data, filename: file.name)
                uploaded += 1
            } catch {
                if firstFailure == nil { firstFailure = error }
            }
            uploadDone += 1
        }
        guard uploaded > 0 else {
            self.error = "Scan failed: \(firstFailure.map(describe) ?? "no pages uploaded")"
            return
        }
        do {
            _ = try await state.client.extractScan(batchId: batchId)
        } catch {
            self.error = "Pages uploaded, but extraction could not start: \(describe(error))"
            return
        }
        if let firstFailure {
            self.error = "\(files.count - uploaded) page(s) could not be uploaded: \(describe(firstFailure))"
        }
        scanReadyBatchId = batchId
        showingScanReady = true
    }

    private func openScanReview() {
        guard let batchId = scanReadyBatchId, let base = state.webURL else { return }
        openURL(
            base.appendingPathComponent("work")
                .appendingPathComponent(workId)
                .appendingPathComponent("scan")
                .appendingPathComponent(batchId)
        )
    }
}

/// Author page (web Author.tsx, plan U9): staged editing via
/// the shared EntityEditor; author-only notes exclude notes
/// whose work is already listed above, with "N more" when the
/// first page did not reach them all.
struct AuthorDetailView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let authorId: String
    @State private var author: Author?
    @State private var editor = EntityEditor<AuthorDraft>(empty: AuthorDraft())
    @State private var works: [Work] = []
    @State private var authorNotes: [Note] = []
    @State private var unfetchedNotes = 0
    @State private var editedWorks: [Work] = []
    @State private var translatedWorks: [Work] = []
    @State private var notesAbout: [Note] = []
    @State private var notesAboutTotal = 0
    @State private var missing = false
    @State private var loaded = false
    @State private var error: String?
    private enum Field: Hashable { case name, birth, death, usernames, synonyms }
    @FocusState private var focusedField: Field?
    @State private var confirmingDelete = false
    @State private var nick: String?
    @Environment(\.dismiss) private var dismiss

    private static let fieldChain = FormFocusChain<Field>(
        order: [.name, .birth, .death, .usernames, .synonyms])

    private static func authorSecondary(_ author: Author) -> String? {
        let parts = [
            (author.usernames?.isEmpty == false)
                ? usernamesDisplay(author.usernames ?? []) : nil,
            (author.synonyms?.isEmpty == false)
                ? "Also: \((author.synonyms ?? []).joined(separator: "; "))" : nil,
        ].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// Notes by this author that are not already reachable via
    /// the works section (Kit authorOnlyNotes, web rule).
    private var authorOnly: [Note] {
        authorOnlyNotes(authorNotes, workIds: Set(works.compactMap(\._id)))
    }

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger) }
            if missing {
                MissingEntityView(type: "auth", id: authorId)
                    .listRowSeparator(.hidden)
            } else if let a = author {
                Section {
                    if editor.editing {
                        // Web order: Name / Birth Year / Death
                        // Year / Usernames at top-level size.
                        DSLabel(text: "Name", variant: .topLevel)
                        TextField("Name", text: $editor.values.name)
                            .dsInput(.topLevel, focused: $focusedField, equals: .name)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        DSLabel(text: "Birth Year", variant: .topLevel)
                        TextField("Birth Year", text: $editor.values.birthYearText)
                            .dsInput(.topLevel, focused: $focusedField, equals: .birth)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        DSLabel(text: "Death Year", variant: .topLevel)
                        TextField("Death Year", text: $editor.values.deathYearText)
                            .dsInput(.topLevel, focused: $focusedField, equals: .death)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        DSLabel(text: "Usernames", variant: .topLevel)
                        TextField("Usernames", text: $editor.values.usernamesText)
                            .dsInput(.topLevel, focused: $focusedField, equals: .usernames)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        DSLabel(text: "Synonyms", variant: .topLevel)
                        TextField("Other names, separated by semicolons", text: $editor.values.synonymsText)
                            .dsInput(.topLevel, focused: $focusedField, equals: .synonyms)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        EntityEditActions(onDone: saveEdit, onCancel: { editor.cancel() })
                    } else {
                        EntityPageHeader(
                            name: a.name ?? "(unnamed)",
                            byline: (a.birth_year != nil || a.death_year != nil)
                                ? [a.birth_year.map { "b. " + formatYear($0) }, a.death_year.map { "d. " + formatYear($0) }]
                                    .compactMap { $0 }.joined(separator: " • ")
                                : nil,
                            secondary: Self.authorSecondary(a),
                            nick: nick
                        ) {
                            FlowLayout(spacing: DS.Space.sm) {
                                StarButton(starred: starred, shortcut: "Ctrl+S") { toggleStar() }
                                DSButton(title: "Edit", shortcut: "Ctrl+E") { beginEditing() }
                                DSButton(title: "Show Notes", shortcut: "v") {
                                    router.push(.authorNotes(id: authorId))
                                }
                                EntityWebButton(url: state.webURL(path: "auth/\(authorId)"))
                                DSButton(title: "Delete", shortcut: "#") { confirmingDelete = true }
                            }
                        }
                        .confirmationDialog("Do you want to permanently delete '\(a.name ?? "")'?",
                                            isPresented: $confirmingDelete) {
                            Button("Delete", role: .destructive) { deleteAuthor() }
                            Button("Cancel", role: .cancel) {}
                        }
                    }
                }
                .listRowSeparator(.hidden)
                // No "Works" heading: the web lists the works
                // directly under the header, in citation form;
                // Edited/Translated group under their headings.
                Section {
                    ForEach(works, id: \.stableId) { w in
                        NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                            WorkListRow(work: w, authorBirthYear: a.birth_year,
                                        authorDeathYear: a.death_year)
                        }
                    }
                }
                if !editedWorks.isEmpty {
                    Section("Edited") {
                        ForEach(editedWorks, id: \.stableId) { w in
                            NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                                WorkListRow(work: w, authorBirthYear: a.birth_year,
                                            authorDeathYear: a.death_year)
                            }
                        }
                    }
                }
                if !translatedWorks.isEmpty {
                    Section("Translated") {
                        ForEach(translatedWorks, id: \.stableId) { w in
                            NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                                WorkListRow(work: w, authorBirthYear: a.birth_year,
                                            authorDeathYear: a.death_year)
                            }
                        }
                    }
                }
                // Author-only notes (web order: before Notes
                // about, no heading), in result form.
                if !authorOnly.isEmpty {
                    Section {
                        ForEach(authorOnly, id: \.stableId) { n in
                            NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: { NoteResultRow(note: n) }
                        }
                        .listRowSeparator(.hidden)
                    }
                }
                if !notesAbout.isEmpty {
                    Section(header: Text(notesAboutTotal > notesAbout.count
                        ? "Notes about \(a.name ?? "this author") (showing \(groupedCount(notesAbout.count)) of \(groupedCount(notesAboutTotal)))"
                        : "Notes about \(a.name ?? "this author")")) {
                        ForEach(notesAbout, id: \.stableId) { n in
                            NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: { NoteResultRow(note: n) }
                        }
                        .listRowSeparator(.hidden)
                    }
                }
                if unfetchedNotes > 0 {
                    Section {
                        HStack(spacing: DS.Space.xs) {
                            Text("\(groupedCount(unfetchedNotes)) more notes not shown.")
                                .foregroundStyle(DS.muted)
                            Button("See all notes") { router.push(.authorNotes(id: authorId)) }
                                .buttonStyle(DSButtonStyle(size: .labelOnly))
                                .foregroundStyle(DS.accent)
                        }
                        .font(DS.ui(DS.FontSize.md))
                        .frame(maxWidth: .infinity, alignment: .center)
                    }
                    .listRowSeparator(.hidden)
                }
            } else if loaded {
                Section {
                    Text(error ?? "Load failed.").font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                    DSButton(title: "Retry") { Task { await load() } }
                }
                .listRowSeparator(.hidden)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .dsListContentMargin()
        .listSectionSeparator(.hidden)
        .background {
            EntityKeyboardScope(
                editing: editor.editing,
                onEdit: beginEditing, onSave: saveEdit,
                onExitEdit: { editor.cancel() },
                onToggleStar: toggleStar,
                onDelete: { confirmingDelete = true },
                // `v` is a real route (web /auth/:id/notes), never
                // a local hide (plan §2.5).
                onViewNotes: { router.push(.authorNotes(id: authorId)) }
            )
        }
        .keyboardTextInput(focusedField != nil)
        .navigationTitle(author.map { titleWithNick($0.name ?? "Author", nick: nick) } ?? "Author")
        // Pull-to-refresh (#449); never over a staged edit.
        .refreshable { if !editor.editing { await load() } }
        .task { await load() }
        // Silent 45s poll (#543/#544): header plus the works/
        // notes/credits/notes-about lists behind it, skipped
        // while editing, confirming delete, or holding a text
        // selection. Each payload publishes only on change.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        isEditing: editor.editing,
                        isConfirming: confirmingDelete,
                        hasTextSelection: hasActiveTextSelection(),
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
        .onChange(of: editor.editing) { if editor.editing { focusedField = .name } }
    }

    private func beginEditing() {
        editor.begin()
    }

    private var starred: Bool { state.pins.contains { $0.type == "auth" && $0.id == authorId } }

    private func saveEdit() {
        guard editor.editing, let current = author else { return }
        let draft = editor.values
        let body = draft.updateBody(comparedTo: editor.saved)
        Task {
            do {
                try await state.client.updateAuthor(id: authorId, body: body)
                author = draft.applied(to: current)
                editor.markSaved()
                error = nil
            } catch { self.error = "Save failed — still editing: \(describe(error))" }
        }
    }

    private func deleteAuthor() {
        Task {
            do {
                try await state.client.deleteAuthor(id: authorId)
                dismissToHome(router: router)
            } catch { self.error = "Delete failed: \(describe(error))" }
        }
    }

    /// The author fetch gates Missing (404 only); works, notes,
    /// credits and notes-about load independently behind it so
    /// one failing list cannot blank the page (plan §2.6).
    private func load() async {
        do {
            let a = try await state.client.author(id: authorId)
            author = a
            editor.load(AuthorDraft(a))
            loaded = true
            missing = false
            error = nil
        } catch {
            loaded = true
            if isNotFoundError(error) { missing = true }
            else { self.error = "Load failed: \(describe(error))" }
            return
        }
        nick = await state.nick(type: "auth", id: authorId)
        works = (try? await state.client.authorWorks(id: authorId)) ?? []
        if let page = try? await state.client.authorNotesPaged(id: authorId) {
            authorNotes = page.value
            unfetchedNotes = unfetchedCount(total: page.total, fetched: page.value.count)
        }
        if let credits = try? await state.client.authorCredits(id: authorId) {
            editedWorks = credits.edited ?? []
            translatedWorks = credits.translated ?? []
        }
        if let about = try? await state.client.notesAboutAuthorPaged(id: authorId) {
            notesAbout = about.value
            notesAboutTotal = about.total ?? about.value.count
        }
    }

    /// One silent cycle: the header publishes through the
    /// editor's load path (the gate guaranteed not editing;
    /// re-checked after the fetch), and each list behind it
    /// publishes on its own signature. Failures keep stale
    /// data and say nothing.
    private func silentLoad() async {
        guard loaded, !missing, let current = author,
              let fresh = try? await state.client.author(id: authorId)
        else { return }
        guard !editor.editing else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            author = fresh
            editor.load(AuthorDraft(fresh))
        }
        if let w = try? await state.client.authorWorks(id: authorId),
           silentShouldPublish(old: silentContentSignature(works),
                               new: silentContentSignature(w)) {
            works = w
        }
        if let page = try? await state.client.authorNotesPaged(id: authorId),
           silentShouldPublish(old: silentContentSignature(authorNotes),
                               new: silentContentSignature(page.value)) {
            authorNotes = page.value
            unfetchedNotes = unfetchedCount(total: page.total, fetched: page.value.count)
        }
        if let credits = try? await state.client.authorCredits(id: authorId) {
            let edited = credits.edited ?? []
            let translated = credits.translated ?? []
            if silentShouldPublish(old: silentContentSignature(editedWorks),
                                   new: silentContentSignature(edited)) {
                editedWorks = edited
            }
            if silentShouldPublish(old: silentContentSignature(translatedWorks),
                                   new: silentContentSignature(translated)) {
                translatedWorks = translated
            }
        }
        if let about = try? await state.client.notesAboutAuthorPaged(id: authorId),
           silentShouldPublish(old: silentContentSignature(notesAbout),
                               new: silentContentSignature(about.value)) {
            notesAbout = about.value
            notesAboutTotal = about.total ?? about.value.count
        }
    }

    private func toggleStar() {
        if starred { state.queueUnpin(type: "auth", id: authorId) }
        else { state.queuePin(type: "auth", id: authorId, label: author?.name, href: "/auth/\(authorId)") }
    }
}

/// Every note by or on works by this author (web AuthorNotes,
/// the `authorNotes` route): one ungrouped list, replace-paged
/// at 500 — the web page passes `useGroupings` nowhere live,
/// so the old by-work grouping is gone (plan U7).
struct AuthorAllNotesView: View {
    @EnvironmentObject var state: AppState
    let authorId: String
    /// Call sites that already loaded the author pass the name;
    /// route-driven arrivals fetch it for the title.
    let authorName: String
    @State private var fetchedName = ""

    private var displayName: String {
        authorName.isEmpty ? fetchedName : authorName
    }

    var body: some View {
        NoteListView(
            fetchPage: { page in
                let r = try await state.client.authorAllNotesPaged(
                    id: authorId,
                    skip: (page - 1) * entityNotesPageSize, limit: entityNotesPageSize)
                return (r.value, r.total)
            },
            pageSize: entityNotesPageSize
        )
        .navigationTitle(displayName.isEmpty ? "All notes" : "\(displayName) - Notes")
        .task {
            if authorName.isEmpty {
                fetchedName = (try? await state.client.author(id: authorId))?.name ?? ""
            }
        }
    }
}

/// Idea page (web Idea.tsx, plan U9): staged editing via the
/// shared EntityEditor; the person checkbox stays a native
/// Toggle; the overview is collapsible and open by default.
struct IdeaDetailView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let ideaId: String
    @State private var idea: Idea?
    @State private var editor = EntityEditor<IdeaDraft>(empty: IdeaDraft())
    @State private var works: [Work] = []
    /// Identity of the shared notes list (U7 embedded).
    @State private var listGeneration = 0
    @State private var missing = false
    @State private var loaded = false
    @State private var error: String?
    private enum Field: Hashable { case name, start, end, overview }
    @FocusState private var focusedField: Field?
    @State private var confirmingDelete = false
    @State private var newNoteId: String?
    @State private var showingNewNote = false
    @State private var nick: String?
    @Environment(\.dismiss) private var dismiss

    private static let fieldChain = FormFocusChain<Field>(
        order: [.name, .start, .end, .overview])

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger) }
            if missing {
                MissingEntityView(type: "idea", id: ideaId)
                    .listRowSeparator(.hidden)
            } else if let i = idea {
                Section {
                    if editor.editing {
                        DSLabel(text: "Name", variant: .topLevel)
                        TextField("Name", text: $editor.values.name)
                            .dsInput(.topLevel, focused: $focusedField, equals: .name)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        DSLabel(text: "Start Year", variant: .topLevel)
                        TextField("Start Year", text: $editor.values.startYearText)
                            .dsInput(.topLevel, focused: $focusedField, equals: .start)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        DSLabel(text: "End Year", variant: .topLevel)
                        TextField("End Year", text: $editor.values.endYearText)
                            .dsInput(.topLevel, focused: $focusedField, equals: .end)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        // Native-keep: the web checkbox as a Toggle.
                        Toggle("This idea is a person", isOn: $editor.values.person)
                            .font(DS.ui(DS.FontSize.md))
                        DSLabel(text: "Overview", variant: .topLevel)
                        TextField("Overview", text: $editor.values.text, axis: .vertical)
                            .dsInput(.topLevel, focused: $focusedField, equals: .overview)
                            .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                        EntityEditActions(onDone: saveEdit, onCancel: { editor.cancel() })
                    } else {
                        EntityPageHeader(
                            name: i.name ?? "(unnamed)",
                            byline: [i.person == true ? "Person" : nil, yearsLabel(i)]
                                .compactMap { $0 }.joined(separator: " • "),
                            nick: nick
                        ) {
                            FlowLayout(spacing: DS.Space.sm) {
                                StarButton(starred: starred, shortcut: "Ctrl+S") { toggleStar() }
                                DSButton(title: "Edit", shortcut: "Ctrl+E") { beginEditing() }
                                DSButton(title: "Add Note", shortcut: "Ctrl+N") { addNoteForIdea() }
                                DSButton(title: "Narrow", shortcut: "f") {
                                    router.navigateFilter(piles: [], ideas: [PickOption(id: ideaId, name: i.name ?? "Idea")])
                                }
                                EntityWebButton(url: state.webURL(path: "idea/\(ideaId)"))
                                DSButton(title: "Delete", shortcut: "#") { confirmingDelete = true }
                            }
                        }
                        .confirmationDialog("Do you want to permanently delete '\(i.name ?? "")'?",
                                            isPresented: $confirmingDelete) {
                            Button("Delete", role: .destructive) { deleteIdea() }
                            Button("Cancel", role: .cancel) {}
                        }
                        EntityOverviewView(text: i.text)
                    }
                }
                .listRowSeparator(.hidden)
                // Web WorkList hideWhenEmpty on the idea page.
                if !works.isEmpty {
                    Section {
                        ForEach(works, id: \.stableId) { w in
                            NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                                WorkListRow(work: w)
                            }
                        }
                    }
                }
                Section {
                    NoteListView(
                        fetchPage: { page in
                            let r = try await state.client.ideaNotesPaged(
                                id: ideaId,
                                skip: (page - 1) * entityNotesPageSize,
                                limit: entityNotesPageSize)
                            return (r.value, r.total)
                        },
                        pageSize: entityNotesPageSize,
                        embedded: true
                    )
                    .id(listGeneration)
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                }
                .navigationDestination(isPresented: $showingNewNote) {
                    NoteDetailView(noteId: newNoteId ?? "", editFirst: true)
                }
            } else if loaded {
                Section {
                    Text(error ?? "Load failed.").font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                    DSButton(title: "Retry") { Task { await load() } }
                }
                .listRowSeparator(.hidden)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .dsListContentMargin()
        .listSectionSeparator(.hidden)
        .background {
            EntityKeyboardScope(
                editing: editor.editing,
                onEdit: beginEditing, onSave: saveEdit,
                onExitEdit: { editor.cancel() },
                onToggleStar: toggleStar,
                onDelete: { confirmingDelete = true },
                onNewNote: addNoteForIdea,
                onNarrow: {
                    router.navigateFilter(piles: [], ideas: [PickOption(id: ideaId, name: idea?.name ?? "Idea")])
                }
            )
        }
        .keyboardTextInput(focusedField != nil)
        .navigationTitle(idea.map { titleWithNick($0.name ?? "Idea", nick: nick) } ?? "Idea")
        // Pull-to-refresh (#449); never over a staged edit.
        .refreshable { if !editor.editing { await load() } }
        .task { await load() }
        // Silent 45s poll (#543/#544): header plus works,
        // skipped while editing, confirming delete, the new-
        // note sheet is up, or a text selection is active.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        isEditing: editor.editing,
                        isConfirming: confirmingDelete,
                        isPicking: showingNewNote,
                        hasTextSelection: hasActiveTextSelection(),
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
        .onChange(of: editor.editing) { if editor.editing { focusedField = .name } }
    }

    private func beginEditing() {
        editor.begin()
    }

    private var starred: Bool { state.pins.contains { $0.type == "idea" && $0.id == ideaId } }

    private func saveEdit() {
        guard editor.editing, let current = idea else { return }
        let draft = editor.values
        let body = draft.updateBody(comparedTo: editor.saved)
        Task {
            do {
                try await state.client.updateIdea(id: ideaId, body: body)
                idea = draft.applied(to: current)
                editor.markSaved()
                error = nil
            } catch { self.error = "Save failed — still editing: \(describe(error))" }
        }
    }

    private func deleteIdea() {
        Task {
            do {
                try await state.client.deleteIdea(id: ideaId)
                dismissToHome(router: router)
            } catch { self.error = "Delete failed: \(describe(error))" }
        }
    }

    private func addNoteForIdea() {
        Task {
            do {
                let created = try await state.client.createNote()
                guard let id = created._id else { self.error = "Create returned no id."; return }
                _ = try await state.client.addIdeaToNote(noteId: id, ideaId: ideaId)
                newNoteId = id; showingNewNote = true
            } catch { self.error = "Add note failed: \(describe(error))" }
        }
    }

    /// The idea fetch gates Missing (404 only); works and
    /// notes load independently behind it (plan §2.6).
    private func load() async {
        do {
            let i = try await state.client.idea(id: ideaId)
            idea = i
            editor.load(IdeaDraft(i))
            loaded = true
            missing = false
            error = nil
        } catch {
            loaded = true
            if isNotFoundError(error) { missing = true }
            else { self.error = "Load failed: \(describe(error))" }
            return
        }
        nick = await state.nick(type: "idea", id: ideaId)
        works = (try? await state.client.ideaWorks(id: ideaId)) ?? []
        // Notes fetch themselves in the shared list below.
    }

    /// One silent cycle: the header publishes through the
    /// editor's load path (re-checked not-editing after the
    /// fetch), works on their own signature. Failures keep
    /// stale data and say nothing.
    private func silentLoad() async {
        guard loaded, !missing, let current = idea,
              let fresh = try? await state.client.idea(id: ideaId)
        else { return }
        guard !editor.editing else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            idea = fresh
            editor.load(IdeaDraft(fresh))
        }
        if let w = try? await state.client.ideaWorks(id: ideaId),
           silentShouldPublish(old: silentContentSignature(works),
                               new: silentContentSignature(w)) {
            works = w
        }
    }

    private func toggleStar() {
        if starred { state.queueUnpin(type: "idea", id: ideaId) }
        else { state.queuePin(type: "idea", id: ideaId, label: idea?.name, href: "/idea/\(ideaId)") }
    }
}

private extension Work {
    var stableId: String { _id ?? ["w", name].compactMap { $0 }.joined(separator: "|") }
}
private extension Author {
    var stableId: String { _id ?? ["a", name].compactMap { $0 }.joined(separator: "|") }
}
private extension Idea {
    var stableId: String { _id ?? ["i", name].compactMap { $0 }.joined(separator: "|") }
}
private extension Note {
    var stableId: String { _id ?? ["n", title, text].compactMap { $0 }.joined(separator: "|") }
}
