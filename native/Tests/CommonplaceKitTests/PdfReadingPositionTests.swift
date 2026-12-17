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
