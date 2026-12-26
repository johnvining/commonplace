import SwiftUI
import CommonplaceKit
import ImageIO
#if os(iOS)
import AVFoundation
import UIKit
import VisionKit
#elseif os(macOS)
import AppKit
#endif

/// Tap-to-copy nick with a 2s check (web ClickToCopyNick, tap-only
/// on iOS). Not a Tab stop; help carries the `y` shortcut (plan
/// §2.2). `plain` is the web `disableClick` variant (grid rows):
/// just the mono nick — no button, icon, cursor or help.
struct CopyNickButton: View {
    let nick: String
    var plain: Bool = false
    @State private var copied = false
    var body: some View {
        if plain {
            Text(nick)
                .font(DS.mono(DS.FontSize.xs))
                .foregroundStyle(DS.faint)
        } else {
            Button {
                #if os(iOS)
                UIPasteboard.general.string = nick
                #elseif os(macOS)
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(nick, forType: .string)
                #endif
                copied = true
                Task { try? await Task.sleep(nanoseconds: 2_000_000_000); copied = false }
            } label: {
                // Fixed 26pt height, same as DSButtonStyle .icon:
                // beside those buttons (note action bar, headers)
                // the shrink-wrapped 11pt label centered on its
                // own shorter line, floating above the row center.
                HStack(spacing: 4) {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc").font(DS.ui(11))
                    Text(nick).font(DS.mono(11))
                }
                .foregroundStyle(DS.faint)
                .frame(height: 26)
            }
            .buttonStyle(.plain)
            .focusable(false)
            .help("Copy nick (y)")
            .accessibilityLabel("Copy nick \(nick)")
            .dsHandCursor()
        }
    }
}

/// The one star/pin control (web PinButton, plan §2.2): star/filled
/// glyph, optional "Star"/"Starred" text, pressed state exposed to
/// accessibility, and its own Button so it never triggers row
/// navigation. Variants: `.standard` (entity headers, icon + text),
/// `.compact` (small bordered), `.iconOnly` (borderless, rows),
/// `.action` (note action bar, DSButtonStyle icon size).
/// `shortcut` only sets the help text ("Star (Ctrl+S)"); the key
/// itself is bound by the page's keyboard scope (U4 router).
struct StarButton: View {
    enum Variant { case standard, compact, iconOnly, action, quiet }
    var starred: Bool
    var variant: Variant = .standard
    var showLabel: Bool? = nil
    var tabbable: Bool = true
    var shortcut: String? = nil
    var action: () -> Void
    @Environment(\.shortcutHintsRevealed) private var hintsRevealed

    private var baseLabel: String { starred ? "Starred" : "Star" }
    /// Held-modifier hint joins with one space, no parentheses;
    /// absent entirely when no shortcut is bound.
    private var labelText: String {
        guard hintsRevealed, let shortcut else { return baseLabel }
        return "\(baseLabel) \(shortcut)"
    }
    private var showsLabel: Bool {
        if let showLabel { return showLabel }
        return variant == .standard || variant == .compact || variant == .quiet
    }
    private var helpText: String {
        shortcut.map { "\(baseLabel) (\($0))" } ?? baseLabel
    }

    var body: some View {
        Group {
            switch variant {
            case .standard:
                Button(action: action) {
                    HStack(spacing: DS.Space.xs) {
                        Image(systemName: starred ? "star.fill" : "star")
                        if showsLabel { Text(labelText) }
                    }
                }
                .buttonStyle(DSButtonStyle(selected: starred))
            case .compact:
                Button(action: action) {
                    HStack(spacing: DS.Space.xs) {
                        Image(systemName: starred ? "star.fill" : "star")
                            .font(DS.ui(DS.FontSize.xs))
                        if showsLabel {
                            Text(labelText).font(DS.ui(DS.FontSize.xs))
                        }
                    }
                }
                .buttonStyle(DSButtonStyle(size: .compact, selected: starred))
            case .iconOnly:
                Button(action: action) {
                    Image(systemName: starred ? "star.fill" : "star")
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(starred ? DS.accent : DS.faint)
                        .frame(width: 22, height: 22)
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
            case .action:
                Button(action: action) {
                    Image(systemName: starred ? "star.fill" : "star")
                        .font(DS.ui(15, weight: .medium))
                }
                .buttonStyle(DSButtonStyle(size: .icon, selected: starred))
            case .quiet:
                // Work header quiet cluster (web work-quiet-actions):
                // icon + label, no chrome, muted like Edit/Delete.
                Button(action: action) {
                    HStack(spacing: DS.Space.xs) {
                        Image(systemName: starred ? "star.fill" : "star")
                        if showsLabel { Text(labelText) }
                    }
                    .font(DS.ui(DS.FontSize.md))
                    .foregroundStyle(DS.muted)
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
            }
        }
        .dsTabbable(tabbable)
        // Instant tooltip only in the glyph-only variants;
        // labelled stars keep native .help (plan §6.5, U10).
        .dsIconHelp(helpText, instant: !showsLabel)
        .accessibilityLabel(labelText)
        .accessibilityAddTraits(starred ? .isSelected : [])
        .accessibilityIdentifier(A11yID.starButton)
    }
}

#if os(iOS)
/// Camera capture sheet (Work +Photo): one shot becomes JPEG
/// Data for the caller's upload flow. Library picking stays
/// PhotosPicker; this exists only because direct capture has
/// no SwiftUI picker. Cancelling just dismisses.
struct CameraPicker: UIViewControllerRepresentable {
    @Binding var isPresented: Bool
    var onImage: (Data) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.allowsEditing = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        var parent: CameraPicker
        init(parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage,
               let data = image.jpegData(compressionQuality: 0.9), !data.isEmpty {
                parent.onImage(data)
            }
            parent.isPresented = false
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            parent.isPresented = false
        }
    }
}

/// Multi-page document capture for scan batches: VisionKit finds
/// page edges, deskews, and evens the lighting before a photo
/// ever reaches extraction. This is capture only — no on-device
/// OCR; the server reads the page.
struct DocumentScanner: UIViewControllerRepresentable {
    @Binding var isPresented: Bool
    var onPages: ([Data]) -> Void
    var onError: (String) -> Void = { _ in }

    static var isSupported: Bool { VNDocumentCameraViewController.isSupported }

    /// Supported hardware is not enough: a previously denied (or
    /// restricted) camera cannot present the document camera, so
    /// callers fall back to picking existing page photos instead.
    /// `.notDetermined` still presents — the system prompt is the
    /// document camera's own first-run flow.
    static var canPresent: Bool {
        guard isSupported else { return false }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .denied, .restricted:
            return false
        case .authorized, .notDetermined:
            return true
        @unknown default:
            return false
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let controller = VNDocumentCameraViewController()
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        var parent: DocumentScanner
        init(parent: DocumentScanner) { self.parent = parent }

        func documentCameraViewController(
            _ controller: VNDocumentCameraViewController,
            didFinishWith scan: VNDocumentCameraScan
        ) {
            let pages = (0..<scan.pageCount).compactMap {
                scan.imageOfPage(at: $0).jpegData(compressionQuality: 0.92)
            }
            if !pages.isEmpty { parent.onPages(pages) }
            parent.isPresented = false
        }

        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
            parent.isPresented = false
        }

        func documentCameraViewController(
            _ controller: VNDocumentCameraViewController,
            didFailWithError error: Error
        ) {
            parent.onError("Document scan failed: \(error.localizedDescription)")
            parent.isPresented = false
        }
    }
}
#endif

/// The small label-button beside a form label (web
/// ClickableLabelButton, plan §2.2): 11px, pad 1/6, hairline border
/// r4, hover fill, help with shortcut. A real Button natively, but
/// not a Tab stop by default (web is a span).
struct ClickableLabel: View {
    let title: String
    var shortcut: String? = nil
    var tabbable: Bool = false
    var action: () -> Void
    @State private var hovering = false
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(title, action: action)
            .buttonStyle(.plain)
            .dsHandCursor()
            .font(DS.ui(DS.FontSize.xs))
            .foregroundStyle(DS.ink)
            .padding(.horizontal, DS.Space.sm)
            .padding(.vertical, 1)
            .background(hovering ? DS.hover : Color.clear)
            .overlay(RoundedRectangle(cornerRadius: DS.Radius.panel).stroke(DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.panel))
            .opacity(isEnabled ? 1 : DS.disabledOpacity)
            .onHover { hovering = $0 }
            .dsTabbable(tabbable)
            .dsHelp(shortcut.map { "\(title) (\($0))" })
            .dsHandCursor(enabled: isEnabled)
    }
}

/// Multi-select circle (web SelectToggle in NoteCompactParts, plan
/// §2.2): 20x20, circle/check glyph at 0.55 -> 1 on hover, never a
/// Tab stop. Click toggles; Shift-click range-selects (macOS
/// modifier read at click time; iOS has no Shift, so it toggles).
struct SelectToggle: View {
    var selected: Bool
    var onToggle: () -> Void
    var onShiftToggle: (() -> Void)? = nil
    @State private var hovering = false

    var body: some View {
        Button {
            #if os(macOS)
            if NSEvent.modifierFlags.contains(.shift), let onShiftToggle {
                onShiftToggle()
            } else {
                onToggle()
            }
            #else
            onToggle()
            #endif
        } label: {
            Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                .font(DS.ui(DS.FontSize.lg))
                .foregroundStyle(selected ? DS.accent : DS.muted)
                .opacity(hovering || selected ? 1 : 0.55)
                .frame(width: 20, height: 20)
        }
        .buttonStyle(.plain)
        .focusable(false)
        .onHover { hovering = $0 }
        .instantHelp("Select (x)")
        .accessibilityLabel(selected ? "Selected" : "Select")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .dsHandCursor()
    }
}

/// Status line for a note (web noteStatus, Kit `noteStatusText`):
/// "Created … · edited … · reviewed … (N×) · due/overdue … ·
/// opened … (N×)". Shown only on the note's own page and in Flip
/// (plan U6); the trailing dot is the not-yet-embedded marker the
/// web shows beside the nick.
struct NoteStatusLine: View {
    let note: Note
    var body: some View {
        HStack(spacing: 6) {
            Text(noteStatusText(note: note))
                .font(DS.ui(DS.FontSize.sm))
                .foregroundStyle(DS.muted)
                .textSelection(.enabled)
            if note.embeddingStale == true || note.embeddingHash == nil {
                Circle().fill(DS.faint).frame(width: 6, height: 6)
                    .accessibilityLabel("Not yet embedded")
            }
        }
    }}

/// Worn stripe (web wornClass, thresholds 5/20/50): a 4pt amber
/// stripe showing how often the note/work has been opened,
/// drawn as a background so it never shifts layout
/// (plan §2.4/U6). It sits centered in the 20pt content-margin
/// gutter left of the text — at the content's own leading edge
/// it overprinted the first glyphs and clipped against the
/// sidebar divider. Tooltip/accessibility carry the count
/// (web wornTitle).
struct WornBackground: ViewModifier {
    let openCount: Int?
    /// False when the host row draws the stripe itself (slim
    /// list rows, at the row edge); the count tooltip stays.
    var showsStripe: Bool = true

