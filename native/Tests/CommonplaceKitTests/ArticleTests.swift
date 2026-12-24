import XCTest
@testable import CommonplaceKit

/// Mirrors site/test/articleHighlights, articleText,
/// articleSelection, articleBookmarklet and
/// articlesBookmarkletSection tests case by case, plus the wire
/// shapes from server article controllers.
final class ArticleHighlightRangeTests: XCTestCase {
    private func slice(_ string: String, _ range: HighlightRange) -> String {
        String(Array(string)[range.start..<range.end])
    }

    func testFindsUniqueOccurrence() {
        let full = "The cat sat. The dog ran."
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "dog")), 17)
    }

    func testAbsentOrEmpty() {
        XCTAssertEqual(findHighlightIndex(in: "hello world", anchor: HighlightAnchor(text: "goodbye")), -1)
        XCTAssertEqual(findHighlightIndex(in: "hello world", anchor: HighlightAnchor(text: "")), -1)
        XCTAssertEqual(findHighlightIndex(in: "", anchor: HighlightAnchor(text: "hello")), -1)
    }

    func testDisambiguatesByPrefix() {
        let full = "alpha beta gamma. delta beta epsilon."
        let anchors = [HighlightAnchor(text: "beta", prefix: "delta ", suffix: ""),
                       HighlightAnchor(text: "beta", prefix: "alpha ", suffix: "")]
        XCTAssertEqual(findHighlightIndex(in: full, anchor: anchors[0]), 24)
        XCTAssertEqual(findHighlightIndex(in: full, anchor: anchors[1]), 6)
    }

    func testDisambiguatesBySuffix() {
        let full = "the bank of the river, the bank of England"
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "bank", suffix: " of England")), 27)
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "bank", suffix: " of the river")), 4)
    }

    func testPrefixAndSuffixTogether() {
        let full = "x marks the spot. y marks the spot. x marks the end."
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "marks", prefix: "x ", suffix: " the spot")), 2)
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "marks", prefix: "x ", suffix: " the end")), 38)
    }

    func testFallsBackToFirstWithNoContext() {
        let full = "one fish two fish"
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "fish")), 4)
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "fish", prefix: "no match ", suffix: " none")), 4)
    }

    func testMatchesAcrossWhitespaceAndMapsBack() {
        let full = "First line\n\n  second   part here."
        let range = findHighlightRange(in: full, anchor: HighlightAnchor(text: "line second part"))
        XCTAssertNotNil(range)
        XCTAssertEqual(slice(full, range!), "line\n\n  second   part")
    }

    func testFoldsCurlyQuotes() {
        let full = "He said \"hello\" and left."
        XCTAssertEqual(findHighlightIndex(in: full, anchor: HighlightAnchor(text: "\u{201C}hello\u{201D}")), 8)
    }

    func testRangeCoversExactlyTheHighlight() {
        let full = "aaa bbb ccc bbb ddd"
        let range = findHighlightRange(in: full, anchor: HighlightAnchor(text: "bbb", prefix: "ccc ", suffix: " ddd"))
        XCTAssertEqual(range, HighlightRange(start: 12, end: 15))
        XCTAssertEqual(slice(full, range!), "bbb")
    }
}

final class ArticlePlainTextTests: XCTestCase {
    func testEmptyForMissing() {
        XCTAssertEqual(markdownToPlainText(nil), ArticlePlainText(text: "", paragraphs: []))
        XCTAssertEqual(markdownToPlainText(""), ArticlePlainText(text: "", paragraphs: []))
    }

    func testSplitsParagraphs() {
        let result = markdownToPlainText("One para.\n\nSecond para\nspanning lines.")
        XCTAssertEqual(result.paragraphs, ["One para.", "Second para spanning lines."])
        XCTAssertEqual(result.text, "One para.\n\nSecond para spanning lines.")
    }

    func testStripsInlineMarkup() {
        let md = "# The Title\n\nA **bold** and *italic* [link](https://example.com) with `code` and ![alt](img.png) gone."
        XCTAssertEqual(markdownToPlainText(md).paragraphs,
                       ["The Title", "A bold and italic link with code and gone."])
    }

    func testStripsQuoteAndListMarkers() {
        XCTAssertEqual(markdownToPlainText("> quoted words\n\n- first\n- second\n\n1. numbered").paragraphs,
                       ["quoted words", "first second", "numbered"])
    }

    func testDropsRulesAndTableSeparators() {
        XCTAssertEqual(markdownToPlainText("| Name | Value |\n| --- | --- |\n| a | b |\n\n---\n\nAfter.").paragraphs,
                       ["Name, Value a, b", "After."])
    }

    func testImageURLsInOrder() {
        let md = "Text ![a](https://e.com/1.jpg) more ![](https://e.com/2.png \"T\") end [x](https://e.com/page)"
        XCTAssertEqual(markdownImageURLs(md), ["https://e.com/1.jpg", "https://e.com/2.png"])
        XCTAssertEqual(markdownImageURLs(nil), [])
    }

