import CommonplaceKit
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// The read-later queue (web /articles): save a URL, read it
/// here later, archive when done. Tabs are Unread, Archive, All;
/// queue state is the Work's Read Later piles, derived server-side.
struct ArticleListView: View {
    @EnvironmentObject var state: ReaderState
    @EnvironmentObject var playlist: ReaderPlaylistController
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
    @State private var showPlaylist = false
    @State private var confirmingDelete: Article?
    @State private var path: [String] = []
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
                    if tab == .unread && hasLoaded {
                        playlistBanner
                    }
                }
                .frame(maxWidth: RDS.listMaxWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.horizontal, 20)
                content
                    .frame(maxWidth: RDS.listMaxWidth)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
            // Fill the screen even while the first page loads, so
            // the heading stays at the top instead of centering
            // with the short loading state.
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(RDS.background)
#if os(iOS)
.navigationBarTitleDisplayMode(.inline)
            #endif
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
            .sheet(isPresented: $showSaveSheet) {
                SaveURLSheet(saving: saving) { url in
                    if await save(url) { showSaveSheet = false }
                }
            }
            .sheet(isPresented: $showPlaylist) {
                ReaderPlaylistView { id in
                    showPlaylist = false
                    if path.last != id { path.append(id) }
                }
                .environmentObject(state)
                .environmentObject(playlist)
            }
            .safeAreaInset(edge: .bottom) {
                ReaderPlaylistBar { showPlaylist = true }
                    .padding(.horizontal, RDS.contentMargin)
                    .padding(.bottom, 10)
            }
            .navigationDestination(for: String.self) { id in
                ArticleReaderView(articleId: id)
            }
        }
        .task {
            consumePendingArticle()
            await load(tab)
        }
        .onChange(of: state.pendingArticleId) { _, _ in
            consumePendingArticle()
        }
        .onChange(of: playlist.currentArticleId) { oldId, newId in
            // If the just-finished article is on screen, follow the
            // playlist into the next article instead of stranding
            // the reader on silent text.
            guard let oldId, let newId, path.last == oldId else { return }
            path[path.count - 1] = newId
        }
        .onChange(of: audioOverrides) { _, _ in
            if tab == .unread { playlist.updateQueue(playlistArticles) }
        }
        .task(id: preparingAudioKey) {
            await pollPreparingAudio()
        }
        .onChange(of: tab) { _, newTab in
            Task { await load(newTab) }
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

    // MARK: Playlist

    private var playlistArticles: [Article] {
        listenPlaylistArticles(articles, audioOverrides: audioOverrides)
    }

    private var playlistBanner: some View {
        HStack(spacing: 10) {
            Button { showPlaylist = true } label: {
                HStack(spacing: 10) {
                    Image(systemName: "music.note.list")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(RDS.accent)
                        .frame(width: 28)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Listen playlist")
                            .font(RDS.ui(14, weight: .semibold))
                            .foregroundStyle(RDS.ink)
                        Text(playlistBannerSubtitle)
                            .font(RDS.ui(12))
                            .foregroundStyle(RDS.muted)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open listen playlist")

            Button {
                playlist.updateQueue(playlistArticles)
                playlist.playAll(client: state.client)
            } label: {
                Image(systemName: playlist.currentPlayer?.isPlaying == true ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 28))
                    .foregroundStyle(playlistArticles.isEmpty ? RDS.muted : RDS.accent)
            }
            .buttonStyle(.plain)
            .disabled(playlistArticles.isEmpty)
            .accessibilityLabel(playlist.currentPlayer?.isPlaying == true ? "Pause playlist" : "Play playlist")
            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(RDS.muted)
        }
        .padding(.vertical, 9)
        .overlay(alignment: .bottom) {
            Rectangle().fill(RDS.hairline).frame(height: 1)
        }
    }

    private var playlistBannerSubtitle: String {
        if let current = playlist.currentArticle {
            return "Now: \(current.title ?? current.url)"
        }
        if playlistArticles.isEmpty {
            return "Prepare audio on an article to add it here"
        }
        let count = "\(playlistArticles.count) ready article\(playlistArticles.count == 1 ? "" : "s")"
        if let duration = audioDurationLabel(
            seconds: listenPlaylistDurationSeconds(playlistArticles)) {
            return "\(count) · \(duration)"
        }
        return count
    }

    private func playFromPlaylist(_ article: Article) {
        playlist.updateQueue(playlistArticles)
        playlist.play(article: article, in: playlistArticles, client: state.client)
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
            List {
                ForEach(articles) { article in
                    row(article)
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
                                case .preparing:
                                    EmptyView()
                                case .ready:
                                    Button("Play from here", systemImage: "play.fill") {
                                        playFromPlaylist(article)
                                    }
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
            }
            .listStyle(.plain)
            .rdsListContentMargin()
            .scrollContentBackground(.hidden)
            .refreshable { await load(tab) }
        }
    }

    private func row(_ article: Article) -> some View {
        let progress = min(1, max(0, article.progress ?? 0))
        return VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    if let id = article._id { path.append(id) }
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
            if let id = article._id { path.append(id) }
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
            voiceId: full.voiceId, voiceName: full.voiceName,
            voiceAge: full.voiceAge, authorGender: full.authorGender,
            authorAge: full.authorAge, ageBasis: full.ageBasis,
            introText: full.introText,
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
                Button { playFromPlaylist(article) } label: {
                    Image(systemName: playlist.currentArticleId == article._id && playlist.currentPlayer?.isPlaying == true
                          ? "pause.circle.fill" : "play.circle.fill")
                        .font(.system(size: 18))
                        .foregroundStyle(RDS.accent)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Play from here")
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
        if path.last != id { path.append(id) }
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
            if which == .unread {
                state.publishQueueSnapshot(articles)
                playlist.updateQueue(playlistArticles)
            }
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
    var onSave: (String) async -> Void
    @State private var urlText = ""
    @FocusState private var focused: Bool
    
    private var clipboardString: String? {
#if os(iOS)
       UIPasteboard.general.string
#elseif os(macOS)
             NSPasteboard.general.string(forType: .string)
        #endif
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                TextField("Paste a URL to save", text: $urlText)
                    .font(RDS.ui(14))
                    .autocorrectionDisabled()
#if os(iOS)
.textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                #endif
                    .focused($focused)
                    .readerInput()
                    .onSubmit { submit() }
                    .accessibilityLabel("URL to save")
                Spacer()
            }
            .padding(20)
            .background(RDS.background)
            .navigationTitle("Save to read later")
#if os(iOS)
.navigationBarTitleDisplayMode(.inline)
            #endif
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
        .presentationDetents([.medium])
        .onAppear {
            if urlText.isEmpty, let clip = clipboardString,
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
