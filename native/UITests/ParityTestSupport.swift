import XCTest
#if os(iOS)
import UIKit
#endif

/// Shared launch/login/screenshot plumbing for the parity UI
/// tests (U15). One file serves both UI-test targets
/// (CommonplaceUITests on iOS, CommonplaceMacUITests on macOS);
/// the app under test is whichever target the test bundle is
/// attached to.
///
/// Launch contract (U0 seams, UITestSupport.swift):
/// `-UITesting -UITestServerURL <api> -UITestTheme light|dark`.
/// The API base comes from the `PARITY_API_URL` environment
/// variable (scheme/runner), defaulting to the seeded
/// `http://localhost:3000/api` (`parity-seed.mjs --serve`).
///
/// Shot names are identical to web: `<surface>-<platform>-<theme>`
/// attached to the test result. Extract after a run with
/// `xcrun xcresulttool export attachments` into parity/shots/
/// (see parity/HARNESS.md) — UI tests cannot write the repo
/// directly from the sandbox.
enum ParitySupport {
    static var apiURL: String {
        ProcessInfo.processInfo.environment["PARITY_API_URL"]
            ?? "http://localhost:3000/api"
    }

    /// Platform token for shot names. iPad size-class variants
    /// are chosen by the runner's destination/orientation and
    /// passed in as `PARITY_PLATFORM` (ipad-compact /
    /// ipad-regular); the default follows the host OS family.
    static var platform: String {
        if let forced = ProcessInfo.processInfo.environment["PARITY_PLATFORM"] {
            return forced
        }
        #if os(macOS)
        return "mac"
        #else
        return UIDevice.current.userInterfaceIdiom == .pad ? "ipad-regular" : "ios"
        #endif
    }

    static func launchApp(theme: String = "light") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-UITesting",
            "-UITestServerURL", apiURL,
            "-UITestTheme", theme,
        ]
        app.launch()
        return app
    }

    /// Sign in to the seeded server when the login screen is
    /// showing (commonplace/testpass). A previously signed-in
    /// app skips straight through.
    @discardableResult
    static func signInIfNeeded(_ app: XCUIApplication,
                               file: StaticString = #filePath, line: UInt = #line) -> Bool {
        let password = app.secureTextFields.firstMatch
        guard password.waitForExistence(timeout: 8) else {
            // No login field: either already signed in (fine) or
            // unreachable — the caller's content assertion tells.
            return app.descendants(matching: .any)["note.row"].exists
                || app.staticTexts["Commonplace"].exists
        }
        password.tap()
        password.typeText("testpass")
        let signIn = app.buttons["Sign In"]
        if signIn.exists { signIn.tap() }
        let row = app.descendants(matching: .any)["note.row"]
        return row.waitForExistence(timeout: 20)
    }

    /// Attach one named parity shot for this platform/theme.
    static func shot(_ test: XCTestCase, _ app: XCUIApplication,
                     surface: String, theme: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "\(surface)-\(platform)-\(theme)"
        attachment.lifetime = .keepAlways
        test.add(attachment)
    }
}

class ParityTestCase: XCTestCase {
    var app: XCUIApplication!
    let themes = ["light", "dark"]

    override func setUp() {
        super.setUp()
        continueAfterFailure = true
    }

    override func tearDown() {
        app?.terminate()
        app = nil
        super.tearDown()
    }

    /// Launch + sign in for one theme, asserting the notes home
    /// actually arrived (never screenshot a login page as parity).
    func launchSignedIn(theme: String,
                        file: StaticString = #filePath, line: UInt = #line) {
        app = ParitySupport.launchApp(theme: theme)
        XCTAssertTrue(ParitySupport.signInIfNeeded(app),
                      "notes home did not load against \(ParitySupport.apiURL) — is the parity seed serving?",
                      file: file, line: line)
    }

    func shot(surface: String, theme: String) {
        ParitySupport.shot(self, app, surface: surface, theme: theme)
    }
}
