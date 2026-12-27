#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Foundation

// MARK: - Errors

/// HTTP failures from the API. The web client (`site/Database.ts`) treats 401
/// as "not authorized — route to login" and suppresses its toasts; 403
/// `Missing X-Requested-With header` means the XHR header was omitted.
public enum APIError: Error, Equatable {
    case unauthorized(message: String?)
    case forbidden(message: String?)
    case notFound(message: String?)
    case clientError(status: Int, message: String?)
    case serverError(status: Int, message: String?)
    case decoding(String)
    case transport(String)
}

// MARK: - Client

/// Async/await URLSession client for the Commonplace API.
///
/// - Sends `X-Requested-With: XMLHttpRequest` on every mutating request
///   (POST/PUT/PATCH/DELETE), required by `requireXhr` for all non-GET/HEAD
///   routes under `/api`.
/// - Session auth is the httpOnly `jwt` cookie set by register/login; the
///   shared `HTTPCookieStorage` persists it automatically, so no manual
///   token handling is needed. Use `validateSession()` (`GET /api/user/me`,
///   200 empty when signed in) to check auth state.
/// - Successful JSON bodies are `{ data: <payload> }` (asyncWrapper); error
///   bodies are `{ message: <string> }`.
public final class APIClient: Sendable {
    /// The error delegate (axios-interceptor analog, plan §2.4):
    /// every failure this client throws is reported here first, so
    /// the app's ToastHost is the one error surface. The host app
    /// installs it (AppState); nil in tests. Which errors toast is
    /// `toastMessage(for:)` — 401 stays with the auth flow.
    public static var errorReporter: (@Sendable (APIError) -> Void)?

    /// Report-then-throw helper for the perform* plumbing.
    static func reported(_ error: APIError) -> APIError {
        Log.api.error("API error: \(error.localizedDescription, privacy: .public)")
        errorReporter?(error)
        return error
    }

    public let baseURL: URL
    private let session: URLSession

    /// The client's own session (U14): 30s per-request / 120s
    /// per-resource timeouts so a hung server fails into the
    /// Retry/toast paths instead of spinning forever.
    /// `waitsForConnectivity` stays **false** deliberately: the
    /// web client fails fast offline (toast + Retry, offline pin
    /// queue), and waiting would silently stall loads and make
    /// cancellation ambiguous. Cookies stay in the shared
    /// storage so the `jwt` session persists across launches
    /// and the widget snapshot can read it.
    public static func makeSession() -> URLSession {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 120
        config.waitsForConnectivity = false
        config.httpCookieStorage = .shared
        config.httpShouldSetCookies = true
        config.httpCookieAcceptPolicy = .always
        return URLSession(configuration: config)
    }

    public init(baseURL: URL, session: URLSession? = nil) {
        self.baseURL = baseURL
        self.session = session ?? Self.makeSession()
    }

    /// Drop every cookie stored for `baseURL`'s host (server
    /// switch): the old server's `jwt` must never ride to the
    /// new one, and the widget snapshot re-reads from here.
    public static func purgeCookies(for baseURL: URL) {
        let storage = HTTPCookieStorage.shared
        for cookie in storage.cookies(for: baseURL) ?? [] {
            storage.deleteCookie(cookie)
        }
    }

    /// Transport failures become `.transport` + a toast — except
    /// cancellation, which is rethrown as `CancellationError`
    /// and never reported (web interceptor parity; a cancelled
    /// poll/typeahead must not read as "unreachable").
    static func transportError(_ error: Error, quiet: Bool = false) -> Error {
        if isCancellation(error) { return CancellationError() }
        let api = APIError.transport(error.localizedDescription)
        return quiet ? api : reported(api)
    }

    // MARK: - Plumbing

    /// Shared coders: ISO8601 formatter creation is expensive and was
    /// repeated on every request.
    public static let sharedDecoder: JSONDecoder = makeDecoder()
    public static let sharedEncoder = JSONEncoder()

