import CommonplaceKit
import SwiftUI

func listenClock(_ seconds: Double) -> String {
    guard seconds.isFinite, seconds >= 0 else { return "0:00" }
    let total = Int(seconds)
    let hours = total / 3600
    let minutes = (total % 3600) / 60
    let rest = total % 60
    return hours > 0
        ? String(format: "%d:%02d:%02d", hours, minutes, rest)
        : String(format: "%d:%02d", minutes, rest)
}

/// Header Listen control: starts the (on-demand) render and
/// playback, or toggles play/pause once audio exists. The full
/// transport lives in the pinned mini-player below.
struct ListenHeaderControl: View {
    @ObservedObject var player: ArticleListenPlayer

    var body: some View {
        switch player.phase {
        case .ready:
            Button { player.togglePlayPause() } label: {
                Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(RDS.background)
                    .frame(width: 40, height: 40)
                    .background(RDS.ink, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
        case .rendering:
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(preparingLabel)
                    .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                    .lineLimit(1)
            }
            .accessibilityLabel(preparingLabel)
        case .failed:
            Button { Task { await player.listen() } } label: {
                Label("Retry listen", systemImage: "arrow.clockwise")
            }
            .buttonStyle(ReaderButtonStyle())
        case .idle:
            Button { Task { await player.listen() } } label: {
                Label("Listen", systemImage: "play.fill")
            }
            .buttonStyle(ReaderButtonStyle())
            .accessibilityLabel("Listen to this article")
        }
    }

    private var preparingLabel: String {
        let base = player.mock ? "Preparing mock audio…" : "Preparing audio…"
        if let total = player.lastStatus?.chunksTotal, total > 1 {
            return "\(base) \(player.lastStatus?.chunksReady ?? 0)/\(total)"
        }
        return base
    }
}

/// Mini-player pinned to the bottom of the reader whenever audio
/// is loaded, so pause is reachable at any scroll depth. All
/// state is the player's; the lock screen shows the same thing.
struct ListenMiniPlayer: View {
    @ObservedObject var player: ArticleListenPlayer
    /// Mark this moment (#482): the reader turns it into a note
    /// with the surrounding spoken words. Nil hides the button.
    var onMark: (() -> Void)? = nil
    /// Playlist track controls. Nil hides them for single-article playback.
    var onPrevious: (() -> Void)? = nil
    var onNext: (() -> Void)? = nil
    var canPrevious: Bool = true
    var canNext: Bool = true
    @State private var scrubbing: Double?

    private var seekMax: Double {
        let rendered = player.renderedSeconds
        // While rendering, only the rendered portion is seekable.
        if player.isRendering { return max(rendered, 1) }
        return max(player.duration, rendered, 1)
    }

