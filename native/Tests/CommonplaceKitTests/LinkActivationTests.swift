import XCTest
@testable import CommonplaceKit

final class LinkActivationTests: XCTestCase {
    func testModifiedClickIsBackgroundAndNeverSelects() {
        XCTAssertEqual(LinkActivation.resolve(), .openInPlace)
        XCTAssertEqual(LinkActivation.resolve(command: true), .background)
        XCTAssertEqual(LinkActivation.resolve(control: true), .background)
        XCTAssertEqual(LinkActivation.resolve(shift: true), .background)
        XCTAssertEqual(LinkActivation.resolve(option: true), .background)
        XCTAssertEqual(LinkActivation.resolve(middleClick: true), .background)
        XCTAssertFalse(LinkActivation.background.mayChangeSelection)
        XCTAssertTrue(LinkActivation.openInPlace.mayChangeSelection)
    }
}
