import XCTest
@testable import CommonplaceKit

/// #588: the vendored design-system kit is the one token source
/// on native. The pin is recorded in the vendored file itself,
/// and the widget adapter derives from it instead of copying
/// literals, so a re-vendor cannot leave widgets behind.
final class DesignKitTests: XCTestCase {
    func testVendoredKitPinIs046() {
        XCTAssertEqual(DS.version, "0.46.0")
    }

    func testWidgetTokensDeriveFromKit() {
        XCTAssertEqual(WidgetDS.FontSize.micro, DS.Text.micro)
        XCTAssertEqual(WidgetDS.FontSize.md, DS.Text.md)
        XCTAssertEqual(WidgetDS.FontSize.xxl, DS.Text.xxl)
    }
}
