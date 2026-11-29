import SwiftUI
import CommonplaceKit
import ImageIO
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Tap-to-copy nick with a 2s check (web ClickToCopyNick, tap-only on iOS).
struct CopyNickButton: View {
    let nick: String
    @State private var copied = false
    var body: some View {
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
            HStack(spacing: 4) {
                Image(systemName: copied ? "checkmark" : "doc.on.doc").font(DS.ui(11))
                Text(nick).font(DS.mono(11))
            }.foregroundStyle(DS.faint)
        }
        .buttonStyle(.plain)
        .handPointer()
    }
}

/// Relative status line for a note (web noteStatus): created/edited,
/// reviewed/opened counts, due/overdue, embedding + title-source badges.
struct NoteStatusLine: View {
    let note: Note
    var body: some View {
        FlowLayout(spacing: 4) {
            if let c = note.createdAt { Text("Created \(c, style: .relative) ago").font(DS.ui(11)).foregroundStyle(DS.muted) }
            if let u = note.updatedAt, u != note.createdAt { Text("· edited \(u, style: .relative) ago").font(DS.ui(11)).foregroundStyle(DS.muted) }
            if let reviewedAt = note.reviewedAt {
                Text("· reviewed \(reviewedAt, style: .relative) ago").font(DS.ui(11)).foregroundStyle(DS.muted)
            } else if (note.reviewCount ?? 0) > 0 {
                Text("· reviewed \(note.reviewCount ?? 0)×").font(DS.ui(11)).foregroundStyle(DS.muted)
            } else {
                Text("· never reviewed").font(DS.ui(11)).foregroundStyle(DS.muted)
            }
            if let d = note.reviewDueAt {
                Text(d < Date() ? "· overdue" : "· due \(d, style: .relative)")
                    .font(DS.ui(11))
                    .foregroundStyle(d < Date() ? DS.danger : DS.muted)
            }
            if let oc = note.openCount, oc > 0 { Text("· opened \(oc)×").font(DS.ui(11)).foregroundStyle(DS.muted) }
            else { Text("· never opened").font(DS.ui(11)).foregroundStyle(DS.muted) }
            if note.embeddingStale == true || note.embeddingHash == nil {
                Circle().fill(DS.faint).frame(width: 6, height: 6)
                    .accessibilityLabel("Not yet embedded")
            }
        }
    }}

/// Standard entity-page header (web entity-page-header-left): name at
/// title size, quiet byline, and the nick with tap-to-copy under it.
/// The page's standard buttons sit top-right beside this block.
struct EntityTitleBlock: View {
    let name: String
    var italicName: Bool = false
    var byline: String? = nil
    var nick: String? = nil
    var splitPilePrefix: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if splitPilePrefix, let parts = Self.pileParts(name) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(parts.0.uppercased())
                        .font(DS.ui(11, weight: .semibold)).tracking(0.6)
                        .foregroundStyle(DS.faint)
                    Text(parts.1)
                        .font(DS.ui(20, weight: .semibold))
                        .foregroundStyle(DS.ink)
                }
            } else {
                Text(name)
                    .font(DS.ui(20, weight: .semibold))
                    .italic(italicName)
                    .foregroundStyle(DS.ink)
            }
            if let byline, !byline.isEmpty {
                Text(byline).font(DS.ui(12)).foregroundStyle(DS.muted)
            }
            if let nick, !nick.isEmpty {
                CopyNickButton(nick: nick)
            }
        }
    }

    static func pileParts(_ name: String) -> (String, String)? {
        guard let colon = name.firstIndex(of: ":") else { return nil }
        let prefix = name[..<colon].trimmingCharacters(in: .whitespaces)
        let value = name[name.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        guard !prefix.isEmpty, prefix.count <= 20, !prefix.contains(" "), !value.isEmpty else { return nil }
        return (prefix, value)
    }
}

