import AVFoundation
import CommonplaceKit
import MediaPlayer
import SwiftUI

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
/// NOT COMPILED in the environment where this was written (no Xcode
/// on the mini): syntax/API-reviewed only. First build may need
/// small fixes.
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
    @Published private(set) var mock = false
    /// Word timings for highlight-as-it-reads in the future reader.
    /// While rendering these cover only the chunks ready so far.
    @Published private(set) var words: [APIClient.ArticleTtsWord] = []
    @Published private(set) var currentWordIndex: Int?

    private let client: APIClient
    private let articleId: String
    private let title: String
    private var player: AVQueuePlayer?
    private var timeObserver: Any?
    private var pollTask: Task<Void, Never>?
    private var chunks: [APIClient.ArticleTtsChunk] = []
    private var queuedChunkIndices: Set<Int> = []
    private var itemChunks: [AVPlayerItem: APIClient.ArticleTtsChunk] = [:]
    private var legacyReady = false
    private var status = "none"
    private var resumePosition: Double = 0
    private var wantPlayAt: Double?
    private var alignmentForChunksReady = -1
    private var lastPositionSave = Date.distantPast
    private var remoteCommandsInstalled = false

    init(client: APIClient, articleId: String, title: String) {
        self.client = client
        self.articleId = articleId
        self.title = title
    }

    deinit {
        pollTask?.cancel()
        if let timeObserver, let player {
            player.removeTimeObserver(timeObserver)
        }
    }

    private var renderedSeconds: Double {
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
        if phase == .ready, player != nil {
            play()
            return
        }
        if status == "queued" || status == "rendering" {
            wantPlayAt = min(resumePosition, renderedSeconds)
            if renderedSeconds > (wantPlayAt ?? 0) {
                let at = wantPlayAt ?? 0
                wantPlayAt = nil
                seek(to: at)
                play()
            } else {
                isWaiting = true
                poll()
            }
            return
        }
        phase = .rendering
        wantPlayAt = resumePosition > 5 ? resumePosition : 0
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
        guard let player else {
            Task { await listen() }
            return
        }
        if isPlaying {
            player.pause()
            isPlaying = false
            savePosition()
            updateNowPlaying()
        } else {
            play()
        }
    }

    /// Seek in global article seconds, within the rendered portion.
    func seek(to seconds: Double) {
        let target = min(max(0, seconds), max(0, renderedSeconds - 0.05))
        currentTime = target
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
        queuedChunkIndices = []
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
        if isPlaying {
            player?.rate = newRate
        }
        updateNowPlaying()
    }

    // MARK: - Internals

    private func apply(_ status: APIClient.ArticleTts) {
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
            // Append newly rendered chunks to a live queue.
            if player != nil {
                for chunk in chunks where !queuedChunkIndices.contains(chunk.index) {
                    enqueue(chunk)
                }
            }
        }
    }

    private func maybeStartWantedPlayback() {
        guard let at = wantPlayAt else { return }
        if renderedSeconds > at {
            wantPlayAt = nil
            isWaiting = false
            phase = .ready
            seek(to: at)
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
        installRemoteCommands()
        return queue
    }

    private func makeItem(url: URL, cookies: [HTTPCookie]) -> AVPlayerItem {
        let asset = AVURLAsset(
            url: url,
            options: [AVURLAssetHTTPCookiesKey: cookies])
        let item = AVPlayerItem(asset: asset)
        NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.itemDidFinish(item)
            }
        }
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
        queuedChunkIndices.insert(chunk.index)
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
        let finishedChunk = itemChunks[item]
        itemChunks[item] = nil
        if let finishedChunk {
            queuedChunkIndices.remove(finishedChunk.index)
        }
        // AVQueuePlayer advances on its own when a next item exists.
        if !queue.items().isEmpty {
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
            currentTime = 0
            savePosition(0)
        }
        updateNowPlaying()
    }

    private func play() {
        let queue = ensurePlayer()
        if queue.items().isEmpty {
            if legacyReady {
                enqueueLegacyFullAudio()
                if resumePosition > 5,
                   duration == 0 || resumePosition < duration - 5 {
                    queue.seek(
                        to: CMTime(
                            seconds: resumePosition,
                            preferredTimescale: 600))
                    currentTime = resumePosition
                }
            } else if !chunks.isEmpty {
                // Queue from the resume chunk onward.
                seek(to: currentTime > 0 ? currentTime : resumePosition)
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
        queue.playImmediately(atRate: rate)
        isPlaying = true
        isWaiting = false
        updateNowPlaying()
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
        lastPositionSave = Date()
        let position = override ?? currentTime
        let client = self.client
        let articleId = self.articleId
        Task {
            _ = try? await client.putArticleTtsPosition(
                id: articleId, positionSeconds: position)
        }
    }

    // MARK: - Lock screen / Control Center

    private func installRemoteCommands() {
        guard !remoteCommandsInstalled else { return }
        remoteCommandsInstalled = true
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.play() }
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                if self?.isPlaying == true { self?.togglePlayPause() }
            }
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.togglePlayPause() }
            return .success
        }
        center.skipForwardCommand.preferredIntervals = [15]
        center.skipForwardCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.skip(by: 15) }
            return .success
        }
        center.skipBackwardCommand.preferredIntervals = [15]
        center.skipBackwardCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.skip(by: -15) }
            return .success
        }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent
            else { return .commandFailed }
            Task { @MainActor in self?.seek(to: event.positionTime) }
            return .success
        }
    }

    private func updateNowPlaying() {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? Double(rate) : 0,
        ]
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}

/// Minimal player bar for the future article reader. Uses the app
/// design tokens; restyle freely when the reader screen lands.
struct ArticleListenView: View {
    @ObservedObject var player: ArticleListenPlayer
    @State private var scrubbing: Double?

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
        }
        .task { await player.load() }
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
