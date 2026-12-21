import SwiftUI
import CommonplaceKit
#if os(macOS)
import AppKit
#endif

// MARK: - KeyboardScope router (plan §2.7, U4)
//
// The SwiftUI half of the one keyboard mechanism. The Kit owns
// the testable decisions (priorities, the input shield, escape
// aliases, the shortcut table); this file owns registration and
// delivery: one focusable-root `.onKeyPress` per window/scene
// (KeyboardRouterHost), scopes that register/unregister with view
// lifecycle AND active visibility (`isKeyboardScopeActive`), and
// text-input tracking for the shield. Not an NSEvent monitor,
// not hidden shortcut buttons, not Commands-only — command menus
// keep only their Cmd equivalents (CommonplaceApp.commands).
//
// Delivery notes (all runtime claims stay probe-pending until
// the U15 keyboard probe, plan §7): a focused field's own
// `.onKeyPress` handlers run before the root's, which is what
// keeps the autocomplete/search field-local keys (arrows,
// Return, Backspace, first Esc) layered above the router —
// exactly like the web, where fields see keys before the
// document handler. Cmd+. / Ctrl+[ are ignored by those field
// handlers, reach the root, and the router redispatches them
// as true Escape through the scopes, on compact too.

@MainActor
final class KeyboardRouter: ObservableObject {
    struct Registration {
        let id: UUID
        let scope: KeyboardScopeID
        let order: Int
        let handler: (KeyChord) -> Bool
    }

    private var registrations: [Registration] = []
    private var nextOrder = 0
    /// Scopes with at least one live registration (Help live context).
    @Published private(set) var activeScopes: Set<KeyboardScopeID> = []
    /// Tokens of text fields/editors currently being typed in,
    /// reported via `.keyboardTextInput` — drives the input shield.
    private var textInputTokens: Set<UUID> = []
    @Published private(set) var inTextInput = false
    /// Bumped when a shell asks the host to take keyboard focus
    /// back (a sidebar click leaves AppKit's table as first
    /// responder, which would otherwise eat plain-letter keys).
    @Published private(set) var rootFocusToken = 0

    func requestRootFocus() {
        // Next runloop: a click that asked for this has settled,
        // and a closing overlay has released its text-input token.
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.inTextInput else { return }
            self.rootFocusToken += 1
        }
    }

    func register(scope: KeyboardScopeID, handler: @escaping (KeyChord) -> Bool) -> UUID {
        let id = UUID()
        nextOrder += 1
        registrations.append(Registration(id: id, scope: scope, order: nextOrder, handler: handler))
        refreshActiveScopes()
        return id
    }

    func unregister(_ id: UUID) {
        registrations.removeAll { $0.id == id }
        refreshActiveScopes()
    }

    private func refreshActiveScopes() {
        activeScopes = Set(registrations.map(\.scope))
    }

    func setTextInput(_ token: UUID, active: Bool) {
        if active { textInputTokens.insert(token) } else { textInputTokens.remove(token) }
        inTextInput = !textInputTokens.isEmpty
    }

    /// First handler in scope-priority order that handles the
    /// (normalized) chord wins and consumes it — exactly one
    /// effect per key. The table-level winner is
    /// KeyboardResolver.resolve; dispatch additionally requires a
    /// live registration that claims the chord.
    func dispatch(_ rawChord: KeyChord) -> Bool {
        guard KeyboardResolver.shouldDispatch(rawChord, inTextInput: inTextInput) else { return false }
        let chord = rawChord.normalized
        let ordered = registrations.sorted {
            if $0.scope.priority != $1.scope.priority { return $0.scope.priority < $1.scope.priority }
            if $0.scope.tieBreakOrder != $1.scope.tieBreakOrder {
                return $0.scope.tieBreakOrder < $1.scope.tieBreakOrder
            }
            return $0.order < $1.order
        }
        for registration in ordered where registration.handler(chord) {
            return true
        }
        return false
    }

    /// Handler built from the Kit shortcut table: the binding for
    /// this chord in this scope, run only if the view supplied an
    /// action for its id. Help renders the same table.
    static func actionHandler(
        scope: KeyboardScopeID,
        actions: [String: () -> Void]
    ) -> (KeyChord) -> Bool {
        { chord in
            guard let binding = ShortcutTable.bindings(in: scope).first(where: { $0.chord == chord }),
                  let action = actions[binding.id] else { return false }
            action()
            return true
        }
    }
}