    func body(content: Content) -> some View {
        let striped = content.background(alignment: .leading) {
            if showsStripe, let opacity = DS.wornOpacity(openCount: openCount) {
                Rectangle()
                    .fill(DS.worn.opacity(opacity))
                    .frame(width: 4)
                    .offset(x: -(DS.Space.contentMargin / 2 + 2))
            }
        }
        if let title = wornTitle(openCount: openCount), DS.wornOpacity(openCount: openCount) != nil {
            striped.help(title).accessibilityHint(title)
        } else {
            striped
        }
    }
}

extension View {
    /// Leading worn stripe for full/slim/result/work rows.
    func wornBackground(openCount: Int?, showsStripe: Bool = true) -> some View {
        modifier(WornBackground(openCount: openCount, showsStripe: showsStripe))
    }
}

/// Year + URL combo (web YearUrlComboSpan): " (2020)", the year as
/// the link when both exist, or " (link)" for a bare URL. Years go
/// through the one Kit `formatYear` (BC-aware).
struct YearUrlCombo: View {
    let year: Int?
    let url: String?

    private var validURL: URL? {
        guard let url, !url.isEmpty else { return nil }
        return URL(string: url)
    }

    var body: some View {
        if let year, validURL == nil {
            Text(" (\(formatYear(year)))")
        } else if let year, let validURL {
            HStack(spacing: 0) {
                Text(" (")
                Link(formatYear(year), destination: validURL)
                Text(")")
            }
        } else if let validURL {
            HStack(spacing: 0) {
                Text(" (")
                Link("link", destination: validURL)
                Text(")")
            }
        }
    }
}

/// The one citation line (web WorkCitationSpan + YearUrlCombo in a
/// `.citation` block): linked authors, italic linked work, then
/// the year/URL combo and ", page" — 12px muted. `plain` drops the
/// links for rows that are themselves the navigation (slim/result
/// render the same words through flow text instead).
struct Citation: View {
    @EnvironmentObject var router: AppRouter
    let authors: [PopulatedRef]
    var workTitle: String? = nil
    var workID: String? = nil
    var year: Int? = nil
    var url: String? = nil
    var page: String? = nil
    var plain: Bool = false
    /// Navigation overrides for hosts with their own stack (the
    /// standalone Note window's card routes); default is the
    /// shared router.
    var onOpenAuthor: ((String) -> Void)? = nil
    var onOpenWork: ((String) -> Void)? = nil
    /// Keyboard gate: author/work links are Tab stops only on
    /// the selected note (web selectedLinks gate).
    var tabbable: Bool = true

    /// Web visibility rule for a note's citation block (Note.tsx):
    /// hidden under `hideCitation`, else shown when there is any
    /// author, work, year or URL to say.
    static func isVisible(note: Note, hideCitation: Bool) -> Bool {
        if hideCitation { return false }
        return !note.displayAuthors.isEmpty
            || note.work?.id != nil
            || note.year != nil
            || (note.url?.isEmpty == false)
            || (note.work?.url?.isEmpty == false)
    }

    init(authors: [PopulatedRef], workTitle: String? = nil, workID: String? = nil,
         year: Int? = nil, url: String? = nil, page: String? = nil, plain: Bool = false,
         onOpenAuthor: ((String) -> Void)? = nil, onOpenWork: ((String) -> Void)? = nil,
         tabbable: Bool = true) {
        self.authors = authors
        self.workTitle = workTitle
        self.workID = workID
        self.year = year
        self.url = url
        self.page = page
        self.plain = plain
        self.onOpenAuthor = onOpenAuthor
        self.onOpenWork = onOpenWork
        self.tabbable = tabbable
    }

    /// A note's citation: its own authors or its work's, its work,
    /// year/url falling back to the work's (web Note.tsx), its page.
    init(note: Note, plain: Bool = false,
         onOpenAuthor: ((String) -> Void)? = nil, onOpenWork: ((String) -> Void)? = nil,
         tabbable: Bool = true) {
        self.init(
            authors: note.displayAuthors,
            workTitle: note.work?.name,
            workID: note.work?.id,
            year: note.year ?? note.work?.year,
            url: note.url ?? note.work?.url,
            page: note.page,
            plain: plain,
            onOpenAuthor: onOpenAuthor,
            onOpenWork: onOpenWork,
            tabbable: tabbable
        )
    }

    var body: some View {
        // ONE flowing Text (web .citation is a single paragraph):
        // an HStack of buttons lays authors and work out as
        // separate columns that shatter into vertical strips in
        // narrow tiles. Links ride as runs; `tabbable` no longer
        // gates individual stops (a flowing line has none).
        Text(flowing)
            .font(DS.ui(DS.FontSize.sm))
            .foregroundStyle(DS.muted)
            .tint(DS.muted)
            .textSelection(.enabled)
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == "commonplacecite" else { return .systemAction }
                let id = url.lastPathComponent
                if url.host == "author" { onOpenAuthor?(id) ?? router.push(.author(id: id)) }
                else if url.host == "work" { onOpenWork?(id) ?? router.push(.work(id: id)) }
                return .handled
            })
    }

    private var flowing: AttributedString {
        var result = AttributedString()
        func append(_ string: String, link: URL? = nil, italic: Bool = false) {
            var run = AttributedString(string)
            if italic { run.font = DS.ui(DS.FontSize.sm).italic() }
            if let link {
                run.link = link
                // Web citation links inherit muted; SwiftUI would
                // otherwise paint link runs system blue.
                run.foregroundColor = DS.muted
            }
            result += run
        }
        let named = authors.filter { $0.name?.isEmpty == false }
        for (index, author) in named.enumerated() {
            if index > 0 { append(index == named.count - 1 ? " & " : ", ") }
            append(author.name ?? "",
                   link: plain ? nil : URL(string: "commonplacecite://author/\(author.id)"))
        }
        if let workTitle, !workTitle.isEmpty {
            if !named.isEmpty { append(", ") }
            append(workTitle,
                   link: (!plain && workID != nil) ? URL(string: "commonplacecite://work/\(workID!)") : nil,
                   italic: true)
        }
        let validURL = (url?.isEmpty == false) ? URL(string: url!) : nil
        if let year, validURL == nil {
            append(" (\(formatYear(year)))")
        } else if let year, let validURL {
            append(" (")
            append(formatYear(year), link: validURL)
            append(")")
        } else if let validURL {
            append(" (")
            append("link", link: validURL)
            append(")")
        }
        if let page, !page.isEmpty { append(", \(page)") }
        return result
    }
}

/// Linked author names on one line (web WorkCitationSpan's
/// authors half): "A & B" / "A, B & C", each name a button to
/// its author page. Font and colour come from the caller, like
/// the web span inheriting its heading's type.
struct AuthorLinks: View {
    @EnvironmentObject var router: AppRouter
    let authors: [PopulatedRef]

    var body: some View {
        // One flowing Text like Citation: HStack buttons would
        // lay the names out as columns in narrow headers.
        Text(flowing)
            .foregroundStyle(DS.muted)
            .tint(DS.muted)
            .textSelection(.enabled)
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == "commonplacecite" else { return .systemAction }
                router.push(.author(id: url.lastPathComponent))
                return .handled
            })
    }

    private var flowing: AttributedString {
        var result = AttributedString()
        let named = authors.filter { $0.name?.isEmpty == false }
        for (index, author) in named.enumerated() {
            if index > 0 {
                result += AttributedString(index == named.count - 1 ? " & " : ", ")
            }
            var run = AttributedString(author.name ?? "")
            run.link = URL(string: "commonplacecite://author/\(author.id)")
            run.foregroundColor = DS.muted
            result += run
        }
        return result
    }
}

/// Standard entity-page title block (web entity-page-header-left,
/// plan §2.4/U9): title at 20, byline at 24, secondary line at
/// 16 — the web's three heading steps, all selectable.
struct EntityTitleBlock: View {
    let name: String
    var italicName: Bool = false
    var byline: String? = nil
    var secondary: String? = nil
    var splitPilePrefix: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if splitPilePrefix, let parts = Self.pileParts(name) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(parts.0.uppercased())
                        .font(DS.ui(DS.FontSize.sm, weight: .semibold))
                        .tracking(DS.FontSize.sm * 0.06)
                        .foregroundStyle(DS.faint)
                    Text(parts.1)
                        .font(DS.pageTitle())
                        .foregroundStyle(DS.ink)
                        .textSelection(.enabled)
                }
            } else {
                Text(name)
                    .font(DS.pageTitle())
                    .italic(italicName)
                    .foregroundStyle(DS.ink)
                    .textSelection(.enabled)
            }
            if let byline, !byline.isEmpty {
                Text(byline)
                    .font(DS.ui(DS.FontSize.byline))
                    .foregroundStyle(DS.ink.opacity(0.8))
                    .textSelection(.enabled)
            }
            if let secondary, !secondary.isEmpty {
                Text(secondary)
                    .font(DS.ui(DS.FontSize.xl))
                    .foregroundStyle(DS.ink.opacity(0.55))
                    .textSelection(.enabled)
            }
        }
    }

    static func pileParts(_ name: String) -> (String, String)? {
        let parts = pileNameParts(name)
        guard let pre = parts.pre, !pre.isEmpty, !parts.value.isEmpty else { return nil }
        return (pre.trimmingCharacters(in: .whitespaces), parts.value)
    }
}