    public static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        let withFractional = ISO8601DateFormatter()
        withFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let string = try container.decode(String.self)
            if let date = withFractional.date(from: string) { return date }
            if let date = plain.date(from: string) { return date }
            throw DecodingError.dataCorruptedError(
                in: container, debugDescription: "Invalid ISO8601 date: \(string)")
        }
        return decoder
    }

    private static func queryItems(_ query: [String: String]) -> [URLQueryItem] {
        query.map { URLQueryItem(name: $0.key, value: $0.value) }
    }

    /// This client's provenance identity (which application is
    /// calling), sent on every request so timer mutations are
    /// attributable in the audit trail.
    public static var clientApp: String {
        #if os(macOS)
        return clientAppID(bundleID: Bundle.main.bundleIdentifier, isMac: true)
        #else
        return clientAppID(bundleID: Bundle.main.bundleIdentifier, isMac: false)
        #endif
    }

    private func request(path: String, method: String, query: [String: String] = [:],
                         body: (any Encodable)? = nil,
                         headers: [String: String] = [:]) throws -> URLRequest {
        var components = URLComponents(url: baseURL.appendingPathComponent(path),
                                       resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = Self.queryItems(query) }
        guard let url = components.url else {
            throw APIError.transport("Invalid URL for path: \(path)")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(Self.clientApp, forHTTPHeaderField: "X-Client-App")
        for (name, value) in headers {
            req.setValue(value, forHTTPHeaderField: name)
        }
        if method != "GET" && method != "HEAD" {
            req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        }
        if let body {
            req.httpBody = try Self.sharedEncoder.encode(AnyEncodable(body))
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    private func mapError(status: Int, body: Data?, quiet: Bool = false) -> APIError {
        let message: String?
        if let body, !body.isEmpty {
            message = try? Self.sharedDecoder.decode(APIErrorBody.self, from: body).message
        } else {
            message = nil
        }
        let mapped: APIError
        switch status {
        case 401: mapped = .unauthorized(message: message)
        case 403: mapped = .forbidden(message: message)
        case 404: mapped = .notFound(message: message)
        case 400..<500: mapped = .clientError(status: status, message: message)
        default: mapped = .serverError(status: status, message: message)
        }
        return quiet ? mapped : Self.reported(mapped)
    }

    /// `quiet` calls (recordOpened) never reach the error
    /// delegate: best-effort bookkeeping must not toast.
    private func perform<T: Decodable>(_ req: URLRequest, as type: T.Type = T.self,
                                       quiet: Bool = false) async throws -> T {
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw Self.transportError(error, quiet: quiet)
        }
        guard let http = response as? HTTPURLResponse else {
            throw Self.transportError(URLError(.badServerResponse), quiet: quiet)
        }
        guard (200..<300).contains(http.statusCode) else {
            throw mapError(status: http.statusCode, body: data, quiet: quiet)
        }
        if T.self == EmptyResponse.self {
            return EmptyResponse() as! T
        }
        do {
            let envelope = try Self.sharedDecoder.decode(APIEnvelope<T>.self, from: data)
            return envelope.data
        } catch {
            let api = APIError.decoding(error.localizedDescription)
            throw quiet ? api : Self.reported(api)
        }
    }

    private func performEmpty(_ req: URLRequest, quiet: Bool = false) async throws {
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw Self.transportError(error, quiet: quiet)
        }
        guard let http = response as? HTTPURLResponse else {
            throw Self.transportError(URLError(.badServerResponse), quiet: quiet)
        }
        guard (200..<300).contains(http.statusCode) else {
            throw mapError(status: http.statusCode, body: data, quiet: quiet)
        }
    }

    private func get<T: Decodable>(_ path: String, query: [String: String] = [:]) async throws -> T {
        try await perform(try request(path: path, method: "GET", query: query))
    }

    /// A paged GET that also surfaces X-Total-Count (web notePageTotal),
    /// so callers show true totals instead of page-size heuristics.
    public func getPaged<T: Decodable & Sendable>(_ path: String, query: [String: String] = [:]) async throws -> Paged<T> {
        let req = try request(path: path, method: "GET", query: query)
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await session.data(for: req) }
        catch { throw Self.transportError(error) }
        guard let http = response as? HTTPURLResponse else { throw Self.transportError(URLError(.badServerResponse)) }
        guard (200..<300).contains(http.statusCode) else { throw mapError(status: http.statusCode, body: data) }
        do {
            let envelope = try Self.sharedDecoder.decode(APIEnvelope<T>.self, from: data)
            let raw = http.value(forHTTPHeaderField: "X-Total-Count")
            return Paged(value: envelope.data, total: raw.flatMap(Int.init))
        } catch { throw Self.reported(.decoding(error.localizedDescription)) }
    }

    private func post<T: Decodable, B: Encodable>(_ path: String, body: B? = nil,
                                                 query: [String: String] = [:],
                                                 quiet: Bool = false,
                                                 headers: [String: String] = [:]) async throws -> T {
        try await perform(try request(path: path, method: "POST", query: query, body: body, headers: headers), quiet: quiet)
    }

    private func put<T: Decodable, B: Encodable>(_ path: String, body: B? = nil,
                                                query: [String: String] = [:],
                                                quiet: Bool = false,
                                                headers: [String: String] = [:]) async throws -> T {
        try await perform(try request(path: path, method: "PUT", query: query, body: body, headers: headers), quiet: quiet)
    }

    private func delete<T: Decodable>(_ path: String,
                                      headers: [String: String] = [:]) async throws -> T {
        try await perform(try request(path: path, method: "DELETE", headers: headers))
    }

    private func deleteEmpty(_ path: String) async throws {
        try await performEmpty(try request(path: path, method: "DELETE"))
    }

    // MARK: - Auth (`/api/user`)

    /// User endpoints answer raw `{ message, user: <id> }` (no `{data:}` envelope).
    public struct AuthMessage: Codable {
        public var message: String?
        public var user: String?
    }

    private func performRaw<T: Decodable>(_ req: URLRequest, as type: T.Type = T.self) async throws -> T {
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw Self.transportError(error)
        }
        guard let http = response as? HTTPURLResponse else {
            throw Self.transportError(URLError(.badServerResponse))
        }
        guard (200..<300).contains(http.statusCode) else {
            throw mapError(status: http.statusCode, body: data)
        }
        do {
            return try Self.makeDecoder().decode(T.self, from: data)
        } catch {
            throw Self.reported(.decoding(error.localizedDescription))
        }
    }

    public func register(username: String, password: String) async throws -> AuthMessage {
        try await performRaw(try request(path: "user", method: "PUT",
                                         body: ["username": username, "password": password]))
    }

    /// The server's one fixed account name (#585/#618/#619 ruling:
    /// no app ever asks the user for a username; this is sent
    /// internally, the way the web login does).
    public static let fixedAccountUsername = "commonplace"

    public func login(username: String, password: String) async throws -> AuthMessage {
        try await performRaw(try request(path: "user/auth", method: "POST",
                                         body: ["username": username, "password": password]))
    }

    /// Session check: 200 (empty data) when the `jwt` cookie is valid, 401 otherwise.
    public func validateSession() async throws {
        let _: EmptyResponse = try await get("user/me")
    }

    /// Test Connection (standard server form): any HTTP answer —
    /// including 401 signed-out — proves reachability; only a
    /// transport failure is unreachable. Never toasts.
    public func testConnection() async -> ConnectionTestOutcome {
        let attempted: String = {
            guard let host = baseURL.host else { return baseURL.absoluteString }
            if let port = baseURL.port { return "\(host):\(port)" }
            return host
        }()
        do {
            let req = try request(path: "user/me", method: "GET")
            let (_, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                return .unreachable(attempted: attempted)
            }
            return .reachable(status: http.statusCode)
        } catch {
            return .unreachable(attempted: attempted)
        }
    }

    /// The current `jwt` session cookie value for this client's
    /// host, so the app can capture it into the Keychain.
    public func sessionCookieValue() -> String? {
        HTTPCookieStorage.shared.cookies(for: baseURL)?
            .first(where: { $0.name == "jwt" })?.value
    }

    /// Reinstall a Keychain-held session cookie (launch after the
    /// cookie store lost it). No-op for an empty value.
    public func installSessionCookie(_ value: String?) {
        guard let value, !value.isEmpty, let host = baseURL.host else { return }
        if sessionCookieValue() == value { return }
        guard let cookie = HTTPCookie(properties: [
            .domain: host, .path: "/", .name: "jwt", .value: value,
            .expires: Date(timeIntervalSinceNow: 7 * 24 * 60 * 60),
        ]) else { return }
        HTTPCookieStorage.shared.setCookie(cookie)
    }

    // MARK: - Personal API tokens (`/api/user/api-tokens`)

    /// One personal API token as settings lists it. Plaintext
    /// (`token`) comes back only on create — mint-and-copy; the
    /// app never asks the user to paste one back in.
    public struct PersonalAPIToken: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var name: String
        public var prefix: String
        public var token: String?
        public var expiresAt: Date?
        public var lastUsedAt: Date?
        public var revokedAt: Date?
        public var createdAt: Date?

        public init(id: String, name: String, prefix: String, token: String? = nil,
                    expiresAt: Date? = nil, lastUsedAt: Date? = nil,
                    revokedAt: Date? = nil, createdAt: Date? = nil) {
            self.id = id
            self.name = name
            self.prefix = prefix
            self.token = token
            self.expiresAt = expiresAt
            self.lastUsedAt = lastUsedAt
            self.revokedAt = revokedAt
            self.createdAt = createdAt
        }
    }

    public func createPersonalAPIToken(name: String) async throws -> PersonalAPIToken {
        try await post("user/api-tokens", body: ["name": name])
    }

    public func listPersonalAPITokens() async throws -> [PersonalAPIToken] {
        try await get("user/api-tokens")
    }

    public func revokePersonalAPIToken(id: String) async throws -> PersonalAPIToken {
        try await delete("user/api-tokens/\(id)")
    }

    public func logout() async throws {
        let _: EmptyResponse = try await post("user/logout", body: EmptyBody())
    }

    public func logoutEverywhere() async throws {
        let _: EmptyResponse = try await post("user/logout-everywhere", body: EmptyBody())
    }

    public func changePassword(username: String, oldPassword: String,
                               newPassword: String) async throws -> AuthMessage {
        try await performRaw(try request(path: "user/changepass", method: "PUT",
                                         body: ["username": username, "oldPassword": oldPassword, "newPassword": newPassword]))
    }

    // MARK: - Notes (`/api/note`)

    public func createNote(title: String? = nil, work: String? = nil) async throws -> Note {
        var body: [String: String] = [:]
        if let title { body["title"] = title }
        if let work { body["work"] = work }
        // POST /note is the one unwrapped endpoint: it returns the raw
        // record, not the usual { data: … } envelope (the server keeps
        // it that way for its other clients).
        return try await performRaw(try request(path: "note", method: "POST", body: body))
    }

    /// A plain Note on a PDF page (web createNoteForWorkPage).
    public func createNoteForWorkPage(workId: String, page: Int) async throws -> Note {
        try await performRaw(try request(
            path: "note", method: "POST",
            body: ["work": workId, "page": String(page)]))
    }

    public func findNotes(searchString: String) async throws -> [Note] {
        try await put("note/find", body: ["searchString": searchString])
    }

    private struct UnifiedSearchBody: Encodable { let query: String; let limit: Int }
    private struct NoteIdsBody: Encodable { let noteIds: [String] }

    public func unifiedSearch(query: String, limit: Int = 50) async throws -> [UnifiedSearchItem] {
        try await post("note/unified-search", body: UnifiedSearchBody(query: query, limit: limit))
    }

    public struct BulkMarkdownResult: Codable, Sendable {
        public var noteId: String?
        public var success: Bool?
        public var nick: String?
        public var title: String?
        public var error: String?
    }

    /// Server markdown export lines for clipboard (web bulkGetNotesForMarkdown).
    public func bulkMarkdown(noteIds: [String]) async throws -> [BulkMarkdownResult] {
        try await post("note/bulk-markdown", body: NoteIdsBody(noteIds: noteIds))
    }

    public func filterNotes(piles: [String] = [], ideas: [String] = [],
                            skip: Int = 0, limit: Int = 500) async throws -> [Note] {
        var q: [String: String] = ["skip": String(skip), "limit": String(limit)]
        if !piles.isEmpty { q["piles"] = piles.joined(separator: ",") }
        if !ideas.isEmpty { q["ideas"] = ideas.joined(separator: ",") }
        return try await get("note/filter", query: q)
    }

    public func recentNotes(page: Int = 1) async throws -> [Note] {
        try await get("note/all/\(page)")
    }

    /// Recent notes with the X-Total-Count total when the server
    /// sends one (open-ended otherwise), for replace-paging.
    public func recentNotesPaged(page: Int = 1) async throws -> Paged<[Note]> {
        try await getPaged("note/all/\(page)")
    }

    public func filterNotesPaged(piles: [String] = [], ideas: [String] = [],
                                 skip: Int = 0, limit: Int = 500) async throws -> Paged<[Note]> {
        var q: [String: String] = ["skip": String(skip), "limit": String(limit)]
        if !piles.isEmpty { q["piles"] = piles.joined(separator: ",") }
        if !ideas.isEmpty { q["ideas"] = ideas.joined(separator: ",") }
        return try await getPaged("note/filter", query: q)
    }

    public func unfiledNotes(page: Int = 1) async throws -> [Note] {
        try await get("note/file/\(page)")
    }

    public func unfiledNotesPaged(page: Int = 1) async throws -> Paged<[Note]> {
        try await getPaged("note/file/\(page)")
    }

    public func flipDeck(since: String? = nil) async throws -> [Note] {
        var q: [String: String] = [:]
        if let since { q["since"] = since }
        return try await get("note/flip", query: q)
    }

    public func noteByNick(_ nick: String) async throws -> [Note] {
        try await get("note/nick/\(nick)")
    }

    public func note(id: String) async throws -> [Note] {
        try await get("note/\(id)")
    }

    public func updateNote(id: String, _ update: NoteUpdate) async throws -> Note {
        try await put("note/\(id)", body: update)
    }

    /// The edit form's one staged PUT (U8): explicit nulls clear
    /// fields, an omitted year keeps the stored one — see
    /// `NotePutBody`. Partial updates (Flip, maintenance, bulk
    /// authors) keep `NoteUpdate`, whose nil optionals omit.
    public func updateNote(id: String, body: NotePutBody) async throws -> Note {
        try await put("note/\(id)", body: body)
    }

    public func deleteNote(id: String) async throws {
        try await deleteEmpty("note/\(id)")
    }

    public func addWorkToNote(noteId: String, workId: String) async throws -> Note {
        try await put("note/\(noteId)/work", body: ["newWork": workId])
    }

    public func createWorkForNote(noteId: String, name: String) async throws -> Note {
        try await put("note/\(noteId)/work/create", body: ["newWork": name])
    }

    public func addIdeaToNote(noteId: String, ideaId: String) async throws -> Note {
        try await put("note/\(noteId)/idea", body: ["id": ideaId])
    }

    public func createIdeaForNote(noteId: String, name: String) async throws -> Note {
        try await put("note/\(noteId)/idea/create", body: ["name": name])
    }

    public func removeIdeaFromNote(noteId: String, ideaId: String) async throws -> Note {
        try await delete("note/\(noteId)/idea/\(ideaId)")
    }

    public func addPileToNote(noteId: String, pileId: String) async throws -> Note {
        try await put("note/\(noteId)/pile", body: ["id": pileId])
    }

    public func createPileForNote(noteId: String, name: String) async throws -> Note {
        try await put("note/\(noteId)/pile/create", body: ["name": name])
    }

    public func removePileFromNote(noteId: String, pileId: String) async throws -> Note {
        try await delete("note/\(noteId)/pile/\(pileId)")
    }

    public func reviewNote(id: String, rating: String) async throws -> ReviewResult {
        try await post("note/\(id)/review", body: ["rating": rating])
    }

    public struct OpenCount: Codable, Sendable {
        public var openCount: Int?
    }

    /// Best-effort and silent (plan §2.6): opened-counts never
    /// toast and callers ignore the result. Quiet end to end.
    public func recordNoteOpened(id: String) async throws -> OpenCount {
        try await post("note/\(id)/opened", body: EmptyBody(), quiet: true)
    }

    public struct TitleSuggestion: Codable { public var suggested_title: String? }
    public struct IdeaSuggestion: Codable { public var suggested_ideas: [String]? }

    public func suggestTitle(noteId: String) async throws -> TitleSuggestion {
        try await get("note/\(noteId)/title/suggest")
    }

    public func suggestIdeas(noteId: String) async throws -> IdeaSuggestion {
        try await get("note/\(noteId)/ideas/suggest")
    }

    public struct BulkNoteResult: Codable, Sendable {
        public var noteId: String?
        public var success: Bool?
        public var textUpdated: Bool?
        public var titleUpdated: Bool?
        public var suggestedTitle: String?
    }

    public func bulkOcr(noteIds: [String]) async throws -> [BulkNoteResult] {
        try await post("note/bulk-ocr", body: ["noteIds": noteIds])
    }

    public func bulkSuggestTitles(noteIds: [String]) async throws -> [BulkNoteResult] {
        try await post("note/bulk-suggest-titles", body: ["noteIds": noteIds])
    }

    // MARK: Images & OCR

    /// Raw bytes of a note's nth image (1-based), session cookie attached.
    /// Image fetches are quiet (rows retry on appear; a missing
    /// thumbnail must not toast) and cancellation stays silent.
    public func noteImageData(noteId: String, index: Int) async throws -> Data {
        let req = try request(path: "note/\(noteId)/images/\(index)", method: "GET")
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await session.data(for: req) }
        catch { throw Self.transportError(error, quiet: true) }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw mapError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data, quiet: true)
        }
        return data
    }

    public struct PdfFileItem: Codable, Sendable, Identifiable {
        public var _id: String?
        public var filename: String?
        public var pageCount: Int?
        public var highlightCount: Int?
        public var readingPosition: PdfReadingPosition?
        public var works: [String]?
        public var workRecords: [PopulatedRef]?
        public var id: String { _id ?? "" }
    }

    public struct PdfReadingPositionUpdate: Decodable, Equatable, Sendable {
        public var position: PdfReadingPosition?
        public var applied: Bool
    }

    private struct PdfReadingPositionResponse: Decodable {
        var position: PdfReadingPosition?
    }

    private struct PdfReadingPositionBody: Encodable {
        var page: Int
        var updatedAt: Int64
    }

    /// PDFs attached to a work, newest first (`GET /pdf/by-work/:id`).
    public func pdfsForWork(id: String) async throws -> [PdfFileItem] {
        try await get("pdf/by-work/\(id)")
    }

    /// The server's stamped PDF reading position, for resume on
    /// open. Quiet: a failed lookup must not toast over a reader
    /// that can still use its local copy.
    public func pdfReadingPosition(id: String) async throws -> PdfReadingPosition? {
        let response: PdfReadingPositionResponse = try await perform(
            try request(path: "pdf/\(id)/position", method: "GET"), quiet: true)
        return response.position
    }

    /// Report a stamped PDF reading position. The server applies
    /// it only when its stamp is at least as new as the stored
    /// one. Quiet: the local copy stands when a save fails.
    @discardableResult
    public func updatePdfReadingPosition(
        id: String, position: PdfReadingPosition
    ) async throws -> PdfReadingPositionUpdate {
        try await put(
            "pdf/\(id)/position",
            body: PdfReadingPositionBody(
                page: position.page,
                updatedAt: position.updatedAtMilliseconds),
            quiet: true)
    }

    public func pdf(id: String) async throws -> PdfFileItem {
        try await get("pdf/\(id)")
    }

    public struct PdfUploadResult: Decodable, Sendable {
        public var pdf: PdfFileItem?
        /// Same bytes were already stored; the work was linked
        /// to the existing record instead of duplicating it.
        public var existed: Bool
    }

    /// Attach a PDF to a work (`POST /pdf`, multipart pdf +
    /// workId). The server dedupes by hash, background-matches
    /// baked highlights to existing Notes, and indexes text.
    /// It never creates Notes, and this call never asks it to:
    /// note-creating import stays behind the server's explicit
    /// confirmCreateNotes gate, which no native UI sends.
    public func uploadPdf(
        workId: String, data: Data, filename: String
    ) async throws -> PdfUploadResult {
        var req = try request(path: "pdf", method: "POST")
        let boundary = "Boundary-\(UUID().uuidString)"
        req.setValue("multipart/form-data; boundary=\(boundary)",
                     forHTTPHeaderField: "Content-Type")
        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"pdf\"; filename=\"\(filename)\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: application/pdf\r\n\r\n".data(using: .utf8)!)
        body.append(data)
        body.append("\r\n--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"workId\"\r\n\r\n".data(using: .utf8)!)
        body.append(workId.data(using: .utf8)!)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)
        let (respData, response): (Data, URLResponse)
        do { (respData, response) = try await session.upload(for: req, from: body) }
        catch { throw Self.transportError(error) }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw mapError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: respData)
        }
        do {
            return try Self.sharedDecoder.decode(
                APIEnvelope<PdfUploadResult>.self, from: respData).data
        } catch {
            throw Self.reported(.decoding(error.localizedDescription))
        }
    }

    /// Remove a PDF from Commonplace (`DELETE /pdf/:id`).
    /// Highlight notes are kept (server rule).
    public func deletePdf(id: String) async throws {
        try await deleteEmpty("pdf/\(id)")
    }

    public func pdfHighlights(id: String) async throws -> [PdfHighlight] {
        try await get("pdf/\(id)/highlights")
    }

    public struct PdfHighlightCreateBody: Encodable, Sendable {
        public var page: Int
        public var rects: [PdfRect]
        public var quote: String
        public var workId: String?
        public var kind: String?
        public var strokes: [PdfStroke]?
        public var noteId: String?
        public var piece: Int?
        public var take: String?

        public init(
            page: Int, rects: [PdfRect], quote: String, workId: String? = nil,
            kind: String? = nil, strokes: [PdfStroke]? = nil,
            noteId: String? = nil, piece: Int? = nil, take: String? = nil
        ) {
            self.page = page
            self.rects = rects
            self.quote = quote
            self.workId = workId
            self.kind = kind
            self.strokes = strokes
            self.noteId = noteId
            self.piece = piece
            self.take = take
        }
    }

    public struct PdfHighlightCreateResult: Decodable, Sendable {
        public var highlight: PdfHighlight?
        public var note: NoteID?
        public var existed: Bool?

        public struct NoteID: Decodable, Sendable {
            public var _id: String?
        }
    }

    public func createPdfHighlight(
        id: String, _ body: PdfHighlightCreateBody
    ) async throws -> PdfHighlightCreateResult {
        try await post("pdf/\(id)/highlight", body: body)
    }

    public struct PdfHighlightUpdateResult: Decodable, Sendable {
        public var highlight: PdfHighlight?
    }

    private struct PdfHighlightStrokesBody: Encodable { var strokes: [PdfStroke] }
    private struct PdfHighlightQuoteBody: Encodable { var quote: String }

    @discardableResult
    public func updatePdfHighlightStrokes(
        id: String, highlightId: String, strokes: [PdfStroke]
    ) async throws -> PdfHighlightUpdateResult {
        try await put(
            "pdf/\(id)/highlight/\(highlightId)",
            body: PdfHighlightStrokesBody(strokes: strokes))
    }

    @discardableResult
    public func updatePdfHighlightQuote(
        id: String, highlightId: String, quote: String
    ) async throws -> PdfHighlightUpdateResult {
        try await put(
            "pdf/\(id)/highlight/\(highlightId)",
            body: PdfHighlightQuoteBody(quote: quote))
    }

    /// Deletes the anchor and, by default, its Note. Keeping the
    /// Note is for undoing one piece of a pinned multi-mark note.
    public func deletePdfHighlight(
        id: String, highlightId: String, keepNote: Bool = false
    ) async throws {
        try await performEmpty(try request(
            path: "pdf/\(id)/highlight/\(highlightId)", method: "DELETE",
            query: keepNote ? ["deleteNote": "0"] : [:]))
    }

    /// Raw bytes of an attached PDF file, session cookie attached
    /// (`GET /pdf/:id/file`). Errors surface (the reader shows them).
    public func pdfFileData(id: String) async throws -> Data {
        let req = try request(path: "pdf/\(id)/file", method: "GET")
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await session.data(for: req) }
        catch { throw Self.transportError(error) }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw mapError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data)
        }
        return data
    }

    /// Authorized URL for a note's nth image (for AsyncImage), with the
    /// session cookie stored in the shared cookie storage.
    public func noteImageURL(noteId: String, index: Int) -> URL {
        baseURL.appendingPathComponent("note/\(noteId)/images/\(index)")
    }

    public func uploadNoteImage(noteId: String, data: Data, filename: String = "photo.jpg") async throws {
        _ = try await uploadNoteImageData(noteId: noteId, data: data, filename: filename)
    }

    /// Upload and return the note text the server now holds
    /// (`data.newNote.text`): the server auto-OCRs the new image
    /// into the text, and the editor merges it under the
    /// `_serverText` guard (Kit `ocrAdoptedText`) instead of
    /// saving stale text back over it. Nil when the response
    /// carries no text.
    public func uploadNoteImageText(noteId: String, data: Data, filename: String = "photo.jpg") async throws -> String? {
        let respData = try await uploadNoteImageData(noteId: noteId, data: data, filename: filename)
        struct UploadReply: Decodable {
            struct Payload: Decodable {
                struct NewNote: Decodable { var text: String? }
                var newNote: NewNote?
            }
            var data: Payload?
        }
        return (try? JSONDecoder().decode(UploadReply.self, from: respData))?.data?.newNote?.text
    }

    /// OCR text of a note's images without writing it.
    public func ocrNoteText(noteId: String) async throws -> String {
        try await perform(try request(path: "note/\(noteId)/ocr", method: "GET"))
    }

    private func uploadNoteImageData(noteId: String, data: Data, filename: String) async throws -> Data {
        try await uploadImageData(path: "note/\(noteId)/image", data: data, filename: filename)
    }

    private func uploadImageData(path: String, data: Data, filename: String) async throws -> Data {
        var req = try request(path: path, method: "PUT")
        let boundary = "Boundary-\(UUID().uuidString)"
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        // MIME + extension come from the bytes (U14): a PNG from
        // the picker must not upload labelled image/jpeg.
        let parts = uploadImageParts(data: data, filename: filename)
        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"image\"; filename=\"\(parts.filename)\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: \(parts.mime)\r\n\r\n".data(using: .utf8)!)
        body.append(data)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)
        let (respData, response): (Data, URLResponse)
        do { (respData, response) = try await session.upload(for: req, from: body) }
        catch { throw Self.transportError(error) }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw mapError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: respData)
        }
        return respData
    }

    public func deleteNoteImage(noteId: String, filename: String) async throws {
        try await performEmpty(try request(path: "note/\(noteId)/image/", method: "DELETE",
                                           body: ["filename": filename]))
    }

    /// OCR text for all of a note's images ('' when none has text).
    public func ocrText(noteId: String) async throws -> String {
        try await get("note/\(noteId)/ocr")
    }

    public func importNotesCsv(_ importList: String) async throws -> TimeImportResult {
        try await put("note/import/csv", body: ["importList": importList])
    }

    public func importNotesInstapaper(_ importList: String) async throws -> TimeImportResult {
        try await put("note/import/instapaper", body: ["importList": importList])
    }

    public func importNotesForWork(workId: String, notesText: String) async throws {
        let _: EmptyResponse = try await put("note/import/work/\(workId)", body: ["notesText": notesText])
    }

    public func importNotesKindle(_ importList: String) async throws -> TimeImportResult {
        try await put("note/import/kindle", body: ["importList": importList])
    }

    // MARK: - Page scans (`/api/scan`)

    public func createScanBatch(workId: String) async throws -> ScanBatch {
        try await post("scan", body: ["work": workId])
    }

    public func scansForWork(_ workId: String) async throws -> [ScanBatch] {
        try await get("scan/work/\(workId)")
    }

    public func scan(id: String) async throws -> ScanData {
        try await get("scan/\(id)")
    }

    public func addScanPage(batchId: String, data: Data, filename: String = "scan.jpg") async throws -> ScanPage {
        let respData = try await uploadImageData(path: "scan/\(batchId)/pages", data: data, filename: filename)
        do {
            return try Self.sharedDecoder.decode(APIEnvelope<ScanPage>.self, from: respData).data
        } catch {
            throw Self.reported(.decoding(error.localizedDescription))
        }
    }

    public func extractScan(batchId: String, rerun: Bool = false) async throws -> ScanData {
        try await post("scan/\(batchId)/extract", body: ["rerun": rerun])
    }

    // MARK: - Authors (`/api/auth`)

    public func createAuthor(name: String) async throws -> Author {
        try await post("auth", body: ["name": name])
    }

    public func autocompleteAuthors(_ string: String) async throws -> [Author] {
        try await post("auth/autocomplete", body: ["string": string])
    }

    public func autocompleteAuthorsWithCounts(_ string: String) async throws -> [Author] {
        try await post("auth/autocomplete/with-counts", body: ["string": string])
    }

    public func author(id: String) async throws -> Author {
        try await get("auth/\(id)")
    }

    /// Edited-fields-only PUT (plan §2.6/U9). The endpoint
    /// answers `{data: null}` (defaultControllers.updateOne), so
    /// there is nothing to decode; callers keep their draft as
    /// the saved values, exactly like web `useEntityEditor`.
    public func updateAuthor(id: String, body: AuthorUpdateBody) async throws {
        let _: EmptyResponse = try await put("auth/\(id)", body: body)
    }

    public func deleteAuthor(id: String) async throws {
        try await deleteEmpty("auth/\(id)")
    }

    public func authorNotes(id: String, skip: Int = 0, limit: Int = 500) async throws -> [Note] {
        try await get("auth/\(id)/notes",
                      query: ["skip": String(skip), "limit": String(limit)])
    }

    /// All notes by or on works by this author (web AuthorNotes page).
    public func authorAllNotes(id: String, skip: Int = 0, limit: Int = 500) async throws -> [Note] {
        try await get("auth/\(id)/all-notes",
                      query: ["skip": String(skip), "limit": String(limit)])
    }

    public func authorAllNotesPaged(id: String, skip: Int = 0, limit: Int = 500) async throws -> Paged<[Note]> {
        try await getPaged("auth/\(id)/all-notes",
                           query: ["skip": String(skip), "limit": String(limit)])
    }

    public func authorNotesPaged(id: String, skip: Int = 0, limit: Int = 500) async throws -> Paged<[Note]> {
        try await getPaged("auth/\(id)/notes",
                           query: ["skip": String(skip), "limit": String(limit)])
    }

    public func authorWorks(id: String) async throws -> [Work] {
        try await get("auth/\(id)/works")
    }

    public func authorCredits(id: String) async throws -> AuthorCredits {
        try await get("auth/\(id)/credits")
    }

    public func notesAboutAuthor(id: String) async throws -> [Note] {
        try await get("auth/\(id)/notes-about")
    }

    /// Notes about the author with the true total, for the
    /// "showing a of b" heading (web notePageTotal).
    public func notesAboutAuthorPaged(id: String) async throws -> Paged<[Note]> {
        try await getPaged("auth/\(id)/notes-about")
    }

    // MARK: - Works (`/api/work`)

    public func createWork(name: String) async throws -> Work {
        try await post("work", body: ["name": name])
    }

    public func work(id: String) async throws -> Work {
        try await get("work/\(id)")
    }

    /// Edited-fields-only PUT (plan §2.6/U9). The server echoes
    /// the pre-update document (`updateWorkInfo` has no
    /// `new: true`), so the response is deliberately ignored;
    /// callers keep their draft as the saved values.
    public func updateWork(id: String, body: WorkUpdateBody) async throws {
        let _: EmptyResponse = try await put("work/\(id)", body: body)
    }

    public func deleteWork(id: String) async throws {
        try await deleteEmpty("work/\(id)")
    }

    public func autocompleteWorks(_ string: String) async throws -> [Work] {
        try await post("work/autocomplete", body: ["string": string])
    }

    public func autocompleteWorksWithCounts(_ string: String) async throws -> [Work] {
        try await post("work/autocomplete/with-counts", body: ["string": string])
    }

    public func workNotes(id: String, skip: Int = 0, limit: Int = 500, reverse: Bool = false) async throws -> [Note] {
        var q = ["skip": String(skip), "limit": String(limit)]
        if reverse { q["reverse"] = "1" }
        return try await get("work/\(id)/notes", query: q)
    }

    public func workNotesPaged(id: String, skip: Int = 0, limit: Int = 500, reverse: Bool = false, pdf: String? = nil) async throws -> Paged<[Note]> {
        var q = ["skip": String(skip), "limit": String(limit)]
        if reverse { q["reverse"] = "1" }
        // ?pdf=linked|unlinked: the Work page In PDF filter (#479/#480).
        if let pdf { q["pdf"] = pdf }
        return try await getPaged("work/\(id)/notes", query: q)
    }

    public func addPileToWork(workId: String, pileId: String) async throws -> Work {
        try await put("work/\(workId)/pile", body: ["id": pileId])
    }

    public func createPileForWork(workId: String, name: String) async throws -> Work {
        try await put("work/\(workId)/pile/create", body: ["name": name])
    }

    public func removePileFromWork(workId: String, pileId: String) async throws -> Work {
        try await delete("work/\(workId)/pile/\(pileId)")
    }

    public func addIdeaToWork(workId: String, ideaId: String) async throws -> Work {
        try await put("work/\(workId)/idea", body: ["id": ideaId])
    }

    public func createIdeaForWork(workId: String, name: String) async throws -> Work {
        try await put("work/\(workId)/idea/create", body: ["name": name])
    }

    public func removeIdeaFromWork(workId: String, ideaId: String) async throws -> Work {
        try await delete("work/\(workId)/idea/\(ideaId)")
    }

    /// Best-effort and silent, like `recordNoteOpened`.
    public func recordWorkOpened(id: String) async throws -> OpenCount {
        try await post("work/\(id)/opened", body: EmptyBody(), quiet: true)
    }

    // MARK: - Read later articles (`/api/article`)
    //
    // Web site/Database.ts article section. Queue state is derived
    // server-side from the Work's "Read Later" piles; PUT {state}
    // moves the work between them. Save answers the full article
    // with `existed`/`keptExisting` flags in the envelope payload.

    private struct ArticleCreateBody: Encodable {
        var url: String
        var html: String?
        var text: String?
        var title: String?
    }

    /// Save a URL (optionally with supplied page HTML or text).
    /// Re-saving a known URL resurrects it to the queue; the
    /// response then carries `existed: true`.
    public func createArticle(url: String, html: String? = nil,
                              text: String? = nil, title: String? = nil) async throws -> Article {
        try await post("article", body: ArticleCreateBody(url: url, html: html, text: text, title: title))
    }

    /// Queue list: no markdown, newest saved first.
    public func articles(state: String = "unread") async throws -> [Article] {
        try await get("article", query: ["state": state])
    }

    /// Full article with markdown, highlights and work piles/ideas/authors.
    public func article(id: String) async throws -> Article {
        try await get("article/\(id)")
    }

    /// The article for a work, or nil (the endpoint answers
    /// `{data: null}` when there is none, never 404).
    public func articleByWork(_ workId: String) async throws -> Article? {
        let result: Article? = try await get("article/by-work/\(workId)")
        return result
    }

    public struct ArticleUpdateBody: Encodable, Sendable {
        public var state: String?
        public var progress: Double?
        public var markdown: String?
        public var title: String?
        public var publishedAt: String?

        public init(state: String? = nil, progress: Double? = nil,
                    markdown: String? = nil, title: String? = nil,
                    publishedAt: Date? = nil) {
            self.state = state
            self.progress = progress
            self.markdown = markdown
            self.title = title
            self.publishedAt = publishedAt.map { ISO8601DateFormatter().string(from: $0) }
        }
    }

    public func updateArticle(id: String, _ body: ArticleUpdateBody) async throws -> Article {
        try await put("article/\(id)", body: body)
    }

    /// Quiet progress write for the Reader's durable outbox: the
    /// caller owns retries and must not toast on every attempt.
    public func updateArticleProgress(id: String, progress: Double) async throws -> Article {
        try await put("article/\(id)", body: ArticleUpdateBody(progress: progress), quiet: true)
    }

    public struct ArticlePositionUpdate: Decodable, Equatable, Sendable {
        public var position: ArticlePosition?
        public var applied: Bool
    }

    private struct ArticlePositionResponse: Decodable {
        var position: ArticlePosition?
    }

    public struct ArticlePositionReport: Encodable, Equatable, Sendable {
        public var source: String
        public var updatedAt: Int64
        public var anchorText: String?
        public var progress: Double?
        public var positionSeconds: Double?
        public var charOffset: Int?

        public init(
            source: String,
            updatedAt: Date,
            anchorText: String? = nil,
            progress: Double? = nil,
            positionSeconds: Double? = nil,
            charOffset: Int? = nil
        ) {
            self.source = source
            self.updatedAt = Int64((updatedAt.timeIntervalSince1970 * 1_000).rounded())
            self.anchorText = anchorText
            self.progress = progress
            self.positionSeconds = positionSeconds
            self.charOffset = charOffset
        }
    }

    /// Current canonical reading/listening position. Quiet: a
    /// failed adoption check simply keeps the player's spot.
    public func articlePosition(id: String) async throws -> ArticlePosition? {
        let response: ArticlePositionResponse = try await perform(
            try request(path: "article/\(id)/position", method: "GET"), quiet: true)
        return response.position
    }

    /// Report one stamped read/listen activity through the
    /// unified endpoint. Quiet: local copies own retries.
    @discardableResult
    public func updateArticlePosition(
        id: String, _ report: ArticlePositionReport
    ) async throws -> ArticlePositionUpdate {
        try await put("article/\(id)/position", body: report, quiet: true)
    }

    public func refetchArticle(id: String) async throws -> Article {
        try await post("article/\(id)/refetch", body: EmptyBody())
    }

    /// The article only; work, notes and pile memberships stay.
    public func deleteArticle(id: String) async throws {
        let _: EmptyResponse = try await delete("article/\(id)")
    }

    public struct ArticleHighlightBody: Encodable, Sendable {
        public var text: String
        public var prefix: String?
        public var suffix: String?
        public var take: String?
        public var ideaIds: [String]?
        public var newIdeaNames: [String]?
        public var pileIds: [String]?
        public var newPileNames: [String]?

        public init(text: String, prefix: String? = nil, suffix: String? = nil,
                    take: String? = nil, ideaIds: [String]? = nil,
                    newIdeaNames: [String]? = nil, pileIds: [String]? = nil,
                    newPileNames: [String]? = nil) {
            self.text = text
            self.prefix = prefix
            self.suffix = suffix
            self.take = take
            self.ideaIds = ideaIds
            self.newIdeaNames = newIdeaNames
            self.pileIds = pileIds
            self.newPileNames = newPileNames
        }
    }

    /// A highlight is a Note on the work. Re-highlighting exact
    /// text returns the existing highlight with `existed: true`.
    public func createArticleHighlight(id: String, _ body: ArticleHighlightBody) async throws -> ArticleHighlightResult {
        try await post("article/\(id)/highlight", body: body)
    }

    /// Removes the mark only; `deleteNote: true` (the undo path)
    /// also deletes the highlight's own note.
    public func deleteArticleHighlight(id: String, highlightId: String,
                                       deleteNote: Bool = false) async throws -> ArticleHighlightDeleteResult {
        let query: [String: String] = deleteNote ? ["deleteNote": "1"] : [:]
        return try await perform(try request(
            path: "article/\(id)/highlight/\(highlightId)", method: "DELETE", query: query))
    }

    public func articleSaveTokenStatus() async throws -> ArticleSaveTokenStatus {
        try await get("article/save-token")
    }

    /// Create or rotate. Plaintext comes back only here.
    public func createArticleSaveToken() async throws -> ArticleSaveTokenStatus {
        try await post("article/save-token", body: EmptyBody())
    }

    public func deleteArticleSaveToken() async throws -> ArticleSaveTokenStatus {
        try await delete("article/save-token")
    }

    /// The public bookmarklet save (`POST /article/save`): the
    /// scoped token header is the only credential, and the
    /// response is bare `{ ok, … }` JSON. The share extension's
    /// save path when a token exists.
    public func saveArticlePublic(token: String, url: String, html: String? = nil,
                                  text: String? = nil, title: String? = nil) async throws -> ArticlePublicSaveResult {
        var req = try request(path: "article/save", method: "POST",
                              body: ArticleCreateBody(url: url, html: html, text: text, title: title))
        req.setValue(token, forHTTPHeaderField: "X-Commonplace-Save-Token")
        return try await performRaw(req)
    }

    // MARK: - Ideas (`/api/idea`)

    public func createIdea(name: String) async throws -> Idea {
        try await post("idea", body: ["name": name])
    }

    public func idea(id: String) async throws -> Idea {
        try await get("idea/\(id)")
    }

    /// Edited-fields-only PUT; the endpoint answers `{data: null}`.
    public func updateIdea(id: String, body: IdeaUpdateBody) async throws {
        let _: EmptyResponse = try await put("idea/\(id)", body: body)
    }

    public func deleteIdea(id: String) async throws {
        try await deleteEmpty("idea/\(id)")
    }

    public func autocompleteIdeas(_ string: String) async throws -> [Idea] {
        try await post("idea/autocomplete", body: ["string": string])
    }

    public func autocompleteIdeasWithCounts(_ string: String) async throws -> [Idea] {
        try await post("idea/autocomplete/with-counts", body: ["string": string])
    }

    public func ideaNotes(id: String, skip: Int = 0, limit: Int = 500) async throws -> [Note] {
        try await get("idea/\(id)/notes",
                      query: ["skip": String(skip), "limit": String(limit)])
    }

    public func ideaNotesPaged(id: String, skip: Int = 0, limit: Int = 500) async throws -> Paged<[Note]> {
        try await getPaged("idea/\(id)/notes",
                           query: ["skip": String(skip), "limit": String(limit)])
    }

    public func ideaWorks(id: String) async throws -> [Work] {
        try await get("idea/\(id)/works")
    }

    // MARK: - Piles (`/api/pile`)

    public func createPile(name: String) async throws -> Pile {
        try await post("pile", body: ["name": name])
    }

    public func allPiles() async throws -> [Pile] {
        try await get("pile/all")
    }

    public func pile(id: String) async throws -> Pile {
        try await get("pile/\(id)")
    }

    /// Edited-fields-only PUT; the endpoint answers `{data: null}`.
    public func updatePile(id: String, body: PileUpdateBody) async throws {
        let _: EmptyResponse = try await put("pile/\(id)", body: body)
    }

    public func deletePile(id: String) async throws {
        try await deleteEmpty("pile/\(id)")
    }

    public func autocompletePiles(_ string: String) async throws -> [Pile] {
        try await post("pile/autocomplete", body: ["string": string])
    }

    public func autocompletePilesWithCounts(_ string: String) async throws -> [Pile] {
        try await post("pile/autocomplete/with-counts", body: ["string": string])
    }

    public func pileNotes(id: String, skip: Int = 0, limit: Int = 500) async throws -> [Note] {
        try await get("pile/\(id)/notes",
                      query: ["skip": String(skip), "limit": String(limit)])
    }

    public func pileNotesPaged(id: String, skip: Int = 0, limit: Int = 500) async throws -> Paged<[Note]> {
        try await getPaged("pile/\(id)/notes",
                           query: ["skip": String(skip), "limit": String(limit)])
    }

    public func pileWorks(id: String) async throws -> [Work] {
        try await get("pile/\(id)/works")
    }

    // MARK: - Nicks (`/api/nick`)

    /// Fetch-or-mint the display nick for an entity (`PUT` mints when missing).
    public func nickFor(type: String, id: String) async throws -> NickKey {
        try await put("nick/\(type)/\(id)", body: EmptyBody())
    }

    public func nickLookup(_ nick: String) async throws -> NickLookup? {
        try await get("nick/\(nick)")
    }

    /// What became of a deleted/merged entity (`GET nick/former/:type/:id`).
    public func formerLookup(type: String, id: String) async throws -> NickLookup? {
        try await get("nick/former/\(type)/\(id)")
    }

    // MARK: - Pins (`/api/pin`)

    /// Last-write-wins cross-device sync (cap 500 server-side).
    /// The only pin API the clients use: the old list/pin/unpin/
    /// import endpoints had no callers left (the queue + this
    /// sync replaced them) and are deleted so no second,
    /// non-queued star path can reappear (U14).
    public func syncPins(_ ops: [PinSyncOp]) async throws -> [PinItem] {
        try await post("pin/sync", body: ["ops": ops])
    }

    // MARK: - Links (`/api/link`)

    public func linkNotes(leftNick: String, rightNick: String) async throws -> Link {
        try await put("link/", body: ["leftNoteNick": leftNick, "rightNoteNick": rightNick])
    }

    public func linkedNotes(noteId: String) async throws -> [Note] {
        try await get("link/note/\(noteId)")
    }

    /// Notes nearest this note by stored-embedding cosine
    /// similarity, best first (web `getRelatedNotes`). A note
    /// with no embedding comes back empty — no section shown.
    public func relatedNotes(noteId: String, limit: Int = relatedNotesLimit) async throws -> [Note] {
        try await get("note/\(noteId)/related", query: ["limit": String(limit)])
    }

    public func unlinkNotes(a: String, b: String) async throws {
        let _: EmptyResponse = try await delete("link/between/\(a)/\(b)")
    }

    // MARK: - Stats (`/api/stats`)

    // Recent items per type (`GET /api/stats/recent/:type`, envelope-wrapped).
    public func recentAuthors() async throws -> [Author] { try await get("stats/recent/authors") }
    public func recentWorks() async throws -> [Work] { try await get("stats/recent/works") }
    public func recentIdeas() async throws -> [Idea] { try await get("stats/recent/ideas") }
    public func recentPilesList() async throws -> [Pile] { try await get("stats/recent/piles") }
    public func recentItemsNotes() async throws -> [Note] { try await get("stats/recent/notes") }

    /// `GET /api/stats` answers `{success, data}` directly (no `{data:}` envelope).
    /// Quiet: sidebar counts revalidate in the background and a
    /// failed revalidation keeps the cached counts silently.
    public func stats() async throws -> StatsCounts {
        let req = try request(path: "stats", method: "GET")
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw Self.transportError(error, quiet: true)
        }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw mapError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data, quiet: true)
        }
        do {
            let env = try Self.makeDecoder().decode(StatsResponse.self, from: data)
            guard let counts = env.data else { throw APIError.decoding("Missing stats data") }
            return counts
        } catch let error as APIError {
            throw error
        } catch {
            throw APIError.decoding(error.localizedDescription)
        }
    }

    // MARK: - Time (`/api/time`)

    public func listTimeEntries(from: String? = nil, to: String? = nil, kind: String? = nil,
                                pile: String? = nil, limit: Int = 200) async throws -> [TimeEntry] {
        var q: [String: String] = ["limit": String(limit)]
        if let from { q["from"] = from }
        if let to { q["to"] = to }
        if let kind { q["kind"] = kind }
        if let pile { q["pile"] = pile }
        return try await get("time/", query: q)
    }

    public func createTimeEntry(_ body: TimeEntryBody,
                                trigger: String = "unknown",
                                clientApp: String? = nil) async throws -> TimeEntry {
        var headers = ["X-Timer-Trigger": trigger]
        if let clientApp { headers["X-Client-App"] = clientApp }
        return try await post("time/", body: body, headers: headers)
    }

    public func timeEntry(id: String) async throws -> TimeEntry {
        try await get("time/\(id)")
    }

    public func updateTimeEntry(id: String, _ body: TimeEntryBody) async throws -> TimeEntry {
        try await put("time/\(id)", body: body)
    }

    public func deleteTimeEntry(id: String) async throws {
        try await deleteEmpty("time/\(id)")
    }

    public func runningTimer() async throws -> RunningTimerState? {
        let res: RunningTimerResponse = try await get("time/timer")
        return res.timer
    }

    /// Start the shared timer. Callers must have just checked the
    /// server (`timerStartDecision`): local state never authorizes
    /// a start. The explicit-intent + expected-state headers let
    /// the server reject a stale overwrite/resurrection with 409.
    public func setRunningTimer(_ timer: RunningTimerState,
                                trigger: String = "explicit-start",
                                clientApp: String? = nil) async throws {
        var headers = [
            "X-Timer-Trigger": trigger,
            "X-Timer-Intent": "explicit-start",
            "X-Timer-Expected-Started-At": "none",
        ]
        if let clientApp { headers["X-Client-App"] = clientApp }
        let _: RunningTimerResponse = try await put("time/timer", body: timer, headers: headers)
    }

    /// Discard/stop-clear the shared timer, naming the exact timer
    /// meant so a stale discard cannot delete a newer one.
    public func clearRunningTimer(expectedStartedAt: String? = nil,
                                  trigger: String = "discard",
                                  clientApp: String? = nil) async throws {
        var headers = ["X-Timer-Trigger": trigger]
        if let expectedStartedAt {
            headers["X-Timer-Expected-Started-At"] = expectedStartedAt
        }
        if let clientApp { headers["X-Client-App"] = clientApp }
        let _: RunningTimerResponse = try await delete("time/timer", headers: headers)
    }

    /// The timer audit trail, newest first.
    public func timerAudit(limit: Int = 30) async throws -> [TimerAuditEntry] {
        try await get("time/timer-audit", query: ["limit": String(limit)])
    }

    public func timeSummary(date: String? = nil) async throws -> TimeSummary {
        var q: [String: String] = [:]
        if let date { q["date"] = date }
        return try await get("time/summary", query: q)
    }

    public func timeline(pileId: String? = nil) async throws -> TimelineData {
        if let pileId {
            return try await get("stats/timeline", query: ["pile": pileId])
        }
        return try await get("stats/timeline")
    }

    public func recentSubjects(limit: Int = 20) async throws -> [RecentSubject] {
        try await get("time/recent-subjects", query: ["limit": String(limit)])
    }

    public func importTimeEntries(_ entries: [TimeEntryBody]) async throws -> TimeImportResult {
        try await post("time/import", body: ["entries": entries])
    }


    // MARK: - Article listening / TTS (`/api/article/:id/tts`)

    /// Render state for an article's listening audio. `mock` audio is
    /// placeholder tones (server has no ElevenLabs key yet) and must
    /// be labelled as such in UI.
    /// One synthesized chunk, playable while later chunks render.
    /// `startSeconds` is its offset in the full article audio.
    public struct ArticleTtsChunk: Codable, Sendable {
        public var index: Int
        public var chars: Int
        public var charStart: Int
        public var startSeconds: Double
        public var durationSeconds: Double
        public var audioUrl: String
    }

    public struct ArticleTts: Codable, Sendable {
        public var articleId: String
        public var status: String // none | queued | rendering | ready | failed
        public var mode: String // mock | live: what a new render would be
        public var mock: Bool
        public var modelId: String?
        public var voiceId: String?
        public var voiceName: String?
        public var voiceAge: Int?
        public var authorGender: String?
        public var voiceBasis: String?
        public var authorAge: Int?
        public var ageBasis: String?
        public var introText: String?
        public var chars: Int?
        public var chunks: Int?
        // Progressive playback: chunks ready so far (empty on legacy
        // ready renders, which play via the full audio URL), the
        // playable frontier, and estimated full duration.
        public var chunksTotal: Int?
        public var chunksReady: Int?
        public var chunkList: [ArticleTtsChunk]?
        public var renderedSeconds: Double?
        public var estDurationSeconds: Double?
        public var durationSeconds: Double?
        public var estCostUsd: Double?
        public var error: String?
        public var positionSeconds: Double
        public var audioUrl: String?
        public var alignmentUrl: String?
    }

    public struct ArticleTtsWord: Codable, Sendable {
        public var w: String
        public var start: Double
        public var end: Double
        public var charStart: Int
        public var charEnd: Int
        /// Non-body spoken words: the generated intro and image
        /// descriptions. They never map into the article body.
        public var imageDescription: Bool? = nil
    }

    public struct ArticleTtsAlignment: Codable, Sendable {
        public var duration: Double
        public var mock: Bool
        public var words: [ArticleTtsWord]
        /// False while rendering: words cover only ready chunks.
        public var complete: Bool?
        public var chunksReady: Int?
        public var chunksTotal: Int?
    }

    public func articleTts(id: String) async throws -> ArticleTts {
        try await get("article/\(id)/tts")
    }

    /// Start a render. Idempotent server-side: a ready render of the
    /// same text/voice/model returns at once and never re-bills.
    /// Poll `articleTts(id:)` until status is ready or failed.
    public func startArticleTts(id: String) async throws -> ArticleTts {
        try await post("article/\(id)/tts", body: EmptyBody())
    }

    /// Word timings. This endpoint answers the bare alignment JSON,
    /// not the usual { data: } envelope.
    public func articleTtsAlignment(id: String) async throws -> ArticleTtsAlignment {
        try await performRaw(try request(path: "article/\(id)/tts/alignment", method: "GET"))
    }

    private struct TtsPositionBody: Encodable { let positionSeconds: Double }

    public func putArticleTtsPosition(id: String, positionSeconds: Double) async throws -> ArticleTts {
        try await put("article/\(id)/tts/position",
                      body: TtsPositionBody(positionSeconds: positionSeconds))
    }

    /// Absolute audio URL for AVPlayer. The endpoint requires the
    /// session cookie, which a bare AVPlayerItem will not send: hand
    /// the player the cookies via AVURLAssetHTTPCookiesKey (see
    /// ArticleListenPlayer). The server supports HTTP Range, which
    /// AVPlayer needs for streaming/seeking.
    public func articleTtsAudioURL(id: String) -> URL {
        baseURL.appendingPathComponent("article/\(id)/tts/audio")
    }

    /// Session cookies for the audio URL, for AVURLAssetHTTPCookiesKey.
    public func articleTtsAudioCookies(id: String) -> [HTTPCookie] {
        HTTPCookieStorage.shared.cookies(for: articleTtsAudioURL(id: id)) ?? []
    }

    /// Absolute URL for one chunk's audio (progressive playback).
    /// Same cookie requirement as the full audio URL.
    public func articleTtsChunkAudioURL(id: String, index: Int) -> URL {
        baseURL.appendingPathComponent("article/\(id)/tts/chunks/\(index)/audio")
    }

    public func articleTtsChunkAudioCookies(id: String, index: Int) -> [HTTPCookie] {
        HTTPCookieStorage.shared.cookies(
            for: articleTtsChunkAudioURL(id: id, index: index)) ?? []
    }

    // MARK: - Maintenance (`/api/maintenance`)

    public func maintenanceList() async throws -> [MaintenanceItem] {
        try await get("maintenance/")
    }

    public func runMaintenance(id: String, dryRun: Bool = true) async throws -> MaintenanceJobRef {
        try await post("maintenance/\(id)/run", body: ["dryRun": dryRun])
    }

    public func maintenanceJob(id: String) async throws -> MaintenanceJob {
        try await get("maintenance/jobs/\(id)")
    }

    // MARK: - Edition (`/api/edition`, `/api/loose-ends`)
    //
    // The daily newspaper (#555/#556), mirroring site/editionApi.ts.
    // Reading a story saves it to Read Later server-side and
    // returns the article to open; story actions patch the frozen
    // payload locally, never refetch (web patchStory).

    public func editionToday() async throws -> EditionPayload {
        try await get("edition/today")
    }

    public func edition(date: String) async throws -> EditionPayload {
        try await get("edition/\(date)")
    }

    public func editionArchive() async throws -> EditionArchivePayload {
        try await get("edition/archive")
    }

    /// Full story text (markdown included).
    public func editionStory(id: String) async throws -> EditionStory {
        try await get("edition/story/\(id)")
    }

    /// Read: save to Read Later and open it there (read-now).
    public func editionReadNow(id: String) async throws -> EditionReadResult {
        try await post("edition/story/\(id)/read-now", body: EmptyBody())
    }

    /// Mark read only (no Read Later save).
    public func editionMarkRead(id: String) async throws {
        let _: EditionReadResult = try await post(
            "edition/story/\(id)/read", body: EmptyBody())
    }

    public func editionReadLater(id: String) async throws -> EditionReadResult {
        try await post("edition/story/\(id)/read-later", body: EmptyBody())
    }

    public func editionUndoReadLater(id: String) async throws {
        let _: EmptyResponse = try await delete("edition/story/\(id)/read-later")
    }

    /// Mark read (dismiss) or undo it; neutral, no ranking penalty.
    @discardableResult
    public func editionDismiss(id: String, undo: Bool = false) async throws -> EditionDismissResult {
        try await post("edition/story/\(id)/dismiss", body: ["undo": undo])
    }

    /// Record-only: the mailto compose window was opened.
    public func editionMarkEmailOpened(id: String) async throws {
        let _: EditionEmailResult = try await post(
            "edition/story/\(id)/email", body: EmptyBody())
    }

    /// Record-only marker paired with the loose-ends send below.
    public func editionMarkLooseEnds(id: String, undo: Bool = false) async throws {
        let _: EditionLooseEndsMarker = try await post(
            "edition/story/\(id)/loose-ends", body: ["undo": undo])
    }

    /// Send an article (or highlight) to Loose Ends (#557/#558):
    /// the Commonplace server proxies it into the Loose Ends
    /// inbox. The caller mints `clientId` once per send and
    /// reuses it on retry, so a lost response cannot duplicate.
    public func sendToLooseEnds(
        kind: String, title: String? = nil, url: String? = nil,
        outlet: String? = nil, text: String? = nil,
        source: String, clientId: String
    ) async throws -> LooseEndsSendResult {
        try await post("loose-ends", body: LooseEndsBody(
            kind: kind, title: title, url: url, outlet: outlet, text: text,
            source: source, clientId: clientId))
    }

    /// Undo a send: routes the Loose Ends item to its trash.
    public func undoLooseEnds(itemId: String) async throws {
        let _: EmptyResponse = try await delete("loose-ends/\(itemId)")
    }

    private struct LooseEndsBody: Encodable {
        var kind: String
        var title: String?
        var url: String?
        var outlet: String?
        var text: String?
        var source: String
        var clientId: String
    }

    /// Thumbs up/down (1/-1), 0 clears thumb and comment. A
    /// non-nil comment (even empty) is sent; nil leaves it alone.
    public func editionSetFeedback(
        id: String, value: Int, comment: String? = nil
    ) async throws -> EditionFeedbackResult {
        try await post("edition/story/\(id)/feedback",
                       body: FeedbackBody(value: value, comment: comment))
    }

    private struct FeedbackBody: Encodable {
        var value: Int
        var comment: String?
    }

    @discardableResult
    public func editionFollowTopic(_ topic: String) async throws -> EditionFollowResult {
        try await post("edition/topics/follow", body: ["topic": topic])
    }

    @discardableResult
    public func editionUnfollowTopic(_ topic: String) async throws -> EditionFollowResult {
        try await post("edition/topics/unfollow", body: ["topic": topic])
    }

    public func editionFeeds() async throws -> EditionFeedsPayload {
        try await get("edition/feeds")
    }

    @discardableResult
    public func editionCreateFeed(_ body: EditionFeedBody) async throws -> EditionFeedResult {
        try await post("edition/feeds", body: body)
    }

    @discardableResult
    public func editionUpdateFeed(id: String, _ body: EditionFeedBody) async throws -> EditionFeedResult {
        try await put("edition/feeds/\(id)", body: body)
    }

    public func editionDeleteFeed(id: String) async throws {
        let _: EditionFeedResult = try await delete("edition/feeds/\(id)")
    }

    public func editionImportOpml(_ opml: String) async throws -> EditionOpmlResult {
        try await post("edition/feeds/opml", body: ["opml": opml])
    }

    /// OPML export answers text/x-opml, not the JSON envelope.
    public func editionExportOpml() async throws -> String {
        let req = try request(path: "edition/feeds.opml", method: "GET")
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await session.data(for: req) }
        catch { throw Self.transportError(error) }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw mapError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data)
        }
        return String(data: data, encoding: .utf8) ?? ""
    }

    public func editionSettings() async throws -> EditionSettings {
        try await get("edition/settings")
    }

    public func editionUpdateSettings(_ body: EditionSettingsBody) async throws {
        let _: EmptyResponse = try await put("edition/settings", body: body)
    }

    public func editionResetFeedback() async throws -> EditionFeedbackResetResult {
        try await post("edition/feedback/reset", body: EmptyBody())
    }

    // MARK: - Writing (`/api/writing`)

    /// All pieces, newest first (server sorts by updatedAt desc).
    public func writingPieces() async throws -> [WritingPiece] {
        try await get("writing")
    }

    /// Whole-piece autosave upsert. A stale save (older
    /// updatedAt than stored) answers the stored piece instead
    /// of overwriting newer work.
    public func saveWritingPiece(_ piece: WritingPiece) async throws -> WritingPiece {
        try await put("writing/\(piece.id)", body: piece)
    }

    private struct WritingImportBody: Encodable {
        var pieces: [WritingPiece]
    }

    /// One-time migration of local pieces the server lacks (or
    /// has older). Answers the full merged list.
    public func importWritingPieces(_ pieces: [WritingPiece]) async throws -> [WritingPiece] {
        try await post("writing/import", body: WritingImportBody(pieces: pieces))
    }

    public func writingConfig() async throws -> WritingConfig {
        try await get("writing/config")
    }

    public func saveWritingConfig(_ config: WritingConfig) async throws -> WritingConfig {
        try await put("writing/config", body: config)
    }
}