/// The standard entity-page header used by Pile, Work, Author and
/// Idea pages: title block (name, byline, nick+copy) on the left, the
/// page's standard buttons — Star, Edit, Web, Delete, plus any extras —
/// top-right. Every entity page shares this so formatting, links and
/// nick handling can never drift apart.
struct EntityPageHeader<Actions: View>: View {
    let name: String
    var italicName: Bool = false
    var byline: String? = nil
    var nick: String? = nil
    var splitPilePrefix: Bool = false
    @ViewBuilder var actions: Actions

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            EntityTitleBlock(name: name, italicName: italicName, byline: byline, nick: nick, splitPilePrefix: splitPilePrefix)
            Spacer(minLength: 12)
            // Right-aligned on one row, like the web's header buttons;
            // wrapping under the title made the actions drift left.
            HStack(spacing: 6) {
                actions
            }
            .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.bottom, 12)
        .overlay(alignment: .bottom) {
            Rectangle().fill(DS.hairline).frame(height: 1)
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
/// Author, Idea and Pile detail pages. Only the active mode's buttons
/// exist, so read-mode and edit-mode shortcuts cannot collide. Pages
/// pass only the actions they have; the rest stay unbound.
struct EntityShortcutButtons: View {
    let editing: Bool
    var onEdit: () -> Void
    var onSave: () -> Void
    var onExitEdit: () -> Void
    var onToggleStar: () -> Void
    var onDelete: () -> Void
    var onNewNote: (() -> Void)? = nil
    var onEditPiles: (() -> Void)? = nil
    var onEditIdeas: (() -> Void)? = nil
    var onViewNotes: (() -> Void)? = nil
    var onNarrow: (() -> Void)? = nil
    var onRead: (() -> Void)? = nil
    var onImport: (() -> Void)? = nil
    var onBack: (() -> Void)? = nil

    var body: some View {
        Group {
            if editing {
                Button("") { onSave() }.keyboardShortcut("a", modifiers: [.control])
                Button("") { onExitEdit() }.keyboardShortcut(.escape)
            } else {
                Button("") { onEdit() }.keyboardShortcut("e", modifiers: [.control])
                Button("") { onToggleStar() }.keyboardShortcut("s", modifiers: [.control])
                Button("") { onDelete() }.keyboardShortcut("#", modifiers: [.shift])
                if let onNewNote { Button("") { onNewNote() }.keyboardShortcut("n", modifiers: [.control]) }
                if let onEditPiles { Button("") { onEditPiles() }.keyboardShortcut("p", modifiers: [.control]) }
                if let onEditIdeas { Button("") { onEditIdeas() }.keyboardShortcut("t", modifiers: [.control]) }
                if let onViewNotes { Button("") { onViewNotes() }.keyboardShortcut("v", modifiers: []) }
                if let onNarrow { Button("") { onNarrow() }.keyboardShortcut("f", modifiers: []) }
                if let onRead { Button("") { onRead() }.keyboardShortcut("r", modifiers: []) }
                if let onImport { Button("") { onImport() }.keyboardShortcut("i", modifiers: []) }
                if let onBack { Button("") { onBack() }.keyboardShortcut("b", modifiers: []) }
            }
        }
        .hidden()
    }
}

/// One work in a list, the web's ResultWork in app form: book icon,
/// "Names, *Title* (Original) Year", the work's own star at the right.
struct WorkListRow: View {
    @EnvironmentObject var state: AppState
    let work: Work

    private var metaPiles: [PopulatedRef] {
        (work.piles ?? [])
            .filter { p in ["Location:", "Status:", "Piece:", "Reading:"].contains { (p.name ?? "").contains($0) } }
            .sorted { ($0.name ?? "") < ($1.name ?? "") }
    }

    var body: some View {
        let isStarred = state.pins.contains { $0.type == "work" && $0.id == (work._id ?? "") }
        VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 8) {
            Image(systemName: "book").font(DS.ui(12)).foregroundStyle(DS.faint)
            HStack(spacing: 0) {
                let names = joinAuthorNames(work.authors)
                if !names.isEmpty { Text(names + ", ").font(DS.reading(14.5)) }
                Text(work.name ?? "(unnamed)").italic().font(DS.reading(14.5))
                if let orig = work.original_name, !orig.isEmpty {
                    Text(" (\(orig))").font(DS.reading(14.5)).foregroundStyle(DS.muted)
                }
                if let year = work.year {
                    Text(" \(year)").font(DS.reading(14.5)).foregroundStyle(DS.muted)
                }
            }
            .foregroundStyle(DS.ink).lineLimit(2)
            Spacer()
            Button {
                if isStarred { state.queueUnpin(type: "work", id: work._id ?? "") }
                else { state.queuePin(type: "work", id: work._id ?? "", label: work.name, href: "/work/\(work._id ?? "")") }
            } label: {
                Image(systemName: isStarred ? "star.fill" : "star")
                    .font(DS.ui(13)).foregroundStyle(isStarred ? DS.accent : DS.faint)
            }
            .buttonStyle(.plain)
        }
        // Web ResultWork meta line: note count, filtered piles, ideas.
        if work.note_count != nil || !metaPiles.isEmpty || !(work.ideas ?? []).isEmpty {
            HStack(spacing: 6) {
                if let n = work.note_count {
                    Text("\(n) notes").font(DS.ui(12)).foregroundStyle(DS.muted)
                }
                FlowLayout(spacing: 4) {
                    ForEach(metaPiles, id: \.id) { p in PileTag(name: p.name ?? "") }
                    ForEach(work.ideas ?? [], id: \.id) { i in
                        NoteTag(name: i.name ?? "", color: DS.accent, tint: DS.accentSoft)
                    }
                }
            }
            .padding(.leading, 20)
        }
        }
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

/// Opens this exact page on the website (note/…, pile/…, idea/…,
/// work/…, auth/…), in the same quiet button style as DSButton.
struct OpenInWebButton: View {
    @EnvironmentObject var state: AppState
    let path: String

    var body: some View {
        if let url = state.webURL(path: path) {
            Link(destination: url) {
                HStack(spacing: 4) {
                    Text("Web")
                    Image(systemName: "arrow.up.forward.square").font(DS.ui(11))
                }
                .font(DS.ui(13, weight: .medium))
                .padding(.horizontal, 10)
                .frame(minHeight: 28)
                .foregroundStyle(DS.ink)
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(DS.hairline, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 5))
            }
            .buttonStyle(.plain)
            .help("Open this page on the website")
            .handPointer()
        }
    }
}

