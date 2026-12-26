import AVFoundation
import CommonplaceKit
import MediaPlayer
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Listening player for a saved article (read-later TTS).
///
/// Progressive playback: the server renders audio in chunks (small
/// first chunk), each playable as soon as it lands. This player
/// queues chunk items in an AVQueuePlayer as status polls report
/// them ready, so listening starts seconds after Listen while the
/// rest renders behind playback. Legacy ready renders (no chunk
/// list) play as one full-audio item. Global time is the current
/// chunk's startSeconds plus the item time; seek rebuilds the queue
/// from the target chunk.
///
/// The iOS tree has no Read Later article screen yet (ReadView is the
/// work-notes page), so this is the self-contained start-playing
/// path: drop `ArticleListenView` into the future article reader,
/// constructed with the shared APIClient, the article id, and a
/// title.
///
/// Auth: the audio endpoints require the session `jwt` cookie. A
/// bare AVPlayerItem sends no cookies, so assets are built with
/// AVURLAssetHTTPCookiesKey carrying the shared cookie storage's
/// cookies for the audio URL — no public/unauthenticated URL. The
/// server supports HTTP Range, which AVPlayer requires.
///
/// Background playback needs the `audio` UIBackgroundModes entry
/// (added to Commonplace-Info.plist) plus the .playback audio
/// session category set in `play()`.
///
/// The same source compiles into the Commonplace apps and the
/// separate Read Later app (Reader target): one playback source
/// of truth for the mini-player, lock screen, and word sync.
@MainActor
final class ArticleListenPlayer: ObservableObject {
    enum Phase: Equatable {
        case idle
        case rendering
        case ready
        case failed(String)
    }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var isPlaying = false
    /// Playback caught up to the render frontier; auto-resumes when
    /// the next chunk lands.
    @Published private(set) var isWaiting = false
    @Published private(set) var currentTime: Double = 0
    @Published private(set) var duration: Double = 0
    @Published private(set) var rate: Float = 1
    /// Network stall: wants to play but is waiting on data.
    @Published private(set) var isBuffering = false
    @Published private(set) var playbackError: String?
    /// Partial render failure (#601): the render failed after
    /// some chunks were ready. Playback continues on those;
    /// this error rides alongside for the error+Retry UI.
    @Published private(set) var renderError: String?
    @Published private(set) var mock = false
    /// Last status payload (mode, chunks, error detail for the UI).
    @Published private(set) var lastStatus: APIClient.ArticleTts?
    /// Word timings for highlight-as-it-reads in the future reader.
    /// While rendering these cover only the chunks ready so far.
    @Published private(set) var words: [APIClient.ArticleTtsWord] = []
    @Published private(set) var currentWordIndex: Int?

    /// Playlist hooks, set by Reader's playlist controller. The
    /// finish hook fires once when a ready render plays to its end.
    var onFinished: (() -> Void)?
    var onNextTrack: (() -> Void)? {
        didSet { updateRemoteTrackCommands() }
    }
    var onPreviousTrack: (() -> Void)? {
        didSet { updateRemoteTrackCommands() }
    }
    var queuePosition: (index: Int, count: Int)? {
        didSet { updateNowPlaying() }
    }

    var nowPlayingArticleId: String { articleId }
    var nowPlayingTitle: String { title }

    static let speeds: [Float] = [0.75, 1, 1.25, 1.5, 1.75, 2]
    private static let speedDefaultsKey = "article-tts-speed"

    /// A player exists with playable audio (show the mini-player).
    var isLoaded: Bool { player != nil && phase == .ready }
    var isRendering: Bool { status == "queued" || status == "rendering" }

    private let client: APIClient
    private let articleId: String
    private let title: String
    private let author: String?
    private var player: AVQueuePlayer?
    private var timeObserver: Any?
    private var observations: [NSKeyValueObservation] = []
    private var notificationTokens: [NSObjectProtocol] = []
    private var pollTask: Task<Void, Never>?
    private var wasInterrupted = false
    private var tornDown = false
    #if os(iOS)
    private var remoteTargets: [(MPRemoteCommand, Any)] = []
    #endif
    private var chunks: [APIClient.ArticleTtsChunk] = []
    /// Chunks handed to the current queue generation, whether
    /// still queued or already played (#472). Reset only when the
    /// queue is rebuilt (seek / failed-item rebuild), never when
    /// a chunk finishes — otherwise the next status poll would
    /// re-append the finished chunk at the end of the queue.
    private var queuedOrPlayedIndices: Set<Int> = []
    /// First chunk index of the current queue generation; polls
    /// never append chunks before it (seek-forward guard).
    private var queueStartIndex = 0
    private var itemChunks: [AVPlayerItem: APIClient.ArticleTtsChunk] = [:]
    private var legacyReady = false
    private var status = "none"
    private var resumePosition: Double = 0
    private var wantPlayAt: Double?
    private var alignmentForChunksReady = -1
    private var lastPositionSave = Date.distantPast
    /// Stamp of the last listening activity this player reported
    /// or adopted. A canonical position newer than this is where
    /// the next play press starts.
    private var lastListenActivityAt: Date?
    private var remoteCommandsInstalled = false
    private var didNotifyFinished = false
    private static weak var activePlayer: ArticleListenPlayer?

    init(client: APIClient, articleId: String, title: String, author: String? = nil) {
        self.client = client
        self.articleId = articleId
        self.title = title
        self.author = author
        let saved = Float(UserDefaults.standard.double(forKey: Self.speedDefaultsKey))
        if Self.speeds.contains(saved) { rate = saved }
    }

    deinit {
        pollTask?.cancel()
        if let timeObserver, let player {
            player.removeTimeObserver(timeObserver)
        }
    }

    /// Playable frontier in global seconds (seek clamp).
    var renderedSeconds: Double {
        guard let last = chunks.last else {
            return legacyReady ? duration : 0
        }
        return last.startSeconds + last.durationSeconds
    }

    /// Fetch status without starting a render (call on appear). If
    /// audio is already cached (fully or partially), the player is
    /// ready to resume; a render in flight keeps polling.
    func load() async {
        guard phase == .idle else { return }
        do {
            let status = try await client.articleTts(id: articleId)
            apply(status)
            if let position = try? await client.articlePosition(id: articleId) {
                lastListenActivityAt = position.updatedAt
                if let seconds = position.positionSeconds, seconds > 0 {
                    resumePosition = seconds
                }
            }
            if status.status == "ready" || !chunks.isEmpty {
                phase = .ready
                await refreshAlignment(status)
            }
            if status.status == "queued" || status.status == "rendering" {
                if chunks.isEmpty { phase = .rendering }
                poll()
            } else if status.status == "failed", chunks.isEmpty {
                phase = .failed(status.error ?? "Render failed.")
            }
        } catch is CancellationError {
            // Leaving the screen mid-load is not a failure.
        } catch {
            phase = .failed("Could not load listening status.")
        }
    }

    /// The Listen button: start (or resume) playback, rendering first
    /// if there is no cached audio yet. Playback begins as soon as
    /// the first chunk lands.
    func listen() async {
        if isPlaying || isWaiting {
            togglePlayPause()
            return
        }
        if let fresh = await freshStartSeconds() {
            resumePosition = fresh
            currentTime = fresh
        }
        switch ListenQueuePlan.readyPlaybackAction(
            isReady: phase == .ready, hasPlayer: player != nil) {
        case .togglePreparedPlayer:
            let start = playbackStartSeconds(currentTime > 0 ? currentTime : resumePosition)
            if abs(start - currentTime) > 0.5 {
                seek(to: start, report: false)
            }
            play()
            return
        case .preparePlayer:
            // Playlist entries load status/alignment without
            // building an AVQueuePlayer. Ready audio must play
            // from that queue, not request another render (#512).
            prepareForPlayback()
            if player != nil {
                play()
                return
            }
        case .startRender:
            break
        }
        if status == "queued" || status == "rendering" {
            wantPlayAt = min(playbackStartSeconds(resumePosition), renderedSeconds)
            if renderedSeconds > (wantPlayAt ?? 0) {
                let at = wantPlayAt ?? 0
                wantPlayAt = nil
                seek(to: at, report: false)
                play()
            } else {
                isWaiting = true
                poll()
            }
            return
        }
        phase = .rendering
        wantPlayAt = playbackStartSeconds(resumePosition)
        isWaiting = true
        do {
            let status = try await client.startArticleTts(id: articleId)
            apply(status)
            if status.status == "failed", chunks.isEmpty {
                phase = .failed(status.error ?? "Render failed.")
                isWaiting = false
                wantPlayAt = nil
            } else {
                if !chunks.isEmpty || status.status == "ready" {
                    phase = .ready
                }
                poll()
                maybeStartWantedPlayback()
            }
        } catch {
            phase = .failed("Could not start the render.")
            isWaiting = false
            wantPlayAt = nil
        }
    }

    func togglePlayPause() {
        if isWaiting {
            wantPlayAt = nil
            isWaiting = false
            return
        }
        guard player != nil else {
            Task { await listen() }
            return
        }
        if isPlaying {
            pause()
        } else {
            resumePlayback()
        }
    }

    /// Start after adopting any canonical position stamped newer
    /// than this player's last listening activity. Used by play
    /// controls and remote commands; never called mid-playback.
    func resumePlayback() {
        guard !isPlaying else { return }
        Task { @MainActor in
            if phase == .ready {
                if let fresh = await freshStartSeconds() {
                    resumePosition = fresh
                    if abs(fresh - currentTime) > 0.5 {
                        seek(to: fresh, report: false)
                    }
                }
                let start = playbackStartSeconds(currentTime > 0 ? currentTime : resumePosition)
                if abs(start - currentTime) > 0.5 {
                    seek(to: start, report: false)
                }
                play()
            } else {
                await listen()
            }
        }
    }