    func testCleanedArticleMarkdownStripsNewsletterCrap() {
        let md = """
        Hello world.

        [![a chart](https://substackcdn.com/img.png)](https://open.substack.com/pub/x/p/y)

        [Subscribe](https://x.substack.com/subscribe)

        Real paragraph with a [real link](https://example.com).

        [Share](https://x.substack.com/action/share)

        ![](https://x.substack.com/open?token=abc)

        The end.
        """
        let cleaned = cleanedArticleMarkdown(md)
        XCTAssertTrue(cleaned.contains("Hello world."))
        XCTAssertTrue(cleaned.contains("![a chart](https://substackcdn.com/img.png)"))
        XCTAssertFalse(cleaned.contains("open.substack.com"))
        XCTAssertFalse(cleaned.contains("[Subscribe]"))
        XCTAssertFalse(cleaned.contains("[Share]"))
        XCTAssertFalse(cleaned.contains("token=abc"))
        XCTAssertTrue(cleaned.contains("[real link](https://example.com)"))
        XCTAssertTrue(cleaned.contains("The end."))
        XCTAssertEqual(markdownImageURLs(cleaned), ["https://substackcdn.com/img.png"])
        XCTAssertEqual(cleanedArticleMarkdown("Keep [Subscribe](https://example.com) inline in a sentence."),
                       "Keep [Subscribe](https://example.com) inline in a sentence.")
    }

    /// Raw HTML image tags must become markdown images: the
    /// reader's inline parser otherwise prints the whole tag
    /// (src, long query and all) instead of the picture.
    func testCleanedArticleMarkdownConvertsHTMLImages() {
        let md = """
        Before.

        <img src="https://cdn.example.com/a/b.jpg?w=1456&q=80" alt="A lunar base">

        Between <img alt='chart [draft]' src='https://cdn.example.com/c.png'> inline.

        <img width="1" height="1">
        """
        let cleaned = cleanedArticleMarkdown(md)
        XCTAssertFalse(cleaned.contains("<img"))
        XCTAssertTrue(cleaned.contains("![A lunar base](https://cdn.example.com/a/b.jpg?w=1456&q=80)"))
        XCTAssertTrue(cleaned.contains("![chart (draft)](https://cdn.example.com/c.png)"))
        XCTAssertTrue(cleaned.contains("Between"))
        XCTAssertEqual(markdownImageURLs(cleaned),
                       ["https://cdn.example.com/a/b.jpg?w=1456&q=80",
                        "https://cdn.example.com/c.png"])
    }

    func testKeepsFencedCode() {
        XCTAssertEqual(markdownToPlainText("Before.\n\n```js\nconst x = 1\n```\n\nAfter.").paragraphs,
                       ["Before.", "const x = 1", "After."])
    }

    /// Footnotes in speech (web articleText.ts): reference
    /// numbers and legacy anchors are never spoken; definition
    /// text is read where the definitions sit, without its label.
    func testFootnotesAreSilentButDefinitionsRead() {
        let md = "A claim.[^1] Another.[1](#ipfootnote0) Legacy.[2](https://example.com/p#footnote-2-9)\n\n[^1]: The note text."
        XCTAssertEqual(markdownToPlainText(md).paragraphs,
                       ["A claim. Another. Legacy.", "The note text."])
    }
}

// MARK: - Footnotes (#520/#521, web safeMarkdown.ts)

final class FootnoteSplitTests: XCTestCase {
    func testBasicPairingAndNumberingByFirstReference() {
        let split = splitFootnotes(
            "Second first.[^b] Then first.[^a]\n\n[^a]: Note A.\n[^b]: Note B.")
        XCTAssertEqual(
            split.body,
            "Second first.[1](commonplace-footnote://fn/1) "
                + "Then first.[2](commonplace-footnote://fn/2)\n")
        XCTAssertEqual(split.definitions, [
            FootnoteDefinition(number: 1, label: "b", text: "Note B.", hasReference: true),
            FootnoteDefinition(number: 2, label: "a", text: "Note A.", hasReference: true),
        ])
    }

    func testUnpairedReferenceIsPlainSuperscript() {
        let split = splitFootnotes("A claim.[^1] No definition saved.")
        XCTAssertEqual(split.body,
                       "A claim.[1](commonplace-footnote://sup/1) No definition saved.")
        XCTAssertEqual(split.definitions, [])
    }

    func testOrphanDefinitionShowsWithoutReference() {
        let split = splitFootnotes("Body text.\n\n[^1]: An orphan note.")
        XCTAssertEqual(split.body, "Body text.\n")
        XCTAssertEqual(split.definitions, [
            FootnoteDefinition(number: 1, label: "1", text: "An orphan note.",
                               hasReference: false),
        ])
    }

    func testMultiparagraphDefinition() {
        let split = splitFootnotes(
            "A claim.[^1]\n\n[^1]: First para of the note.\n\n    Second para of the note.\n\nAfter.")
        XCTAssertEqual(split.definitions.first?.text,
                       "First para of the note.\n\nSecond para of the note.")
        XCTAssertTrue(split.body.contains("After."))
        XCTAssertFalse(split.body.contains("Second para"))
    }

