import CommonplaceKit
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif
#if os(macOS)
typealias UIImage = NSImage
typealias UIColor = NSColor
typealias UIFont = NSFont
#endif

/// One applied highlight mark in the rendered body.
struct BodyMark: Equatable {
    var range: NSRange
    var highlightId: String
    var noteId: String?
}

struct BuiltArticleBody {
    var attributed: NSAttributedString
    var plain: String
    var marks: [BodyMark]
    /// Footnote number -> its definition's range in the body.
    var footnoteDefinitions: [Int: NSRange] = [:]
    /// Footnote number -> its first reference's range in the body.
    var footnoteReferences: [Int: NSRange] = [:]
}

private let highlightIdKey = NSAttributedString.Key("ReaderHighlightID")

/// UTF-16 offset of a Character offset in `string`.
func utf16Offset(ofCharOffset offset: Int, in string: String, chars: [Character]? = nil) -> Int {
    let all = chars ?? Array(string)
    return all.prefix(offset).reduce(0) { $0 + String($1).utf16.count }
}

/// Character offset of a UTF-16 offset in `string`, clamped.
func charOffset(ofUTF16Offset offset: Int, in string: String) -> Int {
    let index = string.utf16.index(string.utf16.startIndex,
                                    offsetBy: max(0, offset),
                                    limitedBy: string.utf16.endIndex) ?? string.utf16.endIndex
    guard let charIndex = index.samePosition(in: string) else { return string.count }
    return string.distance(from: string.startIndex, to: charIndex)
}