    var body: some View {
        if player.isLoaded || player.isPlaying || player.isWaiting {
            VStack(alignment: .leading, spacing: 6) {
                statusLine
                Slider(
                    value: Binding(
                        get: { scrubbing ?? player.currentTime },
                        set: { scrubbing = $0 }
                    ),
                    in: 0...seekMax,
                    onEditingChanged: { editing in
                        if !editing, let target = scrubbing {
                            player.seek(to: target)
                            scrubbing = nil
                        }
                    }
                )
                .tint(RDS.ink)
                .accessibilityLabel("Seek")
                ZStack {
                    HStack(spacing: 10) {
                        Text(listenClock(scrubbing ?? player.currentTime))
                            .font(RDS.ui(12)).foregroundStyle(RDS.muted).monospacedDigit()
                        Spacer()
                        Menu {
                            ForEach(ArticleListenPlayer.speeds, id: \.self) { speed in
                                Button("\(speed, specifier: "%g")x") {
                                    player.setRate(speed)
                                }
                            }
                        } label: {
                            Text("\(player.rate, specifier: "%g")x")
                                .font(RDS.ui(12, weight: .medium))
                                .foregroundStyle(RDS.ink)
                                .lineLimit(1)
                        }
                        .accessibilityLabel("Playback speed")
                        Text(remainingLabel)
                            .font(RDS.ui(12)).foregroundStyle(RDS.muted).monospacedDigit()
                    }
                    HStack(spacing: onPrevious == nil && onNext == nil ? 18 : 12) {
                        if let onPrevious {
                            Button(action: onPrevious) {
                                Image(systemName: "backward.end.fill")
                                    .font(.system(size: 16))
                                    .foregroundStyle(RDS.ink)
                            }
                            .buttonStyle(.plain)
                            .disabled(!canPrevious)
                            .opacity(canPrevious ? 1 : 0.35)
                            .accessibilityLabel("Previous article")
                        }
                        Button { player.skip(by: -15) } label: {
                            Image(systemName: "gobackward.15")
                                .font(.system(size: 17))
                                .foregroundStyle(RDS.ink)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Back 15 seconds")
                        Button { player.togglePlayPause() } label: {
                            Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(RDS.background)
                                .frame(width: 38, height: 38)
                                .background(RDS.ink, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
                        Button { player.skip(by: 15) } label: {
                            Image(systemName: "goforward.15")
                                .font(.system(size: 17))
                                .foregroundStyle(RDS.ink)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Forward 15 seconds")
                        if let onNext {
                            Button(action: onNext) {
                                Image(systemName: "forward.end.fill")
                                    .font(.system(size: 16))
                                    .foregroundStyle(RDS.ink)
                            }
                            .buttonStyle(.plain)
                            .disabled(!canNext)
                            .opacity(canNext ? 1 : 0.35)
                            .accessibilityLabel("Next article")
                        }
                        if let onMark {
                            Button { onMark() } label: {
                                Image(systemName: "bookmark")
                                    .font(.system(size: 16))
                                    .foregroundStyle(RDS.ink)
                            }
                            .buttonStyle(.plain)
                            .disabled(player.words.isEmpty)
                            .opacity(player.words.isEmpty ? 0.35 : 1)
                            .accessibilityLabel("Mark this moment")
                        }
                    }
                }
                .frame(height: 38)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.14), radius: 16, y: 4)
        }
    }

    private var remainingLabel: String {
        let total = player.duration
        guard total > 0 else { return "0:00" }
        return "-\(listenClock(max(0, total - (scrubbing ?? player.currentTime))))"
    }

    @ViewBuilder
    private var statusLine: some View {
        if let error = player.renderError {
            // Partial failure (#601): error + Retry, agreeing
            // with the queue row's "Retry audio" state.
            HStack(spacing: 8) {
                Text(error).font(RDS.ui(12)).foregroundStyle(RDS.danger).lineLimit(2)
                Button("Retry") { Task { await player.retryRender() } }
                    .font(RDS.ui(12, weight: .medium))
                    .buttonStyle(.plain)
            }
        } else if let error = player.playbackError {
            Text(error).font(RDS.ui(12)).foregroundStyle(RDS.danger)
        } else if player.isWaiting {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(player.isRendering ? "Preparing the next chunk…" : "Preparing audio…")
                    .font(RDS.ui(12)).foregroundStyle(RDS.muted)
            }
        } else if player.isBuffering {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text("Buffering…").font(RDS.ui(12)).foregroundStyle(RDS.muted)
            }
        } else if player.mock {
            Text("Mock audio — no API key on server")
                .font(RDS.ui(12)).foregroundStyle(RDS.muted)
        }
    }
}

/// The article body while listening: paints the spoken word from
/// the alignment, reports its frame so the page can follow, and
/// turns taps on words into seeks. Word-to-body mapping runs off
/// the main actor so a long article never hitches scroll.
struct ListeningBodyView: View {
    @ObservedObject var player: ArticleListenPlayer
    let built: BuiltArticleBody
    let bodyKey: Int
    let clearSelectionSignal: Int
    /// Page scroll offset, for paused scroll-to-audio sync.
    var scrollOffset: CGFloat = 0
    var onSettledSelection: (HighlightAnchor?) -> Void
    var onTapNote: (BodyMark) -> Void
    var onCurrentWordFrame: (CGRect, CGFloat) -> Void
    var onJumpToFraction: ((CGFloat) -> Void)? = nil

