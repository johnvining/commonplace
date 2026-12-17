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
    /// Cache one pile's works as its page loads them, so the
    /// widget is complete even before its next timeline fetch.
    static func cacheWorks(_ works: [Work], forPile pileId: String) {
        guard var snapshot = PilesWidgetSnapshot.load() else { return }
        snapshot.setWorks(
            works.compactMap { work in
                guard let id = work._id, let name = work.name else { return nil }
                return WidgetPileWork(
                    id: id,
                    name: name,
                    authorLine: widgetAuthorLine((work.authors ?? []).map(\.name))
                )
            },
            forPile: pileId
        )
        snapshot.save()
        WidgetCenter.shared.reloadTimelines(ofKind: "ShowPileWidget")
    }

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
