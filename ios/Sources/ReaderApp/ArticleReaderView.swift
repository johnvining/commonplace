import AVFoundation
import CommonplaceKit
import SwiftUI

/// One saved article, read in place (web /article/:id):
/// distraction-free reader, highlights become notes on the
/// article's Work at once on select, scroll progress is kept,
/// archive when done. Listen is the web's v0: system speech
/// over the plain-text paragraphs, title first.
struct ArticleReaderView: View {
    @EnvironmentObject var state: ReaderState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    let articleId: String

    @State private var article: Article?
    @State private var loading = true
    @State private var loadError = ""
    @State private var builtBody: BuiltArticleBody?
    @State private var loadedImages: [String: UIImage] = [:]
    @State private var columnWidth: CGFloat = 350
    @State private var clearSelectionSignal = 0
    @State private var busy = false
    @State private var pasteText = ""
    @State private var pasteTitle = ""
    @State private var selectedMark: NoteSheetItem?

    // Highlight-on-select state (web Article.tsx refs).
    private struct CreatedHighlight {
        var highlight: ArticleHighlight
        var noteId: String?
        var anchor: HighlightAnchor
    }
    @State private var created: CreatedHighlight?
    @State private var highlightStatus: String = "idle"
    @State private var failedAnchor: HighlightAnchor?
    @State private var take = ""
    @State private var savedTake = ""
    @State private var noteIdeas: [PopulatedRef] = []
    @State private var notePiles: [PopulatedRef] = []
    @State private var barTouched = false
    @State private var barIdleTask: Task<Void, Never>?
    @State private var savingKey: String?
    @State private var handledKey: String?
    @State private var failedKey: String?
    @FocusState private var takeFocused: Bool

    @StateObject private var speech = ReaderSpeech()

    // Progress (web: throttled 2s, delta >= 0.01, flush on leave).
    @State private var scrollOffset: CGFloat = 0
    @State private var contentHeight: CGFloat = 0
    @State private var viewportHeight: CGFloat = 0
    @State private var lastSentProgress: Double = -1
    @State private var lastSentAt: Date = .distantPast
    @State private var restored = false
    @State private var progressTimer: Task<Void, Never>?

