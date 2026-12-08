#if os(iOS)
import Foundation
import CommonplaceKit
import WidgetKit

/// Keeps the Show Pile widget's configuration list current:
/// every pile's name, sorted, with each pile's previously fetched
/// works carried over (the widget refreshes a chosen pile's works
/// itself when its timeline reloads).
@MainActor
enum PilesWidgetRefresher {
    static func refresh(client: APIClient) async -> Bool {
        guard let piles = try? await client.allPiles() else { return false }
        let cachedWorks = Dictionary(
            uniqueKeysWithValues: (PilesWidgetSnapshot.load()?.piles ?? [])
                .map { ($0.id, $0.works) }
        )
        let snapshot = PilesWidgetSnapshot(
            updatedAt: Date(),
            piles: piles
                .compactMap { pile -> WidgetPile? in
                    guard let id = pile._id, let name = pile.name else { return nil }
                    return WidgetPile(id: id, name: name, works: cachedWorks[id] ?? [])
                }
                .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        )
        snapshot.save()
        WidgetCenter.shared.reloadTimelines(ofKind: "ShowPileWidget")
        return true
    }
}
#endif
