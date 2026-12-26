import XCTest
@testable import CommonplaceKit

/// #612: Writing routes inside Commonplace round-trip through
/// the web-style path form, like every other route.
final class WritingRouteTests: XCTestCase {
    func testWritingRoutesRoundTrip() {
        XCTAssertEqual(Route.writing.path, "/writing")
        XCTAssertEqual(Route.writingPiece(id: "piece-1").path, "/writing/piece-1")
        XCTAssertEqual(Route(path: "/writing"), .writing)
        XCTAssertEqual(Route(path: "/writing/piece-1"), .writingPiece(id: "piece-1"))
        XCTAssertEqual(Route.writing.section, .writing)
        XCTAssertEqual(Route.writingPiece(id: "piece-1").section, .writing)
    }
}
