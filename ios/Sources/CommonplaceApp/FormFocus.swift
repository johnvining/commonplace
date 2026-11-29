import SwiftUI
import CommonplaceKit

// MARK: - FormFocus (plan §2.3 point 6, U4)
//
// The SwiftUI half of the one form-focus component: a
// FormFocusChain (Kit, tested) plus `.onTabKey`, the Tab handler
// every field in a chained form shares. Replaces the per-page
// focusTick/onTab plumbing: a form declares its field order once,
// each field reports Tab through onTabKey (or, for pill/typeahead
// editors, their onTab callback), and one move function applies
// the chain — skipping unmounted fields, wrapping when the form
// asks. `MacMultilineField`'s NSTextView Tab interception stays
// the Mac backend (it reports through its onTab into the same
// move function); on iOS the multiline TextField takes onTabKey,
// which wires iPad hardware-keyboard Tab inside multiline
// fields (previously absent).

extension View {
    /// Tab / Shift-Tab leave the field along the form's chain
    /// instead of SwiftUI's own wandering focus ring.
    func onTabKey(_ action: @escaping (_ backward: Bool) -> Void) -> some View {
        onKeyPress(phases: .down) { press in
            guard press.key == .tab else { return .ignored }
            action(press.modifiers.contains(.shift))
            return .handled
        }
    }
}

enum FormFocus {
    /// Move a field-enum `@FocusState` along its chain. Returns
    /// false when the chain ends (clamped forms keep focus).
    @discardableResult
    static func move<Field: Hashable>(
        _ focus: FocusState<Field?>.Binding,
        chain: FormFocusChain<Field>,
        backward: Bool,
        available: Set<Field>? = nil
    ) -> Bool {
        guard let current = focus.wrappedValue,
              let target = backward
                ? chain.previous(before: current, available: available)
                : chain.next(after: current, available: available)
        else { return false }
        focus.wrappedValue = target
        return true
    }
}
