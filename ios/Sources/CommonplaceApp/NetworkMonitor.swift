import Combine
import CommonplaceKit
import Foundation
import Network

/// Live reachability from the Network framework. This only says
/// a path exists — the LAN server can still be down (the cold-
/// launch "Can't reach the server" screen covers that) — but a
/// satisfied→unsatisfied flip is worth an honest offline banner
/// instead of a stream of failing actions.
@MainActor
final class NetworkMonitor: ObservableObject {
    @Published private(set) var isReachable = true
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "com.commonplacejv.network-monitor")

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let reachable = path.status == .satisfied
                if reachable != self.isReachable {
                    Log.network.info("reachability changed: \(reachable ? "online" : "offline", privacy: .public)")
                }
                self.isReachable = reachable
            }
        }
        monitor.start(queue: queue)
    }

    deinit { monitor.cancel() }
}
