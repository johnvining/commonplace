import CommonplaceKit
import Foundation
import SwiftUI
#if canImport(WidgetKit)
import WidgetKit
#endif

enum ReaderWidgets {
    static let kind = "ReaderQueueWidget"
    static func reload() {
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: kind)
        #endif
    }
}

/// Session state for the separate Read Later app: the same
/// server/username/jwt-cookie auth as the main app (SessionStore),
/// with its own defaults (a separate app container) and an App
/// Group snapshot for the share extension.
@MainActor
final class ReaderState: ObservableObject {
    @Published var serverURLString: String {
        didSet { UserDefaults.standard.set(serverURLString, forKey: "serverURL") }
    }
    /// Standard-form port override (blank = port in base URL,
    /// else the scheme default).
    @Published var portOverrideString: String {
        didSet { UserDefaults.standard.set(portOverrideString, forKey: "serverPortOverride") }
    }
    /// No stored username (#619): the fixed account name is sent
    /// internally; the old preference is deleted in init.
    var username: String { APIClient.fixedAccountUsername }
    @Published var isSignedIn = false
    @Published var authChecking = true
    @Published var authError: String?
    @Published var unreachable = false

    /// Save-token plaintext lives in the Keychain after the app
    /// creates it, so the share extension can use it. This flag
    /// only mirrors whether one is stored.
    @Published var storedSaveToken: String?

    /// The standard server form (base + port override), composed
    /// by the one Kit rule.
    var serverConfig: ServerURLConfig {
        ServerURLConfig(base: serverURLString, portOverride: portOverrideString)
    }

    /// True only when the form resolves to a usable server.
    /// First launch prompts for setup on the sign-in screen
    /// instead of failing against a substituted placeholder.
    var hasServer: Bool { serverConfig.resolved != nil }

    private var cachedClient: (url: URL, client: APIClient)?
    var client: APIClient {
        let url = serverConfig.resolved?.apiURL
            ?? URL(string: "https://example.invalid/api")!
        if let cachedClient, cachedClient.url == url { return cachedClient.client }
        let made = APIClient(baseURL: url)
        cachedClient = (url, made)
        return made
    }

    /// The web app for this server (base + resolved port).
    var webURL: URL? { serverConfig.resolved?.webOrigin }
    func webURL(path: String) -> URL? {
        webURL?.appendingPathComponent(path)
    }
    var webOrigin: String {
        webURL?.absoluteString ?? serverURLString
    }

    // MARK: Toasts

    @Published var toasts: [ReaderToast] = []
    private var toastTimers: [UUID: Task<Void, Never>] = [:]

    func showToast(_ kind: ReaderToast.Kind, _ message: String) {
        if let existing = toasts.first(where: { $0.kind == kind && $0.message == message }) {
            toastTimers[existing.id]?.cancel()
            armToastDismiss(existing.id)
            return
        }
        let item = ReaderToast(kind: kind, message: message)
        toasts.append(item)
        armToastDismiss(item.id)
    }