    func testCodeUntouched() {
        let split = splitFootnotes("Use `[^1]` inline.\n\n```\n[^2]: not a note\n```")
        XCTAssertEqual(split.definitions, [])
        XCTAssertTrue(split.body.contains("`[^1]`"), split.body)
        XCTAssertTrue(split.body.contains("[^2]: not a note"), split.body)
    }

    func testLegacySubstackPairBecomesFootnote() {
        let md = [
            "A claim.[1](https://example.com/p/post#footnote-1-999) More text.",
            "",
            "[1](https://example.com/p/post#footnote-anchor-1-999)",
            "",
            "The substack note.",
        ].joined(separator: "\n")
        let split = splitFootnotes(md)
        XCTAssertTrue(
            split.body.contains("[1](commonplace-footnote://fn/1)"), split.body)
        XCTAssertFalse(split.body.contains("example.com/p/post#footnote"), split.body)
        XCTAssertEqual(split.definitions, [
            FootnoteDefinition(number: 1, label: "1", text: "The substack note.",
                               hasReference: true),
        ])
    }

    func testLegacyWordPressEndnotesPair() {
        let md = "A claim.[1](https://example.com/post/#_edn1) End.\n\n"
            + "[\\[1\\]](https://example.com/post/#_ednref1) The wordpress note."
        let split = splitFootnotes(md)
        XCTAssertTrue(
            split.body.contains("[1](commonplace-footnote://fn/1)"), split.body)
        XCTAssertEqual(split.definitions, [
            FootnoteDefinition(number: 1, label: "1", text: "The wordpress note.",
                               hasReference: true),
        ])
    }

    func testLegacyInstapaperMarkedDefinitionsPair() {
        let md = [
            "First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1)",
            "",
            "1.  [1.](#ipfootnote5)The first instapaper note.",
            "2.  [2.](#ipfootnote6)The second instapaper note.",
            "3.  [1](#ipfootnote0)",
            "4.  [2](#ipfootnote1)",
        ].joined(separator: "\n")
        let split = splitFootnotes(md)
        XCTAssertFalse(split.body.contains("ipfootnote"), split.body)
        XCTAssertEqual(split.definitions.map(\.text),
                       ["The first instapaper note.", "The second instapaper note."])
        XCTAssertEqual(split.definitions.map(\.hasReference), [true, true])
    }

    func testLegacyInstapaperUnmarkedStaysBodyWithSuperscript() {
        let split = splitFootnotes(
            "A claim.[1](#ipfootnote0)\n\nThe unmarked note paragraph.")
        XCTAssertTrue(
            split.body.contains("[1](commonplace-footnote://sup/1)"), split.body)
        XCTAssertTrue(split.body.contains("The unmarked note paragraph."))
        XCTAssertEqual(split.definitions, [])
    }

    func testTrailingNumberedListPairsOnlyWhenExact() {
        let exact = splitFootnotes([
            "First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1)",
            "",
            "1. First note text.",
            "",
            "2. Second note text.",
        ].joined(separator: "\n"))
        XCTAssertEqual(exact.definitions.map(\.text),
                       ["First note text.", "Second note text."])
        XCTAssertFalse(exact.body.contains("ipfootnote"), exact.body)

        let mismatch = splitFootnotes([
            "First claim.[1](#ipfootnote0) Second claim.[2](#ipfootnote1)",
            "",
            "1. Only one item.",
        ].joined(separator: "\n"))
        XCTAssertEqual(mismatch.definitions, [])
        XCTAssertTrue(mismatch.body.contains("1. Only one item."))
    }

    func testGenericDeadAnchorPairsWithMarkdownDefinition() {
        let split = splitFootnotes("A claim.[1](#footnote-1)\n\n[^1]: The note.")
        XCTAssertTrue(
            split.body.contains("[1](commonplace-footnote://fn/1)"), split.body)
        // A mismatched anchor number is not a footnote reference.
        let other = splitFootnotes("A claim.[1](#footnote-2)\n\n[^2]: The note.")
        XCTAssertTrue(other.body.contains("[1](#footnote-2)"), other.body)
        XCTAssertEqual(other.definitions.first?.hasReference, false)
    }

    func testFootnoteLinkRoundTrip() {
        for link in [FootnoteLink.definition(3), .plainSuperscript(3),
                     .backToReference(3)] {
            XCTAssertEqual(parseFootnoteLink(footnoteLinkURL(link)), link)
        }
        XCTAssertNil(parseFootnoteLink(URL(string: "https://example.com/fn/3")!))
    }
}

final class ArticleSelectionTests: XCTestCase {
    private func anchor(text: String = "a highlighted passage", prefix: String = "before ",
                        suffix: String = " after", overlaps: Bool = false) -> HighlightAnchor {
        HighlightAnchor(text: text, prefix: prefix, suffix: suffix, overlapsMark: overlaps)
    }

    func testCreatesForSettledSelection() {
        XCTAssertEqual(decideSelection(anchor(), state: SelectionState()), .create)
    }

