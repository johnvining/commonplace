import SwiftUI
import CommonplaceKit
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
    static let danger = dynamic(light: (0.702, 0.149, 0.118), dark: (0.949, 0.722, 0.710))
    /// Worn-stripe amber: the warning token family; only opacity
    /// varies (see wornOpacity).
    static let worn = dynamic(light: (0.698, 0.416, 0.0), dark: (1.0, 0.718, 0.302))
    /// Inverse surface (web --inverse-*): ink ground, background text.
    static var inverseBackground: Color { ink }
    static var inverseForeground: Color { background }
    /// Text-selection highlight (web ::selection = --accent-soft).
    static var selection: Color { accentSoft }
    /// Native selection ground (v0.38 chrome): the system's own
    /// unemphasized selected-content color, so a focused/selected
    /// row reads as platform selection — no custom accent bar or
    /// square custom treatment anywhere selection is shown.
    static var nativeSelection: Color {
        #if os(macOS)
        return Color(nsColor: .unemphasizedSelectedContentBackgroundColor)
        #elseif os(iOS)
        return Color(uiColor: .secondarySystemFill)
        #else
        return hover
        #endif
    }
    /// Toast grounds (web Toast.tsx inline #c44 / #363 / #446).
    static func toastColor(_ kind: ToastItem.Kind) -> Color {
        switch kind {
        case .error: return Color(red: 0xCC / 255, green: 0x44 / 255, blue: 0x44 / 255)
        case .success: return Color(red: 0x33 / 255, green: 0x66 / 255, blue: 0x33 / 255)
        case .info: return Color(red: 0x44 / 255, green: 0x44 / 255, blue: 0x66 / 255)
        }
    }

    /// The one disabled opacity everywhere (plan §2.2; web
    /// `.button.compact:disabled`). Lightbox/reader ends use 0.35.
    static let disabledOpacity: Double = 0.45

    /// Worn-stripe opacity for an open count (web thresholds 5/20/50);
    /// nil below 5, where no stripe is drawn. Logic lives in Kit
    /// (`wornOpacityValue`) so it is unit-tested.
    static func wornOpacity(openCount: Int?) -> Double? {
        wornOpacityValue(openCount: openCount)
    }

    // MARK: - Token scales (site/_minimal.scss, plan §2.1)
    //
    // New code takes sizes from here, never raw literals
    // (scripts/check-ds-tokens.sh enforces the font + radius half).
    // Existing on-scale literals migrate as their owners are touched.

    /// Type scale: web --font-size-* plus named text styles.
    enum FontSize {
        static let micro: CGFloat = 10  // pile-prefix / kind keys (10/600/0.06em)
        static let xs: CGFloat = 11
        static let sm: CGFloat = 12
        static let md: CGFloat = 13
        static let lg: CGFloat = 14
        static let xl: CGFloat = 16
        static let xxl: CGFloat = 20  // page titles: sans 600
        static let byline: CGFloat = 24  // entity-page byline (web .entity-page-byline)
        static let noteTitle: CGFloat = 15  // sans 600, LineHeight.title
        static let noteText: CGFloat = 15  // reading serif, LineHeight.noteText
        static let take: CGFloat = 14  // reading serif italic, muted
    }

    /// Spacing scale 2/4/6/8/12/16 plus named web component metrics.
    enum Space {
        static let xxs: CGFloat = 2
        static let xs: CGFloat = 4
        static let sm: CGFloat = 6
        static let md: CGFloat = 8
        static let lg: CGFloat = 12
        static let xl: CGFloat = 16
        /// Web .main side padding. NOTE: native rows keep the 20pt
        /// user-requested margin (contentMargin) until the user
        /// confirms the web 16pt default (plan §6.1).
        static let mainPad: CGFloat = 16
        static let contentMargin: CGFloat = 20
        static let topbarHeight: CGFloat = 44
        static let topbarGap: CGFloat = 12
        static let shellGap: CGFloat = 28
        /// Shared `--sidebar-width` token (250 since the v0.12
        /// adoption; the hand port lagged at the old 190).
        static let sidebarWidth: CGFloat = 250
        static let buttonHeight: CGFloat = 28
        static let buttonPadH: CGFloat = 10
        static let toastPadH: CGFloat = 14
        static let kbdPadH: CGFloat = 5
        static let inputPadV: CGFloat = 6
        static let inputPadH: CGFloat = 8
        static let tagHeight: CGFloat = 19
        static let tagPadH: CGFloat = 6
        static let tagGap: CGFloat = 4
        static let chipGap: CGFloat = 2
        static let takeRuleWidth: CGFloat = 2
        static let takeInset: CGFloat = 10
    }

    /// Corner radii (web): tags square, pills/inputs/panels/buttons
    /// stepping up, focus ring one past the button, overlays softest.
    enum Radius {
        static let tag: CGFloat = 0
        static let pill: CGFloat = 2
        static let input: CGFloat = 3
        static let panel: CGFloat = 4
        static let button: CGFloat = 5
        static let focusRing: CGFloat = 6
        static let overlay: CGFloat = 8
    }

    /// CSS line-height multiples (web). SwiftUI lineSpacing is extra
    /// points beyond the font's natural leading (~1.2x), so the token
    /// converts by font size; exact equivalence with CoreText is
    /// screenshot-pending (plan §7).
    enum LineHeight {
        static let body: CGFloat = 1.45
        static let noteText: CGFloat = 1.5
        static let take: CGFloat = 1.5
        static let title: CGFloat = 1.3
        static let slim: CGFloat = 1.45
        static let grid: CGFloat = 1.6
        static func spacing(fontSize: CGFloat, multiple: CGFloat) -> CGFloat {
            fontSize * (multiple - 1.2)
        }
    }

    /// Web .main max width (1180px), centered. Also the Mac window's
    /// default width; content-column adoption rides the U5/U7 list
    /// rebuild rather than letterboxing the current Lists.
    static let maxContentWidth: CGFloat = 1180

    /// Detail-column measure: the web content column inside the
    /// 1180 shell (1180 − sidebar 250 − shell gap 28 = 902).
    /// Note lists and the reading card cap to this, left-aligned
    /// beside the native sidebar, so text lines stop stretching
    /// across wide Mac windows the way the web never does.
    static var detailContentMaxWidth: CGFloat {
        maxContentWidth - Space.sidebarWidth - Space.shellGap
    }

    static func ui(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight)
    }
    /// Legacy alias: the New York system serif is retired — every
    /// serif renders in the one reading face now (plan §2.1). Kept so
    /// untouched callers keep compiling; do not use in new code
    /// (scripts/check-ds-tokens.sh flags it outside this file).
    static func serif(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        reading(size, weight: weight)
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
    static func noteTitle(_ size: CGFloat = FontSize.noteTitle) -> Font {
        ui(size, weight: .semibold)
    }
    /// Web page title: sans 600 at 20pt (never serif).
    static func pageTitle() -> Font {
        ui(FontSize.xxl, weight: .semibold)
    }
    static func mono(_ size: CGFloat) -> Font {
        .system(size: size, design: .monospaced)
    }
}

