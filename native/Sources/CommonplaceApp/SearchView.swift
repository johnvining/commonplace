import SwiftUI
import CommonplaceKit

/// The Search section's root: an entry field only (plan U10 —
/// Find is a route value, not an in-page search). Submitting runs
/// the web's destinations: a nick-shaped term goes straight to
/// nick resolution (which replace-redirects, or explains a
/// retired nick), a typed `auth:`/`work:`/… modifier picks the
/// find category, and anything else opens the unified find.
/// Results live on `FindView`; coming back here keeps the query.
struct SearchView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var query = ""
    @FocusState private var fieldFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(DS.ui(13)).foregroundStyle(DS.faint)
                TextField("Search or paste a nick", text: $query)
                    .textFieldStyle(.plain)
                    .font(DS.ui(14))
                    .focused($fieldFocused)
                    .onSubmit { submit() }
                    .task { consumeFindRequest() }
                    .onChange(of: router.findRequest) { consumeFindRequest() }
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(DS.faint)
                    }
                    .buttonStyle(.plain)
                    .dsHandCursor()
                    .accessibilityLabel("Clear search")
                }
                DSButton(title: "Search", submit: true) { submit() }
                    .disabled(query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding(.horizontal, DS.Space.buttonPadH)
            .padding(.vertical, DS.Space.md)
            .background(DS.surface)
            .overlay(RoundedRectangle(cornerRadius: DS.Radius.focusRing).stroke(DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.focusRing))

            Text("Search everything, or paste a nick like n123456. Prefix with auth:, work:, idea:, pile: or note: to search one kind.")
                .font(DS.ui(12)).foregroundStyle(DS.muted)
                .textSelection(.enabled)
            Spacer()
        }
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.vertical, DS.Space.md)
        .navigationTitle("Search")
        .keyboardTextInput(fieldFocused)
        .task { fieldFocused = true }
    }

    /// Split a leading `auth:`/`note:`/… modifier off the query.
    private func parseModifier(_ q: String) -> (type: String?, term: String) {
        let known = ["auth", "find", "idea", "list", "note", "pile", "work", "read"]
        for k in known where q.lowercased().hasPrefix("\(k):") {
            return (k, String(q.dropFirst(k.count + 1)).trimmingCharacters(in: .whitespaces))
        }
        return (nil, q)
    }

    /// The find category a typed modifier names (nil = unified).
    private func category(for modifier: String?) -> String? {
        switch modifier {
        case "auth": return "auth"
        case "work", "read": return "work"
        case "idea": return "idea"
        case "pile": return "pile"
        case "note": return "notes"
        default: return nil
        }
    }

    private func submit() {
        let raw = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return }
        let (modifier, term) = parseModifier(raw)
        guard !term.isEmpty else { return }
        if modifier == nil && isNickShape(term) {
            router.push(.noteByNick(term))
            return
        }
        openFind(query: term, category: category(for: modifier))
    }

    /// The router's `find` route (QuickBar, deep links) lands
    /// here: show the query in the field and open its page.
    private func consumeFindRequest() {
        guard let request = router.findRequest else { return }
        router.findRequest = nil
        query = request.category.map { "\($0): \(request.query)" } ?? request.query
        openFind(query: request.query, category: request.category)
    }

    private func openFind(query: String, category: String?) {
        let route = Route.find(query: query, category: category)
        if router.currentStack.last == route { return }
        router.push(route)
    }
}

// MARK: - Find (web /find/:search/:category?)

