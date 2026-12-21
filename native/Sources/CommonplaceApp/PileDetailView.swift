import SwiftUI
import CommonplaceKit

/// One pile (web Pile.tsx, plan U9): header, collapsible
/// overview, the boxed time-on-pile line (reading + writing,
/// hidden while editing), works then notes. Staged editing via
/// the shared EntityEditor. The `pileNotes` route is the same
/// page with the works section replaced by the full note list,
/// and View notes / View all move between the two routes.
struct PileDetailView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let pileId: String
    /// The `pileNotes` route (web Pile with showNotes): same page,
    /// works section hidden from the start.
    var startNotesOnly: Bool = false
    @State private var pile: Pile?
    @State private var editor = EntityEditor<PileDraft>(empty: PileDraft())
    /// Identity of the shared notes list (U7 embedded).
    @State private var listGeneration = 0
    @State private var works: [Work] = []
    @State private var worksLoaded = false
    @State private var timeTotals: (total: Int, reading: Int, writing: Int, count: Int)?
    @State private var missing = false
    @State private var loaded = false
    @State private var error: String?
    private enum Field: Hashable { case name, start, end, overview }
    @FocusState private var focusedField: Field?
    @State private var confirmingDelete = false
    @State private var newNoteId: String?
    @State private var showingNewNote = false
    @State private var notesOnly = false
    @State private var nick: String?
    @Environment(\.dismiss) private var dismiss

    private static let fieldChain = FormFocusChain<Field>(
        order: [.name, .start, .end, .overview])

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger) }
            if missing {
                MissingEntityView(type: "pile", id: pileId)
                    .listRowSeparator(.hidden)
            } else if pile != nil {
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
                    DSLabel(text: "Overview", variant: .topLevel)
                    TextField("Overview", text: $editor.values.text, axis: .vertical)
                        .dsInput(.topLevel, focused: $focusedField, equals: .overview)
                        .onTabKey { FormFocus.move($focusedField, chain: Self.fieldChain, backward: $0) }
                    EntityEditActions(onDone: saveEdit, onCancel: { editor.cancel() })
                } else {
                    // Web entity header: title + nick left, standard
                    // buttons top-right, nothing at the bottom.
                    EntityPageHeader(
                        name: pile?.name ?? "",
                        byline: pile.flatMap { yearsLabel($0) },
                        nick: nick,
                        splitPilePrefix: true
                    ) {
                        FlowLayout(spacing: DS.Space.sm) {
                            StarButton(starred: starred, shortcut: "Ctrl+S") { toggleStar() }
                            DSButton(title: "Edit", shortcut: "Ctrl+E") { editor.begin() }
                            DSButton(title: notesOnly ? "View all" : "View notes", shortcut: "v") {
                                toggleNotesRoute()
                            }
                            DSButton(title: "Add Note", shortcut: "Ctrl+N") { addNote() }
                            DSButton(title: "Narrow", shortcut: "f") {
                                router.navigateFilter(
                                    piles: [PickOption(id: pileId, name: pile?.name ?? "Pile")],
                                    ideas: []
                                )
                            }
                            DSButton(title: "Timeline") {
                                router.navigate(to: .timeline(pileId: pileId))
                            }
                            EntityWebButton(url: state.webURL(path: "pile/\(pileId)"))
                            DSButton(title: "Delete", shortcut: "#") { confirmingDelete = true }
                        }
                    }
                    .confirmationDialog("Do you want to permanently delete '\(pile?.name ?? "")'?",
                                        isPresented: $confirmingDelete) {
                        Button("Delete", role: .destructive) { deletePile() }
                        Button("Cancel", role: .cancel) {}
                    }
                }
                if !editor.editing {
                    EntityOverviewView(text: pile?.text)
                }
                // Boxed (web .time-pile-summary), only when there
                // is time, and never while editing.
                if !editor.editing, let t = timeTotals, t.count > 0 {
                    HStack(spacing: DS.Space.sm) {
                        Text("Time on this pile: \(formatMinutes(t.reading)) reading + \(formatMinutes(t.writing)) writing = \(formatMinutes(t.total)) total (\(t.count) \(t.count == 1 ? "entry" : "entries"))")
                            .font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                        Text("·").foregroundStyle(DS.muted)
                        NavigationLink { TimeView(preselectSubject: TimeSubjectKey.pileKey(pileId: pileId)) } label: {
                            Text("Open in Time log").font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.accent)
                        }
                        .buttonStyle(.plain)
                        .dsHandCursor()
                    }
                    .padding(.horizontal, DS.Space.xl)
                    .padding(.vertical, DS.Space.md)
                    .background(DS.surface)
                    .overlay(RoundedRectangle(cornerRadius: DS.Radius.focusRing).stroke(DS.hairline, lineWidth: 1))
                    .clipShape(RoundedRectangle(cornerRadius: DS.Radius.focusRing))
                }
            }
            .listRowSeparator(.hidden)
            } else if loaded {
                Section {
                    Text(error ?? "Load failed.").font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                    DSButton(title: "Retry") { load() }
                }
                .listRowSeparator(.hidden)
            } else {
                LoadingBlock()
            }
            if pile != nil && !notesOnly {
                Section {
                    // Web WorkList (not hideWhenEmpty on Pile).
                    if worksLoaded && works.isEmpty {
                        Text("No works found.")
                            .font(DS.ui(DS.FontSize.md)).italic().foregroundStyle(DS.muted)
                    }
                    ForEach(works, id: \.stableId) { w in
                        NavigationLink { WorkDetailView(workId: w._id ?? "") } label: {
                            WorkListRow(work: w)
                        }
                    }
                    .listRowSeparator(.hidden)
                }
            }
            if pile != nil {
            Section {
                NoteListView(
                    fetchPage: { page in
                        let r = try await state.client.pileNotesPaged(
                            id: pileId,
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
            }
        }
        .listStyle(.plain)
        .dsListContentMargin()
        .listSectionSeparator(.hidden)
        .background {
            EntityKeyboardScope(
                editing: editor.editing,
                onEdit: { editor.begin() },
                onSave: saveEdit,
                onExitEdit: { editor.cancel() },
                onToggleStar: toggleStar,
                onDelete: { confirmingDelete = true },
                onNewNote: addNote,
                // `v` is a real route (web /pile/:id/notes and back).
                onViewNotes: toggleNotesRoute,
                onNarrow: {
                    router.navigateFilter(
                        piles: [PickOption(id: pileId, name: pile?.name ?? "Pile")],
                        ideas: []
                    )
                }
            )
        }
        .keyboardTextInput(focusedField != nil)
        .navigationTitle(pile.map { titleWithNick($0.name ?? "Pile", nick: nick) } ?? "Pile")
        // Pull-to-refresh (#449); never over a staged edit.
        .refreshable { if !editor.editing { load() } }
        .task {
            if startNotesOnly { notesOnly = true }
            load()
        }
        // Silent 45s poll (#543/#544): header, works, and the
        // time-on-pile totals, skipped while editing,
        // confirming delete, the new-note sheet is up, or a
        // text selection is active.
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

    private var starred: Bool {
        state.pins.contains { $0.type == "pile" && $0.id == pileId }
    }

    private func toggleNotesRoute() {
        router.push(startNotesOnly ? .pile(id: pileId) : .pileNotes(id: pileId))
    }

    /// The pile fetch gates Missing (404 only); works, notes
    /// and time totals load independently behind it — a failure
    /// there must not take down the whole pile page (#403).
    private func load() {
        Task {
            do {
                let p = try await state.client.pile(id: pileId)
                await MainActor.run {
                    pile = p
                    editor.load(PileDraft(p))
                    loaded = true
                    missing = false
                    error = nil
                }
            } catch {
                await MainActor.run {
                    loaded = true
                    if isNotFoundError(error) { missing = true }
                    else { self.error = "Load failed: \(describe(error))" }
                }
                return
            }
            let fetched = await state.nick(type: "pile", id: pileId)
            await MainActor.run { nick = fetched }
            if let w = try? await state.client.pileWorks(id: pileId) {
                await MainActor.run {
                    works = w
                    worksLoaded = true
                    #if os(iOS)
                    PilesWidgetRefresher.cacheWorks(w, forPile: pileId)
                    #endif
                }
            }
            // Notes fetch themselves in the shared list below.
            let tt = (try? await state.client.listTimeEntries(pile: pileId, limit: 1000)) ?? []
            let totals = pileTimeTotals(tt)
            await MainActor.run {
                timeTotals = (totals.total, totals.reading, totals.writing, totals.count)
            }
        }
    }

    /// One silent cycle: the header publishes through the
    /// editor's load path (re-checked not-editing after the
    /// fetch), works on signature, totals on value. Failures
    /// keep stale data and say nothing.
    private func silentLoad() async {
        guard loaded, !missing, let current = pile,
              let fresh = try? await state.client.pile(id: pileId)
        else { return }
        guard !editor.editing else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            pile = fresh
            editor.load(PileDraft(fresh))
        }
        if let w = try? await state.client.pileWorks(id: pileId),
           silentShouldPublish(old: silentContentSignature(works),
                               new: silentContentSignature(w)) {
            works = w
            worksLoaded = true
            #if os(iOS)
            PilesWidgetRefresher.cacheWorks(w, forPile: pileId)
            #endif
        }
        let tt = (try? await state.client.listTimeEntries(pile: pileId, limit: 1000)) ?? []
        let totals = pileTimeTotals(tt)
        let freshTotals = (totals.total, totals.reading, totals.writing, totals.count)
        if timeTotals.map({ [$0.total, $0.reading, $0.writing, $0.count] })
            != [freshTotals.0, freshTotals.1, freshTotals.2, freshTotals.3] {
            timeTotals = freshTotals
        }
    }

    private func saveEdit() {
        guard editor.editing, let current = pile else { return }
        let draft = editor.values
        let body = draft.updateBody(comparedTo: editor.saved)
        Task {
            do {
                try await state.client.updatePile(id: pileId, body: body)
                await MainActor.run {
                    pile = draft.applied(to: current)
                    editor.markSaved()
                    error = nil
                }
            } catch {
                await MainActor.run { self.error = "Save failed — still editing: \(describe(error))" }
            }
        }
    }

    private func addNote() {
        Task {
            do {
                let created = try await state.client.createNote()
                guard let id = created._id else { return }
                _ = try await state.client.addPileToNote(noteId: id, pileId: pileId)
                await MainActor.run { newNoteId = id; showingNewNote = true }
            } catch {
                await MainActor.run { self.error = "Could not create note — retry." }
            }
        }
    }

    private func deletePile() {
        Task {
            do {
                try await state.client.deletePile(id: pileId)
                dismissToHome(router: router)
            } catch {
                await MainActor.run { self.error = "Delete failed — retry." }
            }
        }
    }

    private func toggleStar() {
        if starred {
            state.queueUnpin(type: "pile", id: pileId)
        } else {
            state.queuePin(type: "pile", id: pileId,
                           label: pile?.name, href: "/pile/\(pileId)")
        }
    }
}

private extension Work {
    var stableId: String { _id ?? ["w", name].compactMap { $0 }.joined(separator: "|") }
}

private extension Note {
    var stableId: String { _id ?? ["n", title, text].compactMap { $0 }.joined(separator: "|") }
}
