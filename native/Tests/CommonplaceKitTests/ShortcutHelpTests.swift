import XCTest
@testable import CommonplaceKit

/// #597: the ? list is one big list — Universal first, then by
/// page/view — generated from the same ShortcutTable the router
/// dispatches from. Every help-visible binding must appear;
/// a binding registered for help but dropped by the model
/// fails here.
final class ShortcutHelpTests: XCTestCase {
    func testAllSectionsUniversalFirstThenByPage() {
        let sections = HelpModel.allSections()
        XCTAssertEqual(sections.first?.id, .global)
        XCTAssertEqual(sections.first?.title, "Universal")
        let ids = sections.map(\.id)
        XCTAssertTrue(ids.contains(.edition), "Edition surface is in the one list")
        XCTAssertTrue(ids.contains(.flip))
        XCTAssertTrue(ids.contains(.noteEditing))
        // No empty sections, and Universal is not repeated.
        XCTAssertTrue(sections.allSatisfy { !$0.rows.isEmpty })
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    func testAllSectionsCoversEveryHelpVisibleBinding() {
        let listed = Set(HelpModel.allSections().flatMap { $0.rows.map(\.id) })
        let expected = ShortcutTable.all.filter {
            !$0.help.isEmpty && ShortcutTable.helpVisible($0, registry: ShortcutRegistryFile.bundled())
        }
        XCTAssertFalse(expected.isEmpty)
        for binding in expected {
            XCTAssertTrue(listed.contains(binding.id),
                          "one-big-list missing \(binding.id)")
        }
    }

    func testContextualSectionsStillAvailableForLiveCallers() {
        let sections = HelpModel.sections(activeScopes: [.global], viewModeFull: true)
        XCTAssertEqual(sections.first?.title, "Universal")
    }
}
