/// Which rendered TTS chunks a status poll should append to the
/// live listen queue (#472).
///
/// A chunk index counts as handed off for the whole queue
/// generation once it has been enqueued, whether it is still
/// waiting in the queue or has already played. Polls must never
/// re-append a finished chunk, and must never append chunks
/// before the generation's start (a seek forward must not queue
/// the skipped beginning behind the end). A generation starts at
/// each queue rebuild: initial play, seek, or failed-item rebuild.
public enum ListenReadyPlaybackAction: Equatable, Sendable {
    case togglePreparedPlayer
    case preparePlayer
    case startRender
}

public enum ListenQueuePlan {
    /// How Listen should proceed for the render's readiness and
    /// whether an AVQueuePlayer has been built yet (#512).
    public static func readyPlaybackAction(
        isReady: Bool,
        hasPlayer: Bool
    ) -> ListenReadyPlaybackAction {
        guard isReady else { return .startRender }
        return hasPlayer ? .togglePreparedPlayer : .preparePlayer
    }

    /// Whether a queue snapshot taken when an item finishes has
    /// another item to play. AVQueuePlayer may still report the
    /// finished item as current, so it never counts as "next".
    public static func hasItemAfterFinished(
        queueItemIDs: [ObjectIdentifier],
        finishedID: ObjectIdentifier
    ) -> Bool {
        queueItemIDs.contains { $0 != finishedID }
    }
    /// Error to surface for a failed render (#601): a failure
    /// with ready chunks is partial — playback can continue on
    /// what rendered, so the error rides alongside the ready
    /// state for the UI to show with Retry, instead of replacing
    /// it. A failure with no chunks is total and has no partial
    /// error (the failed phase carries it). Other statuses clear it.
    public static func partialRenderError(
        status: String?, error: String?, hasChunks: Bool
    ) -> String? {
        guard status == "failed", hasChunks else { return nil }
        return error ?? "Render failed."
    }

    /// Indices to append, in playback order: ready chunks at or
    /// after `queueStartIndex` that were never handed to this
    /// queue generation.
    public static func chunksToAppend(
        readyIndices: [Int],
        queuedOrPlayed: Set<Int>,
        queueStartIndex: Int
    ) -> [Int] {
        var seen = Set<Int>()
        return readyIndices
            .filter { $0 >= queueStartIndex && !queuedOrPlayed.contains($0) }
            .sorted()
            .filter { seen.insert($0).inserted }
    }
}