/// The standard content padding: every list/content row uses these
/// insets so pages line up on ONE left margin (20pt sides — slightly
/// wider than the web's 16px at the user's request — 6pt vertical).
extension EdgeInsets {
    static let standardRow = EdgeInsets(top: DS.Space.sm, leading: DS.Space.contentMargin, bottom: DS.Space.sm, trailing: DS.Space.contentMargin)
    static let standardRowWide = EdgeInsets(top: DS.Space.md, leading: DS.Space.contentMargin, bottom: DS.Space.md, trailing: DS.Space.contentMargin)
    /// Reading rows: same 20pt sides, more air above/below.
    static let readingRow = EdgeInsets(top: DS.Space.lg, leading: DS.Space.contentMargin, bottom: DS.Space.lg, trailing: DS.Space.contentMargin)
}

/// Form/section label (plan §2.2): `.noteForm` is the note edit
/// form's label (web `.note-full.form-label` as restyled by
/// _minimal.scss: 11/600, 0.06em tracking, faint, padded 6 above /
/// 2 below); `.topLevel` is the top-level form label (web
/// `.top-level.form-label`: 12, uppercase, 0.04em tracking).
struct DSLabel: View {
    enum Variant { case noteForm, topLevel }
    let text: String
    var variant: Variant = .noteForm
    var body: some View {
        switch variant {
        case .noteForm:
            Text(text.uppercased())
                .font(DS.ui(DS.FontSize.xs, weight: .semibold))
                .tracking(DS.FontSize.xs * 0.06)
                .foregroundStyle(DS.faint)
                .padding(.top, DS.Space.sm)
                .padding(.bottom, DS.Space.xxs)
        case .topLevel:
            Text(text.uppercased())
                .font(DS.ui(DS.FontSize.sm))
                .tracking(DS.FontSize.sm * 0.04)
                .foregroundStyle(DS.muted)
        }
    }
}

