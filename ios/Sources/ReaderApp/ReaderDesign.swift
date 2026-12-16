import CommonplaceKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Design tokens for the separate Read Later app: the same web
/// tokens as the main app's DS (site/_minimal.scss via
/// DesignSystem.swift), copied because the targets share only
/// CommonplaceKit. Article sizes are the reader CSS values
/// (site/style.scss .articles/.article): title 28 reading serif,
/// row title 19/1.35, reader title 32, body 18/1.6 (17 narrow).
enum RDS {
    static func dynamic(light: (Double, Double, Double), dark: (Double, Double, Double)) -> Color {
        Color(dynamicUI(light: light, dark: dark))
    }
    static func dynamicUI(light: (Double, Double, Double), dark: (Double, Double, Double)) -> ReaderColor {
        #if os(macOS)
        return NSColor(name: nil) { appearance in
            let c = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        }
        #else
        return UIColor { traits in
            let c = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        }
        #endif
    }

    static let ink = dynamic(light: (0.106, 0.106, 0.102), dark: (0.894, 0.894, 0.878))
    static let muted = dynamic(light: (0.431, 0.431, 0.420), dark: (0.608, 0.608, 0.588))
    static let faint = dynamic(light: (0.639, 0.639, 0.624), dark: (0.420, 0.420, 0.404))
    static let hairline = dynamic(light: (0.906, 0.906, 0.890), dark: (0.149, 0.153, 0.165))
    static let surface = dynamic(light: (1, 1, 1), dark: (0.090, 0.094, 0.106))
    static let hover = dynamic(light: (0.949, 0.949, 0.937), dark: (0.114, 0.122, 0.137))
    static let accent = dynamic(light: (0.145, 0.341, 0.788), dark: (0.494, 0.643, 1.0))
    static let accentSoft = dynamic(light: (0.933, 0.953, 0.992), dark: (0.102, 0.137, 0.220))
    static let pile = dynamic(light: (0.482, 0.247, 0.639), dark: (0.776, 0.604, 0.902))
    static let pileSoft = dynamic(light: (0.961, 0.933, 0.976), dark: (0.141, 0.102, 0.173))
    static let background = dynamic(light: (0.984, 0.984, 0.980), dark: (0.067, 0.071, 0.078))
    static let danger = dynamic(light: (0.898, 0.243, 0.243), dark: (1.0, 0.55, 0.48))
    /// Web row-error red (#b3261e light, #f2b8b5 dark).
    static let rowError = dynamic(light: (179 / 255, 38 / 255, 30 / 255), dark: (242 / 255, 184 / 255, 181 / 255))
    /// Web mark: #f6e27a light, #66591c dark.
    static let markUI = dynamicUI(light: (246 / 255, 226 / 255, 122 / 255), dark: (102 / 255, 89 / 255, 28 / 255))
    static let inkUI = dynamicUI(light: (0.106, 0.106, 0.102), dark: (0.894, 0.894, 0.878))
    static let backgroundUI = dynamicUI(light: (0.984, 0.984, 0.980), dark: (0.067, 0.071, 0.078))
    static let mutedUI = dynamicUI(light: (0.431, 0.431, 0.420), dark: (0.608, 0.608, 0.588))
    static let accentUI = dynamicUI(light: (0.145, 0.341, 0.788), dark: (0.494, 0.643, 1.0))
    static let hairlineUI = dynamicUI(light: (0.906, 0.906, 0.890), dark: (0.149, 0.153, 0.165))
    static let hoverUI = dynamicUI(light: (0.949, 0.949, 0.937), dark: (0.114, 0.122, 0.137))

    static let disabledOpacity: Double = 0.45
    /// Web .articles max width 760; reader column 38em at 18px.
    static let listMaxWidth: CGFloat = 760
    static let readerMaxWidth: CGFloat = 684

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
    static func reading(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .custom("Iowan Old Style", size: size).weight(weight)
    }
    static func mono(_ size: CGFloat) -> Font {
        .system(size: size, design: .monospaced)
    }
    #if os(iOS)
    static func readingUIFont(_ size: CGFloat, bold: Bool = false, italic: Bool = false) -> UIFont {
        let name = bold && italic ? "IowanOldStyle-BoldItalic"
            : bold ? "IowanOldStyle-Bold"
            : italic ? "IowanOldStyle-Italic"
            : "IowanOldStyle-Roman"
        return UIFont(name: name, size: size) ?? UIFont.systemFont(ofSize: size)
    }
    #endif

    #if os(macOS)
    static func readingNSFont(_ size: CGFloat, bold: Bool = false, italic: Bool = false) -> NSFont {
        let name = bold && italic ? "IowanOldStyle-BoldItalic"
            : bold ? "IowanOldStyle-Bold"
            : italic ? "IowanOldStyle-Italic"
            : "IowanOldStyle-Roman"
        return NSFont(name: name, size: size) ?? NSFont.systemFont(ofSize: size)
    }
    #endif

