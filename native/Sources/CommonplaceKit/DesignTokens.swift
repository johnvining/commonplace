// Design tokens — native mirror of tokens.json / tokens.css.
// Values are points, identical to web px. Keep in sync; run the check.
import SwiftUI

public enum DS {
    /// Design-system version this file mirrors. Apps record the pin
    /// they vendored; a mismatch with package.json is drift.
    public static let version = "0.46.0"
    public enum Color {
        public static let ink = SwiftUI.Color(light: 0x1B1B1A, dark: 0xE4E4E0)
        public static let muted = SwiftUI.Color(light: 0x6E6E6B, dark: 0x9B9B96)
        public static let faint = SwiftUI.Color(light: 0xA3A39F, dark: 0x6B6B67)
        public static let hairline = SwiftUI.Color(light: 0xE7E7E3, dark: 0x26272A)
        public static let surface = SwiftUI.Color(light: 0xFFFFFF, dark: 0x17181B)
        public static let hover = SwiftUI.Color(light: 0xF2F2EF, dark: 0x1D1F23)
        public static let accent = SwiftUI.Color(light: 0x2557C9, dark: 0x7EA4FF)
        public static let accentSoft = SwiftUI.Color(light: 0xEEF3FD, dark: 0x1A2338)
        public static let category = SwiftUI.Color(light: 0x7B3FA3, dark: 0xC69AE6)
        public static let categorySoft = SwiftUI.Color(light: 0xF5EEF9, dark: 0x241A2C)
        public static let background = SwiftUI.Color(light: 0xFBFBFA, dark: 0x111214)
        public static let danger = SwiftUI.Color(light: 0xB3261E, dark: 0xF2B8B5)
        public static let dangerSoft = SwiftUI.Color(light: 0xFBE9E7, dark: 0x3A1D1B)
        public static let success = SwiftUI.Color(light: 0x2E7D32, dark: 0x81C784)
        public static let warning = SwiftUI.Color(light: 0xB26A00, dark: 0xFFB74D)
        public static let warningSoft = SwiftUI.Color(light: 0xF7EAD2, dark: 0x3A2C14)
        public static let review = SwiftUI.Color(light: 0x8A5A00, dark: 0xE8B45A)
        public static let reviewSoft = SwiftUI.Color(light: 0xF7EAD2, dark: 0x3A2C14)
        public static let priorityMedium = SwiftUI.Color(light: 0xA05C00, dark: 0xE0A24A)
        // App icons only: cream/blue light, black/blue dark, same in every app.
        public static let iconBackground = SwiftUI.Color(light: 0xFDF4E0, dark: 0x000000)
        public static let iconSurface = SwiftUI.Color(light: 0xFFFCF5, dark: 0x141414)
        public static let iconAccent = SwiftUI.Color(light: 0x1D4E79, dark: 0x5B9BD5)
        // Widgets only: specify once here, never system background.
        public static let widgetBackground = SwiftUI.Color(light: 0xFBFBFA, dark: 0x111214)
        /// Worn-stripe steps 1...8 (#656): the approved
        /// cool-to-warm token progression, light and dark.
        public static let wornProgression: [SwiftUI.Color] =
            wornProgressionHex.map { SwiftUI.Color(light: $0.light, dark: $0.dark) }
        /// Stripe color for a step; nil for no stripe.
        public static func worn(step: Int?) -> SwiftUI.Color? {
            guard let step, wornProgression.indices.contains(step - 1)
            else { return nil }
            return wornProgression[step - 1]
        }
    }
    public enum Text {
        public static let micro: CGFloat = 10, xs: CGFloat = 11, sm: CGFloat = 12
        public static let md: CGFloat = 13, lg: CGFloat = 14, title: CGFloat = 15
        public static let xl: CGFloat = 16, xxl: CGFloat = 20
        // Reading roles, not UI scale steps.
        public static let readingBody: CGFloat = 17
        public static let readingHeading: CGFloat = 20
        public static let readingTitle: CGFloat = 26
    }
    public enum Weight {
        public static let medium: Font.Weight = .medium // 500
        public static let semibold: Font.Weight = .semibold // 600
    }
    public enum Leading {
        public static let body: CGFloat = 1.45
        public static let reading: CGFloat = 1.5
        public static let title: CGFloat = 1.3
    }
    public enum Tracking {
        // em values; multiply by font size for points.
        public static let label: CGFloat = 0.04
        public static let labelWide: CGFloat = 0.06
        public static let title: CGFloat = -0.01
    }
    public enum Space {
        public static let xxs: CGFloat = 2, xs: CGFloat = 4, sm: CGFloat = 6
        public static let md: CGFloat = 8, lg: CGFloat = 12, xl: CGFloat = 16
        public static let xxl: CGFloat = 20
        public static let contentMargin: CGFloat = 20 // one left edge, all devices
    }
    public enum Layout {
        public static let contentWidth: CGFloat = 1180
        public static let mainPad: CGFloat = 16
        public static let topbarHeight: CGFloat = 44
        public static let sidebarWidth: CGFloat = 250 // one width, every app
        public static let headerHairlineWidth: CGFloat = 1
        public static let breakpointPhone: CGFloat = 768
        public static let breakpointDesktop: CGFloat = 1024
        public static let breakpointWide: CGFloat = 1540
        public static let buttonHeight: CGFloat = 28
        public static let selectionCircleHit: CGFloat = 28
        public static let selectionCircleSize: CGFloat = 18
        public static let tagHeight: CGFloat = 19
    }
    public enum Opacity {
        public static let disabled: Double = 0.45
        public static let icon: Double = 0.7
        public static let selectionCircle: Double = 0.55
    }
    public enum Radius {
        public static let tag: CGFloat = 0, pill: CGFloat = 2, input: CGFloat = 3
        public static let panel: CGFloat = 8, card: CGFloat = 8
        public static let button: CGFloat = 6, overlay: CGFloat = 10
    }
    public static func ui(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
    public static func reading(_ size: CGFloat) -> Font {
        .custom("Iowan Old Style", size: size) // long-form text only
    }
    public static func mono(_ size: CGFloat) -> Font {
        .system(size: size, design: .monospaced) // ids, urls, kbd
    }
}

extension SwiftUI.Color {
    init(light: UInt32, dark: UInt32) {
        #if canImport(UIKit)
        self.init(uiColor: UIColor { trait in
            UIColor(rgb: trait.userInterfaceStyle == .dark ? dark : light)
        })
        #elseif canImport(AppKit)
        self.init(nsColor: NSColor(name: nil) { appearance in
            NSColor(rgb: appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light)
        })
        #else
        self.init(rgb: light)
        #endif
    }
    init(rgb: UInt32) {
        self.init(red: Double((rgb >> 16) & 0xFF) / 255,
                  green: Double((rgb >> 8) & 0xFF) / 255,
                  blue: Double(rgb & 0xFF) / 255)
    }
}
#if canImport(UIKit)
import UIKit
extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(red: CGFloat((rgb >> 16) & 0xFF) / 255,
                  green: CGFloat((rgb >> 8) & 0xFF) / 255,
                  blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}
#endif
#if canImport(AppKit)
import AppKit
extension NSColor {
    convenience init(rgb: UInt32) {
        self.init(srgbRed: CGFloat((rgb >> 16) & 0xFF) / 255,
                  green: CGFloat((rgb >> 8) & 0xFF) / 255,
                  blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}
#endif
