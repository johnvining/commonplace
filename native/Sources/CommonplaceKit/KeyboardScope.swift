import Foundation

// MARK: - Keyboard scopes, chords, and the priority resolver (plan §2.7, U4)
//
// Pure, Kit-testable mirror of the web's site/KeyboardContext.tsx:
// scopes register handlers, the highest-priority (lowest number)
// active scope that binds a key wins and consumes it, Cmd+. and
// Ctrl+[ are true Escape, and inside text fields only Escape,
// Enter, and Ctrl combos escape (plain letters always type).
// The app target owns the SwiftUI side (one focusable-root
// `.onKeyPress` per window/scene in KeyboardRouter.swift); every
// decision that can be tested without a window lives here.

/// One keyboard context. Raw values match the web scope names
/// (`site/constants.ts` keyboardScopes).
public enum KeyboardScopeID: String, CaseIterable, Hashable, Sendable {
    /// An open dialog (sheet/alert/confirm): topmost, so its
    /// accept chord wins over every page scope behind it.
    /// Declared first so it also wins the priority-0 tie.
    case dialog
    case autocomplete
    case searchBar = "search_bar"
    case noteEdit = "note_edit"
    case noteEditIdeas = "note_edit_ideas"
    case noteEditPiles = "note_edit_piles"
    case noteEditLinks = "note_edit_links"
    case noteSelected = "note_selected"
    case noteList = "note_list"
    case flip
    /// The daily Edition newspaper: another priority-5
    /// daily-grid mode next to flip (registry scope `edition`).
    case edition
    case entityEdit = "entity_edit"
    case entityPage = "entity_page"
    /// The Writing editor (Mac, #646): its own scope in the
    /// registry, priority with the other edit scopes.
    case writing
    case global

    /// Web scopePriority: lower wins (more specific first).
    public var priority: Int {
        switch self {
        case .dialog, .autocomplete: return 0
        case .searchBar, .noteEdit, .noteEditIdeas, .noteEditPiles, .noteEditLinks, .writing: return 1
        case .noteSelected: return 2
        case .noteList: return 4
        case .flip, .edition: return 5
        case .entityEdit: return 6
        case .entityPage: return 7
        case .global: return 10
        }
    }

    /// Declaration order, the deterministic tie-break within one
    /// priority. The search bar is a modal overlay above the page,
    /// so it outranks the note-edit scopes it shares priority 1 with.
    public var tieBreakOrder: Int {
        Self.allCases.firstIndex(of: self) ?? 0
    }

    /// Active scopes in dispatch order (most specific first).
    public static func dispatchOrder(_ scopes: Set<KeyboardScopeID>) -> [KeyboardScopeID] {
        scopes.sorted {
            $0.priority != $1.priority ? $0.priority < $1.priority : $0.tieBreakOrder < $1.tieBreakOrder
        }
    }
}

public struct KeyModifiers: OptionSet, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let control = KeyModifiers(rawValue: 1 << 0)
    public static let shift = KeyModifiers(rawValue: 1 << 1)
    public static let option = KeyModifiers(rawValue: 1 << 2)
    public static let command = KeyModifiers(rawValue: 1 << 3)
}

/// One key press, platform-free. `key` is the unmodified base
/// character lowercased ("j", "3", "/", "[") or a special name
/// ("escape", "return", "delete", "tab", "space", "left", "right",
/// "up", "down"). Shifted symbols are base + shift exactly like the
/// web keyCodes: # is "3"+shift, * is "8"+shift, @ is "2"+shift,
/// ? is "/" + shift.
public struct KeyChord: Hashable, Sendable, CustomStringConvertible {
    public var key: String
    public var modifiers: KeyModifiers

    public init(key: String, modifiers: KeyModifiers = []) {
        self.key = key.count == 1 ? key.lowercased() : key
        self.modifiers = modifiers
    }

    public static func plain(_ key: String) -> KeyChord { KeyChord(key: key) }
    public static func ctrl(_ key: String) -> KeyChord { KeyChord(key: key, modifiers: [.control]) }
    public static func shift(_ key: String) -> KeyChord { KeyChord(key: key, modifiers: [.shift]) }
    public static func ctrlShift(_ key: String) -> KeyChord {
        KeyChord(key: key, modifiers: [.control, .shift])
    }
    public static func cmd(_ key: String) -> KeyChord { KeyChord(key: key, modifiers: [.command]) }

    public static let escape = KeyChord(key: "escape")
    public static let returnKey = KeyChord(key: "return")
    public static let delete = KeyChord(key: "delete")
    public static let tab = KeyChord(key: "tab")
    public static let leftArrow = KeyChord(key: "left")
    public static let rightArrow = KeyChord(key: "right")
    public static let upArrow = KeyChord(key: "up")
    public static let downArrow = KeyChord(key: "down")

    /// Shifted-symbol conveniences (US layout, web keyCodes parity).
    public static let hash = KeyChord.shift("3")       // #
    public static let asterisk = KeyChord.shift("8")   // *
    public static let atSign = KeyChord.shift("2")     // @
    public static let questionMark = KeyChord.shift("/") // ?

    /// iPad keyboards have no Esc: Cmd+. (iPadOS), Ctrl+[, and
    /// Ctrl+. all count as Escape everywhere (web
    /// isEscapeAlias, #340; Ctrl+. joined in the registry).
    public var isEscapeAlias: Bool {
        if modifiers.contains(.shift) || modifiers.contains(.option) { return false }
        if modifiers == [.command] { return key == "." }
        if modifiers == [.control] { return key == "[" || key == "." }
        return false
    }

    /// The chord as dispatched: escape aliases become true Escape
    /// before any scope sees them (web redispatchEscapeAlias).
    public var normalized: KeyChord { isEscapeAlias ? .escape : self }

    /// Dialog accept (design-system keyboard rule, #611):
    /// Ctrl+A exactly — no Cmd/Shift/Option variants. Cmd+A
    /// stays native select-all and must never accept a dialog,
    /// especially from a text field inside it (web 6461b4dd).
    public var isDialogAccept: Bool {
        key == "a" && modifiers == [.control]
    }

    public var description: String {
        var parts: [String] = []
        if modifiers.contains(.control) { parts.append("ctrl") }
        if modifiers.contains(.shift) { parts.append("shift") }
        if modifiers.contains(.option) { parts.append("opt") }
        if modifiers.contains(.command) { parts.append("cmd") }
        parts.append(key)
        return parts.joined(separator: "+")
    }
}

// MARK: - Shortcut table (one source for dispatch and Help)

/// Stable action ids. App views register closures by id; the Help
/// overlay renders rows from the same table, so help cannot drift
/// from what keys do.
public enum ShortcutID {
    public static let dialogAccept = "dialog.accept"
    public static let writingBulletList = "writing.bulletList"
    public static let globalToggleSearch = "global.toggleSearch"
    public static let globalAppNav = "global.appNav"
    public static let globalSearch = "global.search"
    public static let globalQuickSearch = "global.quickSearch"
    public static let globalQuickSearchCtrl = "global.quickSearchCtrl"
    public static let globalHelpQuestion = "global.help.question"
    public static let globalHelpCtrlSlash = "global.help.ctrlSlash"
    public static let globalHome = "global.home"
    public static let globalCreateNote = "global.createNote"
    public static let globalEscape = "global.escape"
    public static let globalViewFull = "global.view.full"
    public static let globalViewSlim = "global.view.slim"
    public static let globalViewGrid = "global.view.grid"
    public static let globalViewTile = "global.view.tile"
    public static let nativeNewNote = "native.newNote"
    public static let nativeStopTimer = "native.stopTimer"
    public static let nativeRefresh = "native.refresh"

