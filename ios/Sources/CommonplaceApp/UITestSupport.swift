import Foundation
import SwiftUI

/// Test-only launch seams (U0). Inert in normal use: every behavior here is
/// gated on the `-UITesting` launch argument, which only XCUITest (U15) or
/// a developer pointing the app at the seeded parity server passes.
///
/// Launch arguments:
/// - `-UITesting`             enable the seams below
/// - `-UITestServerURL <url>` API base URL (e.g. http://localhost:3000/api)
/// - `-UITestTheme <theme>`   light | dark | system (day/night also accepted)
///
/// With `-UITesting` the locale is fixed to en_US and animations are off,
/// so screenshots and UI tests are deterministic across machines.
enum UITestConfig {
    private static let arguments = ProcessInfo.processInfo.arguments

    static var isUITesting: Bool { arguments.contains("-UITesting") }

    private static func value(after flag: String) -> String? {
        guard let index = arguments.firstIndex(of: flag),
              arguments.indices.contains(index + 1) else { return nil }
        let candidate = arguments[index + 1]
        return candidate.hasPrefix("-") ? nil : candidate
    }

    /// API base URL override, only honored under `-UITesting`.
    static var serverURLString: String? {
        guard isUITesting else { return nil }
        return value(after: "-UITestServerURL")
    }

    /// AppState themeMode override ("day" / "night" / "system").
    static var themeMode: String? {
        guard isUITesting, let raw = value(after: "-UITestTheme") else { return nil }
        switch raw.lowercased() {
        case "light", "day": return "day"
        case "dark", "night": return "night"
        case "system": return "system"
        default: return nil
        }
    }
}

/// Root seams: fixed locale + no SwiftUI animations while UI-testing.
/// (UIKit-level animations are disabled in CommonplaceApp.init.)
struct UITestSeamsModifier: ViewModifier {
    private var testColorScheme: ColorScheme? {
        switch UITestConfig.themeMode {
        case "day": return .light
        case "night": return .dark
        default: return nil
        }
    }

    func body(content: Content) -> some View {
        if UITestConfig.isUITesting {
            content
                .environment(\.locale, Locale(identifier: "en_US"))
                .preferredColorScheme(testColorScheme)
                .transaction { $0.animation = nil }
        } else {
            content
        }
    }
}

extension View {
    func uiTestSeams() -> some View { modifier(UITestSeamsModifier()) }
}

/// Accessibility identifiers for XCUITest (U15). One owner for the strings
/// so tests and views cannot drift; the first slice covers the elements
/// the parity plan names (note.row, star.button, viewmode.*, quickbar.*,
/// timer.*) plus the notes search/new controls.
enum A11yID {
    static let noteRow = "note.row"
    static let starButton = "star.button"
    static let workPdfFilter = "work.pdfFilter"
    static let workPdfRow = "work.pdf.row"
    static let pdfNoteChip = "note.pdfChip"
    static let viewModePicker = "viewmode.picker"
    static func viewMode(_ mode: String) -> String { "viewmode.\(mode)" }
    static let quickBarField = "quickbar.field"
    static let quickBarClose = "quickbar.close"
    static let quickBarSuggestion = "quickbar.suggestion"
    static let autocompleteOption = "autocomplete.option"
    static let timerStart = "timer.start"
    static let timerStop = "timer.stop"
    static let notesSearch = "notes.search"
    static let notesNew = "notes.new"
    // Input-shield probe fields (#450-#454, #458): every text
    // field the conformance walk types plain shortcut letters into.
    static func listSearch(_ kind: String) -> String { "list.search.\(kind)" }
    static let importNotesEditor = "import.notesEditor"
    static let importTimeEditor = "import.timeEditor"
    static let timeTitleField = "time.titleField"
    static let timeMinutesField = "time.minutesField"
    static let noteTextField = "note.textField"
    static let noteTakeField = "note.takeField"
    static let noteLinkField = "note.linkField"
}
