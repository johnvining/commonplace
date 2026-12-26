import SwiftUI
import CommonplaceKit
import PhotosUI
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Single note: full card, star, edit, delete (mirrors NoteView).
/// Editing is the web mode state machine (U8, Kit `NoteMode`):
/// Selected reads; Edit stages scalars+authors+people+work for
/// one PUT on Save; Ideas/Piles/Links are their own modes whose
/// every action saves immediately, so Done/Cancel there keeps
/// them (§2.6). Images add/delete immediately too.
struct NoteDetailView: View {
    @EnvironmentObject var state: AppState
    let noteId: String
    var editFirst: Bool = false
    var startMode: NoteMode = .selected
    @State private var note: Note?
    @State private var loaded = false
    /// Missing renders only on a real 404 / empty fetch, never
    /// for transport or decoding failures (plan §2.6/U9).
    @State private var missing = false
    @State private var mode: NoteMode = .selected
    @State private var title = ""
    @State private var titleOrigin: TitleOrigin = .saved
    @State private var text = ""
    @State private var take = ""
    @State private var urlField = ""
    @State private var yearField = ""
    @State private var pageField = ""
    /// Text the server last held, for the auto-OCR merge guard
    /// (web `_serverText`): upload responses adopt into a clean
    /// editor only, never over typed text.
    @State private var serverText = ""
    @State private var authorOptions: [PickOption] = []
    @State private var peopleOptions: [PickOption] = []
    @State private var pileOptions: [PickOption] = []
    @State private var ideaOptions: [PickOption] = []
    @State private var linked: [Note] = []
    /// Related previews under the note (#465; web
    /// RelatedNotes): nearest by embedding, linked excluded.
    /// Loaded after the note so the page itself stays fast; a
    /// failure just leaves the section empty.
    @State private var related: [Note] = []
    @State private var linkNick = ""
    @FocusState private var linkFocused: Bool
    @State private var imageDatas: [Data] = []
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showUploader = false
    @State private var uploading = false
    @State private var uploadDone = 0
    @State private var uploadTotal = 0
    @State private var fetchingOcr = false
    @State private var fetchingTitle = false
    @State private var confirmingImageIndex: Int?
    @State private var focusEditIndex: Int?
    @State private var lightboxIndex: Int?
    @State private var showFullscreenImage = false
    @State private var showReader = false
    /// In-card navigation: buttons, NOT NavigationLinks — a link
    /// anywhere in a List row makes the whole row navigate, so
    /// clicking the note text used to open the work.
    private enum CardRoute: Identifiable, Hashable {
        case author(String), work(String), idea(String), pile(String), note(String)
        var id: String {
            switch self {
            case .author(let v): return "author-" + v
            case .work(let v): return "work-" + v
            case .idea(let v): return "idea-" + v
            case .pile(let v): return "pile-" + v
            case .note(let v): return "note-" + v
            }
        }
    }
    @State private var cardRoute: CardRoute?
    /// Compact edit (web `compactEdit`, default on): shows Title/
    /// Text/Authors/About/Work; full adds Take/URL/Page/Year.
    /// Persists for this page's life — entering Edit never resets
    /// it (the old reset-on-entry bug), on any entry path.
    @State private var fewerFields = true
    // Tab-chain continuation into the chip editors (Title -> Text
    // -> Take -> Authors -> About -> Work -> URL -> Page -> Year,
    // the web DOM order; compact unmounts its hidden fields).
    @State private var focusTickAuthors = 0
    @State private var focusTickPeople = 0
    @State private var focusTickWork = 0
    @State private var changingWork = false
    @State private var stagedWorkId: String?
    @State private var stagedWorkName = ""
    @State private var focusTickPiles = 0
    @State private var focusTickIdeas = 0
    @State private var suggestedIdeas: [String] = []
    @State private var suggestBusy = false
    @State private var error: String?
    @State private var toast: String?
    @State private var confirming = false
    @State private var confirmingDismiss = false
    /// The edit form's text fields, bound to one `@FocusState` so
    /// Tab walks the FormFocus chain below instead of dropping
    /// focus into the surrounding List.
    private enum EditField: Hashable { case title, text, take, url, year, page }
    @FocusState private var focusedField: EditField?
    /// The Mac Text/Take fields are NSTextViews, so no SwiftUI
    /// view holds `.focused($focusedField, equals:)` for them and
    /// `@FocusState` reads back nil while they edit (#450). Their
    /// editing state is plain state, set from become/resign first
    /// responder, and joins the shield condition below.
    @State private var macEditingField: EditField?

    /// Every stop in the Edit form, in Tab order (U4 FormFocus):
    /// the web DOM order Title → Text → Take → Authors → About →
    /// Work → URL → Page → Year. Compact edit unmounts Take/URL/
    /// Page/Year and the chain skips them; Work is skipped while
    /// its typeahead is not mounted (a staged work is showing).
    /// Piles/Ideas are not stops: they edit in their own modes.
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
    @Environment(\.dismiss) private var dismiss
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #endif

    /// Unsaved staged work exists only in Edit: ideas/piles/links
    /// and images already saved themselves, so their modes never
    /// block dismissal (Cancel there keeps them, as web).
    private var dirty: Bool {
        guard let n = note, mode == .edit else { return false }
        let linksChanged = authorOptions.map(\.id) != (n.authors ?? []).map(\.id)
            || peopleOptions.map(\.id) != (n.people ?? []).map(\.id)
            || stagedWorkId != n.work?.id
        return linksChanged || title != (n.title ?? "") || text != (n.text ?? "") || take != (n.take ?? "")
            || urlField != (n.url ?? "") || yearField != (n.year.map(String.init) ?? "") || pageField != (n.page ?? "")
    }

    /// Title edits collapse line breaks (web handleTitleChange)
    /// and mark the title typed, which drops the AI tag.
    private var titleBinding: Binding<String> {
        Binding(
            get: { title },
            set: { title = collapsedNoteTitle($0); titleOrigin = .typed })
    }