    func testIgnoresNoneAndTooShort() {
        XCTAssertEqual(decideSelection(nil, state: SelectionState()), .ignore)
        XCTAssertEqual(decideSelection(anchor(text: "x"), state: SelectionState()), .ignore)
        XCTAssertEqual(decideSelection(anchor(text: "  "), state: SelectionState()), .ignore)
        XCTAssertEqual(decideSelection(anchor(text: "ab"), state: SelectionState()), .create)
    }

    func testAlreadyHighlighted() {
        XCTAssertEqual(decideSelection(anchor(), state: SelectionState(existingTexts: ["a highlighted passage"])),
                       .alreadyHighlighted)
        XCTAssertEqual(decideSelection(anchor(overlaps: true), state: SelectionState()), .alreadyHighlighted)
    }

    func testInFlightAndHandled() {
        let key = anchorKey(anchor())
        XCTAssertEqual(decideSelection(anchor(), state: SelectionState(savingKey: key)), .inFlight)
        XCTAssertEqual(decideSelection(anchor(), state: SelectionState(handledKey: key)), .handled)
    }

    func testFailedDoesNotAutoRetry() {
        let key = anchorKey(anchor())
        XCTAssertEqual(decideSelection(anchor(), state: SelectionState(failedKey: key)), .failed)
        XCTAssertEqual(decideSelection(anchor(text: "another passage"), state: SelectionState(failedKey: key)), .create)
    }

    func testSameTextDifferentPlaceBlockedByExisting() {
        let key = anchorKey(anchor())
        XCTAssertEqual(decideSelection(anchor(prefix: "elsewhere ", suffix: " later"),
                                       state: SelectionState(handledKey: key, existingTexts: ["a highlighted passage"])),
                       .alreadyHighlighted)
        XCTAssertEqual(decideSelection(anchor(text: "other words", prefix: "elsewhere "),
                                       state: SelectionState(handledKey: key)), .create)
    }

    // A highlight is created only once the selection is done:
    // no finger down, and the selection unchanged through the
    // settle delay, so dragging a handle never fires early.
    func testMarkClickAndHighlightBarActions() {
        XCTAssertEqual(decideMarkClick(hasHighlight: true, selectionCollapsed: true), .openBar)
        XCTAssertEqual(decideMarkClick(hasHighlight: true, selectionCollapsed: false), .ignore)
        XCTAssertEqual(decideMarkClick(hasHighlight: false, selectionCollapsed: true), .ignore)

        XCTAssertEqual(highlightBarAction(isNew: true), .undo)
        XCTAssertEqual(highlightBarAction(isNew: false), .delete)
        XCTAssertTrue(canUndoHighlightWithKeyboard(isNew: true))
        XCTAssertFalse(canUndoHighlightWithKeyboard(isNew: false))
    }

    func testSettleGateNeedsTouchUpAndStableSelection() {
        XCTAssertFalse(selectionIsReadyToSettle(activeTouches: 1, selectionLength: 20, stableFor: 60))
        XCTAssertFalse(selectionIsReadyToSettle(activeTouches: 0, selectionLength: 20, stableFor: 0.5))
        XCTAssertFalse(selectionIsReadyToSettle(activeTouches: 0, selectionLength: 0, stableFor: 60))
        XCTAssertTrue(selectionIsReadyToSettle(activeTouches: 0, selectionLength: 20, stableFor: selectionSettleDelay))
        XCTAssertTrue(selectionIsReadyToSettle(activeTouches: 0, selectionLength: 2, stableFor: selectionSettleDelay + 1))
        // #513/#514: while the reader is touching the article or
        // holds a selection, listening automation (word paint,
        // auto-follow, paused scroll-to-audio sync) must not
        // fight the gesture.
        XCTAssertTrue(listeningAutomationIsBlocked(activeTouches: 1, selectionLength: 0))
        XCTAssertTrue(listeningAutomationIsBlocked(activeTouches: 0, selectionLength: 12))
        XCTAssertFalse(listeningAutomationIsBlocked(activeTouches: 0, selectionLength: 0))
    }

    func testMakeSelectionAnchorTrimsAndContexts() {
        let full = "hello brave new world today"
        let anchor = makeSelectionAnchor(fullText: full,
                                         range: HighlightRange(start: 5, end: 16),
                                         overlapsMark: false)
        XCTAssertEqual(anchor?.text, "brave new")
        XCTAssertEqual(anchor?.prefix, "hello ")
        XCTAssertEqual(anchor?.suffix, " world today")
    }
}

final class ArticleBookmarkletTests: XCTestCase {
    func testSectionMode() {
        XCTAssertEqual(bookmarkletSectionMode(statusLoaded: true, tokenExists: true, newToken: "", managing: false), .compact)
        XCTAssertEqual(bookmarkletSectionMode(statusLoaded: true, tokenExists: false, newToken: "", managing: false), .expanded)
        XCTAssertEqual(bookmarkletSectionMode(statusLoaded: true, tokenExists: true, newToken: "cpsave_x", managing: false), .expanded)
        XCTAssertEqual(bookmarkletSectionMode(statusLoaded: true, tokenExists: true, newToken: "", managing: true), .expanded)
        XCTAssertEqual(bookmarkletSectionMode(statusLoaded: false, tokenExists: true, newToken: "", managing: false), .loading)
    }