/// The one content-list row (plan §2.5/U5, superseding the passive
/// separator container this replaces): a plain view on a hairline
/// whose background tap navigates. Nested Buttons/Links win
/// hit-testing over the background tap (they are real controls;
/// the tap lives on the row's content shape behind them), text
/// stays selectable, hover paints `DS.hover`, and the focused
/// state is the native selection ground — checked rows tint
/// accent-soft instead.
/// Content lists are `ScrollView` + `LazyVStack` of these;
/// the split-view sidebar is a plain `List` of Button rows
/// (iPadOS `List(selection:)` ignores plain-row taps).
struct HairlineRow<Content: View>: View {
    enum SelectionStyle { case standard, slim }

    var isSelected: Bool = false
    /// Checked for bulk action (compact modes): the web tints the
    /// whole checked row accent-soft. Independent of keyboard
    /// focus (isSelected = focused), which carries the ground.
    var isChecked: Bool = false
    var selectionStyle: SelectionStyle = .standard
    var verticalPadding: CGFloat = DS.Space.sm
    /// Worn stripe at the row's leading edge, full row height
    /// (slim rows; web .note-slim.outer.worn-*). Nil in modes
    /// whose content draws its own stripe in the gutter.
    var wornOpenCount: Int? = nil
    let action: () -> Void
    @ViewBuilder let content: () -> Content
    @State private var hovering = false

    private var background: Color {
        // Checked (bulk) tint is accent-soft in every mode (web
        // semantic-selection); keyboard focus uses the native
        // selection ground (v0.38 — no accent bar).
        if isChecked { return DS.accentSoft }
        if isSelected { return DS.nativeSelection }
        return hovering ? DS.hover : Color.clear
    }

    var body: some View {
        content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, verticalPadding)
            .background(background)
            .overlay(alignment: .leading) {
                // The worn stripe is a data mark (web slim rows),
                // not selection chrome; selection is the ground.
                if let opacity = DS.wornOpacity(openCount: wornOpenCount) {
                    Rectangle().fill(DS.worn.opacity(opacity)).frame(width: 4)
                }
            }
            .overlay(alignment: .bottom) {
                Rectangle().fill(DS.hairline).frame(height: 1)
            }
            .contentShape(Rectangle())
            .onTapGesture { action() }
            .onHover { hovering = $0 }
            .textSelection(.enabled)
    }
}

/// The instant tooltip bubble (web `.instant-tip`): ink
/// background, background-colored 12px text, r3, centered 6pt
/// under the control, shown the moment the pointer arrives —
/// no native delay — and gone when it leaves. Only the shared
/// icon-button primitives use it (DSIconButton, StarButton's
/// unlabelled variants, SelectToggle); all other help stays
/// native `.help` (plan §6.5 default, U10). Web flips the tip
/// above near the window's bottom edge and floats it over
/// everything (fixed, z-index 10000); this overlay is
/// below-only and only raises itself within its container —
/// both probe-pending.
struct InstantHelpModifier: ViewModifier {
    let text: String
    @State private var hovering = false

    func body(content: Content) -> some View {
        content
            .onHover { hovering = $0 }
            .overlay(alignment: .bottom) {
                if hovering {
                    Text(text)
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.background)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 320)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(DS.ink)
                        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
                        .alignmentGuide(.bottom) { $0[.top] - 6 }
                        .allowsHitTesting(false)
                }
            }
            .zIndex(hovering ? 1 : 0)
    }
}