    public static let searchClose = "search.close"
    public static let searchExecute = "search.execute"
    public static let searchBack = "search.back"
    public static let searchUp = "search.up"
    public static let searchDown = "search.down"

    public static let autocompleteClose = "autocomplete.close"
    public static let autocompleteBack = "autocomplete.back"
    public static let autocompleteSuggestIdeas = "autocomplete.suggestIdeas"

    public static let entityEdit = "entity.edit"
    public static let entitySave = "entity.save"
    public static let entityExitEdit = "entity.exitEdit"
    public static let entityStar = "entity.star"
    public static let entityDelete = "entity.delete"
    public static let entityNewNote = "entity.newNote"
    public static let entityEditPiles = "entity.editPiles"
    public static let entityJumpPile = "entity.jumpPile"
    public static let entityEditIdeas = "entity.editIdeas"
    public static let entityViewNotes = "entity.viewNotes"
    public static let entityNarrow = "entity.narrow"
    public static let entityRead = "entity.read"
    public static let entityImport = "entity.import"
    public static let entityUploadImages = "entity.uploadImages"
    public static let entityImportDone = "entity.importDone"
    public static let entityBack = "entity.back"

    public static let noteListNext = "noteList.next"
    public static let noteListPrev = "noteList.prev"
    public static let noteListOpenReturn = "noteList.openReturn"
    public static let noteListOpen = "noteList.open"
    public static let noteListEditKey = "noteList.editKey"
    public static let noteListEditCtrl = "noteList.editCtrl"
    public static let noteListDeselect = "noteList.deselect"
    public static let noteListPrevPage = "noteList.prevPage"
    public static let noteListNextPage = "noteList.nextPage"
    public static let noteListToggleSelect = "noteList.toggleSelect"
    public static let noteListSelectRange = "noteList.selectRange"
    public static let noteListSelectAll = "noteList.selectAll"
    public static let noteListDeleteSelected = "noteList.deleteSelected"
    public static let noteListAddIdea = "noteList.addIdea"
    public static let noteListAddWork = "noteList.addWork"
    public static let noteListAddAuthor = "noteList.addAuthor"
    public static let noteListAddPile = "noteList.addPile"
    public static let noteListJumpPile = "noteList.jumpPile"
    public static let noteListOcrSelected = "noteList.ocrSelected"
    public static let noteListSuggestSelected = "noteList.suggestSelected"
    public static let noteListCopySelected = "noteList.copySelected"

    public static let noteEditSave = "noteEdit.save"
    public static let noteEditExit = "noteEdit.exit"
    public static let noteEditFormat = "noteEdit.format"
    public static let noteEditSuggest = "noteEdit.suggest"
    public static let noteEditOcr = "noteEdit.ocr"
    public static let noteEditUpload = "noteEdit.upload"
    public static let noteEditReader = "noteEdit.reader"
    public static let noteEditToggleFields = "noteEdit.toggleFields"
    public static let noteEditPrevImage = "noteEdit.prevImage"
    public static let noteEditNextImage = "noteEdit.nextImage"
    public static let noteEditPrevImageKey = "noteEdit.prevImageKey"
    public static let noteEditNextImageKey = "noteEdit.nextImageKey"

    // Edit-ideas / edit-piles / edit-links modes (U8): Esc leaves
    // for Selected, Ctrl+A saves the staged scalars like EDIT,
    // image keys step like EDIT (web claims them in every edit
    // mode). Ctrl+S in EDIT_IDEAS suggests ideas — documented on
    // web but unhandled there; implemented here (plan §1).
    public static let noteIdeasSave = "noteIdeas.save"
    public static let noteIdeasExit = "noteIdeas.exit"
    public static let noteIdeasSuggest = "noteIdeas.suggest"
    public static let noteIdeasReader = "noteIdeas.reader"
    public static let noteIdeasPrevImage = "noteIdeas.prevImage"
    public static let noteIdeasNextImage = "noteIdeas.nextImage"
    public static let noteIdeasPrevImageKey = "noteIdeas.prevImageKey"
    public static let noteIdeasNextImageKey = "noteIdeas.nextImageKey"
    public static let notePilesModeSave = "notePilesMode.save"
    public static let notePilesModeExit = "notePilesMode.exit"
    public static let notePilesModeReader = "notePilesMode.reader"
    public static let notePilesModePrevImage = "notePilesMode.prevImage"
    public static let notePilesModeNextImage = "notePilesMode.nextImage"
    public static let notePilesModePrevImageKey = "notePilesMode.prevImageKey"
    public static let notePilesModeNextImageKey = "notePilesMode.nextImageKey"
    public static let noteLinksModeSave = "noteLinksMode.save"
    public static let noteLinksModeExit = "noteLinksMode.exit"
    public static let noteLinksModeReader = "noteLinksMode.reader"
    public static let noteLinksModePrevImage = "noteLinksMode.prevImage"
    public static let noteLinksModeNextImage = "noteLinksMode.nextImage"
    public static let noteLinksModePrevImageKey = "noteLinksMode.prevImageKey"
    public static let noteLinksModeNextImageKey = "noteLinksMode.nextImageKey"

    public static let noteSelectedEdit = "noteSelected.edit"
    public static let noteSelectedEditIdeas = "noteSelected.editIdeas"
    public static let noteSelectedEditPiles = "noteSelected.editPiles"
    public static let noteSelectedJumpPile = "noteSelected.jumpPile"
    public static let noteSelectedStar = "noteSelected.star"
    public static let noteSelectedDelete = "noteSelected.delete"
    public static let noteSelectedCopyNick = "noteSelected.copyNick"
    public static let noteSelectedMore = "noteSelected.more"
    public static let noteSelectedZoom = "noteSelected.zoom"
    public static let noteSelectedReader = "noteSelected.reader"
    public static let noteSelectedLinks = "noteSelected.links"
    public static let noteSelectedLinksAlias = "noteSelected.linksAlias"
    public static let noteSelectedPrevImage = "noteSelected.prevImage"
    public static let noteSelectedNextImage = "noteSelected.nextImage"
    public static let noteSelectedPrevImageKey = "noteSelected.prevImageKey"
    public static let noteSelectedNextImageKey = "noteSelected.nextImageKey"

    public static let flipFast = "flip.fast"
    public static let flipMed = "flip.med"
    public static let flipSlow = "flip.slow"
    public static let flipNext = "flip.next"
    public static let flipPrev = "flip.prev"
    public static let flipDealAgain = "flip.dealAgain"

    // U13 surfaces: Maintenance acts on the next pending task
    // (web ENTITY_PAGE scope); Import submits/cancels from its
    // text box (web ENTITY_EDIT scope).
    public static let maintenanceDryRun = "maintenance.dryRun"
    public static let maintenanceRun = "maintenance.run"
    public static let maintenanceConfirm = "maintenance.confirm"
    public static let maintenanceCancel = "maintenance.cancel"