    func testStatusLineNotUsedYet() {
        XCTAssertEqual(bookmarkletStatusLine(ArticleSaveTokenStatus()),
                       "Bookmarklet ready · not used yet")
    }

    func testBookmarkletShape() {
        let origin = "https://johnnyserv.example.ts.net:8446"
        let token = "cpsave_" + String(repeating: "a", count: 43)
        let href = buildSaveBookmarklet(origin: origin, token: token)
        XCTAssertTrue(href.hasPrefix("javascript:"))
        XCTAssertTrue(href.contains("\"\(origin)\""))
        XCTAssertTrue(href.contains("/api/article/save"))
        XCTAssertTrue(href.contains("X-Commonplace-Save-Token"))
        XCTAssertTrue(href.contains("\"\(token)\""))
        XCTAssertTrue(href.contains("location.href"))
        XCTAssertTrue(href.contains("readerPath"))
        for tag in ["script", "style", "link", "iframe", "noscript", "svg",
                    "form", "button", "input", "select", "textarea"] {
            XCTAssertTrue(href.contains(tag), tag)
        }
        XCTAssertTrue(href.contains("createTreeWalker"))
        XCTAssertTrue(href.contains("head meta"))
        XCTAssertTrue(href.contains("3500000"))
        XCTAssertTrue(href.contains("article,main,[role=main]"))
        XCTAssertFalse(href.lowercased().contains("</script"))
        let tricky = buildSaveBookmarklet(origin: "https://x.example/\"q\"", token: "cpsave_a\"b\\c")
        XCTAssertTrue(tricky.contains("\"https://x.example/\\\"q\\\"\""))
    }
}

final class ArticleAudioStatusTests: XCTestCase {
    func testViews() {
        XCTAssertEqual(articleAudioView(nil), .prepare)
        XCTAssertEqual(articleAudioView(ArticleTtsSummary(status: "none")), .prepare)
        XCTAssertEqual(articleAudioView(ArticleTtsSummary(status: "queued", mock: false)),
                       .preparing(label: "Preparing audio…"))
        XCTAssertEqual(articleAudioView(ArticleTtsSummary(status: "rendering", mock: true)),
                       .preparing(label: "Preparing mock audio…"))
        XCTAssertEqual(articleAudioView(ArticleTtsSummary(status: "ready", mock: false, durationSeconds: 1920)),
                       .ready(label: "Audio ready · 32 min"))
        XCTAssertEqual(articleAudioView(ArticleTtsSummary(status: "ready", mock: true, durationSeconds: 3900)),
                       .ready(label: "Mock audio ready · 1 hr 5 min"))
        XCTAssertEqual(articleAudioView(ArticleTtsSummary(status: "failed", error: "no key")),
                       .failed(label: "Retry audio", error: "no key"))
        XCTAssertTrue(ArticleTtsSummary(status: "rendering").isPreparing)
        XCTAssertFalse(ArticleTtsSummary(status: "ready").isPreparing)
    }

    func testWordMappingSkipsSpokenIntro() {
        func word(_ w: String, _ start: Double) -> APIClient.ArticleTtsWord {
            APIClient.ArticleTtsWord(w: w, start: start, end: start + 0.4, charStart: 0, charEnd: 0)
        }
        let spoken = ["By", "Jane", "Doe", "published", "in", "The", "Daily",
                      "Opening", "words", "start", "the", "article", "here", "now"]
        let words = spoken.enumerated().map { word($0.element, Double($0.offset)) }
        let body = "Jane Doe · The Daily\n\nOpening words start the article here now."
        let map = mapTtsWordsToBody(
            words: words,
            bodyText: body,
            introText: "By Jane Doe, published in The Daily.")
        XCTAssertTrue(map[0..<7].allSatisfy { $0 == nil })
        XCTAssertEqual(map[7]?.start, (body as NSString).range(of: "Opening").location)
        XCTAssertEqual(map[13]?.start, (body as NSString).range(of: "now").location)
    }

    func testWordMappingAndIndex() {
        func word(_ w: String, _ start: Double) -> APIClient.ArticleTtsWord {
            APIClient.ArticleTtsWord(w: w, start: start, end: start + 0.4, charStart: 0, charEnd: 0)
        }
        // Spoken text opens with the title; the body opens with
        // body words. The three-word anchor keeps title words off
        // the body's first words.
        let words = [word("My", 0), word("Title", 0.5), word("Hello,", 1),
                     word("wide", 1.5), word("world", 2), word("twenty", 2.5), word("friends.", 3)]
        let body = "Hello, wide world — 20 friends."
        let map = mapTtsWordsToBody(words: words, bodyText: body)
        XCTAssertNil(map[0])
        XCTAssertNil(map[1])
        XCTAssertEqual(map[2], HighlightRange(start: 0, end: 6))
        XCTAssertEqual(map[4], HighlightRange(start: 12, end: 17))
        // Expanded number has no body token; next word still lands.
        XCTAssertNil(map[5])
        XCTAssertNotNil(map[6])
        XCTAssertEqual(ttsWordIndexForBodyOffset(map, charOffset: 0), 2)
        XCTAssertEqual(ttsWordIndexForBodyOffset(map, charOffset: 13), 4)
        XCTAssertEqual(ttsWordIndex(words: words, at: 1.2), 2)
        XCTAssertEqual(ttsWordIndex(words: words, at: 2.6), 5)
        XCTAssertNil(ttsWordIndex(words: [], at: 1))
    }