// MARK: - Cursor ownership (shared styles only, plan §2.2)
//
// The pointing-hand cursor is owned here, by the shared button/tag
// styles, never sprinkled per page. Two mechanisms that looked
// right did nothing (verified by cursor-in-frame captures,
// 2026-12): a hit-test-transparent AppKit tracking view (behind
// opaque fills as a background, still ignored as an overlay) and
// SwiftUI pointerStyle(.link), which does not drive the macOS
// cursor shape over Buttons. What the platform honors everywhere
// is the thing hover already drives for fills — so the modifier
// pushes the hand on hover entry and pops it on exit/disappear,
// with per-instance state so pushes and pops stay balanced when
// nested or unmounted (the old `handPointer` bug, plan §7).

#if os(macOS)
private struct DSHandCursor: ViewModifier {
    var enabled: Bool
    @State private var pushed = false

    func body(content: Content) -> some View {
        content
            .onHover { inside in
                guard enabled else { return }
                if inside, !pushed {
                    NSCursor.pointingHand.push()
                    pushed = true
                } else if !inside, pushed {
                    NSCursor.pop()
                    pushed = false
                }
            }
            .onDisappear {
                if pushed {
                    NSCursor.pop()
                    pushed = false
                }
            }
    }
}
#endif

extension ToolbarContent {
    /// Hide the toolbar's shared glass background where the OS
    /// has one (iOS/macOS 26+): controls that draw their own
    /// outline — the segmented view selector — otherwise show
    /// two (#428). No-op on older systems.
    @ToolbarContentBuilder func sharedBackgroundVisibilityIfAvailable(_ visibility: Visibility) -> some ToolbarContent {
        if #available(iOS 26.0, macOS 26.0, *) {
            sharedBackgroundVisibility(visibility)
        } else {
            self
        }
    }
}

extension View {
    /// Pointing-hand cursor while the pointer is over this view.
    /// For the shared DS/Components primitives only — pages get the
    /// cursor by using those primitives (plan §2.2).
    @ViewBuilder func dsHandCursor(enabled: Bool = true) -> some View {
        #if os(macOS)
        modifier(DSHandCursor(enabled: enabled))
        #else
        self
        #endif
    }

    /// `.help` only when there is text (empty help still tooltips).
    @ViewBuilder func dsHelp(_ text: String?) -> some View {
        if let text {
            help(text)
        } else {
            self
        }
    }

    /// Instant hover text for icon buttons (web InstantTooltip,
    /// plan §6.5 default): replaces the native delayed `.help`
    /// for glyph-only controls; everything else keeps `.help`.
    func instantHelp(_ text: String) -> some View {
        modifier(InstantHelpModifier(text: text))
    }

    /// Help that is instant only when the control shows no text
    /// label (StarButton's icon variants vs its labelled ones).
    @ViewBuilder func dsIconHelp(_ text: String, instant: Bool) -> some View {
        if instant {
            instantHelp(text)
        } else {
            help(text)
        }
    }

    /// Tab-stop control for primitives (web `tabbable`/`tabIndex`):
    /// false removes the control from the Tab order entirely.
    @ViewBuilder func dsTabbable(_ tabbable: Bool) -> some View {
        if tabbable {
            self
        } else {
            focusable(false)
        }
    }

    /// Form-submit button (web `type=submit`): Return activates it.
    @ViewBuilder func dsSubmit(_ submit: Bool) -> some View {
        if submit {
            keyboardShortcut(.defaultAction)
        } else {
            self
        }
    }
}

// MARK: - DSButtonStyle (the one button style, plan §2.2)

enum DSButtonSize {
    case standard  // h28, 13 medium, padH10, r5 (web .button)
    case compact   // minH32, pad 4/12
    case icon      // 26x26, glyph 15 at 0.7 -> 1 on hover, r4 (web .action-button)
    case labelOnly // no chrome: cursor + focus ring + disabled only
}

/// Where a button sits in a joined group (web `.button.left/middle/
/// right`): rounded only on the outside ends, one shared border at
/// each join (the left/middle segments skip their right border).
enum DSJoinedPosition {
    case standalone, left, middle, right
}