/// The label half of DSButton for NavigationLinks (Narrow, Read, …)
/// so link-buttons look identical to action buttons.
struct DSButtonLabel: View {
    let title: String

    var body: some View {
        Text(title)
            .font(DS.ui(13))
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .foregroundStyle(DS.ink)
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 4))
            .handPointer()
    }
}

/// One web-format tag: square, kind-coloured text on its kind tint.
struct NoteTag: View {
    let name: String
    let color: Color
    let tint: Color

    var body: some View {
        Text(name)
            .font(DS.ui(12))
            .foregroundStyle(color)
            .lineLimit(1)
            .padding(.horizontal, 6)
            .frame(height: 19)
            .background(tint)
            .clipShape(RoundedRectangle(cornerRadius: 0))
            .handPointer()
    }
}

/// A pile tag the web way: a short "Prefix:" becomes a small quiet
/// key in front of the value (PIECE Discordant Harmonies).
struct PileTag: View {
    let name: String

    var body: some View {
        let parts = Self.split(name)
        HStack(spacing: 6) {
            if let pre = parts.pre {
                Text(pre.uppercased())
                    .font(DS.ui(10, weight: .semibold))
                    .tracking(0.6)
                    .foregroundStyle(DS.pile.opacity(0.7))
            }
            Text(parts.value)
                .font(DS.ui(12))
                .foregroundStyle(DS.pile)
                .lineLimit(1)
        }
        .padding(.horizontal, 6)
        .frame(height: 19)
        .background(DS.pileSoft)
        .clipShape(RoundedRectangle(cornerRadius: 0))
        .handPointer()
    }

