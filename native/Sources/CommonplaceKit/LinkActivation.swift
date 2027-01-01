import Foundation

/// Link/row activation (Dec 31 background rule, #662):
/// a plain click opens in place; a modified click
/// (Cmd/Ctrl/Shift/Alt or middle click) on a navigational
/// row opens it in the background — never changing the
/// current view, selection, or multi-select.
public enum LinkActivation: Equatable, Sendable {
    case openInPlace
    case background

    public static func resolve(command: Bool = false, control: Bool = false,
                               shift: Bool = false, option: Bool = false,
                               middleClick: Bool = false) -> LinkActivation {
        (command || control || shift || option || middleClick)
            ? .background : .openInPlace
    }

    public var mayChangeSelection: Bool { self == .openInPlace }
}