private func dsCornerRadii(_ position: DSJoinedPosition, radius: CGFloat) -> RectangleCornerRadii {
    switch position {
    case .standalone:
        return RectangleCornerRadii(topLeading: radius, bottomLeading: radius, bottomTrailing: radius, topTrailing: radius)
    case .left:
        return RectangleCornerRadii(topLeading: radius, bottomLeading: radius, bottomTrailing: 0, topTrailing: 0)
    case .middle:
        return RectangleCornerRadii(topLeading: 0, bottomLeading: 0, bottomTrailing: 0, topTrailing: 0)
    case .right:
        return RectangleCornerRadii(topLeading: 0, bottomLeading: 0, bottomTrailing: radius, topTrailing: radius)
    }
}

/// Border for the joined positions: left/middle omit the right edge
/// so neighbouring segments share one 1px line (web `border-right:
/// none`); the next segment's left edge is that line.
private struct DSJoinedBorder: Shape {
    let position: DSJoinedPosition
    let radius: CGFloat

    func path(in rect: CGRect) -> Path {
        let r = min(radius, min(rect.width, rect.height) / 2)
        switch position {
        case .standalone:
            return RoundedRectangle(cornerRadius: r).path(in: rect)
        case .left:
            var p = Path()
            p.move(to: CGPoint(x: rect.maxX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.minX + r, y: rect.minY))
            p.addArc(center: CGPoint(x: rect.minX + r, y: rect.minY + r), radius: r,
                     startAngle: .degrees(-90), endAngle: .degrees(180), clockwise: true)
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - r))
            p.addArc(center: CGPoint(x: rect.minX + r, y: rect.maxY - r), radius: r,
                     startAngle: .degrees(180), endAngle: .degrees(90), clockwise: true)
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            return p
        case .middle:
            var p = Path()
            p.move(to: CGPoint(x: rect.maxX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            return p
        case .right:
            var p = Path()
            p.move(to: CGPoint(x: rect.minX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
            p.addArc(center: CGPoint(x: rect.maxX - r, y: rect.minY + r), radius: r,
                     startAngle: .degrees(-90), endAngle: .degrees(0), clockwise: false)
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
            p.addArc(center: CGPoint(x: rect.maxX - r, y: rect.maxY - r), radius: r,
                     startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            p.closeSubpath()
            return p
        }
    }
}

/// The single button style for Button, Link, NavigationLink labels
/// and Pin/Star (plan §2.2). Quiet bordered button in the web
/// style; hover paints DS.hover, keyboard focus draws the 2px
/// accent ring, disabled dims to DS.disabledOpacity, and the hand
/// cursor is owned here. Help text follows the web `withShortcut`
/// rule "Label (shortcut)" — pass it via DSButton/DSIconButton or
/// `.help` at the call site; actual keys are bound by the U4
/// keyboard router's scopes, never on the button itself.
struct DSButtonStyle: ButtonStyle {
    var size: DSButtonSize = .standard
    var selected: Bool = false
    var position: DSJoinedPosition = .standalone
    var disabledOpacity: Double = DS.disabledOpacity
    /// Focus observed by a wrapper at the Button level; nil lets
    /// the style track focus on its own label.
    var isFocused: Bool? = nil

    func makeBody(configuration: Configuration) -> some View {
        DSButtonStyleBody(configuration: configuration, style: self)
    }
}

private struct DSButtonStyleBody: View {
    let configuration: DSButtonStyle.Configuration
    let style: DSButtonStyle
    @State private var hovering = false
    @FocusState private var labelFocused: Bool
    @Environment(\.isEnabled) private var isEnabled

    private var focused: Bool { style.isFocused ?? labelFocused }
    private var radius: CGFloat {
        switch style.size {
        case .standard, .compact: return DS.Radius.button
        case .icon, .labelOnly: return DS.Radius.panel
        }
    }

    var body: some View {
        styledLabel
            .focused($labelFocused)
            .opacity(isEnabled ? 1 : style.disabledOpacity)
            .onHover { hovering = $0 }
            .dsHandCursor(enabled: isEnabled)
    }

    @ViewBuilder private var styledLabel: some View {
        switch style.size {
        case .labelOnly:
            configuration.label
                .overlay {
                    if focused {
                        RoundedRectangle(cornerRadius: radius)
                            .stroke(DS.accent, lineWidth: 2)
                            .padding(-2)
                    }
                }
        case .standard, .compact, .icon:
            let radii = dsCornerRadii(style.position, radius: radius)
            let shape = UnevenRoundedRectangle(cornerRadii: radii)
            paddedLabel
                .background(style.selected || hovering ? DS.hover : Color.clear, in: shape)
                .overlay(DSJoinedBorder(position: style.position, radius: radius).stroke(DS.hairline, lineWidth: 1))
                .overlay {
                    if focused {
                        UnevenRoundedRectangle(cornerRadii: dsCornerRadii(style.position, radius: radius + 1))
                            .stroke(DS.accent, lineWidth: 2)
                            .padding(-1.5)
                    }
                }
                .clipShape(shape)
        }
    }

    @ViewBuilder private var paddedLabel: some View {
        switch style.size {
        case .standard:
            configuration.label
                .font(DS.ui(DS.FontSize.md, weight: .medium))
                .foregroundStyle(DS.ink)
                .padding(.horizontal, DS.Space.buttonPadH)
                .frame(minHeight: DS.Space.buttonHeight)
        case .compact:
            configuration.label
                .font(DS.ui(DS.FontSize.md, weight: .medium))
                .foregroundStyle(DS.ink)
                .padding(.horizontal, DS.Space.lg)
                .padding(.vertical, DS.Space.xs)
                .frame(minHeight: 32)
        case .icon:
            configuration.label
                .foregroundStyle(DS.ink)
                .opacity(hovering || focused ? 1 : 0.7)
                .frame(width: 26, height: 26)
        case .labelOnly:
            configuration.label
        }
    }
}

/// The standard text button (web `TopLevelStandardButton` / `.button`):
/// a thin caller-friendly wrapper over DSButtonStyle, which owns all
/// the chrome. `shortcut` is the display string for the help text
/// ("Label (shortcut)", web `withShortcut`); the actual key is
/// bound by the owning page's keyboard scope (U4 router).
struct DSButton: View {
    let title: String
    var systemImage: String? = nil
    var size: DSButtonSize = .standard
    var selected: Bool = false
    var shortcut: String? = nil
    var help: String? = nil
    var tabbable: Bool = true
    var position: DSJoinedPosition = .standalone
    var submit: Bool = false
    var disabledOpacity: Double = DS.disabledOpacity
    var action: () -> Void
    @FocusState private var focused: Bool
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.shortcutHintsRevealed) private var hintsRevealed

    private var helpText: String? {
        if let help { return help }
        return shortcut.map { "\(title) (\($0))" }
    }

    /// While the hint modifier is held, the shortcut joins the
    /// label with exactly one space and no parentheses; with
    /// no shortcut there is no hint element at all.
    private var labelText: String {
        guard hintsRevealed, let shortcut else { return title }
        return "\(title) \(shortcut)"
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: DS.Space.xs) {
                if let systemImage { Image(systemName: systemImage) }
                // Buttons never break their labels mid-word: a row
                // that cannot fit must choose a wrapped layout of
                // whole buttons, not squeeze text (#434).
                Text(labelText)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
        .buttonStyle(DSButtonStyle(
            size: size, selected: selected, position: position,
            disabledOpacity: disabledOpacity, isFocused: focused
        ))
        // On the Button itself, not only inside the style's label:
        // pointerStyle on the styled label never took (buttons
        // stayed arrow while sidebar rows got the hand).
        .dsHandCursor(enabled: isEnabled)
        .focused($focused)
        .dsTabbable(tabbable)
        .dsSubmit(submit)
        .dsHelp(helpText)
    }
}

/// Icon-only action button (web `.action-button` / `NoteButton`):
/// DSButtonStyle's icon size; `label` is the accessible name and,
/// with `shortcut`, the help text — shown instantly on hover
/// (web InstantTooltip; labelled buttons keep native `.help`).
struct DSIconButton: View {
    let systemImage: String
    var selected: Bool = false
    let label: String
    var shortcut: String? = nil
    var tabbable: Bool = true
    var action: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(DS.ui(15, weight: .medium))
        }
        .buttonStyle(DSButtonStyle(size: .icon, selected: selected, isFocused: focused))
        .dsHandCursor()
        .focused($focused)
        .dsTabbable(tabbable)
        .instantHelp(shortcut.map { "\(label) (\($0))" } ?? label)
        .accessibilityLabel(label)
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
            HStack { ProgressView(); Text("Loading…").font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.muted) }
        case .empty(let message):
            Text(message).font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.muted)
        case .error(let message):
            HStack {
                Text(message).font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.danger)
                if let retry { Button("Retry", action: retry).font(DS.ui(DS.FontSize.md)) }
            }
        }
    }
}

