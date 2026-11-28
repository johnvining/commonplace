import SwiftUI
import CommonplaceKit

// Works, authors, and ideas: recent lists with search, plus detail pages
// with their notes (and works, for authors/ideas). Mirrors the web entity
// pages at the speed-first level: one tap from search or More tab.

/// Web Missing page: say the deleted record's name when its retired
/// nick kept one, forward to the record it was merged into, else
/// plainly "does not exist".
struct MissingEntityView: View {
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    let type: String
    let id: String
    @State private var name: String?
    @State private var forwardId: String?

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
        VStack(alignment: .leading, spacing: 8) {
            Text(name.map { "\(label) “\($0)” was deleted" } ?? "\(label) does not exist")
                .font(DS.ui(16, weight: .semibold)).foregroundStyle(DS.ink)
            Text(name == nil ? "It may have been deleted." : "It is no longer here.")
                .font(DS.ui(13)).foregroundStyle(DS.muted)
            if let forwardId {
                NavigationLink { forwardDestination(forwardId) } label: {
                    Text("Open the record it was merged into")
                }
            }
            DSButton(title: "Go back") { dismiss() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task {
            guard let former = try? await state.client.formerLookup(type: type, id: id) else { return }
            name = former.name
            if former.state == "alias" {
                forwardId = former.note ?? former.work ?? former.idea ?? former.pile ?? former.auth
            }
        }
    }

    @ViewBuilder
    private func forwardDestination(_ fid: String) -> some View {
        switch type {
        case "work": WorkDetailView(workId: fid)
        case "idea": IdeaDetailView(ideaId: fid)
        case "pile": PileDetailView(pileId: fid)
        case "auth": AuthorDetailView(authorId: fid)
        default: NoteDetailView(noteId: fid)
        }
    }
}

struct WorksListView: View {
    @EnvironmentObject var state: AppState
    @State private var works: [Work] = []
    @State private var query = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var error: String?

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            Section {
                TextField("Search works", text: $query)
                    .font(DS.ui(14))
                    .onChange(of: query) { scheduleSearch() }
            }
            .listRowSeparator(.hidden)
            ForEach(works, id: \.stableId) { w in
                NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                    EntityListRow(
                        name: w.name ?? "(unnamed)",
                        meta: [w.year.map(String.init), w.note_count.map { "\($0) notes" }].compactMap { $0 },
                        italicName: true
                    )
                }
            }
            .listRowSeparator(.hidden)
            .listRowInsets(.standardRow)
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .navigationTitle("Works")
        .task { do { works = try await state.client.recentWorks() } catch { self.error = "Load failed: \(describe(error))" } }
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

struct AuthorsListView: View {
    @EnvironmentObject var state: AppState
    @State private var authors: [Author] = []
    @State private var query = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var error: String?

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            Section {
                TextField("Search authors", text: $query)
                    .font(DS.ui(14))
                    .onChange(of: query) { scheduleSearch() }
            }
            .listRowSeparator(.hidden)
            ForEach(authors, id: \.stableId) { a in
                NavigationLink { AuthorDetailView(authorId: a._id ?? "") } label: {
                    EntityListRow(
                        name: a.name ?? "(unnamed)",
                        meta: [a.note_count.map { "\($0) notes" }, a.work_count.map { "\($0) works" }].compactMap { $0 }
                    )
                }
            }
            .listRowSeparator(.hidden)
            .listRowInsets(.standardRow)
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .navigationTitle("Authors")
        .task { do { authors = try await state.client.recentAuthors() } catch { self.error = "Load failed: \(describe(error))" } }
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

struct IdeasListView: View {
    @EnvironmentObject var state: AppState
    @State private var ideas: [Idea] = []
    @State private var query = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var error: String?

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            Section {
                TextField("Search ideas", text: $query)
                    .font(DS.ui(14))
                    .onChange(of: query) { scheduleSearch() }
            }
            .listRowSeparator(.hidden)
            ForEach(ideas, id: \.stableId) { i in
                NavigationLink { IdeaDetailView(ideaId: i._id ?? "") } label: {
                    EntityListRow(
                        name: i.name ?? "(unnamed)",
                        meta: [i.note_count.map { "\($0) notes" }].compactMap { $0 }
                    )
                }
            }
            .listRowSeparator(.hidden)
            .listRowInsets(.standardRow)
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .navigationTitle("Ideas")
        .task { do { ideas = try await state.client.recentIdeas() } catch { self.error = "Load failed: \(describe(error))" } }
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

private func editLabel(_ text: String) -> some View {
    DSLabel(text: text)
}

struct WorkDetailView: View {
    @EnvironmentObject var state: AppState
    let workId: String
    @State private var work: Work?
    @State private var notes: [Note] = []
    @State private var loaded = false
    @State private var error: String?
    @State private var editing = false
    @State private var editName = ""
    @State private var editYear = ""
    @State private var editURL = ""
    @State private var editOriginal = ""
    @State private var editCitation = ""
    @State private var editSummary = ""
    @State private var authorOpts: [PickOption] = []
    @State private var editorOpts: [PickOption] = []
    @State private var translatorOpts: [PickOption] = []
    @State private var pileSel: [PickOption] = []
    @State private var ideaSel: [PickOption] = []
    @State private var confirmingDelete = false
    @State private var importText = ""
    @State private var newNoteId: String?
    @State private var showingNewNote = false
    @State private var nick: String?
    @State private var summaryOpen = false
    @State private var showingRead = false
    @State private var didRecordOpen = false
    @State private var showingAuthor = false
    @State private var notesOnly = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            if let w = work {
                Section {
                    if editing {
                        editLabel("Name")
                        TextField("Name", text: $editName).dsInput().font(DS.ui(14))
                        editLabel("Year")
                        TextField("Year", text: $editYear).dsInput().font(DS.ui(13))
                        editLabel("URL")
                        TextField("URL", text: $editURL).dsInput().font(DS.mono(13))
                        editLabel("Original title")
                        TextField("Original title", text: $editOriginal).dsInput().font(DS.ui(14))
                        editLabel("Authors")
                        PillEditor(
                            placeholder: "Add an author…", tint: DS.accentSoft, selected: $authorOpts,
                            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { a in a._id.map { PickOption(id: $0, name: a.name ?? "") } } },
                            onAdd: { authorOpts.append($0) },
                            onRemove: { opt in authorOpts.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in Task { if let a = try? await state.client.createAuthor(name: name), let id = a._id { await MainActor.run { authorOpts.append(PickOption(id: id, name: name)) } } } }
                        )
                        editLabel("Editors")
                        PillEditor(
                            placeholder: "Add an editor…", tint: DS.accentSoft, selected: $editorOpts,
                            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { a in a._id.map { PickOption(id: $0, name: a.name ?? "") } } },
                            onAdd: { editorOpts.append($0) },
                            onRemove: { opt in editorOpts.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in Task { if let a = try? await state.client.createAuthor(name: name), let id = a._id { await MainActor.run { editorOpts.append(PickOption(id: id, name: name)) } } } }
                        )
                        editLabel("Translators")
                        PillEditor(
                            placeholder: "Add a translator…", tint: DS.accentSoft, selected: $translatorOpts,
                            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { a in a._id.map { PickOption(id: $0, name: a.name ?? "") } } },
                            onAdd: { translatorOpts.append($0) },
                            onRemove: { opt in translatorOpts.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in Task { if let a = try? await state.client.createAuthor(name: name), let id = a._id { await MainActor.run { translatorOpts.append(PickOption(id: id, name: name)) } } } }
                        )
                        editLabel("Citation information")
                        TextField("Citation information", text: $editCitation, axis: .vertical).dsInput().font(DS.reading(13))
                        editLabel("Summary")
                        TextField("Summary", text: $editSummary, axis: .vertical).dsInput().font(DS.reading(14))
                        HStack(spacing: 6) {
                            DSButton(title: "Done") { saveEdit() }
                            DSButton(title: "Cancel") { editing = false }
                            Spacer()
                        }
                    } else {
                        EntityPageHeader(
                            name: w.name ?? "(unnamed)",
                            italicName: true,
                            byline: w.year.map(String.init),
                            nick: nick
                        ) {
                            DSButton(title: starred ? "Starred" : "Star", selected: starred) { toggleStar() }
                            DSButton(title: "Edit") { beginEditing() }
                            DSButton(title: "Add Note") { addNoteForWork() }
                            NavigationLink { ReadView(workId: workId, title: w.name ?? "Read") } label: {
                                DSButtonLabel(title: "Read")
                            }
                            .buttonStyle(.plain)
                            OpenInWebButton(path: "work/\(workId)")
                            DSButton(title: "Delete") { confirmingDelete = true }
                        }
                        .confirmationDialog("Delete this work?", isPresented: $confirmingDelete) {
                            Button("Delete", role: .destructive) { deleteWork() }
                        }
                        if let u = w.url, !u.isEmpty { Text(u).font(DS.ui(11)).foregroundStyle(DS.muted) }
                        if let eds = w.editors, !eds.isEmpty {
                            Text("Edited by \(eds.compactMap(\.name).joined(separator: ", "))").font(DS.ui(12)).foregroundStyle(DS.muted)
                        }
                        if let trs = w.translators, !trs.isEmpty {
                            Text("Translated by \(trs.compactMap(\.name).joined(separator: ", "))").font(DS.ui(12)).foregroundStyle(DS.muted)
                        }
                        if let original = w.original_name, !original.isEmpty {
                            Text(original).font(DS.ui(12)).italic().foregroundStyle(DS.muted)
                        }
                        if (w.citation_information?.isEmpty == false) || (w.summary?.isEmpty == false) {
                            DisclosureGroup(isExpanded: $summaryOpen) {
                                VStack(alignment: .leading, spacing: 6) {
                                    if let cit = w.citation_information, !cit.isEmpty { Text(cit).font(DS.ui(12)).foregroundStyle(DS.muted) }
                                    if let sum = w.summary, !sum.isEmpty { NoteText(text: sum, size: 13.5) }
                                }
                                .padding(.top, 4)
                            } label: {
                                DSLabel(text: "Summary")
                            }
                        }
                    }
                    if let authors = w.authors, !authors.isEmpty {
                        Text(authors.compactMap(\.name).joined(separator: ", "))
                            .font(DS.serif(13)).foregroundStyle(DS.muted)
                    }
                }
                .listRowSeparator(.hidden)
                if editing {
                    Section("Piles") {
                        PillEditor(
                            placeholder: "Add a pile…", tint: DS.pileSoft, selected: $pileSel,
                            load: { q in ((try? await state.client.autocompletePiles(q)) ?? []).compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "") } } },
                            onAdd: { opt in pileSel.append(opt); Task { _ = try? await state.client.addPileToWork(workId: workId, pileId: opt.id); await load() } },
                            onRemove: { opt in pileSel.removeAll { $0.id == opt.id }; Task { _ = try? await state.client.removePileFromWork(workId: workId, pileId: opt.id); await load() } },
                            onCreateNew: { name in Task { _ = try? await state.client.createPileForWork(workId: workId, name: name); await load() } }
                        )
                    }
                    Section("Ideas") {
                        PillEditor(
                            placeholder: "Add an idea…", tint: DS.accentSoft, selected: $ideaSel,
                            load: { q in ((try? await state.client.autocompleteIdeas(q)) ?? []).compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "") } } },
                            onAdd: { opt in ideaSel.append(opt); Task { _ = try? await state.client.addIdeaToWork(workId: workId, ideaId: opt.id); await load() } },
                            onRemove: { opt in ideaSel.removeAll { $0.id == opt.id }; Task { _ = try? await state.client.removeIdeaFromWork(workId: workId, ideaId: opt.id); await load() } },
                            onCreateNew: { name in Task { _ = try? await state.client.createIdeaForWork(workId: workId, name: name); await load() } }
                        )
                    }
                } else {
                    // Read mode: linked piles/ideas as web-format chips.
                    // `v` hides them for a notes-only view (web parity).
                    if !notesOnly {
                    Section {
                        FlowLayout(spacing: 4) {
                            ForEach(w.piles ?? [], id: \.id) { p in
                                NavigationLink { PileDetailView(pileId: p.id) } label: {
                                    NoteTag(name: p.name ?? "", color: DS.pile, tint: DS.pileSoft)
                                }.buttonStyle(.plain)
                            }
                            ForEach(w.ideas ?? [], id: \.id) { i in
                                NavigationLink { IdeaDetailView(ideaId: i.id) } label: {
                                    NoteTag(name: i.name ?? "", color: DS.accent, tint: DS.accentSoft)
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                    .listRowSeparator(.hidden)
                    }
                }
                Section {
                    ForEach(notes, id: \.stableId) { n in
                        NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: { NoteFlowRow(note: n) }
                    }
                    .listRowSeparator(.hidden)
                    if notes.count >= 500 { DSButton(title: "Load more") { Task { await loadMoreNotes() } } }
                }
                if editing {
                    // Import lives with the other edit tools, not
                    // stranded under the notes list.
                    Section {
                        TextField("Paste notes to import…", text: $importText, axis: .vertical)
                        DSButton(title: "Import notes") { importForWork() }
                            .disabled(importText.isEmpty)
                            .opacity(importText.isEmpty ? 0.5 : 1)
                    }
                }
            } else if loaded {
                MissingEntityView(type: "work", id: workId)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .navigationDestination(isPresented: $showingNewNote) {
            NoteDetailView(noteId: newNoteId ?? "", editFirst: true)
        }
        .navigationDestination(isPresented: $showingRead) {
            ReadView(workId: workId, title: work?.name ?? "Read")
        }
        .navigationDestination(isPresented: $showingAuthor) {
            if let aid = work?.authors?.first?.id { AuthorDetailView(authorId: aid) }
        }
        .background {
            EntityShortcutButtons(
                editing: editing,
                onEdit: beginEditing, onSave: saveEdit,
                onExitEdit: { editing = false },
                onToggleStar: toggleStar,
                onDelete: { confirmingDelete = true },
                onNewNote: addNoteForWork,
                onEditPiles: beginEditing, onEditIdeas: beginEditing,
                onViewNotes: { notesOnly.toggle() },
                onRead: { showingRead = true },
                onImport: beginEditing,
                onBack: { showingAuthor = work?.authors?.first != nil }
            )
        }
        .navigationTitle("Work")
        .task { await load() }
    }

    private func beginEditing() {
        guard let w = work else { return }
        editName = w.name ?? ""; editYear = w.year.map(String.init) ?? ""; editURL = w.url ?? ""
        editOriginal = w.original_name ?? ""; editCitation = w.citation_information ?? ""; editSummary = w.summary ?? ""
        authorOpts = (w.authors ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        editorOpts = (w.editors ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        translatorOpts = (w.translators ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        editing = true
    }

    private func loadMoreNotes() async {
        do { notes += try await state.client.workNotes(id: workId, skip: notes.count, limit: 500) }
        catch { self.error = "Load more failed: \(describe(error))" }
    }

    private func deleteWork() {
        Task {
            do { try await state.client.deleteWork(id: workId); dismiss() }
            catch { self.error = "Delete failed: \(describe(error))" }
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
        Task {
            do { try await state.client.importNotesForWork(workId: workId, notesText: importText); importText = ""; await load() }
            catch { self.error = "Import failed: \(describe(error))" }
        }
    }

    private var starred: Bool { state.pins.contains { $0.type == "work" && $0.id == workId } }

    private func saveEdit() {
        guard var w = work else { return }
        w.name = editName
        w.year = Int(editYear)
        w.url = editURL.isEmpty ? nil : editURL
        w.original_name = editOriginal.isEmpty ? nil : editOriginal
        w.citation_information = editCitation.isEmpty ? nil : editCitation
        w.summary = editSummary.isEmpty ? nil : editSummary
        w.authors = authorOpts.map { PopulatedRef(id: $0.id, name: $0.name) }
        w.editors = editorOpts.map { PopulatedRef(id: $0.id, name: $0.name) }
        w.translators = translatorOpts.map { PopulatedRef(id: $0.id, name: $0.name) }
        Task {
            do {
                work = try await state.client.updateWork(id: workId, w)
                editing = false
            } catch { self.error = "Save failed — retry." }
        }
    }

    private func load() async {
        do {
            async let w = state.client.work(id: workId)
            async let n = state.client.workNotes(id: workId)
            let (ww, nn) = try await (w, n)
            work = ww; notes = nn; loaded = true
            nick = await state.nick(type: "work", id: workId)
            pileSel = (ww.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
            ideaSel = (ww.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
            if !didRecordOpen {
                didRecordOpen = true
                do { _ = try await state.client.recordWorkOpened(id: workId) }
                catch { self.error = "Opened-count failed: \(describe(error))" }
            }
        } catch { self.error = "Load failed: \(describe(error))"; loaded = true }
    }

    private func toggleStar() {
        if starred { state.queueUnpin(type: "work", id: workId) }
        else { state.queuePin(type: "work", id: workId, label: work?.name, href: "/work/\(workId)") }
    }
}

struct AuthorDetailView: View {
    @EnvironmentObject var state: AppState
    let authorId: String
    @State private var author: Author?
    @State private var works: [Work] = []
    @State private var notes: [Note] = []
    @State private var editedWorks: [Work] = []
    @State private var translatedWorks: [Work] = []
    @State private var notesAbout: [Note] = []
    @State private var loaded = false
    @State private var error: String?
    @State private var editing = false
    @State private var editName = ""
    @State private var editBirth = ""
    @State private var editUsernames = ""
    @State private var editDeath = ""
    @State private var confirmingDelete = false
    @State private var nick: String?
    @State private var notesOnly = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            if let a = author {
                Section {
                    if editing {
                        editLabel("Name")
                        TextField("Name", text: $editName).dsInput().font(DS.ui(14))
                        editLabel("Birth year")
                        TextField("Birth year", text: $editBirth).dsInput().font(DS.ui(13))
                        DSLabel(text: "Usernames")
                        TextField("Usernames (comma separated)", text: $editUsernames).dsInput().font(DS.ui(13))
                        editLabel("Death year")
                        TextField("Death year", text: $editDeath).dsInput().font(DS.ui(13))
                        HStack(spacing: 6) {
                            DSButton(title: "Done") { saveEdit() }
                            DSButton(title: "Cancel") { editing = false }
                            Spacer()
                        }
                    } else {
                        EntityPageHeader(
                            name: a.name ?? "(unnamed)",
                            byline: (a.birth_year != nil || a.death_year != nil)
                                ? [a.birth_year.map { "b. \($0)" }, a.death_year.map { "d. \($0)" }]
                                    .compactMap { $0 }.joined(separator: " • ")
                                : nil,
                            nick: nick
                        ) {
                            DSButton(title: starred ? "Starred" : "Star", selected: starred) { toggleStar() }
                            DSButton(title: "Edit") { beginEditing() }
                            OpenInWebButton(path: "auth/\(authorId)")
                            DSButton(title: "Delete") { confirmingDelete = true }
                        }
                        .confirmationDialog("Delete this author?", isPresented: $confirmingDelete) {
                            Button("Delete", role: .destructive) { deleteAuthor() }
                        }
                        if let names = a.usernames, !names.isEmpty {
                            Text(names.map { "@\($0)" }.joined(separator: "  "))
                                .font(DS.ui(12)).foregroundStyle(DS.muted)
                        }
                    }
                }
                .listRowSeparator(.hidden)
                // No "Works" heading: the web lists the works directly
                // under the header, in citation form. `v` hides them.
                if !notesOnly {
                Section {
                    ForEach(works, id: \.stableId) { w in
                        NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                            WorkListRow(work: w)
                        }
                    }
                }
                if !editedWorks.isEmpty {
                    Section("Edited") {
                        ForEach(editedWorks, id: \.stableId) { w in
                            NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                                WorkListRow(work: w)
                            }
                        }
                    }
                }
                if !translatedWorks.isEmpty {
                    Section("Translated") {
                        ForEach(translatedWorks, id: \.stableId) { w in
                            NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                                WorkListRow(work: w)
                            }
                        }
                    }
                }
                }
                if !notesAbout.isEmpty {
                    Section(header: Text("Notes about \(a.name ?? "this author") — showing \(notesAbout.count)")) {
                        ForEach(notesAbout, id: \.stableId) { n in
                            NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: { NoteFlowRow(note: n) }
                        }
                        .listRowSeparator(.hidden)
                    }
                }
                Section {
                    NavigationLink { AuthorAllNotesView(authorId: authorId, authorName: a.name ?? "Author") } label: {
                        Text("See all notes").font(DS.ui(13)).foregroundStyle(DS.accent)
                    }
                }
                .listRowSeparator(.hidden)
                Section(header: Text("Notes — showing \(notes.count) of \(a.note_count ?? notes.count)")) {
                    ForEach(notes, id: \.stableId) { n in
                        NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: { NoteRow(note: n) }
                    }
                    .listRowSeparator(.hidden)
                    if notes.count >= 500 { DSButton(title: "Load more") { Task { await loadMoreNotes() } } }
                }
            } else if loaded {
                MissingEntityView(type: "auth", id: authorId)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .background {
            EntityShortcutButtons(
                editing: editing,
                onEdit: beginEditing, onSave: saveEdit,
                onExitEdit: { editing = false },
                onToggleStar: toggleStar,
                onDelete: { confirmingDelete = true },
                onViewNotes: { notesOnly.toggle() }
            )
        }
        .navigationTitle("Author")
        .task { await load() }
    }

    private func beginEditing() {
        guard let a = author else { return }
        editName = a.name ?? ""
        editUsernames = (a.usernames ?? []).joined(separator: ", ")
        editBirth = a.birth_year.map(String.init) ?? ""
        editDeath = a.death_year.map(String.init) ?? ""
        editing = true
    }

    private var starred: Bool { state.pins.contains { $0.type == "auth" && $0.id == authorId } }

    private func saveEdit() {
        guard var a = author else { return }
        a.name = editName
        a.usernames = editUsernames.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        a.birth_year = Int(editBirth)
        a.death_year = Int(editDeath)
        Task {
            do { author = try await state.client.updateAuthor(id: authorId, a); editing = false }
            catch { self.error = "Save failed — retry." }
        }
    }

    private func loadMoreNotes() async {
        do { notes += try await state.client.authorNotes(id: authorId, skip: notes.count, limit: 500) }
        catch { self.error = "Load more failed: \(describe(error))" }
    }

    private func deleteAuthor() {
        Task {
            do { try await state.client.deleteAuthor(id: authorId); dismiss() }
            catch { self.error = "Delete failed: \(describe(error))" }
        }
    }

    private func load() async {
        do {
            async let a = state.client.author(id: authorId)
            async let w = state.client.authorWorks(id: authorId)
            async let n = state.client.authorNotes(id: authorId)
            let (aa, ww, nn) = try await (a, w, n)
            author = aa; works = ww; notes = nn; loaded = true
            nick = await state.nick(type: "auth", id: authorId)
            if let credits = try? await state.client.authorCredits(id: authorId) {
                editedWorks = credits.edited ?? []
                translatedWorks = credits.translated ?? []
            }
            notesAbout = (try? await state.client.notesAboutAuthor(id: authorId)) ?? []
        } catch { self.error = "Load failed: \(describe(error))"; loaded = true }
    }

    private func toggleStar() {
        if starred { state.queueUnpin(type: "auth", id: authorId) }
        else { state.queuePin(type: "auth", id: authorId, label: author?.name, href: "/auth/\(authorId)") }
    }
}

/// Every note by or on works by this author (web AuthorNotes),
/// grouped by work where there is one.
struct AuthorAllNotesView: View {
    @EnvironmentObject var state: AppState
    let authorId: String
    let authorName: String
    @State private var notes: [Note] = []
    @State private var loaded = false
    @State private var error: String?

    private var groups: [(work: String, notes: [Note])] {
        var order: [String] = []
        var byWork: [String: [Note]] = [:]
        for n in notes {
            let key = n.work?.name ?? "No work"
            if byWork[key] == nil { order.append(key) }
            byWork[key, default: []].append(n)
        }
        return order.map { ($0, byWork[$0] ?? []) }
    }

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            if !loaded { LoadingBlock() }
            ForEach(groups, id: \.work) { group in
                Section(group.work) {
                    ForEach(group.notes, id: \.stableId) { n in
                        NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: { NoteFlowRow(note: n) }
                    }
                    .listRowSeparator(.hidden)
                }
                .listRowInsets(.standardRow)
            }
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .navigationTitle("All notes")
        .task {
            do { notes = try await state.client.authorAllNotes(id: authorId) }
            catch { self.error = "Load failed: \(describe(error))" }
            loaded = true
        }
    }
}

struct IdeaDetailView: View {
    @EnvironmentObject var state: AppState
    let ideaId: String
    @State private var idea: Idea?
    @State private var works: [Work] = []
    @State private var notes: [Note] = []
    @State private var loaded = false
    @State private var error: String?
    @State private var editing = false
    @State private var editName = ""
    @State private var editStart = ""
    @State private var editEnd = ""
    @State private var editPerson = false
    @State private var editText = ""
    @State private var showingNarrow = false
    @State private var confirmingDelete = false
    @State private var newNoteId: String?
    @State private var showingNewNote = false
    @State private var nick: String?
    @State private var notesOnly = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
            if let i = idea {
                Section {
                    if editing {
                        editLabel("Name")
                        TextField("Name", text: $editName).dsInput().font(DS.ui(14))
                        editLabel("Start year")
                        TextField("Start year", text: $editStart).dsInput().font(DS.ui(13))
                        editLabel("End year")
                        TextField("End year", text: $editEnd).dsInput().font(DS.ui(13))
                        Toggle("This idea is a person", isOn: $editPerson).font(DS.ui(13))
                        editLabel("Overview")
                        TextField("Overview", text: $editText, axis: .vertical).dsInput().font(DS.reading(14))
                        HStack(spacing: 6) {
                            DSButton(title: "Done") { saveEdit() }
                            DSButton(title: "Cancel") { editing = false }
                            Spacer()
                        }
                    } else {
                        // Web entity-page-header: title left, quiet
                        // bordered toolbar buttons top-right, nick under.
                        EntityPageHeader(
                            name: i.name ?? "(unnamed)",
                            byline: [i.person == true ? "Person" : nil,
                                     i.start_year.map(String.init), i.end_year.map(String.init)]
                                .compactMap { $0 }.joined(separator: " • "),
                            nick: nick
                        ) {
                            DSButton(title: starred ? "Starred" : "Star", selected: starred) { toggleStar() }
                            DSButton(title: "Edit") { beginEditing() }
                            DSButton(title: "Add Note") { addNoteForIdea() }
                            NavigationLink { NotesView(initialIdea: PickOption(id: ideaId, name: i.name ?? "Idea")) } label: { DSButtonLabel(title: "Narrow") }.buttonStyle(.plain)
                            OpenInWebButton(path: "idea/\(ideaId)")
                            DSButton(title: "Delete") { confirmingDelete = true }
                        }
                        .confirmationDialog("Delete this idea?", isPresented: $confirmingDelete) {
                            Button("Delete", role: .destructive) { deleteIdea() }
                        }
                        if let t = i.text, !t.isEmpty {
                            DSLabel(text: "Overview")
                            NoteText(text: t, size: 14.5)
                                .foregroundStyle(DS.ink)
                        }
                    }
                }
                .listRowSeparator(.hidden)
                if !works.isEmpty && !notesOnly {
                    Section {
                        ForEach(works, id: \.stableId) { w in
                            NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                                WorkListRow(work: w)
                            }
                        }
                    }
                }
                Section {
                    ForEach(notes, id: \.stableId) { n in
                        NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: { NoteFlowRow(note: n) }
                    }
                    if notes.count >= 500 { DSButton(title: "Load more") { Task { await loadMoreNotes() } } }
                }
                .navigationDestination(isPresented: $showingNewNote) {
                    NoteDetailView(noteId: newNoteId ?? "", editFirst: true)
                }
                .navigationDestination(isPresented: $showingNarrow) {
                    NotesView(initialIdea: PickOption(id: ideaId, name: idea?.name ?? "Idea"))
                }
            } else if loaded {
                MissingEntityView(type: "idea", id: ideaId)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .background {
            EntityShortcutButtons(
                editing: editing,
                onEdit: beginEditing, onSave: saveEdit,
                onExitEdit: { editing = false },
                onToggleStar: toggleStar,
                onDelete: { confirmingDelete = true },
                onNewNote: addNoteForIdea,
                onViewNotes: { notesOnly.toggle() },
                onNarrow: { showingNarrow = true }
            )
        }
        .navigationTitle("Idea")
        .task { await load() }
    }

    private func beginEditing() {
        guard let i = idea else { return }
        editName = i.name ?? ""; editStart = i.start_year.map(String.init) ?? ""
        editEnd = i.end_year.map(String.init) ?? ""; editPerson = i.person ?? false
        editText = i.text ?? ""
        editing = true
    }

    private var starred: Bool { state.pins.contains { $0.type == "idea" && $0.id == ideaId } }

    private func saveEdit() {
        guard var i = idea else { return }
        i.name = editName; i.start_year = Int(editStart); i.end_year = Int(editEnd); i.person = editPerson; i.text = editText
        Task {
            do { idea = try await state.client.updateIdea(id: ideaId, i); editing = false }
            catch { self.error = "Save failed: \(describe(error))" }
        }
    }

    private func deleteIdea() {
        Task { do { try await state.client.deleteIdea(id: ideaId); dismiss() } catch { self.error = "Delete failed: \(describe(error))" } }
    }

    private func loadMoreNotes() async {
        do { notes += try await state.client.ideaNotes(id: ideaId, skip: notes.count, limit: 500) }
        catch { self.error = "Load more failed: \(describe(error))" }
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

    private func load() async {
        do {
            async let i = state.client.idea(id: ideaId)
            async let w = state.client.ideaWorks(id: ideaId)
            async let n = state.client.ideaNotes(id: ideaId)
            let (ii, ww, nn) = try await (i, w, n)
            idea = ii; works = ww; notes = nn; loaded = true
            nick = await state.nick(type: "idea", id: ideaId)
        } catch { self.error = "Load failed: \(describe(error))"; loaded = true }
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
