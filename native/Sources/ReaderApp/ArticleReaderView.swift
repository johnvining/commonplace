import AVFoundation
import CommonplaceKit
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

private func canOpenDeepLink(_ url: URL) -> Bool {
#if os(iOS)
    UIApplication.shared.canOpenURL(url)
    #elseif os(macOS)
    NSWorkspace.shared.urlForApplication(toOpen: url) != nil
#endif
}

/// One saved article, read in place (web /article/:id):
/// distraction-free reader, highlights become notes on the
/// article's Work at once on select, scroll progress is kept,
/// archive when done. Listening is the server-rendered audio
/// (README-TTS.md) with the pinned mini-player and
/// highlight-as-it-reads.
struct ArticleReaderView: View {
    @EnvironmentObject var state: ReaderState
    @EnvironmentObject var playlist: ReaderPlaylistController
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
    @State private var showPileSheet = false
    /// Loose Ends sends (#557/#558): one machine for the whole
    /// article, one for the active highlight (reset per highlight).
    @State private var looseEndsArticle = LooseEndsSendMachine()
    @State private var looseEndsHighlight = LooseEndsSendMachine()

    // Highlight-on-select state (web Article.tsx refs).
    private struct ActiveHighlight {
        var highlight: ArticleHighlight
        var noteId: String?
        var anchor: HighlightAnchor
        var isNew: Bool
    }
    @State private var active: ActiveHighlight?
    @State private var barFetchSeq = 0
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

    /// Created once the article (and its author line) is known;
    /// reset when pasted/refetched text replaces the article.
    @State private var listenPlayer: ArticleListenPlayer?
    @State private var usesPlaylistPlayer = false
    /// Last spoken-word position as a fraction of the body, and
    /// a tick bumped on foreground return so the reader can put
    /// the highlighted passage back on screen (#467).
    @State private var lastWordFraction: CGFloat?
    @State private var foregroundTick = 0

    // Progress (web: throttled 2s, delta >= 0.01, flush on leave).
    @State private var scrollOffset: CGFloat = 0
    @State private var contentHeight: CGFloat = 0
    @State private var viewportHeight: CGFloat = 0
    @State private var lastSentProgress: Double = -1
    @State private var positionSnapshot: ArticlePositionSync.PositionSnapshot?
    @State private var progressDirty = false
    @State private var headerFrame: CGRect = .zero
    @State private var lastSentAt: Date = .distantPast
    @State private var restored = false
    @State private var restoreScheduled = false
    @State private var progressTimer: Task<Void, Never>?
    @State private var suppressReadReportsUntil: Date?
    @State private var wasListening = false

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
                        // Clicking outside the highlight bar is
                        // Done (#614, web): same flush+close as
                        // the Done button. Taps on an existing
                        // mark also land here, but they switch the
                        // bar (openExistingHighlight runs after and
                        // sets the new active). Selection drags are
                        // not taps, so making a highlight is safe.
                        .simultaneousGesture(
                            TapGesture().onEnded {
                                if active != nil { dismissBar() }
                            })
                }
            }
            VStack(spacing: 8) {
                highlightBar
                if let listenPlayer {
                    ListenMiniPlayer(
                        player: listenPlayer,
                        onMark: { markTimestamp() },
                        onPrevious: usesPlaylistPlayer ? { playlist.previous() } : nil,
                        onNext: usesPlaylistPlayer ? { playlist.next() } : nil,
                        canPrevious: playlist.canGoPrevious,
                        canNext: playlist.canGoNext)
                        .padding(.horizontal, RDS.contentMargin)
                }
            }
            .padding(.bottom, 10)
            .frame(maxWidth: .infinity)
            if let article, headerIsScrolledOff {
                floatingBar(article)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
        }
        .background(RDS.background)
        // Ctrl+L Loose Ends capture (#610): with a highlight bar
        // up it sends the selected text; otherwise it sends the
        // article. Hidden shortcut button, same pattern as the
        // bar's Cmd+Z undo; disabled while the take field types.
        .background {
            Button("") { captureLooseEnds() }
                .keyboardShortcut("l", modifiers: .control)
                .disabled(article == nil || takeFocused)
                .frame(width: 0, height: 0)
                .opacity(0)
        }
        // Distraction-free, as the web reader: no app chrome.
        // Hiding the bar disables the edge swipe in SwiftUI, so
        // re-enable the navigation controller's pop gesture.
