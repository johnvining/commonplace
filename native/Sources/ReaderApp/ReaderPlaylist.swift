import CommonplaceKit
import SwiftUI

/// Continuous listening across the unread, audio-ready queue.
/// One controller owns the current single-article player, advances
/// when it finishes, and survives moving between the queue and the
/// reader. It deliberately knows nothing about CarPlay: the same
/// playlist can be driven from the phone UI and the lock screen.
@MainActor
final class ReaderPlaylistController: ObservableObject {
    @Published private(set) var items: [Article] = []
    @Published private(set) var currentIndex: Int?
    @Published private(set) var currentArticle: Article?
    @Published private(set) var currentPlayer: ArticleListenPlayer?
    @Published private(set) var isStarting = false
    @Published private(set) var errorMessage: String?

    private var client: APIClient?
    private var generation = 0

    var currentArticleId: String? {
        currentArticle?._id ?? currentPlayer?.nowPlayingArticleId
    }

    var canGoPrevious: Bool {
        guard let currentIndex else { return false }
        return currentIndex > 0 || (currentPlayer?.currentTime ?? 0) > 3
    }

    var canGoNext: Bool {
        guard let currentIndex else { return false }
        return currentIndex + 1 < items.count
    }

    /// Keep the queue current as articles and audio summaries load,
    /// without moving or dropping the article that is playing.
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

    func play(article: Article, in queue: [Article], client: APIClient) {
        updateQueue(queue)
        guard let index = items.firstIndex(where: { $0._id == article._id }) else { return }
        play(at: index, client: client)
    }

    func play(at index: Int, client: APIClient) {
        guard items.indices.contains(index) else { return }
        if index == currentIndex, let currentPlayer {
            currentPlayer.togglePlayPause()
            return
        }
        start(at: index, client: client, skipOnFailure: false)
    }

    func togglePlayPause(client: APIClient) {
        if let currentPlayer {
            currentPlayer.togglePlayPause()
        } else {
            playAll(client: client)
        }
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
        let player = currentPlayer
        player?.onFinished = nil
        player?.onNextTrack = nil
        player?.onPreviousTrack = nil
        player?.teardown()
        currentPlayer = nil
        currentIndex = nil
        currentArticle = nil
        isStarting = false
    }

    private func start(at index: Int, client: APIClient, skipOnFailure: Bool) {
        guard items.indices.contains(index), let articleId = items[index]._id else { return }
        self.client = client
        generation += 1
        let generation = self.generation
        let article = items[index]

        let oldPlayer = currentPlayer
        oldPlayer?.onFinished = nil
        oldPlayer?.onNextTrack = nil
        oldPlayer?.onPreviousTrack = nil
        oldPlayer?.teardown()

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
            let player = currentPlayer
            player?.onFinished = nil
            player?.onNextTrack = nil
            player?.onPreviousTrack = nil
            player?.teardown()
            currentPlayer = nil
            self.currentIndex = nil
            currentArticle = nil
            isStarting = false
        }
    }
}

/// The playlist transport shown at the bottom of the queue and
/// playlist screen while a playlist player exists.
struct ReaderPlaylistBar: View {
    @EnvironmentObject var playlist: ReaderPlaylistController
    var onOpenPlaylist: (() -> Void)? = nil

    var body: some View {
        if let article = playlist.currentArticle {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 8) {
                    Image(systemName: "music.note.list")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(RDS.accent)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(article.title ?? article.url)
                            .font(RDS.ui(13, weight: .semibold))
                            .foregroundStyle(RDS.ink)
                            .lineLimit(1)
                        if let index = playlist.currentIndex {
                            Text("Article \(index + 1) of \(playlist.items.count)")
                                .font(RDS.ui(11))
                                .foregroundStyle(RDS.muted)
                        }
                    }
                    Spacer()
                    if let onOpenPlaylist {
                        Button(action: onOpenPlaylist) {
                            Image(systemName: "list.bullet")
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Open playlist")
                    }
                    Button { playlist.stop() } label: {
                        Image(systemName: "xmark")
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop playlist")
                }
                if let error = playlist.errorMessage {
                    Text(error)
                        .font(RDS.ui(12))
                        .foregroundStyle(RDS.danger)
                }
                if let player = playlist.currentPlayer {
                    ListenMiniPlayer(
                        player: player,
                        onPrevious: { playlist.previous() },
                        onNext: { playlist.next() },
                        canPrevious: playlist.canGoPrevious,
                        canNext: playlist.canGoNext)
                } else if playlist.isStarting {
                    HStack(spacing: 7) {
                        ProgressView().controlSize(.small)
                        Text("Preparing audio…")
                            .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.14), radius: 16, y: 4)
        }
    }
}