    private func freshStartSeconds() async -> Double? {
        guard let position = try? await client.articlePosition(id: articleId),
              let seconds = position.positionSeconds else { return nil }
        if let lastListenActivityAt, position.updatedAt <= lastListenActivityAt {
            return nil
        }
        lastListenActivityAt = position.updatedAt
        if duration > 0, seconds >= duration - 5 { return 0 }
        return seconds
    }

    private func playbackStartSeconds(_ candidate: Double) -> Double {
        guard candidate > 5 else { return 0 }
        if duration > 0, candidate >= duration - 5 { return 0 }
        return candidate
    }

    func pause() {
        guard let player else { return }
        player.pause()
        isPlaying = false
        isBuffering = false
        savePosition()
        updateNowPlaying()
    }

    /// Build the queue paused at the resume point, so a ready
    /// article shows its mini-player before the first play press.
    func prepareForPlayback() {
        guard phase == .ready, player == nil else { return }
        if legacyReady {
            enqueueLegacyFullAudio()
            if resumePosition > 5, duration == 0 || resumePosition < duration - 5 {
                player?.seek(to: CMTime(seconds: resumePosition, preferredTimescale: 600))
                currentTime = resumePosition
                currentWordIndex = wordIndex(at: resumePosition)
            }
        } else if !chunks.isEmpty {
            seek(to: min(
                playbackStartSeconds(resumePosition),
                max(0, renderedSeconds - 0.05)), report: false)
        }
        updateNowPlaying()
    }

    /// Save the resume point right now (pause, background, leave).
    func savePositionNow() {
        if phase == .ready { savePosition() }
    }

    /// Leaving the reader for good: pause, save, release every
    /// observer and remote-command target, and clear Now Playing.
    /// Backgrounding the app does not call this.
    func teardown() {
        if tornDown { return }
        tornDown = true
        pollTask?.cancel()
        if isPlaying || currentTime > 0 { savePosition() }
        player?.pause()
        if Self.activePlayer === self { Self.activePlayer = nil }
        isPlaying = false
        if let timeObserver, let player {
            player.removeTimeObserver(timeObserver)
        }
        timeObserver = nil
        observations.removeAll()
        for token in notificationTokens {
            NotificationCenter.default.removeObserver(token)
        }
        notificationTokens.removeAll()
        #if os(iOS)
        for (command, target) in remoteTargets {
            command.removeTarget(target)
        }
        remoteTargets.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        #endif
        player = nil
    }

    /// Seek in global article seconds, within the rendered portion.
    func seek(to seconds: Double, report: Bool = true) {
        let target = min(max(0, seconds), max(0, renderedSeconds - 0.05))
        currentTime = target
        currentWordIndex = wordIndex(at: target)
        if report, phase == .ready { savePosition(target) }
        guard !chunks.isEmpty else {
            player?.seek(to: CMTime(seconds: target, preferredTimescale: 600))
            updateNowPlaying()
            return
        }
        let chunk = chunks.first {
            target >= $0.startSeconds
                && target < $0.startSeconds + $0.durationSeconds
        } ?? chunks[chunks.count - 1]
        // Rebuild the queue from the target chunk onward; later
        // chunks re-queue behind it, unrendered ones append as they
        // land via poll/apply.
        let wasPlaying = isPlaying
        let queue = ensurePlayer()
        queue.pause()
        queue.removeAllItems()
        queuedOrPlayedIndices = []
        queueStartIndex = chunk.index
        itemChunks = [:]
        for later in chunks where later.index >= chunk.index {
            enqueue(later)
        }
        queue.seek(
            to: CMTime(
                seconds: target - chunk.startSeconds,
                preferredTimescale: 600))
        if wasPlaying {
            play()
        }
        updateNowPlaying()
    }

    func skip(by delta: Double) {
        seek(to: currentTime + delta)
    }

    func setRate(_ newRate: Float) {
        rate = newRate
        UserDefaults.standard.set(Double(newRate), forKey: Self.speedDefaultsKey)
        if isPlaying {
            player?.rate = newRate
        }
        updateNowPlaying()
    }

    // MARK: - Internals

    private func apply(_ status: APIClient.ArticleTts) {
        lastStatus = status
        self.status = status.status
        mock = status.mock
        if let seconds = status.durationSeconds ?? status.estDurationSeconds,
           seconds > 0 {
            duration = seconds
        }
        resumePosition = status.positionSeconds
        legacyReady = status.status == "ready"
            && (status.chunkList ?? []).isEmpty
        let newChunks = (status.chunkList ?? []).sorted { $0.index < $1.index }
        if !newChunks.isEmpty {
            chunks = newChunks
            // Append newly rendered chunks to a live queue. The
            // plan never re-appends a chunk this generation already
            // handed off (queued or played) and never appends
            // chunks before the generation start (#472).
            if player != nil {
                let byIndex = Dictionary(
                    uniqueKeysWithValues: chunks.map { ($0.index, $0) })
                for index in ListenQueuePlan.chunksToAppend(
                    readyIndices: chunks.map(\.index),
                    queuedOrPlayed: queuedOrPlayedIndices,
                    queueStartIndex: queueStartIndex)
                {
                    if let chunk = byIndex[index] { enqueue(chunk) }
                }
            }
        }
        // Partial failure (#601): failed-with-chunks keeps its
        // error visible beside the ready state; anything else
        // clears it. Failed-with-none is the .failed phase's job.
        renderError = ListenQueuePlan.partialRenderError(
            status: status.status, error: status.error, hasChunks: !chunks.isEmpty)
    }

    /// Mark this moment (#608): a highlight (becomes a note)
    /// spanning the words spoken ±12s around the play position,
    /// take stamped with the clock. Playback never pauses.
    /// Returns the toast text (success or failure) for the view.
    func markThisMoment() async -> (message: String, isError: Bool) {
        let at = currentTime
        guard let wordRange = listenMarkWordRange(words: words, at: at) else {
            return ("No spoken words to mark yet.", true)
        }
        do {
            let article = try await client.article(id: articleId)
            let plain = markdownToPlainText(article.markdown).text
            let mapping = mapTtsWordsToBody(
                words: words, bodyText: plain, introText: lastStatus?.introText)
            guard let bodyRange = listenMarkBodyRange(mapping: mapping, wordRange: wordRange),
                  let anchor = makeSelectionAnchor(
                    fullText: plain, range: bodyRange, overlapsMark: false)
            else { return ("No spoken words to mark yet.", true) }
            let result = try await client.createArticleHighlight(
                id: articleId,
                .init(text: anchor.text, prefix: anchor.prefix, suffix: anchor.suffix,
                      take: "Marked at \(Self.clock(at)) while listening"))
            return result.existed == true
                ? ("Already marked there.", false)
                : ("Marked \(Self.clock(at)).", false)
        } catch {
            return ("Could not mark this moment.", true)
        }
    }

