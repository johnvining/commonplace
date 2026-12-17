import CommonplaceKit
import Foundation
import Network
import Observation

/// Live reachability from the Network framework. This only says
/// a path exists — the LAN server can still be down (the cold-
/// launch "Can't reach the server" screen covers that) — but a
/// satisfied→unsatisfied flip is worth an honest offline banner
/// instead of a stream of failing actions.
///
/// The first @Observable type in the app: new leaf state should
/// start here rather than joining the AppState-wide
/// objectWillChange cascade, and stores can follow incrementally.
@MainActor
@Observable
final class NetworkMonitor {
    private(set) var isReachable = true

    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private let queue = DispatchQueue(label: "com.commonplacejv.network-monitor")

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