    var body: some View {
        ZStack(alignment: .bottom) {
            Group {
                if loading {
                    Text("Loading…")
                        .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if !loadError.isEmpty || article == nil {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(loadError.isEmpty ? "Article not found." : loadError)
                            .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                        HStack(spacing: 8) {
                            Button("Retry") { Task { await load() } }
                                .buttonStyle(ReaderButtonStyle())
                            Button("Back to read later") { dismiss() }
                                .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                                .buttonStyle(.plain)
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                } else if let article {
                    reader(article)
                }
            }
            highlightBar
        }
        .background(RDS.background)
        // Distraction-free, as the web reader: no app chrome.
        // Hiding the bar disables the edge swipe in SwiftUI, so
        // re-enable the navigation controller's pop gesture.
        .toolbar(.hidden, for: .navigationBar)
        .background(InteractivePopGestureEnabler())
        .task { await load() }
        .onDisappear {
            flushProgress()
            speech.stop()
            barIdleTask?.cancel()
            let pendingTake = (created?.noteId, take, savedTake)
            if let noteId = pendingTake.0, pendingTake.1.trimmingCharacters(in: .whitespaces) != pendingTake.2 {
                let value = pendingTake.1.trimmingCharacters(in: .whitespaces)
                let client = state.client
                Task { _ = try? await client.updateNote(id: noteId, NoteUpdate(take: value)) }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { flushProgress() }
        }
        .sheet(item: $selectedMark) { item in
            NoteSheetView(noteId: item.noteId) { deleteNote in
                await removeHighlight(item.highlightId, deleteNote: deleteNote)
            }
            .environmentObject(state)
        }
    }

    private struct NoteSheetItem: Identifiable {
        var noteId: String
        var highlightId: String
        var id: String { noteId }
    }

    private func currentProgress() -> Double {
        let span = contentHeight - viewportHeight
        if span <= 0 { return 0 }
        return min(1, max(0, Double(-scrollOffset / span)))
    }

    // MARK: Reader page

    private func reader(_ article: Article) -> some View {
        let failed = article.fetchStatus == "failed"
        let partial = article.fetchStatus == "partial"
        let showPaste = failed || partial || (article.markdown ?? "").isEmpty
        return ScrollViewReader { proxy in
            GeometryReader { outer in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        header(article)
                        if showPaste { pasteBox(article, failed: failed, partial: partial) }
                        if let markdown = article.markdown, !markdown.isEmpty, let builtBody {
                            ArticleBodyView(
                                built: builtBody,
                                clearSelectionSignal: clearSelectionSignal,
                                onSettledSelection: { settle($0) },
                                onTapNote: { mark in
                                    if let noteId = mark.noteId {
                                        selectedMark = NoteSheetItem(
                                            noteId: noteId, highlightId: mark.highlightId)
                                    }
                                }
                            )
                            .id("article-body")
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .frame(maxWidth: RDS.readerMaxWidth, alignment: .leading)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 120)
                    .background(GeometryReader { geo in
                        Color.clear.preference(
                            key: ReaderScrollKey.self,
                            value: ReaderScrollMetrics(
                                offset: geo.frame(in: .named("readerScroll")).minY,
                                height: geo.size.height))
                    })
                    .onAppear {
                        viewportHeight = outer.size.height
                        rebuild(width: max(120, min(outer.size.width - 40, RDS.readerMaxWidth)))
                        restoreScroll(proxy: proxy)
                    }
                    .onChange(of: outer.size.width) { _, width in
                        rebuild(width: max(120, min(width - 40, RDS.readerMaxWidth)))
                    }
                }
                .coordinateSpace(name: "readerScroll")
                .onPreferenceChange(ReaderScrollKey.self) { metrics in
                    scrollOffset = metrics.offset
                    contentHeight = metrics.height
                    viewportHeight = outer.size.height
                    trackProgress()
                }
            }
        }
    }

    private func restoreScroll(proxy: ScrollViewProxy) {
        guard !restored, let progress = article?.progress else { return }
        restored = true
        lastSentProgress = progress
        if progress > 0.01 && progress < 0.99 {
            // Approximate the web's pixel restore: align that
            // fraction of the body to the top of the viewport.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                proxy.scrollTo("article-body", anchor: UnitPoint(x: 0, y: progress))
            }
        }
    }

    private func header(_ article: Article) -> some View {
        let authors = article.workAuthors ?? []
        let authorLine: String? = !authors.isEmpty
            ? authors.compactMap(\.name).joined(separator: ", ")
            : article.byline
        let saved = article.savedAt ?? article.createdAt
        let meta = [
            authorLine,
            article.workOutlet ?? article.siteName,
            article.publishedAt.map { "published \(articleDateString($0))" }
                ?? article.workYear.map { "published \($0)" },
            saved.map { "saved \(articleDateString($0))" },
            article.readingMinutes.map { "\(max(1, Int($0.rounded()))) min read" },
        ].compactMap { $0 }.joined(separator: " \u{00B7} ")
        let titleSize: CGFloat = columnWidth < 500 ? 24 : 32
        return VStack(alignment: .leading, spacing: 0) {
            Button("Read later") { dismiss() }
                .font(RDS.ui(12))
                .foregroundStyle(RDS.muted)
                .buttonStyle(.plain)
                .padding(.top, 8)
                .accessibilityLabel("Back to read later")
            Text(article.title ?? article.url)
                .font(RDS.reading(titleSize, weight: .semibold))
                .foregroundStyle(RDS.ink)
                .lineSpacing(2)
                .padding(.top, 10)
                .textSelection(.enabled)
            if !meta.isEmpty {
                Text(meta)
                    .font(RDS.ui(12))
                    .foregroundStyle(RDS.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 6)
            }
            HStack(spacing: 8) {
                if article.state == "archived" {
                    Button("Unarchive") { Task { await setArchived(false) } }
                        .buttonStyle(ReaderButtonStyle())
                        .disabled(busy)
                } else {
                    Button("Archive") { Task { await setArchived(true) } }
                        .buttonStyle(ReaderButtonStyle())
                        .disabled(busy)
                }
                if let url = URL(string: article.url) {
                    Button("Original") { openURL(url) }
                        .buttonStyle(ReaderButtonStyle())
                }
                if let workId = article.workId {
                    Button("Work") { openInCommonplace(path: "/work/\(workId)") }
                        .buttonStyle(ReaderButtonStyle())
                }
                Spacer(minLength: 8)
                listenControls(article)
            }
            // One fixed height whether Listen, play/pause, or no
            // audio sits here, so pressing play never shifts the page.
            .frame(height: 40)
            .padding(.top, 12)
            .padding(.bottom, 12)
            .overlay(alignment: .bottom) {
                Rectangle().fill(RDS.hairline).frame(height: 1)
            }
            .padding(.bottom, 16)
        }
    }

    /// Listen v0 controls: a plain Listen button until listening
    /// starts, then a real play/pause button (and stop) as round
    /// transport controls. The engine behind them swaps to the
    /// voice synthesis service later; the controls stay.
    @ViewBuilder
    private func listenControls(_ article: Article) -> some View {
        if let markdown = article.markdown, !markdown.isEmpty {
            if speech.state == .off {
                Button {
                    speech.toggle(title: article.title, markdown: markdown)
                } label: {
                    Label("Listen", systemImage: "play.fill")
                }
                .buttonStyle(ReaderButtonStyle())
                .accessibilityLabel("Listen to this article")
            } else {
                HStack(spacing: 10) {
                    Button {
                        speech.stop()
                    } label: {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(RDS.ink)
                            .frame(width: 32, height: 32)
                            .background(RDS.surface, in: Circle())
                            .overlay(Circle().strokeBorder(RDS.hairline, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop listening")
                    Button {
                        speech.toggle(title: article.title, markdown: markdown)
                    } label: {
                        Image(systemName: speech.state == .playing ? "pause.fill" : "play.fill")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(RDS.background)
                            .frame(width: 40, height: 40)
                            .background(RDS.ink, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(speech.state == .playing ? "Pause" : "Resume")
                }
            }
        }
    }

    func openInCommonplace(path webPath: String) {
        let deep = URL(string: "commonplace://" + webPath.dropFirst())!
        if UIApplication.shared.canOpenURL(deep) {
            openURL(deep)
        } else if let web = state.webURL(path: String(webPath.dropFirst())) {
            openURL(web)
        }
    }

    // MARK: Paste box (failed or partial fetch)

    private func pasteBox(_ article: Article, failed: Bool, partial: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text((failed
                  ? "Fetching this article failed\(article.fetchError.map { ": \($0)" } ?? "")."
                  : partial
                    ? "Only part of this article could be fetched."
                    : "No article text yet.") + " Paste the text below, or refetch.")
                .font(RDS.ui(13)).foregroundStyle(RDS.ink)
            TextField("Title", text: $pasteTitle)
                .font(RDS.ui(14)).readerInput()
            TextEditor(text: $pasteText)
                .font(RDS.reading(16))
                .frame(height: 220)
                .scrollContentBackground(.hidden)
                .background(RDS.surface, in: RoundedRectangle(cornerRadius: 4))
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(RDS.hairline, lineWidth: 1))
                .overlay(alignment: .topLeading) {
                    if pasteText.isEmpty {
                        Text("Paste the article text (markdown works)")
                            .font(RDS.reading(16)).foregroundStyle(RDS.faint)
                            .padding(10)
                            .allowsHitTesting(false)
                    }
                }
            HStack(spacing: 8) {
                Button("Save text") { Task { await savePasted() } }
                    .buttonStyle(ReaderButtonStyle())
                    .disabled(busy || pasteText.trimmingCharacters(in: .whitespaces).isEmpty)
                Button("Refetch") { Task { await refetch() } }
                    .buttonStyle(ReaderButtonStyle())
                    .disabled(busy)
            }
        }
        .padding(14)
        .background(RDS.surface, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(RDS.hairline, lineWidth: 1))
        .padding(.bottom, 20)
    }

    // MARK: Data and body building

    private func load() async {
        loading = true
        loadError = ""
        do {
            let loaded = try await state.client.article(id: articleId)
            article = loaded
            pasteText = loaded.markdown ?? ""
            pasteTitle = loaded.title ?? ""
            rebuiltWidthToken = -1
            loadImages(markdown: loaded.markdown, base: loaded.url)
        } catch is CancellationError {
            // Navigating away mid-load is not a failed article.
        } catch {
            loadError = (error as? APIError)?.readerMessage ?? "Could not load this article."
        }
        loading = false
    }

    @State private var rebuiltWidthToken: CGFloat = -2

    private func rebuild(width: CGFloat? = nil) {
        if let width { columnWidth = width }
        guard let article, let markdown = article.markdown, !markdown.isEmpty else { return }
        let narrow = columnWidth < 640
        let token: CGFloat = narrow ? 1 : 2
        let source = BodySource(
            markdown: markdown,
            highlights: article.highlights ?? [],
            imageKeys: loadedImages.keys.sorted())
        if builtBody != nil, rebuiltWidthToken == token, builtSource == source {
            return
        }
        rebuiltWidthToken = token
        builtSource = source
        builtBody = buildArticleBody(
            markdown: cleanedArticleMarkdown(markdown),
            highlights: article.highlights ?? [], narrow: narrow,
            images: loadedImages, bodyWidth: columnWidth)
    }

    /// Fetch article images for inline rendering. The server
    /// absolutizes image URLs; a stray relative one resolves
    /// against the article URL.
    private func loadImages(markdown: String?, base: String) {
        let urls = markdownImageURLs(cleanedArticleMarkdown(markdown))
        if urls.isEmpty { return }
        let baseURL = URL(string: base)
        Task {
            for raw in urls.prefix(24) {
                let resolved = URL(string: raw, relativeTo: baseURL)?.absoluteURL
                guard let resolved else { continue }
                let key = raw
                if loadedImages[key] != nil || loadedImages[resolved.absoluteString] != nil { continue }
                if let (data, _) = try? await URLSession.shared.data(from: resolved),
                   let image = UIImage(data: data) {
                    loadedImages[key] = image
                    loadedImages[resolved.absoluteString] = image
                    rebuild()
                }
            }
        }
    }

    private struct BodySource: Equatable {
        var markdown: String
        var highlights: [ArticleHighlight]
        var imageKeys: [String] = []
    }
    @State private var builtSource = BodySource(markdown: "", highlights: [])

    private func setArchived(_ archived: Bool) async {
        busy = true
        do {
            _ = try await state.client.updateArticle(
                id: articleId, .init(state: archived ? "archived" : "unread"))
            state.showToast(.success, archived ? "Archived." : "Moved back to unread.")
            if archived {
                dismiss()
            } else {
                article?.state = "unread"
            }
        } catch {
            // Toasted by the API error reporter.
        }
        busy = false
    }

    private func refetch() async {
        busy = true
        do {
            let updated = try await state.client.refetchArticle(id: articleId)
            if (updated.markdown ?? "").isEmpty == false || updated.fetchStatus == "ok" {
                article = updated
                pasteText = updated.markdown ?? ""
                loadImages(markdown: updated.markdown, base: updated.url)
                builtSource = BodySource(markdown: "", highlights: [])
                rebuild()
                state.showToast(.success, "Refetched.")
            } else {
                await load()
            }
        } catch {
            // Toasted by the API error reporter.
        }
        busy = false
    }


    private func savePasted() async {
        if pasteText.trimmingCharacters(in: .whitespaces).isEmpty { return }
        busy = true
        do {
            let title = pasteTitle.trimmingCharacters(in: .whitespaces)
            let updated = try await state.client.updateArticle(
                id: articleId,
                .init(markdown: pasteText, title: title.isEmpty ? nil : title))
            article = updated
            loadImages(markdown: updated.markdown, base: updated.url)
            builtSource = BodySource(markdown: "", highlights: [])
            rebuild()
            state.showToast(.success, "Article text saved.")
        } catch {
            // Toasted by the API error reporter.
        }
        busy = false
    }

    // MARK: Progress

    private func sendProgress(_ progress: Double) {
        lastSentProgress = progress
        lastSentAt = Date()
        let client = state.client
        Task { _ = try? await client.updateArticle(id: articleId, .init(progress: progress)) }
    }

    private func trackProgress() {
        if !restored { return }
        let progress = currentProgress()
        if abs(progress - lastSentProgress) < 0.01 { return }
        let wait = 2 - Date().timeIntervalSince(lastSentAt)
        if wait <= 0 {
            sendProgress(progress)
        } else if progressTimer == nil {
            progressTimer = Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                progressTimer = nil
                let latest = currentProgress()
                if abs(latest - lastSentProgress) >= 0.01 { sendProgress(latest) }
            }
        }
    }

    private func flushProgress() {
        if !restored { return }
        let progress = currentProgress()
        if abs(progress - lastSentProgress) >= 0.01 { sendProgress(progress) }
    }

    // MARK: Highlight on select

    private func settle(_ anchor: HighlightAnchor?) {
        // Typing in the bar collapses the body selection; the
        // text view never reports those, so any anchor reaching
        // here is a body selection.
        let decision = decideSelection(anchor, state: SelectionState(
            savingKey: savingKey,
            handledKey: handledKey,
            failedKey: failedKey,
            existingTexts: (article?.highlights ?? []).map(\.text)))
        if decision == .create, let anchor {
            Task { await createHighlight(anchor) }
        }
    }

    private func flushTake() async {
        guard let noteId = created?.noteId else { return }
        let value = take.trimmingCharacters(in: .whitespaces)
        if value == savedTake { return }
        savedTake = value
        do {
            _ = try await state.client.updateNote(id: noteId, NoteUpdate(take: value))
        } catch {
            // Toasted by the API error reporter.
        }
    }

    private func dismissBar() {
        Task { await flushTake() }
        created = nil
        take = ""
        savedTake = ""
        noteIdeas = []
        notePiles = []
        barTouched = false
        barIdleTask?.cancel()
    }

    private func touchBar() {
        barTouched = true
        barIdleTask?.cancel()
    }

    private func armBarIdleDismiss() {
        barIdleTask?.cancel()
        barIdleTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 15_000_000_000)
            if !Task.isCancelled, !barTouched { dismissBar() }
        }
    }

    private func createHighlight(_ anchor: HighlightAnchor, retry: Bool = false) async {
        let key = anchorKey(anchor)
        if savingKey == key { return }
        if !retry && failedKey == key { return }
        if let current = created, anchorKey(current.anchor) != key {
            await flushTake()
        }
        savingKey = key
        highlightStatus = "saving"
        failedAnchor = nil
        created = nil
        do {
            let result = try await state.client.createArticleHighlight(
                id: articleId,
                .init(text: anchor.text, prefix: anchor.prefix, suffix: anchor.suffix))
            handledKey = key
            failedKey = nil
            highlightStatus = "idle"
            clearSelectionSignal += 1
            guard let highlight = result.highlight, result.existed != true else {
                // Already a highlight: not a new note, no bar.
                savingKey = nil
                return
            }
            if var current = article {
                let prior = (current.highlights ?? []).filter { $0._id != highlight._id }
                current.highlights = prior + [highlight]
                current.highlightCount = (current.highlightCount ?? prior.count) + 1
                article = current
                rebuild()
            }
            take = ""
            savedTake = ""
            noteIdeas = []
            notePiles = []
            barTouched = false
            created = CreatedHighlight(
                highlight: highlight, noteId: highlight.noteId, anchor: anchor)
            armBarIdleDismiss()
        } catch {
            // Toasted by the API error reporter. Keep the
            // selection so Retry can work; never loop-retry.
            failedKey = key
            failedAnchor = anchor
            highlightStatus = "failed"
        }
        if savingKey == key { savingKey = nil }
    }

    private func undoHighlight() async {
        guard let current = created, let highlightId = current.highlight._id else { return }
        do {
            _ = try await state.client.deleteArticleHighlight(
                id: articleId, highlightId: highlightId, deleteNote: true)
        } catch {
            return // Toasted; bar stays for retry.
        }
        if var updated = article {
            updated.highlights = (updated.highlights ?? []).filter { $0._id != highlightId }
            updated.highlightCount = max(0, (updated.highlightCount ?? (updated.highlights?.count ?? 0) + 1) - 1)
            article = updated
            rebuild()
        }
        if handledKey == anchorKey(current.anchor) { handledKey = nil }
        created = nil
        take = ""
        savedTake = ""
        noteIdeas = []
        notePiles = []
        barTouched = false
        state.showToast(.success, "Highlight undone.")
    }

    /// Unhighlight from the note sheet: drop the mark, and the
    /// note too when the reader asks for that.
    private func removeHighlight(_ highlightId: String, deleteNote: Bool) async {
        do {
            _ = try await state.client.deleteArticleHighlight(
                id: articleId, highlightId: highlightId, deleteNote: deleteNote)
        } catch {
            return // Toasted; sheet stays for retry.
        }
        if var updated = article {
            updated.highlights = (updated.highlights ?? []).filter { $0._id != highlightId }
            updated.highlightCount = updated.highlights?.count ?? 0
            article = updated
            rebuild()
        }
        if created?.highlight._id == highlightId {
            created = nil
            take = ""
            savedTake = ""
            noteIdeas = []
            notePiles = []
        }
        selectedMark = nil
        state.showToast(.success, deleteNote ? "Highlight and note removed." : "Highlight removed.")
    }

    // MARK: Highlight bar pill ops (optimistic, web notePillOps)

    private func addNotePill(kind: ReaderPillList.Kind, pill: PopulatedRef) {
        guard let noteId = created?.noteId else { return }
        touchBar()
        let value = kind == .pile ? notePiles : noteIdeas
        if value.contains(where: { $0.id == pill.id }) { return }
        if kind == .pile { notePiles.append(pill) } else { noteIdeas.append(pill) }
        let client = state.client
        Task {
            do {
                _ = kind == .pile
                    ? try await client.addPileToNote(noteId: noteId, pileId: pill.id)
                    : try await client.addIdeaToNote(noteId: noteId, ideaId: pill.id)
            } catch {
                if kind == .pile { notePiles.removeAll { $0.id == pill.id } }
                else { noteIdeas.removeAll { $0.id == pill.id } }
            }
        }
    }

    private func createNotePill(kind: ReaderPillList.Kind, name: String) {
        guard let noteId = created?.noteId else { return }
        touchBar()
        let client = state.client
        Task {
            do {
                let note = kind == .pile
                    ? try await client.createPileForNote(noteId: noteId, name: name)
                    : try await client.createIdeaForNote(noteId: noteId, name: name)
                let list = kind == .pile ? note.piles : note.ideas
                if let found = list?.first(where: {
                    ($0.name ?? "").lowercased() == name.lowercased()
                }) {
                    if kind == .pile {
                        if !notePiles.contains(where: { $0.id == found.id }) { notePiles.append(found) }
                    } else {
                        if !noteIdeas.contains(where: { $0.id == found.id }) { noteIdeas.append(found) }
                    }
                }
            } catch {
                // Toasted by the API error reporter.
            }
        }
    }

    private func removeNotePill(kind: ReaderPillList.Kind, id: String) {
        guard let noteId = created?.noteId else { return }
        touchBar()
        let removed = (kind == .pile ? notePiles : noteIdeas).first { $0.id == id }
        if kind == .pile { notePiles.removeAll { $0.id == id } }
        else { noteIdeas.removeAll { $0.id == id } }
        let client = state.client
        Task {
            do {
                _ = kind == .pile
                    ? try await client.removePileFromNote(noteId: noteId, pileId: id)
                    : try await client.removeIdeaFromNote(noteId: noteId, ideaId: id)
            } catch {
                if let removed {
                    if kind == .pile { notePiles.append(removed) } else { noteIdeas.append(removed) }
                }
            }
        }
    }

    // MARK: The bar (web .article-selection-bar)

    @ViewBuilder
    private var highlightBar: some View {
        if highlightStatus == "saving" {
            barShell {
                Text("Highlighting…").font(RDS.ui(13)).foregroundStyle(RDS.ink)
            }
        } else if highlightStatus == "failed", let failedAnchor {
            barShell {
                HStack(spacing: 8) {
                    Text("Highlight failed.").font(RDS.ui(13)).foregroundStyle(RDS.ink)
                    Button("Retry") { Task { await createHighlight(failedAnchor, retry: true) } }
                        .buttonStyle(ReaderButtonStyle())
                    Button("Dismiss") {
                        highlightStatus = "idle"
                        self.failedAnchor = nil
                        failedKey = nil
                    }
                    .buttonStyle(ReaderButtonStyle())
                }
                barQuote(failedAnchor.text)
            }
        } else if let created {
            barShell {
                HStack(spacing: 8) {
                    Text("Highlighted")
                        .font(RDS.ui(13, weight: .semibold)).foregroundStyle(RDS.ink)
                    Button("Undo") { Task { await undoHighlight() } }
                        .buttonStyle(ReaderButtonStyle())
                    if let noteId = created.noteId {
                        Button("Open in Commonplace") {
                            openInCommonplace(path: "/note/\(noteId)")
                        }
                        .buttonStyle(ReaderButtonStyle())
                    }
                    Spacer()
                    Button("Done") { dismissBar() }
                        .buttonStyle(ReaderButtonStyle())
                }
                barQuote(created.anchor.text)
                TextField("Add a take…", text: $take)
                    .font(RDS.ui(13))
                    .focused($takeFocused)
                    .readerInput()
                    .accessibilityLabel("Take")
                    .onChange(of: take) { _, _ in touchBar() }
                    .onChange(of: takeFocused) { _, focused in
                        if !focused { Task { await flushTake() } }
                    }
                    .onSubmit {
                        Task { await flushTake() }
                        dismissBar()
                    }
                pillRow("Ideas", kind: .idea)
                pillRow("Piles", kind: .pile)
            }
        }
    }

    private func barQuote(_ text: String) -> some View {
        Text(text.count > 90 ? String(text.prefix(90)) + "…" : text)
            .font(RDS.reading(14).italic())
            .foregroundStyle(RDS.muted)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func pillRow(_ label: String, kind: ReaderPillList.Kind) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label.uppercased())
                .font(RDS.ui(12)).tracking(12 * 0.04)
                .foregroundStyle(RDS.muted)
                .frame(width: 44, alignment: .leading)
                .padding(.top, 9)
            ReaderPillList(
                kind: kind,
                value: kind == .idea ? noteIdeas : notePiles,
                suggestions: { query in
                    let client = state.client
                    let found: [PopulatedRef]
                    do {
                        if kind == .idea {
                            found = try await client.autocompleteIdeas(query)
                                .map { PopulatedRef(id: $0._id ?? "", name: $0.name) }
                        } else {
                            found = try await client.autocompletePiles(query)
                                .map { PopulatedRef(id: $0._id ?? "", name: $0.name) }
                        }
                    } catch { return [] }
                    return found.filter { !$0.id.isEmpty }
                },
                onAddExisting: { addNotePill(kind: kind, pill: $0) },
                onCreateNew: { createNotePill(kind: kind, name: $0) },
                onRemove: { removeNotePill(kind: kind, id: $0) },
                onInteract: { touchBar() }
            )
        }
    }

    private func barShell<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) { content() }
            .frame(maxWidth: 680, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.22), radius: 24, y: 6)
            .padding(.horizontal, 12)
            .padding(.bottom, 16)
            .frame(maxWidth: .infinity)
    }
}