    // Edition front page (web Edition.tsx key map): j/k move,
    // Enter reads, e/l/r/x/d/o act, +/- thumbs, plain 1-8
    // jumps to a section (never Cmd/Ctrl+digit).
    public static let editionNext = "edition.next"
    public static let editionNextArrow = "edition.nextArrow"
    public static let editionPrev = "edition.prev"
    public static let editionPrevArrow = "edition.prevArrow"
    public static let editionRead = "edition.read"
    public static let editionEmail = "edition.email"
    public static let editionLooseEnds = "edition.looseEnds"
    public static let editionReadLater = "edition.readLater"
    public static let editionMarkRead = "edition.markRead"
    public static let editionShowRead = "edition.showRead"
    public static let editionCoverage = "edition.coverage"
    public static let editionThumbUp = "edition.thumbUp"
    public static let editionThumbUpAlias = "edition.thumbUpAlias"
    public static let editionThumbDown = "edition.thumbDown"
    public static let editionBack = "edition.back"
    public static func editionSection(_ n: Int) -> String { "edition.section\(n)" }
}

/// Help overlay sections (web HelpOverlay order).
public enum HelpSectionID: String, CaseIterable, Hashable, Sendable {
    case global, searchBar, entityPage, selectingNotes, noteListFull, flip, noteEditing
    case edition

    public var title: String {
        switch self {
        case .global: return "Universal"
        case .searchBar: return "Search Bar"
        case .entityPage: return "Entity Page"
        case .selectingNotes: return "Selecting Notes"
        case .noteListFull: return "Note List (Full View)"
        case .flip: return "Flip"
        case .noteEditing: return "Note Editing"
        case .edition: return "Edition"
        }
    }
}

/// One binding: a chord in a scope, what it does, and where Help
/// shows it (empty `help` = real binding, not listed, like the
/// web's component-local autocomplete arrows).
public struct ShortcutBinding: Hashable, Sendable {
    public var id: String
    public var scope: KeyboardScopeID
    public var chord: KeyChord
    /// Key as shown in Help ("Ctrl+O", "#").
    public var display: String
    public var action: String
    public var help: [HelpSectionID]

    public init(id: String, scope: KeyboardScopeID, chord: KeyChord,
                display: String, action: String, help: [HelpSectionID] = []) {
        self.id = id
        self.scope = scope
        self.chord = chord
        self.display = display
        self.action = action
        self.help = help
    }
}

/// Every binding the app registers, in Help order. Web source:
/// `site/KeyboardContext.tsx` shortcuts + KEYBOARD_SHORTCUTS.md;
/// `native.*` rows are the Cmd equivalents the command menus own
/// (plan §2.7: menus keep only Cmd; the table still documents them
/// so Help stays one list). Bindings with no native action yet are
/// omitted rather than advertised.
public enum ShortcutTable {
    public static let all: [ShortcutBinding] =
        dialogBindings + globalBindings + searchBindings + autocompleteBindings + entityBindings
        + noteListBindings + noteEditBindings + noteModeBindings + noteSelectedBindings + flipBindings
        + maintenanceBindings + editionBindings + writingBindings