/// The wrapping entity-page header (web entity-page-header, plan
/// §2.4/U9): the title column with the nick under it on the left,
/// the page's button toolbars (one or two rows) at the top-right;
/// when the two cannot sit side by side the toolbars wrap under
/// the title at full width, as the web does under 600px. Pages
/// with a plain name use the convenience initializer; the Work
/// page passes its citation-style title column instead.
struct EntityPageHeader<Title: View, Actions: View>: View {
    var nick: String? = nil
    @ViewBuilder var title: Title
    @ViewBuilder var actions: Actions
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    private var titleColumn: some View {
        VStack(alignment: .leading, spacing: 3) {
            title
            if let nick, !nick.isEmpty {
                CopyNickButton(nick: nick)
                    .padding(.top, DS.Space.sm)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var stacked: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            titleColumn
            actions
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    var body: some View {
        Group {
            // The web switches below 600px. Map that to compact
            // width explicitly: ViewThatFits alone can select the
            // side-by-side layout because flexible title text and
            // wrapping actions both claim to fit by compressing,
            // which then clips the title/actions on phones (#441).
            if horizontalSizeClass == .compact {
                stacked
            } else {
                ViewThatFits(in: .horizontal) {
                    // One vertical track: the title's first
                    // baseline and the first action row's label
                    // baseline (star included) share it, instead
                    // of top edges that put the button text below
                    // the title glyphs. Button boxes are already
                    // one fixed height (DS.Space.buttonHeight),
                    // and the nick pill under the title keeps its
                    // own fixed 26pt row.
                    HStack(alignment: .firstTextBaseline, spacing: DS.Space.lg) {
                        titleColumn
                        Spacer(minLength: DS.Space.lg)
                        actions
                    }
                    stacked
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, DS.Space.lg)
        .overlay(alignment: .bottom) {
            Rectangle().fill(DS.hairline).frame(height: 1)
        }
    }
}

extension EntityPageHeader where Title == EntityTitleBlock {
    init(name: String, italicName: Bool = false, byline: String? = nil,
         secondary: String? = nil, nick: String? = nil, splitPilePrefix: Bool = false,
         @ViewBuilder actions: () -> Actions) {
        self.init(nick: nick, title: {
            EntityTitleBlock(name: name, italicName: italicName, byline: byline,
                             secondary: secondary, splitPilePrefix: splitPilePrefix)
        }, actions: actions)
    }
}

/// Done/Cancel under an entity edit form (web TopLevelStandard
/// Button pair): Done saves the staged draft (Ctrl+A), Cancel
/// restores the saved values (Esc). The keys are bound by the
/// page's EntityKeyboardScope; these are the visible way out.
struct EntityEditActions: View {
    var onDone: () -> Void
    var onCancel: () -> Void

    var body: some View {
        HStack(spacing: DS.Space.sm) {
            DSButton(title: "Done", shortcut: "Ctrl+A", action: onDone)
            DSButton(title: "Cancel", shortcut: "Esc", action: onCancel)
            Spacer()
        }
    }
}

/// An idea's or pile's overview (web EntityOverview): a
/// DisclosureGroup open by default, rendered as markdown, and
/// nothing at all for a whitespace-only overview.
struct EntityOverviewView: View {
    let text: String?
    @State private var open = true

    var body: some View {
        if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            DisclosureGroup(isExpanded: $open) {
                NoteText(text: text, size: DS.FontSize.lg)
                    .padding(.top, DS.Space.xs)
            } label: {
                DSLabel(text: "Overview", variant: .topLevel)
            }
        }
    }
}

/// "A & B" / "A, B & C", like the web's author lists.
func joinAuthorNames(_ authors: [PopulatedRef]?) -> String {
    let names = (authors ?? []).compactMap { $0.name }.filter { !$0.isEmpty }
    if names.count <= 1 { return names.first ?? "" }
    if names.count == 2 { return names[0] + " & " + names[1] }
    return names.dropLast().joined(separator: ", ") + " & " + names[names.count - 1]
}

/// The web's entity-page shortcut set (issue #406), shared by Work,
/// Author, Idea and Pile detail pages, registered with the U4
/// keyboard router: entityEdit while editing, entityPage while
/// reading, so the two modes' keys cannot collide. Pages pass only
/// the actions they have; the rest stay unbound.
struct EntityKeyboardScope: View {
    let editing: Bool
    var onEdit: () -> Void
    var onSave: () -> Void
    var onExitEdit: () -> Void
    var onToggleStar: () -> Void
    var onDelete: () -> Void
    var onNewNote: (() -> Void)? = nil
    var onEditPiles: (() -> Void)? = nil
    var onJumpPile: (() -> Void)? = nil
    var onEditIdeas: (() -> Void)? = nil
    var onViewNotes: (() -> Void)? = nil
    var onNarrow: (() -> Void)? = nil
    var onRead: (() -> Void)? = nil
    var onImport: (() -> Void)? = nil
    var onUploadImages: (() -> Void)? = nil
    var onImportDone: (() -> Void)? = nil
    var onBack: (() -> Void)? = nil

    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .keyboardShortcuts(editing ? .entityEdit : .entityPage, actions: actions)
    }

    private var actions: [String: () -> Void] {
        if editing {
            var editActions: [String: () -> Void] = [
                ShortcutID.entitySave: onSave,
                ShortcutID.entityExitEdit: onExitEdit,
            ]
            if let onImportDone { editActions[ShortcutID.entityImportDone] = onImportDone }
            return editActions
        }
        var actions: [String: () -> Void] = [
            ShortcutID.entityEdit: onEdit,
            ShortcutID.entityStar: onToggleStar,
            ShortcutID.entityDelete: onDelete,
        ]
        if let onNewNote { actions[ShortcutID.entityNewNote] = onNewNote }
        if let onEditPiles { actions[ShortcutID.entityEditPiles] = onEditPiles }
        if let onJumpPile { actions[ShortcutID.entityJumpPile] = onJumpPile }
        if let onEditIdeas { actions[ShortcutID.entityEditIdeas] = onEditIdeas }
        if let onViewNotes { actions[ShortcutID.entityViewNotes] = onViewNotes }
        if let onNarrow { actions[ShortcutID.entityNarrow] = onNarrow }
        if let onRead { actions[ShortcutID.entityRead] = onRead }
        if let onImport { actions[ShortcutID.entityImport] = onImport }
        if let onUploadImages { actions[ShortcutID.entityUploadImages] = onUploadImages }
        if let onBack { actions[ShortcutID.entityBack] = onBack }
        return actions
    }
}

/// One work in a list, the web's ResultWork in app form: book icon,
/// "Names, *Title* (Original) Year", the work's own star at the right.
struct WorkListRow: View {
    @EnvironmentObject var state: AppState
    let work: Work
    /// Set only on an author page (web ResultWork authorBirthYear):
    /// the author's age at the work year rides beside the year.
    var authorBirthYear: Int? = nil
    var authorDeathYear: Int? = nil

    private var metaPiles: [PopulatedRef] {
        (work.piles ?? [])
            .filter { p in ["Location:", "Status:", "Piece:", "Reading:"].contains { (p.name ?? "").contains($0) } }
            .sorted { ($0.name ?? "") < ($1.name ?? "") }
    }

    /// Author, title, original title, and year as one text run,
    /// matching the web's single inline citation div. Separate
    /// `Text` views in an HStack each wrap inside their own
    /// slice, which makes the row ragged (#439).
    private var citation: Text {
        var text = Text("")
        let names = joinAuthorNames(work.authors)
        if !names.isEmpty {
            text = text + Text(names + ", ").font(DS.reading(DS.FontSize.lg))
        }
        text = text + Text(work.name ?? "(unnamed)")
            .font(DS.reading(DS.FontSize.lg))
            .italic()
        if let original = work.original_name, !original.isEmpty {
            text = text + Text(" (\(original))")
                .font(DS.reading(DS.FontSize.lg))
                .foregroundColor(DS.muted)
        }
        if let year = work.year {
            text = text + Text(" \(formatYear(year))")
                .font(DS.reading(DS.FontSize.lg))
                .foregroundColor(DS.muted)
        }
        if let age = ageAtYear(birthYear: authorBirthYear, year: work.year,
                               deathYear: authorDeathYear) {
            text = text + Text(" · age \(age)")
                .font(DS.reading(DS.FontSize.lg))
                .foregroundColor(DS.muted)
        }
        return text
    }

    var body: some View {
        let isStarred = state.pins.contains { $0.type == "work" && $0.id == (work._id ?? "") }
        VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 8) {
            Image(systemName: "book").font(DS.ui(12)).foregroundStyle(DS.faint)
            citation
                .foregroundStyle(DS.ink)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            StarButton(starred: isStarred, variant: .compact, showLabel: false) {
                if isStarred { state.queueUnpin(type: "work", id: work._id ?? "") }
                else { state.queuePin(type: "work", id: work._id ?? "", label: work.name, href: "/work/\(work._id ?? "")") }
            }
        }
        // Web ResultWork meta line: note count, filtered piles,
        // and ideas in one full-width wrapping flow. Nesting the
        // flow beside the count starved it of row width and
        // stacked tags one per line (#440).
        if work.note_count != nil || !metaPiles.isEmpty || !(work.ideas ?? []).isEmpty {
            FlowLayout(spacing: 4) {
                if let n = work.note_count {
                    Text("\(n) \(n == 1 ? "note" : "notes")")
                        .font(DS.ui(12))
                        .foregroundStyle(DS.muted)
                        .padding(.trailing, 2)
                }
                ForEach(metaPiles, id: \.id) { p in Tag(kind: .pile, name: p.name ?? "") }
                ForEach(work.ideas ?? [], id: \.id) { i in
                    Tag(kind: .idea, name: i.name ?? "")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 20)
        }
        }
        .wornBackground(openCount: work.openCount)
    }
}

/// Quiet full-page loading state, so detail pages don't flash an
/// empty white list before their content lands.
struct LoadingBlock: View {
    var body: some View {
        VStack(spacing: 10) {
            ProgressView()
            Text("Loading…").font(DS.ui(12)).foregroundStyle(DS.muted)
        }
        .frame(maxWidth: .infinity, minHeight: 220)
        .listRowSeparator(.hidden)
    }
}

/// "Piece: X" splits only when the prefix is one short word
/// (web PileName/splitPileName: prefix at most 20 chars, no space).
func pileNameParts(_ name: String) -> (pre: String?, value: String) {
    guard let colon = name.firstIndex(of: ":") else { return (nil, name) }
    let pre = String(name[..<colon])
    guard pre.count <= 20, !pre.contains(" ") else { return (nil, name) }
    let value = String(name[name.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
    return (pre, value)
}

/// The one tag (plan §2.2): square, kind-coloured — idea
/// accent/accentSoft, pile purple/pileSoft with the PileName prefix
/// split (10/600/0.06em at 0.7 opacity), person muted on a
/// transparent ground with a hairline border. `slim` is the compact
/// 18pt/11px variant. With an action the tag is a real Button
/// (hand cursor, hover border in the kind colour); without one it
/// is an inert view — never a hand cursor on an inert tag.
struct Tag: View {
    enum Kind { case idea, pile, person }
    let kind: Kind
    let name: String
    var slim: Bool = false
    var action: (() -> Void)? = nil
    /// Keyboard gate: web makes a card's pile/idea/person links
    /// Tabbable only while that note is selected.
    var tabbable: Bool = true
    @State private var hovering = false

    private var foreground: Color {
        switch kind {
        case .idea: return DS.accent
        case .pile: return DS.pile
        case .person: return DS.muted
        }
    }
    private var tint: Color {
        switch kind {
        case .idea: return DS.accentSoft
        case .pile: return DS.pileSoft
        case .person: return .clear
        }
    }
    private var border: Color {
        if action != nil && hovering { return foreground }
        return kind == .person ? DS.hairline : .clear
    }

    var body: some View {
        if let action {
            Button(action: action) { content }
                .buttonStyle(.plain)
                .dsTabbable(tabbable)
                .onHover { hovering = $0 }
                .dsHandCursor()
        } else {
            content
        }
    }

    private var content: some View {
        HStack(spacing: 6) {
            if kind == .pile, let pre = pileNameParts(name).pre {
                Text(pre.uppercased())
                    .font(DS.ui(DS.FontSize.micro, weight: .semibold))
                    .tracking(DS.FontSize.micro * 0.06)
                    .foregroundStyle(foreground.opacity(0.7))
            }
            Text(kind == .pile ? pileNameParts(name).value : name)
                .font(DS.ui(slim ? DS.FontSize.xs : DS.FontSize.sm))
                .foregroundStyle(foreground)
                .lineLimit(1)
        }
        .padding(.horizontal, DS.Space.tagPadH)
        .frame(height: slim ? 18 : DS.Space.tagHeight)
        .background(tint)
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.tag).stroke(border, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.tag))
    }
}

/// One linked note (web `.link.label` in Note.tsx): the nick
/// alone in mono, muted, underline on hover — no chip, no
/// preview row. In link-editing modes it carries a × that
/// removes the link (web `.pill-remove.link-remove`).
/// Height matches the tag row (19) so mixes of tags and nicks
/// share one centre line.
struct LinkedNick: View {
    let nick: String
    var action: (() -> Void)? = nil
    var onRemove: (() -> Void)? = nil
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 2) {
            Button {
                action?()
            } label: {
                Text(nick)
                    .font(DS.mono(DS.FontSize.xs))
                    .foregroundStyle(DS.muted)
                    .underline(hovering)
                    .lineLimit(1)
            }
            .buttonStyle(.plain)
            .disabled(action == nil)
            .dsHandCursor(enabled: action != nil)
            .help("Open linked note \(nick)")
            .accessibilityLabel("Open linked note \(nick)")
            if let onRemove {
                Button(action: onRemove) {
                    Text("×")
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.muted)
                }
                .buttonStyle(.plain)
                .dsHandCursor()
                .help("Remove link")
                .accessibilityLabel("Remove link to \(nick)")
            }
        }
        .frame(height: DS.Space.tagHeight)
        .onHover { hovering = $0 }
    }
}