// MARK: - Environment

private struct KeyboardRouterKey: EnvironmentKey {
    static let defaultValue: KeyboardRouter? = nil
}

private struct KeyboardScopeActiveKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    /// The scene's router; nil outside a KeyboardRouterHost
    /// (Settings scene, menu-bar extra), where scope modifiers
    /// are inert.
    var keyboardRouter: KeyboardRouter? {
        get { self[KeyboardRouterKey.self] }
        set { self[KeyboardRouterKey.self] = newValue }
    }

    /// Active visibility for scope registration: shells that keep
    /// inactive sections mounted (MacRootView's visited sections,
    /// the compact TabView) set this false for hidden content so
    /// its scopes unregister instead of leaking key handling.
    var isKeyboardScopeActive: Bool {
        get { self[KeyboardScopeActiveKey.self] }
        set { self[KeyboardScopeActiveKey.self] = newValue }
    }
}

// MARK: - Root host (one per window/scene)

/// Wraps a scene's content in its own router plus the single
/// focusable-root key handler. Each WindowGroup gets its own
/// host (and therefore its own registrations) so a detached
/// note window never sees the main window's scopes.
/// `overlayHandler` runs before scope dispatch for topmost
/// overlays that sit above every scope (the Help card's
/// Esc-to-close, like the web's help handling in its global
/// handler — but layered first so Esc closes Help instead of
/// also exiting the edit behind it).
struct KeyboardRouterHost<Content: View>: View {
    @StateObject private var router = KeyboardRouter()
    @FocusState private var rootFocused: Bool
    var overlayHandler: ((KeyChord) -> Bool)? = nil
    @ViewBuilder var content: Content

    var body: some View {
        content
            .modifier(ModifierHoldTracking())
            .environment(\.keyboardRouter, router)
            .environmentObject(router)
            .focusable()
            .focused($rootFocused)
            .focusEffectDisabled()
            .onKeyPress(phases: .down) { press in
                guard let chord = KeyChord(press) else { return .ignored }
                if overlayHandler?(chord) == true { return .handled }
                return router.dispatch(chord) ? .handled : .ignored
            }
            .onAppear { rootFocused = true }
            .onChange(of: router.rootFocusToken) {
                if !router.inTextInput { rootFocused = true }
            }
    }
}

extension KeyChord {
    /// SwiftUI KeyPress -> platform-free chord. `key.character`
    /// is the unmodified base character ("/" for ?, "3" for #),
    /// matching the web keyCode model; nil for keys the router
    /// never binds (function/navigation cluster, dead keys).
    init?(_ press: KeyPress) {
        var modifiers: KeyModifiers = []
        if press.modifiers.contains(.control) { modifiers.insert(.control) }
        if press.modifiers.contains(.shift) { modifiers.insert(.shift) }
        if press.modifiers.contains(.option) { modifiers.insert(.option) }
        if press.modifiers.contains(.command) { modifiers.insert(.command) }
        let key: String
        switch press.key {
        case .escape: key = "escape"
        case .return: key = "return"
        case .delete: key = "delete"
        case .tab: key = "tab"
        case .space: key = "space"
        case .leftArrow: key = "left"
        case .rightArrow: key = "right"
        case .upArrow: key = "up"
        case .downArrow: key = "down"
        default:
            let character = press.key.character
            guard character.unicodeScalars.allSatisfy({
                CharacterSet.alphanumerics.union(.punctuationCharacters).contains($0)
            }) else { return nil }
            key = String(character)
        }
        self.init(key: key, modifiers: modifiers)
    }
}

