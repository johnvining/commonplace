import AppKit
import CommonplaceKit
import SwiftUI
import UniformTypeIdentifiers

// Writing — first Mac version of the web Writing surface
// (site/WRITING.md). One editable draft in the left pane,
// material (versions, scrap pages) in the right, pieces /
// outline / markers / footnotes / files in the sidebar.
// Server is truth (whole-piece autosave upsert); a JSON cache
// on disk is the offline copy, exactly the web's localStorage
// role. Deferred from web parity, deliberately for v1: hybrid
// live-markdown rendering, nick pills opening records, linked-
// pile browsing (the pile name is editable), hide-headers.
// Images are render-only (#591/#620): ![alt](src) renders inline
// in the editor as an attachment, insert is typed/pasted URL
// markdown, no upload anywhere. Writing is Mac-only as a
// standalone app (#592 ruling in MAC_PARITY.md).

// MARK: - Tokens (derived from the vendored kit, #588)

enum WDS {
    static let ink = DS.Color.ink
    static let muted = DS.Color.muted
    static let faint = DS.Color.faint
    static let hairline = DS.Color.hairline
    static let surface = DS.Color.surface
    static let accent = DS.Color.accent
    static let accentSoft = DS.Color.accentSoft
    static let hover = DS.Color.hover
    static let background = DS.Color.background
    static let danger = DS.Color.danger
    static let review = DS.Color.review

    static let contentMargin: CGFloat = DS.Space.contentMargin
    static let topbarHeight: CGFloat = DS.Layout.topbarHeight

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        DS.ui(size, weight)
    }
    static func serif(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .serif)
    }
    static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }
}

// MARK: - App

@main
struct WritingMacApp: App {
    @StateObject private var store = WritingStore()

    var body: some Scene {
        // A piece window (#662): opened by Cmd-click, its
        // own store selected to that piece, the source
        // window untouched.
        WindowGroup("writing", for: String.self) { $pieceId in
            WritingPieceWindow(pieceId: pieceId)
                .frame(minWidth: 920, minHeight: 560)
        }
        WindowGroup("writing") {
            WritingRootView()
                .environmentObject(store)
                .frame(minWidth: 920, minHeight: 560)
        }
        .defaultSize(width: 1240, height: 800)
        .windowResizability(.contentMinSize)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Piece") { store.createPiece() }
                    .keyboardShortcut("n", modifiers: .command)
            }
            CommandGroup(replacing: .saveItem) {
                Button("Save") { Task { await store.saveNow() } }
                    .keyboardShortcut("s", modifiers: .command)
            }
            CommandGroup(after: .saveItem) {
                Button("Export .md…") { store.exportSelectedPiece() }
                    .keyboardShortcut("e", modifiers: [.command, .shift])
            }
        }
    }
}

// MARK: - Store

@MainActor
final class WritingStore: ObservableObject {
    @Published var pieces: [WritingPiece] = []
    @Published var selectedPieceID: String = ""
    /// [left, right] file ids within the selected piece.
    @Published var paneFiles: [String] = ["draft", ""]
    @Published var activePane = 0
    @Published var materialHidden = false
    @Published var dislikedPhrases: [String] = WritingText.defaultDislikedPhrases
    @Published var savedLabel = ""
    @Published var statusMessage = ""
    @Published var error: String?
    @Published var isSignedIn = false
    @Published var runningTimer: RunningTimerState?
    /// Editor jump request: pane + UTF-16 offset + nonce.
    @Published var jump: (pane: Int, offset: Int, nonce: Int) = (0, 0, 0)
    @Published var bullets: (pane: Int, nonce: Int) = (0, 0)

    @Published var serverURLString: String {
        didSet {
            let old = ServerURLConfig(base: oldValue, portOverride: portOverrideString).resolved?.apiURL
            let new = serverConfig.resolved?.apiURL
            if old?.host != new?.host, let old {
                APIClient.purgeCookies(for: old)
                sessionKeychain.delete()
            }
            UserDefaults.standard.set(serverURLString, forKey: "serverURL")
        }
    }
    @Published var portOverrideString: String {
        didSet { UserDefaults.standard.set(portOverrideString, forKey: "serverPortOverride") }
    }

    /// The standard server form, composed by the one Kit rule.
    var serverConfig: ServerURLConfig {
        ServerURLConfig(base: serverURLString, portOverride: portOverrideString)
    }

    /// The session's durable store.
    let sessionKeychain = SessionKeychain(service: "com.commonplacejv.writing")

    private var savedJSON: [String: String] = [:]
    private var serverLoaded = false
    private var saveTask: Task<Void, Never>?
    private var retryTask: Task<Void, Never>?
    private var timerTask: Task<Void, Never>?

    var client: APIClient? {
        guard let base = serverConfig.resolved?.apiURL else { return nil }
        return APIClient(baseURL: base)
    }
    var hasServer: Bool { client != nil }

    init() {
        serverURLString = UserDefaults.standard.string(forKey: "serverURL") ?? ""
        portOverrideString = UserDefaults.standard.string(forKey: "serverPortOverride") ?? ""
        pieces = Self.loadCache()
        if pieces.isEmpty {
            pieces = [WritingPiece.newPiece()]
        }
        let defaults = UserDefaults.standard
        selectedPieceID = defaults.string(forKey: "writing.pieceID") ?? ""
        paneFiles = [defaults.string(forKey: "writing.left") ?? "draft",
                     defaults.string(forKey: "writing.right") ?? ""]
        activePane = defaults.integer(forKey: "writing.pane")
        materialHidden = defaults.bool(forKey: "writing.materialHidden")
        normalizeSelection()
    }

    var piece: WritingPiece? {
        pieces.first { $0.id == selectedPieceID } ?? pieces.first
    }

    func file(inPane pane: Int) -> WritingFile? {
        guard let piece else { return nil }
        if let f = piece.file(paneFiles[pane]) { return f }
        return pane == 0 ? piece.draft : (piece.scraps.first ?? piece.versions.first ?? piece.draft)
    }

    func normalizeSelection() {
        guard let piece else { return }
        if selectedPieceID != piece.id { selectedPieceID = piece.id }
        if piece.file(paneFiles[0])?.kind != .draft {
            paneFiles[0] = piece.draft?.id ?? "draft"
        }
        if piece.file(paneFiles[1]) == nil {
            paneFiles[1] = piece.scraps.first?.id ?? piece.versions.first?.id ?? ""
        }
        persistWindowState()
    }

    func persistWindowState() {
        let d = UserDefaults.standard
        d.set(selectedPieceID, forKey: "writing.pieceID")
        d.set(paneFiles[0], forKey: "writing.left")
        d.set(paneFiles[1], forKey: "writing.right")
        d.set(activePane, forKey: "writing.pane")
        d.set(materialHidden, forKey: "writing.materialHidden")
    }

    func selectPiece(_ id: String) {
        selectedPieceID = id
        paneFiles = ["draft", ""]
        normalizeSelection()
    }

    func selectFile(_ fileID: String, inPane pane: Int) {
        paneFiles[pane] = fileID
        activePane = pane
        if pane == 1 { materialHidden = false }
        persistWindowState()
    }

    // MARK: Cache (offline copy, web localStorage role)

    private static var cacheURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Writing", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("pieces-v1.json")
    }

    private static func loadCache() -> [WritingPiece] {
        guard let data = try? Data(contentsOf: cacheURL),
              let decoded = try? APIClient.sharedDecoder.decode([WritingPiece].self, from: data)
        else { return [] }
        return decoded
    }

    private func writeCache() {
        if let data = try? JSONEncoder().encode(pieces) {
            try? data.write(to: Self.cacheURL, options: .atomic)
        }
    }

    private static func canonicalJSON(_ piece: WritingPiece) -> String {
        guard let data = try? JSONEncoder().encode(piece) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }
}

// MARK: - Store: session, sync, autosave

extension WritingStore {

    func start() async {
        await validateAndLoad()
        startTimerPolling()
    }