    private func armToastDismiss(_ id: UUID) {
        toastTimers[id] = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if !Task.isCancelled { self.dismissToast(id) }
        }
    }

    func dismissToast(_ id: UUID) {
        toastTimers[id]?.cancel()
        toastTimers[id] = nil
        toasts.removeAll { $0.id == id }
    }

    init() {
        serverURLString = UserDefaults.standard.string(forKey: "serverURL")
            ?? ""
        portOverrideString = UserDefaults.standard.string(forKey: "serverPortOverride")
            ?? ""
        // Upgrade cleanup (#619): drop any stored username.
        UserDefaults.standard.removeObject(forKey: "username")
        // Migration: older builds kept the session cookie and the
        // save token in the App Group snapshot. Move both to the
        // Keychain once and scrub the snapshot copies.
        if let legacy = ReaderShareSnapshot.load(),
           legacy.jwt != nil || legacy.saveToken != nil {
            if let jwt = legacy.jwt, !jwt.isEmpty,
               ReaderSharing.sessionKeychain.load() == nil {
                ReaderSharing.sessionKeychain.save(jwt)
            }
            if let token = legacy.saveToken, !token.isEmpty,
               ReaderSharing.saveTokenKeychain.load() == nil {
                ReaderSharing.saveTokenKeychain.save(token)
            }
            legacy.scrubbed().save()
        }
        storedSaveToken = ReaderSharing.saveTokenKeychain.load()
        // API failures toast here, as in the main app (401 excepted).
        APIClient.errorReporter = { [weak self] error in
            guard let message = toastMessage(for: error) else { return }
            Task { @MainActor in self?.showToast(.error, message) }
        }
    }

    // MARK: Reading-progress outbox

    /// A progress value is not considered saved when the view
    /// records it: it is saved when this outbox gets the server's
    /// updated article back with the same fraction. Pending values
    /// survive leaving the article, backgrounding, and relaunch.
    struct PendingReaderProgress: Codable, Equatable {
        var progress: Double
        var anchorText: String?
        var savedAt: Date
        var serverURL: String
        /// Exact local scroll offset in points (#647); never
        /// leaves this device (the server keeps the anchor).
        var scrollY: Double?
    }

    private let pendingProgressDefaultsKey = "reader.pendingProgress.v1"
    private var pendingProgressSyncTask: Task<Void, Never>?

    func pendingReaderProgress(for articleId: String) -> PendingReaderProgress? {
        guard let pending = loadPendingReaderProgress()[articleId],
              pending.serverURL == serverURLString else { return nil }
        return pending
    }

    func recordReaderProgress(
        articleId: String, progress: Double, anchorText: String? = nil,
        savedAt capturedAt: Date? = nil, force: Bool = false,
        scrollY: Double? = nil
    ) {
        let clamped = min(1, max(0, progress))
        var all = loadPendingReaderProgress()
        if !force, let existing = all[articleId],
           existing.serverURL == serverURLString,
           abs(existing.progress - clamped) < 0.001,
           existing.anchorText == anchorText,
           Date().timeIntervalSince(existing.savedAt) < 0.5 {
            scheduleReaderProgressSync()
            return
        }
        all[articleId] = PendingReaderProgress(
            progress: clamped, anchorText: anchorText,
            savedAt: capturedAt ?? Date(), serverURL: serverURLString,
            scrollY: scrollY.map { max(0, $0) })
        savePendingReaderProgress(all)
        scheduleReaderProgressSync()
    }

    func syncReaderProgressNow() {
        pendingProgressSyncTask?.cancel()
        pendingProgressSyncTask = nil
        scheduleReaderProgressSync(delay: 0)
    }

    private func scheduleReaderProgressSync(delay: UInt64 = 250_000_000) {
        guard pendingProgressSyncTask == nil else { return }
        pendingProgressSyncTask = Task { @MainActor in
            if delay > 0 {
                try? await Task.sleep(nanoseconds: delay)
            }
            if Task.isCancelled {
                pendingProgressSyncTask = nil
                return
            }
            await runReaderProgressSync()
            pendingProgressSyncTask = nil
            // A value recorded while the loop was finishing still
            // deserves its own pass.
            if !loadPendingReaderProgress().values
                .filter({ $0.serverURL == serverURLString }).isEmpty {
                scheduleReaderProgressSync()
            }
        }
    }

    private func runReaderProgressSync() async {
        guard isSignedIn else { return }
        var attempt = 0
        while attempt < 3 && !Task.isCancelled {
            let pending = loadPendingReaderProgress()
                .filter { $0.value.serverURL == serverURLString }
                .sorted { $0.value.savedAt < $1.value.savedAt }
            if pending.isEmpty { return }

            var failed = false
            for (articleId, snapshot) in pending {
                if Task.isCancelled { return }
                do {
                    do {
                        _ = try await client.updateArticlePosition(
                            id: articleId,
                            .init(
                                source: "read", updatedAt: snapshot.savedAt,
                                anchorText: snapshot.anchorText,
                                progress: snapshot.progress))
                    } catch {
                        // Older server: the legacy write still lands
                        // through the same server-side position path
                        // when available there.
                        let updated = try await client.updateArticleProgress(
                            id: articleId, progress: snapshot.progress)
                        guard let saved = updated.progress,
                              abs(saved - snapshot.progress) < 0.001 else {
                            failed = true
                            break
                        }
                    }
                    var all = loadPendingReaderProgress()
                    // A newer scroll may have replaced this value
                    // while the request was in flight; only clear
                    // the exact snapshot the server resolved. A
                    // stale-write refusal is also terminal: the
                    // server's newer spot wins on next open.
                    if all[articleId] == snapshot {
                        all[articleId] = nil
                        savePendingReaderProgress(all)
                    }
                } catch {
                    failed = true
                    break
                }
            }
            if !failed {
                // Values recorded during the pass are handled by
                // the reschedule in scheduleReaderProgressSync.
                return
            }
            attempt += 1
            if attempt < 3 {
                try? await Task.sleep(nanoseconds: UInt64(attempt) * 2_000_000_000)
            }
        }
    }

    private func loadPendingReaderProgress() -> [String: PendingReaderProgress] {
        guard let data = UserDefaults.standard.data(forKey: pendingProgressDefaultsKey),
              let decoded = try? JSONDecoder().decode(
                [String: PendingReaderProgress].self, from: data) else {
            return [:]
        }
        return decoded
    }

    private func savePendingReaderProgress(_ all: [String: PendingReaderProgress]) {
        if all.isEmpty {
            UserDefaults.standard.removeObject(forKey: pendingProgressDefaultsKey)
        } else if let data = try? JSONEncoder().encode(all) {
            UserDefaults.standard.set(data, forKey: pendingProgressDefaultsKey)
        }
        // UserDefaults on current OS versions persists without an
        // explicit synchronize; leaving the article right after a
        // record is the normal path and these bytes are already
        // committed to the app's defaults database by set().
    }

    // MARK: Session

    /// Web validateAuth: 401 signs out, transport failure keeps
    /// the user signed in and offers the unreachable gate.
    func validateSession() async {
        guard hasServer else {
            // No server configured yet: straight to first-run
            // setup on the sign-in screen, no request made.
            isSignedIn = false
            unreachable = false
            authError = nil
            authChecking = false
            return
        }
        authChecking = true
        // Reinstall the Keychain session if the cookie store
        // lost it, then capture the (possibly slid-forward)
        // cookie back after a successful check.
        client.installSessionCookie(ReaderSharing.sessionKeychain.load())
        do {
            try await client.validateSession()
            ReaderSharing.sessionKeychain.save(client.sessionCookieValue())
            isSignedIn = true
            unreachable = false
            authError = nil
        } catch let error as APIError {
            if case .unauthorized = error {
                ReaderSharing.sessionKeychain.delete()
                isSignedIn = false
                unreachable = false
            } else if !isSignedIn {
                unreachable = true
            }
            authError = error.readerMessage
        } catch {
            if !isSignedIn { unreachable = true }
        }
        authChecking = false
        if isSignedIn {
            publishShareSnapshot()
            syncReaderProgressNow()
        }
    }

    func signOut() async {
        pendingProgressSyncTask?.cancel()
        pendingProgressSyncTask = nil
        try? await client.logout()
        ReaderSharing.sessionKeychain.delete()
        if let base = serverConfig.resolved?.apiURL {
            APIClient.purgeCookies(for: base)
        }
        isSignedIn = false
        publishShareSnapshot()
    }

    /// Changing the server drops the old server's cookie and
    /// session, like the main app's server switch.
    /// `oldConfig` is the server identity (base + port override)
    /// captured when the settings form appeared.
    func applyServerChange(oldConfig: String) {
        guard oldConfig != serverIdentity else { return }
        pendingProgressSyncTask?.cancel()
        pendingProgressSyncTask = nil
        if let oldBase = oldConfig.split(separator: "\n").first,
           let url = ServerURLConfig(base: String(oldBase)).resolved?.apiURL
            ?? URL(string: String(oldBase)) {
            APIClient.purgeCookies(for: url)
        }
        ReaderSharing.sessionKeychain.delete()
        isSignedIn = false
        unreachable = false
        authError = nil
        publishShareSnapshot()
    }

    /// Base + override as one comparable identity string.
    var serverIdentity: String {
        serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)
            + "\n" + portOverrideString.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Capture the live session cookie into the Keychain (called
    /// after sign-in).
    func captureSession() {
        ReaderSharing.sessionKeychain.save(client.sessionCookieValue())
    }

    // MARK: Share snapshot

    /// Write the server config + queue to the App Group for the
    /// share extension and widget. No secrets ride along: the
    /// session and save token live in the Keychain, and any
    /// legacy copies in an older snapshot are scrubbed by this
    /// write (the new snapshot never sets them).
    func publishShareSnapshot() {
        let prior = ReaderShareSnapshot.load()
        ReaderShareSnapshot(
            serverURL: serverURLString,
            portOverride: portOverrideString.isEmpty ? nil : portOverrideString,
            queueItems: queueItems ?? prior?.queueItems,
            queueCount: queueItems != nil ? queueCount : prior?.queueCount
        ).save()
    }

    /// Next unread articles for the widget. The widget also
    /// refreshes from the server itself (like Show Pile); this
    /// snapshot is its offline fallback and first paint.
    @Published var pendingArticleId: String?

    // MARK: Home-screen icon actions

    /// A home-screen long-press ask (continue-reading, search,
    /// to-read) waiting for the queue view, which owns the tab,
    /// navigation path, and search sheet it lands on. The scene
    /// delegate queues it in defaults (cold launch has no view
    /// yet, and a signed-out launch must keep it until sign-in)
    /// and posts the notification for the warm case.
    @Published var pendingHomeAction: String?
    static let homeActionDefaultsKey = "readerPendingHomeActionV1"
    static let homeActionNotification =
        Notification.Name("ReaderHomeActionQueued")

    nonisolated static func enqueueHomeAction(type: String) {
        guard ["continue-reading", "search", "to-read"].contains(type)
        else { return }
        UserDefaults.standard.set(type, forKey: homeActionDefaultsKey)
        NotificationCenter.default.post(
            name: homeActionNotification, object: nil)
    }

    func loadPendingHomeAction() {
        guard let action = UserDefaults.standard.string(
            forKey: Self.homeActionDefaultsKey) else { return }
        pendingHomeAction = action
    }

    func clearPendingHomeAction() {
        pendingHomeAction = nil
        UserDefaults.standard.removeObject(
            forKey: Self.homeActionDefaultsKey)
    }
    private var queueItems: [ReaderQueueItem]?
    private var queueCount: Int?

    func publishQueueSnapshot(_ articles: [Article]) {
        queueItems = articles.prefix(8).compactMap { article in
            guard let id = article._id else { return nil }
            return ReaderQueueItem(
                id: id,
                title: article.title ?? article.url,
                detail: articleQueueMetaLine(article))
        }
        queueCount = articles.count
        publishShareSnapshot()
        ReaderWidgets.reload()
    }

    func storeSaveToken(_ token: String?) {
        storedSaveToken = (token?.isEmpty == false) ? token : nil
        ReaderSharing.saveTokenKeychain.save(storedSaveToken)
        publishShareSnapshot()
    }
}
