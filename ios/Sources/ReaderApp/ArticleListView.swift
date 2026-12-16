import CommonplaceKit
import SwiftUI

/// The read-later queue (web /articles): save a URL, read it
/// here later, archive when done. Tabs are Unread, Archive, All;
/// queue state is the Work's Read Later piles, derived server-side.
struct ArticleListView: View {
    @EnvironmentObject var state: ReaderState
    @Environment(\.openURL) private var openURL

    private enum Tab: String, CaseIterable {
        case unread = "Unread"
        case archived = "Archive"
        case all = "All"
        var apiValue: String {
            switch self {
            case .unread: return "unread"
            case .archived: return "archived"
            case .all: return "all"
            }
        }
    }

    @State private var tab: Tab = .unread
    @State private var articles: [Article] = []
    @State private var loading = true
    @State private var hasLoaded = false
    @State private var loadError = ""
    @State private var saving = false
    @State private var showSaveSheet = false
    @State private var confirmingDelete: Article?
    // Bookmarklet save token (web /articles block): nil status
    // is still loading, like the web's null.
    @State private var saveTokenStatus: ArticleSaveTokenStatus?
    @State private var newSaveToken = ""
    @State private var managingBookmarklet = false
    @State private var saveTokenBusy = false
    @State private var confirmingRotateToken = false
    @State private var confirmingRevokeToken = false
    @State private var path: [ReaderArticleRoute] = []
    /// Audio status polled locally while a row is rendering, so
    /// the row can settle without refetching the whole queue.
    @State private var audioOverrides: [String: ArticleTtsSummary] = [:]
    @State private var startingAudio: Set<String> = []

