import AppIntents
import CommonplaceKit
import Foundation

/// What a shortcut asked the app to do, handed over through
/// UserDefaults because an intent has no line to the running
/// app's state: intents enqueue, AppState consumes on the next
/// foreground/warmup (and clears, so each ask runs once).
struct PendingShortcutAction: Codable {
    var action: String
    var subjectKey: String?
    var subjectLabel: String?
    var kind: String?

    static let defaultsKey = "pendingShortcutActionV1"

    /// Posted when a home-screen icon action queues while the
    /// app is already running, so the root view consumes it at
    /// once instead of waiting for the next foreground resync.
    /// Cold launches have no subscriber yet; the defaults queue
    /// plus post-login warmup covers those.
    static let queuedNotification = Notification.Name("PendingShortcutActionQueued")

    static func enqueue(_ action: PendingShortcutAction) {
        guard let data = try? JSONEncoder().encode(action) else { return }
        UserDefaults.standard.set(data, forKey: defaultsKey)
    }

    /// Home-screen icon actions (UIApplicationShortcutItems):
    /// the item type is the action name. Unknown types (a stale
    /// item from a newer build) queue nothing.
    static func enqueueHomeShortcut(type: String) {
        guard ["new-note", "search", "recent"].contains(type) else { return }
        enqueue(PendingShortcutAction(action: type))
        NotificationCenter.default.post(name: queuedNotification, object: nil)
    }
}

struct NewNoteIntent: AppIntent {
    static var title: LocalizedStringResource = "New Note"
    static var description = IntentDescription("Create a new note.")
    static var openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        PendingShortcutAction.enqueue(PendingShortcutAction(action: "new-note"))
        return .result()
    }
}

struct QuickSearchIntent: AppIntent {
    static var title: LocalizedStringResource = "Quick Search"
    static var description = IntentDescription("Open the quick bar.")
    static var openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        PendingShortcutAction.enqueue(PendingShortcutAction(action: "quick-search"))
        return .result()
    }
}

struct ReviewNotesIntent: AppIntent {
    static var title: LocalizedStringResource = "Review Notes"
    static var description = IntentDescription("Open the review deck (Flip).")
    static var openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        PendingShortcutAction.enqueue(PendingShortcutAction(action: "review"))
        return .result()
    }
}

struct StopTimerIntent: AppIntent {
    static var title: LocalizedStringResource = "Stop Timer"
    static var description = IntentDescription("Stop and log the running timer.")
    static var openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        PendingShortcutAction.enqueue(PendingShortcutAction(action: "stop-timer"))
        return .result()
    }
}

/// A recent timer subject from the widget snapshot, for the
/// Start Timer shortcut's picker.
struct TimerSubjectEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Timer Subject"
    static var defaultQuery = TimerSubjectQuery()

    var id: String
    var label: String
    var kind: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(label)", subtitle: "\(kind)")
    }
}

struct TimerSubjectQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [TimerSubjectEntity] {
        allSubjects().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [TimerSubjectEntity] {
        allSubjects()
    }

    private func allSubjects() -> [TimerSubjectEntity] {
        (TimerWidgetSnapshot.load()?.recents ?? []).map {
            TimerSubjectEntity(id: $0.key, label: $0.label, kind: $0.kind)
        }
    }
}

struct StartTimerShortcutIntent: AppIntent {
    static var title: LocalizedStringResource = "Start Timer"
    static var description = IntentDescription("Start a timer for a recent subject.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Subject") var subject: TimerSubjectEntity

    func perform() async throws -> some IntentResult {
        PendingShortcutAction.enqueue(PendingShortcutAction(
            action: "start-timer",
            subjectKey: subject.id,
            subjectLabel: subject.label,
            kind: subject.kind
        ))
        return .result()
    }
}

struct CommonplaceShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: NewNoteIntent(),
            phrases: ["New note in \(.applicationName)", "Create a note in \(.applicationName)"],
            shortTitle: "New Note",
            systemImageName: "square.and.pencil"
        )
        AppShortcut(
            intent: QuickSearchIntent(),
            phrases: ["Search \(.applicationName)", "Quick search in \(.applicationName)"],
            shortTitle: "Quick Search",
            systemImageName: "magnifyingglass"
        )
        AppShortcut(
            intent: ReviewNotesIntent(),
            phrases: ["Review notes in \(.applicationName)"],
            shortTitle: "Review Notes",
            systemImageName: "rectangle.stack"
        )
        AppShortcut(
            intent: StartTimerShortcutIntent(),
            phrases: ["Start a \(.applicationName) timer for \(\.$subject)"],
            shortTitle: "Start Timer",
            systemImageName: "timer"
        )
        AppShortcut(
            intent: StopTimerIntent(),
            phrases: ["Stop the \(.applicationName) timer"],
            shortTitle: "Stop Timer",
            systemImageName: "stop.circle"
        )
    }
}