    /// M:SS (H:MM:SS past an hour), the shared listen clock.
    static func clock(_ seconds: Double) -> String {
        let total = max(0, Int(seconds))
        if total >= 3600 {
            return String(format: "%d:%02d:%02d", total / 3600, (total % 3600) / 60, total % 60)
        }
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    /// Retry a partially failed render (#601): the server
    /// reuses ready chunks, and the player keeps its position —
    /// nothing here seeks, rebuilds the queue, or drops chunks.
    func retryRender() async {
        renderError = nil
        do {
            let status = try await client.startArticleTts(id: articleId)
            apply(status)
            if status.status == "failed", chunks.isEmpty {
                phase = .failed(status.error ?? "Render failed.")
                isWaiting = false
                wantPlayAt = nil
            } else if status.status != "failed" {
                poll()
            }
        } catch {
            renderError = "Could not start the render."
        }
    }

    private func maybeStartWantedPlayback() {
        guard let at = wantPlayAt else { return }
        if renderedSeconds > at {
            wantPlayAt = nil
            isWaiting = false
            phase = .ready
            seek(to: at, report: false)
            play()
        }
    }

    private func poll() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                guard let self, !Task.isCancelled else { return }
                guard let status = try? await self.client.articleTts(
                    id: self.articleId)
                else { continue }
                self.apply(status)
                if !self.chunks.isEmpty || status.status == "ready" {
                    self.phase = .ready
                    await self.refreshAlignment(status)
                }
                self.maybeStartWantedPlayback()
                if status.status == "ready" {
                    return
                }
                if status.status == "failed" {
                    self.isWaiting = false
                    self.wantPlayAt = nil
                    if self.chunks.isEmpty {
                        self.phase = .failed(status.error ?? "Render failed.")
                    }
                    return
                }
            }
        }
    }

    private func refreshAlignment(_ status: APIClient.ArticleTts) async {
        let readyCount = status.status == "ready"
            ? Int.max
            : (status.chunksReady ?? chunks.count)
        guard readyCount != alignmentForChunksReady else { return }
        alignmentForChunksReady = readyCount
        if let alignment = try? await client.articleTtsAlignment(id: articleId) {
            words = alignment.words
            if duration == 0 { duration = alignment.duration }
        } else {
            alignmentForChunksReady = -1
        }
    }

    private func ensurePlayer() -> AVQueuePlayer {
        if let player { return player }
        let queue = AVQueuePlayer()
        queue.automaticallyWaitsToMinimizeStalling = true
        player = queue
        installTimeObserver(queue)
        installPlayerObservers(queue)
        installRemoteCommands()
        return queue
    }

    private func makeItem(url: URL, cookies: [HTTPCookie]) -> AVPlayerItem {
        let asset = AVURLAsset(
            url: url,
            options: [AVURLAssetHTTPCookiesKey: cookies])
        let item = AVPlayerItem(asset: asset)
        observations.append(item.observe(\.status, options: [.new]) { [weak self] item, _ in
            Task { @MainActor in
                guard let self, !self.tornDown, item.status == .failed else { return }
                self.isPlaying = false
                self.isBuffering = false
                self.playbackError = "Playback failed. Check your connection and try again."
                self.updateNowPlaying()
            }
        })
        notificationTokens.append(NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.itemDidFinish(item)
            }
        })
        return item
    }

    private func enqueue(_ chunk: APIClient.ArticleTtsChunk) {
        let queue = ensurePlayer()
        let item = makeItem(
            url: client.articleTtsChunkAudioURL(
                id: articleId, index: chunk.index),
            cookies: client.articleTtsChunkAudioCookies(
                id: articleId, index: chunk.index))
        itemChunks[item] = chunk
        queuedOrPlayedIndices.insert(chunk.index)
        queue.insert(item, after: nil)
    }

    private func enqueueLegacyFullAudio() {
        let queue = ensurePlayer()
        guard queue.items().isEmpty else { return }
        let item = makeItem(
            url: client.articleTtsAudioURL(id: articleId),
            cookies: client.articleTtsAudioCookies(id: articleId))
        queue.insert(item, after: nil)
    }

    private func itemDidFinish(_ item: AVPlayerItem) {
        guard let queue = player else { return }
        itemChunks[item] = nil
        // The finished chunk stays in queuedOrPlayedIndices for
        // the rest of this queue generation, so a later status
        // poll cannot re-append and replay it (#472).
        // AVQueuePlayer advances on its own when a next item
        // exists. The finished item can still be its current
        // item, so it does not count as a next item.
        if ListenQueuePlan.hasItemAfterFinished(
            queueItemIDs: queue.items().map(ObjectIdentifier.init),
            finishedID: ObjectIdentifier(item)) {
            return
        }
        if status == "queued" || status == "rendering" {
            // Caught up to the render frontier: wait for the next
            // chunk, then auto-resume from the frontier.
            isPlaying = false
            isWaiting = true
            wantPlayAt = renderedSeconds
            savePosition()
            poll()
            return
        }
        isPlaying = false
        if status == "ready" {
            // Finished audio leaves the canonical spot at the end;
            // the next play treats near-end as start-over.
            let end = duration > 0 ? duration : renderedSeconds
            currentTime = end
            resumePosition = end
            currentWordIndex = wordIndex(at: end)
            isWaiting = false
            savePosition(end)
            updateNowPlaying()
            if !didNotifyFinished {
                didNotifyFinished = true
                onFinished?()
            }
            return
        }
        updateNowPlaying()
    }

    private func play() {
        let queue = ensurePlayer()
        if queue.currentItem?.status == .failed {
            // A failed item never recovers in place (network loss
            // mid-playback): rebuild the queue at the same time.
            resumePosition = currentTime
            queue.removeAllItems()
            queuedOrPlayedIndices = []
            queueStartIndex = 0
            itemChunks = [:]
            playbackError = nil
        }
        if queue.items().isEmpty {
            if legacyReady {
                enqueueLegacyFullAudio()
                let start = playbackStartSeconds(resumePosition)
                if start > 0 {
                    queue.seek(
                        to: CMTime(seconds: start, preferredTimescale: 600))
                }
                currentTime = start
            } else if !chunks.isEmpty {
                // Queue from the resume chunk onward.
                seek(to: playbackStartSeconds(
                    currentTime > 0 ? currentTime : resumePosition), report: false)
                return play()
            } else {
                return
            }
        }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio)
        try? session.setActive(true)
        #endif
        if let active = Self.activePlayer, active !== self {
            active.pause()
        }
        Self.activePlayer = self
        didNotifyFinished = false
        queue.playImmediately(atRate: rate)
        isPlaying = true
        isWaiting = false
        updateNowPlaying()
    }

    private func installPlayerObservers(_ queue: AVQueuePlayer) {
        observations.append(queue.observe(\.timeControlStatus, options: [.new]) {
            [weak self] player, _ in
            Task { @MainActor in
                guard let self, !self.tornDown else { return }
                switch player.timeControlStatus {
                case .playing:
                    self.isPlaying = true
                    self.isBuffering = false
                case .waitingToPlayAtSpecifiedRate:
                    self.isBuffering = true
                case .paused:
                    self.isPlaying = false
                    self.isBuffering = false
                @unknown default:
                    break
                }
                self.updateNowPlaying()
            }
        })
        let center = NotificationCenter.default
        #if os(iOS)
        notificationTokens.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] note in
            Task { @MainActor in self?.handleInterruption(note) }
        })
        notificationTokens.append(center.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
        ) { [weak self] note in
            Task { @MainActor in self?.handleRouteChange(note) }
        })
        notificationTokens.append(center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.savePositionNow() }
        })
        #endif
    }

    private func handleInterruption(_ note: Notification) {
        #if os(iOS)
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        switch type {
        case .began:
            if isPlaying {
                wasInterrupted = true
                player?.pause()
                isPlaying = false
                isBuffering = false
                savePosition()
                updateNowPlaying()
            }
        case .ended:
            let optionsRaw = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let shouldResume = AVAudioSession.InterruptionOptions(rawValue: optionsRaw)
                .contains(.shouldResume)
            if wasInterrupted && shouldResume {
                wasInterrupted = false
                play()
            } else {
                wasInterrupted = false
            }
        @unknown default:
            break
        }
        #endif
    }

    private func handleRouteChange(_ note: Notification) {
        #if os(iOS)
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable,
              isPlaying else { return }
        pause()
        #endif
    }

    private func installTimeObserver(_ queue: AVQueuePlayer) {
        let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
        timeObserver = queue.addPeriodicTimeObserver(
            forInterval: interval, queue: .main
        ) { [weak self] time in
            Task { @MainActor in
                guard let self else { return }
                let item = self.player?.currentItem
                let chunkStart = item.flatMap { self.itemChunks[$0] }?
                    .startSeconds ?? 0
                let global = chunkStart + time.seconds
                if global.isFinite {
                    self.currentTime = global
                    self.currentWordIndex = self.wordIndex(at: global)
                }
                if self.isPlaying,
                   Date().timeIntervalSince(self.lastPositionSave) > 10 {
                    self.savePosition()
                }
            }
        }
    }

    private func wordIndex(at seconds: Double) -> Int? {
        guard !words.isEmpty else { return nil }
        var lo = 0
        var hi = words.count - 1
        var found: Int?
        while lo <= hi {
            let mid = (lo + hi) >> 1
            if words[mid].start <= seconds {
                found = mid
                lo = mid + 1
            } else {
                hi = mid - 1
            }
        }
        return found
    }

    private func savePosition(_ override: Double? = nil) {
        let stamp = Date()
        lastPositionSave = stamp
        lastListenActivityAt = stamp
        let position = override ?? currentTime
        let client = self.client
        let articleId = self.articleId
        Task {
            do {
                _ = try await client.updateArticlePosition(
                    id: articleId,
                    .init(
                        source: "listen", updatedAt: stamp,
                        positionSeconds: position))
            } catch {
                // An older server without the unified endpoint
                // still accepts the legacy listening write.
                _ = try? await client.putArticleTtsPosition(
                    id: articleId, positionSeconds: position)
            }
        }
    }

    // MARK: - Lock screen / Control Center

    private func installRemoteCommands() {
        #if os(iOS)
        guard remoteTargets.isEmpty else { return }
        let center = MPRemoteCommandCenter.shared()
        func add(_ command: MPRemoteCommand,
                 _ handler: @escaping @MainActor (ArticleListenPlayer) -> Void) {
            let target = command.addTarget { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, !self.tornDown else {
                        return MPRemoteCommandHandlerStatus.commandFailed
                    }
                    handler(self)
                    return .success
                }
            }
            remoteTargets.append((command, target))
        }
        add(center.playCommand) { $0.resumePlayback() }
        add(center.pauseCommand) { $0.pause() }
        add(center.togglePlayPauseCommand) { $0.togglePlayPause() }
        center.skipForwardCommand.preferredIntervals = [15]
        add(center.skipForwardCommand) { $0.skip(by: 15) }
        center.skipBackwardCommand.preferredIntervals = [15]
        add(center.skipBackwardCommand) { $0.skip(by: -15) }
        let positionTarget = center.changePlaybackPositionCommand.addTarget {
            [weak self] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent
            else { return .commandFailed }
            return MainActor.assumeIsolated {
                guard let self, !self.tornDown else {
                    return MPRemoteCommandHandlerStatus.commandFailed
                }
                self.seek(to: event.positionTime)
                return .success
            }
        }
        remoteTargets.append((center.changePlaybackPositionCommand, positionTarget))
        center.changePlaybackRateCommand.supportedPlaybackRates =
            Self.speeds.map { NSNumber(value: Double($0)) }
        let rateTarget = center.changePlaybackRateCommand.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackRateCommandEvent
            else { return .commandFailed }
            return MainActor.assumeIsolated {
                guard let self, !self.tornDown else {
                    return MPRemoteCommandHandlerStatus.commandFailed
                }
                self.setRate(event.playbackRate)
                return .success
            }
        }
        remoteTargets.append((center.changePlaybackRateCommand, rateTarget))
        add(center.nextTrackCommand) { $0.onNextTrack?() }
        add(center.previousTrackCommand) { $0.onPreviousTrack?() }
        updateRemoteTrackCommands()
        #endif
    }

    private func updateRemoteTrackCommands() {
        #if os(iOS)
        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.isEnabled = onNextTrack != nil
        center.previousTrackCommand.isEnabled = onPreviousTrack != nil
        #endif
    }

    private func updateNowPlaying() {
        #if os(iOS)
        guard !tornDown else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? Double(rate) : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: Double(rate),
            MPNowPlayingInfoPropertyIsLiveStream: false,
        ]
        if let author, !author.isEmpty {
            info[MPMediaItemPropertyArtist] = author
        }
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        if let queuePosition {
            info[MPNowPlayingInfoPropertyPlaybackQueueIndex] = queuePosition.index
            info[MPNowPlayingInfoPropertyPlaybackQueueCount] = queuePosition.count
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        #endif
    }
}

