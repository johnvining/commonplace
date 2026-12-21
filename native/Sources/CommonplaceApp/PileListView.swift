import SwiftUI
import CommonplaceKit

/// All piles (web PileHome: `getAllPiles`, title "Piles", just
/// the list). ScrollView + hairline rows (U5); the shell provides
/// the stack, a row tap pushes the pile route. This screen owns
/// loading; rows come from the dumb PileBrowseList (plan U9).
/// Web PileHome has no search/create — the native extras live in
/// the shell chrome instead of the page (`.searchable` + a
/// toolbar create prompt), kept as a flagged §6.4 decision (U10).
struct PileListView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.dismissSearch) private var dismissSearch
    /// False while this section is mounted-but-hidden in MacRoot
    /// (or an unselected tab): its toolbar must not leak into the
    /// active section's window toolbar. Defaults true elsewhere.
    @Environment(\.isKeyboardScopeActive) private var isActiveSection
    @State private var piles: [Pile]? = nil
    @State private var error: String?
    @State private var query = ""
    @State private var searchTask: Task<Void, Never>?
    @State private var showingCreate = false
    @State private var newName = ""

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                // The toolbar search field is a system search
                // field with no FocusState to bind; report the
                // searchable editing state to the input shield so
                // plain letters cannot fire global shortcuts
                // while filtering piles (#458, same class as #451).
                SearchShieldReader()
                if let error {
                    Text(error).font(DS.ui(12)).foregroundStyle(DS.danger)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                }
                PileBrowseList(piles: piles) { openPile($0) }
            }
        }
        .refreshable { load() }
        .navigationTitle("Piles")
        .searchable(text: $query, prompt: "Search piles")
        .onChange(of: query) { scheduleSearch() }
        .toolbar {
            if isActiveSection {
                ToolbarItem(placement: .primaryAction) {
                    Button { newName = ""; showingCreate = true } label: {
                        Image(systemName: "plus")
                    }
                    .help("New pile")
                    .accessibilityLabel("New pile")
                }
            }
        }
        .alert("New Pile", isPresented: $showingCreate) {
            TextField("Pile name", text: $newName)
            Button("Create") { create() }
                .keyboardShortcut("a", modifiers: .command)
            Button("Cancel", role: .cancel) {}
        }
        .task { load() }
        // Silent 45s poll (#543/#544): unfiltered list only —
        // a live search owns its results — and never while the
        // New Pile alert is up or a pile page covers the list.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: isActiveSection
                            && router.currentStack.isEmpty
                            && query.trimmingCharacters(in: .whitespaces).isEmpty,
                        isConfirming: showingCreate,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
    }

    /// While the search field is active (the list is filtered) a
    /// programmatic push is dropped by the searchable
    /// presentation (#427): dismiss the search first, then push
    /// on the next runloop once it has stood down. The query is
    /// kept, so Back returns to the filtered list.
    private func openPile(_ id: String) {
        if query.isEmpty {
            router.push(.pile(id: id))
        } else {
            dismissSearch()
            Task { @MainActor in router.push(.pile(id: id)) }
        }
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        if q.isEmpty { load(); return }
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
            do {
                let rows = try await state.client.autocompletePiles(q)
                await MainActor.run { piles = rows }
            } catch { await MainActor.run { self.error = "Search failed — retry." } }
        }
    }

    private func create() {
        let name = newName.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return }
        Task {
            do {
                let pile = try await state.client.createPile(name: name)
                await MainActor.run {
                    newName = ""
                    if let id = pile._id { router.push(.pile(id: id)) }
                }
                load()
            } catch {
                await MainActor.run { self.error = "Create failed — retry." }
            }
        }
    }

    private func load() {
        Task {
            do {
                piles = try await state.client.allPiles()
            } catch {
                await MainActor.run { self.error = "Load failed — retry." }
            }
        }
    }

    /// One silent cycle: publish only on change; a failure
    /// keeps the stale list and paints no error.
    private func silentLoad() async {
        guard piles != nil, let fresh = try? await state.client.allPiles()
        else { return }
        if silentShouldPublish(old: piles ?? [], new: fresh) {
            piles = fresh
        }
    }
}

/// Reads the `.searchable` editing state (only valid inside the
/// searchable content) and feeds it to the keyboard router's
/// input shield.
private struct SearchShieldReader: View {
    @Environment(\.isSearching) private var isSearching

    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .keyboardTextInput(isSearching)
    }
}