// MARK: - DSInput (two variants, external focus, plan §2.2)

/// Input variants: `.edit` is the note/entity edit field (r3, page
/// background going to surface + accent border on focus); `.topLevel`
/// is the top-level form field (web `.top-level.input`: 20px, r4,
/// focus shown by background only).
enum DSInputVariant {
    case edit, topLevel
}

/// Input chrome only — focus is the caller's. Taking a plain
/// `isFocused` (derived from the caller's one `@FocusState` by the
/// `dsInput` overloads below) kills the old double-`@FocusState`
/// conflict, where this modifier and the form each applied
/// `.focused` to the same field (plan §2.2).
struct DSInputModifier: ViewModifier {
    var variant: DSInputVariant = .edit
    var isFocused: Bool

    private var radius: CGFloat {
        variant == .topLevel ? DS.Radius.panel : DS.Radius.input
    }
    private var background: Color {
        switch variant {
        case .edit: return isFocused ? DS.surface : DS.background
        case .topLevel: return isFocused ? DS.hover : DS.background
        }
    }
    private var border: Color {
        switch variant {
        case .edit: return isFocused ? DS.accent : DS.hairline
        case .topLevel: return DS.hairline
        }
    }

    func body(content: Content) -> some View {
        content
            .textFieldStyle(.plain)
            .font(variant == .topLevel ? DS.ui(DS.FontSize.xxl) : nil)
            .padding(.horizontal, DS.Space.inputPadH)
            .padding(.vertical, DS.Space.inputPadV)
            .background(background)
            .overlay(RoundedRectangle(cornerRadius: radius).stroke(border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: radius))
    }
}

