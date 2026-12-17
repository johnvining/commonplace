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