    /// #467: a heading or pull quote can repeat the body's
    /// opening phrase and then diverge. The first triple match
    /// is the wrong copy; the anchor must test the words that
    /// follow and lock onto the copy that keeps matching.
    func testWordMappingSkipsDuplicateOpeningPhrase() {
        func word(_ w: String, _ start: Double) -> APIClient.ArticleTtsWord {
            APIClient.ArticleTtsWord(w: w, start: start, end: start + 0.4, charStart: 0, charEnd: 0)
        }
        let bodyWords = ["alpha", "beta", "gamma", "epsilon", "zeta", "eta", "theta"]
        let words = bodyWords.enumerated().map { word($0.element, Double($0.offset)) }
        // Heading repeats the first three words, then six other
        // words (past the walk's lookahead) before the real text.
        let body = "alpha beta gamma delta iota kappa lambda mu nu. "
            + bodyWords.joined(separator: " ")
        let map = mapTtsWordsToBody(words: words, bodyText: body)
        let realStart = (body as NSString).range(of: "epsilon").location
        XCTAssertEqual(map[3]?.start, realStart,
                       "epsilon must land on the real body copy, not after the heading")
        XCTAssertNotNil(map[6], "the walk must reach the end of the real copy")
    }

    /// #467 video case: curly quotes in the body but straight
    /// ones in the alignment, hyphenated words, a Chinese
    /// parenthetical, and the title's key phrase repeated deep
    /// in the article. The bio paragraph must map, and the
    /// first "conspiracy" must land on its first occurrence.
    func testWordMappingVideoOpening() {
        func word(_ w: String, _ start: Double) -> APIClient.ArticleTtsWord {
            APIClient.ArticleTtsWord(w: w, start: start, end: start + 0.4, charStart: 0, charEnd: 0)
        }
        let body = """
        Shijie Wang\u{2019}s piece won one a Grand Prize at the ChinaTalk Essay Contest. \
        We loved reading this piece on Chinese conspiracy theories and the governance \
        challenges they create. Shijie Wang is an open-source researcher and Deputy \
        Editor at The Jamestown Foundation\u{2019}s China Brief. He completed a \
        Master\u{2019}s in Public Policy at Georgetown University. Since last November, \
        a Douyin account Yang Dongtao \u{FF08}\u{6768}\u{4E1C}\u{9676}\u{FF09} has been posting short videos. \
        Much later, these movements have begun to merge with Chinese pseudo-history \
        conspiracy theories in online discourse today.
        """
        // Spoken: title first (straight quotes from the alignment),
        // then the body words as the synthesizer split them.
        var spokenText = "China's new age conspiracy theories and AI "
        spokenText += "Shijie Wang's piece won one a Grand Prize at the ChinaTalk Essay Contest. "
        spokenText += "We loved reading this piece on Chinese conspiracy theories and the governance challenges they create. "
        spokenText += "Shijie Wang is an open source researcher and Deputy Editor at The Jamestown Foundation's China Brief. "
        spokenText += "He completed a Master's in Public Policy at Georgetown University. "
        spokenText += "Since last November, a Douyin account Yang Dongtao has been posting short videos."
        let spokenWords = spokenText.split(separator: " ").map(String.init)
        let words = spokenWords.enumerated().map { word($0.element, Double($0.offset)) }
        let map = mapTtsWordsToBody(words: words, bodyText: body)

        func bodyOffset(of needle: String) -> Int {
            let chars = Array(body)
            let target = Array(needle)
            outer: for i in 0...(chars.count - target.count) {
                for k in 0..<target.count where chars[i + k] != target[k] { continue outer }
                return i
            }
            return -1
        }
        func spokenIndex(of w: String, after: Int = 0) -> Int {
            spokenWords[after...].firstIndex(of: w) ?? -1
        }
        // First body "conspiracy" (first paragraph), not the later one.
        let conspiracySpoken = spokenIndex(of: "conspiracy", after: 8)
        XCTAssertEqual(map[conspiracySpoken]?.start, bodyOffset(of: "conspiracy"))
        // Bio paragraph maps through curly quotes and the hyphen split.
        XCTAssertEqual(map[spokenIndex(of: "researcher")]?.start, bodyOffset(of: "researcher"))
        XCTAssertEqual(map[spokenIndex(of: "Georgetown")]?.start, bodyOffset(of: "Georgetown"))
        XCTAssertEqual(map[spokenIndex(of: "videos.")]?.start, bodyOffset(of: "videos"))
    }