    /// "Piece: X" splits only when the prefix is one short word.
    static func split(_ name: String) -> (pre: String?, value: String) {
        guard let colon = name.firstIndex(of: ":") else { return (nil, name) }
        let pre = String(name[..<colon])
        guard pre.count <= 20, !pre.contains(" ") else { return (nil, name) }
        return (pre, String(name[name.index(after: colon)...]).trimmingCharacters(in: .whitespaces))
    }
}

/// All idea/pile tags for a note on one clipped line (web clips the
/// row instead of counting "+N").
struct NoteTagRow: View {
    let note: Note

    var body: some View {
        HStack(spacing: 4) {
            ForEach(note.ideas ?? [], id: \.id) { idea in
                NoteTag(name: idea.name ?? "", color: DS.accent, tint: DS.accentSoft)
            }
            ForEach(note.piles ?? [], id: \.id) { pile in
                PileTag(name: pile.name ?? "")
            }
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .clipped()
    }
}

/// One row in an entity list (works/authors/ideas/piles): sans name,
/// quiet count line, no system separator — the site's lists separate
/// with whitespace, not lines under every row.
struct EntityListRow: View {
    let name: String
    var meta: [String] = []
    var italicName: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(name)
                .font(DS.ui(14))
                .italic(italicName)
                .foregroundStyle(DS.ink)
                .lineLimit(1)
            if !meta.isEmpty {
                Text(meta.joined(separator: " · "))
                    .font(DS.ui(11))
                    .foregroundStyle(DS.muted)
            }
        }
        .padding(.vertical, 3)
    }
}

