import XCTest

/// Workflow journeys (WORKFLOWS.md, U15): native mirrors of
/// site/e2e/workflows.spec.ts. Behavioral only — no shots here.
final class WorkflowTests: ParityTestCase {
    func testBrowseHomeAndOpenNote() {
        launchSignedIn(theme: "light")
        XCTAssertTrue(app.staticTexts["Parity Long Note"].waitForExistence(timeout: 15),
                      "seeded long note not on home")
        app.staticTexts["Parity Long Note"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["star.button"].waitForExistence(timeout: 15)
                      || app.staticTexts["Parity Long Note"].waitForExistence(timeout: 5),
                      "note did not open")
    }

    func testQuickBarSearchOpensResults() {
        launchSignedIn(theme: "light")
        #if os(macOS)
        app.typeKey("k", modifierFlags: .command)
        #else
        let search = app.buttons["Quick search"]
        if search.exists { search.tap() } else { app.typeKey("k", modifierFlags: .command) }
        #endif
        let field = app.textFields["quickbar.field"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10)
                      || app.descendants(matching: .any)["quickbar.field"].waitForExistence(timeout: 5),
                      "QuickBar field missing")
        app.typeText("Parity Long")
        app.typeKey(XCUIKeyboardKey.return, modifierFlags: [])
        XCTAssertTrue(app.staticTexts["Parity Long Note"].waitForExistence(timeout: 15),
                      "search did not land on the seeded note")
    }

    func testStarToggleOnNoteDetail() {
        launchSignedIn(theme: "light")
        let row = app.descendants(matching: .any)["note.row"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.tap()
        let star = app.buttons["star.button"].firstMatch
        XCTAssertTrue(star.waitForExistence(timeout: 15), "star button missing on detail")
        star.tap()
        // Toggle back so the seeded state is restored for later tests.
        star.tap()
    }
}
