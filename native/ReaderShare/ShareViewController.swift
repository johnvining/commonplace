import CommonplaceKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Save to Read Later from the share sheet: the iOS form of the
/// web bookmarklet. A shared page arrives as a URL, and in
/// Safari with the rendered page HTML from the preprocessing
/// script, so logged-in pages save with their text. Saving goes
/// through the scoped save-token endpoint when the Reader app
/// has stored a token, else the app's session cookie from the
/// shared snapshot. Either way the article lands in the same
/// queue the web reader shows.
final class ShareViewController: UIViewController {
    private let model = ShareSaveModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        model.onFinish = { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        }
        model.onCancel = { [weak self] in
            let error = NSError(domain: "com.commonplacejv.reader.share",
                                code: NSUserCancelledError)
            self?.extensionContext?.cancelRequest(withError: error)
        }
        let host = UIHostingController(rootView: ShareSaveView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        Task { await model.load(from: extensionContext) }
    }
}

@MainActor
final class ShareSaveModel: ObservableObject {
    enum Phase: Equatable {
        case loading
        case ready
        case saving
        case saved(String)
        case failed(String)
    }

    @Published var phase: Phase = .loading
    @Published var pageURL = ""
    @Published var pageTitle = ""
    private var pageHTML: String?
    private var snapshot: ReaderShareSnapshot?

    var onFinish: (() -> Void)?
    var onCancel: (() -> Void)?

    func load(from context: NSExtensionContext?) async {
        snapshot = ReaderShareSnapshot.load()
        guard snapshot != nil else {
            phase = .failed("Open Read Later and sign in first, then share again.")
            return
        }
        var foundURL: String?
        var foundTitle: String?
        var foundHTML: String?
        var foundText: String?
        for item in context?.inputItems as? [NSExtensionItem] ?? [] {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier),
                   foundURL == nil {
                    if let dict = try? await loadPropertyList(provider),
                       let results = dict[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any] {
                        foundURL = results["url"] as? String
                        foundTitle = results["title"] as? String
                        let html = results["html"] as? String
                        if let html, !html.isEmpty { foundHTML = html }
                    }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                          foundURL == nil {
                    foundURL = await loadString(provider, type: UTType.url.identifier)
                } else if provider.hasItemConformingToTypeIdentifier(UTType.text.identifier),
                          foundText == nil {
                    foundText = await loadString(provider, type: UTType.text.identifier)
                }
            }
        }
        if foundURL == nil, let foundText {
            let trimmed = foundText.trimmingCharacters(in: .whitespacesAndNewlines)
            if let url = URL(string: trimmed), url.scheme == "http" || url.scheme == "https" {
                foundURL = trimmed
            }
        }
        guard let url = foundURL, !url.isEmpty else {
            phase = .failed("Nothing to save. Share a web page or a link.")
            return
        }
        pageURL = url
        pageTitle = (foundTitle?.isEmpty == false ? foundTitle! : nil)
            ?? URL(string: url)?.host ?? url
        pageHTML = foundHTML
        phase = .ready
    }

    /// Providers hand back URLs as URL, Data or String depending
    /// on the sending app; accept all three.
    private func loadString(_ provider: NSItemProvider, type: String) async -> String? {
        guard let item = try? await withCheckedThrowingContinuation(
            { (continuation: CheckedContinuation<Any?, Error>) in
                provider.loadItem(forTypeIdentifier: type) { item, error in
                    if let error { continuation.resume(throwing: error) }
                    else { continuation.resume(returning: item) }
                }
            }) else { return nil }
        switch item {
        case let url as URL: return url.absoluteString
        case let text as String: return text
        case let data as Data: return String(data: data, encoding: .utf8)
        case let text as NSString: return text as String
        default: return nil
        }
    }

    private func loadPropertyList(_ provider: NSItemProvider) async throws -> [String: Any] {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier) { item, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if let dict = item as? [String: Any] {
                    continuation.resume(returning: dict)
                } else {
                    continuation.resume(returning: [:])
                }
            }
        }
    }

    func save() async {
        guard let snapshot, let base = snapshot.apiBaseURL else {
            phase = .failed("Open Read Later and sign in first, then share again.")
            return
        }
        phase = .saving
        let client = APIClient(baseURL: base)
        do {
            if let token = ReaderSharing.saveTokenKeychain.load(), !token.isEmpty {
                let result = try await client.saveArticlePublic(
                    token: token, url: pageURL, html: pageHTML)
                guard result.ok == true else {
                    phase = .failed("Save failed: \(result.message ?? "unknown error")")
                    return
                }
                let name = result.title ?? pageTitle
                phase = .saved(result.existed == true ? "Already saved: \(name)" : "Saved: \(name)")
            } else if let jwt = ReaderSharing.sessionKeychain.load(), !jwt.isEmpty {
                installSessionCookie(jwt: jwt, base: base)
                let article = try await client.createArticle(url: pageURL, html: pageHTML)
                let name = article.title ?? pageTitle
                phase = article.fetchStatus == "failed"
                    ? .saved("Saved, but fetching failed: \(name). Open it in Read Later to paste the text.")
                    : .saved(article.existed == true ? "Already saved: \(name)" : "Saved: \(name)")
            } else {
                phase = .failed("Open Read Later and sign in first, then share again.")
            }
        } catch {
            let message = (error as? APIError).map { api in
                switch api {
                case .unauthorized: return "Sign in again in Read Later, then share again."
                case .transport(let m): return m
                default: return error.localizedDescription
                }
            } ?? error.localizedDescription
            phase = .failed("Save failed: \(message)")
        }
    }

    private func installSessionCookie(jwt: String, base: URL) {
        guard let host = base.host else { return }
        var properties: [HTTPCookiePropertyKey: Any] = [
            .name: "jwt",
            .value: jwt,
            .domain: host,
            .path: "/",
        ]
        if base.scheme == "https" { properties[.secure] = "TRUE" }
        if let cookie = HTTPCookie(properties: properties) {
            HTTPCookieStorage.shared.setCookie(cookie)
        }
    }

    func finish() { onFinish?() }
    func cancel() { onCancel?() }
}

private struct ShareSaveView: View {
    @ObservedObject var model: ShareSaveModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Read later")
                .font(.custom("Iowan Old Style", size: 24).weight(.semibold))
            switch model.phase {
            case .loading:
                Text("Loading…").foregroundStyle(.secondary)
            case .ready, .saving:
                Text(model.pageTitle)
                    .font(.custom("Iowan Old Style", size: 19))
                    .lineLimit(3)
                Text(model.pageURL)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                HStack(spacing: 8) {
                    Button(model.phase == .saving ? "Saving…" : "Save to Read Later") {
                        Task { await model.save() }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.phase == .saving)
                    Button("Cancel", role: .cancel) { model.cancel() }
                        .buttonStyle(.bordered)
                }
            case .saved(let message):
                Label(message, systemImage: "checkmark.circle")
                    .font(.system(size: 14))
                Button("Done") { model.finish() }
                    .buttonStyle(.borderedProminent)
            case .failed(let message):
                Text(message)
                    .font(.system(size: 14))
                HStack(spacing: 8) {
                    if !model.pageURL.isEmpty {
                        Button("Retry") { Task { await model.save() } }
                            .buttonStyle(.bordered)
                    }
                    Button("Done") { model.finish() }
                        .buttonStyle(.borderedProminent)
                }
            }
            Spacer()
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}