    /// #467: server expansions turn one body token into several
    /// spoken words (years, percents, abbreviations). The walk
    /// must ride over the cluster and keep mapping after it.
    func testWordMappingRidesOverExpansions() {
        func word(_ w: String, _ start: Double) -> APIClient.ArticleTtsWord {
            APIClient.ArticleTtsWord(w: w, start: start, end: start + 0.4, charStart: 0, charEnd: 0)
        }
        let body = "In 2026 the U.S. share rose 12.5% at last, Dr. Lee wrote, and the trend held firm."
        let spokenWords = "In twenty twenty six the U S share rose twelve point five percent at last, Doctor Lee wrote, and the trend held firm."
            .split(separator: " ").map(String.init)
        let words = spokenWords.enumerated().map { word($0.element, Double($0.offset)) }
        let map = mapTtsWordsToBody(words: words, bodyText: body)
        let chars = Array(body)
        func bodyOffset(of needle: String) -> Int {
            let target = Array(needle)
            outer: for i in 0...(chars.count - target.count) {
                for k in 0..<target.count where chars[i + k] != target[k] { continue outer }
                return i
            }
            return -1
        }
        XCTAssertEqual(map[spokenWords.firstIndex(of: "share")!]?.start, bodyOffset(of: "share"))
        XCTAssertEqual(map[spokenWords.firstIndex(of: "Lee")!]?.start, bodyOffset(of: "Lee"))
        XCTAssertEqual(map[spokenWords.firstIndex(of: "firm.")!]?.start, bodyOffset(of: "firm"))
    }

    /// #467, mirror of the web description case: a spoken
    /// image description contains a phrase that also appears
    /// later in the body. Description words stay unmapped and
    /// the walk re-locks on the real next paragraph.
    func testWordMappingSkipsImageDescription() {
        func word(_ w: String, _ start: Double) -> APIClient.ArticleTtsWord {
            APIClient.ArticleTtsWord(w: w, start: start, end: start + 0.4, charStart: 0, charEnd: 0)
        }
        let body = "first paragraph words here now. second paragraph starts again "
            + "and later the river bends sharply toward the sea today."
        let spokenWords = ["first", "paragraph", "words", "here", "now",
                           "image", "a", "chart", "where", "the", "river", "bends",
                           "upward", "over", "time",
                           "second", "paragraph", "starts", "again", "and", "later",
                           "the", "river", "bends", "sharply", "toward", "the", "sea",
                           "today"]
        let words = spokenWords.enumerated().map { word($0.element, Double($0.offset)) }
        let map = mapTtsWordsToBody(words: words, bodyText: body)
        XCTAssertNotNil(map[4])
        XCTAssertTrue(map[5..<15].allSatisfy { $0 == nil },
                      "description words never map into the body")
        let chars = Array(body)
        func bodyOffset(of needle: String) -> Int {
            let target = Array(needle)
            outer: for i in 0...(chars.count - target.count) {
                for k in 0..<target.count where chars[i + k] != target[k] { continue outer }
                return i
            }
            return -1
        }
        XCTAssertEqual(map[15]?.start, bodyOffset(of: "second"))
        XCTAssertEqual(map[28]?.start, bodyOffset(of: "today"))
    }

    /// #467: an unspoken block in the body (caption, pull
    /// quote) longer than the lookahead used to end mapping
    /// for the rest of the article. After a run of misses the
    /// walk must lock on again at the next matching phrase.
    func testWordMappingReanchorsAfterUnspokenBlock() {
        func word(_ w: String, _ start: Double) -> APIClient.ArticleTtsWord {
            APIClient.ArticleTtsWord(w: w, start: start, end: start + 0.4, charStart: 0, charEnd: 0)
        }
        let spokenWords = (1...16).map { "w\($0)" }
        let words = spokenWords.enumerated().map { word($0.element, Double($0.offset)) }
        let junk = (1...8).map { "junk\($0)" }.joined(separator: " ")
        let body = spokenWords[0..<8].joined(separator: " ") + " " + junk + " "
            + spokenWords[8...].joined(separator: " ")
        let map = mapTtsWordsToBody(words: words, bodyText: body)
        XCTAssertNotNil(map[7], "words before the block still map")
        XCTAssertNotNil(map[15], "words after the block map again after re-anchoring")
        if let last = map[15] {
            let expected = (body as NSString).range(of: "w16").location
            XCTAssertEqual(last.start, expected)
        }
    }
}

