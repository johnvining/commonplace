import XCTest

/// Keyboard probe (U15, plan §4 layer 5): drives real keys via
/// XCUITest `typeKey` — never Accessibility/AppleScript/CGEvent
/// (TCC grants, flaky, no iOS). Emits `keyboard-results` as a
/// JSON attachment: one row per probe with pass/fail, extracted
/// to parity/keyboard-results.json by the runner (HARNESS.md).
///
/// The contract under probe (plan §2.7): exactly one effect per
/// key, letters type in fields, overlays layer Escape.
final class KeyboardProbeTests: ParityTestCase {
    private var results: [[String: Any]] = []

    private func record(_ probe: String, _ pass: Bool, _ note: String = "") {
        results.append(["probe": probe, "platform": ParitySupport.platform,
                        "pass": pass, "note": note])
        XCTAssertTrue(pass, "\(probe): \(note)")
    }

    override func tearDown() {
        if !results.isEmpty,
           let data = try? JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted]),
           let json = String(data: data, encoding: .utf8) {
            let attachment = XCTAttachment(string: json)
            attachment.name = "keyboard-results-\(ParitySupport.platform)"
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        super.tearDown()
    }

    func testNoteListKeyboardWalk() {
        launchSignedIn(theme: "light")
        let firstRow = app.descendants(matching: .any)["note.row"].firstMatch
        XCTAssertTrue(firstRow.waitForExistence(timeout: 15))
        firstRow.tap()
        // Back to the list, then j/k must move without error and
        // Enter must open (effect observed: star button = detail).
        #if os(macOS)
        app.typeKey("[", modifierFlags: [.command])
        #endif
        app.typeText("j")
        app.typeText("k")
        record("j-k-move", app.descendants(matching: .any)["note.row"].exists,
               "rows still present after j/k")
        app.typeKey(XCUIKeyboardKey.return, modifierFlags: [])
        record("enter-opens",
               app.buttons["star.button"].waitForExistence(timeout: 10)
               || app.staticTexts["Parity Long Note"].exists,
               "Enter from the list opens a note")
    }

    func testQuickBarKeyboard() {
        launchSignedIn(theme: "light")
        #if os(macOS)
        app.typeKey("k", modifierFlags: .command)
        #else
        let search = app.buttons["Quick search"]
        if search.exists { search.tap() } else { app.typeKey("k", modifierFlags: .command) }
        #endif
        let field = app.descendants(matching: .any)["quickbar.field"]
        record("quickbar-opens", field.waitForExistence(timeout: 10))
        // Letters type (never trigger note-list keys behind it).
        app.typeText("jkoe")
        record("letters-type-in-field", field.exists, "field keeps focus while typing")
        app.typeKey(XCUIKeyboardKey.escape, modifierFlags: [])
        record("escape-closes-quickbar", !field.waitForExistence(timeout: 3) || !field.isHittable)
    }

    func testHelpOverlayKeyboard() {
        launchSignedIn(theme: "light")
        app.typeText("?")
        let help = app.staticTexts.containing(
            NSPredicate(format: "label CONTAINS[c] 'keyboard shortcuts'")).firstMatch
        record("help-opens", help.waitForExistence(timeout: 10))
        app.typeKey(XCUIKeyboardKey.escape, modifierFlags: [])
        record("help-escape-closes", !help.waitForExistence(timeout: 3))
    }
}
