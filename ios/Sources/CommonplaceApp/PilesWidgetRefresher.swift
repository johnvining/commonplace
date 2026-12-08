#if os(iOS)
import Foundation
import CommonplaceKit
import WidgetKit

/// Keeps the Show Pile widget's configuration list current:
/// status piles only, fetched by prefix rather than through the
/// first-100 `/pile/all` list (which can end before "s"), with
/// each pile's previously fetched works carried over.
@MainActor
enum PilesWidgetRefresher {
    static func refresh(client: APIClient) async -> Bool {
        guard let piles = try? await client.autocompletePiles("status") else { return false }
        let cachedWorks = Dictionary(
            uniqueKeysWithValues: (PilesWidgetSnapshot.load()?.piles ?? [])
                .map { ($0.id, $0.works) }
        )
        let snapshot = PilesWidgetSnapshot(
            updatedAt: Date(),
            piles: piles
                .compactMap { pile -> WidgetPile? in
                    guard let id = pile._id, let name = pile.name else { return nil }
                    let widgetPile = WidgetPile(id: id, name: name, works: cachedWorks[id] ?? [])
                    return widgetPile.isStatusPile ? widgetPile : nil
                }
                .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        )
        snapshot.save()
        WidgetCenter.shared.reloadTimelines(ofKind: "ShowPileWidget")
        return true
    }
}
#endif