    /// Writing editor (Mac, #646): Ctrl+Shift+B toggles a
    /// bullet list over the selected lines; the WTextView owns
    /// the key, this row registers it for Help and the router.
    static let writingBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.writingBulletList, scope: .writing, chord: .ctrlShift("b"),
              display: "Ctrl+Shift+B", action: "Bullet list over selected lines", help: [.global]),
    ]

    public static func bindings(in scope: KeyboardScopeID) -> [ShortcutBinding] {
        all.filter { $0.scope == scope }
    }

    public static func binding(id: String) -> ShortcutBinding? {
        all.first { $0.id == id }
    }

    /// Dialog accept: Ctrl+A only (#611). There is no Cmd row:
    /// Cmd+A must fall through to native select-all, including
    /// in text fields inside an open dialog.
    static let dialogBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.dialogAccept, scope: .dialog, chord: .ctrl("a"),
              display: "Ctrl+A", action: "Accept open dialog", help: [.global]),
    ]

    static let globalBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.globalToggleSearch, scope: .global, chord: .ctrl("o"),
              display: "Ctrl+O", action: "Toggle search (quick bar)", help: [.global]),
        // Quick app navigation (#613, web appnav.toggle).
        .init(id: ShortcutID.globalAppNav, scope: .global, chord: .ctrlShift("o"),
              display: "Ctrl+Shift+O", action: "Quick app navigation", help: [.global]),
        .init(id: ShortcutID.globalSearch, scope: .global, chord: .plain("/"),
              display: "/", action: "Search (quick bar)", help: [.global]),
        .init(id: ShortcutID.globalQuickSearch, scope: .global, chord: .cmd("k"),
              display: "⌘K", action: "Quick search", help: [.global]),
        // Registry: Cmd/Ctrl+K both mean quick search (#455/#458).
        // Edit scopes keep Ctrl+K for next-image; they outrank
        // global, so this only fires where they do not claim it.
        .init(id: ShortcutID.globalQuickSearchCtrl, scope: .global, chord: .ctrl("k"),
              display: "Ctrl+K", action: "Quick search", help: [.global]),
        .init(id: ShortcutID.globalHelpQuestion, scope: .global, chord: .questionMark,
              display: "?", action: "Toggle this help", help: [.global]),
        .init(id: ShortcutID.globalHelpCtrlSlash, scope: .global, chord: .ctrl("/"),
              display: "Ctrl+/", action: "Toggle this help", help: [.global]),
        .init(id: ShortcutID.globalHome, scope: .global, chord: .plain("h"),
              display: "h", action: "Home (Notes)", help: [.global]),
        .init(id: ShortcutID.globalCreateNote, scope: .global, chord: .plain("c"),
              display: "c", action: "Create a note", help: [.global]),
        // No native `d` theme cycle: appearance follows the OS
        // (user decision 2026-12-03), so Help must not promise it.
        .init(id: ShortcutID.globalEscape, scope: .global, chord: .escape,
              display: "⌘. / Ctrl+[ / Ctrl+.", action: "Same as Escape", help: [.global]),
        .init(id: ShortcutID.globalViewFull, scope: .global, chord: .ctrlShift("1"),
              display: "Ctrl+Shift+1", action: "Full view", help: [.global]),
        .init(id: ShortcutID.globalViewSlim, scope: .global, chord: .ctrlShift("2"),
              display: "Ctrl+Shift+2", action: "Slim view", help: [.global]),
        .init(id: ShortcutID.globalViewGrid, scope: .global, chord: .ctrlShift("3"),
              display: "Ctrl+Shift+3", action: "Grid view", help: [.global]),
        .init(id: ShortcutID.globalViewTile, scope: .global, chord: .ctrlShift("4"),
              display: "Ctrl+Shift+4", action: "Tile view", help: [.global]),
        .init(id: ShortcutID.nativeNewNote, scope: .global, chord: .cmd("n"),
              display: "⌘N", action: "New note", help: [.global]),
        .init(id: ShortcutID.nativeStopTimer, scope: .global,
              chord: KeyChord(key: "t", modifiers: [.command, .shift]),
              display: "⌘⇧T", action: "Stop timer (while one runs)", help: [.global]),
    ] + macGlobalExtras

    /// Mac platform extras (registry `commonplace-mac`): Cmd+R
    /// reloads, bound through the router's global actions in the
    /// regular shell (the sidebar Refresh row is iPad-only since
    /// #469) — listed so no live Mac binding is unregistered
    /// (#458). Empty on iOS, where the registry does not bind it
    /// and Help must not promise it (#459).
    static let macGlobalExtras: [ShortcutBinding] = {
        #if os(macOS)
        return [
            .init(id: ShortcutID.nativeRefresh, scope: .global, chord: .cmd("r"),
                  display: "⌘R", action: "Reload current view (Mac)", help: [.global]),
        ]
        #else
        return []
        #endif
    }()

    static let searchBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.searchExecute, scope: .searchBar, chord: .returnKey,
              display: "Enter", action: "Execute command", help: [.searchBar]),
        .init(id: ShortcutID.searchBack, scope: .searchBar, chord: .delete,
              display: "Backspace", action: "Go back (when empty)", help: [.searchBar]),
        .init(id: ShortcutID.searchClose, scope: .searchBar, chord: .escape,
              display: "Escape", action: "Close search bar", help: [.searchBar]),
        .init(id: ShortcutID.searchUp, scope: .searchBar, chord: .upArrow,
              display: "↑", action: "Previous suggestion"),
        .init(id: ShortcutID.searchDown, scope: .searchBar, chord: .downArrow,
              display: "↓", action: "Next suggestion"),
    ]

    static let autocompleteBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.autocompleteClose, scope: .autocomplete, chord: .escape,
              display: "Escape", action: "Close autocomplete"),
        .init(id: ShortcutID.autocompleteBack, scope: .autocomplete, chord: .delete,
              display: "Backspace", action: "Go back (when empty)"),
        .init(id: ShortcutID.autocompleteSuggestIdeas, scope: .autocomplete, chord: .ctrl("s"),
              display: "Ctrl+S", action: "Suggest ideas (AI)"),
    ]

    static let entityBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.entityEdit, scope: .entityPage, chord: .ctrl("e"),
              display: "Ctrl+E", action: "Edit details", help: [.entityPage]),
        .init(id: ShortcutID.entitySave, scope: .entityEdit, chord: .ctrl("a"),
              display: "Ctrl+A", action: "Save changes", help: [.entityPage]),
        .init(id: ShortcutID.entityStar, scope: .entityPage, chord: .ctrl("s"),
              display: "Ctrl+S", action: "Star / unstar", help: [.entityPage]),
        .init(id: ShortcutID.entityNewNote, scope: .entityPage, chord: .ctrl("n"),
              display: "Ctrl+N", action: "Create new note", help: [.entityPage]),
        // Plain key edits the assignment, Ctrl+key jumps to it
        // (registry ruling 2026-12-12, #455/#458).
        .init(id: ShortcutID.entityEditPiles, scope: .entityPage, chord: .plain("p"),
              display: "p", action: "Edit piles", help: [.entityPage]),
        .init(id: ShortcutID.entityJumpPile, scope: .entityPage, chord: .ctrl("p"),
              display: "Ctrl+P", action: "Go to pile", help: [.entityPage]),
        .init(id: ShortcutID.entityEditIdeas, scope: .entityPage, chord: .ctrl("t"),
              display: "Ctrl+T", action: "Edit ideas (work)", help: [.entityPage]),
        .init(id: ShortcutID.entityViewNotes, scope: .entityPage, chord: .plain("v"),
              display: "v", action: "View notes / all", help: [.entityPage]),
        .init(id: ShortcutID.entityNarrow, scope: .entityPage, chord: .plain("f"),
              display: "f", action: "Narrow (filter)", help: [.entityPage]),
        .init(id: ShortcutID.entityRead, scope: .entityPage, chord: .plain("r"),
              display: "r", action: "Read (work)", help: [.entityPage]),
        .init(id: ShortcutID.entityImport, scope: .entityPage, chord: .plain("i"),
              display: "i", action: "Import (work)", help: [.entityPage]),
        .init(id: ShortcutID.entityUploadImages, scope: .entityPage, chord: .ctrl("u"),
              display: "Ctrl+U", action: "Upload images (work)", help: [.entityPage]),
        .init(id: ShortcutID.entityImportDone, scope: .entityEdit,
              chord: KeyChord(key: "return", modifiers: [.control]),
              display: "Ctrl+Enter", action: "Finish import (work)", help: [.entityPage]),
        .init(id: ShortcutID.entityBack, scope: .entityPage, chord: .plain("b"),
              display: "b", action: "Back to author", help: [.entityPage]),
        .init(id: ShortcutID.entityDelete, scope: .entityPage, chord: .hash,
              display: "#", action: "Delete (asks first)", help: [.entityPage]),
        .init(id: ShortcutID.entityExitEdit, scope: .entityEdit, chord: .escape,
              display: "Escape", action: "Exit edit mode", help: [.entityPage]),
    ]

    static let noteListBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.noteListNext, scope: .noteList, chord: .plain("j"),
              display: "j", action: "Next note", help: [.noteListFull]),
        .init(id: ShortcutID.noteListPrev, scope: .noteList, chord: .plain("k"),
              display: "k", action: "Previous note", help: [.noteListFull]),
        .init(id: ShortcutID.noteListOpenReturn, scope: .noteList, chord: .returnKey,
              display: "Enter", action: "Open note", help: [.noteListFull]),
        .init(id: ShortcutID.noteListOpen, scope: .noteList, chord: .plain("o"),
              display: "o", action: "Open selected note", help: [.noteListFull]),
        .init(id: ShortcutID.noteListEditKey, scope: .noteList, chord: .plain("e"),
              display: "e", action: "Edit note", help: [.noteListFull]),
        .init(id: ShortcutID.noteListEditCtrl, scope: .noteList, chord: .ctrl("e"),
              display: "Ctrl+E", action: "Edit note", help: [.noteListFull]),
        .init(id: ShortcutID.noteListDeselect, scope: .noteList, chord: .escape,
              display: "Escape", action: "Deselect", help: [.noteListFull]),
        .init(id: ShortcutID.noteListToggleSelect, scope: .noteList, chord: .plain("x"),
              display: "x", action: "Select focused note", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListSelectRange, scope: .noteList, chord: .shift("x"),
              display: "X", action: "Select range to focused", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListSelectAll, scope: .noteList, chord: .asterisk,
              display: "*", action: "Select all / none", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListDeleteSelected, scope: .noteList, chord: .hash,
              display: "#", action: "Delete selected", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListAddIdea, scope: .noteList, chord: .ctrl("t"),
              display: "Ctrl+T", action: "Add idea to selected", help: [.selectingNotes, .noteListFull]),
        .init(id: ShortcutID.noteListAddWork, scope: .noteList, chord: .plain("w"),
              display: "w", action: "Add work to selected", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListAddAuthor, scope: .noteList, chord: .atSign,
              display: "@", action: "Add author to selected", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListAddPile, scope: .noteList, chord: .plain("p"),
              display: "p", action: "Add pile to selected", help: [.selectingNotes, .noteListFull]),
        .init(id: ShortcutID.noteListJumpPile, scope: .noteList, chord: .ctrl("p"),
              display: "Ctrl+P", action: "Go to focused note's pile", help: [.noteListFull]),
        .init(id: ShortcutID.noteListOcrSelected, scope: .noteList, chord: .ctrl("r"),
              display: "Ctrl+R", action: "OCR selected", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListSuggestSelected, scope: .noteList, chord: .ctrl("s"),
              display: "Ctrl+S", action: "Suggest titles for selected", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListCopySelected, scope: .noteList, chord: .plain("y"),
              display: "y", action: "Copy selected as list", help: [.selectingNotes]),
        .init(id: ShortcutID.noteListPrevPage, scope: .noteList, chord: .plain("["),
              display: "[", action: "Previous page", help: [.selectingNotes, .noteListFull]),
        .init(id: ShortcutID.noteListNextPage, scope: .noteList, chord: .plain("]"),
              display: "]", action: "Next page", help: [.selectingNotes, .noteListFull]),
    ]

    static let noteEditBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.noteEditSave, scope: .noteEdit, chord: .ctrl("a"),
              display: "Ctrl+A", action: "Save changes", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditExit, scope: .noteEdit, chord: .escape,
              display: "Escape", action: "Exit edit mode", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditFormat, scope: .noteEdit, chord: .ctrl("f"),
              display: "Ctrl+F", action: "Format text", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditSuggest, scope: .noteEdit, chord: .ctrl("s"),
              display: "Ctrl+S", action: "Suggest title (AI)", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditOcr, scope: .noteEdit, chord: .ctrl("r"),
              display: "Ctrl+R", action: "Run OCR", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditUpload, scope: .noteEdit, chord: .ctrl("u"),
              display: "Ctrl+U", action: "Upload images", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditReader, scope: .noteEdit, chord: .ctrl("i"),
              display: "Ctrl+I", action: "Image beside text", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditToggleFields, scope: .noteEdit, chord: .ctrl("m"),
              display: "Ctrl+M", action: "Fewer / all fields", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditPrevImage, scope: .noteEdit, chord: .ctrl("j"),
              display: "Ctrl+J", action: "Previous image", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditNextImage, scope: .noteEdit, chord: .ctrl("k"),
              display: "Ctrl+K", action: "Next image", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditPrevImageKey, scope: .noteEdit, chord: .leftArrow,
              display: "←", action: "Previous image", help: [.noteEditing]),
        .init(id: ShortcutID.noteEditNextImageKey, scope: .noteEdit, chord: .rightArrow,
              display: "→", action: "Next image", help: [.noteEditing]),
    ]

    // EDIT_IDEAS / EDIT_PILES / EDIT_LINKS (U8). Help lists each
    // chord once (under the ideas rows); the piles/links copies
    // are real bindings with no Help row of their own.
    static let noteModeBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.noteIdeasSave, scope: .noteEditIdeas, chord: .ctrl("a"),
              display: "Ctrl+A", action: "Save changes", help: []),
        .init(id: ShortcutID.noteIdeasExit, scope: .noteEditIdeas, chord: .escape,
              display: "Escape", action: "Done editing ideas", help: [.noteEditing]),
        .init(id: ShortcutID.noteIdeasSuggest, scope: .noteEditIdeas, chord: .ctrl("s"),
              display: "Ctrl+S", action: "Suggest ideas (AI)", help: [.noteEditing]),
        .init(id: ShortcutID.noteIdeasReader, scope: .noteEditIdeas, chord: .ctrl("i"),
              display: "Ctrl+I", action: "Image beside text", help: []),
        .init(id: ShortcutID.noteIdeasPrevImage, scope: .noteEditIdeas, chord: .ctrl("j"),
              display: "Ctrl+J", action: "Previous image", help: []),
        .init(id: ShortcutID.noteIdeasNextImage, scope: .noteEditIdeas, chord: .ctrl("k"),
              display: "Ctrl+K", action: "Next image", help: []),
        .init(id: ShortcutID.noteIdeasPrevImageKey, scope: .noteEditIdeas, chord: .leftArrow,
              display: "←", action: "Previous image", help: []),
        .init(id: ShortcutID.noteIdeasNextImageKey, scope: .noteEditIdeas, chord: .rightArrow,
              display: "→", action: "Next image", help: []),
        .init(id: ShortcutID.notePilesModeSave, scope: .noteEditPiles, chord: .ctrl("a"),
              display: "Ctrl+A", action: "Save changes", help: []),
        .init(id: ShortcutID.notePilesModeExit, scope: .noteEditPiles, chord: .escape,
              display: "Escape", action: "Done editing piles", help: []),
        .init(id: ShortcutID.notePilesModeReader, scope: .noteEditPiles, chord: .ctrl("i"),
              display: "Ctrl+I", action: "Image beside text", help: []),
        .init(id: ShortcutID.notePilesModePrevImage, scope: .noteEditPiles, chord: .ctrl("j"),
              display: "Ctrl+J", action: "Previous image", help: []),
        .init(id: ShortcutID.notePilesModeNextImage, scope: .noteEditPiles, chord: .ctrl("k"),
              display: "Ctrl+K", action: "Next image", help: []),
        .init(id: ShortcutID.notePilesModePrevImageKey, scope: .noteEditPiles, chord: .leftArrow,
              display: "←", action: "Previous image", help: []),
        .init(id: ShortcutID.notePilesModeNextImageKey, scope: .noteEditPiles, chord: .rightArrow,
              display: "→", action: "Next image", help: []),
        .init(id: ShortcutID.noteLinksModeSave, scope: .noteEditLinks, chord: .ctrl("a"),
              display: "Ctrl+A", action: "Save changes", help: []),
        .init(id: ShortcutID.noteLinksModeExit, scope: .noteEditLinks, chord: .escape,
              display: "Escape", action: "Done editing links", help: []),
        .init(id: ShortcutID.noteLinksModeReader, scope: .noteEditLinks, chord: .ctrl("i"),
              display: "Ctrl+I", action: "Image beside text", help: []),
        .init(id: ShortcutID.noteLinksModePrevImage, scope: .noteEditLinks, chord: .ctrl("j"),
              display: "Ctrl+J", action: "Previous image", help: []),
        .init(id: ShortcutID.noteLinksModeNextImage, scope: .noteEditLinks, chord: .ctrl("k"),
              display: "Ctrl+K", action: "Next image", help: []),
        .init(id: ShortcutID.noteLinksModePrevImageKey, scope: .noteEditLinks, chord: .leftArrow,
              display: "←", action: "Previous image", help: []),
        .init(id: ShortcutID.noteLinksModeNextImageKey, scope: .noteEditLinks, chord: .rightArrow,
              display: "→", action: "Next image", help: []),
    ]

    static let noteSelectedBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.noteSelectedEdit, scope: .noteSelected, chord: .ctrl("e"),
              display: "Ctrl+E", action: "Edit note", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedEditIdeas, scope: .noteSelected, chord: .ctrl("t"),
              display: "Ctrl+T", action: "Edit ideas", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedEditPiles, scope: .noteSelected, chord: .plain("p"),
              display: "p", action: "Edit piles", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedJumpPile, scope: .noteSelected, chord: .ctrl("p"),
              display: "Ctrl+P", action: "Go to pile", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedStar, scope: .noteSelected, chord: .ctrl("s"),
              display: "Ctrl+S", action: "Star / unstar note", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedCopyNick, scope: .noteSelected, chord: .plain("y"),
              display: "y", action: "Copy nick", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedMore, scope: .noteSelected, chord: .plain("m"),
              display: "m", action: "Show more of a long note", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedZoom, scope: .noteSelected, chord: .plain("z"),
              display: "z", action: "Zoom open image", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedReader, scope: .noteSelected, chord: .ctrl("i"),
              display: "Ctrl+I", action: "Image beside text", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedLinks, scope: .noteSelected, chord: .ctrl("l"),
              display: "Ctrl+L", action: "Edit links", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedLinksAlias, scope: .noteSelected, chord: .ctrlShift("l"),
              display: "Ctrl+Shift+L", action: "Edit links", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedDelete, scope: .noteSelected, chord: .hash,
              display: "#", action: "Delete note", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedPrevImage, scope: .noteSelected, chord: .ctrl("j"),
              display: "Ctrl+J", action: "Previous image", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedNextImage, scope: .noteSelected, chord: .ctrl("k"),
              display: "Ctrl+K", action: "Next image", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedPrevImageKey, scope: .noteSelected, chord: .leftArrow,
              display: "←", action: "Previous image", help: [.noteEditing]),
        .init(id: ShortcutID.noteSelectedNextImageKey, scope: .noteSelected, chord: .rightArrow,
              display: "→", action: "Next image", help: [.noteEditing]),
    ]

    static let flipBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.flipFast, scope: .flip, chord: .plain("1"),
              display: "1", action: "See again fast", help: [.flip]),
        .init(id: ShortcutID.flipMed, scope: .flip, chord: .plain("2"),
              display: "2", action: "See again medium", help: [.flip]),
        .init(id: ShortcutID.flipSlow, scope: .flip, chord: .plain("3"),
              display: "3", action: "See again slow", help: [.flip]),
        .init(id: ShortcutID.flipNext, scope: .flip, chord: .plain("n"),
              display: "n", action: "Next card", help: [.flip]),
        .init(id: ShortcutID.flipPrev, scope: .flip, chord: .plain("p"),
              display: "p", action: "Previous card", help: [.flip]),
        .init(id: ShortcutID.flipDealAgain, scope: .flip, chord: .returnKey,
              display: "Enter", action: "Deal again (deck done)", help: [.flip]),
    ]

    // Web Maintenance (ENTITY_PAGE): Shift+D dry-runs and Shift+R
    // arms the next pending task; Enter confirms, Esc cancels.
    // Not in Help (web doesn't list them either).
    static let maintenanceBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.maintenanceDryRun, scope: .entityPage, chord: .shift("d"),
              display: "Shift+D", action: "Dry run next maintenance task"),
        .init(id: ShortcutID.maintenanceRun, scope: .entityPage, chord: .shift("r"),
              display: "Shift+R", action: "Run next maintenance task (asks first)"),
        .init(id: ShortcutID.maintenanceConfirm, scope: .entityPage, chord: .returnKey,
              display: "Enter", action: "Confirm maintenance run"),
        .init(id: ShortcutID.maintenanceCancel, scope: .entityPage, chord: .escape,
              display: "Escape", action: "Cancel maintenance run"),
    ]

    // Edition front page (web Edition.tsx): the same rows the
    // web help dialog lists, in its order. Arrows and the
    // unshifted = are real bindings with no row of their own.
    static let editionBindings: [ShortcutBinding] = [
        .init(id: ShortcutID.editionNext, scope: .edition, chord: .plain("j"),
              display: "j", action: "Next story", help: [.edition]),
        .init(id: ShortcutID.editionNextArrow, scope: .edition, chord: .downArrow,
              display: "↓", action: "Next story"),
        .init(id: ShortcutID.editionPrev, scope: .edition, chord: .plain("k"),
              display: "k", action: "Previous story", help: [.edition]),
        .init(id: ShortcutID.editionPrevArrow, scope: .edition, chord: .upArrow,
              display: "↑", action: "Previous story"),
        .init(id: ShortcutID.editionRead, scope: .edition, chord: .returnKey,
              display: "Enter", action: "Read in Read Later", help: [.edition]),
        .init(id: ShortcutID.editionEmail, scope: .edition, chord: .plain("e"),
              display: "e", action: "Email", help: [.edition]),
        .init(id: ShortcutID.editionLooseEnds, scope: .edition, chord: .plain("l"),
              display: "l", action: "Send to Loose Ends", help: [.edition]),
        .init(id: ShortcutID.editionReadLater, scope: .edition, chord: .plain("r"),
              display: "r", action: "Read later", help: [.edition]),
        .init(id: ShortcutID.editionMarkRead, scope: .edition, chord: .plain("x"),
              display: "x", action: "Mark read", help: [.edition]),
        .init(id: ShortcutID.editionShowRead, scope: .edition, chord: .plain("d"),
              display: "d", action: "Show / hide read", help: [.edition]),
        .init(id: ShortcutID.editionCoverage, scope: .edition, chord: .plain("o"),
              display: "o", action: "Other outlets covering this story", help: [.edition]),
        .init(id: ShortcutID.editionThumbUp, scope: .edition, chord: .shift("="),
              display: "+", action: "More like this", help: [.edition]),
        .init(id: ShortcutID.editionThumbUpAlias, scope: .edition, chord: .plain("="),
              display: "=", action: "More like this"),
        .init(id: ShortcutID.editionThumbDown, scope: .edition, chord: .plain("-"),
              display: "-", action: "Less like this", help: [.edition]),
        .init(id: ShortcutID.editionBack, scope: .edition, chord: .escape,
              display: "Escape", action: "Escape / close", help: [.edition]),
    ] + (1...8).map { n in
        ShortcutBinding(
            id: ShortcutID.editionSection(n), scope: .edition,
            chord: .plain("\(n)"), display: n == 1 ? "1–8" : "\(n)",
            action: "Jump to section (plain digit, no Cmd/Ctrl)",
            help: n == 1 ? [.edition] : [])
    }

}