/// Build the article body as one attributed string: the markdown
/// blocks through the Kit's block split and inline pass, in the
/// reading face at the web's 18/1.6 (17 on narrow screens), with
/// saved highlights marked #f6e27a / #66591c as on the web.
/// Overlapping marks are skipped rather than nested, as the web's
/// wrapRange does.
func buildArticleBody(markdown: String, highlights: [ArticleHighlight],
                      narrow: Bool, images: [String: UIImage] = [:],
                      bodyWidth: CGFloat = 640) -> BuiltArticleBody {
    let bodySize: CGFloat = narrow ? 17 : 18
    // Footnotes: references become superscript footnote links in
    // the body, definitions render as a smaller-type section at
    // the end (web safeMarkdown parity, #520/#521). Stored HTML
    // in the markdown becomes the markdown it means first, so
    // paragraph breaks and <sup> markers render instead of
    // showing as literal tags (#569).
    let footnotes = splitFootnotes(articleMarkdownCleaningHTML(markdown))
    let blocks = markdownBlocks(footnotes.body)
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
                color: UIColor = RDS.inkUI, mono: Bool = false) -> NSAttributedString {
        let parsed = markdownInline(text, linksFocusable: true, rewriteNicks: false)
        // The inline parser carries an image as its alt text with
        // an NSImageURL attribute; swap loaded images in as text
        // attachments and keep the alt text until one lands.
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
            let font: UIFont = isCode
                ? UIFont.monospacedSystemFont(ofSize: size * 0.88, weight: .regular)
                : RDS.readingUIFont(size, bold: isBold, italic: isItalic)
            var attributes: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: color,
            ]
            if let link = run.link {
                attributes[.link] = link
                if parseFootnoteLink(link) != nil {
                    // Footnote reference/backlink: a superscript
                    // number, never an underlined link.
                    attributes[.font] = RDS.readingUIFont(
                        size * 0.72, bold: isBold, italic: isItalic)
                    attributes[.baselineOffset] = size * 0.38
                    attributes[.foregroundColor] = RDS.inkUI
                } else {
                    // Links read by their underline, in ink like the text.
                    attributes[.foregroundColor] = RDS.inkUI
                    attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
                }
            }
            if intent?.contains(.strikethrough) ?? false {
                attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            output.append(NSAttributedString(string: segment, attributes: attributes))
        }
        if output.length == 0, !text.isEmpty {
            output.append(NSAttributedString(string: text, attributes: [
                .font: RDS.readingUIFont(size, bold: bold),
                .foregroundColor: color,
            ]))
        }
        return output
    }

    func appendBlock(_ segment: NSAttributedString, style: NSParagraphStyle) {
        if result.length > 0 {
            result.append(NSAttributedString(string: "\n\n", attributes: [
                .font: RDS.readingUIFont(bodySize),
                .foregroundColor: RDS.inkUI,
                .paragraphStyle: paragraphStyle(fontSize: bodySize, spacingAfter: 0),
            ]))
        }
        let styled = NSMutableAttributedString(attributedString: segment)
        styled.addAttribute(.paragraphStyle, value: style,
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
                    .font: RDS.readingUIFont(bodySize), .foregroundColor: RDS.inkUI,
                ]))
                segment.append(inline(item, size: bodySize))
            }
            appendBlock(segment, style: paragraphStyle(fontSize: bodySize, headIndent: 18))
        case .numberedList(let start, let items):
            let segment = NSMutableAttributedString()
            for (i, item) in items.enumerated() {
                if i > 0 { segment.append(NSAttributedString(string: "\n")) }
                segment.append(NSAttributedString(string: "\(start + i). ", attributes: [
                    .font: RDS.readingUIFont(bodySize), .foregroundColor: RDS.inkUI,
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
                .font: UIFont.monospacedSystemFont(ofSize: 14, weight: .regular),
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
                .font: RDS.readingUIFont(bodySize), .foregroundColor: RDS.mutedUI,
            ]), style: paragraphStyle(fontSize: bodySize))
        }
    }

    // Definitions section: separated, smaller type, each with a
    // backlink to its first reference when it has one.
    var footnoteDefinitionRanges: [Int: NSRange] = [:]
    if !footnotes.definitions.isEmpty {
        appendBlock(NSAttributedString(string: "— — —", attributes: [
            .font: RDS.readingUIFont(bodySize), .foregroundColor: RDS.mutedUI,
        ]), style: paragraphStyle(fontSize: bodySize))
        let noteSize = bodySize - 4
        for definition in footnotes.definitions {
            var text = "\(definition.number). \(definition.text)"
            if definition.hasReference {
                text += " [↩](\(footnoteLinkURL(.backToReference(definition.number)).absoluteString))"
            }
            let start = result.length + (result.length > 0 ? 2 : 0)
            appendBlock(
                inline(text, size: noteSize, color: RDS.mutedUI),
                style: paragraphStyle(fontSize: noteSize, spacingAfter: noteSize * 0.6))
            footnoteDefinitionRanges[definition.number] = NSRange(
                location: start, length: result.length - start)
        }
    }

    // First reference per definition, for backlink jumps.
    var footnoteReferenceRanges: [Int: NSRange] = [:]
    result.enumerateAttribute(
        .link, in: NSRange(location: 0, length: result.length)) { value, range, _ in
        guard let url = value as? URL,
              let link = parseFootnoteLink(url),
              case .definition(let n) = link,
              footnoteReferenceRanges[n] == nil else { return }
        footnoteReferenceRanges[n] = range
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
    return BuiltArticleBody(
        attributed: result, plain: plain, marks: marks,
        footnoteDefinitions: footnoteDefinitionRanges,
        footnoteReferences: footnoteReferenceRanges)
}

