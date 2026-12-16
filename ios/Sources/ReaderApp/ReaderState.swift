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
    @Published var username: String {
        didSet { UserDefaults.standard.set(username, forKey: "username") }
    }
    @Published var isSignedIn = false
    @Published var authChecking = true
    @Published var authError: String?
    @Published var unreachable = false

    /// Token plaintext lives only in the App Group after the app
    /// creates it, so the share extension can use it.
    @Published var storedSaveToken: String?

    private var cachedClient: (url: URL, client: APIClient)?
    var client: APIClient {
        let url = URL(string: serverURLString) ?? URL(string: "http://localhost:3000/api")!
        if let cachedClient, cachedClient.url == url { return cachedClient.client }
        let made = APIClient(baseURL: url)
        cachedClient = (url, made)
        return made
    }

    /// The web app for this server (the API base minus /api).
    var webURL: URL? {
        URL(string: ReaderShareSnapshot(serverURL: serverURLString).webOrigin)
    }
    func webURL(path: String) -> URL? {
        webURL?.appendingPathComponent(path)
    }
    var webOrigin: String {
        ReaderShareSnapshot(serverURL: serverURLString).webOrigin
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
            ?? "http://localhost:3000/api"
        username = UserDefaults.standard.string(forKey: "username") ?? "commonplace"
        storedSaveToken = ReaderShareSnapshot.load()?.saveToken
        // API failures toast here, as in the main app (401 excepted).
        APIClient.errorReporter = { [weak self] error in
            guard let message = toastMessage(for: error) else { return }
            Task { @MainActor in self?.showToast(.error, message) }
        }
    }

    // MARK: Session

    /// Web validateAuth: 401 signs out, transport failure keeps
    /// the user signed in and offers the unreachable gate.
    func validateSession() async {
        authChecking = true
        do {
            try await client.validateSession()
            isSignedIn = true
            unreachable = false
            authError = nil
        } catch let error as APIError {
            if case .unauthorized = error {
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
        if isSignedIn { publishShareSnapshot() }
    }

    func signOut() async {
        try? await client.logout()
        isSignedIn = false
        publishShareSnapshot()
    }

    /// Changing the server drops the old server's cookie and
    /// session, like the main app's server switch.
    func applyServerChange(oldURLString: String) {
        let old = oldURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        let submitted = serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard old != submitted else { return }
        if let url = URL(string: old) { APIClient.purgeCookies(for: url) }
        isSignedIn = false
        unreachable = false
        authError = nil
        publishShareSnapshot()
    }

    // MARK: Share snapshot

    /// Write server, session cookie and save token to the App
    /// Group for the share extension. The cookie is re-read every
    /// publish, so sign-out clears it there too.
    func publishShareSnapshot() {
        var jwt: String?
        if isSignedIn, let url = URL(string: serverURLString) {
            jwt = HTTPCookieStorage.shared.cookies(for: url)?
                .first(where: { $0.name == "jwt" })?.value
        }
        let prior = ReaderShareSnapshot.load()
        ReaderShareSnapshot(
            serverURL: serverURLString, jwt: jwt, saveToken: storedSaveToken,
            queueItems: queueItems ?? prior?.queueItems,
            queueCount: queueItems != nil ? queueCount : prior?.queueCount
        ).save()
    }

    /// Next unread articles for the widget. The widget also
    /// refreshes from the server itself (like Show Pile); this
    /// snapshot is its offline fallback and first paint.
    @Published var pendingArticleId: String?

    // Shell requests (Mac menu commands and Finder Open
    // With, iOS Open-In, commonplacereader://save?url=…).
    // Additive counters/values a visible surface consumes
    // once; each platform sets the ones its shell can make.
    @Published var saveURLRequest = 0
    @Published var pendingSaveURL: String?
    @Published var pdfImportRequest = 0
    @Published var droppedPDFURLs: [URL] = []
    /// commonplacereader://pdf/<id> from Commonplace's Work
    /// page (attached-PDF rows and Note PDF chips). Consumed
    /// by the PDF library once its list can route to it.
    @Published var pendingPdf: ReaderPdfOpenRequest?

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
        publishShareSnapshot()
    }
}