/// Native binding id -> registry concept, for every binding
/// Help may list (#550/#551). Help renders a row only when its
/// concept is in the canonical registry; an id with no row
/// here (or a concept the registry dropped) silently leaves
/// Help while the binding itself keeps working, exactly like
/// the web overlay. The contract test keeps the registry ->
/// native direction honest; this map is the native -> registry
/// half, so keep them in step.
extension ShortcutTable {
    public static let registryConcepts: [String: String] = [
        ShortcutID.dialogAccept: "dialog.accept",
        ShortcutID.writingBulletList: "edit.bulletList",
        ShortcutID.globalToggleSearch: "quickbar.toggle",
        ShortcutID.globalAppNav: "appnav.toggle",
        ShortcutID.globalSearch: "quickbar.open",
        ShortcutID.globalQuickSearch: "search.quick",
        ShortcutID.globalQuickSearchCtrl: "search.quick",
        ShortcutID.globalHelpQuestion: "help.toggle",
        ShortcutID.globalHelpCtrlSlash: "help.toggle",
        ShortcutID.globalHome: "nav.home",
        ShortcutID.globalCreateNote: "item.create",
        ShortcutID.globalEscape: "escape",
        ShortcutID.globalViewFull: "view.full",
        ShortcutID.globalViewSlim: "view.slim",
        ShortcutID.globalViewGrid: "view.grid",
        ShortcutID.globalViewTile: "view.tile",
        ShortcutID.nativeNewNote: "item.create",
        ShortcutID.nativeStopTimer: "timer.stop",
        ShortcutID.nativeRefresh: "nav.reload",
        ShortcutID.entityEdit: "item.edit",
        ShortcutID.entitySave: "edit.save",
        ShortcutID.entityStar: "item.starOrSuggest",
        ShortcutID.entityNewNote: "item.createInContext",
        ShortcutID.entityEditPiles: "assign.container",
        ShortcutID.entityJumpPile: "jump.container",
        ShortcutID.entityEditIdeas: "assign.tags",
        ShortcutID.entityViewNotes: "entity.viewNotes",
        ShortcutID.entityNarrow: "entity.narrow",
        ShortcutID.entityRead: "entity.read",
        ShortcutID.entityImport: "entity.import",
        ShortcutID.entityUploadImages: "image.upload",
        ShortcutID.entityBack: "entity.back",
        ShortcutID.entityDelete: "item.delete",
        ShortcutID.entityExitEdit: "escape",
        ShortcutID.noteListNext: "list.next",
        ShortcutID.noteListPrev: "list.prev",
        ShortcutID.noteListOpenReturn: "item.open",
        ShortcutID.noteListOpen: "item.openPage",
        ShortcutID.noteListEditKey: "item.edit",
        ShortcutID.noteListEditCtrl: "item.edit",
        ShortcutID.noteListDeselect: "escape",
        ShortcutID.noteListToggleSelect: "select.toggle",
        ShortcutID.noteListSelectRange: "select.range",
        ShortcutID.noteListSelectAll: "select.all",
        ShortcutID.noteListDeleteSelected: "item.delete",
        ShortcutID.noteListAddIdea: "assign.tags",
        ShortcutID.noteListAddWork: "assign.work",
        ShortcutID.noteListAddAuthor: "assign.author",
        ShortcutID.noteListAddPile: "assign.container",
        ShortcutID.noteListJumpPile: "jump.container",
        ShortcutID.noteListOcrSelected: "item.ocr",
        ShortcutID.noteListSuggestSelected: "item.starOrSuggest",
        ShortcutID.noteListCopySelected: "item.copy",
        ShortcutID.noteListPrevPage: "page.prev",
        ShortcutID.noteListNextPage: "page.next",
        ShortcutID.noteEditSave: "edit.save",
        ShortcutID.noteEditExit: "escape",
        ShortcutID.noteEditFormat: "edit.format",
        ShortcutID.noteEditSuggest: "item.starOrSuggest",
        ShortcutID.noteEditOcr: "item.ocr",
        ShortcutID.noteEditUpload: "image.upload",
        ShortcutID.noteEditReader: "image.besideText",
        ShortcutID.noteEditToggleFields: "edit.toggleFields",
        ShortcutID.noteEditPrevImage: "image.prev",
        ShortcutID.noteEditNextImage: "image.next",
        ShortcutID.noteEditPrevImageKey: "image.prev",
        ShortcutID.noteEditNextImageKey: "image.next",
        ShortcutID.noteIdeasSave: "edit.save",
        ShortcutID.noteIdeasExit: "escape",
        ShortcutID.noteIdeasSuggest: "item.starOrSuggest",
        ShortcutID.noteIdeasReader: "image.besideText",
        ShortcutID.noteIdeasPrevImage: "image.prev",
        ShortcutID.noteIdeasNextImage: "image.next",
        ShortcutID.noteIdeasPrevImageKey: "image.prev",
        ShortcutID.noteIdeasNextImageKey: "image.next",
        ShortcutID.notePilesModeSave: "edit.save",
        ShortcutID.notePilesModeExit: "escape",
        ShortcutID.notePilesModeReader: "image.besideText",
        ShortcutID.notePilesModePrevImage: "image.prev",
        ShortcutID.notePilesModeNextImage: "image.next",
        ShortcutID.notePilesModePrevImageKey: "image.prev",
        ShortcutID.notePilesModeNextImageKey: "image.next",
        ShortcutID.noteLinksModeSave: "edit.save",
        ShortcutID.noteLinksModeExit: "escape",
        ShortcutID.noteLinksModeReader: "image.besideText",
        ShortcutID.noteLinksModePrevImage: "image.prev",
        ShortcutID.noteLinksModeNextImage: "image.next",
        ShortcutID.noteLinksModePrevImageKey: "image.prev",
        ShortcutID.noteLinksModeNextImageKey: "image.next",
        ShortcutID.noteSelectedEdit: "item.edit",
        ShortcutID.noteSelectedEditIdeas: "assign.tags",
        ShortcutID.noteSelectedEditPiles: "assign.container",
        ShortcutID.noteSelectedJumpPile: "jump.container",
        ShortcutID.noteSelectedStar: "item.starOrSuggest",
        ShortcutID.noteSelectedCopyNick: "item.copy",
        ShortcutID.noteSelectedMore: "item.showMore",
        ShortcutID.noteSelectedZoom: "image.zoom",
        ShortcutID.noteSelectedReader: "image.besideText",
        ShortcutID.noteSelectedLinks: "item.link",
        ShortcutID.noteSelectedLinksAlias: "item.link",
        ShortcutID.noteSelectedDelete: "item.delete",
        ShortcutID.noteSelectedPrevImage: "image.prev",
        ShortcutID.noteSelectedNextImage: "image.next",
        ShortcutID.noteSelectedPrevImageKey: "image.prev",
        ShortcutID.noteSelectedNextImageKey: "image.next",
        ShortcutID.flipFast: "review.fast",
        ShortcutID.flipMed: "review.med",
        ShortcutID.flipSlow: "review.slow",
        ShortcutID.flipNext: "review.next",
        ShortcutID.flipPrev: "review.prev",
        ShortcutID.flipDealAgain: "review.dealAgain",
        ShortcutID.maintenanceDryRun: "maintenance.dryRun",
        ShortcutID.maintenanceRun: "maintenance.run",
        ShortcutID.editionNext: "edition.next",
        ShortcutID.editionNextArrow: "edition.next",
        ShortcutID.editionPrev: "edition.prev",
        ShortcutID.editionPrevArrow: "edition.prev",
        ShortcutID.editionRead: "edition.read",
        ShortcutID.editionEmail: "edition.email",
        ShortcutID.editionLooseEnds: "edition.looseEnds",
        ShortcutID.editionReadLater: "edition.readLater",
        ShortcutID.editionMarkRead: "edition.markRead",
        ShortcutID.editionShowRead: "edition.showRead",
        ShortcutID.editionCoverage: "edition.coverage",
        ShortcutID.editionThumbUp: "edition.thumbUp",
        ShortcutID.editionThumbUpAlias: "edition.thumbUp",
        ShortcutID.editionThumbDown: "edition.thumbDown",
        ShortcutID.editionBack: "edition.back",
        ShortcutID.editionSection(1): "edition.section",
        ShortcutID.editionSection(2): "edition.section",
        ShortcutID.editionSection(3): "edition.section",
        ShortcutID.editionSection(4): "edition.section",
        ShortcutID.editionSection(5): "edition.section",
        ShortcutID.editionSection(6): "edition.section",
        ShortcutID.editionSection(7): "edition.section",
        ShortcutID.editionSection(8): "edition.section",
    ]

