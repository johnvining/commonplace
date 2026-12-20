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
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                ForEach(value, id: \.id) { pill in
                    chip(pill)
                }
                TextField(kind == .idea ? "Add idea" : "Add pile", text: $query)
                    .font(RDS.ui(12))
                    .autocorrectionDisabled()
                    .focused($focused)
                    .frame(minWidth: 110)
                    .onSubmit { commit() }
                    .onChange(of: query) { _, newValue in scheduleSearch(newValue) }
                    .onTapGesture { onInteract() }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 3))
            .overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(RDS.hairline, lineWidth: 1))
            if focused, !query.isEmpty, !matches.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(matches, id: \.id) { match in
                        Button {
                            onAddExisting(match)
                            query = ""
                            matches = []
                        } label: {
                            Text(match.name ?? match.id)
                                .font(RDS.ui(13))
                                .foregroundStyle(RDS.ink)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                        }
                        .buttonStyle(.plain)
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
        .foregroundStyle(kind == .pile ? RDS.pile : RDS.accent)
        .padding(.horizontal, 6)
        .frame(height: 19)
        .background(kind == .pile ? RDS.pileSoft : RDS.accentSoft)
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