/// Feed create/update body (server `feedFields`). Nil fields
/// are omitted; an empty language string clears the language.
public struct EditionFeedBody: Encodable, Sendable {
    public var xmlUrl: String?
    public var title: String?
    public var sourceWeight: Double?
    public var enabled: Bool?
    public var mustRead: Bool?
    public var translate: Bool?
    public var language: String?

    public init(xmlUrl: String? = nil, title: String? = nil,
                sourceWeight: Double? = nil, enabled: Bool? = nil,
                mustRead: Bool? = nil, translate: Bool? = nil,
                language: String? = nil) {
        self.xmlUrl = xmlUrl
        self.title = title
        self.sourceWeight = sourceWeight
        self.enabled = enabled
        self.mustRead = mustRead
        self.translate = translate
        self.language = language
    }
}

/// Settings update body (server `reqUpdateSettings` allowlist).
/// Nil fields are omitted, except weatherLat/weatherLon where
/// `.some(nil)` sends an explicit null to clear the pair.
public struct EditionSettingsBody: Encodable, Sendable {
    public var fetchTime: String?
    public var timeZone: String?
    public var publishDays: [Int]?
    public var skipHolidays: Bool?
    public var perSectionCap: Int?
    public var vitriolWeight: Double?
    public var sectionOrder: [String]?
    public var weatherLat: Double??
    public var weatherLon: Double??
    public var weatherPlace: String?
    public var weirdCap: Int?
    public var weirdThreshold: Double?

    public init() {}
}

// MARK: - Helpers

/// Empty JSON body `{}` for POST/PUT endpoints that take no payload.
public struct EmptyBody: Codable {
    public init() {}
    public func encode(to encoder: Encoder) throws {
        _ = encoder.container(keyedBy: NoKeys.self)
    }
    public init(from decoder: Decoder) throws {}
    private enum NoKeys: CodingKey {}
}

/// Marker for endpoints whose 200/204 body carries no usable payload
/// (logout, `GET /api/user/me`, deletes).
public struct EmptyResponse: Codable {
    public init() {}
    public init(from decoder: Decoder) throws {}
    public func encode(to encoder: Encoder) throws {}
}

private struct AnyEncodable: Encodable {
    let base: any Encodable
    init(_ base: any Encodable) { self.base = base }
    func encode(to encoder: Encoder) throws { try base.encode(to: encoder) }
}