#if os(iOS)
.toolbar(.hidden, for: .navigationBar)
        #endif
        .background(InteractivePopGestureEnabler())
        .task { await load() }
        // Silent 45s poll (#543/#544, web Article.tsx): publish
        // highlights/metadata made elsewhere only on change.
        // Skips while the highlight bar is up, a write is in
        // flight, the take field has focus, a sheet is open,
        // audio is playing, or the restore scroll has not
        // landed; a changed body defers while scrolled (the
        // Kit merge policy decides).
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let listening = listenPlayer?.isPlaying == true
                    || playlist.currentPlayer?.isPlaying == true
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: scenePhase == .active,
                        isEditing: active != nil || busy || takeFocused
                            || listening || !restored,
                        isPicking: selectedMark != nil || showPileSheet,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentMerge()
            }
        }
        .onChange(of: active?.anchor.text) { _, _ in looseEndsHighlight.reset() }
        .onDisappear {
            flushProgress()
            if usesPlaylistPlayer {
                listenPlayer?.savePositionNow()
            } else {
                listenPlayer?.teardown()
            }
            barIdleTask?.cancel()
            let pendingTake = (active?.noteId, take, savedTake)
            if let noteId = pendingTake.0, pendingTake.1.trimmingCharacters(in: .whitespaces) != pendingTake.2 {
                let value = pendingTake.1.trimmingCharacters(in: .whitespaces)
                let client = state.client
                Task { _ = try? await client.updateNote(id: noteId, NoteUpdate(take: value)) }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                flushProgress()
                listenPlayer?.savePositionNow()
            } else if listenPlayer?.isPlaying == true {
                // Audio may have played on in the background:
                // bring the highlighted passage back on screen
                // at the current playback position (#467).
                foregroundTick += 1
            }
        }
        .sheet(isPresented: $showPileSheet) {
            if let article {
                ReaderAddToPileSheet(article: article)
                    .environmentObject(state)
            }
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

    private func openMark(_ mark: BodyMark) {
        openExistingHighlight(mark)
    }

    private func openActiveNote() {
        guard let active, let noteId = active.noteId,
              let highlightId = active.highlight._id else { return }
        barFetchSeq += 1
        Task {
            await flushTake()
            flushPositionBeforeNavigate()
            selectedMark = NoteSheetItem(
                noteId: noteId, highlightId: highlightId)
        }
    }

    /// Keep the spoken word on screen: when its window rect
    /// leaves the comfortable band, scroll its fraction of the
    /// body back into view.
    private func followWord(_ rect: CGRect, fraction: CGFloat, proxy: ScrollViewProxy) {
        guard viewportHeight > 0 else { return }
        if rect.minY < 90 || rect.maxY > viewportHeight - 170 {
            proxy.scrollTo(
                "article-body",
                anchor: UnitPoint(x: 0.5, y: min(max(fraction, 0), 1)))
        }
    }

    private var headerIsScrolledOff: Bool {
        guard restored, viewportHeight > 0, headerFrame != .zero else { return false }
        let intersecting = headerFrame.maxY > 0 && headerFrame.minY < viewportHeight
        return ArticlePositionSync.headerScrolledOff(
            isIntersecting: intersecting,
            headerTop: Double(headerFrame.minY))
    }

    private func floatingBar(_ article: Article) -> some View {
        let progress = currentProgress()
        return VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(article.title ?? "")
                    .font(RDS.reading(13, weight: .semibold))
                    .foregroundStyle(RDS.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 12)
                Text("\(ArticlePositionSync.progressPercent(progress))% read")
                    .font(RDS.ui(12))
                    .foregroundStyle(RDS.muted)
                    .monospacedDigit()
                Button(article.isArchived ? "Unarchive" : "Archive") {
                    Task { await setArchived(!article.isArchived) }
                }
                .buttonStyle(ReaderButtonStyle())
                .disabled(busy)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(RDS.hairline)
                    Rectangle()
                        .fill(RDS.accent)
                        .frame(width: geo.size.width * min(1, max(0, progress)))
                }
            }
            .frame(height: 2)
            .accessibilityHidden(true)
        }
        .frame(maxWidth: RDS.readerMaxWidth)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .shadow(color: .black.opacity(0.16), radius: 16, y: 4)
        .padding(.horizontal, RDS.contentMargin)
        .padding(.top, 10)
    }

    private func currentProgress() -> Double {
        ReaderProgressRecovery.fraction(
            scrollOffset: Double(scrollOffset),
            contentHeight: Double(contentHeight),
            viewportHeight: Double(viewportHeight))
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
                            .background(GeometryReader { geo in
                                Color.clear.preference(
                                    key: ReaderHeaderFrameKey.self,
                                    value: geo.frame(in: .named("readerScroll")))
                            })
                        if showPaste { pasteBox(article, failed: failed, partial: partial) }
                        if let markdown = article.markdown, !markdown.isEmpty, let builtBody {
                            Group {
                                if let listenPlayer {
                                    ListeningBodyView(
                                        player: listenPlayer,
                                        built: builtBody,
                                        bodyKey: ObjectIdentifier(builtBody.attributed).hashValue,
                                        clearSelectionSignal: clearSelectionSignal,
                                        scrollOffset: scrollOffset,
                                        onSettledSelection: { settle($0) },
                                        onTapNote: { mark in openMark(mark) },
                                        onCurrentWordFrame: { rect, fraction in
                                            lastWordFraction = fraction
                                            followWord(rect, fraction: fraction, proxy: proxy)
                                        },
                                        onJumpToFraction: { fraction in
                                            proxy.scrollTo(
                                                "article-body",
                                                anchor: UnitPoint(x: 0.5, y: min(max(fraction, 0), 1)))
                                        }
                                    )
                                } else {
                                    ArticleBodyView(
                                        built: builtBody,
                                        clearSelectionSignal: clearSelectionSignal,
                                        onSettledSelection: { settle($0) },
                                        onTapNote: { mark in openMark(mark) },
                                        onJumpToFraction: { fraction in
                                            proxy.scrollTo(
                                                "article-body",
                                                anchor: UnitPoint(x: 0.5, y: min(max(fraction, 0), 1)))
                                        }
                                    )
                                }
                            }
                            .id("article-body")
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        endOfArticle(article)
                    }
                    .frame(maxWidth: RDS.readerMaxWidth, alignment: .leading)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 210)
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
                .onChange(of: foregroundTick) { _, _ in
                    // Foreground return during playback (#467):
                    // jump straight to the spoken word, even if
                    // it sits inside followWord's comfort band
                    // math against a stale viewport.
                    guard let fraction = lastWordFraction else { return }
                    proxy.scrollTo(
                        "article-body",
                        anchor: UnitPoint(x: 0.5, y: min(max(fraction, 0), 1)))
                }
                .onPreferenceChange(ReaderScrollKey.self) { metrics in
                    scrollOffset = metrics.offset
                    contentHeight = metrics.height
                    viewportHeight = outer.size.height
                    trackProgress()
                }
                .onPreferenceChange(ReaderHeaderFrameKey.self) { frame in
                    headerFrame = frame
                }
            }
        }
    }

    private func restoreScroll(proxy: ScrollViewProxy) {
        guard !restored, !restoreScheduled else { return }
        guard let article else {
            restored = true
            return
        }
        let pending = state.pendingReaderProgress(for: articleId)
        let serverPosition = article.position
        let serverStamp = serverPosition?.updatedAt ?? article.updatedAt
        let localWins = pending != nil
            && (serverStamp == nil || pending!.savedAt > serverStamp!)
        let baseProgress = ReaderProgressRecovery.restoreProgress(
            serverProgress: serverPosition?.progress ?? article.progress,
            localProgress: pending?.progress,
            localSavedAt: pending?.savedAt,
            articleUpdatedAt: serverStamp)
        let anchorText = localWins ? pending?.anchorText : serverPosition?.anchorText
        let progress = builtBody.map {
            ArticlePositionSync.fraction(
                in: $0.plain, anchorText: anchorText, fallbackProgress: baseProgress)
        } ?? baseProgress
        if localWins {
            // The pending copy is already the local fallback; push
            // it with its original activity stamp.
            state.syncReaderProgressNow()
        }
        lastSentProgress = progress
        // Exact spot on this device (#647): a local offset from
        // the same activity as the server's beats the anchor
        // fraction, and restoring it never re-stamps anything
        // (tracking stays off until the attempts finish).
        let exactScrollY = localWins ? pending?.scrollY : nil
        let hasAnchor = !(anchorText ?? "").isEmpty
        guard exactScrollY != nil || hasAnchor
                || (progress > 0.01 && progress < 0.99) else {
            restored = true
            return
        }

        // Apply only after the text body has had a chance to lay
        // out, and do not enable progress tracking until then:
        // the initial top-of-page metric must not overwrite the
        // saved fraction before the restore scroll lands. Two
        // attempts cover a body that expands after first layout.
        restoreScheduled = true
        let delays: [Double] = [0.08, 0.35]
        for (index, delay) in delays.enumerated() {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                guard !restored else { return }
                if builtBody != nil || (article.markdown ?? "").isEmpty {
                    let target = ReaderProgressRecovery.exactRestoreFraction(
                        scrollY: exactScrollY,
                        localSavedAt: pending?.savedAt,
                        serverStamp: serverStamp,
                        contentHeight: Double(contentHeight),
                        viewportHeight: Double(viewportHeight)) ?? progress
                    proxy.scrollTo("article-body", anchor: UnitPoint(x: 0, y: target))
                }
                if index == delays.count - 1 {
                    restored = true
                    restoreScheduled = false
                }
            }
        }
    }

    /// Capture the visible reading spot now. Later reports
    /// must use this value, never scroll metrics read after the
    /// body has been covered or left the screen.
    private func capturePositionSnapshot() {
        guard restored, selectedMark == nil, let builtBody else { return }
        let progress = currentProgress()
        positionSnapshot = ArticlePositionSync.PositionSnapshot(
            anchorText: ArticlePositionSync.topAnchorText(
                in: builtBody.plain, progress: progress),
            progress: progress,
            capturedAt: Date(),
            scrollY: max(0, Double(-scrollOffset)))
        progressDirty = true
    }

    private func recordSnapshot(markSent: Bool) {
        guard let report = ArticlePositionSync.snapshotToReport(positionSnapshot)
        else { return }
        state.recordReaderProgress(
            articleId: articleId, progress: report.progress,
            anchorText: report.anchorText.isEmpty ? nil : report.anchorText,
            savedAt: report.updatedAt,
            force: markSent,
            scrollY: report.scrollY)
        if markSent {
            lastSentProgress = report.progress
            lastSentAt = Date()
            progressDirty = false
        }
    }

    /// Tappable byline from the Kit link builder (#599).
    private func authorLinksMarkdown(_ records: [PopulatedRef]) -> AttributedString {
        (try? AttributedString(
            markdown: articleAuthorLinksMarkdown(records),
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(records.compactMap(\.name).joined(separator: ", "))
    }

    private func header(_ article: Article) -> some View {
        let authors = article.workAuthors ?? []
        // Author records link to the author page, as on web
        // (#599); the raw byline fallback stays plain text.
        let authorRecords = articleAuthorRecords(article)
        let authorLine: String? = !authors.isEmpty
            ? authors.compactMap(\.name).joined(separator: ", ")
            : article.byline
        let saved = article.savedAt ?? article.createdAt
        let metaRest = [
            article.workOutlet ?? article.siteName,
            article.publishedAt.map { "published \(articleDateString($0))" }
                ?? article.workYear.map { "published \($0)" },
            saved.map { "saved \(articleDateString($0))" },
            article.readingMinutes.map { "\(max(1, Int($0.rounded()))) min read" },
        ].compactMap { $0 }.joined(separator: " \u{00B7} ")
        let meta = [authorLine, metaRest.isEmpty ? nil : metaRest]
            .compactMap { $0 }.joined(separator: " \u{00B7} ")
        let titleSize: CGFloat = 26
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
            if !authorRecords.isEmpty {
                // Each author name is a link to /auth/:id (web
                // Article.tsx): deep link into Commonplace, web
                // fallback, exactly as openInCommonplace does
                // for the Work button.
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    Text(authorLinksMarkdown(authorRecords))
                        .tint(RDS.accent)
                        .environment(\.openURL, OpenURLAction { url in
                            guard url.scheme == "commonplace", let host = url.host else {
                                return .systemAction
                            }
                            openInCommonplace(path: "/\(host)\(url.path)")
                            return .handled
                        })
                    if !metaRest.isEmpty {
                        Text(" \u{00B7} " + metaRest)
                    }
                }
                .font(RDS.ui(12))
                .foregroundStyle(RDS.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
            } else if !meta.isEmpty {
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
                // The row long-press menu's copy/pile actions,
                // on the page too so neither is long-press-only.
                Menu {
                    Button("Copy link", systemImage: "link") {
                        copyLink(article)
                    }
                    Button("Add to pile", systemImage: "tray.full") {
                        showPileSheet = true
                    }
                    .disabled(article.workId == nil)
                    Button(
                        looseEndsArticle.isSent
                            ? "In Loose Ends — undo" : "Send to Loose Ends",
                        systemImage: "tray"
                    ) {
                        toggleLooseEndsArticle(article)
                    }
                    .disabled(looseEndsArticle.isBusy)
                } label: {
                    // ReaderButtonStyle's shape, spelled out:
                    // a Menu label does not take a ButtonStyle.
                    Text("More")
                        .font(RDS.ui(13, weight: .medium))
                        .foregroundStyle(RDS.ink)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 28)
                        .overlay(
                            RoundedRectangle(cornerRadius: 5)
                                .strokeBorder(RDS.hairline, lineWidth: 1))
                }
                .accessibilityLabel("More actions")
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

    /// Header Listen: start listening (rendering on demand if
    /// needed), or toggle playback. Render failure shows here
    /// with the retry, since this is where Listen was pressed.
    @ViewBuilder
    private func listenControls(_ article: Article) -> some View {
        if let markdown = article.markdown, !markdown.isEmpty {
            VStack(alignment: .trailing, spacing: 4) {
                if let listenPlayer {
                    ListenHeaderControl(player: listenPlayer)
                    if case .failed(let message) = listenPlayer.phase {
                        Text(message)
                            .font(RDS.ui(11)).foregroundStyle(RDS.danger)
                            .lineLimit(2)
                    } else if let renderError = listenPlayer.renderError {
                        // Partial failure (#601): header shows
                        // it too; Retry is in the mini-player.
                        Text(renderError)
                            .font(RDS.ui(11)).foregroundStyle(RDS.danger)
                            .lineLimit(2)
                    } else if let error = listenPlayer.lastStatus?.error,
                              listenPlayer.phase == .rendering {
                        Text(error)
                            .font(RDS.ui(11)).foregroundStyle(RDS.danger)
                            .lineLimit(2)
                    }
                }
            }
        }
    }

    func openInCommonplace(path webPath: String) {
        let deep = URL(string: "commonplace://" + webPath.dropFirst())!
        if canOpenDeepLink(deep) {
            openURL(deep)
        } else if let web = state.webURL(path: String(webPath.dropFirst())) {
            openURL(web)
        }
    }

    private func copyLink(_ article: Article) {
        #if os(iOS)
        UIPasteboard.general.string = article.url
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(article.url, forType: .string)
        #endif
        state.showToast(.success, "Copied link.")
    }

    // MARK: Loose Ends (#557/#558, web SendToLooseEndsButton)

    /// One toggle over a Kit send machine: send, or undo a
    /// send this surface made (the item routes to Loose Ends
    /// trash). Failures toast through the client error path
    /// and the machine keeps its clientId for an idempotent retry.
    private func toggleLooseEnds(
        _ machine: Binding<LooseEndsSendMachine>,
        send: @escaping (String) async throws -> LooseEndsSendResult
    ) {
        if machine.wrappedValue.isSent {
            guard let itemId = machine.wrappedValue.beginUndo() else { return }
            Task {
                do {
                    try await state.client.undoLooseEnds(itemId: itemId)
                    machine.wrappedValue.undoSucceeded()
                } catch {
                    machine.wrappedValue.undoFailed()
                }
            }
        } else if let clientId = machine.wrappedValue.beginSend() {
            Task {
                do {
                    let result = try await send(clientId)
                    machine.wrappedValue.sendSucceeded(itemId: result.itemId)
                } catch {
                    machine.wrappedValue.sendFailed()
                }
            }
        }
    }

    /// Ctrl+L (#610): capture the selection when the highlight
    /// bar owns one, else the article — the visible buttons'
    /// behavior, on the keyboard.
    private func captureLooseEnds() {
        guard let article else { return }
        if let active {
            toggleLooseEndsHighlight(article, active: active)
        } else {
            toggleLooseEndsArticle(article)
        }
    }

    private func toggleLooseEndsArticle(_ article: Article) {
        toggleLooseEnds($looseEndsArticle) { clientId in
            try await state.client.sendToLooseEnds(
                kind: "article", title: article.title ?? article.url,
                url: article.url,
                outlet: article.workOutlet ?? article.siteName,
                source: "reader", clientId: clientId)
        }
    }

    private func toggleLooseEndsHighlight(_ article: Article, active: ActiveHighlight) {
        toggleLooseEnds($looseEndsHighlight) { clientId in
            try await state.client.sendToLooseEnds(
                kind: "highlight", title: article.title ?? article.url,
                url: article.url, outlet: article.workOutlet ?? article.siteName,
                text: active.anchor.text, source: "reader", clientId: clientId)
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
                .font(RDS.reading(17))
                .frame(height: 220)
                .scrollContentBackground(.hidden)
                .background(RDS.surface, in: RoundedRectangle(cornerRadius: 4))
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(RDS.hairline, lineWidth: 1))
                .overlay(alignment: .topLeading) {
                    if pasteText.isEmpty {
                        Text("Paste the article text (markdown works)")
                            .font(RDS.reading(17)).foregroundStyle(RDS.faint)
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

    /// One player per article text. Called after every load that
    /// can change the markdown, because the server resets the
    /// render when the text hash changes.
    private func resetListenPlayer(for loaded: Article) {
        if let shared = playlist.currentPlayer,
           playlist.currentArticleId == articleId {
            listenPlayer = shared
            usesPlaylistPlayer = true
            return
        }
        if !usesPlaylistPlayer {
            listenPlayer?.teardown()
        }
        usesPlaylistPlayer = false
        let authors = (loaded.workAuthors ?? []).compactMap(\.name)
        let player = ArticleListenPlayer(
            client: state.client,
            articleId: articleId,
            title: loaded.title ?? loaded.url,
            author: authors.isEmpty ? loaded.byline : authors.joined(separator: ", "))
        listenPlayer = player
        Task {
            await player.load()
            player.prepareForPlayback()
        }
    }

    private func load() async {
        loading = true
        loadError = ""
        do {
            let loaded = try await state.client.article(id: articleId)
            article = loaded
            pasteText = loaded.markdown ?? ""
            pasteTitle = loaded.title ?? ""
            rebuiltWidthToken = -1
            resetListenPlayer(for: loaded)
            loadImages(markdown: loaded.markdown, base: loaded.url)
        } catch is CancellationError {
            // Navigating away mid-load is not a failed article.
        } catch {
            loadError = (error as? APIError)?.readerMessage ?? "Could not load this article."
        }
        loading = false
    }

    /// One silent cycle: merge per the Kit policy, then let
    /// rebuild() repaint marks only when the body source
    /// actually changed (its own equality guard).
    private func silentMerge() async {
        guard let current = article,
              let fresh = try? await state.client.article(id: articleId),
              article?._id == current._id,
              let merged = articleSilentMerge(
                current: current, fresh: fresh, scrolled: scrollOffset > 0)
        else { return }
        article = merged
        rebuild()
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

    /// End of the article (#466): archive without scrolling
    /// back to the header. Same action as the header button —
    /// archiving toasts and returns to the queue; unarchiving
    /// stays on the page.
    private func endOfArticle(_ article: Article) -> some View {
        VStack(spacing: 0) {
            Divider().padding(.vertical, 28)
            if article.isArchived {
                Button("Unarchive", systemImage: "tray.and.arrow.up") {
                    Task { await setArchived(false) }
                }
            } else {
                Button("Archive", systemImage: "archivebox") {
                    Task { await setArchived(true) }
                }
            }
        }
        .font(RDS.ui(13))
        .foregroundStyle(RDS.muted)
        .buttonStyle(ReaderButtonStyle())
        .disabled(busy)
        .frame(maxWidth: .infinity, alignment: .center)
    }

    private func setArchived(_ archived: Bool) async {
        flushPositionBeforeNavigate()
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
                resetListenPlayer(for: updated)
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
            resetListenPlayer(for: updated)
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

    private func sendSnapshot() {
        // Recording is the send: ReaderState persists the
        // captured snapshot first, then pushes it unchanged.
        recordSnapshot(markSent: true)
    }

    private func trackProgress() {
        if !restored { return }
        let progress = currentProgress()
        if listenPlayer?.isPlaying == true {
            wasListening = true
            suppressReadReportsUntil = Date().addingTimeInterval(1)
            positionSnapshot = nil
            progressDirty = false
            lastSentProgress = progress
            return
        }
        if wasListening {
            wasListening = false
            suppressReadReportsUntil = Date().addingTimeInterval(1)
            positionSnapshot = nil
            progressDirty = false
            lastSentProgress = progress
            return
        }
        if let suppressReadReportsUntil, Date() < suppressReadReportsUntil {
            lastSentProgress = progress
            return
        }
        capturePositionSnapshot()
        recordSnapshot(markSent: false)
        guard let snapshotProgress = positionSnapshot?.progress,
              abs(snapshotProgress - lastSentProgress) >= 0.01 else { return }
        let wait = 2 - Date().timeIntervalSince(lastSentAt)
        if wait <= 0 {
            sendSnapshot()
        } else if progressTimer == nil {
            progressTimer = Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                progressTimer = nil
                // Send the last captured snapshot, never a value
                // derived after the timer fires.
                if progressDirty { sendSnapshot() }
            }
        }
    }

    private func flushProgress() {
        if !restored { return }
        if listenPlayer?.isPlaying == true
            || (suppressReadReportsUntil.map { Date() < $0 } ?? false) {
            if progressDirty { sendSnapshot() }
            state.syncReaderProgressNow()
            return
        }
        if positionSnapshot == nil { capturePositionSnapshot() }
        if progressDirty {
            if let progress = positionSnapshot?.progress,
               abs(progress - lastSentProgress) >= 0.01 {
                sendSnapshot()
            } else {
                recordSnapshot(markSent: false)
            }
        }
        state.syncReaderProgressNow()
    }

    private func flushPositionBeforeNavigate() {
        capturePositionSnapshot()
        if progressDirty { sendSnapshot() }
        state.syncReaderProgressNow()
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
        guard let noteId = active?.noteId else { return }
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
        active = nil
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

    @State private var marking = false

    /// Mark this moment (#482): a note (via the highlight path)
    /// spanning the spoken words ±12s around the play position,
    /// its take recording the timestamp. Playback never pauses;
    /// no take bar opens — just the toast.
    private func markTimestamp() {
        guard !marking, let player = listenPlayer, let builtBody,
              !player.words.isEmpty else { return }
        marking = true
        let at = player.currentTime
        let words = player.words
        let plain = builtBody.plain
        let introText = player.lastStatus?.introText
        Task {
            defer { marking = false }
            let anchor = await Task.detached(priority: .userInitiated) { () -> HighlightAnchor? in
                guard let wordRange = listenMarkWordRange(words: words, at: at) else { return nil }
                let mapping = mapTtsWordsToBody(words: words, bodyText: plain, introText: introText)
                guard let bodyRange = listenMarkBodyRange(mapping: mapping, wordRange: wordRange)
                else { return nil }
                return makeSelectionAnchor(fullText: plain, range: bodyRange, overlapsMark: false)
            }.value
            guard let anchor else {
                state.showToast(.error, "No spoken words to mark yet.")
                return
            }
            do {
                let result = try await state.client.createArticleHighlight(
                    id: articleId,
                    .init(
                        text: anchor.text, prefix: anchor.prefix, suffix: anchor.suffix,
                        take: "Marked at \(listenClock(at)) while listening"))
                if let highlight = result.highlight, result.existed != true {
                    if var current = article {
                        let prior = (current.highlights ?? []).filter { $0._id != highlight._id }
                        current.highlights = prior + [highlight]
                        current.highlightCount = (current.highlightCount ?? prior.count) + 1
                        article = current
                        rebuild()
                    }
                    state.showToast(.success, "Marked \(listenClock(at)).")
                } else {
                    state.showToast(.success, "Already marked there.")
                }
            } catch {
                // Toasted by the API error reporter.
            }
        }
    }

    private func createHighlight(_ anchor: HighlightAnchor, retry: Bool = false) async {
        let key = anchorKey(anchor)
        if savingKey == key { return }
        if !retry && failedKey == key { return }
        if let current = active, anchorKey(current.anchor) != key {
            await flushTake()
        }
        savingKey = key
        highlightStatus = "saving"
        failedAnchor = nil
        active = nil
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
            active = ActiveHighlight(
                highlight: highlight, noteId: highlight.noteId,
                anchor: anchor, isNew: true)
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

    /// Open the bottom bar for an existing highlight. Its take
    /// and pills load from the linked note; switching highlights
    /// flushes the outgoing take first and a stale fetch never
    /// clobbers typing.
    private func openExistingHighlight(_ mark: BodyMark) {
        guard let highlight = (article?.highlights ?? [])
            .first(where: { $0._id == mark.highlightId }) else { return }
        if active?.highlight._id == highlight._id { return }
        barFetchSeq += 1
        let sequence = barFetchSeq
        let noteId = highlight.noteId ?? mark.noteId
        Task {
            await flushTake()
            guard sequence == barFetchSeq else { return }
            take = ""
            savedTake = ""
            noteIdeas = []
            notePiles = []
            barTouched = false
            active = ActiveHighlight(
                highlight: highlight,
                noteId: noteId,
                anchor: HighlightAnchor(
                    text: highlight.text, prefix: highlight.prefix,
                    suffix: highlight.suffix),
                isNew: false)
            armBarIdleDismiss()
            guard let noteId else { return }
            let note = try? await state.client.note(id: noteId).first
            guard sequence == barFetchSeq,
                  active?.highlight._id == highlight._id,
                  let note else { return }
            let fetchedTake = note.take ?? ""
            if take.isEmpty { take = fetchedTake }
            savedTake = fetchedTake
            noteIdeas = mergedPills(fetched: note.ideas ?? [], local: noteIdeas)
            notePiles = mergedPills(fetched: note.piles ?? [], local: notePiles)
        }
    }

    private func mergedPills(
        fetched: [PopulatedRef], local: [PopulatedRef]
    ) -> [PopulatedRef] {
        fetched + local.filter { localPill in
            !fetched.contains(where: { $0.id == localPill.id })
        }
    }

    private func deleteActiveHighlight() async {
        guard let current = active, let highlightId = current.highlight._id else { return }
        let action = highlightBarAction(isNew: current.isNew)
        do {
            _ = try await state.client.deleteArticleHighlight(
                id: articleId, highlightId: highlightId,
                deleteNote: action == .undo)
        } catch {
            return // Toasted; bar stays for retry.
        }
        if var updated = article {
            updated.highlights = (updated.highlights ?? []).filter { $0._id != highlightId }
            updated.highlightCount = updated.highlights?.count ?? 0
            article = updated
            rebuild()
        }
        if action == .undo, handledKey == anchorKey(current.anchor) { handledKey = nil }
        active = nil
        take = ""
        savedTake = ""
        noteIdeas = []
        notePiles = []
        barTouched = false
        state.showToast(
            .success,
            action == .undo ? "Highlight undone." : "Highlight removed. Note kept.")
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
        if active?.highlight._id == highlightId {
            active = nil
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
        guard let noteId = active?.noteId else { return }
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
        guard let noteId = active?.noteId else { return }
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
        guard let noteId = active?.noteId else { return }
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
                        .lineLimit(1).fixedSize(horizontal: true, vertical: false)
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
        } else if let active {
            barShell {
                HStack(spacing: 8) {
                    // The buttons beside it refuse to shrink
                    // (fixedSize in ReaderButtonStyle), so without
                    // this the label takes the squeeze and wraps
                    // into vertical fragments (#569).
                    Text("Highlighted")
                        .font(RDS.ui(13, weight: .semibold)).foregroundStyle(RDS.ink)
                        .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                    Button(highlightBarAction(isNew: active.isNew) == .undo ? "Undo" : "Delete") {
                        Task { await deleteActiveHighlight() }
                    }
                    .buttonStyle(ReaderButtonStyle())
                    if active.noteId != nil {
                        Button("Note") { openActiveNote() }
                            .buttonStyle(ReaderButtonStyle())
                    }
                    // A different highlight owns a fresh send
                    // state (web keys the button per highlight).
                    Button(looseEndsHighlight.isSent ? "In Loose Ends — undo" : "Loose Ends") {
                        if let article { toggleLooseEndsHighlight(article, active: active) }
                    }
                    .buttonStyle(ReaderButtonStyle())
                    .disabled(looseEndsHighlight.isBusy || article == nil)
                    .accessibilityLabel(
                        looseEndsHighlight.isSent
                            ? "In Loose Ends — undo" : "Send highlight to Loose Ends")
                    Spacer()
                    Button("Done") { dismissBar() }
                        .buttonStyle(ReaderButtonStyle())
                    if canUndoHighlightWithKeyboard(isNew: active.isNew) {
                        Button("") { Task { await deleteActiveHighlight() } }
                            .keyboardShortcut("z", modifiers: .command)
                            .disabled(takeFocused)
                            .frame(width: 0, height: 0)
                            .opacity(0)
                    }
                    Button("") { dismissBar() }
                        .keyboardShortcut(.cancelAction)
                        .disabled(takeFocused)
                        .frame(width: 0, height: 0)
                        .opacity(0)
                }
                barQuote(active.anchor.text)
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
            .padding(.vertical, 8)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.22), radius: 24, y: 6)
            .padding(.horizontal, RDS.contentMargin)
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

private struct ReaderHeaderFrameKey: PreferenceKey {
    static var defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        value = nextValue()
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
                            if canOpenDeepLink(deep) {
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
#if os(iOS)
.navigationBarTitleDisplayMode(.inline)
            
            #endif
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
#if os(iOS)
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
#else
private struct InteractivePopGestureEnabler: View {
    var body: some View { EmptyView() }
}
#endif