private struct ReaderScrollMetrics: Equatable {
    var offset: CGFloat = 0
    var height: CGFloat = 0
}

private struct ReaderScrollKey: PreferenceKey {
    static var defaultValue = ReaderScrollMetrics()
    static func reduce(value: inout ReaderScrollMetrics, nextValue: () -> ReaderScrollMetrics) {
        value = nextValue()
    }
}

/// Listen v0 (web speechSynthesis): title first, then the
/// plain-text paragraphs, through the system voice.
@MainActor
final class ReaderSpeech: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    enum PlayState { case off, playing, paused }
    @Published var state: PlayState = .off
    private let synthesizer = AVSpeechSynthesizer()
    private var remaining = 0

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func toggle(title: String?, markdown: String) {
        switch state {
        case .playing:
            synthesizer.pauseSpeaking(at: .word)
            state = .paused
        case .paused:
            synthesizer.continueSpeaking()
            state = .playing
        case .off:
            let paragraphs = markdownToPlainText(cleanedArticleMarkdown(markdown)).paragraphs
            let lines = (title.map { [$0] } ?? []) + paragraphs
            if lines.isEmpty { return }
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
            try? AVAudioSession.sharedInstance().setActive(true)
            synthesizer.stopSpeaking(at: .immediate)
            remaining = lines.count
            for line in lines {
                let utterance = AVSpeechUtterance(string: line)
                utterance.rate = AVSpeechUtteranceDefaultSpeechRate
                synthesizer.speak(utterance)
            }
            state = .playing
        }
    }

    func stop() {
        synthesizer.stopSpeaking(at: .immediate)
        remaining = 0
        state = .off
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer,
                                       didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in
            remaining -= 1
            if remaining <= 0 { state = .off }
        }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer,
                                       didPause utterance: AVSpeechUtterance) {
        Task { @MainActor in if state == .playing { state = .paused } }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer,
                                       didContinue utterance: AVSpeechUtterance) {
        Task { @MainActor in if state == .paused { state = .playing } }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer,
                                       didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in
            remaining -= 1
            if remaining <= 0 { state = .off }
        }
    }
}