#if os(iOS)
/// The article body: one selectable, non-editable text view, so
/// selection can be observed and settled exactly as the web
/// reader settles it (debounced, then a highlight is created at
/// once). Tapping a mark with no selection opens its note.
struct ArticleBodyView: UIViewRepresentable {
    var built: BuiltArticleBody
    /// Increment to clear the current selection (after a create).
    var clearSelectionSignal: Int
    /// The word being read aloud right now (UTF-16 range into the
    /// rendered text), painted over the text storage in place so
    /// selection and layout never move.
    var currentWordRange: NSRange? = nil
    var onSettledSelection: (HighlightAnchor?) -> Void
    var onTapNote: (BodyMark) -> Void
    /// A tap on plain text while listening (UTF-16 offset).
    var onTapSeek: ((Int) -> Void)? = nil
    /// Increment after scrolling settles while audio is paused:
    /// the body then reports its first visible character so
    /// playback can resume from what is on screen.
    var scrollSyncSignal: Int = 0
    var onScrolledToCharacter: ((Int) -> Void)? = nil
    /// Current word's rect in window coordinates plus its
    /// fraction down the body, for the page scroll to follow.
    var onCurrentWordFrame: ((CGRect, CGFloat) -> Void)? = nil
    /// A footnote tap: scroll the page to this fraction of the body.
    var onJumpToFraction: ((CGFloat) -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> UITextView {
        let textView = UITextView()
        textView.delegate = context.coordinator
        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = false
        textView.backgroundColor = .clear
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        textView.linkTextAttributes = [
            .foregroundColor: RDS.inkUI,
            .underlineStyle: NSUnderlineStyle.single.rawValue,
        ]
        textView.attributedText = built.attributed
        let tap = UITapGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handleTap(_:)))
        tap.delegate = context.coordinator
        textView.addGestureRecognizer(tap)
        let touchObserver = TouchObserverRecognizer()
        touchObserver.delegate = context.coordinator
        touchObserver.onTouchCountChanged = { [weak coordinator = context.coordinator] count in
            coordinator?.touchesChanged(count)
        }
        textView.addGestureRecognizer(touchObserver)
        context.coordinator.textView = textView
        context.coordinator.appliedToken = ObjectIdentifier(built.attributed)
        return textView
    }

    func updateUIView(_ textView: UITextView, context: Context) {
        context.coordinator.parent = self
        let token = ObjectIdentifier(built.attributed)
        if context.coordinator.appliedToken != token {
            context.coordinator.appliedToken = token
            context.coordinator.appliedCurrentRange = nil
            context.coordinator.savedCurrentAttributes = []
            let selected = textView.selectedRange
            textView.attributedText = built.attributed
            // Keep the user's selection across mark re-renders.
            if selected.location != NSNotFound,
               selected.location + selected.length <= (built.attributed.length) {
                textView.selectedRange = selected
            }
        }
        context.coordinator.applyCurrentWord(textView)
        if context.coordinator.appliedScrollSyncSignal != scrollSyncSignal {
            context.coordinator.appliedScrollSyncSignal = scrollSyncSignal
            context.coordinator.reportFirstVisibleCharacter(textView)
        }
        if context.coordinator.appliedClearSignal != clearSelectionSignal {
            context.coordinator.appliedClearSignal = clearSelectionSignal
            if textView.selectedRange.length > 0 {
                textView.selectedRange = NSRange(location: textView.selectedRange.location, length: 0)
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView,
                      context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: ceil(size.height))
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: ArticleBodyView
        var appliedToken: ObjectIdentifier?
        var appliedClearSignal = 0
        weak var textView: UITextView?
        var appliedScrollSyncSignal = 0
        var appliedCurrentRange: NSRange?
        var savedCurrentAttributes: [(NSRange, [NSAttributedString.Key: Any])] = []
        private var settleTask: Task<Void, Never>?
        private var activeTouchCount = 0

        init(parent: ArticleBodyView) { self.parent = parent }

        // Highlight only once the selection is done. A timer
        // alone saved the first word of a long press before the
        // reader could drag the handles out (the web settles on
        // mouseup because a mouse selection is finished then;
        // an iOS touch selection usually is not). So: never
        // while a finger is down, then the selection must sit
        // unchanged for the whole settle delay, and the edit
        // menu's Highlight action settles it at once whenever
        // the reader is done sooner.
        private static let currentWordKey = NSAttributedString.Key("ReaderCurrentWord")

        /// Paint (or clear) the spoken-word highlight directly on
        /// the text storage. Attributes are saved per subrange and
        /// restored exactly, so a saved-note mark underneath a
        /// spoken word comes back yellow, and the user's selection
        /// is untouched (attribute runs only, same string).
        func applyCurrentWord(_ textView: UITextView) {
            // While a finger or selection is active, leave the
            // text storage alone: attribute edits can collapse
            // the selection, and the frame callback would yank
            // the scroll view mid-gesture (#513/#514).
            guard !listeningAutomationIsBlocked(
                activeTouches: activeTouchCount,
                selectionLength: textView.selectedRange.length)
            else { return }
            let storage = textView.textStorage
            var next = parent.currentWordRange
            if let range = next,
               range.location == NSNotFound || range.length == 0
                || range.location + range.length > storage.length {
                next = nil
            }
            if next == appliedCurrentRange {
                // Update passes arrive with scroll and player
                // ticks; reporting the same word every time made
                // auto-follow fight manual scrolling.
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

        private func reportCurrentWordFrame(_ textView: UITextView, range: NSRange) {
            guard let onCurrentWordFrame = parent.onCurrentWordFrame,
                  !listeningAutomationIsBlocked(
                      activeTouches: activeTouchCount,
                      selectionLength: textView.selectedRange.length)
            else { return }
            let layout = textView.layoutManager
            layout.ensureLayout(for: textView.textContainer)
            let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            var rect = layout.boundingRect(forGlyphRange: glyphs, in: textView.textContainer)
            rect.origin.x += textView.textContainerInset.left
            rect.origin.y += textView.textContainerInset.top
            let fraction = textView.bounds.height > 0
                ? rect.midY / textView.bounds.height : 0
            let windowRect = textView.convert(rect, to: nil)
            DispatchQueue.main.async { onCurrentWordFrame(windowRect, fraction) }
        }

        /// First visible character (UTF-16) near the top of the
        /// screen, for scroll-to-audio sync while paused.
        func reportFirstVisibleCharacter(_ textView: UITextView) {
            guard let onScrolledToCharacter = parent.onScrolledToCharacter,
                  !listeningAutomationIsBlocked(
                      activeTouches: activeTouchCount,
                      selectionLength: textView.selectedRange.length),
                  textView.textStorage.length > 0 else { return }
            let layout = textView.layoutManager
            layout.ensureLayout(for: textView.textContainer)
            let frameInWindow = textView.convert(textView.bounds, to: nil)
            let visibleTop = min(
                max(0, -frameInWindow.minY) + 24,
                max(0, textView.bounds.height - 1))
            var point = CGPoint(x: textView.bounds.midX, y: visibleTop)
            point.x -= textView.textContainerInset.left
            point.y -= textView.textContainerInset.top
            let index = layout.characterIndex(
                for: point, in: textView.textContainer,
                fractionOfDistanceBetweenInsertionPoints: nil)
            DispatchQueue.main.async { onScrolledToCharacter(index) }
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            if textView.selectedRange.length == 0 {
                applyCurrentWord(textView)
            }
            if activeTouchCount > 0 {
                settleTask?.cancel()
                return
            }
            scheduleSettle()
        }

        func touchesChanged(_ count: Int) {
            activeTouchCount = count
            if count > 0 {
                settleTask?.cancel()
            } else {
                if let textView, textView.selectedRange.length == 0 {
                    applyCurrentWord(textView)
                }
                scheduleSettle()
            }
        }

        private func scheduleSettle() {
            settleTask?.cancel()
            guard let textView else { return }
            let range = textView.selectedRange
            guard range.location != NSNotFound, range.length > 0 else { return }
            let started = Date()
            settleTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(selectionSettleDelay * 1_000_000_000))
                if Task.isCancelled { return }
                guard textView.selectedRange == range,
                      selectionIsReadyToSettle(
                          activeTouches: activeTouchCount,
                          selectionLength: range.length,
                          stableFor: Date().timeIntervalSince(started))
                else { return }
                settleNow(range: range)
            }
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

        /// The explicit "I am done" signal: Highlight at the head
        /// of the text menu, ahead of Copy and the rest.
        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange,
                      suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard range.length > 0 else { return UIMenu(children: suggestedActions) }
            let highlight = UIAction(title: "Highlight",
                                     image: UIImage(systemName: "highlighter")) { [weak self] _ in
                self?.settleNow(range: textView.selectedRange)
            }
            return UIMenu(children: [highlight] + suggestedActions)
        }

        @objc func handleTap(_ recognizer: UITapGestureRecognizer) {
            guard let textView = recognizer.view as? UITextView else { return }
            // A tap that ends a selection is not a mark tap.
            guard textView.selectedRange.length == 0 else { return }
            var location = recognizer.location(in: textView)
            location.x -= textView.textContainerInset.left
            location.y -= textView.textContainerInset.top
            let index = textView.layoutManager.characterIndex(
                for: location, in: textView.textContainer, fractionOfDistanceBetweenInsertionPoints: nil)
            let mark = parent.built.marks.first(where: {
                index >= $0.range.location && index < $0.range.location + $0.range.length
            })
            if decideMarkClick(
                hasHighlight: mark != nil,
                selectionCollapsed: textView.selectedRange.length == 0) == .openBar,
               let mark {
                parent.onTapNote(mark)
                return
            }
            // Otherwise a tap on a word seeks the audio there
            // (never on a link, and the selection was empty).
            if let onTapSeek = parent.onTapSeek,
               index < textView.textStorage.length,
               textView.textStorage.attribute(.link, at: index, effectiveRange: nil) == nil {
                onTapSeek(index)
            }
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            true
        }

        /// Footnote links jump within the article instead of
        /// opening a URL; a plain superscript goes nowhere.
        func textView(_ textView: UITextView, shouldInteractWith URL: URL,
                      in characterRange: NSRange,
                      interaction: UITextItemInteraction) -> Bool {
            guard let link = parseFootnoteLink(URL) else { return true }
            let target: NSRange?
            switch link {
            case .definition(let n): target = parent.built.footnoteDefinitions[n]
            case .backToReference(let n): target = parent.built.footnoteReferences[n]
            case .plainSuperscript: target = nil
            }
            if let target, let onJumpToFraction = parent.onJumpToFraction,
               let fraction = fraction(of: target, in: textView) {
                DispatchQueue.main.async { onJumpToFraction(fraction) }
            }
            return false
        }

        private func fraction(of range: NSRange, in textView: UITextView) -> CGFloat? {
            guard range.location != NSNotFound, textView.bounds.height > 0,
                  range.location + range.length <= textView.textStorage.length
            else { return nil }
            let layout = textView.layoutManager
            layout.ensureLayout(for: textView.textContainer)
            let glyphs = layout.glyphRange(forCharacterRange: range,
                                            actualCharacterRange: nil)
            var rect = layout.boundingRect(forGlyphRange: glyphs,
                                           in: textView.textContainer)
            rect.origin.y += textView.textContainerInset.top
            return min(max(rect.midY / textView.bounds.height, 0), 1)
        }
    }
}