#if !READER_TARGET
/// Minimal player bar for the future article reader. Uses the app
/// design tokens; restyle freely when the reader screen lands.
struct ArticleListenView: View {
    @ObservedObject var player: ArticleListenPlayer
    var loadOnAppear = true
    @State private var scrubbing: Double?
    @State private var marking = false
    @State private var markNotice: String?

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.sm) {
            HStack(spacing: DS.Space.md) {
                Button {
                    Task { await player.listen() }
                } label: {
                    Text(listenLabel)
                }
                .disabled(player.phase == .rendering && !player.isWaiting)

                if player.phase == .ready {
                    Button("-15s") { player.skip(by: -15) }
                    Button("+15s") { player.skip(by: 15) }
                    // Mark this moment (#608).
                    Button {
                        marking = true
                        Task {
                            let result = await player.markThisMoment()
                            markNotice = result.message
                            marking = false
                        }
                    } label: {
                        Image(systemName: "bookmark")
                    }
                    .disabled(marking || player.words.isEmpty)
                    .accessibilityLabel("Mark this moment")
                    .help("Mark this moment")
                    Text("\(format(player.currentTime)) / \(format(player.duration))")
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.muted)
                        .monospacedDigit()
                    Menu("\(player.rate, specifier: "%g")x") {
                        ForEach([Float(0.75), 1, 1.25, 1.5, 1.75, 2], id: \.self) { speed in
                            Button("\(speed, specifier: "%g")x") {
                                player.setRate(speed)
                            }
                        }
                    }
                }
                Spacer()
            }
            if player.phase == .ready {
                Slider(
                    value: Binding(
                        get: { scrubbing ?? player.currentTime },
                        set: { scrubbing = $0 }
                    ),
                    in: 0...max(player.duration, 1),
                    onEditingChanged: { editing in
                        if !editing, let target = scrubbing {
                            player.seek(to: target)
                            scrubbing = nil
                        }
                    }
                )
            }
            if player.isWaiting {
                Text("Preparing audio…")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            if player.mock, player.phase == .ready || player.phase == .rendering {
                Text("Mock audio — no API key on server")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            if case .failed(let message) = player.phase {
                Text(message)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.danger)
            }
            if let markNotice {
                Text(markNotice)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            if let renderError = player.renderError {
                // Partial failure (#601): ready chunks keep
                // playing; the failure and its Retry stay visible.
                HStack(spacing: DS.Space.sm) {
                    Text(renderError)
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.danger)
                    Button("Retry") { Task { await player.retryRender() } }
                        .font(DS.ui(DS.FontSize.sm, weight: .medium))
                }
            }
        }
        .task {
            if loadOnAppear { await player.load() }
        }
    }

    private var listenLabel: String {
        if player.isWaiting { return "Preparing audio…" }
        switch player.phase {
        case .idle: return "Listen"
        case .rendering: return "Preparing audio…"
        case .ready: return player.isPlaying ? "Pause" : "Play"
        case .failed: return "Retry listen"
        }
    }

    private func format(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "0:00" }
        let total = Int(seconds)
        let h = total / 3600
        let m = (total % 3600) / 60
        let s = total % 60
        return h > 0
            ? String(format: "%d:%02d:%02d", h, m, s)
            : String(format: "%d:%02d", m, s)
    }
}

/// Mac/iPad listen-playlist transport (#490): one current
/// single-article player, continuous advance, and skip-on-error
/// when the user started from Play all. Finishing never archives.
@MainActor
final class ListenPlaylistController: ObservableObject {
    @Published private(set) var items: [Article] = []
    @Published private(set) var currentIndex: Int?
    @Published private(set) var currentArticle: Article?
    @Published private(set) var currentPlayer: ArticleListenPlayer?
    @Published private(set) var isStarting = false
    @Published private(set) var errorMessage: String?

    private var client: APIClient?
    private var generation = 0

    var canGoPrevious: Bool {
        guard let currentIndex else { return false }
        return currentIndex > 0 || (currentPlayer?.currentTime ?? 0) > 3
    }

    var canGoNext: Bool {
        guard let currentIndex else { return false }
        return currentIndex + 1 < items.count
    }

    func updateQueue(_ eligible: [Article]) {
        guard let currentId = currentArticle?._id else {
            items = eligible
            if currentPlayer == nil {
                currentIndex = nil
                currentArticle = nil
            }
            return
        }
        if let index = eligible.firstIndex(where: { $0._id == currentId }) {
            items = eligible
            currentIndex = index
            currentArticle = eligible[index]
            currentPlayer?.queuePosition = (index: index, count: eligible.count)
            return
        }
        guard let currentArticle else {
            items = eligible
            return
        }
        var merged = eligible
        let insertion = min(currentIndex ?? merged.count, merged.count)
        merged.insert(currentArticle, at: insertion)
        items = merged
        currentIndex = insertion
        currentPlayer?.queuePosition = (index: insertion, count: merged.count)
    }

    func playAll(client: APIClient) {
        if let currentPlayer, currentIndex != nil {
            currentPlayer.togglePlayPause()
            return
        }
        guard !items.isEmpty else { return }
        start(at: 0, client: client, skipOnFailure: true)
    }

    func play(at index: Int, client: APIClient) {
        guard items.indices.contains(index) else { return }
        if index == currentIndex, let currentPlayer {
            currentPlayer.togglePlayPause()
            return
        }
        start(at: index, client: client, skipOnFailure: false)
    }

    func next() {
        guard let client, let currentIndex, currentIndex + 1 < items.count else { return }
        start(at: currentIndex + 1, client: client, skipOnFailure: true)
    }

    func previous() {
        guard let currentPlayer else { return }
        if currentPlayer.currentTime > 3 {
            currentPlayer.seek(to: 0)
            return
        }
        guard let client, let currentIndex, currentIndex > 0 else { return }
        start(at: currentIndex - 1, client: client, skipOnFailure: false)
    }

    func stop() {
        generation += 1
        teardownPlayer()
        currentIndex = nil
        currentArticle = nil
        isStarting = false
    }

    private func teardownPlayer() {
        let player = currentPlayer
        player?.onFinished = nil
        player?.onNextTrack = nil
        player?.onPreviousTrack = nil
        player?.teardown()
        currentPlayer = nil
    }

    private func start(at index: Int, client: APIClient, skipOnFailure: Bool) {
        guard items.indices.contains(index), let articleId = items[index]._id else { return }
        self.client = client
        generation += 1
        let generation = self.generation
        let article = items[index]
        teardownPlayer()
        currentIndex = index
        currentArticle = article
        errorMessage = nil
        isStarting = true

        let authors = (article.workAuthors ?? []).compactMap(\.name)
        let player = ArticleListenPlayer(
            client: client,
            articleId: articleId,
            title: article.title ?? article.url,
            author: authors.isEmpty ? article.byline : authors.joined(separator: ", "))
        currentPlayer = player
        player.queuePosition = (index: index, count: items.count)
        player.onNextTrack = { [weak self] in self?.next() }
        player.onPreviousTrack = { [weak self] in self?.previous() }
        player.onFinished = { [weak self, weak player] in
            guard let self, let player, self.currentPlayer === player else { return }
            self.advanceAfterFinish()
        }

        Task { @MainActor in
            await player.load()
            guard generation == self.generation, self.currentPlayer === player else { return }
            if case .failed(let message) = player.phase {
                self.handleStartFailure(
                    message: message, at: index, client: client, skip: skipOnFailure)
                return
            }
            await player.listen()
            guard generation == self.generation, self.currentPlayer === player else { return }
            self.isStarting = false
            if case .failed(let message) = player.phase {
                self.handleStartFailure(
                    message: message, at: index, client: client, skip: skipOnFailure)
            }
        }
    }

    private func handleStartFailure(
        message: String, at index: Int, client: APIClient, skip: Bool
    ) {
        isStarting = false
        errorMessage = message
        if skip, index + 1 < items.count {
            start(at: index + 1, client: client, skipOnFailure: true)
        }
    }

    private func advanceAfterFinish() {
        guard let client, let currentIndex else { return }
        if currentIndex + 1 < items.count {
            start(at: currentIndex + 1, client: client, skipOnFailure: true)
        } else {
            teardownPlayer()
            self.currentIndex = nil
            currentArticle = nil
            isStarting = false
        }
    }
}

/// Listen-playlist screen for the regular-width app (#490):
/// unread articles with fully prepared audio, newest first as
/// the server returns the queue.
struct ListenPlaylistView: View {
    @EnvironmentObject var state: AppState
    @StateObject private var playlist = ListenPlaylistController()
    @State private var articles: [Article] = []
    @State private var loading = true
    @State private var loadError: String?
    @State private var openedArticle: Article?

    private var eligible: [Article] { listenPlaylistArticles(articles) }

    private var preparingKey: String {
        articles.compactMap { article -> String? in
            guard let id = article._id, article.tts?.isPreparing == true else { return nil }
            return id
        }.sorted().joined(separator: ",")
    }