    var body: some View {
        NavigationStack(path: $path) {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    Text("Read later")
                        .font(RDS.reading(28, weight: .semibold))
                        .foregroundStyle(RDS.ink)
                        .padding(.top, 12)
                        .padding(.bottom, 8)
                    tabs
                    bookmarkletSection
                }
                .readerListColumn()
                content
                    .frame(maxWidth: RDS.listMaxWidth)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
            // Fill the screen even while the first page loads, so
            // the heading stays at the top instead of centering
            // with the short loading state.
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(RDS.background)
            .readerInlineTitle()
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button {
                        showSaveSheet = true
                    } label: {
                        Label("Save a URL", systemImage: "plus")
                    }
                    .accessibilityLabel("Save a URL")
                    NavigationLink {
                        ReaderSettingsView()
                    } label: {
                        Label("Settings", systemImage: "gearshape")
                    }
                    .accessibilityLabel("Settings")
                }
            }
            .sheet(isPresented: $showSaveSheet, onDismiss: { state.pendingSaveURL = nil }) {
                SaveURLSheet(saving: saving, initialURL: state.pendingSaveURL ?? "") { url in
                    if await save(url) {
                        state.pendingSaveURL = nil
                        showSaveSheet = false
                    }
                }
            }
            .onChange(of: state.saveURLRequest) { _, _ in showSaveSheet = true }
            .onChange(of: state.pendingSaveURL) { _, url in
                if url != nil { showSaveSheet = true }
            }
            .navigationDestination(for: ReaderArticleRoute.self) { route in
                ArticleReaderView(articleId: route.id)
            }
        }
        .task {
            consumePendingArticle()
            await load(tab)
        }
        .task { await loadSaveTokenStatus() }
        .confirmationDialog(
            "Rotate the save token? Every existing copy of the bookmarklet stops working.",
            isPresented: $confirmingRotateToken
        ) {
            Button("Rotate token") { Task { await createSaveToken() } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog(
            "Revoke the save token? The bookmarklet stops working.",
            isPresented: $confirmingRevokeToken
        ) {
            Button("Revoke", role: .destructive) { Task { await revokeSaveToken() } }
            Button("Cancel", role: .cancel) {}
        }
        .onChange(of: state.pendingArticleId) { _, _ in
            consumePendingArticle()
        }
        .task(id: preparingAudioKey) {
            await pollPreparingAudio()
        }
        .onChange(of: tab) { _, newTab in
            Task { await load(newTab) }
        }
        // Coming back from the reader: refetch so the row shows
        // the position just saved (and an archive made in the
        // reader takes the row out) instead of the values from
        // before the reading session.
        .onChange(of: path) { old, new in
            if new.count < old.count { Task { await load(tab) } }
        }
        .alert("Delete from the queue?", isPresented: Binding(
            get: { confirmingDelete != nil },
            set: { if !$0 { confirmingDelete = nil } }
        )) {
            Button("Cancel", role: .cancel) { confirmingDelete = nil }
            Button("Delete", role: .destructive) {
                if let article = confirmingDelete { Task { await remove(article) } }
                confirmingDelete = nil
            }
        } message: {
            if let article = confirmingDelete {
                Text("Delete \"\(article.title ?? article.url)\" from the queue?")
            }
        }
    }

    // MARK: Tabs

    private var tabs: some View {
        HStack(spacing: 4) {
            ForEach(Tab.allCases, id: \.self) { item in
                Button(item.rawValue) { tab = item }
                    .font(RDS.ui(13, weight: tab == item ? .semibold : .regular))
                    .foregroundStyle(tab == item ? RDS.ink : RDS.muted)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .overlay(alignment: .bottom) {
                        Rectangle()
                            .fill(tab == item ? RDS.accent : Color.clear)
                            .frame(height: 2)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(tab == item ? .isSelected : [])
            }
            Spacer()
        }
        .overlay(alignment: .bottom) {
            Rectangle().fill(RDS.hairline).frame(height: 1)
        }
        .padding(.top, 2)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Queue")
    }

    // MARK: Bookmarklet (save from logged-in sites, web /articles)

    private var tokenExists: Bool { saveTokenStatus?.exists == true }

    private var bookmarkletSection: some View {
        let mode = bookmarkletSectionMode(
            statusLoaded: saveTokenStatus != nil,
            tokenExists: tokenExists,
            newToken: newSaveToken,
            managing: managingBookmarklet)
        return Group {
            switch mode {
            case .loading:
                EmptyView()
            case .compact:
                HStack(spacing: 4) {
                    Text(bookmarkletStatusLine(saveTokenStatus ?? .init()) + " ·")
                        .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                    Button("Manage") { managingBookmarklet = true }
                        .font(RDS.ui(12)).foregroundStyle(RDS.accent)
                        .buttonStyle(.plain)
                    Spacer()
                }
                .padding(.top, 8)
            case .expanded:
                expandedBookmarklet
            }
        }
    }

    private var expandedBookmarklet: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Save from logged-in sites")
                .font(RDS.reading(17, weight: .semibold)).foregroundStyle(RDS.ink)
            Text("For WSJ and other login walls: this bookmarklet runs on the article page, where you are signed in, and sends the page text here.")
                .font(RDS.ui(13)).foregroundStyle(RDS.ink)
            if tokenExists, let status = saveTokenStatus {
                Text(bookmarkletStatusLine(status) + ".")
                    .font(RDS.ui(12)).foregroundStyle(RDS.muted)
            }
            HStack(spacing: 6) {
                Button(tokenExists ? "Rotate token" : "Create save token") {
                    if tokenExists { confirmingRotateToken = true }
                    else { Task { await createSaveToken() } }
                }
                .buttonStyle(ReaderButtonStyle())
                .disabled(saveTokenBusy)
                if tokenExists {
                    Button("Revoke") { confirmingRevokeToken = true }
                        .buttonStyle(ReaderButtonStyle())
                        .disabled(saveTokenBusy)
                    if newSaveToken.isEmpty {
                        Button("Hide") { managingBookmarklet = false }
                            .buttonStyle(ReaderButtonStyle())
                    }
                }
            }
            if !newSaveToken.isEmpty {
                Text("Copy this bookmarklet now — it is shown once — and make a bookmark with it in your browser:")
                    .font(RDS.ui(13)).foregroundStyle(RDS.ink)
                TextEditor(text: .constant(
                    buildSaveBookmarklet(origin: state.webOrigin, token: newSaveToken)))
                    .font(RDS.mono(11))
                    .frame(height: 64)
                    .readerInput()
                    .accessibilityLabel("Bookmarklet code")
                HStack(spacing: 6) {
                    Button("Copy bookmarklet") {
                        ReaderPlatform.setPasteboardString(
                            buildSaveBookmarklet(origin: state.webOrigin, token: newSaveToken))
                        state.showToast(.success, "Bookmarklet copied.")
                    }
                    .buttonStyle(ReaderButtonStyle())
                    Button("Done") {
                        newSaveToken = ""
                        managingBookmarklet = false
                    }
                    .buttonStyle(ReaderButtonStyle())
                }
            } else if tokenExists {
                Text("The bookmarklet itself is only shown when the token is created. Rotate to get a fresh one.")
                    .font(RDS.ui(13)).foregroundStyle(RDS.ink)
            }
            HStack(spacing: 4) {
                Text("Or copy")
                    .font(RDS.ui(13)).foregroundStyle(RDS.ink)
                Button("Save link to Commonplace") {
                    ReaderPlatform.setPasteboardString(
                        "javascript:void(window.open('\(state.webOrigin)/articles?save='+encodeURIComponent(location.href),'_blank'))")
                    state.showToast(.success, "Bookmarklet copied.")
                }
                .font(RDS.ui(13)).foregroundStyle(RDS.accent)
                .buttonStyle(.plain)
                Text("to save a page by URL only (no login-wall text).")
                    .font(RDS.ui(13)).foregroundStyle(RDS.ink)
            }
            Text("Anyone holding the bookmarklet can save articles to your queue — nothing else; it cannot read your notes. Rotating or revoking kills every old copy. On iOS, the share sheet does the same job without it.")
                .font(RDS.ui(12)).foregroundStyle(RDS.muted)
        }
        .padding(.top, 12)
        .padding(.bottom, 4)
    }

    private func loadSaveTokenStatus() async {
        do {
            saveTokenStatus = try await state.client.articleSaveTokenStatus()
        } catch {
            saveTokenStatus = ArticleSaveTokenStatus(exists: false)
        }
    }

    private func createSaveToken() async {
        saveTokenBusy = true
        do {
            var status = try await state.client.createArticleSaveToken()
            newSaveToken = status.token ?? ""
            // The share extension reads the plaintext from the
            // App Group snapshot; keep it in step with rotation.
            state.storeSaveToken(status.token)
            status.exists = true
            status.token = nil
            saveTokenStatus = status
            state.showToast(.success, "Save token created. Copy the bookmarklet below now.")
        } catch {
            // Toasted by the API error reporter.
        }
        saveTokenBusy = false
    }

    private func revokeSaveToken() async {
        saveTokenBusy = true
        do {
            saveTokenStatus = try await state.client.deleteArticleSaveToken()
            newSaveToken = ""
            managingBookmarklet = false
            state.storeSaveToken(nil)
            state.showToast(.success, "Save token revoked.")
        } catch {
            // Toasted by the API error reporter.
        }
        saveTokenBusy = false
    }

    // MARK: List

    @ViewBuilder
    private var content: some View {
        if loading {
            Text("Loading…")
                .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                .padding(.vertical, 18)
                .padding(.horizontal, 20)
        } else if !loadError.isEmpty {
            HStack(spacing: 8) {
                Text(loadError).font(RDS.ui(13)).foregroundStyle(RDS.muted)
                Button("Retry") { Task { await load(tab) } }
                    .buttonStyle(ReaderButtonStyle())
            }
            .padding(.vertical, 18)
            .padding(.horizontal, 20)
        } else if articles.isEmpty {
            Text(tab == .archived ? "Nothing archived yet." : "Nothing to read. Tap + to save a URL.")
                .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                .padding(.vertical, 18)
                .padding(.horizontal, 20)
        } else {
            #if os(macOS)
            // As in the PDF library: on macOS a List pads rows
            // past listRowInsets, breaking the header's left
            // edge; a stack in the same column aligns exactly.
            // Swipe actions stay with the iOS List.
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(articles) { article in
                        rowWithMenu(article)
                    }
                }
                .padding(.horizontal, 20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .refreshable { await load(tab) }
            #else
            List {
                ForEach(articles) { article in
                    rowWithMenu(article)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
                        .swipeActions(edge: .leading, allowsFullSwipe: true) {
                            if article.state == "archived" {
                                Button("Unarchive", systemImage: "tray.and.arrow.up") {
                                    Task { await setArchived(article, false) }
                                }
                                .tint(RDS.accent)
                            } else {
                                Button("Archive", systemImage: "archivebox") {
                                    Task { await setArchived(article, true) }
                                }
                                .tint(RDS.accent)
                            }
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button("Delete", systemImage: "trash", role: .destructive) {
                                confirmingDelete = article
                            }
                        }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .refreshable { await load(tab) }
            #endif
        }
    }

    private func rowWithMenu(_ article: Article) -> some View {
        row(article)
            .contextMenu {
                if article.fetchStatus != "failed" {
                    switch articleAudioView(audioSummary(for: article)) {
                    case .prepare:
                        Button("Prepare audio", systemImage: "waveform.badge.plus") {
                            Task { await startAudio(article) }
                        }
                        .disabled(article._id.map { startingAudio.contains($0) } ?? false)
                    case .failed:
                        Button("Retry audio", systemImage: "arrow.clockwise") {
                            Task { await startAudio(article) }
                        }
                        .disabled(article._id.map { startingAudio.contains($0) } ?? false)
                    case .preparing, .ready:
                        EmptyView()
                    }
                }
                if article.state == "archived" {
                    Button("Unarchive", systemImage: "tray.and.arrow.up") {
                        Task { await setArchived(article, false) }
                    }
                } else {
                    Button("Archive", systemImage: "archivebox") {
                        Task { await setArchived(article, true) }
                    }
                }
                Button("Delete", systemImage: "trash", role: .destructive) {
                    confirmingDelete = article
                }
            }
    }

    private func row(_ article: Article) -> some View {
        let progress = min(1, max(0, article.progress ?? 0))
        return VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    if let route = article.readerRoute { path.append(route) }
                } label: {
                    Text(article.title ?? article.url)
                        .font(RDS.reading(17))
                        .foregroundStyle(RDS.ink)
                        .multilineTextAlignment(.leading)
                        .lineSpacing(1)
                }
                .buttonStyle(.plain)
                Text(articleQueueMetaLine(article))
                    .font(RDS.ui(12))
                    .foregroundStyle(RDS.muted)
                    .padding(.top, 2)
                if article.fetchStatus == "failed" {
                    Text("Fetch failed\(article.fetchError.map { ": \($0)" } ?? ""). Open to paste the text or refetch.")
                        .font(RDS.ui(12))
                        .foregroundStyle(RDS.rowError)
                        .padding(.top, 3)
                } else if article.fetchStatus == "partial" {
                    Text("Only part of this article could be fetched.")
                        .font(RDS.ui(12))
                        .foregroundStyle(RDS.rowError)
                        .padding(.top, 3)
                }
                if article.fetchStatus != "failed" {
                    audioRow(article)
                }
                if progress > 0 {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            RoundedRectangle(cornerRadius: 2).fill(RDS.hairline)
                            RoundedRectangle(cornerRadius: 2).fill(RDS.accent)
                                .frame(width: geo.size.width * progress)
                        }
                    }
                    .frame(maxWidth: 320)
                    .frame(height: 4)
                    .padding(.top, 6)
                    .accessibilityLabel("Reading progress")
                    .accessibilityValue("\(Int((progress * 100).rounded())) percent")
                }
            }
        }
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture {
            if let route = article.readerRoute { path.append(route) }
        }
        .overlay(alignment: .bottom) {
            Rectangle().fill(RDS.hairline).frame(height: 1)
        }
    }


    // MARK: Audio status (on demand only: Prepare is the only
    // thing that starts a render, and ready articles never re-render)

    private func audioSummary(for article: Article) -> ArticleTtsSummary? {
        guard let id = article._id else { return article.tts }
        return audioOverrides[id] ?? article.tts
    }

    private func summary(from full: APIClient.ArticleTts) -> ArticleTtsSummary {
        ArticleTtsSummary(
            status: full.status, mock: full.mock,
            durationSeconds: full.durationSeconds,
            positionSeconds: full.positionSeconds,
            error: full.error,
            chunksReady: full.chunksReady ?? full.chunkList?.count,
            chunksTotal: full.chunksTotal)
    }

    @ViewBuilder
    private func audioRow(_ article: Article) -> some View {
        let view = articleAudioView(audioSummary(for: article))
        HStack(spacing: 6) {
            switch view {
            case .prepare:
                EmptyView()
            case .preparing(let label):
                ProgressView().controlSize(.small)
                Text(label).font(RDS.ui(12)).foregroundStyle(RDS.muted)
            case .ready(let label):
                Image(systemName: "waveform")
                    .font(.system(size: 11))
                    .foregroundStyle(RDS.muted)
                Text(label).font(RDS.ui(12)).foregroundStyle(RDS.muted)
            case .failed(_, let error):
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 11))
                    .foregroundStyle(RDS.rowError)
                Text("Audio failed").font(RDS.ui(12)).foregroundStyle(RDS.rowError)
                if let error, !error.isEmpty {
                    Text(error)
                        .font(RDS.ui(12)).foregroundStyle(RDS.rowError)
                        .lineLimit(1)
                }
            }
        }
        .padding(.top, 4)
    }

    private func startAudio(_ article: Article) async {
        guard let id = article._id else { return }
        // Ready audio is final: never ask the server to render again.
        if articleAudioView(audioSummary(for: article)).label.hasPrefix("Audio")
            || audioSummary(for: article)?.status == "ready" { return }
        startingAudio.insert(id)
        defer { startingAudio.remove(id) }
        do {
            let full = try await state.client.startArticleTts(id: id)
            audioOverrides[id] = summary(from: full)
            if full.status == "ready" {
                state.showToast(.success, full.mock ? "Mock audio ready." : "Audio ready.")
            }
        } catch is CancellationError {
            // Leaving the screen is not a failure.
        } catch {
            audioOverrides[id] = ArticleTtsSummary(
                status: "failed", error: "Could not start audio.")
        }
    }

    /// Ids whose audio is rendering; drives one shared poll loop.
    private var preparingAudioKey: String {
        articles.compactMap { article -> String? in
            guard let id = article._id,
                  audioSummary(for: article)?.isPreparing == true else { return nil }
            return id
        }.sorted().joined(separator: ",")
    }

    private func pollPreparingAudio() async {
        while !Task.isCancelled {
            let ids = articles.compactMap { article -> String? in
                guard let id = article._id,
                      audioSummary(for: article)?.isPreparing == true else { return nil }
                return id
            }
            if ids.isEmpty { return }
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if Task.isCancelled { return }
            for id in ids {
                if let full = try? await state.client.articleTts(id: id) {
                    audioOverrides[id] = summary(from: full)
                }
            }
        }
    }

    // MARK: Data

    private func consumePendingArticle() {
        guard let id = state.pendingArticleId else { return }
        state.pendingArticleId = nil
        let route = ReaderArticleRoute(id: id)
        if path.last != route { path.append(route) }
    }

    private func load(_ which: Tab) async {
        // Only the first load replaces the page with "Loading…".
        // A pull to refresh keeps the list (and its refresh
        // control) alive while it reloads: swapping the list out
        // from under the gesture cancelled the request, and the
        // cancellation then landed here as a fake failure.
        if !hasLoaded { loading = true }
        do {
            articles = try await state.client.articles(state: which.apiValue)
            hasLoaded = true
            loadError = ""
            if which == .unread { state.publishQueueSnapshot(articles) }
        } catch is CancellationError {
            // An interrupted load is not a failed queue.
        } catch {
            if !hasLoaded {
                loadError = (error as? APIError)?.readerMessage ?? "Could not load the queue."
            }
            // With a list already on screen the API error reporter
            // toasts the failure and the stale rows stay put.
        }
        loading = false
    }

    private func save(_ rawURL: String) async -> Bool {
        let trimmed = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || saving { return false }
        saving = true
        do {
            let article = try await state.client.createArticle(url: trimmed)
            if article.fetchStatus == "failed" {
                state.showToast(.error, "Saved, but fetching the article failed. Open it to paste the text.")
            } else {
                state.showToast(.success, article.existed == true ? "Already in your queue." : "Saved to read later.")
            }
            if tab != .unread { tab = .unread } else { await load(.unread) }
            saving = false
            return true
        } catch {
            // Toasted by the API error reporter.
        }
        saving = false
        return false
    }

    private func setArchived(_ article: Article, _ archived: Bool) async {
        guard let id = article._id else { return }
        do {
            _ = try await state.client.updateArticle(
                id: id, .init(state: archived ? "archived" : "unread"))
            if tab == .all {
                articles = articles.map { item in
                    var copy = item
                    if copy._id == id { copy.state = archived ? "archived" : "unread" }
                    return copy
                }
            } else {
                articles.removeAll { $0._id == id }
            }
            if tab == .unread { state.publishQueueSnapshot(articles) }
            state.showToast(.success, archived ? "Archived." : "Moved back to unread.")
        } catch {
            // Toasted by the API error reporter.
        }
    }

    private func remove(_ article: Article) async {
        guard let id = article._id else { return }
        do {
            try await state.client.deleteArticle(id: id)
            articles.removeAll { $0._id == id }
            if tab == .unread { state.publishQueueSnapshot(articles) }
            state.showToast(.success, "Deleted.")
        } catch {
            // Toasted by the API error reporter.
        }
    }
}

