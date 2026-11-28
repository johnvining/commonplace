import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Design tokens ported from the web's minimal layer (site/_minimal.scss):
/// one sans for UI, a reading serif for note text, hairlines instead of
/// boxes, one blue accent, purple for piles.
enum DS {
    static func dynamic(light: (Double, Double, Double), dark: (Double, Double, Double)) -> Color {
        #if os(iOS)
        return Color(UIColor { traits in
            let c = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        })
        #elseif os(macOS)
        // AppKit dynamic provider, so tokens flip with the system
        // appearance (freezing these to the light values made dark
        // mode render dark-ink text on dark backgrounds).
        return Color(NSColor(name: nil) { appearance in
            let c = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        })
        #else
        return Color(red: light.0, green: light.1, blue: light.2)
        #endif
    }

    // Values are the web's tokens (site/_minimal.scss), light/dark.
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
    /// Page background (--background-color), distinct from surface.
    static let background = dynamic(light: (0.984, 0.984, 0.980), dark: (0.067, 0.071, 0.078))
    /// Removal/danger tint (--semantic-removal).
    static let removalSoft = dynamic(light: (0.984, 0.914, 0.906), dark: (0.227, 0.114, 0.106))
    static let danger = dynamic(light: (0.898, 0.243, 0.243), dark: (1.0, 0.55, 0.48))

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
    static func serif(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .serif)
    }
    /// The web's reading face (Iowan Old Style, Charter, Georgia). Apple's
    /// system serif is visibly tighter and harder to read at note sizes.
    static func reading(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        // Reading-size preference (Settings > Reading size): scales
        // note text only, never UI chrome.
        let stored = UserDefaults.standard.double(forKey: "reading_scale")
        let scale = stored > 0 ? CGFloat(stored) : 1
        return .custom("Iowan Old Style", size: size * scale).weight(weight)
    }
    /// Web note title: 15pt sans, semibold, 1.3 line height.
    static func noteTitle(_ size: CGFloat = 15) -> Font {
        ui(size, weight: .semibold)
    }
    static func mono(_ size: CGFloat) -> Font {
        .system(size: size, design: .monospaced)
    }
}

/// The standard content padding: every list/content row uses these
/// insets so pages line up on ONE left margin (20pt sides — slightly
/// wider than the web's 16px at the user's request — 6pt vertical).
extension EdgeInsets {
    static let standardRow = EdgeInsets(top: 6, leading: 20, bottom: 6, trailing: 20)
    static let standardRowWide = EdgeInsets(top: 8, leading: 20, bottom: 8, trailing: 20)
    /// Reading rows: same 20pt sides, more air above/below.
    static let readingRow = EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20)
}

/// Small uppercase section label, like the web's form labels.
struct DSLabel: View {
    let text: String
    var body: some View {
        Text(text.uppercased())
            .font(DS.ui(11, weight: .semibold))
            .tracking(0.6)
            .foregroundStyle(DS.faint)
    }
}

/// Hairline separator row container: content with a bottom hairline.
struct HairlineRow<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
            Rectangle().fill(DS.hairline).frame(height: 1)
        }
    }
}

/// Quiet bordered button in the web style. Plain style is load-bearing:
/// without it macOS draws its own grey capsule inside the border.
struct DSButton: View {
    let title: String
    var selected = false
    var action: () -> Void
    @State private var hovering = false
    @FocusState private var focused: Bool
    @Environment(\.isEnabled) private var isEnabled
    var body: some View {
        Button(title, action: action)
            .buttonStyle(.plain)
            .focused($focused)
            .font(DS.ui(13, weight: .medium))
            .padding(.horizontal, 10)
            .frame(minHeight: 28)
            .background(selected || hovering ? DS.hover : Color.clear)
            .foregroundStyle(DS.ink)
            .opacity(isEnabled ? 1 : 0.45)
            .onHover { hovering = $0 }
            .overlay(RoundedRectangle(cornerRadius: 5).stroke(DS.hairline, lineWidth: 1))
            .overlay {
                if focused {
                    RoundedRectangle(cornerRadius: 6).stroke(DS.accent, lineWidth: 2)
                        .padding(-1.5)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 5))
            .handPointer()
    }
}

/// Loading / empty / error-with-retry. Views must use this instead of
/// silently swallowing failures.
struct LoadStateView: View {
    enum State { case loading, empty(String), error(String) }
    let state: State
    var retry: (() -> Void)? = nil
    var body: some View {
        switch state {
        case .loading:
            HStack { ProgressView(); Text("Loading…").font(DS.ui(13)).foregroundStyle(DS.muted) }
        case .empty(let message):
            Text(message).font(DS.ui(13)).foregroundStyle(DS.muted)
        case .error(let message):
            HStack {
                Text(message).font(DS.ui(13)).foregroundStyle(DS.danger)
                if let retry { Button("Retry", action: retry).font(DS.ui(13)) }
            }
        }
    }
}

/// Web focus treatment for inputs: background colour unfocused,
/// surface + accent border focused.
struct DSInputModifier: ViewModifier {
    @FocusState private var focused: Bool
    func body(content: Content) -> some View {
        content
            .textFieldStyle(.plain)
            .focused($focused)
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(focused ? DS.surface : DS.background)
            .overlay(RoundedRectangle(cornerRadius: 3).stroke(focused ? DS.accent : DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 3))
    }
}

extension View {
    /// The macOS link pointer over anything clickable. Applied inside
    /// the shared controls (DSButton, DSIconButton, DSButtonLabel,
    /// links) so no page hand-rolls its own hover behaviour.
    @ViewBuilder func handPointer() -> some View {
        #if os(macOS)
        onHover { hovering in
            if hovering { NSCursor.pointingHand.push() } else { NSCursor.pop() }
        }
        #else
        self
        #endif
    }

    /// Web edit-input treatment: hairline border, 3pt radius, quiet padding.
    func dsInput() -> some View {
        modifier(DSInputModifier())
    }
}

/// Icon-only action button (web .action-button): 26pt, hairline
/// border, label carried by help/accessibility instead of text.
struct DSIconButton: View {
    let systemImage: String
    var selected = false
    let label: String
    var action: () -> Void
    @State private var hovering = false
    @FocusState private var focused: Bool
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(DS.ui(12, weight: .medium))
                .frame(width: 26, height: 26)
        }
        .buttonStyle(.plain)
        .focused($focused)
        .background(selected || hovering ? DS.hover : Color.clear)
        .foregroundStyle(DS.ink)
        .opacity(isEnabled ? 1 : 0.45)
        .onHover { hovering = $0 }
        .overlay(RoundedRectangle(cornerRadius: 5).stroke(DS.hairline, lineWidth: 1))
        .overlay {
            if focused {
                RoundedRectangle(cornerRadius: 6).stroke(DS.accent, lineWidth: 2)
                    .padding(-1.5)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 5))
        .help(label)
        .accessibilityLabel(label)
        .handPointer()
    }
}
