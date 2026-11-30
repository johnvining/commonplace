import XCTest

/// Workflow journeys (WORKFLOWS.md, U15): native mirrors of
/// site/e2e/workflows.spec.ts. Behavioral only — no shots here.
final class WorkflowTests: ParityTestCase {
    /// The seeded long note by exact accessibility label, any
    /// element type: on the home list the title is a Button
    /// (identifier note.row), on the detail page a StaticText —
    /// querying staticTexts alone misses it at home (first
    /// ParityIOS run, 2026-11-29).
    private var longNote: XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == 'Parity Long Note'")).firstMatch
    }

    func testBrowseHomeAndOpenNote() {
        launchSignedIn(theme: "light")
        XCTAssertTrue(longNote.waitForExistence(timeout: 15),
                      "seeded long note not on home")
        longNote.tap()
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
        // Enter lands on the note (exact) or Find results
        // (partial title): either way the seeded note shows by
        // label — element type differs per surface (see longNote).
        XCTAssertTrue(longNote.waitForExistence(timeout: 15),
                      "search did not land on the seeded note")
    }

    /// U8 remainder: Edit on a list card edits inline — the
    /// editor replaces the card in the list (no navigation to
    /// the note page), Cancel restores the card untouched.
    func testInlineEditOpensInList() {
        launchSignedIn(theme: "light")
        XCTAssertTrue(longNote.waitForExistence(timeout: 15),
                      "seeded long note not on home")
        // The first card starts selected, so its action bar is
        // hittable (hover on Mac, selection everywhere).
        let edit = app.buttons["Edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "card Edit button missing")
        edit.tap()
        // Witness: the editor's Save button (a container
        // accessibilityIdentifier does not surface through the
        // row's note.row identifier — first inline run).
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10),
                      "inline editor did not replace the card")
        // Still in the list: sibling rows remain on screen and
        // no detail navigation happened (Notes bar, no Back).
        XCTAssertTrue(app.descendants(matching: .any)["note.row"].exists,
                      "list rows vanished under the inline editor")
        XCTAssertTrue(app.textFields["notes.search"].exists,
                       "Edit left the notes home instead of editing inline")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(longNote.waitForExistence(timeout: 10),
                      "card did not return after Cancel")
        XCTAssertFalse(save.exists, "inline editor stayed after Cancel")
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