// MARK: - Scope registration

/// Holds the latest handler closure outside SwiftUI state, so a
/// registration made on appear always calls the current render's
/// closure (the web useKeyboardShortcuts handlerRef pattern).
private final class KeyboardHandlerBox {
    var handler: (KeyChord) -> Bool = { _ in false }
}

private struct KeyboardScopeModifier: ViewModifier {
    @Environment(\.keyboardRouter) private var router
    @Environment(\.isKeyboardScopeActive) private var visibleActive
    let scope: KeyboardScopeID
    let isActive: Bool
    let handler: (KeyChord) -> Bool
    @State private var box = KeyboardHandlerBox()
    @State private var registration: UUID?
    @State private var registeredScope: KeyboardScopeID?

    func body(content: Content) -> some View {
        box.handler = handler
        return content
            .onAppear { sync() }
            .onDisappear { unregister() }
            .onChange(of: isActive) { sync() }
            .onChange(of: visibleActive) { sync() }
            .onChange(of: scope) { sync() }
    }

    private func sync() {
        guard isActive, visibleActive, let router else {
            unregister()
            return
        }
        if registration != nil, registeredScope == scope { return }
        unregister()
        let box = self.box
        registration = router.register(scope: scope) { box.handler($0) }
        registeredScope = scope
    }

    private func unregister() {
        guard let registration else { return }
        router?.unregister(registration)
        self.registration = nil
        registeredScope = nil
    }
}

private struct KeyboardTextInputModifier: ViewModifier {
    @Environment(\.keyboardRouter) private var router
    let isEditing: Bool
    @State private var token = UUID()

    func body(content: Content) -> some View {
        content
            .onAppear { router?.setTextInput(token, active: isEditing) }
            .onDisappear { router?.setTextInput(token, active: false) }
            .onChange(of: isEditing) { router?.setTextInput(token, active: isEditing) }
    }
}

// MARK: - Modifier-hold hint tracking

private struct ShortcutHintsRevealedKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// True only while the hint modifier is physically held
    /// (Kit ModifierHold policy). Labels with a shortcut show
    /// it inline as "Label Shortcut" — exactly one space, no
    /// parentheses — and only while this is true; controls
    /// without a shortcut never grow a hint element at all.
    var shortcutHintsRevealed: Bool {
        get { self[ShortcutHintsRevealedKey.self] }
        set { self[ShortcutHintsRevealedKey.self] = newValue }
    }
}

@MainActor
final class ModifierHoldState: ObservableObject {
    @Published private(set) var hintsRevealed = false

    func update(command: Bool, control: Bool) {
        // Apple keyboards always provide Command; the Control
        // fallback in the Kit policy is for keyboards without.
        let revealed = ModifierHold.hintsRevealed(
            command: command, control: control, commandAvailable: true)
        if revealed != hintsRevealed { hintsRevealed = revealed }
    }

    #if os(macOS)
    private var monitor: Any?

    func startMacMonitor() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
            guard let self else { return event }
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            Task { @MainActor in
                self.update(command: flags.contains(.command),
                            control: flags.contains(.control))
            }
            return event
        }
    }

    func stopMacMonitor() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        if hintsRevealed { hintsRevealed = false }
    }
    #endif
}

/// Feeds ModifierHoldState from the platform: SwiftUI modifier
/// tracking on macOS 15+, an AppKit flags monitor on older
/// macOS, nothing on iOS (no flags-only key events exist
/// there, so hints simply stay hidden on iOS for now).
struct ModifierHoldTracking: ViewModifier {
    @StateObject private var state = ModifierHoldState()

    func body(content: Content) -> some View {
        tracked(content)
            .environment(\.shortcutHintsRevealed, state.hintsRevealed)
    }

