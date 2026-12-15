import AVFoundation
import CommonplaceKit
import MediaPlayer
import SwiftUI

/// Listening player for a saved article (read-later TTS).
///
/// The iOS tree has no Read Later article screen yet (ReadView is the
/// work-notes page), so this is the self-contained start-playing
/// path: drop `ArticleListenView` into the future article reader,
/// constructed with the shared APIClient, the article id, and a
/// title. It fetches render status, starts a render if needed
/// (idempotent server-side), polls until ready, then streams the
/// cached audio with AVPlayer.
///
/// Auth: the audio endpoint requires the session `jwt` cookie. A
/// bare AVPlayerItem sends no cookies, so the asset is built with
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
    @Published private(set) var currentTime: Double = 0
    @Published private(set) var duration: Double = 0
    @Published private(set) var rate: Float = 1
    @Published private(set) var mock = false
    /// Word timings for highlight-as-it-reads in the future reader.
    @Published private(set) var words: [APIClient.ArticleTtsWord] = []
    @Published private(set) var currentWordIndex: Int?

    private let client: APIClient
    private let articleId: String
    private let title: String
    private var player: AVPlayer?
    private var timeObserver: Any?
    private var pollTask: Task<Void, Never>?
    private var resumePosition: Double = 0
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

    /// Fetch status without starting a render (call on appear). If
    /// audio is already cached, the player is ready to resume.
    func load() async {
        guard phase == .idle else { return }
        do {
            let status = try await client.articleTts(id: articleId)
            apply(status)
            if status.status == "ready" {
                await prepare(status)
            } else if status.status == "queued" || status.status == "rendering" {
                phase = .rendering
                poll()
            }
        } catch {
            phase = .failed("Could not load listening status.")
        }
    }

    /// The Listen button: start (or resume) playback, rendering first
    /// if there is no cached audio yet.
    func listen() async {
        if phase == .ready {
            togglePlayPause()
            return
        }
        if phase == .rendering { return }
        phase = .rendering
        do {
            let status = try await client.startArticleTts(id: articleId)
            apply(status)
            if status.status == "ready" {
                await prepare(status)
                play()
            } else if status.status == "failed" {
                phase = .failed(status.error ?? "Render failed.")
            } else {
                poll(playWhenReady: true)
            }
        } catch {
            phase = .failed("Could not start the render.")
        }
    }

    func togglePlayPause() {
        guard let player else { return }
        if isPlaying {
            player.pause()
            isPlaying = false
            savePosition()
            updateNowPlaying()
        } else {
            play()
        }
    }

    func seek(to seconds: Double) {
        guard let player else { return }
        let target = min(max(0, seconds), duration > 0 ? duration : seconds)
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600))
        currentTime = target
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
        mock = status.mock
        if let seconds = status.durationSeconds, seconds > 0 {
            duration = seconds
        }
        resumePosition = status.positionSeconds
    }

    private func poll(playWhenReady: Bool = false) {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                guard let self, !Task.isCancelled else { return }
                guard let status = try? await self.client.articleTts(id: self.articleId)
                else { continue }
                self.apply(status)
                if status.status == "ready" {
                    await self.prepare(status)
                    if playWhenReady { self.play() }
                    return
                }
                if status.status == "failed" {
                    self.phase = .failed(status.error ?? "Render failed.")
                    return
                }
            }
        }
    }

    private func prepare(_ status: APIClient.ArticleTts) async {
        if player == nil {
            let url = client.articleTtsAudioURL(id: articleId)
            let asset = AVURLAsset(
                url: url,
                options: [AVURLAssetHTTPCookiesKey: client.articleTtsAudioCookies(id: articleId)]
            )
            let item = AVPlayerItem(asset: asset)
            let avPlayer = AVPlayer(playerItem: item)
            avPlayer.automaticallyWaitsToMinimizeStalling = true
            player = avPlayer
            installTimeObserver(avPlayer)
            installRemoteCommands()
            NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime,
                object: item,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor in
                    self?.isPlaying = false
                    self?.savePosition(0)
                    self?.updateNowPlaying()
                }
            }
            if resumePosition > 5, duration == 0 || resumePosition < duration - 5 {
                avPlayer.seek(to: CMTime(seconds: resumePosition, preferredTimescale: 600))
                currentTime = resumePosition
            }
        }
        if let alignment = try? await client.articleTtsAlignment(id: articleId) {
            words = alignment.words
            if duration == 0 { duration = alignment.duration }
        }
        phase = .ready
    }

    private func play() {
        guard let player else { return }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio)
        try? session.setActive(true)
        #endif
        player.playImmediately(atRate: rate)
        isPlaying = true
        updateNowPlaying()
    }

    private func installTimeObserver(_ avPlayer: AVPlayer) {
        let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
        timeObserver = avPlayer.addPeriodicTimeObserver(forInterval: interval, queue: .main) {
            [weak self] time in
            Task { @MainActor in
                guard let self else { return }
                self.currentTime = time.seconds
                if self.duration == 0,
                   let itemDuration = self.player?.currentItem?.duration.seconds,
                   itemDuration.isFinite, itemDuration > 0 {
                    self.duration = itemDuration
                }
                self.currentWordIndex = self.wordIndex(at: time.seconds)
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
                .disabled(player.phase == .rendering)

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