/// All idea/pile tags for a note on one clipped line (web clips the
/// row instead of counting "+N").
/// Whether a note links into an attached PDF, on the Work page
/// (#479/#480, web PdfNoteChip): a page chip opening the reader
/// at the first anchor, or a faint dashed "not in PDF" so the
/// absence is explicit. Nothing when the work has no PDF.
struct PdfNoteChip: View {
    @EnvironmentObject var state: AppState
    var anchors: [PdfNoteAnchor] = []
    var hasPdf: Bool = false
    var onOpen: ((PdfNoteAnchor) -> Void)? = nil
    @State private var defaultTarget: OpenPdfTarget?

    var body: some View {
        chip
            .sheet(item: $defaultTarget) { target in
                PdfReaderView(
                    pdfId: target.pdfId, page: target.page,
                    highlightId: target.highlightId)
                    .environmentObject(state)
                    #if os(macOS)
                    .frame(minWidth: 640, minHeight: 720)
                    #endif
            }
    }

    @ViewBuilder
    private var chip: some View {
        if let first = anchors.first {
            Button { open(first) } label: {
                Text(pdfChipLabel(anchors))
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.ink)
                    .tabularDigits()
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .overlay(
                        RoundedRectangle(cornerRadius: 4)
                            .stroke(DS.hairline, lineWidth: 1))
            }
            .buttonStyle(.borderless)
            .dsHandCursor()
            .help("Open in PDF at this highlight")
            .accessibilityLabel(pdfChipLabel(anchors))
        } else if hasPdf {
            Text("not in PDF")
                .font(DS.ui(DS.FontSize.sm))
                .foregroundStyle(DS.muted)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .overlay(
                    RoundedRectangle(cornerRadius: 4)
                        .stroke(DS.hairline, style: StrokeStyle(lineWidth: 1, dash: [3])))
                .help("This note is not anchored in the attached PDF")
        }
    }

    private func open(_ anchor: PdfNoteAnchor) {
        if let onOpen {
            onOpen(anchor)
        } else {
            defaultTarget = OpenPdfTarget(
                pdfId: anchor.pdfId, page: anchor.page,
                highlightId: anchor.anchorId)
        }
    }
}

struct NoteTagRow: View {
    let note: Note
    var slim: Bool = false
    /// Work page PDF linkage (#479/#480): chip first, as web NoteTags.
    var pdfAnchors: [PdfNoteAnchor] = []
    var hasPdf: Bool = false
    var onOpenPdf: ((PdfNoteAnchor) -> Void)? = nil

    var body: some View {
        // Web NoteTags order: PDF chip, piles, then ideas.
        HStack(spacing: DS.Space.tagGap) {
            PdfNoteChip(
                anchors: note.resolvedPdfAnchors(explicit: pdfAnchors),
                hasPdf: hasPdf, onOpen: onOpenPdf)
            ForEach(note.piles ?? [], id: \.id) { pile in
                Tag(kind: .pile, name: pile.name ?? "", slim: slim)
            }
            ForEach(note.ideas ?? [], id: \.id) { idea in
                Tag(kind: .idea, name: idea.name ?? "", slim: slim)
            }
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .clipped()
    }
}

/// One row of a browse list (web AuthorList/IdeaList/PileList
/// result-box, plan U9): kind icon, name (piles through the
/// PileName prefix split), a compact icon-only StarButton at the
/// right, and quiet icon counts underneath. The star reads the
/// shared pin state like WorkListRow; everything else is props.
struct EntityBrowseRow: View {
    @EnvironmentObject var state: AppState
    let icon: String
    let name: String
    var splitPilePrefix: Bool = false
    var secondaryText: String? = nil
    var noteCount: Int? = nil
    var workCount: Int? = nil
    let pinType: String
    let pinId: String
    let pinHref: String

    private var starred: Bool {
        state.pins.contains { $0.type == pinType && $0.id == pinId }
    }

    /// Prefix and name as one text value, not sibling views in
    /// an HStack. That gives the row a single line-limit and
    /// truncation decision, so long pile names tail-truncate
    /// instead of wrapping (#442).
    private var browseName: Text {
        if splitPilePrefix, let parts = EntityTitleBlock.pileParts(name) {
            return Text(parts.0.uppercased())
                .font(DS.ui(DS.FontSize.micro, weight: .semibold))
                .tracking(DS.FontSize.micro * 0.06)
                .foregroundColor(DS.faint)
                + Text(" ").font(DS.ui(DS.FontSize.lg))
                + Text(parts.1).font(DS.ui(DS.FontSize.lg))
        }
        return Text(name).font(DS.ui(DS.FontSize.lg))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: DS.Space.md) {
                Image(systemName: icon).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.faint)
                browseName
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                StarButton(starred: starred, variant: .compact, showLabel: false) {
                    if starred { state.queueUnpin(type: pinType, id: pinId) }
                    else { state.queuePin(type: pinType, id: pinId, label: name, href: pinHref) }
                }
            }
            if let secondaryText {
                Text(secondaryText)
                    .font(DS.ui(DS.FontSize.xs))
                    .foregroundStyle(DS.muted)
                    .lineLimit(1)
                    .padding(.leading, DS.Space.xl)
            }
            if noteCount != nil || workCount != nil {
                HStack(spacing: DS.Space.md) {
                    if let noteCount {
                        Label("\(noteCount)", systemImage: "note.text")
                    }
                    if let workCount {
                        Label("\(workCount)", systemImage: "book")
                    }
                }
                .font(DS.ui(DS.FontSize.xs))
                .foregroundStyle(DS.muted)
                .padding(.leading, DS.Space.xl)
            }
        }
        .textSelection(.enabled)
    }
}

/// The web browse lists' empty line ("No works found." &c.).
struct BrowseEmptyRow: View {
    let text: String
    var body: some View {
        Text(text)
            .font(DS.ui(DS.FontSize.md)).italic().foregroundStyle(DS.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)
    }
}

/// Dumb props-driven browse lists (web WorkList/AuthorList/
/// IdeaList/PileList, plan U9): items in, rows out — no fetching
/// or searching inside. `nil` items render nothing (the web's
/// not-yet-loaded null); an empty array renders "No X found.".
/// The recent/search screens own loading and hand rows here.
struct WorkBrowseList: View {
    let works: [Work]?
    var limit: Int? = nil
    var hideWhenEmpty: Bool = false
    var onOpen: (String) -> Void

    var body: some View {
        LazyVStack(spacing: 0) {
            if let works {
                if works.isEmpty {
                    if !hideWhenEmpty { BrowseEmptyRow(text: "No works found.") }
                } else {
                    ForEach((limit.map { Array(works.prefix($0)) } ?? works), id: \.browseId) { w in
                        HairlineRow {
                            if let id = w._id { onOpen(id) }
                        } content: { WorkListRow(work: w) }
                    }
                }
            }
        }
    }
}

struct AuthorBrowseList: View {
    let authors: [Author]?
    var limit: Int? = nil
    var onOpen: (String) -> Void

    var body: some View {
        LazyVStack(spacing: 0) {
            if let authors {
                if authors.isEmpty {
                    BrowseEmptyRow(text: "No authors found.")
                } else {
                    ForEach((limit.map { Array(authors.prefix($0)) } ?? authors), id: \.browseId) { a in
                        HairlineRow {
                            if let id = a._id { onOpen(id) }
                        } content: {
                            EntityBrowseRow(
                                icon: "person.2", name: a.name ?? "(unnamed)",
                                secondaryText: (a.synonyms?.isEmpty == false)
                                    ? "Also: \((a.synonyms ?? []).joined(separator: "; "))" : nil,
                                noteCount: a.note_count, workCount: a.work_count,
                                pinType: "auth", pinId: a._id ?? "", pinHref: "/auth/\(a._id ?? "")")
                        }
                    }
                }
            }
        }
    }
}

struct IdeaBrowseList: View {
    let ideas: [Idea]?
    var limit: Int? = nil
    var onOpen: (String) -> Void

    var body: some View {
        LazyVStack(spacing: 0) {
            if let ideas {
                if ideas.isEmpty {
                    BrowseEmptyRow(text: "No ideas found.")
                } else {
                    ForEach((limit.map { Array(ideas.prefix($0)) } ?? ideas), id: \.browseId) { i in
                        HairlineRow {
                            if let id = i._id { onOpen(id) }
                        } content: {
                            EntityBrowseRow(
                                icon: "lightbulb", name: i.name ?? "(unnamed)",
                                noteCount: i.note_count,
                                pinType: "idea", pinId: i._id ?? "", pinHref: "/idea/\(i._id ?? "")")
                        }
                    }
                }
            }
        }
    }
}

struct PileBrowseList: View {
    let piles: [Pile]?
    var limit: Int? = nil
    var onOpen: (String) -> Void

    var body: some View {
        LazyVStack(spacing: 0) {
            if let piles {
                if piles.isEmpty {
                    BrowseEmptyRow(text: "No piles found.")
                } else {
                    ForEach((limit.map { Array(piles.prefix($0)) } ?? piles), id: \.browseId) { p in
                        HairlineRow {
                            if let id = p._id { onOpen(id) }
                        } content: {
                            EntityBrowseRow(
                                icon: "tray.full", name: p.name ?? "(unnamed)",
                                splitPilePrefix: true,
                                noteCount: p.note_count, workCount: p.work_count,
                                pinType: "pile", pinId: p._id ?? "", pinHref: "/pile/\(p._id ?? "")")
                        }
                    }
                }
            }
        }
    }
}

extension Work {
    var browseId: String { _id ?? "w|" + (name ?? "") }
}
extension Author {
    var browseId: String { _id ?? "a|" + (name ?? "") }
}
extension Idea {
    var browseId: String { _id ?? "i|" + (name ?? "") }
}
extension Pile {
    var browseId: String { _id ?? "p|" + (name ?? "") }
}

extension Note {
    /// Authors for display: the note's own, else its work's (web
    /// authorsWithWorkFallback). This is the one shared fallback;
    /// title/text words are per-presentation in Kit
    /// (`slimTitleChunk`, `tileTitle`, `NoteResultText`) — the old
    /// title→text→take→URL display cascade is deleted (plan §2.4).
    var displayAuthors: [PopulatedRef] {
        if let authors, !authors.isEmpty { return authors }
        return work?.authors ?? []
    }
}

/// Parsed flow paragraphs by content key, so scrolling and view-mode
/// switches never re-parse markdown for the same note text.
final class FlowTextCache {
    static let shared: NSCache<NSString, AnyObject> = {
        let cache = NSCache<NSString, AnyObject>()
        cache.countLimit = 400
        return cache
    }()
}

