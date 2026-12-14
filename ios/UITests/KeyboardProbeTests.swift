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

    func testNoteListKeyboardWalk() throws {
        #if os(iOS)
        // Plain keys with no focused field need a hardware
        // keyboard: XCUITest cannot synthesize them on iPhone
        // ("Neither element nor any descendant has keyboard
        // focus", first ParityIOS run 2026-11-29). Mac covers
        // this walk; iPad needs a keyboard-attached run.
        throw XCTSkip("hardware-keyboard walk — Mac (or iPad + keyboard) only")
        #endif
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
        #if os(macOS)
        app.typeKey(XCUIKeyboardKey.escape, modifierFlags: [])
        record("escape-closes-quickbar", !field.waitForExistence(timeout: 3) || !field.isHittable)
        #else
        // No hardware Escape on iPhone: the typeKey never reaches
        // SwiftUI's onKeyPress(.escape) (first ParityIOS run).
        // The touch dismiss is the × button (quickbar.close).
        app.descendants(matching: .any)["quickbar.close"].firstMatch.tap()
        record("escape-closes-quickbar", !field.waitForExistence(timeout: 3) || !field.isHittable,
               "via × button — no hardware Escape on iPhone")
        #endif
    }

    /// #423/#424: the keyword pill must be removable and the
    /// field's keys must reach the bar on Mac, where the AppKit
    /// field editor used to swallow them. Typing a keyword makes
    /// the pill (field empties); Backspace on the empty field
    /// pops it back to text; Escape then closes the bar.
    func testQuickBarPillRemoval() throws {
        #if os(iOS)
        throw XCTSkip("hardware-keyboard pill walk — Mac only")
        #endif
        launchSignedIn(theme: "light")
        app.typeKey("k", modifierFlags: .command)
        let field = app.descendants(matching: .any)["quickbar.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        app.typeText("auth")
        // Pill formed: the keyword left the field.
        let emptied = NSPredicate(format: "value == '' OR value == nil")
        expectation(for: emptied, evaluatedWith: field)
        waitForExpectations(timeout: 5)
        app.typeKey(XCUIKeyboardKey.delete, modifierFlags: [])
        record("quickbar-pill-backspace-pops",
               (field.value as? String) == "auth",
               "Backspace on the empty field restores the keyword as text")
        app.typeKey(XCUIKeyboardKey.escape, modifierFlags: [])
        record("quickbar-escape-after-pill-pop",
               !field.waitForExistence(timeout: 3) || !field.isHittable)
    }

    /// #424/#426: arrow-chosen QuickBar suggestions and typed
    /// nicks must open their entities on Mac. These probes are
    /// intentionally effects-based: the author/pile page itself is
    /// the evidence, not merely a dismissed overlay.
    func testQuickBarSuggestionAndNickOpenEntities() throws {
        #if os(iOS)
        throw XCTSkip("hardware-keyboard QuickBar walk — Mac only")
        #endif
        launchSignedIn(theme: "light")

        app.typeKey("k", modifierFlags: .command)
        let field = app.descendants(matching: .any)["quickbar.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        app.typeText("auth")
        app.typeText("Aris")
        let suggestion = app.descendants(matching: .any)["quickbar.suggestion"].firstMatch
        record("quickbar-author-suggestion-shows", suggestion.waitForExistence(timeout: 10))
        app.typeKey(XCUIKeyboardKey.downArrow, modifierFlags: [])
        app.typeKey(XCUIKeyboardKey.return, modifierFlags: [])
        record("quickbar-arrow-enter-opens-author",
               app.staticTexts["Aristotle"].waitForExistence(timeout: 10),
               "Arrow + Enter opens the chosen author")

        app.typeKey("k", modifierFlags: .command)
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        app.typeText("p103662")
        app.typeKey(XCUIKeyboardKey.return, modifierFlags: [])
        let pile = app.staticTexts.containing(
            NSPredicate(format: "label CONTAINS 'Parity Piece'")).firstMatch
        record("quickbar-pile-nick-opens-pile", pile.waitForExistence(timeout: 10),
               "Enter on a pile nick opens the pile")
    }

    /// Hover is selection: the row under the pointer is the row
    /// Enter opens, same as an arrow-chosen row. Before this,
    /// hover only repainted the highlight and Enter fell through
    /// to exact-match/find instead of the hovered work.
    func testQuickBarHoverEnterOpensSuggestion() throws {
        #if os(iOS)
        throw XCTSkip("hover QuickBar walk — Mac only")
        #endif
        launchSignedIn(theme: "light")
        app.typeKey("k", modifierFlags: .command)
        let field = app.descendants(matching: .any)["quickbar.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        app.typeText("auth")
        app.typeText("Aris")
        let suggestion = app.descendants(matching: .any)["quickbar.suggestion"].firstMatch
        XCTAssertTrue(suggestion.waitForExistence(timeout: 10))
        suggestion.hover()
        app.typeKey(XCUIKeyboardKey.return, modifierFlags: [])
        record("quickbar-hover-enter-opens-author",
               app.staticTexts["Aristotle"].waitForExistence(timeout: 10),
               "Enter opens the hovered author, not a category find")
    }

    /// Global single-letter shortcuts must survive a mouse click in
    /// the sidebar: that click puts AppKit's table in the responder
    /// chain, which is exactly where keyboard delivery used to be
    /// only an unverified design assumption.
    func testGlobalKeysAfterSidebarClick() throws {
        #if os(iOS)
        throw XCTSkip("sidebar global-key walk — Mac only")
        #endif
        launchSignedIn(theme: "light")
        let works = app.staticTexts["Works"].firstMatch
        XCTAssertTrue(works.waitForExistence(timeout: 10))
        works.tap()
        app.typeText("h")
        record("global-home-after-sidebar-click",
               app.descendants(matching: .any)["note.row"].firstMatch.waitForExistence(timeout: 10),
               "h returns to Notes after clicking Works in the sidebar")
    }


    /// Inline list editing is a note-edit surface, not a keyboard
    /// dead end: Ctrl+A saves and returns to the list, while Esc
    /// leaves without needing the mouse.
    func testInlineNoteEditorSaveAndEscapeKeys() throws {
        #if os(iOS)
        throw XCTSkip("hardware-keyboard inline-editor walk — Mac only")
        #endif
        launchSignedIn(theme: "light")
        let firstRow = app.descendants(matching: .any)["note.row"].firstMatch
        XCTAssertTrue(firstRow.waitForExistence(timeout: 15))
        firstRow.tap()
        // Same focus-restoring route back to the list as the
        // note-list walk above, then Full view's e opens inline.
        app.typeKey("[", modifierFlags: [.command])
        app.typeText("e")
        let editor = app.descendants(matching: .any)["note.inlineEditor"].firstMatch
        record("inline-editor-opens", editor.waitForExistence(timeout: 10))
        app.typeKey("a", modifierFlags: [.control])
        record("inline-editor-ctrl-a-saves",
               !editor.waitForExistence(timeout: 3),
               "Ctrl+A saves and closes the inline editor")

        app.typeText("e")
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        app.typeKey(XCUIKeyboardKey.escape, modifierFlags: [])
        record("inline-editor-escape-closes",
               !editor.waitForExistence(timeout: 3),
               "Escape leaves the inline editor")
    }

    /// Input-shield conformance (#451, #458): plain shortcut
    /// letters typed into the Works/Authors/Ideas search fields
    /// must only type. Before the fix `c` created a note and
    /// `h` went home, so the typed text never stayed in the
    /// field — the field's own value is the evidence.
    func testInputShieldListSearchFields() throws {
        #if os(iOS)
        throw XCTSkip("hardware-keyboard shield walk — Mac only")
        #endif
        launchSignedIn(theme: "light")
        for (section, fieldId) in [("Works", "list.search.works"),
                                    ("Authors", "list.search.authors"),
                                    ("Ideas", "list.search.ideas")] {
            let label = app.staticTexts[section].firstMatch
            XCTAssertTrue(label.waitForExistence(timeout: 10))
            label.tap()
            let field = app.descendants(matching: .any)[fieldId].firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 10))
            field.tap()
            app.typeText("ch")
            record("shield-\(section.lowercased())-search",
                   (field.value as? String) == "ch"
                   && !app.descendants(matching: .any)["quickbar.field"].exists,
                   "c/h typed into \(section) search instead of firing shortcuts")
            field.tap()
            app.typeKey("a", modifierFlags: [.command])
            app.typeKey(XCUIKeyboardKey.delete, modifierFlags: [])
        }
        // Ctrl+O must toggle the quick bar even from inside a
        // field (#458): focus Works search again, then toggle.
        let works = app.staticTexts["Works"].firstMatch
        XCTAssertTrue(works.waitForExistence(timeout: 10))
        works.tap()
        let worksField = app.descendants(matching: .any)["list.search.works"].firstMatch
        XCTAssertTrue(worksField.waitForExistence(timeout: 10))
        worksField.tap()
        app.typeKey("o", modifierFlags: [.control])
        record("ctrl-o-from-field-opens-quickbar",
               app.descendants(matching: .any)["quickbar.field"].waitForExistence(timeout: 10),
               "Ctrl+O inside Works search opens the quick bar")
        app.typeKey("o", modifierFlags: [.control])
        record("ctrl-o-inside-quickbar-closes",
               !app.descendants(matching: .any)["quickbar.field"].waitForExistence(timeout: 3),
               "Ctrl+O inside the quick bar closes it")
    }

    func testHelpOverlayKeyboard() throws {
        launchSignedIn(theme: "light")
        let help = app.staticTexts.containing(
            NSPredicate(format: "label CONTAINS[c] 'keyboard shortcuts'")).firstMatch
        #if os(macOS)
        app.typeText("?")
        record("help-opens", help.waitForExistence(timeout: 10))
        app.typeKey(XCUIKeyboardKey.escape, modifierFlags: [])
        record("help-escape-closes", !help.waitForExistence(timeout: 3))
        #else
        // '?' needs a hardware keyboard (see note-list walk).
        // Touch path: More tab → "Help & shortcuts" (ContentView
        // MoreView), close with the overlay's × (HelpOverlayView).
        let more = app.tabBars.buttons["More"].firstMatch
        guard more.exists else {
            throw XCTSkip("no More tab bar on this size class — help touch path unmapped")
        }
        more.tap()
        app.buttons["Help & shortcuts"].firstMatch.tap()
        record("help-opens", help.waitForExistence(timeout: 10),
               "via More → Help & shortcuts — no hardware '?' on iPhone")
        app.buttons["×"].firstMatch.tap()
        record("help-escape-closes", !help.waitForExistence(timeout: 3),
               "via × button — no hardware Escape on iPhone")
        #endif
    }
}