    /// URL edits guess the year while the year is empty (web
    /// handleUrlChange + guessYearFromURL).
    private var urlBinding: Binding<String> {
        Binding(
            get: { urlField },
            set: { newValue in
                urlField = newValue
                if yearField.isEmpty,
                   let year = guessYearFromURL(
                       newValue,
                       currentYear: Calendar.current.component(.year, from: Date())) {
                    yearField = String(year)
                }
            })
    }

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger).listRowSeparator(.hidden) }
            if let note {
                Section {
                    noteActionBar(note: note)
                    if mode == .edit {
                        editField("Title", actions: {
                            HStack(spacing: 8) {
                                if isAiTitle(origin: titleOrigin, title: title) {
                                    Text("AI")
                                        .font(DS.ui(DS.FontSize.xs, weight: .semibold))
                                        .foregroundStyle(DS.accent)
                                        .help("Title suggested by AI. Edit it to remove this mark.")
                                }
                                ClickableLabel(title: fetchingTitle ? "Fetching" : "Suggest", shortcut: "Ctrl+S") { suggestTitle() }
                            }
                        }) {
                            // Wrapping title (web textarea): grows
                            // instead of scrolling sideways; line
                            // breaks collapse in the binding.
                            TextField("Title", text: titleBinding, axis: .vertical)
                                .dsInput(focused: $focusedField, equals: .title)
                                .font(DS.noteTitle())
                                .onTabKey { moveFormFocus(from: .title, backward: $0) }
                        }
                        editImageStrip
                        editField("Text", actions: {
                            HStack(spacing: 10) {
                                ClickableLabel(title: fetchingOcr ? "Fetching" : "OCR", shortcut: "Ctrl+R") { runOCR() }
                                ClickableLabel(title: "Format", shortcut: "Ctrl+F") { formatText() }
                            }
                        }) {
                            multilineField(placeholder: "Text", text: $text, field: .text, size: 15)
                        }
                        if let toast { Text(toast).font(DS.ui(12)).foregroundStyle(DS.muted) }
                        if !fewerFields {
                            editField("Take") {
                                multilineField(placeholder: "Take", text: $take, field: .take, size: 14, takeStyle: true)
                            }
                        }
                        if dirty { Text("Unsaved changes").font(DS.ui(11)).foregroundStyle(DS.danger) }
                    } else {
                        // Same row insets as the reading card below
                        // so status/title/text share one left edge
                        // (default List insets left them staggered).
                        NoteStatusLine(note: note)
                        .listRowInsets(EdgeInsets(top: DS.Space.sm, leading: DS.Space.contentMargin, bottom: 0, trailing: DS.Space.contentMargin))
                        // Reading card like the web note: image on top,
                        // serif title, take in italics. On its own page
                        // the web note IS the selected note, so it
                        // carries the native selection ground and the
                        // worn stripe here too (no accent bar, v0.38).
                        readingCard(note: note)
                        .wornBackground(openCount: note.openCount)
                        .listRowInsets(.readingRow)
                        .listRowBackground(DS.nativeSelection)
                    }
                }
                .listRowSeparator(.hidden)
                .listSectionSeparator(.hidden)
                // The rest of the Edit form, in web DOM order:
                // Authors → About → Work → URL → Page → Year
                // (staged; one PUT on Save). Ideas/Piles/Links are
                // separate modes below, immediate per action.
                if mode == .edit {
                  Group {
                    Section("Authors") {
                        PillEditor(
                            placeholder: "Add an author…", tint: DS.accentSoft, selected: $authorOptions,
                            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { authorPickOption($0, query: q) } },
                            onAdd: { opt in authorOptions.append(opt) },
                            onRemove: { opt in authorOptions.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in createAuthorNamed(name) },
                            focusSignal: $focusTickAuthors,
                            onTab: { moveFormFocus(from: .authors, backward: $0) },
                            onExit: { exitToSelected(discarding: true) }
                        )
                    }
                    Section("About (people)") {
                        PillEditor(
                            placeholder: "Add a person this is about…", tint: DS.accentSoft, selected: $peopleOptions,
                            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { authorPickOption($0, query: q) } },
                            onAdd: { opt in peopleOptions.append(opt) },
                            onRemove: { opt in peopleOptions.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in createPersonNamed(name) },
                            focusSignal: $focusTickPeople,
                            onTab: { moveFormFocus(from: .people, backward: $0) },
                            onExit: { exitToSelected(discarding: true) }
                        )
                    }
                    Section("Work") {
                        if stagedWorkId != nil, !changingWork {
                            HStack(spacing: 8) {
                                Text(stagedWorkName).font(DS.reading(DS.FontSize.lg)).italic().foregroundStyle(DS.ink)
                                Spacer()
                                DSButton(title: "Change") { changingWork = true }
                                // Web clears the work by clearing the
                                // field; the PUT then sends work: null.
                                DSButton(title: "Clear") {
                                    stagedWorkId = nil; stagedWorkName = ""; changingWork = true
                                }
                            }
                        } else {
                        TypeaheadField(
                            placeholder: "Link a work…", profile: .legacy,
                            load: { q in ((try? await state.client.autocompleteWorks(q)) ?? []).compactMap { w in w._id.map { PickOption(id: $0, name: w.name ?? "") } } },
                            onPick: { opt in changingWork = false; stagedWorkId = opt.id; stagedWorkName = opt.name },
                            onCreate: { name in Task { do { let created = try await state.client.createWork(name: name); await MainActor.run { changingWork = false; stagedWorkId = created._id; stagedWorkName = created.name ?? name } } catch { await MainActor.run { self.error = "Work create failed: \(describe(error))" } } } },
                            focusSignal: $focusTickWork,
                            onTab: { moveFormFocus(from: .work, backward: $0) }
                        )
                        if changingWork, stagedWorkId != nil {
                            DSButton(title: "Keep \"\(stagedWorkName)\"") { changingWork = false }
                        }
                        }
                    }
                    // Current piles/ideas, read-only here (web shows
                    // the tag row in EDIT too); they change in
                    // their own modes from Selected.
                    if !(note.piles ?? []).isEmpty || !(note.ideas ?? []).isEmpty {
                        Section {
                            FlowLayout(spacing: 4) {
                                ForEach(note.piles ?? [], id: \.id) { p in
                                    Tag(kind: .pile, name: p.name ?? "") { cardRoute = .pile(p.id) }
                                }
                                ForEach(note.ideas ?? [], id: \.id) { i in
                                    Tag(kind: .idea, name: i.name ?? "") { cardRoute = .idea(i.id) }
                                }
                            }
                        }
                    }
                    if !fewerFields {
                        Section {
                            editField("URL") {
                                TextField("URL", text: urlBinding)
                                    .dsInput(focused: $focusedField, equals: .url)
                                    .font(DS.mono(13))
                                    .autocorrectionDisabled()
                                    .onTabKey { moveFormFocus(from: .url, backward: $0) }
                            }
                            HStack(spacing: 12) {
                                editField("Page") {
                                    TextField("Page", text: $pageField).dsInput(focused: $focusedField, equals: .page).font(DS.ui(13))
                                        .onTabKey { moveFormFocus(from: .page, backward: $0) }
                                }
                                editField("Year") {
                                    TextField("Year", text: $yearField).dsInput(focused: $focusedField, equals: .year).font(DS.ui(13))
                                        .onTabKey { moveFormFocus(from: .year, backward: $0) }
                                }
                            }
                        }
                    }
                    Section {
                        editActionRow
                    }
                  }
                  .listRowSeparator(.hidden)
                  .listSectionSeparator(.hidden)
                }
                // Edit-ideas mode: every add/remove saves at once
                // (create = create-and-link), so Done keeps them.
                if mode == .editIdeas {
                    Section("Ideas") {
                        PillEditor(
                            placeholder: "Add an idea…", tint: DS.accentSoft, selected: $ideaOptions,
                            load: { q in ((try? await state.client.autocompleteIdeas(q)) ?? []).compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "", subtitle: yearsLabel(i)) } } },
                            onAdd: { opt in suggestedIdeas = []; linkIdeaNow(opt) },
                            onRemove: { opt in unlinkIdeaNow(opt) },
                            onCreateNew: { name in suggestedIdeas = []; createIdeaNow(name) },
                            focusSignal: $focusTickIdeas,
                            // Web IdeasPillList: AI suggestions ride the
                            // dropdown (tagged "AI", created on pick);
                            // the lightbulb sits inside the control.
                            extraSuggestions: suggestedIdeas.map { PickOption(id: "", name: $0, tag: "AI") },
                            controls: AnyView(
                                Button { suggestIdeas() } label: {
                                    Image(systemName: "lightbulb").font(DS.ui(DS.FontSize.xl))
                                }
                                .buttonStyle(DSButtonStyle(size: .labelOnly))
                                .focusable(false)
                                .disabled(suggestBusy)
                                .help("Suggest ideas (Ctrl+S)")
                                .accessibilityLabel("Suggest ideas with AI")
                            ),
                            onExit: { exitToSelected(discarding: false) }
                        )
                        modeDoneRow
                    }
                    .listRowSeparator(.hidden)
                    .listSectionSeparator(.hidden)
                }
                if mode == .editPiles {
                    Section("Piles") {
                        PillEditor(
                            placeholder: "Add a pile…", tint: DS.pileSoft, selected: $pileOptions,
                            load: { q in ((try? await state.client.autocompletePiles(q)) ?? []).compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "", subtitle: yearsLabel(p)) } } },
                            onAdd: { opt in linkPileNow(opt) },
                            onRemove: { opt in unlinkPileNow(opt) },
                            onCreateNew: { name in createPileNow(name) },
                            focusSignal: $focusTickPiles,
                            pileLabels: true,
                            onExit: { exitToSelected(discarding: false) }
                        )
                        modeDoneRow
                    }
                    .listRowSeparator(.hidden)
                    .listSectionSeparator(.hidden)
                }
                // (Read-mode tags live in the reading card now, right-
                // aligned under the text — nothing more to render here.)
                if mode == .editLinks {
                    Section("Linked notes") {
                        if !linked.isEmpty {
                            FlowLayout(spacing: 8) {
                                ForEach(linked, id: \.stableId) { n in
                                    if let id = n._id, let nick = n.nick, !nick.isEmpty {
                                        LinkedNick(nick: nick, action: { cardRoute = .note(id) },
                                                   onRemove: { unlink(n) })
                                    }
                                }
                            }
                        }
                        if mode == .editLinks {
                            HStack {
                                TextField("Link by nick (e.g. n123456)", text: $linkNick)
                                    .focused($linkFocused)
                                    .accessibilityIdentifier(A11yID.noteLinkField)
                                    .onSubmit { linkByNick() }
                                DSButton(title: "Link") { linkByNick() }
                                    .disabled(linkNick.trimmingCharacters(in: .whitespaces).isEmpty)
                            }
                            modeDoneRow
                        }
                    }
                }
                // Linked and related previews under the note, as
                // the same search-result rows used elsewhere
                // (#603). Web renders them under the note in
                // every mode but link editing (which has its own
                // linked section), so native does the same.
                // Empty lists render nothing — no bare headings.
                if mode != .editLinks {
                    if !linked.isEmpty {
                        Section("Linked notes") {
                            previewRows(linked, semantic: false)
                        }
                        .listRowSeparator(.hidden)
                        .listSectionSeparator(.hidden)
                    }
                    if !related.isEmpty {
                        Section("Related notes") {
                            previewRows(related, semantic: true)
                        }
                        .listRowSeparator(.hidden)
                        .listSectionSeparator(.hidden)
                    }
                }
            } else if missing {
                MissingEntityView(type: "note", id: noteId)
            } else if loaded {
                Section {
                    Text(error ?? "Load failed.").font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                    DSButton(title: "Retry") { load() }
                }
                .listRowSeparator(.hidden)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .dsListContentMargin()
        .listSectionSeparator(.hidden)
        .listRowSeparator(.hidden)
        .navigationDestination(item: $cardRoute) { route in
            switch route {
            case .author(let id): AuthorDetailView(authorId: id)
            case .work(let id): WorkDetailView(workId: id)
            case .idea(let id): IdeaDetailView(ideaId: id)
            case .pile(let id): PileDetailView(pileId: id)
            case .note(let id): NoteDetailView(noteId: id)
            }
        }
        .navigationTitle(note.map { notePageTitle(title: $0.title, text: $0.text, nick: $0.nick) } ?? "Note")
        .interactiveDismissDisabled(dirty)
        .confirmationDialog("Discard unsaved changes?", isPresented: $confirmingDismiss) {
            Button("Discard", role: .destructive) { dismiss() }
            Button("Keep editing", role: .cancel) {}
        }
        .toolbar {
            if dirty {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Back") { confirmingDismiss = true }
                }
            }
            #if os(macOS)
            ToolbarItem(placement: .primaryAction) {
                Button {
                    openWindow(value: noteId)
                } label: {
                    Label("Open in New Window", systemImage: "macwindow.badge.plus")
                }
                .help("Open this note in its own window")
            }
            #endif
        }
        // Note scopes (U4 router): one scope per mode (Kit
        // NoteMode.keyboardScope), only one registration at a
        // time, so modes' keys cannot collide. Pill editors
        // report their own typing.
        .keyboardTextInput(focusedField != nil || macEditingField != nil || linkFocused)
        .keyboardShortcuts(
            mode.keyboardScope ?? .noteSelected,
            isActive: note != nil && mode.keyboardScope != nil,
            actions: noteKeyboardActions
        )
        #if os(iOS)
        .fullScreenCover(isPresented: $showFullscreenImage) { fullscreenImageView }
        .photosPicker(isPresented: $showUploader, selection: $photoItems, matching: .images)
        .onChange(of: photoItems) { uploadPhotos() }
        #else
        .sheet(isPresented: $showFullscreenImage) { fullscreenImageView }
        .fileImporter(isPresented: $showUploader, allowedContentTypes: [.image],
                      allowsMultipleSelection: true) { result in
            handleFileImport(result)
        }
        #endif
        .sheet(isPresented: $showReader) { readerView }
        .sheet(isPresented: Binding(
            get: { focusEditIndex != nil },
            set: { if !$0 { focusEditIndex = nil } }
        )) { focusEditView }
        .confirmationDialog("Delete this image?", isPresented: Binding(
            get: { confirmingImageIndex != nil },
            set: { if !$0 { confirmingImageIndex = nil } }
        )) {
            Button("Delete", role: .destructive) {
                if let idx = confirmingImageIndex { deleteImage(idx) }
                confirmingImageIndex = nil
            }
            Button("Cancel", role: .cancel) { confirmingImageIndex = nil }
        }
        .onChange(of: mode) { newMode in
            // Per-mode autofocus (web: Title / pill input / link
            // input), after the new fields mount.
            DispatchQueue.main.async {
                switch newMode {
                case .edit: focusedField = .title
                case .editIdeas: focusTickIdeas += 1
                case .editPiles: focusTickPiles += 1
                case .editLinks: linkFocused = true
                case .view, .selected:
                    focusedField = nil
                    macEditingField = nil
                    linkFocused = false
                }
            }
        }
        // Pull-to-refresh (#449); never over unsaved edits.
        .refreshable { if !dirty && !mode.isEditing { load() } }
        .task { load() }
        // Silent 45s poll (#543/#544): this is an editing
        // surface, so the gate is the strictest of the set —
        // any edit mode, unsaved edits, a focused field (Mac
        // NSTextView editing included), an in-flight upload/
        // OCR/title/suggest mutation, an open confirmation or
        // picker/reader/lightbox, or an active text selection
        // all skip the cycle, and silentLoad re-checks before
        // publishing so drafts are never reseeded mid-edit.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        isEditing: mode.isEditing || dirty
                            || focusedField != nil || macEditingField != nil
                            || uploading || fetchingOcr || fetchingTitle
                            || suggestBusy,
                        isConfirming: confirming || confirmingDismiss
                            || confirmingImageIndex != nil,
                        isPicking: showUploader || showFullscreenImage
                            || showReader || lightboxIndex != nil
                            || focusEditIndex != nil,
                        hasTextSelection: hasActiveTextSelection(),
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
    }

    /// Enter an edit mode from Selected: seed the staged drafts
    /// from the saved note first (web seeds pending* on mount;
    /// native re-seeds per entry, which is also what makes
    /// Cancel discard — the reading card only ever shows the
    /// saved note, never pending values).
    private func enterMode(_ newMode: NoteMode) {
        if !mode.isEditing { seedDrafts() }
        mode = newMode
    }

    /// Esc / Done / Cancel back to Selected. Discarding (Edit)
    /// re-seeds drafts from the saved note; the immediate modes
    /// keep everything they did, as web.
    private func exitToSelected(discarding: Bool) {
        if discarding { seedDrafts() }
        suggestedIdeas = []
        mode = .selected
    }

    /// Layered Esc (web order): lightbox → focus-edit → reader
    /// → mode exit. Pill dropdowns consume their own first Esc
    /// (autocomplete scope / field-local) before this runs.
    private func handleEscape() {
        if showFullscreenImage { showFullscreenImage = false; return }
        if focusEditIndex != nil { focusEditIndex = nil; return }
        if showReader { showReader = false; return }
        switch mode {
        case .edit: exitToSelected(discarding: true)
        case .editIdeas, .editPiles, .editLinks: exitToSelected(discarding: false)
        case .view, .selected: break
        }
    }

    private func seedDrafts() {
        guard let note else { return }
        title = note.title ?? ""; titleOrigin = .saved
        text = note.text ?? ""; take = note.take ?? ""
        urlField = note.url ?? ""; yearField = note.year.map(String.init) ?? ""; pageField = note.page ?? ""
        serverText = note.text ?? ""
        changingWork = false
        syncOptions(from: note)
    }

    /// Web note shortcuts as router actions (Kit table ids), one
    /// set per mode.
    private var noteKeyboardActions: [String: () -> Void] {
        var actions: [String: () -> Void] = [:]
        // Image stepping claims its keys whenever the note has
        // images (web moveFocusedImage): from closed, forward
        // opens the first image and back the last — the reader
        // while reading, focus-edit while editing. While the
        // reader sheet is up it steps itself.
        let toggleReader: () -> Void = {
            if showReader { showReader = false }
            else if !imageDatas.isEmpty { lightboxIndex = lightboxIndex ?? 0; showReader = true }
        }
        let stepImage: (Int) -> Void = { delta in
            guard !imageDatas.isEmpty, !showReader else { return }
            if mode.isEditing {
                if let idx = focusEditIndex {
                    focusEditIndex = min(max(0, idx + delta), imageDatas.count - 1)
                } else if let idx = lightboxIndex {
                    lightboxIndex = min(max(0, idx + delta), imageDatas.count - 1)
                } else {
                    focusEditIndex = delta > 0 ? 0 : imageDatas.count - 1
                }
            } else if let idx = lightboxIndex {
                lightboxIndex = min(max(0, idx + delta), imageDatas.count - 1)
            } else {
                lightboxIndex = delta > 0 ? 0 : imageDatas.count - 1
                showReader = true
            }
        }
        let prev = { stepImage(-1) }
        let next = { stepImage(1) }
        switch mode {
        case .edit:
            actions = [
                ShortcutID.noteEditSave: { save() },
                ShortcutID.noteEditExit: { handleEscape() },
                ShortcutID.noteEditFormat: { formatText() },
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
            actions = [
                ShortcutID.noteIdeasSave: { save() },
                ShortcutID.noteIdeasExit: { handleEscape() },
                ShortcutID.noteIdeasSuggest: { suggestIdeas() },
                ShortcutID.noteIdeasReader: toggleReader,
                ShortcutID.noteIdeasPrevImage: prev,
                ShortcutID.noteIdeasNextImage: next,
                ShortcutID.noteIdeasPrevImageKey: prev,
                ShortcutID.noteIdeasNextImageKey: next,
            ]
        case .editPiles:
            actions = [
                ShortcutID.notePilesModeSave: { save() },
                ShortcutID.notePilesModeExit: { handleEscape() },
                ShortcutID.notePilesModeReader: toggleReader,
                ShortcutID.notePilesModePrevImage: prev,
                ShortcutID.notePilesModeNextImage: next,
                ShortcutID.notePilesModePrevImageKey: prev,
                ShortcutID.notePilesModeNextImageKey: next,
            ]
        case .editLinks:
            actions = [
                ShortcutID.noteLinksModeSave: { save() },
                ShortcutID.noteLinksModeExit: { handleEscape() },
                ShortcutID.noteLinksModeReader: toggleReader,
                ShortcutID.noteLinksModePrevImage: prev,
                ShortcutID.noteLinksModeNextImage: next,
                ShortcutID.noteLinksModePrevImageKey: prev,
                ShortcutID.noteLinksModeNextImageKey: next,
            ]
        case .view, .selected:
            actions = [
                ShortcutID.noteSelectedEdit: { enterMode(.edit) },
                ShortcutID.noteSelectedEditIdeas: { enterMode(.editIdeas) },
                ShortcutID.noteSelectedEditPiles: { enterMode(.editPiles) },
                // Jump to the first assigned pile (Ctrl+P); plain
                // p edits the assignment (#455/#458 ruling).
                ShortcutID.noteSelectedJumpPile: {
                    if let pile = note?.piles?.first { cardRoute = .pile(pile.id) }
                },
                ShortcutID.noteSelectedLinks: { enterMode(.editLinks) },
                ShortcutID.noteSelectedLinksAlias: { enterMode(.editLinks) },
                ShortcutID.noteSelectedStar: { toggleStar() },
                ShortcutID.noteSelectedDelete: { confirming = true },
                ShortcutID.noteSelectedCopyNick: { copyNick() },
                // No `z` here: web zoom acts only while the
                // reader is open, and the reader owns that key.
                ShortcutID.noteSelectedReader: toggleReader,
                ShortcutID.noteSelectedPrevImage: prev,
                ShortcutID.noteSelectedNextImage: next,
                ShortcutID.noteSelectedPrevImageKey: prev,
                ShortcutID.noteSelectedNextImageKey: next,
            ]
        }
        if showReader {
            // The reader sheet registers its own stepping keys.
            // A host action that merely no-ops while the reader is
            // up would still claim the chord and starve it, so the
            // host stops offering image-step keys until it closes.
            for id in [
                ShortcutID.noteEditPrevImage, ShortcutID.noteEditNextImage,
                ShortcutID.noteEditPrevImageKey, ShortcutID.noteEditNextImageKey,
                ShortcutID.noteIdeasPrevImage, ShortcutID.noteIdeasNextImage,
                ShortcutID.noteIdeasPrevImageKey, ShortcutID.noteIdeasNextImageKey,
                ShortcutID.notePilesModePrevImage, ShortcutID.notePilesModeNextImage,
                ShortcutID.notePilesModePrevImageKey, ShortcutID.notePilesModeNextImageKey,
                ShortcutID.noteLinksModePrevImage, ShortcutID.noteLinksModeNextImage,
                ShortcutID.noteLinksModePrevImageKey, ShortcutID.noteLinksModeNextImageKey,
                ShortcutID.noteSelectedPrevImage, ShortcutID.noteSelectedNextImage,
                ShortcutID.noteSelectedPrevImageKey, ShortcutID.noteSelectedNextImageKey,
            ] {
                actions.removeValue(forKey: id)
            }
        }
        return actions
    }

    /// Inline lightbox under whichever image strip opened it.
    @ViewBuilder
    private var lightboxView: some View {
        if let idx = lightboxIndex, imageDatas.indices.contains(idx) {
            VStack(spacing: 6) {
                NoteImageView(data: imageDatas[idx], contentMode: .fit)
                    .frame(maxHeight: 420)
                    .onTapGesture { showFullscreenImage = true }
                    .help("View fullscreen")
                HStack(spacing: 6) {
                    DSButton(title: "‹ Prev", disabledOpacity: 0.35) { lightboxIndex = max(0, idx - 1) }.disabled(idx == 0)
                    Text("\(idx + 1) / \(imageDatas.count)").font(DS.ui(11)).foregroundStyle(DS.muted)
                    DSButton(title: "Next ›", disabledOpacity: 0.35) { lightboxIndex = min(imageDatas.count - 1, idx + 1) }.disabled(idx >= imageDatas.count - 1)
                    DSButton(title: "Close") { lightboxIndex = nil }
                }
            }
        }
    }

    /// Image-beside-text reader (web Ctrl+I): the shared
    /// reader — image left, text 320–420 right, click image
    /// for the lightbox (NotesView.swift).
    @ViewBuilder
    private var readerView: some View {
        if let note {
            NoteImageReaderView(note: note, initialIndex: lightboxIndex ?? 0)
        }
    }

    /// Fullscreen lightbox for the edit form's inline preview:
    /// the shared 88%-backdrop lightbox with flanking nav.
    @ViewBuilder
    private var fullscreenImageView: some View {
        NoteLightboxView(
            imageDatas: imageDatas,
            index: Binding(
                get: { lightboxIndex ?? 0 },
                set: { lightboxIndex = $0 }),
            onClose: { showFullscreenImage = false })
    }

    /// A tap on an image: focus-edit while editing (web
    /// handleFocusImage), the beside-text reader while reading.
    private func handleImageTap(_ idx: Int) {
        if mode.isEditing {
            focusEditIndex = idx
        } else {
            lightboxIndex = idx
            showReader = true
        }
    }

    /// Edit-mode image row (web: thumbs under Title): tap opens
    /// focus-edit, Delete asks first, the upload tile (Ctrl+U)
    /// shows "Uploading n/total", and dropped images upload.
    @ViewBuilder
    private var editImageStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(Array(imageDatas.enumerated()), id: \.offset) { idx, data in
                    VStack(spacing: 2) {
                        NoteImageView(data: data, contentMode: .fit)
                            .frame(width: 80, height: 120)
                            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.panel))
                            .onTapGesture { handleImageTap(idx) }
                        DSButton(title: "Delete") { confirmingImageIndex = idx }
                    }
                }
                Button { showUploader = true } label: {
                    Text(uploading ? uploadingLabel(done: uploadDone, total: uploadTotal) : "Add photos")
                        .font(DS.ui(12, weight: .medium))
                        .foregroundStyle(DS.muted)
                        .frame(width: 120, height: 80)
                        .overlay(RoundedRectangle(cornerRadius: DS.Radius.panel).stroke(DS.hairline, lineWidth: 1))
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
                .disabled(uploading)
                .help("Upload images (Ctrl+U)")
                if uploading { ProgressView() }
            }
        }
        .onDrop(of: [.image], isTargeted: nil) { providers in
            loadDroppedImages(providers)
            return !providers.isEmpty
        }
        lightboxView
    }

    /// The Edit form's visible way out (web action bar): Upload
    /// left; Save, Show all/fewer fields, Cancel right.
    private var editActionRow: some View {
        HStack(spacing: 8) {
            DSButton(title: uploading ? uploadingLabel(done: uploadDone, total: uploadTotal) : "Upload images") {
                showUploader = true
            }
            .disabled(uploading)
            .help("Upload images (Ctrl+U)")
            Spacer()
            DSButton(title: "Save") { save() }
                .help("Save (Ctrl+A)")
            DSButton(title: fewerFields ? "Show all fields" : "Show fewer fields") {
                fewerFields.toggle()
            }
            .help(fewerFields ? "Show all fields (Ctrl+M)" : "Show fewer fields (Ctrl+M)")
            DSButton(title: "Cancel") { exitToSelected(discarding: true) }
                .help("Cancel (Esc)")
        }
    }

    /// Visible Done for the immediate modes (web renderModeDone:
    /// the way out without Esc, which iPad keyboards lack).
    private var modeDoneRow: some View {
        HStack {
            Spacer()
            DSButton(title: "Done") { exitToSelected(discarding: false) }
                .help("Done (Esc)")
        }
    }

    /// Focus-edit (web): the focused image beside Text/Take
    /// editors over the page. Same draft bindings as the form,
    /// so Esc keeps edits staged; Save (Ctrl+A) saves the note.
    @ViewBuilder
    private var focusEditView: some View {
        if let idx = focusEditIndex, imageDatas.indices.contains(idx) {
            VStack(spacing: 10) {
                HStack(spacing: 6) {
                    DSButton(title: "‹ Prev", disabledOpacity: 0.35) {
                        focusEditIndex = max(0, idx - 1)
                    }.disabled(idx == 0)
                    NoteImageView(data: imageDatas[idx], contentMode: .fit)
                        .frame(maxHeight: 320)
                    DSButton(title: "Next ›", disabledOpacity: 0.35) {
                        focusEditIndex = min(imageDatas.count - 1, idx + 1)
                    }.disabled(idx >= imageDatas.count - 1)
                }
                editField("Text", actions: {
                    HStack(spacing: 10) {
                        ClickableLabel(title: fetchingOcr ? "Fetching" : "OCR", shortcut: "Ctrl+R") { runOCR() }
                        ClickableLabel(title: "Format", shortcut: "Ctrl+F") { formatText() }
                    }
                }) {
                    multilineField(placeholder: "Text", text: $text, field: .text, size: 15)
                }
                editField("Take") {
                    multilineField(placeholder: "Take", text: $take, field: .take, size: 14, takeStyle: true)
                }
                if let toast { Text(toast).font(DS.ui(12)).foregroundStyle(DS.muted) }
                HStack(spacing: 8) {
                    Spacer()
                    DSButton(title: "Save") { save() }
                        .help("Save (Ctrl+A)")
                    DSButton(title: "Close") { focusEditIndex = nil }
                        .help("Close (Esc)")
                }
            }
            .padding(16)
            // Ctrl+A/F/R and image keys keep working in the sheet
            // (the current mode's scope, same actions as the form
            // underneath).
            .keyboardTextInput(focusedField != nil || macEditingField != nil)
            .keyboardShortcuts(mode.keyboardScope ?? .noteEdit, isActive: true, actions: noteKeyboardActions)
        }
    }

    /// Tab out of a multiline field, along the FormFocus chain
    /// (compact edit's unmounted fields are skipped by the chain).
    private func advanceFromMultiline(_ field: EditField, backward: Bool) {
        let formField: FormField
        switch field {
        case .title: formField = .title
        case .text: formField = .text
        case .take: formField = .take
        case .url: formField = .url
        case .year: formField = .year
        case .page: formField = .page
        }
        moveFormFocus(from: formField, backward: backward)
    }

    /// One preview list (linked or related): the search-result
    /// row (NoteResultRow: type-icon, snippet, tag pills, star)
    /// used by search, Find, and Find-in-List — fields come from
    /// the shared Kit NoteResultText plan. Related rows carry
    /// the semantic "~" badge; linked rows don't (#603).
    @ViewBuilder
    private func previewRows(_ rows: [Note], semantic: Bool) -> some View {
        ForEach(rows, id: \.stableId) { n in
            if let id = n._id {
                Button { cardRoute = .note(id) } label: {
                    NoteResultRow(note: n, semantic: semantic)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .dsHandCursor()
                .listRowInsets(.standardRow)
            }
        }
    }

    /// Fetch related after linked, so the dedupe knows every
    /// linked id (web order). Silent on failure: the note is
    /// unaffected and the section simply stays empty.
    private func loadRelated(excluding linkedIds: Set<String>) async {
        guard let candidates = try? await state.client.relatedNotes(noteId: noteId) else { return }
        let picked = pickRelatedNotes(candidates: candidates,
                                      excludeIds: linkedIds.union([noteId]))
        await MainActor.run { related = picked }
    }

    /// The shared citation line (authors, italic work, year/URL
    /// combo, page), under the web visibility rule.
    @ViewBuilder
    private func citationLine(note: Note) -> some View {
        if Citation.isVisible(note: note, hideCitation: false) {
            // Card routes keep citation taps inside this window's
            // own stack (standalone Note windows included).
            Citation(note: note,
                     onOpenAuthor: { cardRoute = .author($0) },
                     onOpenWork: { cardRoute = .work($0) })
        }
    }

    /// The reading card (extracted so the List body type-checks).
    private func readingCard(note: Note) -> some View {
    HStack(alignment: .top, spacing: 12) {
        // Web full-note order: Title → Images → Text → Take →
        // Citation → tags (the note's own page never clamps).
        VStack(alignment: .leading, spacing: 10) {
            // The note page shows the real title only — no fake
            // titles from the text here.
            if let realTitle = note.title?.trimmingCharacters(in: .whitespacesAndNewlines), !realTitle.isEmpty {
                Text(realTitle)
                    .font(DS.noteTitle())
                    .tracking(-0.075)
                    .dsLineHeight(DS.LineHeight.title, fontSize: DS.FontSize.noteTitle)
                    .foregroundStyle(DS.ink)
                    .textSelection(.enabled)
            }
            if !imageDatas.isEmpty {
                // Web image row: 80×120 frames, contained — a
                // tap opens the image beside the text (reader).
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(Array(imageDatas.enumerated()), id: \.offset) { idx, data in
                            NoteImageView(data: data, contentMode: .fit)
                                .frame(width: 80, height: 120)
                                .background(DS.background)
                                .clipShape(RoundedRectangle(cornerRadius: DS.Radius.panel))
                                .onTapGesture { handleImageTap(idx) }
                                .help(mode.isEditing ? "Edit beside image" : "Image beside text (Ctrl+I)")
                        }
                    }
                }
            }
            if let t = note.text, !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                // The note's own page: its links are live (web
                // auto-selects the note, tabbableLinks: selected).
                NoteText(text: t, linksFocusable: true)
            }
            if let k = note.take, !k.isEmpty {
                HStack(alignment: .top, spacing: 0) {
                    Rectangle().fill(DS.hairline).frame(width: DS.Space.takeRuleWidth)
                    // Take is markdown too (web .note-take.markdown),
                    // in the quiet italic style.
                    NoteText(text: k, size: DS.FontSize.take, linksFocusable: true, color: DS.muted)
                        .italic()
                        .dsLineHeight(DS.LineHeight.take, fontSize: DS.FontSize.take)
                        .padding(.leading, DS.Space.takeInset)
                }
            }
            // Year, URL and page ride in the citation's
            // YearUrlCombo (web form) — no separate lines,
            // and the citation follows the take (web order).
            citationLine(note: note)
            // Piles/ideas/people tags plus linked-note nicks at
            // the text's own left edge, like list cards and the
            // web (square kind tags, mono plain links). The
            // active mode's editor below owns its kind.
            if !(note.pdfAnchors ?? []).isEmpty
                || !(note.piles ?? []).isEmpty || !(note.ideas ?? []).isEmpty
                || !(note.people ?? []).isEmpty
                || (mode != .editLinks && !linked.isEmpty) {
                    FlowLayout(spacing: 4) {
                        PdfNoteChip(anchors: note.pdfAnchors ?? [])
                        if mode != .editPiles {
                            ForEach(note.piles ?? [], id: \.id) { p in
                                Tag(kind: .pile, name: p.name ?? "") { cardRoute = .pile(p.id) }
                            }
                        }
                        if mode != .editIdeas {
                            ForEach(note.ideas ?? [], id: \.id) { i in
                                Tag(kind: .idea, name: i.name ?? "") { cardRoute = .idea(i.id) }
                            }
                        }
                        ForEach(note.people ?? [], id: \.id) { a in
                            Tag(kind: .person, name: a.name ?? "") { cardRoute = .author(a.id) }
                        }
                        if mode != .editLinks {
                            ForEach(linked, id: \.stableId) { n in
                                if let id = n._id, let nick = n.nick, !nick.isEmpty {
                                    LinkedNick(nick: nick, action: { cardRoute = .note(id) })
                                }
                            }
                        }
                    }
            }
        }
        .padding(.vertical, 2)
        // Same web measure as the lists, inside the row insets:
        // text never stretches across a wide detail pane.
        .frame(maxWidth: DS.detailContentMaxWidth - DS.Space.contentMargin * 2, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    }

    /// Multiline fields: on macOS a real NSTextView, because SwiftUI's
    /// vertical TextField swallows Tab before .onKeyPress can move
    /// focus (Tab past Text never left the field). The text view
    /// forwards Tab/Shift-Tab to the form's tab chain. iOS keeps the
    /// SwiftUI field.
    @ViewBuilder
    private func multilineField(placeholder: String, text: Binding<String>, field: EditField, size: CGFloat, takeStyle: Bool = false) -> some View {
        #if os(macOS)
        MacMultilineField(
            text: text,
            font: NSFont(name: "Iowan Old Style", size: size) ?? NSFont(name: "Georgia", size: size) ?? .systemFont(ofSize: size),
            takeStyle: takeStyle,
            isFocused: focusedField == field,
            onEditingChange: { editing in
                if editing {
                    macEditingField = field
                    focusedField = field
                } else if macEditingField == field {
                    macEditingField = nil
                }
            },
            onTab: { backward in advanceFromMultiline(field, backward: backward) },
            onToggleQuickBar: { state.quickBarOpen.toggle() }
        )
        .dsInput(isFocused: focusedField == field || macEditingField == field)
        .accessibilityIdentifier(field == .take ? A11yID.noteTakeField : A11yID.noteTextField)
        #else
        TextField(placeholder, text: text, axis: .vertical)
            .dsInput(focused: $focusedField, equals: field)
            .accessibilityIdentifier(field == .take ? A11yID.noteTakeField : A11yID.noteTextField)
            .font(DS.reading(size))
            // Take edits in the quiet italic style it reads in
            // (web .note-take.edit).
            .italic(takeStyle)
            .foregroundStyle(takeStyle ? DS.muted : DS.ink)
            // iPad hardware-keyboard Tab in multiline fields (U4:
            // wired through the same FormFocus chain as Mac).
            .onTabKey { advanceFromMultiline(field, backward: $0) }
        #endif
    }

    private func copyNick() {
        guard let nick = note?.nick else { return }
        copyToPasteboard(nick)
    }

    /// The row long-press menu's copy actions, on the page too
    /// so neither is long-press-only.
    private func copyText(_ note: Note) {
        for candidate in [note.text, note.take, note.title] {
            if let candidate,
               !candidate.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                copyToPasteboard(candidate)
                return
            }
        }
    }

    private func copyLink() {
        guard let web = state.webURL(path: "note/\(noteId)") else { return }
        copyToPasteboard(web.absoluteString)
    }

    /// Copy PNG (#593): the same quote card as web — text,
    /// author, work, nothing else — on the pasteboard as an image.
    private func copyPng(_ note: Note) {
        // Failure feedback (#616): never silent — a note with
        // no readable text (or a render failure) says so.
        toast = NotePngCopy.copy(note: note)
            ? "Copied PNG"
            : "Could not copy PNG: the note has no readable text."
    }

    private func copyToPasteboard(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }

    private func editField<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        editField(label, actions: { EmptyView() }, content: content)
    }

    /// Web edit-form label row: small caps left, quiet label buttons
    /// (SUGGEST, OCR, FORMAT) on the right of the same line.
    private func editField<Content: View, Actions: View>(
        _ label: String,
        @ViewBuilder actions: () -> Actions,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                DSLabel(text: label)
                Spacer()
                actions()
            }
            content()
        }
    }

    /// One action bar for the note, same place in every mode:
    /// nick and star always; Selected adds the mode entries
    /// (Piles/Ideas/Links/Edit, web action bar) and Delete; Edit
    /// adds Save/Cancel; the immediate modes add Done.
    private func noteActionBar(note: Note) -> some View {
        HStack(spacing: 6) {
            Spacer()
            if let nick = note.nick { CopyNickButton(nick: nick) }
            StarButton(starred: starred, variant: .action, shortcut: "Ctrl+S") { toggleStar() }
            switch mode {
            case .edit:
                DSIconButton(systemImage: "checkmark", label: "Save", shortcut: "Ctrl+A") { save() }
                DSIconButton(systemImage: "xmark", label: "Cancel", shortcut: "Esc") { exitToSelected(discarding: true) }
            case .editIdeas, .editPiles, .editLinks:
                DSIconButton(systemImage: "checkmark", label: "Done", shortcut: "Esc") { exitToSelected(discarding: false) }
            case .view, .selected:
                DSIconButton(systemImage: "doc.on.doc", label: "Copy text") { copyText(note) }
                DSIconButton(systemImage: "link", label: "Copy link") { copyLink() }
                DSIconButton(systemImage: "photo", label: "Copy PNG") { copyPng(note) }
                DSIconButton(systemImage: "tray.full", label: "Piles", shortcut: "p") { enterMode(.editPiles) }
                DSIconButton(systemImage: "tag", label: "Ideas", shortcut: "Ctrl+T") { enterMode(.editIdeas) }
                DSIconButton(systemImage: "link", label: "Links", shortcut: "Ctrl+L") { enterMode(.editLinks) }
                DSIconButton(systemImage: "pencil", label: "Edit", shortcut: "Ctrl+E") { enterMode(.edit) }
            }
            DSIconButton(systemImage: "trash", label: "Delete") { confirming = true }
            if let web = state.webURL(path: "note/\(noteId)") {
                Link(destination: web) {
                    Image(systemName: "arrow.up.forward.square")
                        .font(DS.ui(15, weight: .medium))
                }
                .buttonStyle(DSButtonStyle(size: .icon))
                .help("Open in web")
                .accessibilityLabel("Open in web")
            }
        }
        .confirmationDialog("Delete note?", isPresented: $confirming) {
            Button("Delete", role: .destructive) { remove() }
        }
    }

    private func formatText() {
        // Web Format, exactly (Kit): newlines to spaces, one
        // double-space pass, no trim.
        text = formatNoteText(text)
    }

    private var starred: Bool {
        state.pins.contains { $0.type == "note" && $0.id == noteId }
    }

    private func load() {
        Task {
            do {
                let rows = try await state.client.note(id: noteId)
                await MainActor.run {
                    if let first = rows.first { state.entities.upsert(first) }
                    note = rows.first; loaded = true; missing = rows.first == nil
                    syncOptions(from: rows.first)
                    if rows.first != nil {
                        // Every entry path seeds drafts the same
                        // way and keeps the compact/full choice
                        // (editFirst included).
                        seedDrafts()
                        mode = noteStartMode(editFirst: editFirst, startMode: startMode)
                    }
                }
                // Best-effort and silent (plan §2.6/U14): a failed
                // opened-count never surfaces anywhere.
                await state.recordOpened(noteId: noteId)
                var linkedIds = Set<String>()
                do {
                    let links = try await state.client.linkedNotes(noteId: noteId)
                    linkedIds = Set(links.compactMap(\._id))
                    await MainActor.run { linked = links }
                }
                catch { await MainActor.run { self.error = "Linked notes failed: \(describe(error))" } }
                await loadRelated(excluding: linkedIds)
                loadImages()
            } catch {
                await MainActor.run {
                    self.error = "Load failed: \(describe(error))"; loaded = true
                    missing = isNotFoundError(error)
                }
            }
        }
    }

    /// One silent cycle (#543/#544): mirror load() without its
    /// side effects — no opened-count bump, no mode reset, no
    /// error surface. The note publishes on signature change
    /// only, with the editing guards re-checked after the
    /// fetch, because seedDrafts() would destroy typed text.
    /// A note deleted elsewhere flips to Missing like load().
    /// Linked notes publish on their own signature; related
    /// previews recompute only when the linked set moved.
    private func silentLoad() async {
        guard loaded, !missing, let current = note,
              let rows = try? await state.client.note(id: noteId)
        else { return }
        guard !mode.isEditing, !dirty,
              focusedField == nil, macEditingField == nil
        else { return }
        guard let fresh = rows.first else {
            state.entities.remove(noteId: noteId)
            note = nil
            missing = true
            return
        }
        let noteChanged = silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh))
        if noteChanged {
            let oldImages = current.images ?? []
            state.entities.upsert(fresh)
            note = fresh
            seedDrafts()
            if (fresh.images ?? []) != oldImages {
                loadImages(silent: true)
            }
        }
        if let links = try? await state.client.linkedNotes(noteId: noteId),
           silentShouldPublish(old: silentContentSignature(linked),
                               new: silentContentSignature(links)) {
            linked = links
            await loadRelated(excluding: Set(links.compactMap(\._id)))
        }
    }

    private func save() {
        // The one staged PUT (web handleAccept): scalars +
        // authors + people + work in a single request, work:null
        // clearing and explicit nulls for cleared url/page/year
        // (Kit NotePutBody; server applies present keys only).
        // Ideas/piles are not here — they saved immediately in
        // their own modes. Failure stays in the mode to retry.
        let body = NotePutBody(
            title: title, text: text, take: take,
            urlField: urlField, yearField: yearField, pageField: pageField,
            workId: stagedWorkId,
            authorIds: authorOptions.map(\.id), peopleIds: peopleOptions.map(\.id))
        Task {
            do {
                let updated = try await state.client.updateNote(id: noteId, body: body)
                await MainActor.run {
                    // Lists render the store copy (U14): this save
                    // is visible everywhere without a refetch.
                    state.entities.upsert(updated)
                    state.invalidateLibraryData()
                    note = updated
                    focusEditIndex = nil
                    seedDrafts()
                    mode = .selected
                }
            } catch {
                await MainActor.run { self.error = "Save failed — still editing: \(describe(error))" }
            }
        }
    }

    private func remove() {
        Task {
            do {
                try await state.client.deleteNote(id: noteId)
                await MainActor.run {
                    state.entities.remove(noteId: noteId)
                    state.invalidateLibraryData()
                    dismiss()
                }
            }
            catch { await MainActor.run { self.error = "Delete failed: \(describe(error))" } }
        }
    }

    private func loadImages(silent: Bool = false) {
        // Fetch images concurrently; preserving index order matters
        // (lightbox and delete address images by position).
        Task {
            guard let count = note?.images?.count, count > 0 else { return }
            do {
                let datas = try await withThrowingTaskGroup(of: (Int, Data).self) { group in
                    for i in 1...count {
                        group.addTask { (i, try await state.client.noteImageData(noteId: noteId, index: i)) }
                    }
                    var collected: [(Int, Data)] = []
                    for try await pair in group { collected.append(pair) }
                    return collected.sorted { $0.0 < $1.0 }.map(\.1)
                }
                await MainActor.run { imageDatas = datas }
            } catch {
                // Silent cycles never surface errors (contract).
                if !silent {
                    await MainActor.run { self.error = "Images failed: \(describe(error))" }
                }
            }
        }
    }

    private func uploadPhotos() {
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
        uploadImageFiles(files)
    }
    #endif

    private func loadDroppedImages(_ providers: [NSItemProvider]) {
        guard mode == .edit, !uploading else { return }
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
            uploadImageFiles(files)
        }
    }

    /// Sequential uploads (web ImageUploader): the label counts
    /// "Uploading n/total". The server auto-OCRs each image into
    /// the note text; each response's text merges under the
    /// guard (clean editor only), so a later Save can't write
    /// stale text back over it and typed text survives.
    private func uploadImageFiles(_ files: [(data: Data, name: String)]) {
        guard !files.isEmpty, !uploading else { return }
        uploading = true
        uploadTotal = files.count
        uploadDone = 0
        Task {
            do {
                for file in files {
                    let newText = try await state.client.uploadNoteImageText(
                        noteId: noteId, data: file.data, filename: file.name)
                    await MainActor.run {
                        uploadDone += 1
                        if let adopted = ocrAdoptedText(
                            draft: text, lastServer: serverText, newServer: newText) {
                            text = adopted
                        }
                        if let newText { serverText = newText }
                    }
                }
                refreshAfterImageChange()
            } catch {
                await MainActor.run { self.error = "Photo upload failed: \(describe(error))" }
                refreshAfterImageChange()
            }
            await MainActor.run { uploading = false; uploadDone = 0; uploadTotal = 0 }
        }
    }

    /// After images change on the server, refetch the note for
    /// its image list — adopting text only through the guard
    /// and never reseeding staged drafts mid-edit.
    private func refreshAfterImageChange() {
        Task {
            do {
                let rows = try await state.client.note(id: noteId)
                await MainActor.run {
                    guard let fresh = rows.first else { return }
                    if let adopted = ocrAdoptedText(
                        draft: text, lastServer: serverText, newServer: fresh.text) {
                        text = adopted
                    }
                    serverText = fresh.text ?? serverText
                    note = fresh
                    if !mode.isEditing { seedDrafts() }
                }
                loadImages()
            } catch { await MainActor.run { self.error = "Reload failed: \(describe(error))" } }
        }
    }

    private func deleteImage(_ idx: Int) {
        guard let images = note?.images, images.indices.contains(idx) else { return }
        let filename = images[idx]
        // The open image views reset (web clears largeImage).
        if lightboxIndex == idx { lightboxIndex = nil }
        if focusEditIndex == idx { focusEditIndex = nil }
        Task {
            do {
                try await state.client.deleteNoteImage(noteId: noteId, filename: filename)
                refreshAfterImageChange()
            } catch { await MainActor.run { self.error = "Image delete failed: \(describe(error))" } }
        }
    }

    private func runOCR() {
        guard !fetchingOcr else { return }
        fetchingOcr = true
        Task {
            do {
                let result = try await state.client.ocrText(noteId: noteId)
                await MainActor.run {
                    // Images with no text leave the draft alone.
                    if result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        toast = "No text found in the images"
                    } else {
                        text = result
                    }
                }
            } catch { await MainActor.run { self.error = "OCR failed: \(describe(error))" } }
            await MainActor.run { fetchingOcr = false }
        }
    }

    private func suggestTitle() {
        guard !fetchingTitle else { return }
        fetchingTitle = true
        Task {
            do {
                let s = try await state.client.suggestTitle(noteId: noteId)
                await MainActor.run {
                    // The suggestion overwrites the title and
                    // carries the AI tag until typed over.
                    if let suggested = s.suggested_title {
                        title = suggested
                        titleOrigin = .suggestion
                    }
                }
            } catch { await MainActor.run { self.error = "Title suggestion failed: \(describe(error))" } }
            await MainActor.run { fetchingTitle = false }
        }
    }

    private func suggestIdeas() {
        suggestBusy = true
        Task {
            do {
                let s = try await state.client.suggestIdeas(noteId: noteId)
                await MainActor.run {
                    suggestedIdeas = (s.suggested_ideas ?? []).filter { name in !ideaOptions.contains { $0.name.lowercased() == name.lowercased() } }
                }
            } catch { await MainActor.run { self.error = "Idea suggestions failed: \(describe(error))" } }
            await MainActor.run { suggestBusy = false }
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
                    await MainActor.run { self.error = "Could not resolve this note's nick." }
                    return
                }
                _ = try await state.client.linkNotes(leftNick: ownKey, rightNick: nick)
                await MainActor.run { linkNick = "" }
                reloadLinked()
            } catch {
                await MainActor.run { self.error = "Link failed — check the nick." }
            }
        }
    }

    private func unlink(_ n: Note) {
        guard let other = n._id else { return }
        Task {
            do { try await state.client.unlinkNotes(a: noteId, b: other); reloadLinked() }
            catch { await MainActor.run { self.error = "Unlink failed: \(describe(error))" } }
        }
    }

    // MARK: Immediate idea/pile actions (their own modes)

    /// One immediate mutation + adopt the returned note. The
    /// chip arrays resync from the server note, so a failure
    /// leaves the chips as the server has them; staged scalar
    /// drafts (authors included) are untouched mid-Edit because
    /// only the ideas/piles half resyncs.
    private func adoptImmediate(_ updated: Note) {
        note = updated
        pileOptions = (updated.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        ideaOptions = (updated.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
    }

    private func runImmediate(_ label: String, _ operation: @escaping () async throws -> Note) {
        Task {
            do {
                let updated = try await operation()
                await MainActor.run { adoptImmediate(updated) }
            } catch {
                await MainActor.run {
                    self.error = "\(label) failed: \(describe(error))"
                    if let note { adoptImmediate(note) }
                }
            }
        }
    }

    private func linkIdeaNow(_ opt: PickOption) {
        runImmediate("Add idea") { try await state.client.addIdeaToNote(noteId: noteId, ideaId: opt.id) }
    }

    private func createIdeaNow(_ name: String) {
        runImmediate("Create idea") { try await state.client.createIdeaForNote(noteId: noteId, name: name) }
    }

    private func unlinkIdeaNow(_ opt: PickOption) {
        runImmediate("Remove idea") { try await state.client.removeIdeaFromNote(noteId: noteId, ideaId: opt.id) }
    }

    private func linkPileNow(_ opt: PickOption) {
        runImmediate("Add pile") { try await state.client.addPileToNote(noteId: noteId, pileId: opt.id) }
    }

    private func createPileNow(_ name: String) {
        runImmediate("Create pile") { try await state.client.createPileForNote(noteId: noteId, name: name) }
    }

    private func unlinkPileNow(_ opt: PickOption) {
        runImmediate("Remove pile") { try await state.client.removePileFromNote(noteId: noteId, pileId: opt.id) }
    }

    private func syncOptions(from n: Note?) {
        guard let n else { return }
        authorOptions = (n.authors ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        peopleOptions = (n.people ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        pileOptions = (n.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        ideaOptions = (n.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        stagedWorkId = n.work?.id
        stagedWorkName = n.work?.name ?? ""
    }


    private func createPersonNamed(_ name: String) {
        Task {
            do {
                let a = try await state.client.createAuthor(name: name)
                guard let id = a._id else { await MainActor.run { self.error = "Person create returned no id." }; return }
                await MainActor.run { peopleOptions.append(PickOption(id: id, name: a.name ?? name)) }
            } catch { await MainActor.run { self.error = "Person create failed: \(describe(error))" } }
        }
    }


    private func createAuthorNamed(_ name: String) {
        Task {
            do {
                let a = try await state.client.createAuthor(name: name)
                guard let id = a._id else { await MainActor.run { self.error = "Author create returned no id." }; return }
                await MainActor.run { authorOptions.append(PickOption(id: id, name: a.name ?? name)) }
            } catch { await MainActor.run { self.error = "Author create failed: \(describe(error))" } }
        }
    }


    private func toggleStar() {
        if starred {
            state.queueUnpin(type: "note", id: noteId)
        } else {
            state.queuePin(type: "note", id: noteId,
                           label: note?.title, href: "/note/\(noteId)")
        }
    }
}

private extension Pile {
    var stableId: String { _id ?? ["p", name].compactMap { $0 }.joined(separator: "|") }
}
private extension Idea {
    var stableId: String { _id ?? ["i", name].compactMap { $0 }.joined(separator: "|") }
}

private extension Note {
    var stableId: String { _id ?? ["n", title, text].compactMap { $0 }.joined(separator: "|") }
}

#if os(macOS)
/// NSTextView that reports first-responder changes into plain
/// state. The input shield cannot read AppKit-editor focus from
/// `@FocusState` (#450): no SwiftUI view binds the field's case,
/// so the value reads back nil while the text view edits.
private final class FocusReportingTextView: NSTextView {
    var onFirstResponderChange: ((Bool) -> Void)?

    override func becomeFirstResponder() -> Bool {
        let accepted = super.becomeFirstResponder()
        if accepted { onFirstResponderChange?(true) }
        return accepted
    }

    override func resignFirstResponder() -> Bool {
        let accepted = super.resignFirstResponder()
        if accepted { onFirstResponderChange?(false) }
        return accepted
    }
}

/// NSTextView wrapper whose Tab/Shift-Tab leave the field (form
/// navigation) instead of inserting a tab character.
private struct MacMultilineField: NSViewRepresentable {
    @Binding var text: String
    var font: NSFont
    /// Take fields edit in the italic muted style they read in.
    var takeStyle: Bool = false
    var isFocused: Bool
    var onEditingChange: (Bool) -> Void
    var onTab: (Bool) -> Void
    var onToggleQuickBar: (() -> Void)? = nil

    private var effectiveFont: NSFont {
        guard takeStyle else { return font }
        return NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask)
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        scroll.borderType = .noBorder
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        // Swap the stock text view for the focus-reporting one,
        // keeping the geometry `scrollableTextView()` set up.
        let stock = scroll.documentView as? NSTextView
        let tv = FocusReportingTextView(frame: stock?.frame ?? scroll.contentView.bounds)
        tv.minSize = stock?.minSize ?? .zero
        tv.maxSize = stock?.maxSize ?? NSSize(
            width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        tv.isVerticallyResizable = stock?.isVerticallyResizable ?? true
        tv.isHorizontallyResizable = stock?.isHorizontallyResizable ?? false
        tv.autoresizingMask = stock?.autoresizingMask ?? [.width]
        tv.textContainer?.containerSize = stock?.textContainer?.containerSize
            ?? NSSize(width: scroll.contentView.bounds.width,
                      height: CGFloat.greatestFiniteMagnitude)
        tv.textContainer?.widthTracksTextView = stock?.textContainer?.widthTracksTextView ?? true
        let coordinator = context.coordinator
        tv.onFirstResponderChange = { [weak coordinator] editing in
            coordinator?.parent.onEditingChange(editing)
        }
        scroll.documentView = tv
        tv.delegate = coordinator
        tv.font = effectiveFont
        if takeStyle { tv.textColor = .secondaryLabelColor }
        tv.isRichText = false
        tv.allowsUndo = true
        tv.drawsBackground = false
        tv.textContainerInset = NSSize(width: 2, height: 4)
        tv.string = text
        coordinator.textView = tv
        return scroll
    }

    static func dismantleNSView(_ scroll: NSScrollView, coordinator: Coordinator) {
        coordinator.parent.onEditingChange(false)
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let tv = scroll.documentView as? NSTextView else { return }
        context.coordinator.parent = self
        if tv.string != text {
            let sel = tv.selectedRange()
            tv.string = text
            tv.setSelectedRange(NSRange(location: min(sel.location, (text as NSString).length), length: 0))
        }
        tv.font = effectiveFont
        tv.textColor = takeStyle ? .secondaryLabelColor : .labelColor
        if isFocused, tv.window?.firstResponder !== tv {
            DispatchQueue.main.async { tv.window?.makeFirstResponder(tv) }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        let width = proposal.width ?? 520
        let approxChars = max(30, Int(width / (font.pointSize * 0.55)))
        let paragraphs = text.components(separatedBy: "\n")
        let lines = paragraphs.reduce(0) { $0 + max(1, Int(ceil(Double(max($1.count, 1)) / Double(approxChars)))) }
        // Unbounded autosize (web autosize): no height cap.
        let height = max(CGFloat(lines) * font.pointSize * 1.5 + 12, 64)
        return CGSize(width: width, height: height)
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MacMultilineField
        weak var textView: NSTextView?
        init(_ parent: MacMultilineField) { self.parent = parent }

        func textDidChange(_ notification: Notification) {
            guard let tv = notification.object as? NSTextView else { return }
            parent.text = tv.string
        }

        func textDidBeginEditing(_ notification: Notification) { parent.onEditingChange(true) }

        func textDidEndEditing(_ notification: Notification) { parent.onEditingChange(false) }

        func textView(_ textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
            if commandSelector == #selector(NSResponder.insertTab(_:)) {
                parent.onTab(false); return true
            }
            if commandSelector == #selector(NSResponder.insertBacktab(_:)) {
                parent.onTab(true); return true
            }
            // Ctrl+O reaches NSTextView as insertNewlineIgnoring-
            // FieldEditor and never reaches SwiftUI's onKeyPress;
            // the web's document handler toggles the quick bar for
            // it even inside textareas, so forward it when the
            // originating event really is Ctrl+O (keyCode 31).
            if commandSelector == #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)),
               let event = NSApp.currentEvent,
               event.keyCode == 31,
               event.modifierFlags.intersection([.control, .command, .option]) == .control,
               let onToggleQuickBar = parent.onToggleQuickBar {
                onToggleQuickBar()
                return true
            }
            return false
        }
    }
}
#endif

/// Copy PNG rendering (#593): draws the Kit layout exactly as
/// the web card — white ground, ink body in the reading face,
/// muted attribution with the work italic — at 2x, then puts
/// the PNG on the pasteboard. The card is light in every
/// appearance, matching web.
enum NotePngCopy {
    static func copy(note: Note) -> Bool {
        let text = [note.text, note.take, note.title]
            .compactMap { $0 }
            .first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? ""
        let authors = (note.authors?.isEmpty == false ? note.authors : note.work?.authors)?
            .compactMap { $0.name } ?? []
        guard let layout = NotePng.layout(
            text: text, authors: authors, work: note.work?.name, measure: measure),
              let data = render(layout)
        else { return false }
        #if os(iOS)
        // Image plus PNG data: some iOS paste targets only
        // accept a UIImage, others read the PNG representation.
        if let image = UIImage(data: data) { UIPasteboard.general.image = image }
        UIPasteboard.general.setData(data, forPasteboardType: UTType.png.identifier)
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setData(data, forType: .png)
        #endif
        return true
    }

    private static func font(size: Double, italic: Bool) -> PlatformFont {
        #if os(iOS)
        let base = UIFont(name: "Iowan Old Style", size: size)
            ?? UIFont(descriptor: UIFontDescriptor.preferredFontDescriptor(withTextStyle: .body)
                .withDesign(.serif) ?? UIFontDescriptor(), size: size)
        if italic {
            var descriptor = base.fontDescriptor
            descriptor = descriptor.withSymbolicTraits(descriptor.symbolicTraits.union(.traitItalic))
                ?? descriptor
            return UIFont(descriptor: descriptor, size: size)
        }
        return base
        #else
        let base = NSFont(name: "Iowan Old Style", size: size)
            ?? NSFont(descriptor: NSFontDescriptor.preferredFontDescriptor(forTextStyle: .body)
                .withDesign(.serif) ?? NSFontDescriptor(fontAttributes: [:]), size: CGFloat(size))
            ?? NSFont.systemFont(ofSize: CGFloat(size))
        if italic {
            return NSFontManager.shared.convert(base, toHaveTrait: .italicFontMask)
        }
        return base
        #endif
    }

    private static func measure(_ text: String, _ size: Double, _ italic: Bool) -> Double {
        let f = font(size: size, italic: italic)
        return Double((text as NSString).size(withAttributes: [.font: f]).width)
    }

    private static func render(_ layout: NotePng.Layout) -> Data? {
        let scale = NotePng.scale
        let size = CGSize(width: layout.width, height: layout.height)
        #if os(iOS)
        let format = UIGraphicsImageRendererFormat()
        format.scale = CGFloat(scale)
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        let image = renderer.image { _ in
            draw(layout, size: size)
        }
        return image.pngData()
        #elseif os(macOS)
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: Int(size.width * CGFloat(scale)),
            pixelsHigh: Int(size.height * CGFloat(scale)),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .calibratedRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: rep)
        else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        context.cgContext.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        draw(layout, size: size)
        NSGraphicsContext.restoreGraphicsState()
        return rep.representation(using: .png, properties: [:])
        #else
        return nil
        #endif
    }

    /// Draw in a flipped, top-left-origin context sized `size`:
    /// layout baselines convert to top-origin y by height flip.
    private static func draw(_ layout: NotePng.Layout, size: CGSize) {
        #if os(iOS)
        UIColor.white.setFill()
        UIRectFill(CGRect(origin: .zero, size: size))
        #elseif os(macOS)
        NSColor.white.setFill()
        NSRect(origin: .zero, size: size).fill()
        #endif
        for line in layout.lines {
            var x = NotePng.padding
            for seg in line.segments {
                let f = font(size: line.size, italic: seg.italic)
                #if os(iOS)
                let color: UIColor = line.muted
                    ? UIColor(red: 0x6E / 255, green: 0x6E / 255, blue: 0x6B / 255, alpha: 1)
                    : UIColor(red: 0x1B / 255, green: 0x1B / 255, blue: 0x1A / 255, alpha: 1)
                let attrs: [NSAttributedString.Key: Any] = [.font: f, .foregroundColor: color]
                #elseif os(macOS)
                let color: NSColor = line.muted
                    ? NSColor(red: 0x6E / 255, green: 0x6E / 255, blue: 0x6B / 255, alpha: 1)
                    : NSColor(red: 0x1B / 255, green: 0x1B / 255, blue: 0x1A / 255, alpha: 1)
                let attrs: [NSAttributedString.Key: Any] = [.font: f, .foregroundColor: color]
                #endif
                let str = seg.text as NSString
                // Layout y is a baseline from the top. UIKit's
                // flipped context takes the glyph top one
                // ascender above the baseline; AppKit's unflipped
                // context takes the bounding-box origin, so the
                // baseline converts through the height.
                #if os(iOS)
                let top = CGFloat(line.y) - f.ascender
                #elseif os(macOS)
                let top = size.height - CGFloat(line.y) + f.descender
                #endif
                str.draw(at: CGPoint(x: x, y: top), withAttributes: attrs)
                x += Double(str.size(withAttributes: attrs).width)
            }
        }
    }
}

#if os(iOS)
typealias PlatformFont = UIFont
#else
typealias PlatformFont = NSFont
#endif