/// The plus button's sheet: one URL field and Save, replacing
/// the always-visible save box so the queue stays condensed.
private struct SaveURLSheet: View {
    @Environment(\.dismiss) private var dismiss
    var saving: Bool
    var initialURL: String = ""
    var onSave: (String) async -> Void
    @State private var urlText = ""
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                TextField("Paste a URL to save", text: $urlText)
                    .font(RDS.ui(14))
                    .autocorrectionDisabled()
                    .readerNoAutocapitalization()
                    .readerURLKeyboard()
                    .focused($focused)
                    .readerInput()
                    .onSubmit { submit() }
                    .accessibilityLabel("URL to save")
                Spacer()
            }
            .padding(20)
            .background(RDS.background)
            .navigationTitle("Save to read later")
            .readerInlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving\u{2026}" : "Save") { submit() }
                        .disabled(saving || urlText.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .readerSheetDetents()
        .onAppear {
            if urlText.isEmpty, !initialURL.isEmpty {
                urlText = initialURL
            } else if urlText.isEmpty, let clip = ReaderPlatform.pasteboardString(),
               let url = URL(string: clip.trimmingCharacters(in: .whitespacesAndNewlines)),
               url.scheme == "http" || url.scheme == "https" {
                urlText = clip.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            focused = true
        }
    }

    private func submit() {
        let url = urlText
        Task { await onSave(url) }
    }
}
