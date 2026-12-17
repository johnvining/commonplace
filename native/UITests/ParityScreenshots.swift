import XCTest

/// Native parity screenshots (U15, plan §4 layer 3): same
/// surface names as site/e2e/parity.spec.ts, light + dark.
/// First vertical slice first (notes home, note detail,
/// QuickBar); the remaining native surfaces follow the same
/// pattern — sidebar sections by accessibility label where
/// they exist, everything else probe-pending until its first
/// run proves the navigation path on each platform.
final class ParityScreenshots: ParityTestCase {
    func testNotesHome() {
        for theme in themes {
            launchSignedIn(theme: theme)
            shot(surface: "notes-home", theme: theme)
            app.terminate()
        }
    }

    func testNoteDetail() {
        for theme in themes {
            launchSignedIn(theme: theme)
            let row = app.descendants(matching: .any)["note.row"].firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 15), "seeded notes not listed")
            row.tap()
            // Detail loads the same seeded note web shoots first.
            XCTAssertTrue(app.staticTexts["Parity Long Note"].waitForExistence(timeout: 15)
                          || app.descendants(matching: .any)["star.button"].waitForExistence(timeout: 5),
                          "note detail did not open")
            shot(surface: "note-detail", theme: theme)
            app.terminate()
        }
    }

    func testQuickBar() {
        for theme in themes {
            launchSignedIn(theme: theme)
            #if os(macOS)
            app.typeKey("k", modifierFlags: .command)
            #else
            // Compact widths expose Quick Search as a toolbar button.
            let search = app.buttons["Quick search"]
            if search.exists { search.tap() }
            else { app.typeKey("k", modifierFlags: .command) }
            #endif
            let field = app.descendants(matching: .any)["quickbar.field"]
            XCTAssertTrue(field.waitForExistence(timeout: 10), "QuickBar did not open")
            shot(surface: "quickbar", theme: theme)
            app.terminate()
        }
    }

    /// Sidebar/tab surfaces that exist on both shells. Each is
    /// shot only when its navigation element is found, so one
    /// missing path cannot blank the whole matrix — the diff
    /// report lists unshot pairs as "not shot yet".
    func testSectionSurfaces() {
        let sections: [(surface: String, label: String)] = [
            ("piles", "Piles"),
            ("time", "Time"),
        ]
        for theme in themes {
            launchSignedIn(theme: theme)
            for section in sections {
                let nav = app.staticTexts[section.label].firstMatch
                guard nav.exists else { continue }
                nav.tap()
                shot(surface: section.surface, theme: theme)
            }
            app.terminate()
        }
    }
}
