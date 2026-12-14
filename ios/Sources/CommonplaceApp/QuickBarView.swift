import SwiftUI
import CommonplaceKit
#if os(macOS)
import AppKit

/// Single-line AppKit field for the quick bar on Mac. SwiftUI's
/// TextField on macOS swallows Escape, Backspace-on-empty, arrows
/// and Return in its field editor before `.onKeyPress` can see
/// them — the pill could not be removed and Enter never opened a
/// chosen suggestion (#423, #424, #426). The field-editor delegate
/// hook (`control(_:textView:doCommandBy:)`) is where those
/// commands can reliably be intercepted, the same mechanism
/// MacMultilineField uses for Tab. iOS keeps the SwiftUI field.
private struct MacQuickBarField: NSViewRepresentable {
    @Binding var text: String
    var onSubmit: () -> Void
    var onEscape: () -> Void
    var onDeleteEmpty: () -> Bool
    var onMove: (Int) -> Void
    var onTab: (Bool) -> Bool
    var onToggleQuickBar: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSTextField {
        let field = NSTextField()
        field.delegate = context.coordinator
        field.isBordered = false
        field.isBezeled = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.font = .systemFont(ofSize: 16)
        field.stringValue = text
        field.cell?.isScrollable = true
        field.cell?.wraps = false
        field.setAccessibilityIdentifier(A11yID.quickBarField)
        DispatchQueue.main.async { field.window?.makeFirstResponder(field) }
        return field
    }

    func updateNSView(_ field: NSTextField, context: Context) {
        context.coordinator.parent = self
        if field.stringValue != text {
            field.stringValue = text
        }
        if field.window?.firstResponder !== field.currentEditor() && field.window?.firstResponder !== field {
            DispatchQueue.main.async { field.window?.makeFirstResponder(field) }
        }
    }

    final class Coordinator: NSObject, NSTextFieldDelegate {
        var parent: MacQuickBarField
        init(_ parent: MacQuickBarField) { self.parent = parent }

        func controlTextDidChange(_ obj: Notification) {
            guard let field = obj.object as? NSTextField else { return }
            parent.text = field.stringValue
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
            switch commandSelector {
            case #selector(NSResponder.cancelOperation(_:)):
                parent.onEscape()
                return true
            case #selector(NSResponder.deleteBackward(_:)):
                return parent.text.isEmpty && parent.onDeleteEmpty()
            case #selector(NSResponder.moveDown(_:)):
                parent.onMove(1)
                return true
            case #selector(NSResponder.moveUp(_:)):
                parent.onMove(-1)
                return true
            case #selector(NSResponder.insertTab(_:)):
                return parent.onTab(false)
            case #selector(NSResponder.insertBacktab(_:)):
                return parent.onTab(true)
            case #selector(NSResponder.insertNewline(_:)):
                parent.onSubmit()
                return true
            case #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)):
                // Ctrl+O (keyCode 31) inside the field toggles the
                // bar shut, like the web's document handler.
                if let event = NSApp.currentEvent, event.keyCode == 31,
                   event.modifierFlags.intersection([.control, .command, .option]) == .control {
                    parent.onToggleQuickBar()
                    return true
                }
                parent.onSubmit()
                return true
            default:
                return false
            }
        }
    }
}
#endif