    var body: some View {
        Group {
            if loading && articles.isEmpty {
                ProgressView("Loading saved articles…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let loadError, articles.isEmpty {
                VStack(alignment: .leading, spacing: DS.Space.md) {
                    Text(loadError)
                        .font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                    Button("Retry") { Task { await load() } }
                }
                .padding(DS.Space.xl)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else if playlist.items.isEmpty {
                emptyState
            } else {
                List {
                    summary
                        .listRowSeparator(.hidden)
                    ForEach(Array(playlist.items.enumerated()), id: \.element.id) { index, article in
                        playlistRow(index: index, article: article)
                            .listRowBackground(
                                index == playlist.currentIndex ? DS.accentSoft : Color.clear)
                            .listRowSeparator(.hidden)
                    }
                }
                .listStyle(.plain)
                .dsListContentMargin()
            }
        }
        .background(DS.background)
        .navigationTitle("Listen playlist")
        .toolbar {
            ToolbarItem {
                Button {
                    Task { await load() }
                } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }
                .help("Refresh the playlist")
            }
        }
        .safeAreaInset(edge: .bottom) {
            if playlist.currentArticle != nil {
                playerBar
            }
        }
        .task { await load() }
        .task(id: preparingKey) { await pollPreparingAudio() }
        .onDisappear { playlist.stop() }
        .sheet(item: $openedArticle) { article in
            MacArticleReaderView(articleId: article.id)
                .environmentObject(state)
                #if os(macOS)
                .frame(minWidth: 680, minHeight: 720)
                #endif
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            Image(systemName: "headphones")
                .font(.system(size: 30, weight: .light))
                .foregroundStyle(DS.muted)
            Text("No ready audio yet")
                .font(DS.ui(DS.FontSize.xxl, weight: .semibold))
                .foregroundStyle(DS.ink)
            Text("Prepare audio from a saved article. Once it is ready, the article appears here automatically.")
                .font(DS.ui(DS.FontSize.md))
                .foregroundStyle(DS.muted)
                .frame(maxWidth: 520, alignment: .leading)
        }
        .padding(DS.Space.xl)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var summary: some View {
        HStack(spacing: DS.Space.lg) {
            VStack(alignment: .leading, spacing: DS.Space.xs) {
                Text("Unread with audio")
                    .font(DS.ui(DS.FontSize.lg, weight: .semibold))
                    .foregroundStyle(DS.ink)
                Text(summaryLine)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            Spacer()
            Button {
                playlist.playAll(client: state.client)
            } label: {
                Label(
                    playlist.currentPlayer?.isPlaying == true ? "Pause" : "Play all",
                    systemImage: playlist.currentPlayer?.isPlaying == true
                        ? "pause.fill" : "play.fill")
            }
        }
        .padding(.vertical, DS.Space.md)
    }

    private var summaryLine: String {
        let count = "\(playlist.items.count) article\(playlist.items.count == 1 ? "" : "s")"
        if let duration = audioDurationLabel(
            seconds: listenPlaylistDurationSeconds(playlist.items)) {
            return "\(count) · \(duration)"
        }
        return count
    }

    private func playlistRow(index: Int, article: Article) -> some View {
        let isCurrent = index == playlist.currentIndex
        return HStack(spacing: DS.Space.lg) {
            Group {
                if isCurrent {
                    Image(systemName: "waveform")
                        .foregroundStyle(DS.accent)
                } else {
                    Text("\(index + 1)")
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.muted)
                        .monospacedDigit()
                }
            }
            .frame(width: 28)
            VStack(alignment: .leading, spacing: DS.Space.xs) {
                Text(article.title ?? article.url)
                    .font(DS.ui(DS.FontSize.lg, weight: isCurrent ? .semibold : .regular))
                    .foregroundStyle(DS.ink)
                    .lineLimit(2)
                Text(rowMeta(article))
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                    .lineLimit(1)
                if let fraction = listeningProgress(article), fraction > 0, fraction < 1 {
                    ProgressView(value: fraction)
                        .frame(maxWidth: 280)
                }
            }
            Spacer(minLength: DS.Space.sm)
            Button {
                playlist.play(at: index, client: state.client)
            } label: {
                Image(systemName: isCurrent && playlist.currentPlayer?.isPlaying == true
                      ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 24))
                    .foregroundStyle(isCurrent ? DS.accent : DS.muted)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isCurrent ? "Pause or resume article" : "Play from this article")
            Button { openedArticle = article } label: {
                Image(systemName: "book.pages")
                    .foregroundStyle(DS.muted)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open article")
        }
        .padding(.vertical, DS.Space.md)
        .contentShape(Rectangle())
        .onTapGesture { playlist.play(at: index, client: state.client) }
    }

    private func rowMeta(_ article: Article) -> String {
        var parts: [String] = []
        let authors = (article.workAuthors ?? []).compactMap(\.name)
        if !authors.isEmpty {
            parts.append(authors.joined(separator: ", "))
        } else if let byline = article.byline, !byline.isEmpty {
            parts.append(byline)
        }
        let outlet = article.workOutlet ?? article.siteName
        if let outlet, !outlet.isEmpty { parts.append(outlet) }
        if let duration = audioDurationLabel(seconds: article.tts?.durationSeconds) {
            parts.append(duration)
        }
        if let voice = article.tts?.voiceName, !voice.isEmpty {
            parts.append("voice \(voice)")
        }
        if let fraction = listeningProgress(article), fraction > 0, fraction < 1 {
            parts.append("\(Int((fraction * 100).rounded()))% listened")
        }
        return parts.joined(separator: " · ")
    }

    private func listeningProgress(_ article: Article) -> Double? {
        if playlist.currentArticle?._id == article._id,
           let player = playlist.currentPlayer, player.duration > 0 {
            return min(1, max(0, player.currentTime / player.duration))
        }
        guard let duration = article.tts?.durationSeconds, duration > 0,
              let position = article.tts?.positionSeconds else { return nil }
        return min(1, max(0, position / duration))
    }

    private var playerBar: some View {
        VStack(alignment: .leading, spacing: DS.Space.sm) {
            HStack(spacing: DS.Space.md) {
                Image(systemName: "headphones").foregroundStyle(DS.accent)
                VStack(alignment: .leading, spacing: DS.Space.xs) {
                    Text(playlist.currentArticle?.title ?? "")
                        .font(DS.ui(DS.FontSize.md, weight: .semibold))
                        .foregroundStyle(DS.ink)
                        .lineLimit(1)
                    if let index = playlist.currentIndex {
                        Text("Article \(index + 1) of \(playlist.items.count)")
                            .font(DS.ui(DS.FontSize.sm))
                            .foregroundStyle(DS.muted)
                    }
                }
                Spacer()
                Button { playlist.previous() } label: {
                    Image(systemName: "backward.end.fill")
                }
                .buttonStyle(.plain)
                .disabled(!playlist.canGoPrevious)
                .accessibilityLabel("Previous article")
                Button { playlist.next() } label: {
                    Image(systemName: "forward.end.fill")
                }
                .buttonStyle(.plain)
                .disabled(!playlist.canGoNext)
                .accessibilityLabel("Next article")
                Button { playlist.stop() } label: {
                    Image(systemName: "xmark")
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Stop playlist")
            }
            if let error = playlist.errorMessage {
                Text(error).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger)
            }
            if let player = playlist.currentPlayer {
                ArticleListenView(player: player, loadOnAppear: false)
            } else if playlist.isStarting {
                HStack(spacing: DS.Space.sm) {
                    ProgressView().controlSize(.small)
                    Text("Preparing audio…")
                        .font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                }
            }
        }
        .padding(DS.Space.lg)
        .background(DS.surface)
        .overlay(Rectangle().fill(DS.hairline).frame(height: 1), alignment: .top)
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            articles = try await state.client.articles(state: "unread")
            loadError = nil
            playlist.updateQueue(eligible)
        } catch is CancellationError {
            // Leaving the screen is not a failure.
        } catch {
            loadError = "Could not load saved articles: \(describe(error))"
        }
    }

    private func pollPreparingAudio() async {
        while !Task.isCancelled, !preparingKey.isEmpty {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled, !preparingKey.isEmpty else { break }
            if let fresh = try? await state.client.articles(state: "unread") {
                articles = fresh
                playlist.updateQueue(eligible)
            }
        }
    }
}

/// Saved-article reader for the regular-width app: the reading
/// half of unified position sync on Mac/iPad (#497), opened from
/// the Listen playlist.
struct MacArticleReaderView: View {
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    let articleId: String

    @State private var article: Article?
    @State private var loading = true
    @State private var loadError: String?
    @State private var player: ArticleListenPlayer?
    @State private var bodyOffset: CGFloat = 0
    @State private var bodyHeight: CGFloat = 0
    @State private var viewportHeight: CGFloat = 0
    @State private var restored = false
    @State private var restoreScheduled = false
    @State private var lastSentProgress: Double = -1
    @State private var positionSnapshot: ArticlePositionSync.PositionSnapshot?
    @State private var progressDirty = false
    @State private var headerFrame: CGRect = .zero
    @State private var lastSentAt: Date = .distantPast
    @State private var reportTask: Task<Void, Never>?
    @State private var suppressReadReportsUntil: Date?
    @State private var wasListening = false
    @State private var archiveBusy = false
    /// Loose Ends sends (#557/#558): article + active highlight.
    @State private var looseEndsArticle = LooseEndsSendMachine()
    @State private var looseEndsHighlight = LooseEndsSendMachine()
    #if os(macOS)
    @State private var macBody: MacBuiltBody?
    @State private var activeMac: ActiveMacHighlight?
    @State private var barTake = ""
    @State private var savedBarTake = ""
    @State private var barIdeas: [PickOption] = []
    @State private var barPiles: [PickOption] = []
    @State private var barError: String?
    @State private var barFetchSeq = 0
    @State private var barTakeTask: Task<Void, Never>?
    @FocusState private var barTakeFocused: Bool
    @State private var barSavingKey: String?
    @State private var barHandledKey: String?
    @State private var barFailedKey: String?
    @State private var selectedMacNote: MacNoteSheetItem?
    #endif

    private var plainText: String {
        markdownToPlainText(article?.markdown).text
    }

    private var paragraphs: [String] {
        markdownToPlainText(article?.markdown).paragraphs
    }