    func validateAndLoad() async {
        guard let client else {
            isSignedIn = false
            serverLoaded = true
            return
        }
        client.installSessionCookie(sessionKeychain.load())
        do {
            try await client.validateSession()
            sessionKeychain.save(client.sessionCookieValue())
            isSignedIn = true
            error = nil
            await loadFromServer(client)
            await loadConfig(client)
        } catch let apiError as APIError {
            if case .unauthorized = apiError { sessionKeychain.delete() }
            isSignedIn = false
            serverLoaded = true
        } catch {
            isSignedIn = false
            serverLoaded = true
        }
    }

    func login(username: String, password: String) async {
        guard let client else { error = "Set the server URL first."; return }
        do {
            _ = try await client.login(username: username, password: password)
            sessionKeychain.save(client.sessionCookieValue())
            isSignedIn = true
            error = nil
            statusMessage = ""
            await loadFromServer(client)
            await loadConfig(client)
            scheduleSave()
        } catch {
            self.error = "Sign-in failed. Check the server URL and password."
        }
    }

    func signOut() async {
        if let client { try? await client.logout() }
        sessionKeychain.delete()
        if let base = serverConfig.resolved?.apiURL {
            APIClient.purgeCookies(for: base)
        }
        isSignedIn = false
        runningTimer = nil
    }

    /// Web merge: server pieces + local cache, newer updatedAt
    /// wins per id; local pieces the server lacks (or has
    /// older) go up through the import endpoint.
    private func loadFromServer(_ client: APIClient) async {
        do {
            let server = try await client.writingPieces()
            var byID: [String: WritingPiece] = [:]
            for p in server { byID[p.id] = p }
            for local in pieces {
                if let cur = byID[local.id] {
                    if local.updatedAt > cur.updatedAt { byID[local.id] = local }
                } else {
                    byID[local.id] = local
                }
            }
            var merged = byID.values.sorted { $0.updatedAt > $1.updatedAt }
            let toImport = merged.filter { local in
                guard let srv = server.first(where: { $0.id == local.id }) else { return true }
                return local.updatedAt > srv.updatedAt
            }
            if !toImport.isEmpty {
                let imported = try await client.importWritingPieces(toImport)
                if !imported.isEmpty { merged = imported }
            }
            pieces = merged.isEmpty ? [WritingPiece.newPiece()] : merged
            savedJSON = Dictionary(uniqueKeysWithValues: pieces.map {
                ($0.id, Self.canonicalJSON($0))
            })
            serverLoaded = true
            savedLabel = "Saved " + Self.timeLabel(Date())
            writeCache()
            normalizeSelection()
        } catch {
            serverLoaded = true
            statusMessage = "Server unavailable — saved on this Mac"
        }
    }

    private func loadConfig(_ client: APIClient) async {
        if let config = try? await client.writingConfig() {
            dislikedPhrases = WritingText.normalizeDislikedPhrases(config.dislikedPhrases)
        }
    }

    func saveDislikedPhrases(_ next: [String]) {
        dislikedPhrases = WritingText.normalizeDislikedPhrases(next)
        guard isSignedIn, let client else { return }
        Task {
            if let saved = try? await client.saveWritingConfig(
                WritingConfig(dislikedPhrases: dislikedPhrases)) {
                dislikedPhrases = WritingText.normalizeDislikedPhrases(saved.dislikedPhrases)
            } else {
                statusMessage = "Phrase list save failed — will retry on next change"
            }
        }
    }

    static func timeLabel(_ date: Date) -> String {
        let f = DateFormatter()
        f.timeStyle = .short
        f.dateStyle = .none
        return f.string(from: date)
    }

    private var dirtyPieces: [WritingPiece] {
        pieces.filter { savedJSON[$0.id] != Self.canonicalJSON($0) }
    }

    func scheduleSave() {
        writeCache()
        guard serverLoaded else { return }
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(800))
            guard !Task.isCancelled else { return }
            await self?.saveDirty()
        }
    }

    func saveNow() async {
        writeCache()
        guard isSignedIn, let client else {
            statusMessage = hasServer ? "Saved on this Mac — sign in to sync" : "Saved on this Mac"
            return
        }
        let dirty = dirtyPieces
        if dirty.isEmpty {
            statusMessage = "Saved " + Self.timeLabel(Date())
            return
        }
        statusMessage = "Saving…"
        var failed = false
        for piece in dirty {
            do {
                _ = try await client.saveWritingPiece(piece)
                savedJSON[piece.id] = Self.canonicalJSON(piece)
            } catch { failed = true }
        }
        if failed {
            statusMessage = "Save failed — kept on this Mac, retrying"
            scheduleRetry()
        } else {
            savedLabel = "Saved " + Self.timeLabel(Date())
            statusMessage = ""
        }
    }

    private func saveDirty() async {
        guard isSignedIn, let client else { return }
        var failed = false
        for piece in dirtyPieces {
            do {
                _ = try await client.saveWritingPiece(piece)
                savedJSON[piece.id] = Self.canonicalJSON(piece)
            } catch { failed = true }
        }
        if failed {
            statusMessage = "Save failed — kept on this Mac, retrying"
            scheduleRetry()
        } else if dirtyPieces.isEmpty {
            savedLabel = "Saved " + Self.timeLabel(Date())
            statusMessage = ""
        }
    }

    private func scheduleRetry() {
        retryTask?.cancel()
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            await self?.saveDirty()
        }
    }

    // MARK: Piece mutations (every change caches + schedules autosave)

    func updatePiece(_ id: String, _ change: (inout WritingPiece) -> Void) {
        guard let idx = pieces.firstIndex(where: { $0.id == id }) else { return }
        change(&pieces[idx])
        pieces[idx].updatedAt = Date()
        scheduleSave()
    }

    func setFileText(_ fileID: String, text: String) {
        guard let piece else { return }
        updatePiece(piece.id) { p in
            p.files = p.files.map {
                $0.id == fileID
                    ? WritingFile(id: $0.id, kind: $0.kind, name: $0.name,
                                  text: text, createdAt: $0.createdAt)
                    : $0
            }
        }
    }

    func createPiece() {
        let p = WritingPiece.newPiece()
        pieces.insert(p, at: 0)
        selectPiece(p.id)
        scheduleSave()
    }

    func setTitle(_ title: String) {
        guard let piece, !title.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        updatePiece(piece.id) { $0.title = title }
    }

    func setStatus(_ status: String) {
        guard let piece else { return }
        updatePiece(piece.id) { $0.status = status }
    }

    func setPileName(_ name: String) {
        guard let piece else { return }
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        updatePiece(piece.id) { $0.pileName = trimmed.isEmpty ? nil : trimmed }
    }

    func newDraft() {
        guard let piece, let result = piece.freezingDraft() else { return }
        replace(result.piece)
        paneFiles = [result.piece.draft?.id ?? "draft", result.frozenDraftID]
        activePane = 0
        materialHidden = false
        statusMessage = "Froze v\(piece.draftVersion); new draft started from it"
        persistWindowState()
    }

    func restoreVersion(_ file: WritingFile) {
        guard let piece, let restored = piece.restoring(versionID: file.id) else { return }
        replace(restored)
        paneFiles[0] = restored.draft?.id ?? "draft"
        activePane = 0
        persistWindowState()
    }

    func newScrap(named name: String) {
        guard let piece else { return }
        let result = piece.addingScrap(named: name)
        replace(result.piece)
        paneFiles[1] = result.scrapID
        activePane = 1
        materialHidden = false
        persistWindowState()
    }

    func renameFile(_ file: WritingFile, to name: String) {
        guard let piece, !name.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        updatePiece(piece.id) { p in
            p.files = p.files.map {
                $0.id == file.id
                    ? WritingFile(id: $0.id, kind: $0.kind, name: name,
                                  text: $0.text, createdAt: $0.createdAt)
                    : $0
            }
        }
    }

    private func replace(_ next: WritingPiece) {
        var copy = next
        copy.updatedAt = Date()
        if let idx = pieces.firstIndex(where: { $0.id == copy.id }) {
            pieces[idx] = copy
        }
        scheduleSave()
    }

    func exportSelectedPiece() {
        guard let piece else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = piece.exportFileName
        panel.allowedContentTypes = [.plainText]
        if panel.runModal() == .OK, let url = panel.url {
            try? piece.exportMarkdown.write(to: url, atomically: true, encoding: .utf8)
        }
    }

    func requestJump(pane: Int, offset: Int) {
        jump = (pane, offset, jump.nonce + 1)
    }

    /// Selection bullet toggle from the pane bar (#646): the
    /// editor performs it so the undo step and selection live
    /// in the text view, like typing.
    func requestBullets(pane: Int) {
        bullets = (pane, bullets.nonce + 1)
    }

    /// Sidebar missing-definition row: append `[^label]: ` to
    /// the active file and jump to it (web createDefinition).
    func addMissingDefinition(label: String) {
        guard let piece, let file = file(inPane: activePane) else { return }
        let added = WritingText.addFootnoteDefinition(file.text, label: label)
        setFileText(file.id, text: added.text)
        requestJump(pane: activePane, offset: added.textOffset)
        _ = piece
    }

    /// Insert a footnote at a UTF-16 offset in the given file;
    /// returns the definition text offset to land the caret on.
    func insertFootnote(in file: WritingFile, at offset: Int) -> Int? {
        let result = WritingText.insertFootnote(file.text, at: offset)
        setFileText(file.id, text: result.text)
        return result.textOffset
    }

    /// To scrap (web sendToScrap): explicit selection, or the
    /// paragraph at the caret when nothing is selected (draft
    /// only then). Returns false when nothing could move.
    @discardableResult
    func sendToScrap(from file: WritingFile, selection: NSRange, targetID: String) -> Bool {
        guard let piece else { return false }
        let ns = file.text as NSString
        var range = NSIntersectionRange(selection, NSRange(location: 0, length: ns.length))
        if range.length == 0 {
            guard file.kind == .draft else { return false }
            range = Self.paragraphRange(in: file.text, at: range.location)
        }
        let chunk = ns.substring(with: range)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !chunk.isEmpty else { return false }
        let trimmedRange = Self.trimmedRange(in: ns, range: range)
        var after: String?
        if file.kind == .draft {
            var text = ns.replacingCharacters(in: trimmedRange, with: "")
            text = text.replacingOccurrences(of: "\n{3,}", with: "\n\n",
                                             options: .regularExpression)
            if text.hasPrefix("\n\n") { text = String(text.dropFirst(2)) }
            after = text
        }
        guard let next = piece.sendingToScrap(
            chunk: chunk, from: file.id, sourceTextAfterRemoval: after, to: targetID)
        else { return false }
        replace(next)
        statusMessage = "Moved to scrap"
        return true
    }

    private static func paragraphRange(in text: String, at offset: Int) -> NSRange {
        let ns = text as NSString
        let paragraphs = text.components(separatedBy: "\n\n")
        var cursor = 0
        for p in paragraphs {
            let len = (p as NSString).length
            if offset <= cursor + len {
                return NSRange(location: cursor, length: len)
            }
            cursor += len + 2
        }
        return NSRange(location: 0, length: ns.length)
    }

    private static func trimmedRange(in ns: NSString, range: NSRange) -> NSRange {
        var loc = range.location
        var len = range.length
        let ws = CharacterSet.whitespacesAndNewlines
        while len > 0, let scalar = UnicodeScalar(ns.character(at: loc)),
              ws.contains(scalar) { loc += 1; len -= 1 }
        while len > 0, let scalar = UnicodeScalar(ns.character(at: loc + len - 1)),
              ws.contains(scalar) { len -= 1 }
        return NSRange(location: loc, length: len)
    }

    // MARK: Header timer (display only; Timer app owns control)

    private func startTimerPolling() {
        timerTask?.cancel()
        timerTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshTimer()
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    private func refreshTimer() async {
        guard isSignedIn, let client else { runningTimer = nil; return }
        runningTimer = try? await client.runningTimer()
    }
}