    /// Search-bar field keys: the web overlay's one stated
    /// exception — Enter / Backspace / Escape inside that field
    /// are field keys, not registered bindings, and Help lists
    /// them anyway so the field is learnable.
    public static let fieldKeyHelpIDs: Set<String> = [
        ShortcutID.searchExecute, ShortcutID.searchBack, ShortcutID.searchClose,
    ]

    /// Whether Help may show this binding under the given
    /// registry. A nil registry (packaging failure; the Kit
    /// tests guard against it) leaves the table unfiltered.
    public static func helpVisible(_ binding: ShortcutBinding,
                                   registry: ShortcutRegistryFile?) -> Bool {
        guard let registry else { return true }
        if fieldKeyHelpIDs.contains(binding.id) { return true }
        guard let concept = registryConcepts[binding.id] else { return false }
        return registry.commonplaceConcepts.contains(concept)
    }
}

// MARK: - Resolver + input shield

public enum KeyboardResolver {
    /// The one binding a chord fires, or nil: normalize escape
    /// aliases, then walk active scopes most-specific-first
    /// (web handleKeyDown's sorted-handler loop). Table-level:
    /// the app router additionally requires a live registration
    /// for the binding's id before running anything.
    public static func resolve(
        chord: KeyChord,
        activeScopes: Set<KeyboardScopeID>,
        bindings: [ShortcutBinding] = ShortcutTable.all
    ) -> ShortcutBinding? {
        let chord = chord.normalized
        for scope in KeyboardScopeID.dispatchOrder(activeScopes) {
            if let hit = bindings.first(where: { $0.scope == scope && $0.chord == chord }) {
                return hit
            }
        }
        return nil
    }