extension View {
    /// DSInput chrome with focus computed by the caller (e.g. the
    /// macOS NSTextView field, which tracks focus itself).
    func dsInput(_ variant: DSInputVariant = .edit, isFocused: Bool) -> some View {
        modifier(DSInputModifier(variant: variant, isFocused: isFocused))
    }

    /// DSInput with the caller's field-enum `@FocusState`: applies
    /// the one `.focused` and styles from the same binding.
    func dsInput<Field: Hashable>(
        _ variant: DSInputVariant = .edit,
        focused: FocusState<Field?>.Binding,
        equals field: Field
    ) -> some View {
        self.focused(focused, equals: field)
            .modifier(DSInputModifier(variant: variant, isFocused: focused.wrappedValue == field))
    }

    /// DSInput with the caller's single-field `@FocusState<Bool>`.
    func dsInput(
        _ variant: DSInputVariant = .edit,
        focused: FocusState<Bool>.Binding
    ) -> some View {
        self.focused(focused)
            .modifier(DSInputModifier(variant: variant, isFocused: focused.wrappedValue))
    }

    /// Pin a content List to the one 20pt margin on every device.
    /// SwiftUI adds a readable-content margin in regular width
    /// (iPad/Mac) on top of row insets, so headers and forms sat
    /// further right than embedded note rows (EdgeInsets() + 20
    /// internal) and than the same page on iPhone. Zeroing the
    /// scroll-content margin leaves the row insets — standardRow,
    /// readingRow, or the system 20 — as the only margin. Sidebar
    /// and login-card Lists keep system margins on purpose.
    func dsListContentMargin() -> some View {
        contentMargins(.horizontal, 0, for: .scrollContent)
    }

    /// Tabular digits (web font-variant-numeric: tabular-nums): the
    /// one named way to keep counts/elapsed times from jittering.
    func tabularDigits() -> some View {
        monospacedDigit()
    }

    /// A web line-height multiple (DS.LineHeight) at a token size.
    func dsLineHeight(_ multiple: CGFloat, fontSize: CGFloat) -> some View {
        lineSpacing(DS.LineHeight.spacing(fontSize: fontSize, multiple: multiple))
    }
}