// MARK: - Root

/// A Writing window opened at one piece by Cmd-click.
struct WritingPieceWindow: View {
    var pieceId: String?
    @StateObject private var store = WritingStore()

    var body: some View {
        WritingRootView()
            .environmentObject(store)
            .task {
                await store.start()
                if let pieceId { store.selectPiece(pieceId) }
            }
    }
}

struct WritingRootView: View {
    @EnvironmentObject var store: WritingStore
    @State private var showingLogin = false
    @State private var appNavOpen = false
    @Environment(\.openURL) private var openURL
    @State private var titleDraft: String?
    let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()
    @State private var now = Date()

    var body: some View {
        VStack(spacing: 0) {
            header
            if let error = store.error {
                Text(error)
                    .font(WDS.ui(12)).foregroundStyle(WDS.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, WDS.contentMargin).padding(.vertical, 6)
                    .background(WDS.surface)
            }
            HSplitView {
                WritingSidebar()
                    .frame(minWidth: 210, idealWidth: 250, maxWidth: 320)
                WritingPane(pane: 0)
                    .frame(minWidth: 340)
                if !store.materialHidden {
                    WritingPane(pane: 1)
                        .frame(minWidth: 300)
                }
            }
        }
        .background(WDS.background)
        .overlay {
            if appNavOpen {
                AppNavOverlayView(current: .writing, onOpen: { app in
                    appNavOpen = false
                    openURL(app.url)
                }, onClose: { appNavOpen = false })
            }
        }
        .background {
            Button("") { appNavOpen.toggle() }
                .keyboardShortcut("o", modifiers: [.control, .shift])
                .frame(width: 0, height: 0).opacity(0)
        }
        .task { await store.start() }
        .onReceive(ticker) { tick in
            if store.runningTimer != nil { now = tick }
        }
        .sheet(isPresented: $showingLogin) {
            WritingLoginView { showingLogin = false }
                .environmentObject(store)
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("writing")
                .font(WDS.ui(15, weight: .semibold))
                .foregroundStyle(WDS.ink)
            if let piece = store.piece {
                TextField("Piece title", text: titleBinding(piece))
                    .textFieldStyle(.plain)
                    .font(WDS.ui(13))
                    .foregroundStyle(WDS.ink)
                    .frame(maxWidth: 280)
            }
            Spacer()
            timerLabel
            Spacer()
            if !store.statusMessage.isEmpty {
                Text(store.statusMessage)
                    .font(WDS.ui(12)).foregroundStyle(WDS.muted).lineLimit(1)
            } else if !store.savedLabel.isEmpty {
                Text(store.savedLabel)
                    .font(WDS.ui(12)).foregroundStyle(WDS.faint).lineLimit(1)
            }
            Button(store.materialHidden ? "Material" : "Hide material") {
                store.materialHidden.toggle()
                store.persistWindowState()
            }
            .buttonStyle(.plain)
            .font(WDS.ui(13)).foregroundStyle(WDS.muted)
            if store.isSignedIn {
                Button("Sign Out") { Task { await store.signOut() } }
                    .buttonStyle(.plain)
                    .font(WDS.ui(13)).foregroundStyle(WDS.muted)
            } else {
                Button("Sign In") { showingLogin = true }
                    .buttonStyle(.plain)
                    .font(WDS.ui(13, weight: .semibold)).foregroundStyle(WDS.accent)
            }
        }
        .frame(height: WDS.topbarHeight)
        .padding(.horizontal, WDS.contentMargin)
        .frame(maxWidth: .infinity)
        .background(WDS.background)
        .overlay(alignment: .bottom) {
            Rectangle().fill(WDS.hairline).frame(height: 1)
                .padding(.horizontal, WDS.contentMargin)
        }
    }

    private func titleBinding(_ piece: WritingPiece) -> Binding<String> {
        Binding(
            get: { titleDraft ?? piece.title },
            set: { newValue in
                titleDraft = newValue
                if !newValue.trimmingCharacters(in: .whitespaces).isEmpty {
                    store.setTitle(newValue)
                }
            })
    }

    @ViewBuilder
    private var timerLabel: some View {
        if let timer = store.runningTimer {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(timer.kind == "reading" ? "READING" : "WRITING")
                    .font(WDS.ui(10, weight: .semibold)).tracking(0.6)
                    .foregroundStyle(WDS.faint)
                Text(timerDisplayLabel(timer))
                    .font(WDS.ui(12)).foregroundStyle(WDS.ink)
                    .lineLimit(1).frame(maxWidth: 220)
                Text(elapsedLabel(timer))
                    .font(WDS.ui(12)).foregroundStyle(WDS.muted).monospacedDigit()
            }
        }
    }

    private func timerDisplayLabel(_ timer: RunningTimerState) -> String {
        if let label = timer.label, !label.isEmpty { return label }
        return timer.key.replacingOccurrences(
            of: "^(pile|work|title):", with: "", options: .regularExpression)
    }

    private func elapsedLabel(_ timer: RunningTimerState) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let start = f.date(from: timer.startedAt)
            ?? ISO8601DateFormatter().date(from: timer.startedAt)
        guard let start else { return "" }
        let sec = max(0, Int(now.timeIntervalSince(start)))
        let h = sec / 3600, m = (sec % 3600) / 60, s = sec % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s)
                     : String(format: "%d:%02d", m, s)
    }
}