    var body: some View {
        Group {
            if loading {
                ProgressView("Loading article…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let loadError {
                VStack(alignment: .leading, spacing: DS.Space.md) {
                    Text(loadError)
                        .font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                    Button("Retry") { Task { await load() } }
                }
                .padding(DS.Space.xl)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else if let article {
                reader(article)
            }
        }
        .background(DS.background)
        .navigationTitle("Read later")
        .toolbar {
            ToolbarItem {
                Button("Done") {
                    flushReadPosition()
                    dismiss()
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            #if os(macOS)
            macHighlightBar
            #endif
            if let player {
                ArticleListenView(player: player, loadOnAppear: false)
                    .padding(DS.Space.lg)
                    .background(DS.surface)
                    .overlay(
                        Rectangle().fill(DS.hairline).frame(height: 1),
                        alignment: .top)
            }
        }
        .task { await load() }
        // Silent 45s poll (#543/#544): same merge as the Reader
        // app (Kit articleSilentMerge) — highlights/metadata
        // publish only on change; a changed body defers while
        // scrolled (bodyOffset goes negative past the top).
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                var editing = archiveBusy || !restored
                    || player?.isPlaying == true
                #if os(macOS)
                editing = editing || activeMac != nil || barTakeFocused
                var picking = selectedMacNote != nil
                #else
                let picking = false
                #endif
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: scenePhase == .active,
                        isEditing: editing,
                        isPicking: picking,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentMerge()
            }
        }
        .onDisappear {
            flushReadPosition()
            player?.teardown()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                flushReadPosition()
                player?.savePositionNow()
            }
        }
        #if os(macOS)
        .sheet(item: $selectedMacNote) { item in
            NavigationStack {
                NoteDetailView(noteId: item.id)
            }
            .environmentObject(state)
            .frame(minWidth: 760, minHeight: 620)
        }
        #endif
    }

    private func reader(_ article: Article) -> some View {
        ScrollViewReader { proxy in
            GeometryReader { outer in
                ScrollView {
                    VStack(alignment: .leading, spacing: DS.Space.xl) {
                        header(article)
                            .background(GeometryReader { geo in
                                Color.clear.preference(
                                    key: MacReaderHeaderFrameKey.self,
                                    value: geo.frame(in: .named("macReaderScroll")))
                            })
                        Group {
                            #if os(macOS)
                            if let macBody {
                                MacArticleBodyView(
                                    built: macBody,
                                    onOpenMark: openMacExistingHighlight,
                                    onSelection: handleMacSelection)
                            }
                            #else
                            VStack(alignment: .leading, spacing: DS.Space.xl) {
                                ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, paragraph in
                                    Text(paragraph)
                                        .font(DS.reading(DS.FontSize.xl))
                                        .lineSpacing(8)
                                        .foregroundStyle(DS.ink)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .textSelection(.enabled)
                                }
                            }
                            #endif
                        }
                        .id("mac-article-body")
                        .background(GeometryReader { geo in
                            Color.clear.preference(
                                key: MacReaderScrollKey.self,
                                value: MacReaderScrollMetrics(
                                    offset: geo.frame(in: .named("macReaderScroll")).minY,
                                    height: geo.size.height))
                        })
                        .onAppear { restore(proxy: proxy, article: article) }
                    }
                    .frame(maxWidth: 760, alignment: .leading)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.bottom, DS.Space.shellGap)
                }
                .coordinateSpace(name: "macReaderScroll")
                .overlay(alignment: .top) {
                    if headerIsScrolledOff {
                        floatingBar(article)
                    }
                }
                .onPreferenceChange(MacReaderScrollKey.self) { metrics in
                    bodyOffset = metrics.offset
                    bodyHeight = metrics.height
                    viewportHeight = outer.size.height
                    trackReadPosition()
                }
                .onPreferenceChange(MacReaderHeaderFrameKey.self) { frame in
                    headerFrame = frame
                }
            }
        }
    }