/// Watches raw touches without ever claiming them, so the
/// coordinator knows while a finger is still down (long press,
/// handle drag) and never settles a selection mid-gesture.
final class TouchObserverRecognizer: UIGestureRecognizer {
    var onTouchCountChanged: ((Int) -> Void)?
    private var activeTouches = Set<UITouch>()

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        activeTouches.formUnion(touches)
        onTouchCountChanged?(activeTouches.count)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        activeTouches.subtract(touches)
        onTouchCountChanged?(activeTouches.count)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        activeTouches.subtract(touches)
        onTouchCountChanged?(activeTouches.count)
    }

    override func reset() {
        super.reset()
        if !activeTouches.isEmpty {
            activeTouches.removeAll()
            // UIKit can reset a recognizer after a cancelled
            // touch sequence; the coordinator must not keep a
            // stale finger-down count forever.
            onTouchCountChanged?(0)
        }
    }
}

#elseif os(macOS)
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
    /// A footnote click: scroll the page to this fraction of the body.
    var onJumpToFraction: ((CGFloat) -> Void)? = nil

        func makeCoordinator() -> Coordinator { Coordinator(parent: self) }
    
    func makeNSView(context: Context) -> NSTextView {
               let textView = NSTextView()
        textView.delegate = context.coordinator
        textView.isEditable = false
        textView.isSelectable = true
            textView.isRichText = true
        textView.drawsBackground = false
        textView.textContainerInset = .zero
            textView.textContainer?.lineFragmentPadding = 0
        textView.textContainer?.widthTracksTextView = true
        textView.isHorizontallyResizable = false
        textView.isVerticallyResizable = true
              textView.autoresizingMask = [.width]
        textView.linkTextAttributes = [.foregroundColor: RDS.inkUI, .underlineStyle: NSUnderlineStyle.single.rawValue]
        textView.textStorage?.setAttributedString(built.attributed)
        context.coordinator.textView = textView
        return textView
    }

        func updateNSView(_ textView: NSTextView, context: Context) {
            context.coordinator.parent = self
            if textView.string != built.plain {
                    textView.textStorage?.setAttributedString(built.attributed)
            }
            if context.coordinator.appliedClearSignal != clearSelectionSignal {
                  context.coordinator.appliedClearSignal = clearSelectionSignal
            textView.setSelectedRange(NSRange(location: 0, length: 0))
            }
        }

        func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSTextView, context: Context) -> CGSize? {
                  let width = proposal.width ?? 640
            guard let container = nsView.textContainer, let layoutManager = nsView.layoutManager else {
                        return CGSize(width: width, height: 0)
            }
            container.containerSize = NSSize(width: width, height: CGFloat.greatestFiniteMagnitude)
            layoutManager.ensureLayout(for: container)
                let rect = layoutManager.usedRect(for: container)
            return CGSize(width: width, height: ceil(rect.height))
        }

        final class Coordinator: NSObject, NSTextViewDelegate {
                var parent: ArticleBodyView
        weak var textView: NSTextView?
            var appliedClearSignal: Int
               private var settleTask: Task<Void, Never>?
            
                   init(parent: ArticleBodyView) {
                          self.parent = parent
                           self.appliedClearSignal = parent.clearSelectionSignal
                   }

                         func textViewDidChangeSelection(_ notification: Notification) {
                             guard let textView = notification.object as? NSTextView else { return }
                                         let range = textView.selectedRange()
                                         settleTask?.cancel()
                             guard range.location != NSNotFound, range.length > 0 else { return }
                                         settleTask = Task { [weak self] in
                                                            try? await Task.sleep(nanoseconds: 600_000_000)
                                                            guard !Task.isCancelled else { return }
                                                    self?.settleNow(range: range)
                                         }
                                                }

            /// Footnote links jump within the article instead of
            /// opening a URL; a plain superscript goes nowhere.
            func textView(_ textView: NSTextView, clickedOnLink link: Any,
                          at charIndex: Int) -> Bool {
                guard let url = link as? URL,
                      let footnote = parseFootnoteLink(url) else { return false }
                let target: NSRange?
                switch footnote {
                case .definition(let n): target = parent.built.footnoteDefinitions[n]
                case .backToReference(let n): target = parent.built.footnoteReferences[n]
                case .plainSuperscript: target = nil
                }
                if let target, let onJumpToFraction = parent.onJumpToFraction,
                   let fraction = fraction(of: target, in: textView) {
                    DispatchQueue.main.async { onJumpToFraction(fraction) }
                }
                return true
            }

            private func fraction(of range: NSRange, in textView: NSTextView) -> CGFloat? {
                guard let layout = textView.layoutManager,
                      let container = textView.textContainer,
                      range.location != NSNotFound,
                      range.location + range.length <= (textView.string as NSString).length
                else { return nil }
                layout.ensureLayout(for: container)
                let used = layout.usedRect(for: container)
                guard used.height > 0 else { return nil }
                let glyphs = layout.glyphRange(forCharacterRange: range,
                                                actualCharacterRange: nil)
                let rect = layout.boundingRect(forGlyphRange: glyphs, in: container)
                return min(max(rect.midY / used.height, 0), 1)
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
        }
        }
        #endif