/// Writing sign-in (#626): the shared login card; only the
/// intro, name, and store wiring are Writing's.
struct WritingLoginView: View {
    @EnvironmentObject var store: WritingStore
    @State private var busy = false
    var onDone: () -> Void

    var body: some View {
        SharedLoginCard(
            appName: "writing",
            intro: "Sign in to sync pieces with the server. Writing works offline either way — pieces stay on this Mac until you sign in.",
            base: $store.serverURLString,
            portOverride: $store.portOverrideString,
            hasServer: store.hasServer,
            busy: busy,
            error: store.error,
            test: { url in await APIClient(baseURL: url).testConnection() },
            onReset: {
                // The documented default is unconfigured.
                store.serverURLString = ""
                store.portOverrideString = ""
            },
            onSignIn: { password in
                busy = true
                Task {
                    // No username field anywhere (#585 decision):
                    // the server's one fixed account name.
                    await store.login(username: APIClient.fixedAccountUsername, password: password)
                    busy = false
                    if store.isSignedIn { onDone() }
                }
            },
            onCancel: { onDone() })
        .background(WDS.background)
    }
}

struct WritingButtonStyle: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(WDS.ui(13, weight: primary ? .semibold : .regular))
            .foregroundStyle(primary ? Color.white : WDS.ink)
            .padding(.horizontal, 12)
            .frame(minHeight: 28)
            .background(primary ? WDS.accent : WDS.surface,
                        in: RoundedRectangle(cornerRadius: 6))
            .overlay {
                if !primary {
                    RoundedRectangle(cornerRadius: 6).strokeBorder(WDS.hairline, lineWidth: 1)
                }
            }
            .opacity(isEnabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
    }
}

// MARK: - Sidebar

struct WritingSidebar: View {
    @EnvironmentObject var store: WritingStore
    @Environment(\.openWindow) private var openWindow
    @State private var renameTarget: WritingFile?
    @State private var renameText = ""
    @State private var newScrapName = ""
    @State private var showingNewScrap = false
    @State private var newPhrase = ""
    @State private var pileDraft: String?

    private var piece: WritingPiece? { store.piece }
    private var activeFile: WritingFile? { store.file(inPane: store.activePane) }

