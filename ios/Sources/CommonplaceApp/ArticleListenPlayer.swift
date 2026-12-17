import AVFoundation
import CommonplaceKit
import MediaPlayer
import SwiftUI
#if os(iOS)
import UIKit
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
            pause()
        } else {
            play()
        }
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
            seek(to: min(resumePosition, max(0, renderedSeconds - 0.05)))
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
    func seek(to seconds: Double) {
        let target = min(max(0, seconds), max(0, renderedSeconds - 0.05))
        currentTime = target
        currentWordIndex = wordIndex(at: target)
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
            // Finished articles restart from the top (web parity:
            // the saved position resets to 0 on ended).
            currentTime = 0
            resumePosition = 0
            currentWordIndex = nil
            isWaiting = false
            savePosition(0)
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
        add(center.playCommand) { $0.play() }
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
#endif