    static func toastColor(_ kind: ReaderToast.Kind) -> Color {
        switch kind {
        case .error: return Color(red: 0xCC / 255, green: 0x44 / 255, blue: 0x44 / 255)
        case .success: return Color(red: 0x33 / 255, green: 0x66 / 255, blue: 0x33 / 255)
        case .info: return Color(red: 0x44 / 255, green: 0x44 / 255, blue: 0x66 / 255)
        }
    }
}

/// One toast (web Toast): kind + message, auto-dismiss.
struct ReaderToast: Identifiable, Equatable {
    enum Kind { case error, success, info }
    let id = UUID()
    var kind: Kind
    var message: String
}

/// The web `.button.compact` = the main app's DSButtonStyle
/// .compact: 13 medium, pad 4/12, min-height 32, r5 hairline,
/// transparent ground with the hover wash (clear, not white —
/// on a surface card the two read very differently on macOS).
/// Disabled at the shared 0.45 opacity.
struct ReaderButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        ReaderButtonStyleBody(configuration: configuration)
    }
}

private struct ReaderButtonStyleBody: View {
    let configuration: ReaderButtonStyle.Configuration
    @State private var hovering = false
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        configuration.label
            .font(RDS.ui(13, weight: .medium))
            .foregroundStyle(RDS.ink)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .frame(minHeight: 32)
            .background(hovering || configuration.isPressed ? RDS.hover : Color.clear,
                        in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(RDS.hairline, lineWidth: 1))
            .opacity(isEnabled ? 1 : RDS.disabledOpacity)
            .onHover { hovering = $0 }
    }
}

/// Input chrome mirroring the main app's DSInputModifier (.edit):
/// plain field (no system bezel inside the box — the macOS
/// double-border in older builds), pad 6/8, page background
/// going to surface with an accent border on focus, hairline
/// otherwise. Radius 4 per the web bar inputs; DS edit is 3.
struct ReaderInputModifier: ViewModifier {
    var isFocused: Bool

    func body(content: Content) -> some View {
        content
            .textFieldStyle(.plain)
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(isFocused ? RDS.surface : RDS.background)
            .overlay(RoundedRectangle(cornerRadius: 4)
                .stroke(isFocused ? RDS.accent : RDS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 4))
    }
}

extension View {
    /// DS input chrome, unfocused state.
    func readerInput() -> some View {
        modifier(ReaderInputModifier(isFocused: false))
    }

    /// DS input chrome over the caller's one @FocusState
    /// (applies .focused itself, like dsInput — never stack a
    /// second .focused on the same field).
    func readerInput(focused: FocusState<Bool>.Binding) -> some View {
        self.focused(focused)
            .modifier(ReaderInputModifier(isFocused: focused.wrappedValue))
    }
}

extension View {
    /// The centered 760 list column with its 20pt inner
    /// padding INSIDE the frame, so headers, list rows (whose
    /// insets are the same 20), and empty states share one
    /// left edge. Padding after the centering frame instead
    /// leaves the text a row-inset to the left of the rows.
    func readerListColumn() -> some View {
        self
            .padding(.horizontal, 20)
            .frame(maxWidth: RDS.listMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .center)
    }
}

/// The web .article-selection-bar shell, one implementation
/// for the article and PDF highlight bars: max 680 wide,
/// padding 10/12, surface r8, hairline, shadow 0 6 24 / .22,
/// floating 16 above the bottom edge, 12 from the sides.
struct ReaderBarShell<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) { content() }
            .frame(maxWidth: 680, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.22), radius: 24, y: 6)
            .padding(.horizontal, 12)
            .padding(.bottom, 16)
            .frame(maxWidth: .infinity)
    }
}

/// Toast host: bottom stack, tap to dismiss (web Toast).
struct ReaderToastHost: View {
    @EnvironmentObject var state: ReaderState

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Spacer()
            ForEach(state.toasts) { toast in
                Text(toast.message)
                    .font(RDS.ui(14))
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(RDS.toastColor(toast.kind), in: RoundedRectangle(cornerRadius: 6))
                    .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
                    .onTapGesture { state.dismissToast(toast.id) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(20)
        .allowsHitTesting(!state.toasts.isEmpty)
    }
}

/// Short error text for inline errors (the main app's describe).
func describeReaderError(_ error: Error) -> String {
    if let e = error as? APIError {
        return e.readerMessage ?? e.localizedDescription
    }
    return error.localizedDescription
}

extension APIError {
    var readerMessage: String? {
        switch self {
        case .unauthorized(let m), .forbidden(let m), .notFound(let m): return m
        case .clientError(_, let m), .serverError(_, let m): return m
        case .decoding(let m), .transport(let m): return m
        }
    }
}