    /// Web input shield (KeyboardContext.handleKeyDown): outside
    /// fields everything may dispatch. Cmd never triggers note
    /// keys — only chords with an explicit Cmd binding (⌘K, the
    /// menu-owned ⌘ extras) and the Cmd+. escape alias pass.
    /// Inside fields/editors only Escape, Enter, and Ctrl combos
    /// escape — plain letters always type; Backspace escapes only
    /// for shortcut-allowing inputs (web data-allow-shortcuts).
    public static func shouldDispatch(
        _ chord: KeyChord,
        inTextInput: Bool,
        allowInputShortcuts: Bool = false,
        bindings: [ShortcutBinding] = ShortcutTable.all
    ) -> Bool {
        if chord.isEscapeAlias { return true }
        if chord.modifiers.contains(.command) {
            return bindings.contains { $0.chord == chord }
        }
        if chord.modifiers.contains(.option) { return false }
        guard inTextInput else { return true }
        if chord.normalized == .escape || chord == .returnKey { return true }
        if chord.modifiers.contains(.control) { return true }
        if chord == .delete && allowInputShortcuts { return true }
        return false
    }
}

// MARK: - Dialog accept + modifier-hold policies

/// Whether Ctrl+A may accept the open dialog
/// (design-system keyboard rule): always for ordinary accepts;
/// for destructive confirmations only when the destructive
/// action is the dialog's sole primary action; never when the
/// accept is disabled, and never for any other chord.
public enum DialogAcceptPolicy {
    public static func allows(
        chord: KeyChord,
        isEnabled: Bool = true,
        isDestructive: Bool = false,
        isSolePrimary: Bool = false
    ) -> Bool {
        guard isEnabled, chord.isDialogAccept else { return false }
        if isDestructive && !isSolePrimary { return false }
        return true
    }
}