/// The quick bar — the web's Ctrl+O search bar, in the window: a dim
/// backdrop and a top-anchored card, never a sheet. The card's top
/// edge (the input row) sits 30% down the window and does not move
/// as suggestions come and go; the list grows downward below it.
/// Keyword modifiers work
/// like the site's: type `auth`, `idea`, `work`, `read`, `scan`, `pile` (or
/// `note`, `find`, `list`) and the word becomes a pill; suggestions run
/// for entity keywords. Enter applies the web's rules in web order
/// (U10): an arrow-chosen suggestion wins, `note` creates (even
/// empty), direct/view commands match the raw text exactly (view
/// commands set the view and close — no navigation), then entity
/// Enter re-fetches suggestions and opens an exact name match
/// (`read` exact → the read page) or lands on the category find;
/// a nick opens its entity; anything else searches. Esc backs out
/// of a keyword, then closes. Choosing something navigates the main
/// window; it does not open another one.
struct QuickBarView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var modifier = ""
    @State private var typedText = ""
    @State private var searchError = ""
    // Entity suggestions run on the shared autocomplete core
    // (plan §2.4/U3, `.legacy` profile): the engine owns matches,
    // debounce, stale-cancellation and the highlight; the shared
    // PickOption carries the years subtitle.
    @StateObject private var engine = AutocompleteEngine(profile: .legacy)
    /// True once the user arrows to a suggestion (web: focus on an
    /// autocomplete option). Only then does Enter pick that row —
    /// the engine's default first-row highlight never does (U10).
    @State private var highlightChosen = false
    @FocusState private var focused: Bool

    private static let keywordModifiers = ["auth", "find", "idea", "list", "note", "pile", "work", "read", "scan"]
    private static let entityModifiers = ["auth", "idea", "work", "read", "pile", "scan"]

    /// The bar is always being typed in while it is open; on Mac
    /// the AppKit field has no SwiftUI focus state to report.
    private var fieldIsEditing: Bool {
        #if os(macOS)
        return true
        #else
        return focused
        #endif
    }

    private var dbType: String? {
        switch modifier {
        case "auth": return "auth"
        case "idea": return "idea"
        case "work", "read", "scan": return "work"
        case "pile": return "pile"
        default: return nil
        }
    }

    var body: some View {
            GeometryReader { geo in
                ZStack(alignment: .top) {
                    Color.black.opacity(0.35)
                        .ignoresSafeArea()
                        .onTapGesture { close() }
                    VStack(spacing: 0) {
                        bar
                        if !searchError.isEmpty {
                            Text(searchError)
                                .font(DS.ui(12)).foregroundStyle(DS.danger)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, 2).padding(.horizontal, DS.Space.md)
                        }
                        if dbType != nil && (!engine.matches.isEmpty || canCreateSuggestion) {
                            suggestionsList
                        }
                    }
                    .padding(10)
                    .frame(width: min(720, geo.size.width * 0.9))
                    // Web quick-bar surface: page background, r6,
                    // shadow 0 12 32 rgba(0,0,0,.12) (SwiftUI radius
                    // is roughly half the CSS blur).
                    .background(DS.background)
                    .overlay(RoundedRectangle(cornerRadius: DS.Radius.focusRing).stroke(DS.hairline, lineWidth: 1))
                    .clipShape(RoundedRectangle(cornerRadius: DS.Radius.focusRing))
                    .shadow(color: .black.opacity(0.12), radius: 16, x: 0, y: 12)
                    // Top-anchored like the web: the input row sits
                    // 30% down and stays put however many rows show.
                    .padding(.top, geo.size.height * 0.30)
                }
            }
            #if os(iOS)
            .toolbar(.hidden, for: .navigationBar)
            #endif
        .task { focused = true }
        .onDisappear { engine.cancel() }
        // No highlightChosen reset on matches change: the debounced
        // fetch landing after an arrow press used to silently
        // un-choose the row, so Enter fell through to exact-match
        // or category find instead of opening it (#424). Typing
        // already resets the choice in onTextChange.
        // Search-bar scope (U4 router): arrows/Return/Backspace
        // and real Escape stay field-local above (the focused
        // field sees keys first, like the web); this registration
        // carries the Cmd+./Ctrl+[ escape-alias path through the
        // router and puts the scope in Help's live context.
        .keyboardTextInput(fieldIsEditing)
        .keyboardScope(.searchBar) { chord in
            guard chord == .escape else { return false }
            escape()
            return true
        }
    }

    /// Leaving a keyword pill: the word goes back into the field
    /// as plain text (web searchBack). Shared by Escape,
    /// Backspace-on-empty, and the pill's × (#423).
    private func popModifier() {
        typedText = modifier
        modifier = ""
        engine.reset()
    }

    private var bar: some View {
        HStack(spacing: 0) {
            if !modifier.isEmpty {
                HStack(spacing: 2) {
                    Text(modifier.uppercased())
                        .font(DS.ui(12, weight: .semibold))
                        .tracking(0.5)
                    Button { popModifier() } label: {
                        Text("×").font(DS.ui(12, weight: .semibold))
                    }
                    .buttonStyle(.plain)
                    .dsHandCursor()
                    .help("Remove \(modifier) (Backspace or Escape)")
                    .accessibilityLabel("Remove \(modifier)")
                }
                .foregroundStyle(DS.accent)
                .padding(.horizontal, DS.Space.sm).padding(.vertical, 2)
                .background(DS.accentSoft)
                .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
            }
            #if os(macOS)
            MacQuickBarField(
                text: $typedText,
                onSubmit: { execute() },
                onEscape: { escape() },
                onDeleteEmpty: {
                    guard !modifier.isEmpty else { return false }
                    popModifier()
                    return true
                },
                onMove: { move($0) },
                onTab: { backward in
                    guard suggestionRowCount > 0 else { return false }
                    tabMove(backward: backward)
                    return true
                },
                onToggleQuickBar: { close() }
            )
            .frame(maxWidth: .infinity)
            .padding(.horizontal, DS.Space.buttonPadH)
            .onChange(of: typedText) { onTextChange() }
            #else
            TextField("", text: $typedText)
                .accessibilityIdentifier(A11yID.quickBarField)
                .textFieldStyle(.plain)
                .font(DS.ui(16))
                .focused($focused)
                .dsNoAutofill()
                .padding(.horizontal, DS.Space.buttonPadH)
                .onChange(of: typedText) { onTextChange() }
                .onSubmit { execute() }
                // Web Tab moves DOM focus into the option buttons
                // (panel rows are unfocusable; field keeps focus).
                // First Tab chooses the highlight; further Tabs
                // cycle with wraparound. The phases form (not
                // the exact-key form) so Shift is visible for
                // Shift+Tab going backwards.
                .onKeyPress(phases: .down) { press in
                    guard press.key == .tab, suggestionRowCount > 0 else { return .ignored }
                    tabMove(backward: press.modifiers.contains(.shift))
                    return .handled
                }
                .onKeyPress(.downArrow) { move(1); return .handled }
                .onKeyPress(.upArrow) { move(-1); return .handled }
                .onKeyPress(.escape) { escape(); return .handled }
                .onKeyPress(.delete) {
                    if typedText.isEmpty && !modifier.isEmpty {
                        popModifier()
                        return .handled
                    }
                    return .ignored
                }
            #endif
            Button { close() } label: {
                Text("×").font(DS.ui(14)).foregroundStyle(DS.muted.opacity(0.6))
            }
            .buttonStyle(DSButtonStyle(size: .labelOnly))
            .accessibilityIdentifier(A11yID.quickBarClose)
            .padding(.horizontal, DS.Space.sm)
        }
        .frame(height: DS.Space.topbarHeight)
        .overlay(alignment: .bottom) { Rectangle().fill(DS.hairline).frame(height: 1) }
    }

    /// Option-list heading and create-row wording per entity
    /// modifier (web SearchBar groupForModifier).
    private var groupLabels: (group: String, singular: String)? {
        switch modifier {
        case "auth": return ("Authors", "author")
        case "idea": return ("Ideas", "idea")
        case "work", "read", "scan": return ("Works", "work")
        case "pile": return ("Piles", "pile")
        default: return nil
        }
    }

    // The shared autocomplete panel, in-flow inside the card (the
    // card itself is the overlay; web SearchBar's list sits the
    // same way), under its group heading (web `.group-label`).
    // Hover syncs the highlight via the engine.
    private var suggestionsList: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let groupLabels {
                Text(groupLabels.group.uppercased())
                    .font(DS.ui(DS.FontSize.xs, weight: .semibold))
                    .tracking(DS.FontSize.xs * 0.06)
                    .foregroundStyle(DS.faint)
                    .padding(.horizontal, DS.Space.buttonPadH)
                    .padding(.top, DS.Space.buttonPadH)
                    .padding(.bottom, DS.Space.xs)
            }
            AutocompletePanel(
                entries: engine.matches,
                highlighted: engine.highlighted,
                createLabel: canCreateSuggestion ? trimmedText : nil,
                createText: canCreateSuggestion
                    ? groupLabels.map { "Create \($0.singular) '\(trimmedText)'" }
                    : nil,
                metaTrailing: true,
                rowIdentifier: A11yID.quickBarSuggestion,
                onPick: { pick($0) },
                onCreate: { createEntity(name: trimmedText) },
                // Hover is selection, not decoration: if the row under
                // the pointer is highlighted, Enter must open that row.
                onHover: { engine.highlighted = $0; highlightChosen = true }
            )
        }
        .padding(.top, DS.Space.xs)
    }

    private var trimmedText: String {
        typedText.trimmingCharacters(in: .whitespaces)
    }

    /// Legacy create row: shown for any non-empty text that is not a
    /// case-sensitive exact match (web Autocomplete, §2.4).
    private var canCreateSuggestion: Bool {
        dbType != nil && !trimmedText.isEmpty &&
            !engine.matches.contains { $0.name == trimmedText }
    }

    private var suggestionRowCount: Int {
        engine.matches.count + (canCreateSuggestion ? 1 : 0)
    }

    private func close() { state.quickBarOpen = false }

    private func escape() {
        if !modifier.isEmpty {
            popModifier()
        } else {
            close()
        }
    }

    private func move(_ delta: Int) {
        let next = quickBarArrowHighlight(
            current: engine.highlighted,
            delta: delta,
            count: suggestionRowCount,
            chosen: highlightChosen
        )
        highlightChosen = next.chosen
        engine.highlighted = next.highlighted
        if suggestionRowCount > 0 { engine.isOpen = true }
    }

    /// Web Tab focus semantics (Autocomplete.tsx): Tab enters the
    /// option list, further Tabs cycle with wraparound (Shift+Tab
    /// backwards), Enter picks the focused row. Native rows are
    /// unfocusable, so the highlight plays the focused row and Enter
    /// still picks it via `highlightChosen`; arrows clamp as before.
    private func tabMove(backward: Bool) {
        let count = suggestionRowCount
        guard count > 0 else { return }
        if !highlightChosen {
            highlightChosen = true
            engine.highlighted = backward ? count - 1 : 0
            engine.isOpen = true
            return
        }
        let delta = backward ? -1 : 1
        engine.highlighted = (engine.highlighted + delta + count) % count
        engine.isOpen = true
    }

    private func onTextChange() {
        searchError = ""
        highlightChosen = false
        if modifier.isEmpty {
            let lower = typedText.lowercased()
            if Self.keywordModifiers.contains(lower) {
                modifier = lower
                typedText = ""
                engine.reset()
                return
            }
        }
        refreshSuggestions()
    }

    private func refreshSuggestions() {
        guard let type = dbType else { engine.reset(); return }
        let client = state.client
        engine.schedule(query: typedText) { q in
            await Self.fetchOptions(client: client, type: type, query: q)
        }
    }

    private static func fetchOptions(client: APIClient, type: String, query q: String) async -> [PickOption] {
        switch type {
        case "auth":
            return ((try? await client.autocompleteAuthors(q)) ?? [])
                .compactMap { a in a._id.map { PickOption(id: $0, name: a.name ?? "", subtitle: yearsLabel(a)) } }
        case "idea":
            return ((try? await client.autocompleteIdeas(q)) ?? [])
                .compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "", subtitle: yearsLabel(i)) } }
        case "work":
            return ((try? await client.autocompleteWorks(q)) ?? [])
                .compactMap { w in w._id.map { PickOption(id: $0, name: w.name ?? "") } }
        case "pile":
            return ((try? await client.autocompletePiles(q)) ?? [])
                .compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "", subtitle: yearsLabel(p)) } }
        default:
            return []
        }
    }

    private func pick(_ option: PickOption) {
        if modifier == "scan" {
            openScan(workId: option.id)
        } else if modifier == "read" {
            navigate(type: "read", id: option.id)
        } else if let type = dbType {
            navigate(type: type, id: option.id)
        }
    }

    /// `scan <work>` opens the work page with its native page
    /// capture already up; the review itself still lives on the
    /// web, which the scan flow hands off to when pages land.
    private func openScan(workId: String) {
        close()
        router.navigate(to: .scan(workId: workId))
    }

    private func createEntity(name: String) {
        guard let type = dbType else { return }
        let forScan = modifier == "scan"
        Task {
            do {
                let id: String?
                switch type {
                case "auth": id = try await state.client.createAuthor(name: name)._id
                case "idea": id = try await state.client.createIdea(name: name)._id
                case "work": id = try await state.client.createWork(name: name)._id
                case "pile": id = try await state.client.createPile(name: name)._id
                default: id = nil
                }
                // Web handleCreate lands on the record's own page
                // ('/' + dbType), even for the `read` modifier.
                if let id {
                    await MainActor.run {
                        if forScan { openScan(workId: id) }
                        else { navigate(type: type, id: id) }
                    }
                }
            } catch { await MainActor.run { searchError = "Could not create that." } }
        }
    }

    /// Web navigation, in app terms: the bar closes FIRST, then
    /// the router shows the entity in the main window — on every
    /// platform, and `editFirst` rides along on Mac too (U5).
    private func navigate(type: String, id: String, editFirst: Bool = false) {
        let route: Route
        switch type {
        case "note": route = .note(id: id, editFirst: editFirst)
        case "pile": route = .pile(id: id)
        case "work": route = .work(id: id)
        case "read": route = .read(workId: id)
        case "idea": route = .idea(id: id)
        case "auth", "author": route = .author(id: id)
        default: return
        }
        close()
        router.navigate(to: route)
    }

    private func navigate(to route: Route) {
        close()
        router.navigate(to: route)
    }

    private func find(_ query: String, category: String? = nil) {
        navigate(to: .find(query: query, category: category))
    }

    /// Web `handleExecute`, branch for branch (site/SearchBar.tsx).
    private func execute() {
        // An arrow-chosen row (or the create row) wins, like Enter
        // on a focused web autocomplete option. Without that, the
        // default first-row highlight is never picked (U10).
        if dbType != nil && highlightChosen {
            if engine.matches.indices.contains(engine.highlighted) {
                pick(engine.matches[engine.highlighted]); return
            }
            if engine.highlighted == engine.matches.count && canCreateSuggestion {
                createEntity(name: trimmedText); return
            }
        }
        let rawText = typedText
        let text = trimmedText
        let normalized = text.lowercased()

        // `note` creates from the raw text — even when it's empty.
        if modifier == "note" {
            Task {
                do {
                    let note = try await state.client.createNote(title: rawText)
                    if let id = note._id {
                        await MainActor.run { navigate(type: "note", id: id, editFirst: true) }
                    }
                } catch { await MainActor.run { searchError = "Could not create the note." } }
            }
            return
        }
        if modifier == "find" {
            guard !text.isEmpty else { return }
            find(text)
            return
        }
        if modifier.isEmpty && normalized == "logout" {
            Task {
                try? await state.client.logout()
                await MainActor.run { state.isSignedIn = false; close() }
            }
            return
        }
        // Direct commands match the raw text, case-sensitively.
        if modifier.isEmpty, let route = quickBarDirectRoute(rawText: rawText) {
            navigate(to: route)
            return
        }
        if modifier == "list" && (normalized == "pile" || normalized == "piles") {
            navigate(to: .piles)
            return
        }
        // View commands (raw, any modifier): set the view, close,
        // and stay put — the web never navigates for these.
        if let mode = quickBarViewMode(rawText: rawText) {
            UserDefaults.standard.set(mode, forKey: "notesViewMode")
            close()
            return
        }
        if let type = dbType {
            guard !text.isEmpty else { return }
            openOrSearchEntity(type: type, text: text)
            return
        }
        guard !text.isEmpty else { return }
        if isNickShape(text) {
            Task {
                do {
                    let lookup = try await state.client.nickLookup(text)
                    await MainActor.run {
                        switch resolveNick(text, lookup: lookup) {
                        case .resolved(let route):
                            navigate(to: route)
                        case .retired(let key, let name, let retiredAt):
                            searchError = retiredNickMessage(key: key, name: name, retiredAt: retiredAt)
                        case .notANick, .invalid, .notFound:
                            searchError = "Nick not found"
                        }
                    }
                } catch { await MainActor.run { searchError = "Nick not found" } }
            }
            return
        }
        find(text)
    }

    /// Web `openOrSearchEntity`: a FRESH suggestion fetch (never
    /// the possibly-stale dropdown contents); an exact name opens
    /// the record — `read` exact on its read page — and anything
    /// else lands on the category find (`read` non-exact → work).
    private func openOrSearchEntity(type: String, text: String) {
        let modifier = self.modifier
        let client = state.client
        Task {
            let options = await Self.fetchOptions(client: client, type: type, query: text)
            let exactId = quickBarExactMatchId(
                options.map { (id: $0.id, name: $0.name) }, text: text)
            await MainActor.run {
                if let exactId {
                    if modifier == "scan" { openScan(workId: exactId) }
                    else { navigate(type: modifier == "read" ? "read" : type, id: exactId) }
                } else {
                    find(text, category: type)
                }
            }
        }
    }
}