    private func header(_ article: Article) -> some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            Text(article.title ?? article.url)
                .font(DS.ui(DS.FontSize.xxl, weight: .semibold))
                .foregroundStyle(DS.ink)
            Text(articleMetaLine(article))
                .font(DS.ui(DS.FontSize.sm))
                .foregroundStyle(DS.muted)
            HStack(spacing: DS.Space.sm) {
                Button(article.isArchived ? "Unarchive" : "Archive") {
                    Task { await setArchived(!article.isArchived) }
                }
                .buttonStyle(DSButtonStyle())
                .disabled(archiveBusy)
                DSButton(
                    title: looseEndsArticle.isSent
                        ? "In Loose Ends — undo" : "Send to Loose Ends"
                ) { toggleLooseEndsArticle(article) }
                .disabled(looseEndsArticle.isBusy)
            }
        }
        .padding(.top, DS.Space.xl)
    }

    private func load() async {
        loading = true
        loadError = nil
        do {
            let loaded = try await state.client.article(id: articleId)
            article = loaded
            #if os(macOS)
            rebuildMacBody(for: loaded)
            #endif
            player?.teardown()
            let authors = (loaded.workAuthors ?? []).compactMap(\.name)
            let nextPlayer = ArticleListenPlayer(
                client: state.client,
                articleId: articleId,
                title: loaded.title ?? loaded.url,
                author: authors.isEmpty ? loaded.byline : authors.joined(separator: ", "))
            player = nextPlayer
            Task {
                await nextPlayer.load()
                nextPlayer.prepareForPlayback()
            }
        } catch is CancellationError {
            // Closing the sheet mid-load is not a failure.
        } catch {
            loadError = "Could not load this article: \(describe(error))"
        }
        loading = false
    }

    private func silentMerge() async {
        guard let current = article,
              let fresh = try? await state.client.article(id: articleId),
              article?._id == current._id,
              let merged = articleSilentMerge(
                current: current, fresh: fresh, scrolled: bodyOffset < 0)
        else { return }
        article = merged
        #if os(macOS)
        rebuildMacBody(for: merged)
        #endif
    }

    private struct StoredLocalPosition: Codable {
        var anchorText: String
        var progress: Double
        var updatedAt: Int64
    }

    private var localPositionKey: String { "article-position-\(articleId)" }

    private func readLocalPosition() -> StoredLocalPosition? {
        guard let data = UserDefaults.standard.data(forKey: localPositionKey)
        else { return nil }
        return try? JSONDecoder().decode(StoredLocalPosition.self, from: data)
    }

    private func writeLocalPosition(_ position: StoredLocalPosition) {
        if let data = try? JSONEncoder().encode(position) {
            UserDefaults.standard.set(data, forKey: localPositionKey)
        }
    }

    private func restore(proxy: ScrollViewProxy, article: Article) {
        guard !restored, !restoreScheduled else { return }
        let server = article.position
        let local = readLocalPosition()
        let localWins = local != nil
            && (server == nil || local!.updatedAt > server!.updatedAtMilliseconds)
        let baseProgress = localWins
            ? (local?.progress ?? 0)
            : (server?.progress ?? article.progress ?? 0)
        let anchorText = localWins ? local?.anchorText : server?.anchorText
        let progress = ArticlePositionSync.fraction(
            in: plainText, anchorText: anchorText, fallbackProgress: baseProgress)
        if localWins, let local {
            let client = state.client
            Task {
                let stamp = Date(timeIntervalSince1970: Double(local.updatedAt) / 1_000)
                _ = try? await client.updateArticlePosition(
                    id: articleId,
                    .init(
                        source: "read", updatedAt: stamp,
                        anchorText: local.anchorText, progress: local.progress))
            }
        }
        lastSentProgress = progress
        suppressReadReportsUntil = Date().addingTimeInterval(1.5)
        let hasAnchor = !(anchorText ?? "").isEmpty
        guard hasAnchor || (progress > 0.01 && progress < 0.99) else {
            restored = true
            return
        }
        restoreScheduled = true
        for (index, delay) in [0.08, 0.35].enumerated() {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                guard !restored else { return }
                proxy.scrollTo(
                    "mac-article-body",
                    anchor: UnitPoint(x: 0, y: min(max(progress, 0), 1)))
                if index == 1 {
                    restored = true
                    restoreScheduled = false
                    lastSentProgress = currentProgress()
                }
            }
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
            HStack(spacing: DS.Space.md) {
                Text(article.title ?? article.url)
                    .font(DS.reading(DS.FontSize.sm, weight: .semibold))
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: DS.Space.md)
                Text("\(ArticlePositionSync.progressPercent(progress))% read")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                    .tabularDigits()
                Button(article.isArchived ? "Unarchive" : "Archive") {
                    Task { await setArchived(!article.isArchived) }
                }
                .buttonStyle(DSButtonStyle())
                .disabled(archiveBusy)
            }
            .padding(.horizontal, DS.Space.lg)
            .padding(.vertical, DS.Space.sm)

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(DS.hairline)
                    Rectangle()
                        .fill(DS.accent)
                        .frame(width: geo.size.width * min(1, max(0, progress)))
                }
            }
            .frame(height: 2)
            .accessibilityHidden(true)
        }
        .frame(maxWidth: 684)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: DS.Radius.overlay))
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.overlay).strokeBorder(DS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.overlay))
        .shadow(color: .black.opacity(0.16), radius: 16, y: 4)
        .padding(.horizontal, DS.Space.md)
        .padding(.top, DS.Space.md)
        .frame(maxWidth: .infinity, alignment: .center)
    }

    // MARK: Loose Ends (#557/#558)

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

    private func toggleLooseEndsArticle(_ article: Article) {
        toggleLooseEnds($looseEndsArticle) { clientId in
            try await state.client.sendToLooseEnds(
                kind: "article", title: article.title ?? article.url,
                url: article.url,
                outlet: article.workOutlet ?? article.siteName,
                source: "reader", clientId: clientId)
        }
    }

    private func toggleLooseEndsHighlight(_ article: Article, text: String) {
        toggleLooseEnds($looseEndsHighlight) { clientId in
            try await state.client.sendToLooseEnds(
                kind: "highlight", title: article.title ?? article.url,
                url: article.url, outlet: article.workOutlet ?? article.siteName,
                text: text, source: "reader", clientId: clientId)
        }
    }

    private func setArchived(_ archived: Bool) async {
        flushPositionBeforeNavigate()
        archiveBusy = true
        defer { archiveBusy = false }
        do {
            article = try await state.client.updateArticle(
                id: articleId,
                .init(state: archived ? "archived" : "unread"))
            #if os(macOS)
            if let article { rebuildMacBody(for: article) }
            #endif
        } catch {
            state.showToast(.error, describe(error))
        }
    }

    #if os(macOS)
    private func rebuildMacBody(for article: Article) {
        let plain = markdownToPlainText(article.markdown).text
        let marks = (article.highlights ?? []).compactMap { highlight -> MacBodyMark? in
            guard let id = highlight._id,
                  let range = findHighlightRange(in: plain, highlight: highlight)
            else { return nil }
            let start = plain.index(plain.startIndex, offsetBy: range.start)
            let end = plain.index(plain.startIndex, offsetBy: range.end)
            return MacBodyMark(
                id: id, noteId: highlight.noteId,
                range: NSRange(start..<end, in: plain))
        }
        macBody = MacBuiltBody(
            plain: plain, marks: marks,
            revision: (macBody?.revision ?? 0) + 1)
    }

    private func openMacExistingHighlight(_ mark: MacBodyMark) {
        guard let highlight = (article?.highlights ?? [])
            .first(where: { $0._id == mark.id }) else { return }
        if activeMac?.highlight._id == highlight._id { return }
        barFetchSeq += 1
        let sequence = barFetchSeq
        Task {
            await flushMacTake()
            guard sequence == barFetchSeq else { return }
            barTake = ""
            savedBarTake = ""
            barIdeas = []
            barPiles = []
            barError = nil
            looseEndsHighlight.reset()
            activeMac = ActiveMacHighlight(
                highlight: highlight,
                noteId: highlight.noteId ?? mark.noteId,
                anchor: HighlightAnchor(
                    text: highlight.text, prefix: highlight.prefix,
                    suffix: highlight.suffix),
                isNew: false)
            guard let noteId = activeMac?.noteId else { return }
            let note = try? await state.client.note(id: noteId).first
            guard sequence == barFetchSeq,
                  activeMac?.highlight._id == highlight._id,
                  let note else { return }
            let fetchedTake = note.take ?? ""
            if barTake.isEmpty { barTake = fetchedTake }
            savedBarTake = fetchedTake
            barIdeas = mergedMacPills(
                fetched: (note.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") },
                local: barIdeas)
            barPiles = mergedMacPills(
                fetched: (note.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") },
                local: barPiles)
        }
    }

    private func mergedMacPills(
        fetched: [PickOption], local: [PickOption]
    ) -> [PickOption] {
        fetched + local.filter { localPill in
            !fetched.contains(where: { $0.id == localPill.id })
        }
    }

    private func handleMacSelection(_ nsRange: NSRange) {
        guard restored, let article, let macBody,
              let range = Range(nsRange, in: macBody.plain) else { return }
        let charRange = HighlightRange(
            start: macBody.plain.distance(from: macBody.plain.startIndex, to: range.lowerBound),
            end: macBody.plain.distance(from: macBody.plain.startIndex, to: range.upperBound))
        let overlaps = macBody.marks.contains {
            NSIntersectionRange($0.range, nsRange).length > 0
        }
        guard let anchor = makeSelectionAnchor(
            fullText: macBody.plain, range: charRange,
            overlapsMark: overlaps) else { return }
        let decision = decideSelection(
            anchor,
            state: SelectionState(
                savingKey: barSavingKey, handledKey: barHandledKey,
                failedKey: barFailedKey,
                existingTexts: (article.highlights ?? []).map(\.text)))
        if decision == .alreadyHighlighted {
            if let mark = macBody.marks.first(where: {
                NSIntersectionRange($0.range, nsRange).length > 0
            }) {
                openMacExistingHighlight(mark)
            }
            return
        }
        guard decision == .create else { return }
        let key = anchorKey(anchor)
        Task {
            await flushMacTake()
            barSavingKey = key
            barError = nil
            activeMac = nil
            do {
                let result = try await state.client.createArticleHighlight(
                    id: articleId,
                    .init(
                        text: anchor.text, prefix: anchor.prefix,
                        suffix: anchor.suffix))
                guard let highlight = result.highlight else { return }
                if var updated = self.article {
                    updated.highlights = (updated.highlights ?? []) + [highlight]
                    updated.highlightCount = updated.highlights?.count ?? 0
                    self.article = updated
                    rebuildMacBody(for: updated)
                }
                barHandledKey = key
                barSavingKey = nil
                barTake = ""
                savedBarTake = ""
                barIdeas = []
                barPiles = []
                looseEndsHighlight.reset()
                activeMac = ActiveMacHighlight(
                    highlight: highlight, noteId: highlight.noteId,
                    anchor: anchor, isNew: true)
            } catch {
                barSavingKey = nil
                barFailedKey = key
                barError = "Could not save highlight: \(describe(error))"
            }
        }
    }

    private func flushMacTake() async {
        barTakeTask?.cancel()
        guard let noteId = activeMac?.noteId else { return }
        let value = barTake.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value != savedBarTake else { return }
        do {
            _ = try await state.client.updateNote(
                id: noteId, NoteUpdate(take: value))
            savedBarTake = value
        } catch {
            barError = "Could not save take: \(describe(error))"
        }
    }

    private func scheduleMacTakeSave() {
        barTakeTask?.cancel()
        barTakeTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 600_000_000)
            guard !Task.isCancelled else { return }
            await flushMacTake()
        }
    }

    private func deleteMacActiveHighlight() async {
        guard let current = activeMac,
              let highlightId = current.highlight._id else { return }
        let action = highlightBarAction(isNew: current.isNew)
        do {
            _ = try await state.client.deleteArticleHighlight(
                id: articleId, highlightId: highlightId,
                deleteNote: action == .undo)
        } catch {
            barError = "Could not remove highlight: \(describe(error))"
            return
        }
        if var updated = article {
            updated.highlights = (updated.highlights ?? [])
                .filter { $0._id != highlightId }
            updated.highlightCount = updated.highlights?.count ?? 0
            article = updated
            rebuildMacBody(for: updated)
        }
        if action == .undo, barHandledKey == anchorKey(current.anchor) {
            barHandledKey = nil
        }
        activeMac = nil
        barTake = ""
        savedBarTake = ""
        barIdeas = []
        barPiles = []
        state.showToast(
            .success,
            action == .undo ? "Highlight undone." : "Highlight removed. Note kept.")
    }

    private func openMacActiveNote() {
        guard let noteId = activeMac?.noteId else { return }
        barFetchSeq += 1
        Task {
            await flushMacTake()
            flushPositionBeforeNavigate()
            selectedMacNote = MacNoteSheetItem(id: noteId)
        }
    }

    private func refreshMacPills(from note: Note) {
        barIdeas = (note.ideas ?? []).map {
            PickOption(id: $0.id, name: $0.name ?? "")
        }
        barPiles = (note.piles ?? []).map {
            PickOption(id: $0.id, name: $0.name ?? "")
        }
    }

    private func linkMacIdea(_ option: PickOption, create: Bool) async {
        guard let noteId = activeMac?.noteId else { return }
        do {
            let note = create
                ? try await state.client.createIdeaForNote(noteId: noteId, name: option.name)
                : try await state.client.addIdeaToNote(noteId: noteId, ideaId: option.id)
            refreshMacPills(from: note)
        } catch { barError = describe(error) }
    }

    private func unlinkMacIdea(_ option: PickOption) async {
        guard let noteId = activeMac?.noteId else { return }
        do {
            refreshMacPills(from: try await state.client.removeIdeaFromNote(
                noteId: noteId, ideaId: option.id))
        } catch { barError = describe(error) }
    }

    private func linkMacPile(_ option: PickOption, create: Bool) async {
        guard let noteId = activeMac?.noteId else { return }
        do {
            let note = create
                ? try await state.client.createPileForNote(noteId: noteId, name: option.name)
                : try await state.client.addPileToNote(noteId: noteId, pileId: option.id)
            refreshMacPills(from: note)
        } catch { barError = describe(error) }
    }

    private func unlinkMacPile(_ option: PickOption) async {
        guard let noteId = activeMac?.noteId else { return }
        do {
            refreshMacPills(from: try await state.client.removePileFromNote(
                noteId: noteId, pileId: option.id))
        } catch { barError = describe(error) }
    }

    private func dismissMacBar() {
        Task { await flushMacTake() }
        activeMac = nil
        barTake = ""
        savedBarTake = ""
        barIdeas = []
        barPiles = []
        barError = nil
    }

    @ViewBuilder
    private var macHighlightBar: some View {
        if let activeMac {
            VStack(alignment: .leading, spacing: DS.Space.sm) {
                HStack(spacing: DS.Space.sm) {
                    Text("Highlighted")
                        .font(DS.ui(DS.FontSize.md, weight: .semibold))
                        .foregroundStyle(DS.ink)
                        .lineLimit(2)
                    Spacer()
                    if canUndoHighlightWithKeyboard(isNew: activeMac.isNew) {
                        Button("Undo", role: .destructive) {
                            Task { await deleteMacActiveHighlight() }
                        }
                        .keyboardShortcut("z", modifiers: .command)
                        .disabled(barTakeFocused)
                    } else {
                        Button("Delete", role: .destructive) {
                            Task { await deleteMacActiveHighlight() }
                        }
                    }
                    if activeMac.noteId != nil {
                        Button("Note") { openMacActiveNote() }
                    }
                    Button(looseEndsHighlight.isSent ? "In Loose Ends — undo" : "Loose Ends") {
                        if let article { toggleLooseEndsHighlight(article, text: activeMac.anchor.text) }
                    }
                    .disabled(looseEndsHighlight.isBusy || article == nil)
                    .accessibilityLabel(
                        looseEndsHighlight.isSent
                            ? "In Loose Ends — undo" : "Send highlight to Loose Ends")
                    Button("Done") { dismissMacBar() }
                }
                Text("“\(activeMac.anchor.text)”")
                    .font(DS.reading(DS.FontSize.sm))
                    .italic()
                    .foregroundStyle(DS.muted)
                    .lineLimit(2)
                if activeMac.noteId != nil {
                    TextField("Write a take…", text: $barTake, axis: .vertical)
                        .focused($barTakeFocused)
                        .textFieldStyle(.roundedBorder)
                        .lineLimit(1...4)
                        .onChange(of: barTake) { _, _ in scheduleMacTakeSave() }
                    PillEditor(
                        placeholder: "Add an idea…", tint: DS.accentSoft,
                        selected: $barIdeas,
                        load: { q in
                            let ideas: [Idea] = (try? await state.client.autocompleteIdeas(q)) ?? []
                            return ideas.compactMap { idea in
                                idea._id.map { PickOption(id: $0, name: idea.name ?? "") }
                            }
                        },
                        onAdd: { opt in Task { await linkMacIdea(opt, create: false) } },
                        onRemove: { opt in Task { await unlinkMacIdea(opt) } },
                        onCreateNew: { name in
                            Task { await linkMacIdea(PickOption(id: "", name: name), create: true) }
                        })
                    PillEditor(
                        placeholder: "Add a pile…", tint: DS.pileSoft,
                        selected: $barPiles,
                        load: { q in
                            let piles: [Pile] = (try? await state.client.autocompletePiles(q)) ?? []
                            return piles.compactMap { pile in
                                pile._id.map { PickOption(id: $0, name: pile.name ?? "") }
                            }
                        },
                        onAdd: { opt in Task { await linkMacPile(opt, create: false) } },
                        onRemove: { opt in Task { await unlinkMacPile(opt) } },
                        onCreateNew: { name in
                            Task { await linkMacPile(PickOption(id: "", name: name), create: true) }
                        },
                        pileLabels: true)
                }
                if let barError {
                    Text(barError)
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.danger)
                }
            }
            .padding(DS.Space.lg)
            .background(DS.surface)
            .overlay(Rectangle().fill(DS.hairline).frame(height: 1), alignment: .top)
        }
    }
    #endif

    private func currentProgress() -> Double {
        ReaderProgressRecovery.fraction(
            scrollOffset: Double(bodyOffset),
            contentHeight: Double(bodyHeight),
            viewportHeight: Double(viewportHeight))
    }

    private func capturePositionSnapshot() {
        guard restored else { return }
        #if os(macOS)
        guard selectedMacNote == nil else { return }
        #endif
        let progress = currentProgress()
        let snapshot = ArticlePositionSync.PositionSnapshot(
            anchorText: ArticlePositionSync.topAnchorText(
                in: plainText, progress: progress),
            progress: progress,
            capturedAt: Date())
        positionSnapshot = snapshot
        progressDirty = true
        writeLocalPosition(StoredLocalPosition(
            anchorText: snapshot.anchorText,
            progress: snapshot.progress,
            updatedAt: Int64((snapshot.capturedAt.timeIntervalSince1970 * 1_000).rounded())))
    }

    private func trackReadPosition() {
        guard restored else { return }
        let progress = currentProgress()
        if player?.isPlaying == true {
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
        guard let snapshotProgress = positionSnapshot?.progress,
              abs(snapshotProgress - lastSentProgress) >= 0.01 else { return }
        let wait = 2 - Date().timeIntervalSince(lastSentAt)
        if wait <= 0 {
            reportSnapshot()
        } else if reportTask == nil {
            reportTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                reportTask = nil
                if progressDirty { reportSnapshot() }
            }
        }
    }

    private func reportSnapshot() {
        guard let report = ArticlePositionSync.snapshotToReport(positionSnapshot)
        else { return }
        lastSentProgress = report.progress
        lastSentAt = Date()
        progressDirty = false
        writeLocalPosition(StoredLocalPosition(
            anchorText: report.anchorText, progress: report.progress,
            updatedAt: Int64((report.updatedAt.timeIntervalSince1970 * 1_000).rounded())))
        let client = state.client
        Task {
            _ = try? await client.updateArticlePosition(
                id: articleId,
                .init(
                    source: "read", updatedAt: report.updatedAt,
                    anchorText: report.anchorText, progress: report.progress))
        }
    }

    private func flushReadPosition() {
        guard restored else { return }
        if player?.isPlaying == true
            || (suppressReadReportsUntil.map { Date() < $0 } ?? false) {
            if progressDirty { reportSnapshot() }
            return
        }
        if positionSnapshot == nil { capturePositionSnapshot() }
        if progressDirty,
           let progress = positionSnapshot?.progress,
           abs(progress - lastSentProgress) >= 0.01 {
            reportSnapshot()
        }
    }

    private func flushPositionBeforeNavigate() {
        capturePositionSnapshot()
        if progressDirty { reportSnapshot() }
    }
}

