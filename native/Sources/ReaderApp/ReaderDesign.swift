import CommonplaceKit
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Design tokens for the separate Read Later app: the same web
/// tokens as the main app's DS (site/_minimal.scss via
/// DesignSystem.swift), copied because the targets share only
/// CommonplaceKit. Article sizes are the reader CSS values
/// (site/style.scss .articles/.article): title 26 reading serif (reading-title token),
/// row title 19/1.35, reader title 32, body 18/1.6 (17 narrow).
enum RDS {
#if os(iOS)
    typealias PlatformColor = UIColor
    #elseif os(macOS)
    typealias PlatformColor = NSColor
#endif

  static func dynamic(light: (Double, Double, Double), dark: (Double, Double, Double)) -> Color {
#if os(iOS)
      Color(UIColor { traits in
              let c = traits.userInterfaceStyle == .dark ? dark : light
          return UIColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
      })
       #elseif os(macOS)
       Color(NSColor(name: nil) { appearance in
                 let c = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
                return NSColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
       })
#endif
  }

    static func dynamicUI(light: (Double, Double, Double), dark: (Double, Double, Double)) -> PlatformColor {
              #if os(iOS)
        UIColor { traits in
            let c = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        }
              #elseif os(macOS)
              NSColor(name: nil) { appearance in
                  let c = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
                      return NSColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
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
    static let danger = dynamic(light: (0.702, 0.149, 0.118), dark: (0.949, 0.722, 0.710))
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

    /// Native selection ground (v0.38 chrome): the system's own
    /// unemphasized selected-content color; no accent bar.
    static var nativeSelection: Color {
        #if os(macOS)
        return Color(nsColor: .unemphasizedSelectedContentBackgroundColor)
        #elseif os(iOS)
        return Color(uiColor: .secondarySystemFill)
        #else
        return hover
        #endif
    }

    static let disabledOpacity: Double = 0.45
    /// One left edge on iPhone/iPad/Mac (DS.Space.contentMargin).
    static let contentMargin: CGFloat = 20
    /// Reader column 38em at 18px (reading prose only; the
    /// queue list fills the window — v0.38 content-fill rule).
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
    static func readingUIFont(_ size: CGFloat, bold: Bool = false, italic: Bool = false) -> UIFont {
        let name = bold && italic ? "IowanOldStyle-BoldItalic"
            : bold ? "IowanOldStyle-Bold"
            : italic ? "IowanOldStyle-Italic"
            : "IowanOldStyle-Roman"
        return UIFont(name: name, size: size) ?? UIFont.systemFont(ofSize: size)
    }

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

/// The one standard button (DSButtonStyle standard / web
/// `.button`): height 28, pad 0/10, 13/500 ink on transparent,
/// 1px hairline, r5, pressed ground hover, disabled 0.45.
struct ReaderButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(RDS.ui(13, weight: .medium))
            .foregroundStyle(RDS.ink)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 10)
            .frame(minHeight: 28)
            .background(configuration.isPressed ? RDS.hover : Color.clear,
                        in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(RDS.hairline, lineWidth: 1))
            .opacity(isEnabled ? 1 : RDS.disabledOpacity)
    }
}

extension View {
    /// Edit input (DSInput .edit): pad 6v/8h, r3, page
    /// background, hairline border.
    func readerInput() -> some View {
        self
            .textFieldStyle(.plain)
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(RDS.background, in: RoundedRectangle(cornerRadius: 3))
            .overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(RDS.hairline, lineWidth: 1))
    }

    /// Pin a content List's scroll-content margin to zero:
    /// SwiftUI List adds a readable-content margin in regular
    /// width (iPad/Mac) on top of the 20pt row insets, which
    /// staggered rows against the 20pt page header. Same fix
    /// as Commonplace dsListContentMargin().
    func rdsListContentMargin() -> some View {
        contentMargins(.horizontal, 0, for: .scrollContent)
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