    var body: some View {
        List {
            Section {
                ForEach(store.pieces) { p in
                    Button { store.selectPiece(p.id) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(p.title)
                                .font(WDS.ui(13, weight: p.id == piece?.id ? .semibold : .regular))
                                .foregroundStyle(WDS.ink).lineLimit(1)
                            Text("\(WritingText.wordCount(p.draft?.text ?? "")) words · v\(p.draftVersion) · \(Self.dateLabel(p.updatedAt))")
                                .font(WDS.ui(11)).foregroundStyle(WDS.faint)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(p.id == piece?.id ? WDS.accentSoft : Color.clear)
                    // Cmd-click opens the piece in a new
                    // window (#662); selection unchanged.
                    .gesture(TapGesture().modifiers(.command).onEnded {
                        if LinkActivation.resolve(command: true) == .background {
                            openWindow(value: p.id)
                        }
                    })
                }
                Button("+ New piece") { store.createPiece() }
                    .buttonStyle(.plain)
                    .font(WDS.ui(12)).foregroundStyle(WDS.accent)
                if let piece {
                    Picker("Status", selection: statusBinding(piece)) {
                        ForEach(WritingPiece.statuses, id: \.self) { Text($0).tag($0) }
                    }
                    .pickerStyle(.menu)
                    .font(WDS.ui(12))
                }
            } header: { sectionHeader("Pieces") }

            if let file = activeFile {
                let headings = WritingText.parseHeadings(file.text)
                if !headings.isEmpty {
                    Section {
                        ForEach(Array(headings.enumerated()), id: \.offset) { _, h in
                            sidebarRow(h.text, indent: CGFloat(h.level - 1) * 10) {
                                store.requestJump(pane: store.activePane, offset: h.offset)
                            }
                        }
                    } header: { sectionHeader("Outline") }
                }
                let markers = WritingText.parseMarkers(file.text)
                if !markers.isEmpty {
                    Section {
                        ForEach(Array(markers.enumerated()), id: \.offset) { _, m in
                            sidebarRow("\(m.kind) · \(m.text)", color: WDS.review) {
                                store.requestJump(pane: store.activePane, offset: m.offset)
                            }
                        }
                    } header: { sectionHeader("TODO / TK") }
                }
                footnoteSection(file)
            }

            if let piece {
                Section {
                    ForEach(piece.files) { f in
                        HStack(spacing: 6) {
                            Button { openFile(f) } label: {
                                HStack(spacing: 6) {
                                    Text(f.name).lineLimit(1)
                                    Text(f.kind.rawValue)
                                        .font(WDS.ui(10)).foregroundStyle(WDS.faint)
                                    Spacer()
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            Menu {
                                Button("Rename…") { renameTarget = f; renameText = f.name }
                                if f.kind == .version {
                                    Button("Restore as draft") { store.restoreVersion(f) }
                                }
                            } label: {
                                Image(systemName: "ellipsis").font(WDS.ui(11))
                            }
                            .menuStyle(.borderlessButton)
                            .frame(width: 22)
                        }
                        .font(WDS.ui(12)).foregroundStyle(WDS.ink)
                    }
                    HStack(spacing: 12) {
                        Button("+ Scrap") {
                            newScrapName = "Scrap \(piece.scraps.count + 1)"
                            showingNewScrap = true
                        }
                        Button("New draft") { store.newDraft() }
                    }
                    .buttonStyle(.plain)
                    .font(WDS.ui(12)).foregroundStyle(WDS.accent)
                } header: { sectionHeader("Files") }

                Section {
                    TextField("Piece: \(piece.title)", text: pileBinding(piece))
                        .textFieldStyle(.plain)
                        .font(WDS.ui(12)).foregroundStyle(WDS.ink)
                    Text("Notes in this pile are the piece's material on the web.")
                        .font(WDS.ui(11)).foregroundStyle(WDS.faint)
                } header: { sectionHeader("Linked pile") }

                dislikedSection
            }
        }
        .listStyle(.sidebar)
        .scrollContentBackground(.hidden)
        .background(WDS.background)
        .alert("Rename file", isPresented: renameBinding) {
            TextField("Name", text: $renameText)
            Button("Cancel", role: .cancel) { renameTarget = nil }
            Button("Rename") {
                if let f = renameTarget { store.renameFile(f, to: renameText) }
                renameTarget = nil
            }
        }
        .alert("New scrap page", isPresented: $showingNewScrap) {
            TextField("Name", text: $newScrapName)
            Button("Cancel", role: .cancel) {}
            Button("Create") {
                let name = newScrapName.trimmingCharacters(in: .whitespaces)
                store.newScrap(named: name.isEmpty ? "Scrap page" : name)
            }
        }
    }

    private var renameBinding: Binding<Bool> {
        Binding(get: { renameTarget != nil },
                set: { if !$0 { renameTarget = nil } })
    }

    private func statusBinding(_ piece: WritingPiece) -> Binding<String> {
        Binding(get: { piece.status }, set: { store.setStatus($0) })
    }

    private func pileBinding(_ piece: WritingPiece) -> Binding<String> {
        Binding(get: { pileDraft ?? (piece.pileName ?? "") },
                set: { pileDraft = $0; store.setPileName($0) })
    }

    private func openFile(_ f: WritingFile) {
        store.selectFile(f.id, inPane: f.kind == .draft ? 0 : 1)
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title.uppercased())
            .font(WDS.ui(11, weight: .semibold)).tracking(11 * 0.04)
            .foregroundStyle(WDS.muted)
    }

    private func sidebarRow(_ text: String, indent: CGFloat = 0,
                            color: Color = WDS.ink,
                            action: @escaping () -> Void) -> some View {
        Button(action: action) {
            // Indent inside the full-width frame (#645, web
            // border-box): the old trailing padding widened the
            // row past the sidebar and clipped the right edge;
            // padding-first keeps wrapped lines at the indent.
            Text(text)
                .font(WDS.ui(12)).foregroundStyle(color).lineLimit(2)
                .padding(.leading, indent)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private static func dateLabel(_ date: Date) -> String {
        let f = DateFormatter()
        f.dateStyle = .short
        f.timeStyle = .none
        return f.string(from: date)
    }

    @ViewBuilder
    private func footnoteSection(_ file: WritingFile) -> some View {
        let parsed = WritingText.parseFootnotes(file.text)
        if !parsed.definitions.isEmpty || !parsed.missing.isEmpty {
            Section {
                ForEach(parsed.definitions, id: \.offset) { def in
                    sidebarRow("\(def.number). \(def.text)\(def.orphan ? " (unreferenced)" : "")\(def.duplicate ? " (duplicate)" : "")",
                               color: def.orphan || def.duplicate ? WDS.review : WDS.ink) {
                        store.requestJump(pane: store.activePane, offset: def.textOffset)
                    }
                }
                ForEach(parsed.missing, id: \.label) { miss in
                    sidebarRow("\(miss.number). [^\(miss.label)] — no definition yet", color: WDS.review) {
                        store.addMissingDefinition(label: miss.label)
                    }
                }
            } header: { sectionHeader("Footnotes") }
        }
    }

    private var dislikedSection: some View {
        Section {
            let counts = dislikedCounts
            ForEach(store.dislikedPhrases, id: \.self) { phrase in
                HStack {
                    Text(phrase).font(WDS.ui(12)).foregroundStyle(WDS.ink)
                    Spacer()
                    if let n = counts[phrase.lowercased()] {
                        Text("\(n)").font(WDS.ui(11)).foregroundStyle(WDS.faint)
                    }
                    Button {
                        store.saveDislikedPhrases(
                            store.dislikedPhrases.filter { $0 != phrase })
                    } label: {
                        Image(systemName: "xmark").font(WDS.ui(9, weight: .semibold))
                    }
                    .buttonStyle(.plain).foregroundStyle(WDS.faint)
                    .help("Remove “\(phrase)”")
                }
            }
            HStack {
                TextField("Add phrase", text: $newPhrase)
                    .textFieldStyle(.plain).font(WDS.ui(12))
                    .onSubmit { addPhrase() }
                Button("Add") { addPhrase() }
                    .buttonStyle(.plain).font(WDS.ui(12)).foregroundStyle(WDS.accent)
                    .disabled(newPhrase.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        } header: { sectionHeader("Disliked phrases") }
    }

    private var dislikedCounts: [String: Int] {
        guard let file = activeFile else { return [:] }
        var counts: [String: Int] = [:]
        for m in WritingText.findDislikedPhrases(file.text, phrases: store.dislikedPhrases) {
            counts[m.phrase.lowercased(), default: 0] += 1
        }
        return counts
    }

    private func addPhrase() {
        let phrase = newPhrase.trimmingCharacters(in: .whitespaces)
        guard !phrase.isEmpty else { return }
        store.saveDislikedPhrases(store.dislikedPhrases + [phrase])
        newPhrase = ""
    }
}

// MARK: - Pane

struct WritingPane: View {
    @EnvironmentObject var store: WritingStore
    var pane: Int
    @State private var selection = NSRange(location: 0, length: 0)
    @AppStorage("writing.fontSize") private var fontSize = 15.0

    private var file: WritingFile? { store.file(inPane: pane) }
    private var editable: Bool { file?.kind != .version }

    var body: some View {
        VStack(spacing: 0) {
            paneHead
            if let file {
                WritingEditor(
                    text: file.text,
                    imageBaseURL: store.serverConfig.resolved?.apiURL,
                    editable: editable,
                    fontSize: fontSize,
                    highlights: highlights(for: file),
                    jumpNonce: store.jump.pane == pane ? store.jump.nonce : 0,
                    jumpOffset: store.jump.pane == pane ? store.jump.offset : 0,
                    bulletsNonce: store.bullets.pane == pane ? store.bullets.nonce : 0,
                    onTextChange: { store.setFileText(file.id, text: $0) },
                    onSelection: { range in
                        selection = range
                        if store.activePane != pane {
                            store.activePane = pane
                            store.persistWindowState()
                        }
                    },
                    onInsertFootnote: { insertFootnote(in: file) })
                .id(file.id)
            } else {
                Text("No file").font(WDS.ui(13)).foregroundStyle(WDS.faint)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            paneFoot
        }
        .background(WDS.background)
        .overlay(alignment: .leading) {
            if pane == 1 { Rectangle().fill(WDS.hairline).frame(width: 1) }
        }
        .overlay(alignment: .top) {
            if store.activePane == pane {
                Rectangle().fill(WDS.accent).frame(height: 2)
            }
        }
    }

    private var paneHead: some View {
        HStack(spacing: 8) {
            Menu {
                if pane == 0 {
                    if let d = store.piece?.draft {
                        Button(d.name) { store.selectFile(d.id, inPane: 0) }
                    }
                } else {
                    if let versions = store.piece?.versions, !versions.isEmpty {
                        Section("Versions") {
                            ForEach(versions) { f in
                                Button(f.name) { store.selectFile(f.id, inPane: 1) }
                            }
                        }
                    }
                    if let scraps = store.piece?.scraps, !scraps.isEmpty {
                        Section("Scraps") {
                            ForEach(scraps) { f in
                                Button(f.name) { store.selectFile(f.id, inPane: 1) }
                            }
                        }
                    }
                }
            } label: {
                Text(file?.name ?? "—")
                    .font(WDS.ui(12, weight: .semibold)).foregroundStyle(WDS.ink)
                    .lineLimit(1)
            }
            .menuStyle(.borderlessButton)
            .fixedSize()

            Spacer()
            if file?.kind == .version, let file {
                Button("Restore") { store.restoreVersion(file) }
                    .buttonStyle(.plain).font(WDS.ui(12)).foregroundStyle(WDS.accent)
                    .help("Make this the draft (current draft is snapshotted first)")
            }
            if editable, let file {
                Button("Footnote") { insertFootnote(in: file) }
                    .buttonStyle(.plain).font(WDS.ui(12)).foregroundStyle(WDS.muted)
                    .help("Insert footnote (Ctrl+Shift+F)")
                if selection.length > 0 {
                    Button(bulletButtonTitle(for: file)) {
                        store.requestBullets(pane: pane)
                    }
                    .buttonStyle(.plain).font(WDS.ui(12)).foregroundStyle(WDS.muted)
                    .help("Toggle bullet list (Ctrl+Shift+B)")
                }
                if let piece = store.piece, !piece.scraps.isEmpty {
                    Menu("To scrap") {
                        ForEach(piece.scraps.filter { $0.id != file.id }) { scrap in
                            Button(scrap.name) {
                                store.sendToScrap(from: file, selection: selection,
                                                  targetID: scrap.id)
                            }
                        }
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .font(WDS.ui(12)).foregroundStyle(WDS.muted)
                    .help("Move selection (or paragraph) to a scrap page")
                }
            }
            if pane == 0 {
                Button("A−") { fontSize = max(12, fontSize - 1) }
                    .buttonStyle(.plain).font(WDS.ui(12)).foregroundStyle(WDS.muted)
                Button("A+") { fontSize = min(22, fontSize + 1) }
                    .buttonStyle(.plain).font(WDS.ui(12)).foregroundStyle(WDS.muted)
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 34)
        .background(WDS.surface)
        .overlay(alignment: .bottom) {
            Rectangle().fill(WDS.hairline).frame(height: 1)
        }
    }

    @ViewBuilder
    private var paneFoot: some View {
        if let file {
            let markers = WritingText.parseMarkers(file.text)
            let notes = WritingText.parseFootnotes(file.text)
            HStack(spacing: 12) {
                Text("\(WritingText.wordCount(file.text)) words")
                let todos = markers.filter { $0.kind == "TODO" }.count
                let tks = markers.filter { $0.kind == "TK" }.count
                if todos > 0 { Text("TODO \(todos)").foregroundStyle(WDS.review) }
                if tks > 0 { Text("TK \(tks)").foregroundStyle(WDS.review) }
                if !notes.definitions.isEmpty || !notes.missing.isEmpty {
                    let warned = !notes.missing.isEmpty
                        || notes.definitions.contains { $0.orphan || $0.duplicate }
                    Text("Footnotes \(notes.definitions.count)\(warned ? " — check sidebar" : "")")
                        .foregroundStyle(warned ? WDS.review : WDS.faint)
                }
                Spacer()
                if !editable {
                    Text("read-only version").foregroundStyle(WDS.faint)
                }
            }
            .font(WDS.ui(11)).foregroundStyle(WDS.faint)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(WDS.surface)
            .overlay(alignment: .top) {
                Rectangle().fill(WDS.hairline).frame(height: 1)
            }
        }
    }

    private func highlights(for file: WritingFile) -> [WritingHighlight] {
        guard editable else { return [] }
        var out = WritingText.findDislikedPhrases(file.text, phrases: store.dislikedPhrases)
            .map { WritingHighlight(range: NSRange(location: $0.from, length: $0.to - $0.from), kind: .disliked) }
        out += WritingText.findRepeatedWords(file.text)
            .map { WritingHighlight(range: NSRange(location: $0.from, length: $0.to - $0.from), kind: .repeated) }
        return out
    }

    private func bulletButtonTitle(for file: WritingFile) -> String {
        WritingText.bulletListState(file.text, selection: selection) == .bulleted
            ? "Remove bullets" : "Bullet list"
    }

    private func insertFootnote(in file: WritingFile) {
        guard editable else { return }
        if let caret = store.insertFootnote(in: file, at: selection.location + selection.length) {
            store.requestJump(pane: pane, offset: caret)
        }
    }
}

struct WritingHighlight: Equatable {
    enum Kind { case disliked, repeated }
    var range: NSRange
    var kind: Kind
}

// MARK: - Editor (NSTextView)

/// One rendered markdown image in the editor (#620). The storage
/// character is U+FFFC; `syntax` is the exact canonical markdown
/// it stands for, so expansion round-trips byte-for-byte.
final class MarkdownImageAttachment: NSTextAttachment {
    var syntax: String = ""
    var source: String = ""
}

/// Serif markdown text view: plain-markdown editing like the
/// web textarea mode, with Cmd+B/I/K wrapping, list Enter
/// continuation, Tab indent, Ctrl+Shift+F footnote insert,
/// and temporary-attribute highlights (never stored). Markdown
/// images render inline as attachments (#620): the canonical
/// markdown stays the truth in the pane; the coordinator maps
/// offsets through WritingText.ImageLayout both ways.
struct WritingEditor: NSViewRepresentable {
    var text: String
    var imageBaseURL: URL?
    var editable: Bool
    var fontSize: Double
    var highlights: [WritingHighlight]
    var jumpNonce: Int
    var jumpOffset: Int
    var bulletsNonce: Int = 0
    var onTextChange: (String) -> Void
    var onSelection: (NSRange) -> Void
    var onInsertFootnote: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = false
        scroll.drawsBackground = false
        let tv = WTextView(frame: NSRect(x: 0, y: 0, width: 600, height: 400))
        tv.minSize = NSSize(width: 0, height: 0)
        tv.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude,
                            height: CGFloat.greatestFiniteMagnitude)
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.textContainer?.widthTracksTextView = true
        tv.delegate = context.coordinator
        tv.isRichText = false
        tv.allowsUndo = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.isAutomaticTextReplacementEnabled = false
        tv.smartInsertDeleteEnabled = false
        tv.textContainerInset = NSSize(width: 18, height: 14)
        tv.font = Self.serifFont(fontSize)
        tv.textColor = Self.inkColor
        tv.insertionPointColor = Self.accentColor
        tv.backgroundColor = Self.backgroundColor
        tv.drawsBackground = true
        tv.onInsertFootnote = { [weak coord = context.coordinator] in coord?.parent.onInsertFootnote() }
        context.coordinator.setCanonical(text, in: tv)
        scroll.documentView = tv
        context.coordinator.textView = tv
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        let coord = context.coordinator
        guard let tv = coord.textView else { return }
        if coord.canonical != text {
            // External change (file switch, restore, footnote
            // insert): keep the caret in canonical terms.
            let caret = coord.layout.displayToCanonical(tv.selectedRange().location)
            coord.setCanonical(text, in: tv)
            let display = coord.layout.canonicalToDisplay(
                min(caret, (text as NSString).length))
            tv.setSelectedRange(NSRange(location: display, length: 0))
        }
        tv.isEditable = editable
        if tv.font?.pointSize != CGFloat(fontSize) {
            tv.font = Self.serifFont(fontSize)
        }
        applyHighlights(tv, map: coord.layout)
        if bulletsNonce != coord.lastBulletsNonce, bulletsNonce != 0 {
            coord.lastBulletsNonce = bulletsNonce
            tv.toggleBullets()
            scroll.window?.makeFirstResponder(tv)
        }
        if jumpNonce != coord.lastJumpNonce, jumpNonce != 0 {
            coord.lastJumpNonce = jumpNonce
            let loc = coord.layout.canonicalToDisplay(
                min(jumpOffset, (text as NSString).length))
            tv.setSelectedRange(NSRange(location: loc, length: 0))
            tv.scrollRangeToVisible(NSRange(location: loc, length: 0))
            scroll.window?.makeFirstResponder(tv)
        }
    }

    private func applyHighlights(_ tv: NSTextView, map: WritingText.ImageLayout) {
        guard let layoutManager = tv.layoutManager, let storage = tv.textStorage
        else { return }
        let full = NSRange(location: 0, length: storage.length)
        guard full.length > 0 else { return }
        for attr in [NSAttributedString.Key.underlineStyle, .underlineColor, .backgroundColor] {
            layoutManager.removeTemporaryAttribute(attr, forCharacterRange: full)
        }
        // Highlights arrive in canonical offsets; the view works
        // in display offsets (#620 mapping).
        for h in highlights {
            let display = map.canonicalRangeToDisplay(h.range)
            guard NSIntersectionRange(display, full).length > 0 else { continue }
            let attrs: [NSAttributedString.Key: Any] = [
                .underlineStyle: NSUnderlineStyle.patternDot.rawValue
                    | NSUnderlineStyle.single.rawValue,
                .underlineColor: h.kind == .repeated ? Self.faintColor : Self.reviewColor,
                .backgroundColor: h.kind == .repeated ? Self.repeatedWash : Self.dislikedWash,
            ]
            layoutManager.addTemporaryAttributes(attrs, forCharacterRange: display)
        }
    }


    static func serifFont(_ size: Double) -> NSFont {
        let descriptor = NSFontDescriptor.preferredFontDescriptor(forTextStyle: .body)
            .withDesign(.serif) ?? NSFontDescriptor(fontAttributes: [:])
        return NSFont(descriptor: descriptor, size: CGFloat(size))
            ?? NSFont.systemFont(ofSize: CGFloat(size))
    }

    private static func dynNSColor(light: (Double, Double, Double, Double),
                                   dark: (Double, Double, Double, Double)) -> NSColor {
        NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let c = isDark ? dark : light
            return NSColor(srgbRed: c.0, green: c.1, blue: c.2, alpha: c.3)
        }
    }
    static let inkColor = dynNSColor(light: (0.106, 0.106, 0.102, 1), dark: (0.894, 0.894, 0.878, 1))
    static let accentColor = dynNSColor(light: (0.145, 0.341, 0.788, 1), dark: (0.494, 0.643, 1.0, 1))
    static let backgroundColor = dynNSColor(light: (0.984, 0.984, 0.980, 1), dark: (0.067, 0.071, 0.078, 1))
    static let reviewColor = dynNSColor(light: (0.600, 0.400, 0.000, 1), dark: (0.900, 0.700, 0.300, 1))
    static let faintColor = dynNSColor(light: (0.639, 0.639, 0.624, 1), dark: (0.431, 0.431, 0.420, 1))
    static let dislikedWash = dynNSColor(light: (0.984, 0.800, 0.580, 0.35), dark: (0.600, 0.400, 0.000, 0.25))
    static let repeatedWash = dynNSColor(light: (0.580, 0.820, 0.690, 0.30), dark: (0.250, 0.500, 0.380, 0.25))

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: WritingEditor
        weak var textView: WTextView?
        var lastBulletsNonce = 0
        var applyingExternal = false
        var converting = false
        var lastJumpNonce = 0
        /// Canonical markdown the view currently represents, and
        /// the offset map that goes with it (#620).
        var canonical = ""
        var layout = WritingText.ImageLayout(images: [])
        private var pendingLoads: Set<String> = []
        private static var imageCache: [String: NSImage] = [:]

        init(parent: WritingEditor) { self.parent = parent }

        // MARK: Canonical <-> display

        /// Expand the storage back to canonical markdown: every
        /// image attachment becomes its exact stored syntax again.
        func expand(_ storage: NSTextStorage) -> String {
            let string = storage.string
            let ns = string as NSString
            var out = ""
            var cursor = 0
            storage.enumerateAttribute(
                .attachment, in: NSRange(location: 0, length: storage.length)
            ) { value, range, _ in
                if range.location > cursor {
                    out += ns.substring(with: NSRange(
                        location: cursor, length: range.location - cursor))
                }
                if let attachment = value as? MarkdownImageAttachment {
                    out += attachment.syntax
                } else {
                    out += ns.substring(with: range)
                }
                cursor = range.location + range.length
            }
            if cursor < storage.length {
                out += ns.substring(with: NSRange(
                    location: cursor, length: storage.length - cursor))
            }
            return out
        }

        private func baseAttributes(for tv: NSTextView) -> [NSAttributedString.Key: Any] {
            [.font: tv.font ?? WritingEditor.serifFont(parent.fontSize),
             .foregroundColor: WritingEditor.inkColor]
        }

        private func attachmentString(
            image: WritingText.ImageRef, syntax: String, tv: NSTextView
        ) -> NSAttributedString {
            let attachment = MarkdownImageAttachment()
            attachment.syntax = syntax
            attachment.source = image.src
            prepare(attachment, tv: tv)
            let string = NSMutableAttributedString(
                string: "\u{FFFC}", attributes: baseAttributes(for: tv))
            string.addAttribute(.attachment, value: attachment,
                                range: NSRange(location: 0, length: 1))
            return string
        }

        /// Full rebuild from canonical text (external changes only;
        /// ordinary typing converts in place below).
        func setCanonical(_ text: String, in tv: WTextView) {
            guard let storage = tv.textStorage else { return }
            layout = WritingText.ImageLayout(markdown: text)
            canonical = text
            let display = NSMutableAttributedString(
                string: text, attributes: baseAttributes(for: tv))
            let ns = text as NSString
            for index in layout.images.indices.reversed() {
                let image = layout.images[index]
                let syntax = ns.substring(with: NSRange(
                    location: image.offset, length: image.length))
                display.replaceCharacters(
                    in: NSRange(location: image.offset, length: image.length),
                    with: attachmentString(image: image, syntax: syntax, tv: tv))
            }
            applyingExternal = true
            storage.setAttributedString(display)
            applyingExternal = false
        }

        /// After an edit, turn any newly completed image syntax
        /// into an attachment in place — no rebuild, so undo and
        /// the caret survive. Attachments already in place (their
        /// syntax still parses at the mapped spot) are left alone.
        private func syncAttachments(in tv: WTextView) {
            guard let storage = tv.textStorage else { return }
            let expanded = expand(storage)
            let images = WritingText.parseImages(expanded)
            let ns = expanded as NSString
            // Left to right: find which images already render.
            var displayStarts: [Int] = []
            var rendered: [Bool] = []
            var shift = 0
            for image in images {
                let start = image.offset - shift
                displayStarts.append(start)
                let existing = start < storage.length
                    ? storage.attribute(.attachment, at: start,
                                        effectiveRange: nil) as? MarkdownImageAttachment
                    : nil
                let syntax = ns.substring(with: NSRange(
                    location: image.offset, length: image.length))
                if existing?.syntax == syntax {
                    rendered.append(true)
                    shift += image.length - 1
                } else {
                    rendered.append(false)
                }
            }
            let needsWork = rendered.contains(false)
            if needsWork {
                var selection = tv.selectedRange()
                converting = true
                tv.undoManager?.disableUndoRegistration()
                storage.beginEditing()
                for index in images.indices.reversed() where !rendered[index] {
                    let image = images[index]
                    let start = displayStarts[index]
                    guard start + image.length <= storage.length else { continue }
                    let syntax = ns.substring(with: NSRange(
                        location: image.offset, length: image.length))
                    storage.replaceCharacters(
                        in: NSRange(location: start, length: image.length),
                        with: attachmentString(image: image, syntax: syntax, tv: tv))
                    // Keep the caret where the user left it, in the
                    // shrunken display coordinates.
                    if selection.location >= start + image.length {
                        selection.location -= image.length - 1
                    } else if selection.location > start {
                        selection.location = start + 1
                        selection.length = 0
                    }
                    if selection.location + selection.length > start + 1,
                       selection.location <= start {
                        selection.length = max(
                            0, selection.length - (image.length - 1))
                    }
                }
                storage.endEditing()
                tv.undoManager?.enableUndoRegistration()
                converting = false
                tv.setSelectedRange(selection)
            }
            layout = WritingText.ImageLayout(images: images)
            canonical = expanded
        }

        // MARK: Image loading

        private func prepare(_ attachment: MarkdownImageAttachment, tv: NSTextView) {
            let url = WritingText.resolveImageURL(
                attachment.source, serverBase: parent.imageBaseURL)
            attachment.image = NSImage(
                systemSymbolName: "photo", accessibilityDescription: attachment.source)
            attachment.bounds = NSRect(x: 0, y: 0, width: 150, height: 100)
            guard let url else { return }
            let key = url.absoluteString
            if let cached = Self.imageCache[key] {
                attachment.image = cached
                attachment.bounds = displayBounds(for: cached, tv: tv)
                return
            }
            guard !pendingLoads.contains(key) else { return }
            pendingLoads.insert(key)
            let load: @Sendable () async -> NSImage? = {
                if url.isFileURL { return NSImage(contentsOf: url) }
                guard let (data, _) = try? await URLSession.shared.data(from: url)
                else { return nil }
                return NSImage(data: data)
            }
            Task { @MainActor [weak self, weak tv] in
                let image = await load()
                self?.pendingLoads.remove(key)
                guard let self, let tv, let storage = tv.textStorage else { return }
                if let image { Self.imageCache[key] = image }
                storage.enumerateAttribute(
                    .attachment, in: NSRange(location: 0, length: storage.length)
                ) { value, range, _ in
                    guard let found = value as? MarkdownImageAttachment,
                          found.source == attachment.source else { return }
                    if let image {
                        found.image = image
                        found.bounds = self.displayBounds(for: image, tv: tv)
                    } else {
                        found.image = NSImage(
                            systemSymbolName: "photo.badge.exclamationmark",
                            accessibilityDescription: attachment.source)
                    }
                    tv.layoutManager?.invalidateDisplay(forCharacterRange: range)
                }
            }
        }

        /// Live-preview styling (#660, web marker-only reveal):
        /// markers sit faint until the caret or selection is on
        /// the marker characters themselves, when they return
        /// to full ink; decorated text carries its traits.
        /// Temporary attributes only — storage and undo never
        /// see them, and nothing shifts.
        func applySyntaxDecorations(in tv: WTextView) {
            guard let lm = tv.layoutManager, let storage = tv.textStorage,
                  storage.length > 0 else { return }
            let full = NSRange(location: 0, length: storage.length)
            for attr in [NSAttributedString.Key.foregroundColor, .font,
                         NSAttributedString.Key.strikethroughStyle,
                         NSAttributedString.Key.backgroundColor] {
                lm.removeTemporaryAttribute(attr, forCharacterRange: full)
            }
            let displaySel = tv.selectedRange()
            let canonicalSel = NSRange(
                location: layout.displayToCanonical(displaySel.location),
                length: max(0, layout.displayToCanonical(
                    displaySel.location + displaySel.length)
                    - layout.displayToCanonical(displaySel.location)))
            let focused = tv.window?.firstResponder === tv
            let revealedRanges = Set(WritingText.revealedMarkers(
                in: canonical, selection: canonicalSel, focused: focused)
                .map { $0.wholeRange })
            let baseFont = tv.font ?? WritingEditor.serifFont(parent.fontSize)
            for token in WritingText.markerTokens(in: canonical) {
                let isRevealed = revealedRanges.contains(token.wholeRange)
                for marker in token.markerRanges {
                    let d = layout.canonicalRangeToDisplay(marker)
                    guard d.length > 0 else { continue }
                    lm.addTemporaryAttribute(
                        .foregroundColor,
                        value: isRevealed ? WritingEditor.inkColor
                            : WritingEditor.faintColor,
                        forCharacterRange: d)
                }
                let whole = layout.canonicalRangeToDisplay(token.wholeRange)
                guard whole.length > 0 else { continue }
                switch token.kind {
                case .bold:
                    let bold = NSFontManager.shared.convert(
                        baseFont, toHaveTrait: .boldFontMask)
                    lm.addTemporaryAttribute(.font, value: bold,
                                             forCharacterRange: whole)
                case .italic:
                    let italic = NSFontManager.shared.convert(
                        baseFont, toHaveTrait: .italicFontMask)
                    lm.addTemporaryAttribute(.font, value: italic,
                                             forCharacterRange: whole)
                case .strike:
                    lm.addTemporaryAttribute(
                        .strikethroughStyle,
                        value: NSUnderlineStyle.single.rawValue,
                        forCharacterRange: whole)
                case .heading:
                    let bold = NSFontManager.shared.convert(
                        baseFont, toHaveTrait: .boldFontMask)
                    lm.addTemporaryAttribute(.font, value: bold,
                                             forCharacterRange: whole)
                default:
                    break
                }
            }
        }

        private func displayBounds(for image: NSImage, tv: NSTextView) -> NSRect {
            let containerWidth = tv.textContainer?.containerSize.width
                ?? tv.bounds.width
            let maxWidth = max(120, min(containerWidth, 640) - 40)
            let size = image.size
            guard size.width > 0, size.height > 0 else {
                return NSRect(x: 0, y: 0, width: 150, height: 100)
            }
            let width = min(size.width, maxWidth)
            let height = min(size.height * width / size.width, 300)
            return NSRect(x: 0, y: -2, width: width, height: height)
        }

        // MARK: Delegate

        func textDidChange(_ notification: Notification) {
            guard !applyingExternal, !converting, let tv = textView else { return }
            syncAttachments(in: tv)
            parent.onTextChange(canonical)
            applySyntaxDecorations(in: tv)
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard let tv = textView else { return }
            applySyntaxDecorations(in: tv)
            // The pane thinks in canonical offsets (#620).
            parent.onSelection(layout.displayRangeToCanonical(tv.selectedRange()))
        }
    }
}

final class WTextView: NSTextView {
    var onInsertFootnote: (() -> Void)?

    override func keyDown(with event: NSEvent) {
        let mods = event.modifierFlags.intersection([.command, .control, .option, .shift])
        let chars = (event.charactersIgnoringModifiers ?? "").lowercased()
        if isEditable {
            if mods == [.control, .shift], chars == "f" {
                onInsertFootnote?()
                return
            }
            if mods == [.control, .shift], chars == "b" {
                toggleBullets()
                return
            }
            if mods == [.command] {
                switch chars {
                case "b": wrapSelection("**"); return
                case "i": wrapSelection("*"); return
                case "k": wrapLink(); return
                default: break
                }
            }
            if event.keyCode == 36, mods.isEmpty, handleListReturn() { return }
            if event.keyCode == 48 {
                if mods.isEmpty { indentLines(outdent: false); return }
                if mods == [.shift] { indentLines(outdent: true); return }
            }
        }
        super.keyDown(with: event)
    }

    /// Bullet list toggle (#646): markers over the selected
    /// lines via one insertText, so undo is a single step and
    /// the same words stay selected.
    func toggleBullets() {
        let range = selectedRange()
        let result = WritingText.toggleBulletList(string, selection: range)
        guard result.text != string else { return }
        // Replace only the touched line block, in display
        // offsets (the pure function's line math).
        let ns = string as NSString
        let from = range.location
        let to = range.location + range.length
        var start = from
        if from > 0 {
            let back = ns.range(of: "\n", options: .backwards,
                                range: NSRange(location: 0, length: from))
            start = back.location == NSNotFound ? 0 : back.location + 1
        }
        var end = ns.range(of: "\n",
                           range: NSRange(location: min(to, ns.length),
                                          length: max(0, ns.length - to)))
        let lineEnd = end.location == NSNotFound ? ns.length : end.location
        let block = NSRange(location: start, length: lineEnd - start)
        let resultNS = result.text as NSString
        // Every edit sits inside the block, so its result-side
        // end shifts by the total length delta.
        let delta = resultNS.length - ns.length
        let insert = resultNS.substring(
            with: NSRange(location: start, length: lineEnd + delta - start))
        insertText(insert, replacementRange: block)
        setSelectedRange(result.selection)
    }

    private func wrapSelection(_ marker: String) {
        let range = selectedRange()
        let selected = (string as NSString).substring(with: range)
        insertText("\(marker)\(selected)\(marker)", replacementRange: range)
        if range.length == 0 {
            setSelectedRange(NSRange(location: range.location + marker.count, length: 0))
        } else {
            setSelectedRange(NSRange(location: range.location + marker.count, length: range.length))
        }
    }

    private func wrapLink() {
        let range = selectedRange()
        let selected = (string as NSString).substring(with: range)
        insertText("[\(selected)](url)", replacementRange: range)
        setSelectedRange(NSRange(location: range.location + range.length + 3, length: 3))
    }

    /// Return inside a list/quote line continues it; Return on
    /// an empty marker exits the list (web editor behavior).
    private func handleListReturn() -> Bool {
        let ns = string as NSString
        let caret = selectedRange().location
        guard selectedRange().length == 0 else { return false }
        let lineRange = ns.lineRange(for: NSRange(location: caret, length: 0))
        var line = ns.substring(with: lineRange)
        if line.hasSuffix("\n") { line = String(line.dropLast()) }
        let re = try! NSRegularExpression(pattern: #"^(\s*)([-*+]|\d+[.)]|>)\s+"#)
        let lineNS = line as NSString
        guard let m = re.firstMatch(in: line, range: NSRange(location: 0, length: lineNS.length))
        else { return false }
        let indent = lineNS.substring(with: m.range(at: 1))
        var marker = lineNS.substring(with: m.range(at: 2))
        let content = lineNS.substring(from: m.range.length)
            .trimmingCharacters(in: .whitespaces)
        if content.isEmpty {
            // Exit the list: clear the marker from this line.
            let replace = NSRange(location: lineRange.location, length: m.range.length)
            insertText("", replacementRange: replace)
            return true
        }
        if marker != ">", let num = Int(marker.dropLast()), marker.last == "." || marker.last == ")" {
            marker = "\(num + 1)\(marker.last!)"
        }
        insertText("\n\(indent)\(marker) ", replacementRange: selectedRange())
        return true
    }

    private func indentLines(outdent: Bool) {
        let ns = string as NSString
        let sel = selectedRange()
        let linesRange = ns.lineRange(for: sel)
        var lines = ns.substring(with: linesRange).components(separatedBy: "\n")
        let endsWithNewline = lines.last == ""
        if endsWithNewline { lines.removeLast() }
        let changed = lines.map { line -> String in
            if outdent {
                if line.hasPrefix("  ") { return String(line.dropFirst(2)) }
                if line.hasPrefix(" ") || line.hasPrefix("\t") { return String(line.dropFirst()) }
                return line
            }
            return "  " + line
        }
        var replacement = changed.joined(separator: "\n")
        if endsWithNewline { replacement += "\n" }
        insertText(replacement, replacementRange: linesRange)
        setSelectedRange(NSRange(location: linesRange.location,
                                 length: (replacement as NSString).length))
    }
}
