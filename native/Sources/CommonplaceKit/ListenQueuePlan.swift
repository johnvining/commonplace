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
public enum ListenQueuePlan {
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
