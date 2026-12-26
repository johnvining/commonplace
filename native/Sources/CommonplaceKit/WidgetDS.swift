import SwiftUI

/// Design tokens for widget extensions, which cannot import
/// the app targets' token enums. Every value derives from the
/// vendored design-system kit (DesignTokens.swift, DS.version
/// pinned there) — no local literals, so a kit re-vendor moves
/// widgets with everything else (design-system#1, #588).
public enum WidgetDS {
    public static let widgetBackground = DS.Color.widgetBackground
    public static let ink = DS.Color.ink
    public static let muted = DS.Color.muted
    public static let faint = DS.Color.faint
    public static let hairline = DS.Color.hairline
    public static let accent = DS.Color.accent
    public static let accentSoft = DS.Color.accentSoft
    /// The one action-icon color (icon-accent), same in every app.
    public static let iconAccent = DS.Color.iconAccent
    public static let pile = DS.Color.category
    public static let danger = DS.Color.danger
    public static let success = DS.Color.success
    public static let warning = DS.Color.warning

    public enum FontSize {
        public static let micro: CGFloat = DS.Text.micro
        public static let xs: CGFloat = DS.Text.xs
        public static let sm: CGFloat = DS.Text.sm
        public static let md: CGFloat = DS.Text.md
        public static let lg: CGFloat = DS.Text.lg
        public static let xl: CGFloat = DS.Text.xl
        public static let xxl: CGFloat = DS.Text.xxl
    }

    /// The UI sans at a token size. Serif is long-form reading
    /// only and mono is ids/urls only, so widgets use this for
    /// everything; numbers that align add `.monospacedDigit()`.
    public static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        DS.ui(size, weight)
    }
}
