import XCTest
@testable import CommonplaceKit

/// #613: the shared quick app navigation lists the whole
/// suite with the URL schemes the Info.plists register.
final class AppNavTests: XCTestCase {
    func testSuiteAppsAndSchemes() {
        // Brand names lowercase wherever they name the app (#633).
        XCTAssertEqual(SuiteApp.allCases.map(\.name),
                       ["commonplace", "read later", "timer", "writing"])
        XCTAssertEqual(SuiteApp.allCases.map(\.scheme),
                       ["commonplace", "commonplacereader",
                        "commonplacetimer", "commonplacewriting"])
        XCTAssertEqual(Set(SuiteApp.allCases.map(\.scheme)).count, 4)
    }

    /// #627: Writing is Mac-only. On iOS the picker lists only
    /// apps that exist there; Mac keeps all four.
    func testPlatformCasesExcludeWritingOnIOSOnly() {
        #if os(iOS)
        XCTAssertEqual(SuiteApp.platformCases.map(\.name),
                       ["Commonplace", "Read Later", "Timer"])
        XCTAssertFalse(SuiteApp.platformCases.contains(.writing))
        #else
        XCTAssertEqual(SuiteApp.platformCases, SuiteApp.allCases)
        XCTAssertTrue(SuiteApp.platformCases.contains(.writing))
        #endif
    }
}