final class FlowTextBox {
    let value: AttributedString
    init(_ value: AttributedString) { self.value = value }
}

/// Slim clamp fade (web mask-image over the last two clamped
/// lines): applied only to the sans 3-line flow. When enabled,
/// measures the content so short text keeps no gradient: the
/// mask starts two line heights above the bottom edge.
private struct FlowFade: ViewModifier {
    let enabled: Bool
    let lineHeight: CGFloat

    func body(content: Content) -> some View {
        if enabled {
            content.mask(fadeMask)
        } else {
            content
        }
    }

    private var fadeMask: some View {
        GeometryReader { geo in
            let total = geo.size.height
            let fade = lineHeight * 2
            if total > fade {
                LinearGradient(
                    stops: [
                        .init(color: .black, location: 0),
                        .init(color: .black, location: (total - fade) / total),
                        .init(color: .clear, location: 1),
                    ],
                    startPoint: .top, endPoint: .bottom)
            } else {
                Color.black
            }
        }
    }
}

/// The web's flowing note paragraph at one size: authors, work in
/// italics, bold title, then the text — all the same serif size, so
/// rows never mix 12pt labels with 15pt titles. Flow text is plain
/// (web slim rows render raw text): user strings are concatenated
/// as literal `Text`, never interpolated into a markdown string
/// (plan §2.4/U6). `hideCitation` drops the authors/work lead-in,
/// as on a work's own page.
struct NoteFlowText: View {
    let note: Note
    var size: CGFloat = DS.FontSize.noteText
    var lines: Int? = nil
    var hideCitation: Bool = false
    /// Compact rows (slim/flow) are UI sans on web, not the
    /// reading serif full cards use; the work segment stays
    /// italic either way.
    var sans: Bool = false

    var body: some View {
        flow
            .font(sans ? DS.ui(size) : DS.reading(size))
            .foregroundStyle(DS.ink)
            .dsLineHeight(DS.LineHeight.noteText, fontSize: size)
            .textSelection(.enabled)
            .lineLimit(lines)
            .modifier(FlowFade(enabled: sans && lines == 3, lineHeight: size * DS.LineHeight.noteText))
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var flow: Text {
        var result = Text("")
        if !hideCitation {
            let names = joinAuthorNames(note.displayAuthors)
            let workName = note.work?.name.flatMap { $0.isEmpty ? nil : $0 }
            if !names.isEmpty { result = result + Text(names) }
            if let workName {
                if !names.isEmpty { result = result + Text(", ") }
                result = result + Text(workName).italic()
            }
            if !names.isEmpty || workName != nil { result = result + Text(": ") }
        }
        // Web slim words: bold "Title. " or "no title. ", the
        // "[N images] " marker inline, then the raw text — no
        // take/URL cascade (Kit slimTitleChunk/imageCountLabel).
        result = result + Text(note.slimTitleChunk).bold()
        result = result + Text(imageCountLabel(note.images?.count))
        return result + Text(note.text ?? "")
    }
}

/// One note image rendered from API data on both platforms.
/// The bitmap is decoded once per data value, not on every
/// parent re-render (hover/focus churn in lists re-evaluates
/// bodies constantly, and full-size decodes were repeated there).
struct NoteImageView: View {
    let data: Data?
    var contentMode: ContentMode = .fill

    #if os(macOS)
    @State private var decoded: NSImage?
    #else
    @State private var decoded: UIImage?
    #endif

    var body: some View {
        Group {
            #if os(macOS)
            if let decoded {
                Image(nsImage: decoded).resizable().aspectRatio(contentMode: contentMode)
            } else {
                placeholder
            }
            #else
            if let decoded {
                Image(uiImage: decoded).resizable().aspectRatio(contentMode: contentMode)
            } else {
                placeholder
            }
            #endif
        }
        .onChange(of: data, initial: true) { _, newData in
            #if os(macOS)
            decoded = newData.flatMap { NSImage(data: $0) }
            #else
            decoded = newData.flatMap { UIImage(data: $0) }
            #endif
        }
    }

    private var placeholder: some View {
        Rectangle().fill(DS.hover)
            .overlay(Image(systemName: "photo").foregroundStyle(DS.faint))
    }
}

/// Decode image data down to a thumbnail-sized bitmap so list/grid
/// scrolling never decodes full-resolution photos.
func downsampledImageData(_ data: Data, maxPixelSize: Int) -> Data? {
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
    ]
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { return nil }
    #if os(macOS)
    let rep = NSBitmapImageRep(cgImage: cg)
    return rep.representation(using: .png, properties: [:])
    #else
    return UIImage(cgImage: cg).pngData()
    #endif
}

/// Downsampled thumbnails by note+index, so switching view modes or
/// scrolling rows back on screen never refetches or re-decodes.
final class ThumbCache {
    static let shared: NSCache<NSString, NSData> = {
        let cache = NSCache<NSString, NSData>()
        cache.countLimit = 300
        return cache
    }()
}

extension ThumbCache {
    static func get(_ key: String) -> Data? {
        shared.object(forKey: key as NSString) as Data?
    }
    static func set(_ key: String, _ data: Data) {
        shared.setObject(data as NSData, forKey: key as NSString)
    }
}

/// Prefetch a note's thumbnails into the cache without showing
/// them (web NoteList's IntersectionObserver image prefetch):
/// rows call this on appear so tiles/cards never pop in blank.
/// Keys are server **filenames** (U14), so deleting one image
/// never re-keys the survivors onto wrong thumbnails.
func prefetchNoteImages(state: AppState, note: Note) {
    guard let noteId = note._id, let images = note.images, !images.isEmpty else { return }
    for (offset, filename) in images.enumerated() {
        let index = offset + 1
        let key = noteImageCacheKey(filename: filename, noteId: noteId, index: index)
        if ThumbCache.get(key) != nil { continue }
        Task {
            guard let raw = try? await state.client.noteImageData(noteId: noteId, index: index)
            else { return }
            ThumbCache.set(key, downsampledImageData(raw, maxPixelSize: 512) ?? raw)
        }
    }
}

/// Thumbnail that fetches one of a note's images (1-based, API order).
struct NoteImageThumb: View {
    @EnvironmentObject var state: AppState
    let noteId: String
    let index: Int
    /// Server filename for the cache key when the payload has it
    /// (`Note.images[index - 1]`); nil falls back to note+index.
    var filename: String? = nil
    /// The full card's image row is contain (web 80×120 frame);
    /// tiles fill their frames.
    var contentMode: ContentMode = .fill

    @State private var data: Data?

    private var cacheKey: String {
        noteImageCacheKey(filename: filename, noteId: noteId, index: index)
    }

    var body: some View {
        NoteImageView(data: data, contentMode: contentMode)
            .task(id: cacheKey) {
                if let cached = ThumbCache.get(cacheKey) {
                    data = cached
                    return
                }
                guard let raw = try? await state.client.noteImageData(noteId: noteId, index: index)
                else { return }
                let thumb = downsampledImageData(raw, maxPixelSize: 512) ?? raw
                ThumbCache.set(cacheKey, thumb)
                data = thumb
            }
    }
}

/// Kind + subject line for time displays: the Reading/Writing kind is
/// a small-caps sans label (never serif); what is being read/written —
/// the subject — is serif.
struct KindSubjectLine: View {
    let kind: String
    let subject: String

    var body: some View {
        HStack(spacing: 6) {
            Text(kind.uppercased())
                .font(DS.ui(10, weight: .semibold))
                .tracking(0.8)
                .foregroundStyle(DS.muted)
            Text(subject)
                .font(DS.reading(DS.FontSize.md))
                .foregroundStyle(DS.ink)
                .lineLimit(1)
        }
    }
}

/// Compact in-app timer surface (compact widths, where there is
/// no sidebar): elapsed + subject + Stop while a timer runs.
/// Tapping the subject opens Time; stopping uses the one
/// validated AppState path. Labels come from the Kit subject
/// service — never the raw key.
struct CompactTimerStrip: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter

    var body: some View {
        if let at = state.timerStartedAt, let key = state.timerSubjectKey {
            HStack(spacing: DS.Space.sm) {
                Button { router.navigate(to: .time(subject: nil)) } label: {
                    HStack(spacing: DS.Space.sm) {
                        Image(systemName: "timer").font(DS.ui(12)).foregroundStyle(DS.accent)
                        TimelineView(.periodic(from: Date(), by: 1)) { ctx in
                            Text(formatElapsed(ctx.date.timeIntervalSince(at) * 1000))
                                .font(DS.ui(DS.FontSize.md, weight: .semibold))
                                .tabularDigits()
                        }
                        KindSubjectLine(
                            kind: state.timerKind,
                            subject: state.timerSubjectLabel
                                ?? timeSubjectLabel(key: key, pinLabel: state.timerSubjectLabel))
                    }
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
                .help("Started \(at.formatted(date: .omitted, time: .shortened)) by \(clientAppLabel(state.timerStartedBy)) — open the Time section")
                Spacer()
                DSButton(title: "Stop") { Task { await state.stopAndLogTimer() } }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)
            .background(DS.hover)
            .overlay(Rectangle().fill(DS.hairline).frame(height: 1), alignment: .bottom)
        }
    }
}

/// Reading/Writing as the native segmented control, shared by the
/// timer start row, the manual log form and the entry editor.
struct KindPicker: View {
    @Binding var kind: String

    var body: some View {
        Picker("Kind", selection: $kind) {
            Text("Reading").tag("reading")
            Text("Writing").tag("writing")
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
    }
}

/// Minutes entry: the text field plus a native Stepper, so logging
/// time is typeable and steppable (1…1440, web `min=1 max=1440`).
/// The stepper reads 0 for an empty field — never a surprise 60 —
/// and typed text clamps to digits ≤1440.
struct MinutesField: View {
    @Binding var minutes: String
    /// Parent-driven focus + Tab reporting for FormFocus chains
    /// (same contract as TypeaheadField; defaults keep standalone
    /// use unchanged).
    var focusSignal: Binding<Int>? = nil
    var onTab: ((Bool) -> Void)? = nil

    @FocusState private var textFocused: Bool

    var body: some View {
        HStack(spacing: 8) {
            TextField("Minutes", text: $minutes)
                .focused($textFocused)
                .accessibilityIdentifier(A11yID.timeMinutesField)
                // Digits are not the only keys here: without the
                // shield a plain letter fires global shortcuts
                // before the digit clamp can drop it (#453).
                .keyboardTextInput(textFocused)
                .onChange(of: focusSignal?.wrappedValue) { _, newValue in
                    if let newValue, newValue > 0 { textFocused = true }
                }
                .onKeyPress(phases: .down) { press in
                    if press.key == .tab, let onTab {
                        onTab(press.modifiers.contains(.shift))
                        return .handled
                    }
                    return .ignored
                }
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
                .onChange(of: minutes) { _, newValue in
                    let digits = newValue.filter(\.isNumber)
                    let clamped = Int(digits).map { String(min($0, 1440)) } ?? digits
                    if clamped != newValue { minutes = clamped }
                }
            Stepper("", value: Binding(
                get: { min(max(Int(minutes) ?? 0, 0), 1440) },
                set: { minutes = String(min(max($0, 0), 1440)) }
            ), in: 0...1440)
            .labelsHidden()
        }
    }
}

/// Unified view selector, web ViewSelector parity: one joined icon
/// group (Full · Slim · Grid · Tile, in web order), icon-only with
/// help tooltips and the web's Ctrl+Shift+1…4 shortcuts. Shared by
/// every note list so the control looks and behaves the same
/// everywhere; `mode` keeps the persisted string values
/// ("full"/"slim"/"grid"/"tile").
struct UnifiedViewSelector: View {
    @Binding var mode: String

