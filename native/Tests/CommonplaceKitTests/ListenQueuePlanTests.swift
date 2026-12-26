import XCTest
@testable import CommonplaceKit

final class ListenQueuePlanTests: XCTestCase {
    // #601: failed-after-some-chunks keeps an error to show with
    // Retry; failed-with-none and non-failed statuses do not.
    func testPartialRenderError() {
        XCTAssertEqual(
            ListenQueuePlan.partialRenderError(
                status: "failed", error: "Chunk 3 failed.", hasChunks: true),
            "Chunk 3 failed.")
        XCTAssertEqual(
            ListenQueuePlan.partialRenderError(
                status: "failed", error: nil, hasChunks: true),
            "Render failed.")
        XCTAssertNil(ListenQueuePlan.partialRenderError(
            status: "failed", error: "Boom.", hasChunks: false))
        XCTAssertNil(ListenQueuePlan.partialRenderError(
            status: "rendering", error: nil, hasChunks: true))
        XCTAssertNil(ListenQueuePlan.partialRenderError(
            status: "ready", error: nil, hasChunks: true))
        XCTAssertNil(ListenQueuePlan.partialRenderError(
            status: nil, error: nil, hasChunks: true))
    }

    // Chunk 0 finishes while chunks 1-2 are still rendering; the
    // next poll reports all ready so far. The finished chunk is
    // still in queuedOrPlayed, so only the new chunk appends.
    func testFinishedChunkMidRenderIsNotReappended() {
        XCTAssertEqual(
            ListenQueuePlan.chunksToAppend(
                readyIndices: [0, 1],
                queuedOrPlayed: [0, 1],
                queueStartIndex: 0),
            [])
        XCTAssertEqual(
            ListenQueuePlan.chunksToAppend(
                readyIndices: [0, 1, 2],
                queuedOrPlayed: [0, 1],
                queueStartIndex: 0),
            [2])
    }

    // Seek forward mid-render starts a generation at chunk 2;
    // earlier chunks becoming ready must never append behind it.
    func testSeekForwardSkipsEarlierChunks() {
        XCTAssertEqual(
            ListenQueuePlan.chunksToAppend(
                readyIndices: [0, 1, 2, 3],
                queuedOrPlayed: [2],
                queueStartIndex: 2),
            [3])
    }

    // Seek back to 0 starts a fresh generation with an empty
    // handed-off set, so everything from 0 on is appendable.
    func testSeekBackToZeroReplaysFromTop() {
        XCTAssertEqual(
            ListenQueuePlan.chunksToAppend(
                readyIndices: [0, 1],
                queuedOrPlayed: [],
                queueStartIndex: 0),
            [0, 1])
    }

    // Failed-item rebuild seeks to the current chunk: that chunk
    // and later ones append, earlier ones do not.
    func testFailedItemRebuildStartsAtCurrentChunk() {
        XCTAssertEqual(
            ListenQueuePlan.chunksToAppend(
                readyIndices: [0, 1, 2],
                queuedOrPlayed: [],
                queueStartIndex: 1),
            [1, 2])
    }

    // Render completes before chunk 0 ends: nothing left to append.
    func testRenderCompleteBeforeFirstChunkEnds() {
        XCTAssertEqual(
            ListenQueuePlan.chunksToAppend(
                readyIndices: [0, 1, 2],
                queuedOrPlayed: [0, 1, 2],
                queueStartIndex: 0),
            [])
    }

    // Playlist start (#512): a ready render whose queue player
    // has not been built yet must prepare that player directly,
    // not fall through to another render request.
    func testReadyPlaybackActionPreparesUnbuiltPlayer() {
        XCTAssertEqual(
            ListenQueuePlan.readyPlaybackAction(isReady: true, hasPlayer: false),
            .preparePlayer)
        XCTAssertEqual(
            ListenQueuePlan.readyPlaybackAction(isReady: true, hasPlayer: true),
            .togglePreparedPlayer)
        XCTAssertEqual(
            ListenQueuePlan.readyPlaybackAction(isReady: false, hasPlayer: false),
            .startRender)
    }

    // AVQueuePlayer keeps the finished item as its current item
    // at the end, so [finished] alone means the article is done;
    // any other queued item means playback should continue.
    func testHasItemAfterFinishedExcludesFinishedCurrentItem() {
        let finished = NSObject()
        let next = NSObject()
        let finishedID = ObjectIdentifier(finished)
        XCTAssertFalse(ListenQueuePlan.hasItemAfterFinished(
            queueItemIDs: [finishedID], finishedID: finishedID))
        XCTAssertFalse(ListenQueuePlan.hasItemAfterFinished(
            queueItemIDs: [], finishedID: finishedID))
        XCTAssertTrue(ListenQueuePlan.hasItemAfterFinished(
            queueItemIDs: [finishedID, ObjectIdentifier(next)], finishedID: finishedID))
        XCTAssertTrue(ListenQueuePlan.hasItemAfterFinished(
            queueItemIDs: [ObjectIdentifier(next)], finishedID: finishedID))
    }

    func testUnsortedAndDuplicateReadyIndices() {
        XCTAssertEqual(
            ListenQueuePlan.chunksToAppend(
                readyIndices: [2, 0, 2, 1],
                queuedOrPlayed: [0],
                queueStartIndex: 0),
            [1, 2])
    }
}