#if os(macOS)
private struct ActiveMacHighlight {
    var highlight: ArticleHighlight
    var noteId: String?
    var anchor: HighlightAnchor
    var isNew: Bool
}

private struct MacNoteSheetItem: Identifiable {
    var id: String
}

private struct MacBodyMark {
    var id: String
    var noteId: String?
    var range: NSRange
}

private struct MacBuiltBody {
    var plain: String
    var marks: [MacBodyMark]
    var revision: Int
}

private final class MacArticleNSTextView: NSTextView {
    var onMouseUp: (() -> Void)?

    override var intrinsicContentSize: NSSize {
        guard let layoutManager, let textContainer else {
            return super.intrinsicContentSize
        }
        layoutManager.ensureLayout(for: textContainer)
        let used = layoutManager.usedRect(for: textContainer)
        return NSSize(
            width: NSView.noIntrinsicMetric,
            height: ceil(used.height + textContainerInset.height * 2))
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        invalidateIntrinsicContentSize()
    }

    override func mouseUp(with event: NSEvent) {
        super.mouseUp(with: event)
        onMouseUp?()
    }
}

private struct MacArticleBodyView: NSViewRepresentable {
    var built: MacBuiltBody
    var onOpenMark: (MacBodyMark) -> Void
    var onSelection: (NSRange) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeNSView(context: Context) -> MacArticleNSTextView {
        let textView = MacArticleNSTextView()
        textView.delegate = context.coordinator
        textView.isEditable = false
        textView.isSelectable = true
        textView.isRichText = true
        textView.drawsBackground = false
        textView.textContainerInset = .zero
        textView.textContainer?.lineFragmentPadding = 0
        textView.textContainer?.widthTracksTextView = true
        textView.isHorizontallyResizable = false
        textView.isVerticallyResizable = true
        textView.autoresizingMask = [.width]
        textView.minSize = NSSize(width: 0, height: 0)
        textView.maxSize = NSSize(
            width: CGFloat.greatestFiniteMagnitude,
            height: CGFloat.greatestFiniteMagnitude)
        textView.linkTextAttributes = [
            .foregroundColor: NSColor.labelColor,
            .underlineStyle: 0,
            .cursor: NSCursor.pointingHand,
        ]
        textView.onMouseUp = { [weak textView] in
            guard let textView else { return }
            context.coordinator.parent.onSelection(textView.selectedRange())
        }
        context.coordinator.apply(built, to: textView)
        return textView
    }

    func updateNSView(_ textView: MacArticleNSTextView, context: Context) {
        context.coordinator.parent = self
        textView.onMouseUp = { [weak textView] in
            guard let textView else { return }
            context.coordinator.parent.onSelection(textView.selectedRange())
        }
        context.coordinator.apply(built, to: textView)
    }

    func sizeThatFits(
        _ proposal: ProposedViewSize, nsView: MacArticleNSTextView,
        context: Context
    ) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0,
              let layoutManager = nsView.layoutManager,
              let textContainer = nsView.textContainer else { return nil }
        if abs(nsView.frame.width - width) > 0.5 {
            nsView.setFrameSize(NSSize(
                width: width, height: max(nsView.frame.height, 1)))
        }
        layoutManager.ensureLayout(for: textContainer)
        let used = layoutManager.usedRect(for: textContainer)
        return CGSize(
            width: width,
            height: ceil(used.height + nsView.textContainerInset.height * 2))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MacArticleBodyView
        private var appliedRevision: Int?

        init(parent: MacArticleBodyView) {
            self.parent = parent
        }

        func apply(_ built: MacBuiltBody, to textView: NSTextView) {
            guard appliedRevision != built.revision else { return }
            appliedRevision = built.revision
            let selection = textView.selectedRange()
            textView.textStorage?.setAttributedString(Self.attributed(built))
            let maxLocation = (built.plain as NSString).length
            let location = min(selection.location, maxLocation)
            let length = min(selection.length, maxLocation - location)
            textView.setSelectedRange(NSRange(location: location, length: length))
            textView.invalidateIntrinsicContentSize()
        }

        func textView(
            _ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int
        ) -> Bool {
            guard let id = link as? String,
                  let mark = parent.built.marks.first(where: { $0.id == id }),
                  decideMarkClick(
                      hasHighlight: true,
                      selectionCollapsed: textView.selectedRange().length == 0) == .openBar
            else { return false }
            parent.onOpenMark(mark)
            return true
        }

        private static func attributed(_ built: MacBuiltBody) -> NSAttributedString {
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = 8
            paragraph.paragraphSpacing = 20
            let font = NSFont(name: "IowanOldStyle-Roman", size: 20)
                ?? NSFont.systemFont(ofSize: 20)
            let result = NSMutableAttributedString(
                string: built.plain,
                attributes: [
                    .font: font,
                    .foregroundColor: NSColor.labelColor,
                    .paragraphStyle: paragraph,
                ])
            let markColor = NSColor(name: nil) { appearance in
                appearance.bestMatch(from: [.darkAqua, .vibrantDark]) == nil
                    ? NSColor(srgbRed: 246 / 255, green: 245 / 255, blue: 203 / 255, alpha: 1)
                    : NSColor(srgbRed: 70 / 255, green: 66 / 255, blue: 31 / 255, alpha: 1)
            }
            for mark in built.marks {
                result.addAttributes([
                    .backgroundColor: markColor,
                    .link: mark.id as NSString,
                ], range: mark.range)
            }
            return result
        }
    }
}
#endif

private struct MacReaderScrollMetrics: Equatable {
    var offset: CGFloat = 0
    var height: CGFloat = 0
}

private struct MacReaderScrollKey: PreferenceKey {
    static var defaultValue = MacReaderScrollMetrics()
    static func reduce(
        value: inout MacReaderScrollMetrics, nextValue: () -> MacReaderScrollMetrics
    ) {
        value = nextValue()
    }
}

private struct MacReaderHeaderFrameKey: PreferenceKey {
    static var defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        value = nextValue()
    }
}
#endif