    private let views: [(mode: String, icon: String, label: String, key: Character)] = [
        ("full", "list.bullet.rectangle.portrait", "Full view", "1"),
        ("slim", "list.bullet", "Slim view", "2"),
        ("grid", "square.grid.2x2", "Grid view", "3"),
        ("tile", "square.grid.3x3", "Tile view", "4"),
    ]

    var body: some View {
        Picker("View", selection: $mode) {
            ForEach(views, id: \.mode) { v in
                Image(systemName: v.icon)
                    .tag(v.mode)
                    .help("\(v.label) (Ctrl+Shift+\(v.key))")
                    .accessibilityLabel(v.label)
                    .accessibilityIdentifier(A11yID.viewMode(v.mode))
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
        .accessibilityIdentifier(A11yID.viewModePicker)
    }
}

/// Left-to-right wrapping row (tags, chips): each subview takes its
/// natural width and wraps to the next line when the row fills.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    /// Rows of (subview, measured size) wrapped at `maxWidth`.
    /// Items are vertically centred in their row (web flex
    /// `align-items: center`), so mixed-height rows (a 36pt field
    /// beside 28pt buttons) share one centre line instead of
    /// stair-stepping from the top.
    private func rows(maxWidth: CGFloat, subviews: Subviews) -> [[(LayoutSubview, CGSize)]] {
        var all: [[(LayoutSubview, CGSize)]] = []
        var row: [(LayoutSubview, CGSize)] = []
        var x: CGFloat = 0
        for sub in subviews {
            let size = sub.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth {
                all.append(row)
                row = []
                x = 0
            }
            row.append((sub, size))
            x += size.width + spacing
        }
        if !row.isEmpty { all.append(row) }
        return all
    }

    private func rowHeight(_ row: [(LayoutSubview, CGSize)]) -> CGFloat {
        row.map(\.1.height).max() ?? 0
    }

    private func rowWidth(_ row: [(LayoutSubview, CGSize)]) -> CGFloat {
        row.map(\.1.width).reduce(0, +) + spacing * CGFloat(max(0, row.count - 1))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        let rows = rows(maxWidth: maxWidth, subviews: subviews)
        let height = rows.map(rowHeight).reduce(0, +)
            + spacing * CGFloat(max(0, rows.count - 1))
        let width = maxWidth == .infinity
            ? (rows.map(rowWidth).max() ?? 0)
            : maxWidth
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let rows = rows(maxWidth: bounds.width, subviews: subviews)
        var y = bounds.minY
        for row in rows {
            let height = rowHeight(row)
            // A priority subview flex-fills the row's leftover
            // width (web `flex: 1 1 200px` subject picker).
            let flexIndex = row.firstIndex { $0.0.priority > 0 }
            let leftover = max(0, bounds.width - rowWidth(row))
            var x = bounds.minX
            for (index, pair) in row.enumerated() {
                let (sub, size) = pair
                let placed = index == flexIndex
                    ? CGSize(width: size.width + leftover, height: size.height)
                    : size
                sub.place(
                    at: CGPoint(x: x, y: y + (height - placed.height) / 2),
                    proposal: ProposedViewSize(placed))
                x += placed.width + spacing
            }
            y += height + spacing
        }
    }
}

// MARK: - Autocomplete core (plan §2.4, U3)
//
// One engine (AutocompleteEngine) + one floating panel
// (AutocompletePanel) behind TypeaheadField, PillEditor and the
// QuickBar suggestions. Four explicit profiles carry the web's
// per-surface thresholds (PillInput 180ms, legacy Autocomplete
// ≥3/300ms, Time manual ≥2/250ms, list search ≥2/300ms). Frozen
// keyboard model: arrows + Return — the web legacy Tab-into-options
// ring is a documented native deviation; do not rebuild it (Tab
// keeps its form-chain meaning via onTab).

/// One selectable thing, by name — never by raw ID in the UI.
struct PickOption: Identifiable, Equatable {
    var id: String
    var name: String
    /// Secondary label, e.g. an author's years (web `yearsLabel`).
    var subtitle: String? = nil
    /// Small badge after the name, e.g. "AI" (web ExtraSuggestion.tag).
    var tag: String? = nil
    /// Alternate labels that count as this same option for exact
    /// create suppression (author synonyms).
    var aliases: [String] = []

    func isExactMatch(for text: String, caseSensitive: Bool = false) -> Bool {
        let wanted = normalizeAuthorName(text)
        if !wanted.isEmpty,
           aliases.contains(where: { normalizeAuthorName($0) == wanted }) {
            return true
        }
        return caseSensitive ? name == text : name.lowercased() == text.lowercased()
    }
}

/// Author suggestion row: canonical name, years, and an "also: X"
/// hint only when the query matched a synonym rather than the name.
func authorPickOption(_ author: Author, query: String) -> PickOption? {
    guard let id = author._id else { return nil }
    let subtitleParts = [
        yearsLabel(author),
        matchedAuthorSynonym(author, query: query).map { "also: \($0)" },
    ].compactMap { $0 }
    return PickOption(
        id: id,
        name: author.name ?? "",
        subtitle: subtitleParts.isEmpty ? nil : subtitleParts.joined(separator: " · "),
        aliases: author.synonyms ?? [])
}

enum AutocompleteProfile {
    case pill       // pill editors: ≥1 char, 180ms (web PillInput)
    case legacy     // note work, QuickBar entity mode: ≥3, 300ms (web Autocomplete)
    case timeManual // time manual/entry pickers: ≥2, 250ms
    case listSearch // search-as-you-type lists: ≥2, 300ms

    var minCharacters: Int {
        switch self {
        case .pill: return 1
        case .legacy: return 3
        case .timeManual, .listSearch: return 2
        }
    }

    var debounceNanoseconds: UInt64 {
        switch self {
        case .pill: return 180_000_000
        case .timeManual: return 250_000_000
        case .legacy, .listSearch: return 300_000_000
        }
    }

    /// Legacy create-row suppression is case-sensitive (web
    /// Autocomplete `query == options[i].name`); the other profiles
    /// compare case-insensitively.
    var createExactMatchIsCaseSensitive: Bool { self == .legacy }
}

/// The shared search state machine: debounce + minimum length from
/// the profile, stale tasks cancelled (a generation counter also
/// drops results from loads that ignore cancellation), highlight
/// reset on new matches. Views own their text and exclusions; the
/// engine owns when results arrive and which row is active.
@MainActor
final class AutocompleteEngine: ObservableObject {
    let profile: AutocompleteProfile
    @Published var matches: [PickOption] = []
    /// Matches hidden beyond the visible cap (#607).
    @Published private(set) var overflowCount = 0
    @Published var highlighted = 0
    @Published var isOpen = false
    private var searchTask: Task<Void, Never>?
    private var generation = 0

    init(profile: AutocompleteProfile) {
        self.profile = profile
    }

    func schedule(query: String, load: @escaping (String) async -> [PickOption]) {
        searchTask?.cancel()
        generation += 1
        let scheduled = generation
        let q = query.trimmingCharacters(in: .whitespaces)
        if !q.isEmpty { isOpen = true }
        guard q.count >= profile.minCharacters else {
            matches = []
            highlighted = 0
            return
        }
        let debounce = profile.debounceNanoseconds
        searchTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: debounce)
            if Task.isCancelled { return }
            let results = await load(q)
            if Task.isCancelled { return }
            guard let self, self.generation == scheduled else { return }
            // Rank like web and cap the rendered rows (#607):
            // exact name first, then prefixes and surnames; an
            // exact match always lands inside the cap, which
            // keeps the create-row suppression sound.
            let ranked = PickerRank.rankedIndices(
                results.map { PickerRank.Candidate(name: $0.name, aliases: $0.aliases) },
                query: q).map { results[$0] }
            self.matches = Array(ranked.prefix(PickerRank.maxVisibleMatches))
            self.overflowCount = max(0, ranked.count - PickerRank.maxVisibleMatches)
            self.highlighted = 0
            self.isOpen = true
        }
    }

    /// Drop any in-flight search without changing what's shown.
    func cancel() {
        searchTask?.cancel()
        generation += 1
    }

    /// Close the dropdown, keeping matches for a focus-regain reopen.
    func close() {
        isOpen = false
    }

    /// Full reset after a pick/create or when the surface goes away.
    func reset() {
        cancel()
        matches = []
        highlighted = 0
        isOpen = false
    }

    func move(_ delta: Int, count: Int) {
        guard count > 0 else { return }
        highlighted = min(max(0, highlighted + delta), count - 1)
        isOpen = true
    }
}

extension View {
    /// Web NO_AUTOFILL for picker fields: no autocapitalization, no
    /// autocorrection/autofill offers on names being picked or created.
    @ViewBuilder func dsNoAutofill() -> some View {
        #if os(iOS)
        autocorrectionDisabled().textInputAutocapitalization(.never)
        #else
        autocorrectionDisabled()
        #endif
    }
}

/// Pile name with the "Prefix: Value" split (web PileLabel/PileName):
/// the prefix as a small uppercase key (10/600/0.06em at 0.7
/// opacity), then the value. Used for pile chips and pile rows.
struct PileLabel: View {
    let name: String
    var prefixColor: Color = DS.pile

    var body: some View {
        let parts = pileNameParts(name)
        HStack(spacing: DS.Space.sm) {
            if let pre = parts.pre {
                Text(pre.uppercased())
                    .font(DS.ui(DS.FontSize.micro, weight: .semibold))
                    .tracking(DS.FontSize.micro * 0.06)
                    .foregroundStyle(prefixColor.opacity(0.7))
            }
            Text(parts.value).lineLimit(1)
        }
    }
}

/// The one suggestion dropdown (web `.pill-input-suggestions` as
/// restyled by _minimal.scss): surface r3 with shadow, rows pad
/// 5/10 at 13px, the highlighted row tinted with a 2pt left bar —
/// accent, or pile purple for piles. Hover syncs the highlight
/// (web onMouseEnter); rows are never Tab stops. Beyond ~9 rows
/// the panel scrolls at maxH 240 and follows the highlight.
struct AutocompletePanel: View {
    let entries: [PickOption]
    let highlighted: Int
    var pileLabels: Bool = false
    /// Trimmed typed text for the create row; nil hides the row.
    var createLabel: String? = nil
    /// Full create-row wording (quick bar: "Create author 'mark'");
    /// nil keeps the plain "+ name" row the pickers use.
    var createText: String? = nil
    /// Ranked matches beyond the visible cap (#607).
    var overflowCount: Int = 0
    /// Quick bar rows put the years subtitle at the trailing edge
    /// (web quick-bar rows); pickers keep it beside the name.
    var metaTrailing: Bool = false
    var rowIdentifier: String = A11yID.autocompleteOption
    let onPick: (PickOption) -> Void
    var onCreate: (() -> Void)? = nil
    let onHover: (Int) -> Void