    @ViewBuilder
    private func tracked(_ content: Content) -> some View {
        #if os(macOS)
        if #available(macOS 15, *) {
            content.onModifierKeysChanged(mask: [.command, .control], initial: false) { _, new in
                state.update(command: new.contains(.command), control: new.contains(.control))
            }
        } else {
            content
                .onAppear { state.startMacMonitor() }
                .onDisappear { state.stopMacMonitor() }
        }
        #else
        content
        #endif
    }
}

// MARK: - Dialog accept

private final class DialogAcceptBox {
    var isEnabled = true
    var isDestructive = false
    var isSolePrimary = false
    var action: () -> Void = {}

    func handle(_ chord: KeyChord) -> Bool {
        guard DialogAcceptPolicy.allows(
            chord: chord, isEnabled: isEnabled,
            isDestructive: isDestructive, isSolePrimary: isSolePrimary
        ) else { return false }
        action()
        return true
    }
}

/// Ctrl+A / Cmd+A accepts the dialog this is applied to. Two
/// deliveries of the one Kit policy: registration in the
/// topmost `.dialog` scope for in-window content, and a local
/// key handler so sheet windows (which the scene root's
/// handler never sees) accept too, including from a focused
/// text field where the shield lets both spellings through.
/// Denied chords are ignored, so select-all still happens
/// outside dialogs and in destructive confirms.
private struct DialogAcceptModifier: ViewModifier {
    var isEnabled: Bool
    var isDestructive: Bool
    var isSolePrimary: Bool
    var action: () -> Void
    @State private var box = DialogAcceptBox()

    func body(content: Content) -> some View {
        box.isEnabled = isEnabled
        box.isDestructive = isDestructive
        box.isSolePrimary = isSolePrimary
        box.action = action
        let box = self.box
        return content
            .keyboardScope(.dialog) { box.handle($0) }
            .onKeyPress(phases: .down) { press in
                guard let chord = KeyChord(press), box.handle(chord) else { return .ignored }
                return .handled
            }
    }
}

extension View {
    /// Register a raw chord handler in a scope while this view is
    /// mounted, `isActive`, and actively visible. For scopes whose
    /// keys are component-local on the web too (autocomplete,
    /// search bar), where the registration mainly carries the
    /// escape-alias path and Help's live context.
    func keyboardScope(
        _ scope: KeyboardScopeID,
        isActive: Bool = true,
        handler: @escaping (KeyChord) -> Bool
    ) -> some View {
        modifier(KeyboardScopeModifier(scope: scope, isActive: isActive, handler: handler))
    }

    /// Register table-driven shortcuts: actions by ShortcutID for
    /// this scope's bindings. The one way pages bind keys — Help
    /// renders the same Kit table.
    func keyboardShortcuts(
        _ scope: KeyboardScopeID,
        isActive: Bool = true,
        actions: [String: () -> Void]
    ) -> some View {
        modifier(KeyboardScopeModifier(
            scope: scope,
            isActive: isActive,
            handler: KeyboardRouter.actionHandler(scope: scope, actions: actions)
        ))
    }

    /// Ctrl+A / Cmd+A accepts this dialog (Kit
    /// DialogAcceptPolicy): ordinary accepts always,
    /// destructive confirms only when `isSolePrimary`.
    func dialogAccept(
        isEnabled: Bool = true,
        isDestructive: Bool = false,
        isSolePrimary: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        modifier(DialogAcceptModifier(
            isEnabled: isEnabled, isDestructive: isDestructive,
            isSolePrimary: isSolePrimary, action: action))
    }

    /// Tell the router a text field/editor inside is being typed
    /// in, so the input shield lets plain letters type.
    func keyboardTextInput(_ isEditing: Bool) -> some View {
        modifier(KeyboardTextInputModifier(isEditing: isEditing))
    }
}
