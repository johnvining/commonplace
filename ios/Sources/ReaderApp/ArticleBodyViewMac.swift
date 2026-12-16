#if os(macOS)
import AppKit
import CommonplaceKit
import SwiftUI

/// The Mac twin of ArticleBodyView.swift: same attributed
/// body, same selection/highlight/current-word semantics, in
/// AppKit. The NSTextView does not scroll itself — it reports
/// its full text height and sits inside the page's SwiftUI
/// ScrollView exactly like the iOS UITextView, so the
/// reader's progress, restore and follow machinery is shared.

func buildArticleBody(markdown: String, highlights: [ArticleHighlight],
                      narrow: Bool, images: [String: ReaderImage] = [:],
                      bodyWidth: CGFloat = 640) -> BuiltArticleBody {
    let bodySize: CGFloat = narrow ? 17 : 18
    let blocks = markdownBlocks(markdown)
    let result = NSMutableAttributedString()

    func paragraphStyle(lineMultiple: CGFloat = 1.6, fontSize: CGFloat,
                        spacingAfter: CGFloat? = nil, spacingBefore: CGFloat = 0,
                        firstLineIndent: CGFloat = 0, headIndent: CGFloat = 0) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = fontSize * lineMultiple
        style.maximumLineHeight = fontSize * lineMultiple
        style.paragraphSpacing = spacingAfter ?? fontSize
        style.paragraphSpacingBefore = spacingBefore
        style.firstLineHeadIndent = firstLineIndent
        style.headIndent = headIndent
        return style
    }

    func inline(_ text: String, size: CGFloat, bold: Bool = false,
                color: NSColor = RDS.inkUI, mono: Bool = false) -> NSAttributedString {
        let parsed = markdownInline(text, linksFocusable: true, rewriteNicks: false)
        let bridged = NSAttributedString(parsed)
        var imageByStart: [Int: String] = [:]
        bridged.enumerateAttribute(
            NSAttributedString.Key("NSImageURL"),
            in: NSRange(location: 0, length: bridged.length)) { value, range, _ in
            if let url = value as? URL { imageByStart[range.location] = url.absoluteString }
            else if let string = value as? String { imageByStart[range.location] = string }
        }
        let output = NSMutableAttributedString()
        var utf16Cursor = 0
        for run in parsed.runs {
            let segment = String(parsed[run.range].characters)
            let segmentUTF16 = segment.utf16.count
            if let imageURL = imageByStart[utf16Cursor], let image = images[imageURL] {
                let attachment = NSTextAttachment()
                attachment.image = image
                let scale = image.size.width > 0 ? min(1, bodyWidth / image.size.width) : 1
                attachment.bounds = CGRect(
                    x: 0, y: 0,
                    width: image.size.width * scale,
                    height: image.size.height * scale)
                output.append(NSAttributedString(attachment: attachment))
                utf16Cursor += segmentUTF16
                continue
            }
            utf16Cursor += segmentUTF16
            if segment.isEmpty { continue }
            let intent = run.inlinePresentationIntent
            let isCode = mono || (intent?.contains(.code) ?? false)
            let isBold = bold || (intent?.contains(.stronglyEmphasized) ?? false)
            let isItalic = intent?.contains(.emphasized) ?? false
            let font: NSFont = isCode
                ? NSFont.monospacedSystemFont(ofSize: size * 0.88, weight: .regular)
                : RDS.readingNSFont(size, bold: isBold, italic: isItalic)
            var attributes: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: color,
            ]
            if let link = run.link {
                attributes[.link] = link
                attributes[.foregroundColor] = RDS.inkUI
                attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            }
            if intent?.contains(.strikethrough) ?? false {
                attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            output.append(NSAttributedString(string: segment, attributes: attributes))
        }
        if output.length == 0, !text.isEmpty {
            output.append(NSAttributedString(string: text, attributes: [
                .font: RDS.readingNSFont(size, bold: bold),
                .foregroundColor: color,
            ]))
        }
        return output
    }

    func appendBlock(_ segment: NSAttributedString, style: NSParagraphStyle) {
        if result.length > 0 {
            result.append(NSAttributedString(string: "\n\n", attributes: [
                .font: RDS.readingNSFont(bodySize),
                .foregroundColor: RDS.inkUI,
                .paragraphStyle: paragraphStyle(fontSize: bodySize, spacingAfter: 0),
            ]))
        }
        // Image paragraphs drop the fixed maximum line height
        // or the picture paints over the lines below it (the
        // closed iOS bug in articleMaximumLineHeight).
        var containsImage = false
        segment.enumerateAttribute(
            .attachment, in: NSRange(location: 0, length: segment.length)) { value, _, stop in
            if value != nil { containsImage = true; stop.pointee = true }
        }
        let effectiveStyle: NSParagraphStyle
        if let copy = style.mutableCopy() as? NSMutableParagraphStyle {
            copy.maximumLineHeight = CGFloat(articleMaximumLineHeight(
                textMaximum: Double(style.maximumLineHeight),
                containsImage: containsImage))
            effectiveStyle = copy
        } else {
            effectiveStyle = style
        }
        let styled = NSMutableAttributedString(attributedString: segment)
        styled.addAttribute(.paragraphStyle, value: effectiveStyle,
                            range: NSRange(location: 0, length: styled.length))
        result.append(styled)
    }

    for block in blocks {
        switch block {
        case .heading(let level, let text):
            let size: CGFloat = level <= 1 ? 26 : level == 2 ? 23 : 20
            appendBlock(inline(text, size: size, bold: true),
                        style: paragraphStyle(lineMultiple: 1.3, fontSize: size,
                                              spacingAfter: size * 0.5,
                                              spacingBefore: result.length == 0 ? 0 : size * 0.7))
        case .paragraph(let text):
            appendBlock(inline(text, size: bodySize),
                        style: paragraphStyle(fontSize: bodySize))
        case .bulletList(let items):
            let segment = NSMutableAttributedString()
            for (i, item) in items.enumerated() {
                if i > 0 { segment.append(NSAttributedString(string: "\n")) }
                segment.append(NSAttributedString(string: "• ", attributes: [
                    .font: RDS.readingNSFont(bodySize), .foregroundColor: RDS.inkUI,
                ]))
                segment.append(inline(item, size: bodySize))
            }
            appendBlock(segment, style: paragraphStyle(fontSize: bodySize, headIndent: 18))
        case .numberedList(let start, let items):
            let segment = NSMutableAttributedString()
            for (i, item) in items.enumerated() {
                if i > 0 { segment.append(NSAttributedString(string: "\n")) }
                segment.append(NSAttributedString(string: "\(start + i). ", attributes: [
                    .font: RDS.readingNSFont(bodySize), .foregroundColor: RDS.inkUI,
                ]))
                segment.append(inline(item, size: bodySize))
            }
            appendBlock(segment, style: paragraphStyle(fontSize: bodySize, headIndent: 18))
        case .blockquote(let text):
            appendBlock(inline(text, size: bodySize, color: RDS.mutedUI),
                        style: paragraphStyle(fontSize: bodySize,
                                              firstLineIndent: 16, headIndent: 16))
        case .code(let text):
            let segment = NSAttributedString(string: text, attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: 14, weight: .regular),
                .foregroundColor: RDS.inkUI,
                .backgroundColor: RDS.hoverUI,
            ])
            appendBlock(segment, style: paragraphStyle(lineMultiple: 1.45, fontSize: 14))
        case .table(let header, let rows):
            let lines = ([header] + rows).map { $0.joined(separator: " | ") }
            appendBlock(inline(lines.joined(separator: "\n"), size: 16),
                        style: paragraphStyle(fontSize: 16))
        case .thematicBreak:
            appendBlock(NSAttributedString(string: "— — —", attributes: [
                .font: RDS.readingNSFont(bodySize), .foregroundColor: RDS.mutedUI,
            ]), style: paragraphStyle(fontSize: bodySize))
        }
    }

    let plain = result.string
    let chars = Array(plain)
    var marks: [BodyMark] = []
    for highlight in highlights {
        guard let id = highlight._id, !highlight.text.isEmpty,
              let range = findHighlightRange(in: plain, highlight: highlight) else { continue }
        let start16 = utf16Offset(ofCharOffset: range.start, in: plain, chars: chars)
        let end16 = utf16Offset(ofCharOffset: range.end, in: plain, chars: chars)
        let nsRange = NSRange(location: start16, length: end16 - start16)
        if marks.contains(where: { NSIntersectionRange($0.range, nsRange).length > 0 }) { continue }
        result.addAttributes([
            .backgroundColor: RDS.markUI,
            highlightIdKey: id,
        ], range: nsRange)
        marks.append(BodyMark(range: nsRange, highlightId: id, noteId: highlight.noteId))
    }
    return BuiltArticleBody(attributed: result, plain: plain, marks: marks)
}