    private var highlightFill: Color { pileLabels ? DS.pileSoft : DS.accentSoft }
    private var highlightBar: Color { pileLabels ? DS.pile : DS.accent }
    private var rowCount: Int { entries.count + (createLabel != nil && onCreate != nil ? 1 : 0) }
    private var needsScroll: Bool { rowCount > 9 }

    var body: some View {
        Group {
            if needsScroll {
                ScrollViewReader { proxy in
                    ScrollView { rows }
                        .frame(height: 240)
                        .onChange(of: highlighted) { _, newValue in proxy.scrollTo(newValue) }
                }
            } else {
                rows
            }
        }
        .background(DS.surface)
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.input).stroke(DS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
        .shadow(color: .black.opacity(0.12), radius: 9, x: 0, y: 6)
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(entries.enumerated()), id: \.offset) { idx, option in
                Button { onPick(option) } label: {
                    chrome(idx: idx) {
                        HStack(spacing: DS.Space.sm) {
                            if pileLabels {
                                PileLabel(name: option.name)
                            } else {
                                Text(option.name).lineLimit(1)
                            }
                            if let tag = option.tag {
                                Text(tag.uppercased())
                                    .font(DS.ui(DS.FontSize.micro))
                                    .tracking(DS.FontSize.micro * 0.04)
                                    .foregroundStyle(DS.ink)
                                    .padding(.horizontal, DS.Space.xs)
                                    .padding(.vertical, 1)
                                    .background(DS.accentSoft)
                                    .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
                            }
                            if metaTrailing { Spacer() }
                            if let sub = option.subtitle {
                                Text(sub).font(DS.ui(DS.FontSize.xs)).foregroundStyle(DS.muted)
                            }
                            if !metaTrailing { Spacer() }
                        }
                    }
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
                .focusable(false)
                .onHover { if $0 { onHover(idx) } }
                .accessibilityIdentifier(rowIdentifier)
                .id(idx)
            }
            if overflowCount > 0 {
                Text("\(overflowCount) more \u{2014} keep typing to narrow")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.buttonPadH)
                    .padding(.vertical, 5)
            }
            if let createLabel, let onCreate {
                Button { onCreate() } label: {
                    chrome(idx: entries.count) {
                        Text(createText ?? "+ \(createLabel)")
                            .font(DS.ui(DS.FontSize.md, weight: .medium))
                            .foregroundStyle(highlightBar)
                            .lineLimit(1)
                    }
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
                .focusable(false)
                .onHover { if $0 { onHover(entries.count) } }
                .accessibilityIdentifier(rowIdentifier)
                .id(entries.count)
            }
        }
        .padding(.vertical, DS.Space.xxs)
    }

    private func chrome<Content: View>(idx: Int, @ViewBuilder content: () -> Content) -> some View {
        content()
            .font(DS.ui(DS.FontSize.md))
            .foregroundStyle(DS.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.Space.buttonPadH)
            .padding(.vertical, 5)
            .background(idx == highlighted ? highlightFill : Color.clear)
            .overlay(alignment: .leading) {
                if idx == highlighted {
                    Rectangle().fill(highlightBar).frame(width: 2)
                }
            }
            .contentShape(Rectangle())
    }
}

/// Floats the panel below the field as an overlay (web
/// `position: absolute; top: calc(100% + 4px)`) instead of pushing
/// the form down. Width matches the field; the anchor height is
/// measured so multi-line pill boxes anchor correctly.
private struct AutocompleteOverlay<Panel: View>: ViewModifier {
    let isPresented: Bool
    @ViewBuilder var panel: Panel
    @State private var anchorSize: CGSize = .zero

    func body(content: Content) -> some View {
        content
            .background {
                GeometryReader { geo in
                    Color.clear
                        .onAppear { anchorSize = geo.size }
                        .onChange(of: geo.size) { _, newSize in anchorSize = newSize }
                }
            }
            .overlay(alignment: .topLeading) {
                if isPresented {
                    panel
                        .frame(width: anchorSize.width > 0 ? anchorSize.width : nil)
                        .offset(y: anchorSize.height + DS.Space.xs)
                }
            }
            .zIndex(isPresented ? 1 : 0)
    }
}

extension View {
    func autocompletePanel<Panel: View>(isPresented: Bool, @ViewBuilder panel: () -> Panel) -> some View {
        modifier(AutocompleteOverlay(isPresented: isPresented, panel: panel))
    }
}

/// Single-pick typeahead (web legacy Autocomplete): profile-gated
/// debounced search, floating panel, arrows move, Return picks the
/// highlighted row (the create row included), first Esc closes the
/// panel and a second calls onExit, blur outside closes. Used for
/// the note's work (`.legacy`), time manual pile/work links
/// (`.timeManual`), and bulk-add picking.
struct TypeaheadField: View {
    let placeholder: String
    var profile: AutocompleteProfile = .legacy
    var pileLabels: Bool = false
    let load: (String) async -> [PickOption]
    let onPick: (PickOption) -> Void
    var onCreate: ((String) -> Void)? = nil
    var excludeIds: Set<String> = []
    /// Excluded names, compared case-insensitively.
    var excludeNames: Set<String> = []
    /// Parent-driven focus (form tab chains): bump the signal to focus
    /// this field; Tab inside it reports back through onTab.
    var focusSignal: Binding<Int>? = nil
    var onTab: ((Bool) -> Void)? = nil
    var onFocusChange: ((Bool) -> Void)? = nil
    /// Esc with the dropdown already closed (layered Esc, §2.4).
    var onExit: (() -> Void)? = nil

    @StateObject private var engine: AutocompleteEngine
    @State private var query = ""
    @FocusState private var textFocused: Bool

    init(
        placeholder: String,
        profile: AutocompleteProfile = .legacy,
        pileLabels: Bool = false,
        load: @escaping (String) async -> [PickOption],
        onPick: @escaping (PickOption) -> Void,
        onCreate: ((String) -> Void)? = nil,
        excludeIds: Set<String> = [],
        excludeNames: Set<String> = [],
        focusSignal: Binding<Int>? = nil,
        onTab: ((Bool) -> Void)? = nil,
        onFocusChange: ((Bool) -> Void)? = nil,
        onExit: (() -> Void)? = nil
    ) {
        self.placeholder = placeholder
        self.profile = profile
        self.pileLabels = pileLabels
        self.load = load
        self.onPick = onPick
        self.onCreate = onCreate
        self.excludeIds = excludeIds
        self.excludeNames = excludeNames
        self.focusSignal = focusSignal
        self.onTab = onTab
        self.onFocusChange = onFocusChange
        self.onExit = onExit
        _engine = StateObject(wrappedValue: AutocompleteEngine(profile: profile))
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespaces) }
    private var filtered: [PickOption] {
        let excluded = Set(excludeNames.map { $0.lowercased() })
        return engine.matches.filter {
            !excludeIds.contains($0.id) && !excluded.contains($0.name.lowercased())
        }
    }
    private var canCreate: Bool {
        guard onCreate != nil, !trimmed.isEmpty else { return false }
        let caseSensitive = profile.createExactMatchIsCaseSensitive
        return !filtered.contains { $0.isExactMatch(for: trimmed, caseSensitive: caseSensitive) }
    }
    private var rowCount: Int { filtered.count + (canCreate ? 1 : 0) }
    private var panelVisible: Bool { engine.isOpen && rowCount > 0 }

    var body: some View {
        TextField(placeholder, text: $query)
            .font(DS.ui(DS.FontSize.lg))
            .dsNoAutofill()
            // Same input chrome as every other form field: without
            // it "Link a work…" rendered as bare placeholder text.
            .dsInput(focused: $textFocused)
            .focused($textFocused)
            .onChange(of: focusSignal?.wrappedValue) { _, newValue in
                if let newValue, newValue > 0 { textFocused = true }
            }
            .onChange(of: textFocused) { _, focused in
                onFocusChange?(focused)
                if focused {
                    if !filtered.isEmpty { engine.isOpen = true }
                } else {
                    engine.close()
                }
            }
            .onChange(of: query) { engine.schedule(query: query, load: load) }
            .onKeyPress(phases: .down) { press in
                if press.key == .tab, let onTab {
                    onTab(press.modifiers.contains(.shift))
                    return .handled
                }
                if press.key == .downArrow {
                    guard rowCount > 0 else { return .ignored }
                    engine.move(1, count: rowCount)
                    return .handled
                }
                if press.key == .upArrow {
                    guard rowCount > 0 else { return .ignored }
                    engine.move(-1, count: rowCount)
                    return .handled
                }
                if press.key == .return {
                    return submit() ? .handled : .ignored
                }
                if press.key == .escape {
                    if panelVisible {
                        engine.close()
                        return .handled
                    }
                    if let onExit {
                        onExit()
                        return .handled
                    }
                    return .ignored
                }
                return .ignored
            }
            .onSubmit { _ = submit() }
            .autocompletePanel(isPresented: panelVisible) {
                AutocompletePanel(
                    entries: filtered,
                    highlighted: engine.highlighted,
                    pileLabels: pileLabels,
                    createLabel: canCreate ? trimmed : nil,
                    overflowCount: engine.overflowCount,
                    onPick: { pick($0) },
                    onCreate: { create() },
                    onHover: { engine.highlighted = $0 }
                )
            }
            // Autocomplete scope (U4, priority 0): arrows/Return
            // and real Escape stay field-local; this carries the
            // escape aliases (Cmd+./Ctrl+[) to the same layered
            // close through the router.
            .keyboardTextInput(textFocused)
            .keyboardScope(.autocomplete, isActive: panelVisible) { chord in
                guard chord == .escape, panelVisible else { return false }
                engine.close()
                return true
            }
            .onDisappear { engine.cancel() }
    }

    @discardableResult
    private func submit() -> Bool {
        if filtered.indices.contains(engine.highlighted) {
            pick(filtered[engine.highlighted])
            return true
        }
        if canCreate {
            create()
            return true
        }
        return false
    }

    private func pick(_ option: PickOption) {
        onPick(option)
        query = ""
        engine.reset()
    }

    private func create() {
        onCreate?(trimmed)
        query = ""
        engine.reset()
    }
}

/// Chips + input in ONE bordered flow box — the web's PillInput:
/// existing values are chips with an x, the text field flows right
/// after the last chip inside the same border, and the box goes
/// background→surface with an accent border while focused. Tapping
/// anywhere in the box focuses the input; Backspace in an empty
/// input deletes the last chip; Enter picks the highlighted match
/// (AI extra suggestions included) or creates the typed name; the
/// first Esc closes the dropdown, the next calls onExit; adding or
/// removing refocuses the input. Adds/removes save per the parent's
/// timing (the parent owns the API calls).
struct PillEditor: View {
    let placeholder: String
    var tint: Color = DS.accentSoft
    @Binding var selected: [PickOption]
    let load: (String) async -> [PickOption]
    let onAdd: (PickOption) -> Void
    let onRemove: (PickOption) -> Void
    var onCreateNew: ((String) -> Void)? = nil
    var focusSignal: Binding<Int>? = nil
    var onTab: ((Bool) -> Void)? = nil
    var onFocusChange: ((Bool) -> Void)? = nil
    /// AI extra suggestions (web PillInput extraSuggestions): shown
    /// after the search matches with their tag; entries with an
    /// empty id are created on pick. Arriving extras open the panel.
    var extraSuggestions: [PickOption] = []
    /// Buttons inside the control, after the input (web controls).
    var controls: AnyView? = nil
    /// Render names through PileLabel with the purple highlight.
    var pileLabels: Bool = false
    /// Esc with the dropdown already closed (layered Esc, §2.4).
    var onExit: (() -> Void)? = nil