final class ArticleDecodingTests: XCTestCase {
    func testListShapeAndMetaLine() throws {
        let json = """
        {"data":[{"_id":"a1","work":"w1","url":"https://example.com/x",
        "title":"Do Doomers Yearn For Mass Casualty Events?","byline":"SE Gyges",
        "siteName":"example.com","workOutlet":"Very Sane AI Newsletter",
        "readingMinutes":8,"wordCount":1600,"progress":0.25,
        "savedAt":"2026-12-15T12:00:00.000Z","fetchStatus":"ok",
        "tts":{"status":"ready","mock":false,"voiceId":"voice-1","voiceName":"Liam","voiceAge":30,"introText":"By SE Gyges.","durationSeconds":600,"positionSeconds":12},
        "highlightCount":2,"state":"unread","workName":"T","workYear":2026,
        "createdAt":"2026-12-15T12:00:00.000Z","updatedAt":"2026-12-15T12:00:00.000Z"}]}
        """
        let articles = try APIClient.makeDecoder().decode(
            APIEnvelope<[Article]>.self, from: Data(json.utf8)).data
        XCTAssertEqual(articles.count, 1)
        let a = articles[0]
        XCTAssertEqual(a.workId, "w1")
        XCTAssertEqual(a.tts?.voiceName, "Liam")
        XCTAssertEqual(a.tts?.introText, "By SE Gyges.")
        XCTAssertEqual(articleMetaLine(a),
                       "SE Gyges · Very Sane AI Newsletter · 8 min · saved Dec 15, 2026 · published 2026 · 2 highlights · voice Liam")
        XCTAssertEqual(articleQueueMetaLine(a),
                       "SE Gyges · Very Sane AI Newsletter · 8 min · 2 highlights · voice Liam")
    }

    func testMetaLinesPreferAuthorRecordNames() throws {
        // Linked author records beat the raw byline in both the
        // full and queue meta lines; byline stays the fallback
        // when no usable author name is attached (web parity).
        let json = """
        {"data":[{"_id":"a1","url":"https://example.com/x",
        "byline":"raw byline","siteName":"example.com","readingMinutes":5,
        "state":"unread",
        "workAuthors":[{"_id":"au1","name":"Jane Doe"},{"_id":"au2","name":"John Poe"},{"_id":"au3","name":null}]}]}
        """
        let a = try APIClient.makeDecoder().decode(
            APIEnvelope<[Article]>.self, from: Data(json.utf8)).data[0]
        XCTAssertEqual(articleQueueMetaLine(a), "Jane Doe, John Poe · example.com · 5 min")
        XCTAssertTrue(articleMetaLine(a).hasPrefix("Jane Doe, John Poe · example.com · 5 min"))
        var fallback = a
        fallback.workAuthors = [PopulatedRef(id: "au9", name: nil)]
        XCTAssertEqual(articleQueueMetaLine(fallback), "raw byline · example.com · 5 min")
        fallback.workAuthors = nil
        fallback.byline = nil
        XCTAssertNil(articleAuthorLine(fallback))
    }

    func testReadArticleLabelStates() {
        XCTAssertEqual(readArticleLabel(fetchStatus: "failed", wordCount: 900),
                       "Read article (no text yet)")
        XCTAssertEqual(readArticleLabel(fetchStatus: "ok", wordCount: 0),
                       "Read article (no text yet)")
        XCTAssertEqual(readArticleLabel(fetchStatus: nil, wordCount: nil),
                       "Read article (no text yet)")
        XCTAssertEqual(readArticleLabel(fetchStatus: "partial", wordCount: 900),
                       "Read article (partial text)")
        XCTAssertEqual(readArticleLabel(fetchStatus: "ok", wordCount: 900),
                       "Read article")
    }

    func testFullShapeWithPopulatedWorkAndHighlight() throws {
        let json = """
        {"data":{"_id":"a1","work":{"_id":"w1","name":"T"},"url":"https://e.com",
        "markdown":"# Hi","position":{"charOffset":42,"anchorText":"Opening words","source":"listen","updatedAt":"2026-12-15T12:00:00.000Z","progress":0.4,"positionSeconds":83,"derived":false},"highlights":[{"_id":"h1","note":"n1","text":"Hi",
        "createdAt":"2026-12-15T12:00:00.000Z"}],
        "workAuthors":[{"_id":"au1","name":"Jane"}],"state":null}}
        """
        let a = try APIClient.makeDecoder().decode(
            APIEnvelope<Article>.self, from: Data(json.utf8)).data
        XCTAssertEqual(a.workId, "w1")
        XCTAssertEqual(a.highlights?.first?.noteId, "n1")
        XCTAssertEqual(a.workAuthors?.first?.name, "Jane")
        XCTAssertEqual(a.position?.charOffset, 42)
        XCTAssertEqual(a.position?.anchorText, "Opening words")
        XCTAssertEqual(a.position?.source, "listen")
        XCTAssertEqual(a.position?.positionSeconds, 83)
        XCTAssertNil(a.state)
        XCTAssertFalse(a.isArchived)
    }

    func testHighlightResultAndPublicSave() throws {
        let json = "{\"data\":{\"highlight\":{\"_id\":\"h1\",\"note\":\"n1\",\"text\":\"x\"},\"existed\":true}}"
        let result = try APIClient.makeDecoder().decode(
            APIEnvelope<ArticleHighlightResult>.self, from: Data(json.utf8)).data
        XCTAssertEqual(result.existed, true)
        XCTAssertEqual(result.highlight?.noteId, "n1")

        let save = "{\"ok\":true,\"title\":\"T\",\"existed\":false,\"articleId\":\"a9\",\"readerPath\":\"/article/a9\"}"
        let pub = try APIClient.makeDecoder().decode(
            ArticlePublicSaveResult.self, from: Data(save.utf8))
        XCTAssertEqual(pub.ok, true)
        XCTAssertEqual(pub.articleId, "a9")
    }
}