/// NSTextView that lets the enclosing SwiftUI ScrollView own
/// scrolling, and reports plain clicks (a mouse-up that ended
/// with no selection) separately from selection drags.
final class ReaderMacTextView: NSTextView {
    var onPlainClick: ((NSPoint) -> Void)?
    var onHighlightMenu: (() -> Void)?
    var onMouseDownChange: ((Bool) -> Void)?
    private var downAt: NSPoint?

    override func scrollWheel(with event: NSEvent) {
        if let scrollView = enclosingScrollView, scrollView.documentView !== self {
            scrollView.scrollWheel(with: event)
        } else {
            nextResponder?.scrollWheel(with: event)
        }
    }

    override func mouseDown(with event: NSEvent) {
        downAt = convert(event.locationInWindow, from: nil)
        onMouseDownChange?(true)
        super.mouseDown(with: event)
        onMouseDownChange?(false)
        let upAt = convert(event.locationInWindow, from: nil)
        if let downAt, hypot(upAt.x - downAt.x, upAt.y - downAt.y) < 4,
           selectedRange().length == 0 {
            onPlainClick?(upAt)
        }
        downAt = nil
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        if selectedRange().length > 0 {
            let item = NSMenuItem(title: "Highlight", action: #selector(highlightFromMenu), keyEquivalent: "")
            item.target = self
            menu.insertItem(item, at: 0)
            menu.insertItem(.separator(), at: 1)
        }
        return menu
    }

    @objc private func highlightFromMenu() { onHighlightMenu?() }
}

struct ArticleBodyView: NSViewRepresentable {
    var built: BuiltArticleBody
    var clearSelectionSignal: Int
    var currentWordRange: NSRange? = nil
    var onSettledSelection: (HighlightAnchor?) -> Void
    var onTapNote: (BodyMark) -> Void
    var onTapSeek: ((Int) -> Void)? = nil
    var scrollSyncSignal: Int = 0
    var onScrolledToCharacter: ((Int) -> Void)? = nil
    var onCurrentWordFrame: ((CGRect, CGFloat) -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeNSView(context: Context) -> ReaderMacTextView {
        let textView = ReaderMacTextView()
        textView.delegate = context.coordinator
        textView.isEditable = false
        textView.isSelectable = true
        textView.drawsBackground = false
        textView.textContainerInset = .zero
        textView.textContainer?.lineFragmentPadding = 0
        textView.textContainer?.widthTracksTextView = true
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.linkTextAttributes = [
            .foregroundColor: RDS.inkUI,
            .underlineStyle: NSUnderlineStyle.single.rawValue,
        ]
        textView.textStorage?.setAttributedString(built.attributed)
        textView.onPlainClick = { [weak coordinator = context.coordinator] point in
            coordinator?.handleClick(at: point)
        }
        textView.onHighlightMenu = { [weak coordinator = context.coordinator] in
            coordinator?.settleNow()
        }
        textView.onMouseDownChange = { [weak coordinator = context.coordinator] down in
            coordinator?.mouseChanged(down: down)
        }
        context.coordinator.textView = textView
        context.coordinator.appliedToken = ObjectIdentifier(built.attributed)
        return textView
    }

    func updateNSView(_ textView: ReaderMacTextView, context: Context) {
        context.coordinator.parent = self
        let token = ObjectIdentifier(built.attributed)
        if context.coordinator.appliedToken != token {
            context.coordinator.appliedToken = token
            context.coordinator.appliedCurrentRange = nil
            context.coordinator.savedCurrentAttributes = []
            let selected = textView.selectedRange()
            textView.textStorage?.setAttributedString(built.attributed)
            if selected.location != NSNotFound,
               selected.location + selected.length <= built.attributed.length {
                textView.setSelectedRange(selected)
            }
        }
        context.coordinator.applyCurrentWord(textView)
        if context.coordinator.appliedScrollSyncSignal != scrollSyncSignal {
            context.coordinator.appliedScrollSyncSignal = scrollSyncSignal
            context.coordinator.reportFirstVisibleCharacter(textView)
        }
        if context.coordinator.appliedClearSignal != clearSelectionSignal {
            context.coordinator.appliedClearSignal = clearSelectionSignal
            let selected = textView.selectedRange()
            if selected.length > 0 {
                textView.setSelectedRange(NSRange(location: selected.location, length: 0))
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: ReaderMacTextView,
                      context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0,
              let layout = nsView.layoutManager, let container = nsView.textContainer
        else { return nil }
        container.containerSize = NSSize(width: width, height: CGFloat.greatestFiniteMagnitude)
        layout.ensureLayout(for: container)
        let used = layout.usedRect(for: container)
        return CGSize(width: width, height: ceil(used.height))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: ArticleBodyView
        var appliedToken: ObjectIdentifier?
        var appliedClearSignal = 0
        weak var textView: ReaderMacTextView?
        var appliedScrollSyncSignal = 0
        var appliedCurrentRange: NSRange?
        var savedCurrentAttributes: [(NSRange, [NSAttributedString.Key: Any])] = []
        private var settleTask: Task<Void, Never>?
        private var mouseIsDown = false

        private static let currentWordKey = NSAttributedString.Key("ReaderCurrentWord")

        init(parent: ArticleBodyView) { self.parent = parent }

        func applyCurrentWord(_ textView: NSTextView) {
            guard let storage = textView.textStorage else { return }
            var next = parent.currentWordRange
            if let range = next,
               range.location == NSNotFound || range.length == 0
                || range.location + range.length > storage.length {
                next = nil
            }
            if next == appliedCurrentRange {
                if let next { reportCurrentWordFrame(textView, range: next) }
                return
            }
            storage.beginEditing()
            if let old = appliedCurrentRange, storage.length > 0,
               old.location + old.length <= storage.length {
                storage.removeAttribute(.backgroundColor, range: old)
                storage.removeAttribute(.foregroundColor, range: old)
                storage.removeAttribute(Self.currentWordKey, range: old)
                for (range, attributes) in savedCurrentAttributes
                where range.location + range.length <= storage.length {
                    storage.addAttributes(attributes, range: range)
                }
            }
            savedCurrentAttributes = []
            if let range = next {
                storage.enumerateAttributes(in: range) { attrs, sub, _ in
                    savedCurrentAttributes.append((sub, attrs))
                }
                storage.addAttributes([
                    .backgroundColor: RDS.accentUI,
                    .foregroundColor: RDS.backgroundUI,
                    Self.currentWordKey: true,
                ], range: range)
            }
            storage.endEditing()
            appliedCurrentRange = next
            if let next { reportCurrentWordFrame(textView, range: next) }
        }

        private func reportCurrentWordFrame(_ textView: NSTextView, range: NSRange) {
            guard let onCurrentWordFrame = parent.onCurrentWordFrame,
                  let layout = textView.layoutManager,
                  let container = textView.textContainer else { return }
            layout.ensureLayout(for: container)
            let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            var rect = layout.boundingRect(forGlyphRange: glyphs, in: container)
            rect.origin.x += textView.textContainerInset.width
            rect.origin.y += textView.textContainerInset.height
            let usedHeight = layout.usedRect(for: container).height
            let fraction = usedHeight > 0 ? rect.midY / usedHeight : 0
            // The shared follow logic reads top-down window
            // coordinates (UIKit); flip AppKit's bottom-up rect.
            let inWindow = textView.convert(rect, to: nil)
            let windowHeight = textView.window?.contentView?.bounds.height ?? inWindow.maxY
            let topDown = CGRect(x: inWindow.minX, y: windowHeight - inWindow.maxY,
                                 width: inWindow.width, height: inWindow.height)
            DispatchQueue.main.async { onCurrentWordFrame(topDown, fraction) }
        }

        func reportFirstVisibleCharacter(_ textView: NSTextView) {
            guard let onScrolledToCharacter = parent.onScrolledToCharacter,
                  let layout = textView.layoutManager,
                  let container = textView.textContainer,
                  (textView.textStorage?.length ?? 0) > 0 else { return }
            layout.ensureLayout(for: container)
            let visible = textView.visibleRect
            let usedHeight = layout.usedRect(for: container).height
            var point = NSPoint(x: textView.bounds.midX,
                                y: min(visible.minY + 24, max(0, usedHeight - 1)))
            point.x -= textView.textContainerInset.width
            point.y -= textView.textContainerInset.height
            let index = layout.characterIndex(
                for: point, in: container,
                fractionOfDistanceBetweenInsertionPoints: nil)
            DispatchQueue.main.async { onScrolledToCharacter(index) }
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            if mouseIsDown {
                settleTask?.cancel()
                return
            }
            scheduleSettle()
        }

        func mouseChanged(down: Bool) {
            mouseIsDown = down
            // The web settles a mouse selection on mouseup; the
            // 50ms beat lets the final selectedRange land first.
            scheduleSettle(delay: down ? nil : 0.05)
        }

        private func scheduleSettle(delay: Double? = nil) {
            settleTask?.cancel()
            if mouseIsDown { return }
            guard let textView else { return }
            let range = textView.selectedRange()
            guard range.location != NSNotFound, range.length > 0 else { return }
            let seconds = delay ?? 0.5
            settleTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                if Task.isCancelled || mouseIsDown { return }
                guard textView.selectedRange() == range else { return }
                settleNow(range: range)
            }
        }

        func settleNow() {
            guard let textView else { return }
            settleNow(range: textView.selectedRange())
        }

        private func settleNow(range: NSRange) {
            settleTask?.cancel()
            guard range.location != NSNotFound, range.length > 0 else { return }
            let built = parent.built
            let start = charOffset(ofUTF16Offset: range.location, in: built.plain)
            let end = charOffset(ofUTF16Offset: range.location + range.length, in: built.plain)
            let overlaps = built.marks.contains {
                NSIntersectionRange($0.range, range).length > 0
            }
            parent.onSettledSelection(makeSelectionAnchor(
                fullText: built.plain,
                range: HighlightRange(start: start, end: end),
                overlapsMark: overlaps))
        }

        func handleClick(at point: NSPoint) {
            guard let textView, let layout = textView.layoutManager,
                  let container = textView.textContainer else { return }
            var location = point
            location.x -= textView.textContainerInset.width
            location.y -= textView.textContainerInset.height
            let index = layout.characterIndex(
                for: location, in: container, fractionOfDistanceBetweenInsertionPoints: nil)
            if let mark = parent.built.marks.first(where: {
                index >= $0.range.location && index < $0.range.location + $0.range.length
            }), mark.noteId != nil {
                parent.onTapNote(mark)
                return
            }
            if let onTapSeek = parent.onTapSeek,
               let storage = textView.textStorage, index < storage.length,
               storage.attribute(.link, at: index, effectiveRange: nil) == nil {
                onTapSeek(index)
            }
        }
    }
}
#endif
