import XCTest
@testable import CommonplaceKit

final class PdfReadingPositionTests: XCTestCase {
    func testStoredPositionRoundTripAndClamp() {
        let raw = PdfReadingPositionSync.serializePosition(page: 37, updatedAtMilliseconds: 123_456)
        XCTAssertEqual(
            PdfReadingPositionSync.parseStoredPosition(raw, pageCount: 240),
            PdfReadingPosition(page: 37, updatedAt: Date(timeIntervalSince1970: 123.456)))
        XCTAssertEqual(
            PdfReadingPositionSync.parseStoredPosition(
                PdfReadingPositionSync.serializePosition(page: 999, updatedAtMilliseconds: 1),
                pageCount: 240)?.page,
            240)
    }

    func testLegacyStoredPositionHasUnknownAge() {
        XCTAssertEqual(
            PdfReadingPositionSync.parseStoredPosition("42", pageCount: 240),
            PdfReadingPosition(page: 42, updatedAt: Date(timeIntervalSince1970: 0)))
        XCTAssertNil(PdfReadingPositionSync.parseStoredPosition("junk", pageCount: 240))
        XCTAssertNil(PdfReadingPositionSync.parseStoredPosition(nil, pageCount: 240))
    }

    func testNewerLocalPositionWinsAndPushes() {
        let local = PdfReadingPosition(page: 12, updatedAt: Date(timeIntervalSince1970: 20))
        let server = PdfReadingPosition(page: 4, updatedAt: Date(timeIntervalSince1970: 10))
        let choice = PdfReadingPositionSync.chooseResumePosition(
            local: local, server: server, pageCount: 100)
        XCTAssertEqual(choice.page, 12)
        XCTAssertEqual(choice.source, .local)
        XCTAssertTrue(choice.pushLocal)
    }

    func testNewerServerPositionWinsWithoutPush() {
        let local = PdfReadingPosition(page: 12, updatedAt: Date(timeIntervalSince1970: 10))
        let server = PdfReadingPosition(page: 44, updatedAt: Date(timeIntervalSince1970: 20))
        let choice = PdfReadingPositionSync.chooseResumePosition(
            local: local, server: server, pageCount: 100)
        XCTAssertEqual(choice.page, 44)
        XCTAssertEqual(choice.source, .server)
        XCTAssertFalse(choice.pushLocal)
    }

    func testLocalOnlyLegacyPositionSeedsServerUnlessPageOne() {
        let legacy = PdfReadingPosition(page: 8, updatedAt: Date(timeIntervalSince1970: 0))
        XCTAssertTrue(PdfReadingPositionSync.chooseResumePosition(
            local: legacy, server: nil, pageCount: 100).pushLocal)
        let firstPage = PdfReadingPosition(page: 1, updatedAt: Date(timeIntervalSince1970: 0))
        XCTAssertFalse(PdfReadingPositionSync.chooseResumePosition(
            local: firstPage, server: nil, pageCount: 100).pushLocal)
    }
}

extension PdfReadingPositionTests {
    func testFractionRoundTripsAndResumeRules() {
        // #647: fraction survives local storage, clamped.
        let raw = PdfReadingPositionSync.serializePosition(
            page: 5, updatedAtMilliseconds: 1_000, fraction: 1.4)
        let parsed = PdfReadingPositionSync.parseStoredPosition(raw, pageCount: 100)
        XCTAssertEqual(parsed?.fraction, 1.0)
        let local = PdfReadingPosition(page: 5, updatedAt: Date(timeIntervalSince1970: 5),
                                       fraction: 0.4)
        let olderServer = PdfReadingPosition(page: 9, updatedAt: Date(timeIntervalSince1970: 1))
        let localWin = PdfReadingPositionSync.chooseResumePosition(
            local: local, server: olderServer, pageCount: 100)
        XCTAssertEqual(localWin.page, 5)
        XCTAssertEqual(localWin.fraction, 0.4)
        // Server newer, different page: fraction is stale.
        let newerServer = PdfReadingPosition(page: 9, updatedAt: Date(timeIntervalSince1970: 50))
        let serverWin = PdfReadingPositionSync.chooseResumePosition(
            local: local, server: newerServer, pageCount: 100)
        XCTAssertEqual(serverWin.page, 9)
        XCTAssertNil(serverWin.fraction)
        // Server newer, same page: the device spot still holds.
        let samePageServer = PdfReadingPosition(page: 5, updatedAt: Date(timeIntervalSince1970: 50))
        XCTAssertEqual(PdfReadingPositionSync.chooseResumePosition(
            local: local, server: samePageServer, pageCount: 100).fraction, 0.4)
    }

    func testWithinPageFractionMath() {
        XCTAssertEqual(PdfReadingPositionSync.withinPageFraction(
            pageTopY: 800, pageHeight: 800, destinationY: 800), 0)
        XCTAssertEqual(PdfReadingPositionSync.withinPageFraction(
            pageTopY: 800, pageHeight: 800, destinationY: 600), 0.25)
        XCTAssertEqual(PdfReadingPositionSync.destinationY(
            pageTopY: 800, pageHeight: 800, fraction: 0.25), 600)
    }
}