/// The highlight's note (web /note/:id, the part the reader
/// needs): the quoted text, the take, ideas and piles, all
/// editable; the full note page stays one tap away in the
/// main app.
struct NoteSheetView: View {
    @EnvironmentObject var state: ReaderState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let noteId: String
    /// True asks for the note to go too; false keeps the note.
    var onRemoveHighlight: ((Bool) async -> Void)? = nil

    @State private var note: Note?
    @State private var takeDraft = ""
    @State private var error: String?
    @State private var saving = false
    @State private var confirmingUnhighlight = false
    @State private var removing = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let error {
                        Text(error).font(RDS.ui(13)).foregroundStyle(RDS.danger)
                    }
                    if let note {
                        if let text = note.text, !text.isEmpty {
                            Text(text)
                                .font(RDS.reading(17))
                                .foregroundStyle(RDS.ink)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            Text("TAKE").font(RDS.ui(11, weight: .semibold))
                                .tracking(11 * 0.06).foregroundStyle(RDS.faint)
                            TextField("Add a take…", text: $takeDraft, axis: .vertical)
                                .font(RDS.reading(15).italic())
                                .readerInput()
                        }
                        sheetPillRow("Ideas", kind: .idea, note: note)
                        sheetPillRow("Piles", kind: .pile, note: note)
                        Button("Open full note in Commonplace") {
                            let deep = URL(string: "commonplace://note/\(noteId)")!
                            if UIApplication.shared.canOpenURL(deep) {
                                openURL(deep)
                            } else if let web = state.webURL(path: "note/\(noteId)") {
                                openURL(web)
                            }
                        }
                        .buttonStyle(ReaderButtonStyle())
                        if onRemoveHighlight != nil {
                            Button(removing ? "Removing\u{2026}" : "Remove highlight", role: .destructive) {
                                confirmingUnhighlight = true
                            }
                            .buttonStyle(ReaderButtonStyle())
                            .disabled(removing)
                        }
                    } else if error == nil {
                        Text("Loading…").font(RDS.ui(13)).foregroundStyle(RDS.muted)
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(RDS.background)
            .navigationTitle("Highlight note")
            .navigationBarTitleDisplayMode(.inline)
            .confirmationDialog("Remove this highlight?", isPresented: $confirmingUnhighlight) {
                Button("Remove highlight only") {
                    removing = true
                    Task { await onRemoveHighlight?(false); removing = false }
                }
                Button("Remove highlight and delete note", role: .destructive) {
                    removing = true
                    Task { await onRemoveHighlight?(true); removing = false }
                }
            } message: {
                Text("Removing only the highlight keeps the note itself in Commonplace.")
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save take") { Task { await saveTake() } }
                        .disabled(saving || note == nil)
                }
            }
        }
        .task {
            do {
                let notes = try await state.client.note(id: noteId)
                note = notes.first
                takeDraft = notes.first?.take ?? ""
                if notes.isEmpty { error = "Note not found." }
            } catch {
                self.error = "Load failed: \(describeReaderError(error))"
            }
        }
    }

    private func sheetPillRow(_ label: String, kind: ReaderPillList.Kind, note: Note) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label.uppercased())
                .font(RDS.ui(12)).tracking(12 * 0.04)
                .foregroundStyle(RDS.muted)
                .frame(width: 44, alignment: .leading)
                .padding(.top, 9)
            ReaderPillList(
                kind: kind,
                value: (kind == .idea ? note.ideas : note.piles) ?? [],
                suggestions: { query in
                    let client = state.client
                    do {
                        if kind == .idea {
                            return try await client.autocompleteIdeas(query)
                                .map { PopulatedRef(id: $0._id ?? "", name: $0.name) }
                                .filter { !$0.id.isEmpty }
                        }
                        return try await client.autocompletePiles(query)
                            .map { PopulatedRef(id: $0._id ?? "", name: $0.name) }
                            .filter { !$0.id.isEmpty }
                    } catch { return [] }
                },
                onAddExisting: { pill in runPill(kind: kind) {
                    kind == .idea
                        ? try await state.client.addIdeaToNote(noteId: noteId, ideaId: pill.id)
                        : try await state.client.addPileToNote(noteId: noteId, pileId: pill.id)
                } },
                onCreateNew: { name in runPill(kind: kind) {
                    kind == .idea
                        ? try await state.client.createIdeaForNote(noteId: noteId, name: name)
                        : try await state.client.createPileForNote(noteId: noteId, name: name)
                } },
                onRemove: { id in runPill(kind: kind) {
                    kind == .idea
                        ? try await state.client.removeIdeaFromNote(noteId: noteId, ideaId: id)
                        : try await state.client.removePileFromNote(noteId: noteId, pileId: id)
                } }
            )
        }
    }

    private func runPill(kind: ReaderPillList.Kind, _ op: @escaping () async throws -> Note) {
        Task {
            do { note = try await op() } catch { /* toasted */ }
        }
    }

    private func saveTake() async {
        saving = true
        do {
            note = try await state.client.updateNote(
                id: noteId, NoteUpdate(take: takeDraft.trimmingCharacters(in: .whitespaces)))
            state.showToast(.success, "Take saved.")
            dismiss()
        } catch {
            // Toasted by the API error reporter.
        }
        saving = false
    }
}

/// Re-enables the interactive edge-swipe pop while the
/// navigation bar is hidden (SwiftUI turns it off with the bar).
/// The delegate only lets the gesture begin when there is a
/// page to pop to, so it cannot stick at the root.
private struct InteractivePopGestureEnabler: UIViewControllerRepresentable {
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        weak var navigationController: UINavigationController?
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            (navigationController?.viewControllers.count ?? 0) > 1
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIViewController(context: Context) -> UIViewController {
        UIViewController()
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {
        DispatchQueue.main.async {
            guard let navigationController = uiViewController.navigationController,
                  let gesture = navigationController.interactivePopGestureRecognizer
            else { return }
            context.coordinator.navigationController = navigationController
            gesture.delegate = context.coordinator
            gesture.isEnabled = true
        }
    }

    static func dismantleUIViewController(_ uiViewController: UIViewController,
                                          coordinator: Coordinator) {
        coordinator.navigationController?.interactivePopGestureRecognizer?.delegate = nil
    }
}