/// Modifier-hold shortcut hints: revealed while Command is
/// held, or while Control is held on keyboards with no
/// Command key; hidden the moment the modifier releases.
public enum ModifierHold {
    public static func hintsRevealed(
        command: Bool, control: Bool, commandAvailable: Bool
    ) -> Bool {
        commandAvailable ? command : control
    }
}

// MARK: - Help model (web HelpOverlay.getContextualShortcuts)

public struct HelpSection: Hashable, Sendable {
    public var id: HelpSectionID
    public var title: String
    public var rows: [ShortcutBinding]
}

public enum HelpModel {
    /// The one big list (#597): every help-visible binding in
    /// one place, Universal first, then by page/view. This is
    /// what ? opens on every surface; `sections(...)` below
    /// remains for callers that need the live-context subset.
    /// Rows come from the same ShortcutTable the router
    /// dispatches from, so a binding added without a registry
    /// entry cannot appear here — and the conformance test
    /// requires every registered binding to appear.
    public static func allSections(
        bindings: [ShortcutBinding] = ShortcutTable.all,
        registry: ShortcutRegistryFile? = ShortcutRegistryFile.bundled()
    ) -> [HelpSection] {
        let order: [HelpSectionID] = [
            .global, .searchBar, .entityPage, .selectingNotes,
            .noteListFull, .flip, .edition, .noteEditing,
        ]
        return order.compactMap { id in
            let rows = bindings.filter {
                $0.help.contains(id) && ShortcutTable.helpVisible($0, registry: registry)
            }
            return rows.isEmpty ? nil : HelpSection(id: id, title: id.title, rows: rows)
        }
    }

    /// Live-context sections: Universal always; Search Bar when the
    /// search scope is live; Entity Page on entity scopes;
    /// Selecting-vs-Full mutually exclusive by view mode and both
    /// hidden while the search bar is open; Flip on the flip
    /// scope; Note Editing rows follow the live note mode (web
    /// noteMode derivation: links > ideas > piles > edit > selected).
    public static func sections(
        activeScopes: Set<KeyboardScopeID>,
        viewModeFull: Bool,
        bindings: [ShortcutBinding] = ShortcutTable.all,
        registry: ShortcutRegistryFile? = ShortcutRegistryFile.bundled()
    ) -> [HelpSection] {
        func rows(_ section: HelpSectionID, scopes: Set<KeyboardScopeID>? = nil) -> [ShortcutBinding] {
            bindings.filter {
                $0.help.contains(section) && (scopes?.contains($0.scope) ?? true)
                    && ShortcutTable.helpVisible($0, registry: registry)
            }
        }
        var sections: [HelpSection] = []
        sections.append(HelpSection(id: .global, title: HelpSectionID.global.title, rows: rows(.global)))

        let searchOpen = activeScopes.contains(.searchBar)
        if searchOpen {
            sections.append(HelpSection(id: .searchBar, title: HelpSectionID.searchBar.title, rows: rows(.searchBar)))
        }
        if !activeScopes.isDisjoint(with: [.entityPage, .entityEdit]) {
            sections.append(HelpSection(
                id: .entityPage, title: HelpSectionID.entityPage.title, rows: rows(.entityPage)))
        }
        if activeScopes.contains(.noteList) && !searchOpen {
            let id: HelpSectionID = viewModeFull ? .noteListFull : .selectingNotes
            sections.append(HelpSection(id: id, title: id.title, rows: rows(id)))
        }
        if activeScopes.contains(.flip) {
            sections.append(HelpSection(id: .flip, title: HelpSectionID.flip.title, rows: rows(.flip)))
        }
        if activeScopes.contains(.edition) {
            sections.append(HelpSection(id: .edition, title: HelpSectionID.edition.title, rows: rows(.edition)))
        }
        let noteMode: KeyboardScopeID? =
            activeScopes.contains(.noteEditLinks) ? .noteEditLinks
            : activeScopes.contains(.noteEditIdeas) ? .noteEditIdeas
            : activeScopes.contains(.noteEditPiles) ? .noteEditPiles
            : activeScopes.contains(.noteEdit) ? .noteEdit
            : activeScopes.contains(.noteSelected) ? .noteSelected
            : nil
        if let noteMode {
            let modeRows = rows(.noteEditing, scopes: [noteMode])
            if !modeRows.isEmpty {
                sections.append(HelpSection(
                    id: .noteEditing, title: HelpSectionID.noteEditing.title, rows: modeRows))
            }
        }
        return sections
    }
}