    @State private var mapping: [HighlightRange?] = []
    /// The body/words key `mapping` was built for. Rebuilds
    /// (images landing swap alt text for one attachment char,
    /// shifting every later offset) must never paint through a
    /// mapping computed for the previous plain text — that
    /// painted words far from the voice and scrolled to them.
    @State private var mappingKey = ""
    @State private var scrollSyncSignal = 0
    @State private var lastSyncedOffset: CGFloat?

    private var currentMappingKey: String {
        "\(bodyKey)|\(player.words.count)|\(player.lastStatus?.introText ?? "")"
    }

    private var currentRange: NSRange? {
        guard mappingKey == currentMappingKey,
              let index = player.currentWordIndex,
              index < mapping.count, let range = mapping[index],
              range.end <= built.plain.count else { return nil }
        let start = built.plain.index(built.plain.startIndex, offsetBy: range.start)
        let end = built.plain.index(built.plain.startIndex, offsetBy: range.end)
        return NSRange(start..<end, in: built.plain)
    }

    var body: some View {
        ArticleBodyView(
            built: built,
            clearSelectionSignal: clearSelectionSignal,
            currentWordRange: currentRange,
            onSettledSelection: onSettledSelection,
            onTapNote: onTapNote,
            onTapSeek: { utf16 in seekTapped(utf16) },
            scrollSyncSignal: scrollSyncSignal,
            onScrolledToCharacter: { utf16 in syncToScrolledCharacter(utf16) },
            onCurrentWordFrame: { rect, fraction in
                if player.isPlaying { onCurrentWordFrame(rect, fraction) }
            },
            onJumpToFraction: onJumpToFraction
        )
        .task(id: "\(Int(scrollOffset))|\(player.isPlaying)") {
            await syncAfterScrollSettles()
        }
        .task(id: currentMappingKey) {
            let key = currentMappingKey
            let words = player.words
            let text = built.plain
            let introText = player.lastStatus?.introText
            let built = await Task.detached(priority: .userInitiated) {
                mapTtsWordsToBody(words: words, bodyText: text, introText: introText)
            }.value
            if !Task.isCancelled {
                mapping = built
                mappingKey = key
            }
        }
    }

    /// While paused, a settled scroll moves the play position
    /// to the first word on screen, so pressing play reads from
    /// what you are looking at. The first settle after the body
    /// appears only sets the baseline, so opening an article at
    /// its saved reading spot never moves the audio on its own.
    private func syncAfterScrollSettles() async {
        if lastSyncedOffset == nil {
            lastSyncedOffset = scrollOffset
            return
        }
        guard !player.isPlaying, player.isLoaded else { return }
        try? await Task.sleep(nanoseconds: 550_000_000)
        if Task.isCancelled || player.isPlaying { return }
        if let last = lastSyncedOffset, abs(scrollOffset - last) > 24 {
            lastSyncedOffset = scrollOffset
            scrollSyncSignal += 1
        }
    }

    private func syncToScrolledCharacter(_ utf16Offset: Int) {
        guard mappingKey == currentMappingKey,
              !player.isPlaying, player.isLoaded,
              !player.words.isEmpty, !mapping.isEmpty else { return }
        let offset = charOffset(ofUTF16Offset: utf16Offset, in: built.plain)
        guard let index = ttsWordIndexForBodyOffset(mapping, charOffset: offset),
              index < player.words.count else { return }
        let target = player.words[index].start
        if abs(target - player.currentTime) > 1 {
            player.seek(to: target)
            player.savePositionNow()
        }
    }

    private func seekTapped(_ utf16Offset: Int) {
        guard mappingKey == currentMappingKey,
              !player.words.isEmpty, !mapping.isEmpty else { return }
        let offset = charOffset(ofUTF16Offset: utf16Offset, in: built.plain)
        var best: (index: Int, distance: Int)?
        for (index, range) in mapping.enumerated() {
            guard let range else { continue }
            let distance: Int
            if offset >= range.start && offset < range.end {
                distance = 0
            } else {
                distance = min(abs(offset - range.start), abs(offset - range.end))
            }
            if best == nil || distance < best!.distance {
                best = (index, distance)
            }
            if distance == 0 { break }
        }
        guard let hit = best, hit.distance <= 40,
              hit.index < player.words.count else { return }
        player.seek(to: player.words[hit.index].start)
        if !player.isPlaying { player.togglePlayPause() }
    }
}
