import SwiftUI
import CommonplaceKit

/// Review deck (mirrors /flip): one note at a time, rate Fast/Med/Slow
/// to schedule its next review.
struct FlipView: View {
    @EnvironmentObject var state: AppState
    @State private var deck: [Note] = []
    @State private var index = 0
    @State private var error: String?
    @State private var done = false
    @State private var rating = false
    @State private var loaded = false
    @State private var editingCard = false
    @State private var editTitle = ""
    @State private var editText = ""

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger).listRowSeparator(.hidden) }
            if !loaded {
                LoadingBlock()
            } else if done || index >= deck.count {
                Section { Text(deck.isEmpty ? "Nothing left to review today." : "Done.").font(DS.ui(13)).foregroundStyle(DS.muted) }
                Section { DSButton(title: "Deal again") { load() } }
            } else {
                flipCard(deck[index])
            }
                Section("How soon again?") {
                    HStack(spacing: 6) {
                        Text("See again:").font(DS.ui(12)).foregroundStyle(DS.muted)
                        DSButton(title: "Fast") { rate("fast") }
                        DSButton(title: "Med") { rate("med") }
                        DSButton(title: "Slow") { rate("slow") }
                        Spacer()
                        DSButton(title: "‹ Prev") { if index > 0 { index -= 1 } }
                            .disabled(index == 0).opacity(index == 0 ? 0.5 : 1)
                        DSButton(title: "Skip") { index += 1 }
                    }.disabled(rating)
                        .font(DS.ui(12)).monospacedDigit().foregroundStyle(DS.muted)
                }
                .listRowSeparator(.hidden)
        }
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .navigationTitle("Review")
        .background {
            Group {
                Button("") { rate("fast") }.keyboardShortcut("1", modifiers: [])
                Button("") { rate("med") }.keyboardShortcut("2", modifiers: [])
                Button("") { rate("slow") }.keyboardShortcut("3", modifiers: [])
                Button("") {
                    if index + 1 >= deck.count { done = true } else { index += 1 }
                }.keyboardShortcut("n", modifiers: [])
                Button("") { if index > 0 { index -= 1 } }.keyboardShortcut("p", modifiers: [])
                Button("") { if done || index >= deck.count { load() } }
                    .keyboardShortcut(.return)
            }
            .hidden()
        }
        .refreshable { load() }
        .task { load() }
        .onChange(of: index) { editingCard = false }
    }

    @ViewBuilder
    private func flipCard(_ n: Note) -> some View {
        Section {
            NoteStatusLine(note: n)
            if editingCard {
                TextField("Title", text: $editTitle).dsInput().font(DS.noteTitle())
                TextField("Text", text: $editText, axis: .vertical).dsInput().font(DS.reading(15))
                HStack(spacing: 6) {
                    DSButton(title: "Save") { saveCardEdit(n) }
                    DSButton(title: "Cancel") { editingCard = false }
                }
            } else {
                NoteFlowRow(note: n)
                DSButton(title: "Edit in place") {
                    editTitle = n.title ?? ""; editText = n.text ?? ""; editingCard = true
                }
            }
        }
    }

    private func saveCardEdit(_ note: Note) {
        guard let id = note._id else { return }
        Task {
            do {
                let saved = try await state.client.updateNote(id: id, NoteUpdate(title: editTitle, text: editText))
                await MainActor.run {
                    if deck.indices.contains(index) { deck[index] = saved }
                    editingCard = false
                }
            } catch { await MainActor.run { self.error = "Save failed: \(describe(error))" } }
        }
    }

    private func load() {
        editingCard = false
        done = false
        Task {
            do {
                let since = ISO8601DateFormatter().string(from: Calendar.current.startOfDay(for: Date()))
                deck = try await state.client.flipDeck(since: since)
                index = 0
                loaded = true
                error = nil
            } catch { self.error = "Load failed: \(describe(error))"; loaded = true }
        }
    }

    private func rate(_ ratingValue: String) {
        guard !rating, index < deck.count, let id = deck[index]._id else { return }
        rating = true
        Task {
            do {
                _ = try await state.client.reviewNote(id: id, rating: ratingValue)
                await MainActor.run {
                    index += 1
                    if index >= deck.count { done = true }
                    rating = false
                }
            } catch {
                await MainActor.run { self.error = "Rating failed — not advanced: \(describe(error))"; rating = false }
            }
        }
    }
}