extension Note {
    private func nonEmpty(_ s: String?) -> String? {
        let t = (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    /// LIST DISPLAY ONLY: what to call the note in a row or card —
    /// title, else its first content (newlines collapsed, so a
    /// three-line text makes a one-line title). The note page itself
    /// never uses this; it shows the real title or "(untitled)".
    var displayTitle: String {
        if let t = nonEmpty(title) { return t }
        let collapsed = [text, take, url]
            .compactMap { nonEmpty($0) }
            .first?
            .split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
        return collapsed ?? "No Text"
    }

    /// LIST DISPLAY ONLY: preview cascade text → take → URL →
    /// "No Text", so a row always has something to show.
    var displayText: String {
        nonEmpty(text) ?? nonEmpty(take) ?? nonEmpty(url) ?? "No Text"
    }

    /// Authors for display: the note's own, else its work's (web
    /// authorsWithWorkFallback).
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

/// The web's flowing note paragraph at one size: authors, work in
/// italics, bold title, then the text — all the same serif size, so
/// rows never mix 12pt labels with 15pt titles.
struct NoteFlowText: View {
    let note: Note
    var size: CGFloat = 15
    var lines: Int? = nil

    var body: some View {
        Text(flow)
            .font(DS.reading(size))
            .foregroundStyle(DS.ink)
            .lineSpacing(5)
            .textSelection(.enabled)
            .lineLimit(lines)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var flow: AttributedString {
        var md = ""
        var cite: [String] = []
        if !note.displayAuthors.isEmpty {
            cite.append(note.displayAuthors.compactMap(\.name).joined(separator: ", "))
        }
        if let w = note.work?.name, !w.isEmpty {
            cite.append("*\(w)*")
        }
        if !cite.isEmpty { md += cite.joined(separator: ", ") + ": " }
        let hasTitle = !(note.title?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        if hasTitle {
            md += "**\(note.displayTitle).** "
        }
        md += note.displayText
        let key = md as NSString
        if let hit = FlowTextCache.shared.object(forKey: key) as? FlowTextBox {
            return hit.value
        }
        let parsed = (try? AttributedString(markdown: md, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(md)
        FlowTextCache.shared.setObject(FlowTextBox(parsed), forKey: key)
        return parsed
    }
}

/// One note image rendered from API data on both platforms.
struct NoteImageView: View {
    let data: Data?
    var contentMode: ContentMode = .fill

    var body: some View {
        #if os(macOS)
        if let data, let img = NSImage(data: data) {
            Image(nsImage: img).resizable().aspectRatio(contentMode: contentMode)
        } else {
            placeholder
        }
        #else
        if let data, let img = UIImage(data: data) {
            Image(uiImage: img).resizable().aspectRatio(contentMode: contentMode)
        } else {
            placeholder
        }
        #endif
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

/// Thumbnail that fetches one of a note's images (1-based, API order).
struct NoteImageThumb: View {
    @EnvironmentObject var state: AppState
    let noteId: String
    let index: Int

    @State private var data: Data?

    private var cacheKey: String { "\(noteId)-\(index)" }

    var body: some View {
        NoteImageView(data: data)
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
                .font(DS.serif(13))
                .foregroundStyle(DS.ink)
                .lineLimit(1)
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
/// time is typeable and steppable (1…1440).
struct MinutesField: View {
    @Binding var minutes: String

    var body: some View {
        HStack(spacing: 8) {
            TextField("Minutes", text: $minutes)
            Stepper("", value: Binding(
                get: { Int(minutes) ?? 60 },
                set: { minutes = String($0) }
            ), in: 1...1440)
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
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
    }
}

/// Left-to-right wrapping row (tags, chips): each subview takes its
/// natural width and wraps to the next line when the row fills.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        for sub in subviews {
            let size = sub.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: maxWidth == .infinity ? x : maxWidth, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0
        for sub in subviews {
            let size = sub.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + spacing
                rowHeight = 0
            }
            sub.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

/// One selectable thing, by name — never by raw ID in the UI.
struct PickOption: Identifiable, Equatable {
    var id: String
    var name: String
    /// Secondary label, e.g. an author's years (web `yearsLabel`).
    var subtitle: String? = nil
}

/// Debounced typeahead matching the web PillInput contract: 2+ characters,
/// 250ms debounce, stale results ignored, an explicit Create row for the
/// typed name. Used for piles, ideas, authors, and works everywhere.
struct TypeaheadField: View {
    let placeholder: String
    var tint: Color = DS.accentSoft
    let load: (String) async -> [PickOption]
    let onPick: (PickOption) -> Void
    var onCreate: ((String) -> Void)? = nil
    var excludeIds: Set<String> = []
    var excludeNames: Set<String> = []
    /// Parent-driven focus (form tab chains): bump the signal to focus
    /// this field; Tab inside it reports back through onTab.
    var focusSignal: Binding<Int>? = nil
    var onTab: ((Bool) -> Void)? = nil
    var onFocusChange: ((Bool) -> Void)? = nil

    @State private var query = ""
    @FocusState private var textFocused: Bool
    @State private var matches: [PickOption] = []
    @State private var highlighted = 0
    @State private var searchTask: Task<Void, Never>?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField(placeholder, text: $query)
                .font(DS.ui(14))
                .autocorrectionDisabled()
                .focused($textFocused)
                .onChange(of: focusSignal?.wrappedValue) { newValue in
                    if let newValue, newValue > 0 { textFocused = true }
                }
                .onChange(of: textFocused) { onFocusChange?($0) }
                .onKeyPress(phases: .down) { press in
                    guard press.key == .tab, let onTab else { return .ignored }
                    onTab(press.modifiers.contains(.shift))
                    return .handled
                }
                .onChange(of: query) { scheduleSearch() }
                .onKeyPress(.downArrow) {
                    highlighted = min(highlighted + 1, filtered.count - 1); return .handled
                }
                .onKeyPress(.upArrow) {
                    highlighted = max(highlighted - 1, 0); return .handled
                }
                .onKeyPress(.return) {
                    if filtered.indices.contains(highlighted) {
                        onPick(filtered[highlighted]); query = ""; matches = []
                        return .handled
                    }
                    return .ignored
                }
            if !filtered.isEmpty || canCreate {
                // Web autocomplete panel: one bordered surface, flat
                // 13px rows, highlighted = accent tint + 2pt left tick,
                // never a focus ring or a box per row.
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(filtered.enumerated()), id: \.element.id) { idx, option in
                        Button {
                            onPick(option)
                            query = ""; matches = []
                        } label: {
                            HStack(spacing: 6) {
                                Text(option.name)
                                    .font(DS.ui(13.5))
                                    .lineLimit(1)
                                if let sub = option.subtitle {
                                    Text(sub).font(DS.ui(11)).foregroundStyle(DS.muted)
                                }
                                Spacer()
                            }
                            .foregroundStyle(DS.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(idx == highlighted ? DS.accentSoft : Color.clear)
                            .overlay(alignment: .leading) {
                                if idx == highlighted {
                                    Rectangle().fill(DS.accent).frame(width: 2)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .focusable(false)
                        .handPointer()
                    }
                    if canCreate {
                        Button {
                            onCreate?(trimmed)
                            query = ""; matches = []
                        } label: {
                            Text("+ \(trimmed)")
                                .font(DS.ui(13.5, weight: .medium))
                                .foregroundStyle(DS.accent)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 8).padding(.vertical, 4)
                        }
                        .buttonStyle(.plain)
                        .focusable(false)
                        .handPointer()
                    }
                }
                .background(DS.surface)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(DS.hairline, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 4))
            }
        }
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespaces) }
    private var filtered: [PickOption] {
        matches.filter { !excludeIds.contains($0.id) && !excludeNames.contains($0.name.lowercased()) }
    }
    private var canCreate: Bool {
        onCreate != nil && trimmed.count >= 1 &&
            !filtered.contains { $0.name.lowercased() == trimmed.lowercased() }
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let q = trimmed
        guard q.count >= 3 else { matches = []; return }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            let results = await load(q)
            if Task.isCancelled { return }
            await MainActor.run { matches = results; highlighted = 0 }
        }
    }
}

/// Chips + input in ONE bordered flow box — the web's PillInput:
/// existing values are chips with an x, the text field flows right
/// after the last chip inside the same border, and the border picks
/// up the accent while the field has focus. Adds/removes save per
/// action (the parent owns the API calls).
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

    @State private var query = ""
    @State private var matches: [PickOption] = []
    @State private var highlighted = 0
    @State private var searchTask: Task<Void, Never>?
    @FocusState private var inputFocused: Bool

    private var trimmed: String { query.trimmingCharacters(in: .whitespaces) }
    private var filtered: [PickOption] {
        matches.filter { opt in
            !selected.contains { $0.id == opt.id } &&
            !selected.contains { $0.name.lowercased() == opt.name.lowercased() }
        }
    }
    private var canCreate: Bool {
        onCreateNew != nil && trimmed.count >= 1 &&
            !filtered.contains { $0.name.lowercased() == trimmed.lowercased() }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            FlowLayout(spacing: 4) {
                ForEach(selected) { option in
                    HStack(spacing: 4) {
                        Text(option.name)
                            .font(DS.ui(12))
                            .foregroundStyle(tint == DS.pileSoft ? DS.pile : DS.accent)
                            .lineLimit(1)
                        Button("×") { onRemove(option) }
                            .font(DS.ui(12, weight: .bold))
                            .foregroundStyle(DS.muted)
                            .buttonStyle(.borderless)
                            .handPointer()
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(tint)
                    .clipShape(RoundedRectangle(cornerRadius: 2))
                }
                TextField(placeholder, text: $query)
                    .font(DS.ui(13.5))
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
                    .focused($inputFocused)
                    .frame(minWidth: 130, maxWidth: 240, alignment: .leading)
                    .onChange(of: focusSignal?.wrappedValue) { newValue in
                        if let newValue, newValue > 0 { inputFocused = true }
                    }
                    .onChange(of: inputFocused) { onFocusChange?($0) }
                    .onKeyPress(phases: .down) { press in
                        if press.key == .tab, let onTab {
                            onTab(press.modifiers.contains(.shift))
                            return .handled
                        }
                        if press.key == .downArrow {
                            highlighted = min(highlighted + 1, filtered.count - 1); return .handled
                        }
                        if press.key == .upArrow {
                            highlighted = max(highlighted - 1, 0); return .handled
                        }
                        if press.key == .return, filtered.indices.contains(highlighted) {
                            onAdd(filtered[highlighted]); query = ""; matches = []
                            return .handled
                        }
                        return .ignored
                    }
                    .onChange(of: query) { scheduleSearch() }
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 5)
            .background(DS.surface)
            .overlay(RoundedRectangle(cornerRadius: 3).stroke(inputFocused ? DS.accent : DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 3))

            if !filtered.isEmpty || canCreate {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(filtered.enumerated()), id: \.element.id) { idx, option in
                        Button {
                            onAdd(option); query = ""; matches = []
                        } label: {
                            HStack(spacing: 6) {
                                Text(option.name).font(DS.ui(13.5)).lineLimit(1)
                                if let sub = option.subtitle {
                                    Text(sub).font(DS.ui(11)).foregroundStyle(DS.muted)
                                }
                                Spacer()
                            }
                            .foregroundStyle(DS.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(idx == highlighted ? DS.accentSoft : Color.clear)
                            .overlay(alignment: .leading) {
                                if idx == highlighted {
                                    Rectangle().fill(DS.accent).frame(width: 2)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .focusable(false)
                        .handPointer()
                    }
                    if canCreate {
                        Button {
                            onCreateNew?(trimmed); query = ""; matches = []
                        } label: {
                            Text("+ \(trimmed)")
                                .font(DS.ui(13.5, weight: .medium))
                                .foregroundStyle(DS.accent)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 8).padding(.vertical, 4)
                        }
                        .buttonStyle(.plain)
                        .focusable(false)
                        .handPointer()
                    }
                }
                .background(DS.surface)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(DS.hairline, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 4))
            }
        }
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let q = trimmed
        guard q.count >= 3 else { matches = []; return }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            let results = await load(q)
            if Task.isCancelled { return }
            await MainActor.run { matches = results; highlighted = 0 }
        }
    }
}

/// Note body text: markdown rendered inline (bold/italic/links/code),
/// falling back to plain text when parsing fails. Serif, web parity.
struct NoteText: View {
    let text: String
    var size: CGFloat = 15

    var body: some View {
        // Paragraphs of inline markdown. One full-markdown
        // AttributedString in a List row could vanish when the row
        // was clicked/highlighted; per-paragraph inline rendering is
        // stable and looks the same.
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, paragraph in
                Text(inline(paragraph))
                    .font(DS.reading(size))
                    .foregroundStyle(DS.ink)
                    .lineSpacing(5)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private var paragraphs: [String] {
        text.components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    private func inline(_ paragraph: String) -> AttributedString {
        let key = ("inline:" + paragraph) as NSString
        if let hit = FlowTextCache.shared.object(forKey: key) as? FlowTextBox {
            return hit.value
        }
        let value = (try? AttributedString(
            markdown: paragraph,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(paragraph)
        FlowTextCache.shared.setObject(FlowTextBox(value), forKey: key)
        return value
    }
}
