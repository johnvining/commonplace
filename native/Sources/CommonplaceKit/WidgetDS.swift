import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Design tokens for widget extensions, which cannot import
/// the app target's DS. Values are the shared design-system
/// tokens exactly (tokens.json): widget background, text,
/// accent, icon accent, and status colors, plus the UI type
/// scale. Widgets take every color and size from here —
/// never system colors (system background is pure black in
/// dark mode) and never local literals (design-system#1).
public enum WidgetDS {
    static func dynamic(light: (Double, Double, Double), dark: (Double, Double, Double)) -> Color {
        #if os(iOS)
        return Color(UIColor { traits in
            let c = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        })
        #elseif os(macOS)
        return Color(NSColor(name: nil) { appearance in
            let c = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        })
        #else
        return Color(red: light.0, green: light.1, blue: light.2)
        #endif
    }

    public static let widgetBackground = dynamic(light: (0.984, 0.984, 0.980), dark: (0.067, 0.071, 0.078))
    public static let ink = dynamic(light: (0.106, 0.106, 0.102), dark: (0.894, 0.894, 0.878))
    public static let muted = dynamic(light: (0.431, 0.431, 0.420), dark: (0.608, 0.608, 0.588))
    public static let faint = dynamic(light: (0.639, 0.639, 0.624), dark: (0.420, 0.420, 0.404))
    public static let hairline = dynamic(light: (0.906, 0.906, 0.890), dark: (0.149, 0.153, 0.165))
    public static let accent = dynamic(light: (0.145, 0.341, 0.788), dark: (0.494, 0.643, 1.0))
    public static let accentSoft = dynamic(light: (0.933, 0.953, 0.992), dark: (0.102, 0.137, 0.220))
    /// The one action-icon color (icon-accent), same in every app.
    public static let iconAccent = dynamic(light: (0.114, 0.306, 0.475), dark: (0.357, 0.608, 0.835))
    public static let pile = dynamic(light: (0.482, 0.247, 0.639), dark: (0.776, 0.604, 0.902))
    public static let danger = dynamic(light: (0.702, 0.149, 0.118), dark: (0.949, 0.722, 0.710))
    public static let success = dynamic(light: (0.180, 0.490, 0.196), dark: (0.506, 0.780, 0.518))
    public static let warning = dynamic(light: (0.698, 0.416, 0.000), dark: (1.000, 0.718, 0.302))

    public enum FontSize {
        public static let micro: CGFloat = 10
        public static let xs: CGFloat = 11
        public static let sm: CGFloat = 12
        public static let md: CGFloat = 13
        public static let lg: CGFloat = 14
        public static let xl: CGFloat = 16
        public static let xxl: CGFloat = 20
    }

    /// The UI sans at a token size. Serif is long-form reading
    /// only and mono is ids/urls only, so widgets use this for
    /// everything; numbers that align add `.monospacedDigit()`.
    public static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
}
