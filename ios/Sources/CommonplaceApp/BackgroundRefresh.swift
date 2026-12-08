#if os(iOS)
import BackgroundTasks
import CommonplaceKit
import Foundation

/// Keeps the notes widget honest while the app is closed: iOS
/// wakes the app roughly every few hours (its call, not ours) and
/// the snapshot is rebuilt from the same fetch the foreground
/// refresh uses. Registration must happen before launch finishes,
/// so CommonplaceApp.init calls it unconditionally.
enum BackgroundRefresh {
    static let notesWidgetTaskId = "com.commonplacejv.app.notes-widget-refresh"
    private static var registered = false

    static func register() {
        guard !registered else { return }
        registered = true
        BGTaskScheduler.shared.register(
            forTaskWithIdentifier: notesWidgetTaskId, using: nil
        ) { task in
            guard let refresh = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            handle(refresh)
        }
    }

    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: notesWidgetTaskId)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 4 * 60 * 60)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            Log.widgets.error("background refresh could not be scheduled: \(error.localizedDescription, privacy: .public)")
        }
    }

    private static func handle(_ task: BGAppRefreshTask) {
        schedule()
        let work = Task { @MainActor in
            // Same cookie-backed session the app uses; a signed-out
            // or unreachable refresh simply reports failure and the
            // system tries again on a later wake.
            let session = SessionStore()
            let notesOK = await NotesWidgetRefresher.refresh(client: session.client)
            let pilesOK = await PilesWidgetRefresher.refresh(client: session.client)
            task.setTaskCompleted(success: notesOK || pilesOK)
        }
        task.expirationHandler = { work.cancel() }
    }
}
#endif
