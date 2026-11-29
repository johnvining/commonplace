import Foundation

/// The pure half of the one FormFocus component (plan §2.3 point 6,
/// U4): an ordered field chain with next/previous, optionally
/// wrapping, skipping fields that are not currently mounted
/// (compact forms unmount their hidden fields). The SwiftUI half —
/// FocusState wiring and the Tab key handlers, incl. the
/// MacMultilineField NSTextView backend — lives in the app target
/// (FormFocus.swift); this arithmetic is what the tests pin down.
public struct FormFocusChain<Field: Hashable> {
    public var order: [Field]
    public var wraps: Bool

    public init(order: [Field], wraps: Bool = false) {
        self.order = order
        self.wraps = wraps
    }

    public func next(after field: Field, available: Set<Field>? = nil) -> Field? {
        step(from: field, by: 1, available: available)
    }

    public func previous(before field: Field, available: Set<Field>? = nil) -> Field? {
        step(from: field, by: -1, available: available)
    }

    private func step(from field: Field, by delta: Int, available: Set<Field>?) -> Field? {
        guard let start = order.firstIndex(of: field), order.count > 1 else { return nil }
        var index = start
        for _ in 0..<(order.count - 1) {
            index += delta
            if wraps {
                index = (index + order.count) % order.count
            } else if index < 0 || index >= order.count {
                return nil
            }
            let candidate = order[index]
            if available?.contains(candidate) ?? true { return candidate }
        }
        return nil
    }
}
