import SwiftUI
import CommonplaceKit

/// Flip (web site/FlipList.tsx): review one card at a time in the
/// shared NoteList FULL presentation. The sticky header carries the
/// card's status line and "See again:" Fast|Med|Slow (joined, with
/// return-window hints) plus ‹ › stepping (p/n). Controls exist
/// only while there is a card; a finished deck shows "Done." with
/// Deal again (Enter). Revisiting a shown card refetches it, since
/// it may have been edited or rated since the deck was dealt.
struct FlipView: View {
    @EnvironmentObject var state: AppState
    /// nil = dealing; [] after a failed/empty deal (web semantics).
    @State private var deck: [Note]?
    @State private var index = 0
    @State private var rating = false
    /// Cards already shown this deck (web `shown` ref).
    @State private var shown: Set<String> = []

    private var current: Note? {
        guard let deck, deck.indices.contains(index) else { return nil }
        return deck[index]
    }

    var body: some View {
        VStack(spacing: 0) {
            if deck == nil {
                Text("Dealing…").font(DS.ui(13)).foregroundStyle(DS.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.md)
                Spacer()
            } else if let current {
                flipHeader(current)
                // Remount per card (web key=current._id): the list
                // fetches through loadCurrent, which refetches a
                // card that was already shown this deck.
                NoteListView(
                    fetchPage: { _ in try await loadCurrent(current) },
                    noPaging: true,
                    forcedMode: .full
                )
                .id("flip-\(current._id ?? "")-\(index)")
            } else {
                VStack(alignment: .leading, spacing: DS.Space.sm) {
                    Text((deck?.isEmpty == false) ? "Done." : "Nothing left to review today.")
                        .font(DS.ui(13)).foregroundStyle(DS.muted)
                    DSButton(title: "Deal again", shortcut: "Enter") { deal() }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.vertical, DS.Space.md)
                Spacer()
            }
        }
        .navigationTitle("Flip")
        // Flip scope (U4 router): edit scopes outrank it, and plain
        // letters type in fields, matching the web's edit suppression.
        .keyboardShortcuts(.flip, actions: [
            ShortcutID.flipFast: { rate("fast") },
            ShortcutID.flipMed: { rate("med") },
            ShortcutID.flipSlow: { rate("slow") },
            ShortcutID.flipNext: { move(1) },
            ShortcutID.flipPrev: { move(-1) },
            ShortcutID.flipDealAgain: { if deck != nil && current == nil { deal() } },
        ])
        .task { if deck == nil { deal() } }
        .onChange(of: index) { markShown() }
    }

    /// Sticky header: status line + the rating/step button groups.
    /// Sits outside the NoteList's scroll view, so it never scrolls.
    private func flipHeader(_ note: Note) -> some View {
        HStack(alignment: .center, spacing: DS.Space.md) {
            NoteStatusLine(note: note)
            Spacer()
            Text("See again:").font(DS.ui(12)).foregroundStyle(DS.muted)
            HStack(spacing: 0) {
                DSButton(title: "Fast", help: "Fast · key 1: back within a week",
                         position: .left) { rate("fast") }
                DSButton(title: "Med", help: "Med · key 2: back in 1 to 6 months",
                         position: .middle) { rate("med") }
                DSButton(title: "Slow", help: "Slow · key 3: back in 6 to 18 months",
                         position: .right) { rate("slow") }
            }
            HStack(spacing: 0) {
                DSButton(title: "‹", shortcut: "p", help: "Previous card",
                         position: .left) { move(-1) }
                DSButton(title: "›", shortcut: "n", help: "Next card without rating",
                         position: .right) { move(1) }
            }
        }
        .disabled(rating)
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.vertical, DS.Space.sm)
        .background(DS.background)
        .overlay(Rectangle().fill(DS.hairline).frame(height: 1), alignment: .bottom)
    }

    private func markShown() {
        if let id = current?._id { shown.insert(id) }
    }

    /// Web `loadCurrent`: first showing serves the dealt copy; a
    /// revisit refetches the note fresh.
    private func loadCurrent(_ note: Note) async throws -> (notes: [Note], total: Int?) {
        let id = note._id ?? ""
        if shown.contains(id), let noteId = note._id {
            let fresh = try await state.client.note(id: noteId)
            return (fresh.isEmpty ? [note] : fresh, 1)
        }
        shown.insert(id)
        return ([note], 1)
    }

    private func move(_ step: Int) {
        guard let deck else { return }
        index = flipClampedIndex(index, step: step, deckCount: deck.count)
    }

    private func deal() {
        deck = nil
        index = 0
        shown = []
        Task {
            do {
                let since = ISO8601DateFormatter().string(from: Calendar.current.startOfDay(for: Date()))
                let dealt = try await state.client.flipDeck(since: since)
                await MainActor.run { deck = dealt; markShown() }
            } catch {
                // Web: a failed deal is an empty deck.
                await MainActor.run { deck = [] }
            }
        }
    }

    private func rate(_ ratingValue: String) {
        guard !rating, let current, let id = current._id else { return }
        rating = true
        Task {
            do {
                _ = try await state.client.reviewNote(id: id, rating: ratingValue)
                await MainActor.run {
                    state.removeFromNotesWidgetSnapshot(noteId: id)
                    move(1); rating = false
                }
            } catch {
                await MainActor.run {
                    state.showToast(.error, "Could not save the review")
                    rating = false
                }
            }
        }
    }
}