    @StateObject private var engine = AutocompleteEngine(profile: .pill)
    @State private var query = ""
    @FocusState private var inputFocused: Bool

    private var trimmed: String { query.trimmingCharacters(in: .whitespaces) }
    private func isTaken(_ option: PickOption) -> Bool {
        selected.contains { $0.id == option.id && !option.id.isEmpty } ||
            selected.contains { $0.name.lowercased() == option.name.lowercased() }
    }
    private var entries: [PickOption] {
        engine.matches.filter { !isTaken($0) } + extraSuggestions.filter { !isTaken($0) }
    }
    private var canCreate: Bool {
        onCreateNew != nil && !trimmed.isEmpty &&
            !entries.contains { $0.isExactMatch(for: trimmed) }
    }
    private var rowCount: Int { entries.count + (canCreate ? 1 : 0) }
    private var panelVisible: Bool { engine.isOpen && rowCount > 0 }
    private var chipForeground: Color { tint == DS.pileSoft ? DS.pile : DS.accent }

    var body: some View {
        FlowLayout(spacing: DS.Space.xs) {
            ForEach(selected) { option in
                HStack(spacing: DS.Space.xs) {
                    Group {
                        if pileLabels {
                            PileLabel(name: option.name)
                        } else {
                            Text(option.name).lineLimit(1)
                        }
                    }
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(chipForeground)
                    Button("×") { remove(option) }
                        .font(DS.ui(DS.FontSize.sm, weight: .bold))
                        .foregroundStyle(DS.muted)
                        .buttonStyle(DSButtonStyle(size: .labelOnly))
                        .focusable(false)
                        .help("Remove (Backspace removes the last one)")
                        .accessibilityLabel("Remove \(option.name)")
                }
                .padding(.horizontal, DS.Space.sm)
                .padding(.vertical, DS.Space.xxs)
                .background(tint)
                .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
            }
            TextField(placeholder, text: $query)
                .font(DS.ui(DS.FontSize.md))
                .textFieldStyle(.plain)
                .dsNoAutofill()
                .focused($inputFocused)
                .frame(minWidth: 130, maxWidth: 240, alignment: .leading)
                .onChange(of: focusSignal?.wrappedValue) { _, newValue in
                    if let newValue, newValue > 0 { inputFocused = true }
                }
                .onChange(of: inputFocused) { _, focused in
                    onFocusChange?(focused)
                    if focused {
                        if !entries.isEmpty { engine.isOpen = true }
                    } else {
                        engine.close()
                    }
                }
                .onKeyPress(phases: .down) { press in
                    if press.key == .tab, let onTab {
                        onTab(press.modifiers.contains(.shift))
                        return .handled
                    }
                    if press.key == .delete, query.isEmpty, let last = selected.last {
                        remove(last)
                        return .handled
                    }
                    if press.key == .downArrow {
                        guard rowCount > 0 else { return .ignored }
                        engine.move(1, count: rowCount)
                        return .handled
                    }
                    if press.key == .upArrow {
                        guard rowCount > 0 else { return .ignored }
                        engine.move(-1, count: rowCount)
                        return .handled
                    }
                    if press.key == .return {
                        return submit() ? .handled : .ignored
                    }
                    if press.key == .escape {
                        if panelVisible {
                            engine.close()
                            return .handled
                        }
                        if let onExit {
                            onExit()
                            return .handled
                        }
                        return .ignored
                    }
                    return .ignored
                }
                .onSubmit { _ = submit() }
                .onChange(of: query) { engine.schedule(query: query, load: load) }
            if let controls {
                controls
            }
        }
        .padding(.horizontal, DS.Space.sm)
        .padding(.vertical, 5)
        .background(inputFocused ? DS.surface : DS.background)
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.input).stroke(inputFocused ? DS.accent : DS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
        .contentShape(Rectangle())
        .onTapGesture { inputFocused = true }
        .autocompletePanel(isPresented: panelVisible) {
            AutocompletePanel(
                entries: entries,
                highlighted: engine.highlighted,
                pileLabels: pileLabels,
                createLabel: canCreate ? trimmed : nil,
                overflowCount: engine.overflowCount,
                onPick: { pick($0) },
                onCreate: { create() },
                onHover: { engine.highlighted = $0 }
            )
        }
        .onChange(of: extraSuggestions) { _, suggestions in
            if !suggestions.isEmpty {
                engine.isOpen = true
                engine.highlighted = 0
            }
        }
        // Autocomplete scope (U4, priority 0): same layered-Esc
        // split as TypeaheadField — field-local keys first, the
        // router carries Cmd+./Ctrl+[ to the panel close.
        .keyboardTextInput(inputFocused)
        .keyboardScope(.autocomplete, isActive: panelVisible) { chord in
            guard chord == .escape, panelVisible else { return false }
            engine.close()
            return true
        }
        .onDisappear { engine.cancel() }
    }

    @discardableResult
    private func submit() -> Bool {
        if entries.indices.contains(engine.highlighted) {
            pick(entries[engine.highlighted])
            return true
        }
        if canCreate {
            create()
            return true
        }
        return false
    }

    private func pick(_ option: PickOption) {
        if option.id.isEmpty {
            onCreateNew?(option.name)
        } else {
            onAdd(option)
        }
        clearAfterAdd()
    }

    private func create() {
        guard !trimmed.isEmpty else { return }
        onCreateNew?(trimmed)
        clearAfterAdd()
    }

    private func remove(_ option: PickOption) {
        onRemove(option)
        inputFocused = true
    }

    private func clearAfterAdd() {
        query = ""
        engine.reset()
        inputFocused = true
    }
}

/// Block-level markdown (plan §2.4/U6): the rendering for note
/// text and take, work summaries, and entity overviews — the web's
/// marked output in native form. Blocks come from Kit
/// `markdownBlocks`; each block's inline layer from Kit
/// `markdownInline`. Links are live only when `linksFocusable`
/// (the note is selected, or the surface has no selection concept
/// like a summary/overview); inert links keep their underline so
/// they still read as links. `commonplace://` links (nick links
/// rewritten into work summaries) route in-app; the rest open in
/// the browser. Serif at the caller's size; a take passes its
/// italic/muted styling in from outside, as before.
struct NoteText: View {
    @EnvironmentObject var router: AppRouter
    let text: String
    var size: CGFloat = DS.FontSize.noteText
    var linksFocusable: Bool = true
    var rewriteNicks: Bool = false
    /// Base text color (a take is muted; blockquotes stay muted
    /// under either).
    var color: Color = DS.ink

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(markdownBlocks(text).enumerated()), id: \.offset) { _, block in
                blockView(block)
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            // Only the app's own scheme routes in-app; ordinary
            // http(s) markdown links open in the browser, as a
            // web <a href> would leave the page.
            if url.scheme == "commonplace", let route = Route(url: url) {
                router.navigate(to: route)
                return .handled
            }
            return .systemAction
        })
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock) -> some View {
        switch block {
        case let .heading(level, raw):
            styled(raw)
                .font(DS.reading(size * [1.6, 1.35, 1.18, 1.05, 1, 1][level - 1], weight: .semibold))
        case let .paragraph(raw):
            styled(raw).font(DS.reading(size))
                .dsLineHeight(DS.LineHeight.noteText, fontSize: size)
        case let .bulletList(items):
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("•").font(DS.reading(size))
                        styled(item).font(DS.reading(size))
                            .dsLineHeight(DS.LineHeight.noteText, fontSize: size)
                    }
                }
            }
            .padding(.leading, DS.Space.md)
        case let .numberedList(start, items):
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("\(start + index).").font(DS.reading(size)).tabularDigits()
                        styled(item).font(DS.reading(size))
                            .dsLineHeight(DS.LineHeight.noteText, fontSize: size)
                    }
                }
            }
            .padding(.leading, DS.Space.md)
        case let .blockquote(raw):
            HStack(alignment: .top, spacing: 0) {
                Rectangle().fill(DS.hairline).frame(width: DS.Space.takeRuleWidth)
                styled(raw, color: DS.muted).font(DS.reading(size))
                    .dsLineHeight(DS.LineHeight.noteText, fontSize: size)
                    .padding(.leading, DS.Space.takeInset)
            }
        case let .code(raw):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(codeAttributed(raw))
                    .font(DS.mono(DS.FontSize.sm))
                    .textSelection(.enabled)
                    .padding(DS.Space.sm)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DS.surface)
            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
        case let .table(header, rows):
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                GridRow {
                    ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                        styled(cell).font(DS.reading(size, weight: .semibold))
                    }
                }
                Divider()
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            styled(cell).font(DS.reading(size))
                        }
                    }
                }
            }
        case .thematicBreak:
            Divider()
        }
    }

    private func styled(_ raw: String, color customColor: Color? = nil) -> some View {
        Text(inline(raw))
            .foregroundStyle(customColor ?? color)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Code is literal — no inline markdown — except summary nick
    /// links, which the web rewrites inside code too.
    private func codeAttributed(_ raw: String) -> AttributedString {
        guard rewriteNicks else { return AttributedString(raw) }
        var escaped = raw.replacingOccurrences(of: "\\", with: "\\\\")
        for ch in ["`", "*", "_", "[", "]", "<", ">"] {
            escaped = escaped.replacingOccurrences(of: ch, with: "\\" + ch)
        }
        return markdownInline(escaped, linksFocusable: linksFocusable, rewriteNicks: true)
    }

    private func inline(_ raw: String) -> AttributedString {
        let key = ("md:\(linksFocusable):\(rewriteNicks):" + raw) as NSString
        if let hit = FlowTextCache.shared.object(forKey: key) as? FlowTextBox {
            return hit.value
        }
        var value = markdownInline(raw, linksFocusable: linksFocusable, rewriteNicks: rewriteNicks)
        if !linksFocusable {
            // Kit stripped the destinations; re-underline those runs
            // (parse once more with links to find them) so inert
            // links still read as links.
            let linked = markdownInline(raw, linksFocusable: true, rewriteNicks: rewriteNicks)
            for run in linked.runs where run.link != nil {
                value[run.range].underlineStyle = .single
                value[run.range].foregroundColor = DS.accent
            }
        }
        FlowTextCache.shared.setObject(FlowTextBox(value), forKey: key)
        return value
    }
}

/// True while the user holds a non-empty selection in an AppKit
/// text view (the Mac note Text/Take editors). SwiftUI
/// static-text selection exposes no API on either platform and
/// iOS has no first-responder text view to ask, so those read
/// as no selection. Feeds the silent-refresh gate so a publish
/// never lands mid-selection in a real editor (#543/#544).
func hasActiveTextSelection() -> Bool {
    #if os(macOS)
    guard let textView = NSApp.keyWindow?.firstResponder as? NSTextView
    else { return false }
    return textView.selectedRange().length > 0
    #else
    return false
    #endif
}
