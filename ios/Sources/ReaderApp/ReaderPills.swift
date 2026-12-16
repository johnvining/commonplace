import CommonplaceKit
import SwiftUI

/// A compact pill editor for ideas and piles (web PillInput in
/// the highlight bar): chips with remove, a type-to-filter field,
/// Enter adds the first match or creates the typed name.
struct ReaderPillList: View {
    enum Kind { case idea, pile }

    let kind: Kind
    var value: [PopulatedRef]
    var suggestions: (String) async -> [PopulatedRef]
    var onAddExisting: (PopulatedRef) -> Void
    var onCreateNew: (String) -> Void
    var onRemove: (String) -> Void
    var onInteract: () -> Void = {}

    @State private var query = ""
    @State private var matches: [PopulatedRef] = []
    @State private var searchTask: Task<Void, Never>?
    @State private var hoveredMatchId: String?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                ForEach(value, id: \.id) { pill in
                    chip(pill)
                }
                TextField(kind == .idea ? "Add idea" : "Add pile", text: $query)
                    .textFieldStyle(.plain)
                    .font(RDS.ui(13))
                    .autocorrectionDisabled()
                    .focused($focused)
                    .frame(minWidth: 110)
                    .onSubmit { commit() }
                    .onChange(of: query) { _, newValue in scheduleSearch(newValue) }
                    .onTapGesture { onInteract() }
            }
            // Same chrome as ReaderInputModifier, focus included:
            // the field inside is plain, this row is the box.
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(focused ? RDS.surface : RDS.background,
                        in: RoundedRectangle(cornerRadius: 4))
            .overlay(RoundedRectangle(cornerRadius: 4)
                .strokeBorder(focused ? RDS.accent : RDS.hairline, lineWidth: 1))
            if focused, !query.isEmpty, !matches.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(matches, id: \.id) { match in
                        Button {
                            onAddExisting(match)
                            query = ""
                            matches = []
                        } label: {
                            // DS Typeahead row: flat 13px, accent
                            // tint + 2pt left tick when highlighted.
                            HStack(spacing: 8) {
                                Rectangle()
                                    .fill(hoveredMatchId == match.id ? RDS.accent : Color.clear)
                                    .frame(width: 2)
                                Text(match.name ?? match.id)
                                    .font(RDS.ui(13))
                                    .foregroundStyle(RDS.ink)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(hoveredMatchId == match.id ? RDS.accentSoft : Color.clear)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .onHover { hoveredMatchId = $0 ? match.id : nil }
                    }
                }
                .background(RDS.surface, in: RoundedRectangle(cornerRadius: 4))
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(RDS.hairline, lineWidth: 1))
            }
        }
    }

    private func chip(_ pill: PopulatedRef) -> some View {
        HStack(spacing: 3) {
            Text(pill.name ?? pill.id)
                .font(RDS.ui(12))
            Button {
                onRemove(pill.id)
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove \(pill.name ?? pill.id)")
        }
        .foregroundStyle(kind == .pile ? RDS.pile : RDS.ink)
        .padding(.horizontal, 6)
        .frame(height: 19)
        .background(kind == .pile ? RDS.pileSoft : RDS.accentSoft,
                    in: RoundedRectangle(cornerRadius: 2))
    }

    private func scheduleSearch(_ text: String) {
        onInteract()
        searchTask?.cancel()
        if text.isEmpty { matches = []; return }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if Task.isCancelled { return }
            let results = await suggestions(text)
            if !Task.isCancelled {
                matches = results.filter { result in !value.contains { $0.id == result.id } }
            }
        }
    }

    private func commit() {
        let typed = query.trimmingCharacters(in: .whitespaces)
        if typed.isEmpty { return }
        onInteract()
        if let first = matches.first {
            onAddExisting(first)
        } else {
            onCreateNew(typed)
        }
        query = ""
        matches = []
    }
}
