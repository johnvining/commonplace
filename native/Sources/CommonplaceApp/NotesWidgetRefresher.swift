#if os(iOS)
import Foundation
import CommonplaceKit
import WidgetKit

/// Builds and saves the notes-widget snapshot. Shared by the
/// app (login warmup / manual refresh) and the background
/// refresh task, so the widget's deck is the same either way.
@MainActor
enum NotesWidgetRefresher {
    static func refresh(client: APIClient) async -> Bool {
        async let deckFetch = try? client.flipDeck()
        async let recentFetch = try? client.recentNotes(page: 1)
        let deck = await deckFetch ?? []
        let recent = await recentFetch ?? []
        if deck.isEmpty && recent.isEmpty { return false }

        func widgetNote(_ note: Note) -> WidgetNote? {
            guard let id = note._id else { return nil }
            let flat = (note.text ?? note.take ?? "")
                .split(whereSeparator: \.isWhitespace)
                .joined(separator: " ")
            let title = (note.title?.isEmpty == false ? note.title! : String(flat.prefix(60)))
            return WidgetNote(
                id: id,
                title: title.isEmpty ? "Untitled Note" : title,
                excerpt: String(flat.prefix(280)),
                workName: note.work?.name
            )
        }

        let reviewNotes = deck.prefix(8).compactMap(widgetNote)
        let reviewIds = Set(reviewNotes.map(\.id))
        let snapshot = NotesWidgetSnapshot(
            updatedAt: Date(),
            reviewNotes: reviewNotes,
            recentNotes: recent.filter { !reviewIds.contains($0._id ?? "") }
                .prefix(5)
                .compactMap(widgetNote)
        )
        snapshot.save()
        WidgetCenter.shared.reloadTimelines(ofKind: "NotesHomeWidget")
        return true
    }
}
#endif
