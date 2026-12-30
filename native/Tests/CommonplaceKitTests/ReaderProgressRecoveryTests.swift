import XCTest
@testable import CommonplaceKit

final class ReaderProgressRecoveryTests: XCTestCase {
    func testNewerPendingLocalWinsOverOlderServerPayload() {
        XCTAssertEqual(
            ReaderProgressRecovery.restoreProgress(
                serverProgress: 0.4, localProgress: 0.8,
                localSavedAt: Date(timeIntervalSince1970: 200),
                articleUpdatedAt: Date(timeIntervalSince1970: 100)),
            0.8)
    }

    func testServerProgressWinsWhenPayloadIsNewer() {
        XCTAssertEqual(
            ReaderProgressRecovery.restoreProgress(
                serverProgress: 0.4, localProgress: 0.8,
                localSavedAt: Date(timeIntervalSince1970: 50),
                articleUpdatedAt: Date(timeIntervalSince1970: 100)),
            0.4)
    }

    func testNewerLocalRescuesMissingServerProgress() {
        XCTAssertEqual(
            ReaderProgressRecovery.restoreProgress(
                serverProgress: 0, localProgress: 0.35,
                localSavedAt: Date(timeIntervalSince1970: 200),
                articleUpdatedAt: Date(timeIntervalSince1970: 100)),
            0.35)
    }

    func testStaleLocalDoesNotOverrideResetServerProgress() {
        XCTAssertEqual(
            ReaderProgressRecovery.restoreProgress(
                serverProgress: 0, localProgress: 0.35,
                localSavedAt: Date(timeIntervalSince1970: 50),
                articleUpdatedAt: Date(timeIntervalSince1970: 100)),
            0)
    }

    func testAnchorSearchNormalizesWhitespaceAndUsesNearestRepeat() {
        let body = "Opening words.\n\nRepeated paragraph starts here.\n\nMiddle.\n\nRepeated   paragraph\nstarts here."
        XCTAssertEqual(
            ArticlePositionSync.findAnchorOffset(
                in: body, anchorText: "Repeated paragraph starts here.", hintProgress: 0.9),
            (body as NSString).range(of: "Repeated   paragraph").location)
        XCTAssertNil(ArticlePositionSync.findAnchorOffset(
            in: body, anchorText: "Missing text", hintProgress: 0.5))
    }

    func testTopAnchorAndFractionFromAnchor() {
        let body = "First paragraph is here.\n\nSecond paragraph carries the reading spot onward.\n\nThird."
        XCTAssertEqual(
            ArticlePositionSync.topAnchorText(in: body, progress: 0.45),
            "Second paragraph carries the reading spot onward.")
        XCTAssertEqual(
            ArticlePositionSync.fraction(
                in: body, anchorText: "Second paragraph carries", fallbackProgress: 0.1),
            Double((body as NSString).range(of: "Second").location) / Double(body.count),
            accuracy: 0.0001)
        XCTAssertEqual(
            ArticlePositionSync.fraction(
                in: body, anchorText: "Missing", fallbackProgress: 0.25),
            0.25)
    }

    func testSnapshotReportUsesCapturedSpotAndStamp() {
        let captured = Date(timeIntervalSince1970: 1_700_000_000)
        let snapshot = ArticlePositionSync.PositionSnapshot(
            anchorText: "A paragraph deep in the article",
            progress: 0.62,
            capturedAt: captured)
        XCTAssertEqual(
            ArticlePositionSync.snapshotToReport(snapshot),
            ArticlePositionSync.PositionReport(
                anchorText: "A paragraph deep in the article",
                progress: 0.62,
                updatedAt: captured))
        XCTAssertNil(ArticlePositionSync.snapshotToReport(nil))
        XCTAssertEqual(
            ArticlePositionSync.snapshotToReport(
                .init(anchorText: "x", progress: 1.4, capturedAt: captured))?.progress,
            1)
        XCTAssertNil(ArticlePositionSync.snapshotToReport(
            .init(anchorText: "x", progress: .nan, capturedAt: captured)))
    }

    func testFloatingBarProgressAndVisibility() {
        XCTAssertEqual(ArticlePositionSync.progressPercent(0), 0)
        XCTAssertEqual(ArticlePositionSync.progressPercent(0.37), 37)
        XCTAssertEqual(ArticlePositionSync.progressPercent(0.624), 62)
        XCTAssertEqual(ArticlePositionSync.progressPercent(0.1), 10)
        XCTAssertEqual(ArticlePositionSync.progressPercent(-0.5), 0)
        XCTAssertEqual(ArticlePositionSync.progressPercent(.nan), 0)

        XCTAssertFalse(ArticlePositionSync.headerScrolledOff(
            isIntersecting: true, headerTop: 120))
        XCTAssertTrue(ArticlePositionSync.headerScrolledOff(
            isIntersecting: false, headerTop: -40))
        XCTAssertFalse(ArticlePositionSync.headerScrolledOff(
            isIntersecting: false, headerTop: 800))
        XCTAssertFalse(ArticlePositionSync.headerScrolledOff(
            isIntersecting: false, headerTop: 0))
    }

    func testFractionClampsToScrollableSpan() {
        XCTAssertEqual(
            ReaderProgressRecovery.fraction(
                scrollOffset: -300, contentHeight: 1300, viewportHeight: 300), 0.3)
        XCTAssertEqual(
            ReaderProgressRecovery.fraction(
                scrollOffset: 20, contentHeight: 1300, viewportHeight: 300), 0)
        XCTAssertEqual(
            ReaderProgressRecovery.fraction(
                scrollOffset: -2000, contentHeight: 1300, viewportHeight: 300), 1)
        XCTAssertEqual(
            ReaderProgressRecovery.fraction(
                scrollOffset: -10, contentHeight: 200, viewportHeight: 300), 0)
    }
}

extension ReaderProgressRecoveryTests {
    func testExactRestoreFractionRules() {
        let local = Date(timeIntervalSince1970: 100)
        let server = Date(timeIntervalSince1970: 50)
        // Same activity (local stamp newer): exact spot wins.
        XCTAssertEqual(ReaderProgressRecovery.exactRestoreFraction(
            scrollY: 500, localSavedAt: local, serverStamp: server,
            contentHeight: 2000, viewportHeight: 1000), 0.5)
        // Equal stamps count as same activity (web >=).
        XCTAssertEqual(ReaderProgressRecovery.exactRestoreFraction(
            scrollY: 500, localSavedAt: server, serverStamp: server,
            contentHeight: 2000, viewportHeight: 1000), 0.5)
        // Older local copy: another device read since, stale.
        XCTAssertNil(ReaderProgressRecovery.exactRestoreFraction(
            scrollY: 500, localSavedAt: server, serverStamp: local,
            contentHeight: 2000, viewportHeight: 1000))
        XCTAssertNil(ReaderProgressRecovery.exactRestoreFraction(
            scrollY: nil, localSavedAt: local, serverStamp: server,
            contentHeight: 2000, viewportHeight: 1000))
    }
}