/// One find, as a route value (query + category, no editable
/// field — a new search is a new route). The unified page (no
/// category) runs the unified search at 50 with replace-paging
/// at 20, `[`/`]` page keys, `v` into the tag-notes category, and
/// keyboard focus on the first result. Category pages reuse the
/// shared lists: notes as a taggable NoteList (unified search at
/// 200), works/ideas/authors as browse lists with counts, piles
/// as a plain browse list.
struct FindView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let query: String
    var category: String? = nil

    private static let pageSize = 20

    @State private var results: [UnifiedSearchItem]? = nil
    @State private var page = 1
    @State private var loadError: String? = nil
    @State private var openPassage: OpenPdfTarget? = nil
    @FocusState private var focusedRow: String?
    @AppStorage("notesViewMode") private var storedMode = "full"

    @State private var works: [Work]? = nil
    @State private var authors: [Author]? = nil
    @State private var ideas: [Idea]? = nil
    @State private var piles: [Pile]? = nil

    /// Web only branches on the five category literals; any other
    /// category falls through to the unified page.
    private var isUnified: Bool {
        guard let category else { return true }
        return !["notes", "work", "idea", "auth", "pile"].contains(category)
    }

    private var categorySubtitle: String? {
        switch category {
        case "notes": return "Notes"
        case "work": return "Works"
        case "idea": return "Ideas"
        case "auth": return "Authors"
        case "pile": return "Piles"
        default: return nil
        }
    }

    var body: some View {
        Group {
            if isUnified {
                unifiedBody
            } else if category == "notes" {
                notesCategoryBody
            } else {
                entityCategoryBody
            }
        }
        .navigationTitle("Find: \(query)")
        .sheet(item: $openPassage) { target in
            PdfReaderView(
                pdfId: target.pdfId, page: target.page,
                title: target.title, workId: target.workId,
                highlightId: target.highlightId)
                .environmentObject(state)
                #if os(macOS)
                .frame(minWidth: 640, minHeight: 720)
                #endif
        }
        // Web Find registers its keys in the entity-page scope:
        // [ / ] page, v opens the tag-notes category (unified
        // page only, and only when a note is among the results).
        .keyboardScope(.entityPage, isActive: isUnified) { chord in
            guard results != nil else { return false }
            if chord == .plain("[") { setPage(page - 1); return true }
            if chord == .plain("]") { setPage(page + 1); return true }
            if chord == .plain("v") && hasNotes {
                router.push(.find(query: query, category: "notes"))
                return true
            }
            return false
        }
    }

    // MARK: headers

    private var header: some View {
        VStack(alignment: .leading, spacing: DS.Space.xxs) {
            Text(query)
                .font(DS.pageTitle())
                .foregroundStyle(DS.ink)
                .textSelection(.enabled)
            if let categorySubtitle {
                Text(categorySubtitle)
                    .font(DS.ui(DS.FontSize.xl)).foregroundStyle(DS.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.top, DS.Space.md)
        .padding(.bottom, DS.Space.sm)
    }

    // MARK: unified page

    private var totalPages: Int {
        guard let results, !results.isEmpty else { return 0 }
        return Int(ceil(Double(results.count) / Double(Self.pageSize)))
    }

    private var pageItems: [UnifiedSearchItem] {
        guard let results else { return [] }
        let start = (page - 1) * Self.pageSize
        guard start < results.count else { return [] }
        return Array(results[start..<min(start + Self.pageSize, results.count)])
    }

    private var hasNotes: Bool {
        results?.contains { $0.type == "note" } == true
    }

    private var unifiedBody: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                header
                if results == nil && loadError == nil {
                    LoadStateView(state: .loading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                }
                if let loadError {
                    LoadStateView(state: .error(loadError), retry: { Task { await loadUnified() } })
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                }
                if let results {
                    if results.isEmpty {
                        Text("No results for \"\(query)\"")
                            .font(DS.ui(13)).foregroundStyle(DS.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, DS.Space.contentMargin)
                            .padding(.vertical, DS.Space.sm)
                    } else {
                        if hasNotes {
                            HStack {
                                DSButton(title: "Tag notes in these results", shortcut: "v") {
                                    router.push(.find(query: query, category: "notes"))
                                }
                                Spacer()
                            }
                            .padding(.horizontal, DS.Space.contentMargin)
                            .padding(.bottom, DS.Space.sm)
                        }
                        ForEach(pageItems, id: \.stableId) { entry in
                            resultRow(entry)
                        }
                        if totalPages > 1 { pager }
                    }
                }
            }
        }
        .iosPullToRefresh { await loadUnified() }
        .task { await loadUnified() }
    }

    private var pager: some View {
        HStack(spacing: DS.Space.md) {
            DSIconButton(systemImage: "chevron.left", label: "Previous page", shortcut: "[") {
                setPage(page - 1)
            }
            .disabled(page == 1)
            Text("p. \(page) of \(totalPages)")
                .font(DS.ui(12)).foregroundStyle(DS.muted).tabularDigits()
            DSIconButton(systemImage: "chevron.right", label: "Next page", shortcut: "]") {
                setPage(page + 1)
            }
            .disabled(page == totalPages)
            Spacer()
        }
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.vertical, DS.Space.sm)
    }

    private func setPage(_ newPage: Int) {
        guard totalPages > 0 else { return }
        let clamped = min(max(1, newPage), totalPages)
        guard clamped != page else { return }
        page = clamped
        focusFirstResult()
    }

    /// Web focuses the first result link whenever results arrive
    /// or the page turns (#310): keyboard work starts there.
    private func focusFirstResult() {
        focusedRow = pageItems.first.map(rowId)
    }

    private func rowId(_ entry: UnifiedSearchItem) -> String { entry.stableId }

    private func loadUnified() async {
        loadError = nil
        do {
            let rows = try await state.client.unifiedSearch(query: query, limit: 50)
            results = rows
            page = 1
            focusFirstResult()
        } catch {
            loadError = "Search failed: \(describe(error))"
        }
    }

    @ViewBuilder
    private func resultRow(_ entry: UnifiedSearchItem) -> some View {
        if let passage = entry.pdfPassage {
            pdfPassageRow(entry, passage: passage)
        } else if entry.type == "note", let note = entry.note, let id = note._id {
            HairlineRow(isSelected: focusedRow == rowId(entry)) {
                router.push(.note(id: id, editFirst: false))
            } content: {
                NoteResultRow(note: note, highlight: query, semantic: entry.item?._semantic == true)
            }
            .focusable()
            .focused($focusedRow, equals: rowId(entry))
            .onKeyPress(.return) { router.push(.note(id: id, editFirst: false)); return .handled }
        } else if let id = entry.itemId, let route = route(for: entry.type, id: id) {
            HairlineRow(isSelected: focusedRow == rowId(entry)) {
                router.push(route)
            } content: {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: typeIcon(entry.type))
                        .font(DS.ui(13)).foregroundStyle(DS.muted)
                        .frame(width: 16, height: 16)
                    entityLine(entry)
                        .font(DS.ui(DS.FontSize.lg))
                        .foregroundStyle(DS.ink)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let type = entry.type {
                        StarButton(
                            starred: state.pins.contains(where: { $0.type == type && $0.id == id }),
                            variant: .compact, showLabel: false
                        ) {
                            if state.pins.contains(where: { $0.type == type && $0.id == id }) {
                                state.queueUnpin(type: type, id: id)
                            } else {
                                state.queuePin(type: type, id: id, label: entry.displayName, href: route.path)
                            }
                        }
                    }
                }
            }
            .wornBackground(openCount: entry.item?.openCount)
            .focusable()
            .focused($focusedRow, equals: rowId(entry))
            .onKeyPress(.return) { router.push(route); return .handled }
        }
    }

    /// A passage from an attached PDF's text layer (#484/#485),
    /// in the server's ranking among the notes — never re-sorted
    /// or sectioned. Web row: document icon, authors, italic work
    /// title (or filename), year, p. N, semantic marker, snippet.
    /// Tapping opens the PDF at that page.
    @ViewBuilder
    private func pdfPassageRow(_ entry: UnifiedSearchItem, passage: UnifiedSearchItem.PdfPassage) -> some View {
        let open = {
            openPassage = OpenPdfTarget(
                pdfId: passage.pdfId,
                page: passage.page,
                title: passage.work?.name ?? passage.filename)
        }
        HairlineRow(isSelected: focusedRow == rowId(entry), action: open) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "doc.text")
                    .font(DS.ui(13)).foregroundStyle(DS.muted)
                    .frame(width: 16, height: 16)
                VStack(alignment: .leading, spacing: 2) {
                    pdfPassageLine(passage)
                        .font(DS.ui(DS.FontSize.lg))
                        .foregroundStyle(DS.ink)
                        .lineLimit(1)
                    if let snippet = passage.snippet, !snippet.isEmpty {
                        highlighted(snippet)
                            .font(DS.ui(DS.FontSize.md))
                            .foregroundStyle(DS.muted)
                            .lineLimit(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if passage.semantic {
                    Text("~")
                        .font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.muted)
                        .help("Semantic match")
                        .accessibilityLabel("Semantic match")
                }
            }
        }
        .focusable()
        .focused($focusedRow, equals: rowId(entry))
        .onKeyPress(.return) { open(); return .handled }
    }

    private func pdfPassageLine(_ passage: UnifiedSearchItem.PdfPassage) -> Text {
        var line = Text("")
        let authors = joinAuthorNames(passage.work?.authors)
        if !authors.isEmpty { line = highlighted(authors) + Text(", ") }
        line = line + highlighted(passage.work?.name ?? passage.filename ?? "(unnamed PDF)").italic()
        if let year = passage.work?.year { line = line + Text(" \(formatYear(year))") }
        return line + Text(" p. \(passage.page)")
    }

    /// Web UnifiedResult's one-liners: works read
    /// "Authors, *Title* year"; the rest are their name. The first
    /// query match in each piece is marked.
    private func entityLine(_ entry: UnifiedSearchItem) -> Text {
        guard let item = entry.item else { return Text(entry.displayName) }
        if entry.type == "work" {
            var line = Text("")
            let authors = joinAuthorNames(item.authors)
            if !authors.isEmpty { line = highlighted(authors) + Text(", ") }
            line = line + highlighted(item.name ?? "").italic()
            if let year = item.year { line = line + Text(" \(formatYear(year))") }
            return line
        }
        return highlighted(item.name ?? entry.displayName)
    }

    /// Web `highlight()`: the first case-insensitive match gets
    /// the accent-soft mark; the rest is plain.
    private func highlighted(_ value: String) -> Text {
        guard !query.isEmpty,
              let range = value.range(of: query, options: .caseInsensitive)
        else { return Text(value) }
        var marked = AttributedString(String(value[range]))
        marked.backgroundColor = DS.accentSoft
        return Text(String(value[..<range.lowerBound])) + Text(marked)
            + Text(String(value[range.upperBound...]))
    }

    private func route(for type: String?, id: String) -> Route? {
        switch type {
        case "note": return .note(id: id, editFirst: false)
        case "work": return .work(id: id)
        case "pile": return .pile(id: id)
        case "idea": return .idea(id: id)
        case "auth", "author": return .author(id: id)
        default: return nil
        }
    }

    private func typeIcon(_ type: String?) -> String {
        switch type {
        case "note": return "note.text"
        case "pile": return "tray.full"
        case "work": return "book"
        case "auth", "author": return "person.2"
        case "idea": return "lightbulb"
        default: return "doc"
        }
    }

    // MARK: notes category (tag notes)

    /// Tagging needs the select circles: keep the chosen view
    /// when it has them, else slim (web #155/#319).
    private var tagViewMode: NoteViewMode {
        let current = NoteViewMode(rawValue: storedMode) ?? .full
        return current.isCompact ? current : .slim
    }

    private var notesCategoryBody: some View {
        VStack(spacing: 0) {
            header
            Text("Select notes (click the circles, or Select All), then add an idea, work, author or pile to all of them.")
                .font(DS.ui(12)).foregroundStyle(DS.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.bottom, DS.Space.sm)
            NoteListView(
                fetchPage: { _ in
                    let rows = try await state.client.unifiedSearch(query: query, limit: 200)
                    return (rows.compactMap(\.note), nil)
                },
                noPaging: true,
                forcedMode: tagViewMode,
                highlight: query
            )
            .id("notes-all-" + query)
        }
    }

    // MARK: entity categories

    private var entityCategoryBody: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                header
                if let loadError {
                    LoadStateView(state: .error(loadError), retry: { Task { await loadCategory() } })
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                } else if category == "work" {
                    if works == nil { loadingRow }
                    WorkBrowseList(works: works) { router.push(.work(id: $0)) }
                } else if category == "idea" {
                    if ideas == nil { loadingRow }
                    IdeaBrowseList(ideas: ideas) { router.push(.idea(id: $0)) }
                } else if category == "auth" {
                    if authors == nil { loadingRow }
                    AuthorBrowseList(authors: authors) { router.push(.author(id: $0)) }
                } else if category == "pile" {
                    if piles == nil { loadingRow }
                    PileBrowseList(piles: piles) { router.push(.pile(id: $0)) }
                }
            }
        }
        .iosPullToRefresh { await loadCategory() }
        .task { await loadCategory() }
    }

    private var loadingRow: some View {
        LoadStateView(state: .loading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)
    }

    /// Web category lists: suggestions with counts for
    /// work/idea/auth, plain suggestions for piles.
    private func loadCategory() async {
        loadError = nil
        do {
            switch category {
            case "work": works = try await state.client.autocompleteWorksWithCounts(query)
            case "idea": ideas = try await state.client.autocompleteIdeasWithCounts(query)
            case "auth": authors = try await state.client.autocompleteAuthorsWithCounts(query)
            case "pile": piles = try await state.client.autocompletePiles(query)
            default: break
            }
        } catch {
            loadError = "Search failed: \(describe(error))"
        }
    }
}

private extension UnifiedSearchItem {
    var stableId: String { "\((type ?? "?")):\(itemId ?? displayName)" }
}

extension View {
    /// Pull-to-refresh, iOS only (#604): mac stays unchanged,
    /// extra refresh hints hidden everywhere else.
    @ViewBuilder
    func iosPullToRefresh(_ action: @escaping () async -> Void) -> some View {
        #if os(iOS)
        refreshable(action: action)
        #else
        self
        #endif
    }
}

/// Sheet identity for opening an attached PDF. A nil page
/// resumes the synced reading position; a page is a deep link.
struct OpenPdfTarget: Identifiable {
    var pdfId: String
    var page: Int?
    var title: String?
    var workId: String?
    var highlightId: String?
    var id: String {
        "\(pdfId):\(page.map(String.init) ?? "resume"):\(highlightId ?? "")"
    }
}