/// Full playlist: every unread article with fully prepared audio,
/// in the same order as the unread queue.
struct ReaderPlaylistView: View {
    @EnvironmentObject var state: ReaderState
    @EnvironmentObject var playlist: ReaderPlaylistController
    @Environment(\.dismiss) private var dismiss
    var onOpenArticle: (String) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if playlist.items.isEmpty {
                    emptyState
                } else {
                    List {
                        summary
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: 8, leading: RDS.contentMargin, bottom: 8, trailing: RDS.contentMargin))
                        ForEach(Array(playlist.items.enumerated()), id: \.element.id) { index, article in
                            playlistRow(index: index, article: article)
                                .listRowBackground(
                                    index == playlist.currentIndex ? RDS.accentSoft : Color.clear)
                                .listRowSeparator(.hidden)
                                .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 4, trailing: 20))
                        }
                    }
                    .listStyle(.plain)
                    .rdsListContentMargin()
                    .scrollContentBackground(.hidden)
                }
            }
            .background(RDS.background)
            .navigationTitle("Listen playlist")
#if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .safeAreaInset(edge: .bottom) {
                ReaderPlaylistBar()
                    .padding(.horizontal, RDS.contentMargin)
                    .padding(.bottom, 10)
            }
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 10) {
            Image(systemName: "music.note.list")
                .font(.system(size: 30, weight: .light))
                .foregroundStyle(RDS.muted)
            Text("No ready audio yet")
                .font(RDS.reading(20, weight: .semibold))
                .foregroundStyle(RDS.ink)
            Text("Prepare audio from an unread article's menu. Once it says Audio ready, the article appears here automatically.")
                .font(RDS.ui(13))
                .foregroundStyle(RDS.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, RDS.contentMargin)
        .padding(.vertical, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var summary: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(playlistTitle)
                    .font(RDS.ui(15, weight: .semibold))
                    .foregroundStyle(RDS.ink)
                Text(summaryLine)
                    .font(RDS.ui(12))
                    .foregroundStyle(RDS.muted)
            }
            Spacer()
            Button {
                playlist.playAll(client: state.client)
            } label: {
                Label(playlist.currentPlayer?.isPlaying == true ? "Pause" : "Play all",
                      systemImage: playlist.currentPlayer?.isPlaying == true ? "pause.fill" : "play.fill")
            }
            .buttonStyle(ReaderButtonStyle())
        }
        .padding(.vertical, 10)
    }

    private var playlistTitle: String {
        "Unread with audio"
    }

    private var summaryLine: String {
        let count = "\(playlist.items.count) article\(playlist.items.count == 1 ? "" : "s")"
        let seconds = listenPlaylistDurationSeconds(playlist.items)
        if let duration = audioDurationLabel(seconds: seconds) {
            return "\(count) · \(duration)"
        }
        return count
    }

    private func playlistRow(index: Int, article: Article) -> some View {
        let isCurrent = index == playlist.currentIndex
        return HStack(alignment: .center, spacing: 12) {
            Button {
                playlist.play(at: index, client: state.client)
            } label: {
                HStack(alignment: .center, spacing: 12) {
                    ZStack {
                        if isCurrent {
                            Image(systemName: "waveform")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(RDS.accent)
                        } else {
                            Text("\(index + 1)")
                                .font(RDS.ui(13, weight: .medium))
                                .foregroundStyle(RDS.muted)
                                .monospacedDigit()
                        }
                    }
                    .frame(width: 28)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(article.title ?? article.url)
                            .font(RDS.reading(16, weight: isCurrent ? .semibold : .regular))
                            .foregroundStyle(RDS.ink)
                            .multilineTextAlignment(.leading)
                        Text(rowMeta(article))
                            .font(RDS.ui(12))
                            .foregroundStyle(RDS.muted)
                            .lineLimit(1)
                        if let fraction = listeningProgress(article), fraction > 0, fraction < 1 {
                            GeometryReader { geo in
                                ZStack(alignment: .leading) {
                                    RoundedRectangle(cornerRadius: 2).fill(RDS.hairline)
                                    RoundedRectangle(cornerRadius: 2).fill(RDS.accent)
                                        .frame(width: geo.size.width * fraction)
                                }
                            }
                            .frame(maxWidth: 280)
                            .frame(height: 3)
                        }
                    }
                    Spacer(minLength: 4)
                    Image(systemName: isCurrent && playlist.currentPlayer?.isPlaying == true
                          ? "pause.circle.fill" : "play.circle.fill")
                        .font(.system(size: 24))
                        .foregroundStyle(isCurrent ? RDS.accent : RDS.muted)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(isCurrent ? "Pause or resume \(article.title ?? "article")" : "Play from \(article.title ?? "article")")

            if let id = article._id {
                Button {
                    dismiss()
                    onOpenArticle(id)
                } label: {
                    Image(systemName: "book.pages")
                        .font(.system(size: 16))
                        .foregroundStyle(RDS.muted)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Open article")
            }
        }
        .padding(.vertical, 7)
        .overlay(alignment: .bottom) {
            Rectangle().fill(RDS.hairline).frame(height: 1)
        }
    }

    private func rowMeta(_ article: Article) -> String {
        var parts: [String] = []
        if let byline = article.byline, !byline.isEmpty { parts.append(byline) }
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
}

