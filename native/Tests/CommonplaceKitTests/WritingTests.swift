import XCTest
@testable import CommonplaceKit

/// Writing model + pure-text parity with site/writingPure.ts
/// (its vitest cases, ported) and the server piece transforms.
final class WritingTests: XCTestCase {

    private func slice(_ s: String, _ from: Int, _ to: Int) -> String {
        (s as NSString).substring(with: NSRange(location: from, length: to - from))
    }

    func testHeadingsSkipFencesWithOffsets() {
        let md = "# Title\n\n## One\n\n```\n## not a heading\n```\n\n### Deep\n"
        let h = WritingText.parseHeadings(md)
        XCTAssertEqual(h.map { [$0.level, $0.text] as [AnyHashable] },
                       [[1, "Title"], [2, "One"], [3, "Deep"]])
        XCTAssertEqual(slice(md, h[1].offset, h[1].offset + 6), "## One")
    }

    func testMarkersFindOpenOnly() {
        let md = [
            "TODO: check this",
            "TK — verify the date",
            "- [ ] TODO: open box",
            "- [x] TODO: done box",
            "~~TK struck~~",
        ].joined(separator: "\n")
        let m = WritingText.parseMarkers(md)
        XCTAssertEqual(m.map(\.kind), ["TODO", "TK", "TODO"])
        XCTAssertEqual(m.first?.text, "check this")
    }

    func testFootnotesNumberingMissingOrphan() {
        let md = [
            "A claim.[^b] Another.[^1] Again.[^b] Missing.[^x]",
            "",
            "[^1]: First defined.",
            "[^b]: Bee note,",
            "    continued here.",
            "[^orphan]: Never referenced.",
            "",
            "```",
            "[^code] not a footnote",
            "```",
            "Inline `[^code]` neither.",
        ].joined(separator: "\n")
        let f = WritingText.parseFootnotes(md)
        XCTAssertEqual(f.refs.map { [$0.label, $0.number] as [AnyHashable] },
                       [["b", 1], ["1", 2], ["b", 1], ["x", 3]])
        let byLabel = Dictionary(uniqueKeysWithValues: f.definitions.map { ($0.label, $0) })
        XCTAssertEqual(byLabel["b"]?.number, 1)
        XCTAssertEqual(byLabel["b"]?.text, "Bee note,\ncontinued here.")
        XCTAssertEqual(byLabel["orphan"]?.orphan, true)
        XCTAssertEqual(byLabel["orphan"]?.number, 4)
        XCTAssertEqual(f.missing.count, 1)
        XCTAssertEqual(f.missing.first?.label, "x")
        XCTAssertEqual(f.missing.first?.number, 3)
        let one = try! XCTUnwrap(byLabel["1"])
        XCTAssertEqual(slice(md, one.textOffset, one.textOffset + 5), "First")
    }

    func testInsertFootnoteKeepsLabels() {
        let r = WritingText.insertFootnote("Hello world.\n\n[^7]: Seven.\n", at: 5)
        XCTAssertEqual(r.label, "8")
        XCTAssertTrue(r.text.contains("Hello[^8] world."))
        XCTAssertTrue(r.text.hasSuffix("[^8]: "))
        XCTAssertEqual(r.textOffset, (r.text as NSString).length)
        let empty = WritingText.insertFootnote("", at: 0)
        XCTAssertEqual(empty.text, "[^1]\n\n[^1]: ")
        let added = WritingText.addFootnoteDefinition("Text.[^x]", label: "x")
        XCTAssertEqual(added.text, "Text.[^x]\n\n[^x]: ")
    }

    func testDislikedPhrases() {
        XCTAssertEqual(WritingText.defaultDislikedPhrases.first, "quite")
        let text = "Quite so. It seems, on the one hand, quite-seeming."
        let hits = WritingText.findDislikedPhrases(text, phrases: WritingText.defaultDislikedPhrases)
        XCTAssertEqual(hits.map { slice(text, $0.from, $0.to) },
                       ["Quite", "seems", "on the one hand", "quite"])
        XCTAssertEqual(WritingText.findDislikedPhrases("seemingly acquitted",
                                                        phrases: ["seems", "quite"]), [])
        let flex = "on  the\none hand"
        XCTAssertEqual(WritingText.findDislikedPhrases(flex, phrases: ["one", "on the one hand"]),
                       [WritingText.TextMatch(from: 0, to: (flex as NSString).length,
                                              phrase: "on the one hand")])
        XCTAssertEqual(WritingText.normalizeDislikedPhrases(
            [" Quite ", "quite", "", "on   the one hand"]),
            ["Quite", "on the one hand"])
    }

    func testParseImagesRenderOnly() {
        let md = """
        Intro ![a cat](https://x.test/cat.png) done.
        ```
        ![fenced](https://x.test/no.png)
        ```
        ![](/img/local.png) and ![titled](pic.jpg "T")
        A [plain link](https://x.test) is not an image.
        """
        let images = WritingText.parseImages(md)
        XCTAssertEqual(images.map(\.src), [
            "https://x.test/cat.png", "/img/local.png", "pic.jpg"])
        XCTAssertEqual(images.map(\.alt), ["a cat", "", "titled"])
        XCTAssertEqual(images.map(\.line), [1, 5, 5])
        // Offsets land on the syntax in the source text.
        let ns = md as NSString
        for image in images {
            XCTAssertTrue(ns.substring(with: NSRange(
                location: image.offset, length: image.length)).hasPrefix("!["))
        }
        // Resolution: absolute passes through, relative hits the origin.
        let base = URL(string: "https://srv.test:3456/api")!
        XCTAssertEqual(WritingText.resolveImageURL(
            "https://x.test/cat.png", serverBase: base)?.absoluteString,
            "https://x.test/cat.png")
        XCTAssertEqual(WritingText.resolveImageURL(
            "/img/local.png", serverBase: base)?.absoluteString,
            "https://srv.test:3456/img/local.png")
        XCTAssertEqual(WritingText.resolveImageURL(
            "pic.jpg", serverBase: base)?.absoluteString,
            "https://srv.test:3456/pic.jpg")
    }

    func testImageLayoutOffsetMapping() {
        let md = "ab ![x](https://e.test/a.png) cd ![y](/b.png) ef"
        let layout = WritingText.ImageLayout(markdown: md)
        XCTAssertEqual(layout.images.count, 2)
        // Canonical anchors: syntax starts and ends.
        let first = layout.images[0], second = layout.images[1]
        XCTAssertEqual(layout.displayOffset(ofImage: 0), first.offset)
        XCTAssertEqual(layout.displayOffset(ofImage: 1),
                       second.offset - (first.length - 1))
        // Round-trip every canonical offset outside syntax interiors,
        // and every display offset.
        let total = (md as NSString).length
        for offset in 0...total {
            let inside = layout.images.contains {
                offset > $0.offset && offset < $0.offset + $0.length
            }
            if !inside {
                XCTAssertEqual(
                    layout.displayToCanonical(layout.canonicalToDisplay(offset)),
                    offset, "canonical offset \(offset)")
            }
        }
        let displayTotal = total - layout.images.reduce(0) { $0 + $1.length - 1 }
        for offset in 0...displayTotal {
            XCTAssertEqual(
                layout.canonicalToDisplay(layout.displayToCanonical(offset)),
                offset, "display offset \(offset)")
        }
        // Interior canonical offsets clamp to the attachment; text
        // after an image shifts by exactly the shrinkage.
        XCTAssertEqual(layout.canonicalToDisplay(first.offset + 2),
                       layout.displayOffset(ofImage: 0))
        XCTAssertEqual(layout.canonicalToDisplay(first.offset + first.length),
                       layout.displayOffset(ofImage: 0) + 1)
        // Ranges: a highlight spanning plain text keeps its span; a
        // zero-length caret after the image maps after the attachment.
        let span = NSRange(location: 0, length: 2)
        XCTAssertEqual(layout.canonicalRangeToDisplay(span), span)
        let caret = NSRange(location: first.offset + first.length, length: 0)
        XCTAssertEqual(layout.canonicalRangeToDisplay(caret).location,
                       layout.displayOffset(ofImage: 0) + 1)
        XCTAssertEqual(layout.displayRangeToCanonical(
            NSRange(location: layout.displayOffset(ofImage: 0) + 1, length: 0)).location,
            first.offset + first.length)
    }

    func testRepeatedWords() {
        let text = "Legions marched. The legions returned, and other legions waited."
        let hits = WritingText.findRepeatedWords(text)
        XCTAssertEqual(hits.map { slice(text, $0.from, $0.to) },
                       ["Legions", "legions", "legions"])
        XCTAssertEqual(hits.first?.count, 3)
        XCTAssertEqual(WritingText.findRepeatedWords(
            "McPhee wrote that it would change things, and McPhee was right about the things it changed."), [])
        XCTAssertEqual(WritingText.findRepeatedWords("The legions marched home."), [])
    }

    // MARK: Piece transforms

    private func makePiece() -> WritingPiece {
        var n = 0
        return WritingPiece.newPiece(
            now: Date(timeIntervalSince1970: 1_700_000_000),
            makeID: { n += 1; return "id\(n)" })
    }

    func testNewPieceShape() {
        let p = makePiece()
        XCTAssertEqual(p.title, "Untitled piece")
        XCTAssertEqual(p.draft?.name, "Main draft")
        XCTAssertEqual(p.draft?.text, "# Untitled piece\n\n")
        XCTAssertEqual(p.scraps.count, 1)
        XCTAssertEqual(p.effectivePileName, "Piece: Untitled piece")
    }

    func testFreezeDraftFreezesScrapsToo() {
        var p = makePiece()
        p.files[0].text = "draft body"
        p.files[1].text = "scrap body"
        var n = 100
        let frozen = p.freezingDraft(
            now: Date(timeIntervalSince1970: 1_700_100_000),
            makeID: { n += 1; return "f\(n)" })
        let next = try! XCTUnwrap(frozen)
        XCTAssertEqual(next.piece.draftVersion, 2)
        XCTAssertEqual(next.piece.draft?.text, "draft body")
        XCTAssertEqual(next.piece.scraps.map(\.text), ["scrap body"])
        XCTAssertEqual(next.piece.versions.count, 2)
        XCTAssertTrue(next.piece.versions.contains { $0.id == next.frozenDraftID && $0.text == "draft body" })
        XCTAssertTrue(next.piece.versions.contains { $0.name.hasPrefix("Scrap page v1") })
        // Exactly one editable draft after freezing.
        XCTAssertEqual(next.piece.files.filter { $0.kind == .draft }.count, 1)
    }

    func testRestoreSnapshotsFirst() {
        var p = makePiece()
        p.files[0].text = "current"
        p.files.append(WritingFile(id: "v1", kind: .version, name: "Old",
                                   text: "old text",
                                   createdAt: Date(timeIntervalSince1970: 1_600_000_000)))
        let restored = try! XCTUnwrap(p.restoring(
            versionID: "v1", now: Date(timeIntervalSince1970: 1_700_200_000),
            makeID: { "snap1" }))
        XCTAssertEqual(restored.draft?.text, "old text")
        XCTAssertEqual(restored.draftVersion, 2)
        XCTAssertTrue(restored.versions.contains {
            $0.id == "snap1" && $0.text == "current" && $0.name.contains("before restore")
        })
    }

    func testSendToScrap() {
        var p = makePiece()
        p.files[0].text = "keep\nmove me\nstay"
        let draft = try! XCTUnwrap(p.draft)
        let scrap = try! XCTUnwrap(p.scraps.first)
        let after = "keep\nstay"
        let next = try! XCTUnwrap(p.sendingToScrap(
            chunk: "move me", from: draft.id,
            sourceTextAfterRemoval: after, to: scrap.id))
        XCTAssertEqual(next.draft?.text, after)
        XCTAssertEqual(next.scraps.first?.text, "move me\n")
        // Second send separates with ---.
        let next2 = try! XCTUnwrap(next.sendingToScrap(
            chunk: "second", from: draft.id,
            sourceTextAfterRemoval: "keep", to: scrap.id))
        XCTAssertEqual(next2.scraps.first?.text, "move me\n\n---\n\nsecond\n")
    }

    func testExportMarkdown() {
        let p = makePiece()
        XCTAssertTrue(p.exportMarkdown.contains("<!-- file: Main draft (draft) -->"))
        XCTAssertEqual(p.exportFileName, "untitled-piece.md")
    }

    func testPieceCodableRoundTripISO() throws {
        let p = makePiece()
        let data = try JSONEncoder().encode(p)
        let json = String(decoding: data, as: UTF8.self)
        // Dates must ride as ISO strings, not reference-date numbers.
        XCTAssertTrue(json.contains("\"updatedAt\":\"2023-"), json)
        let decoded = try APIClient.sharedDecoder.decode(WritingPiece.self, from: data)
        XCTAssertEqual(decoded, p)
        // Server payload shape (toPiece): pileName may be absent.
        let server = """
        {"id":"abc","title":"T","status":"revising","draftVersion":3,
         "files":[{"id":"draft","kind":"draft","name":"Main draft","text":"hi",
                    "createdAt":"2026-12-23T10:00:00.000Z"}],
         "updatedAt":"2026-12-23T12:00:00.000Z"}
        """
        let fromServer = try APIClient.sharedDecoder.decode(
            WritingPiece.self, from: Data(server.utf8))
        XCTAssertEqual(fromServer.status, "revising")
        XCTAssertEqual(fromServer.draft?.text, "hi")
        XCTAssertNil(fromServer.pileName)
    }
}

final class BulletListTests: XCTestCase {
    func testToggleMakesAndUnmakes() {
        let text = "alpha\nbeta\ngamma"
        let all = NSRange(location: 0, length: (text as NSString).length)
        let made = WritingText.toggleBulletList(text, selection: all)
        XCTAssertEqual(made.text, "- alpha\n- beta\n- gamma")
        XCTAssertTrue(made.bulleted)
        let unmade = WritingText.toggleBulletList(made.text, selection:
            NSRange(location: 0, length: (made.text as NSString).length))
        XCTAssertEqual(unmade.text, text)
        XCTAssertFalse(unmade.bulleted)
    }

    func testMixedMakesFirstAndIndentKept() {
        let text = "- alpha\n  beta"
        let all = NSRange(location: 0, length: (text as NSString).length)
        XCTAssertEqual(WritingText.bulletListState(text, selection: all), .mixed)
        let made = WritingText.toggleBulletList(text, selection: all)
        XCTAssertEqual(made.text, "- alpha\n  - beta")
    }

    func testSelectionEndingAtLineStartLeavesThatLine() {
        let text = "alpha\nbeta"
        // Selects "alpha\n" only: beta stays plain.
        let sel = NSRange(location: 0, length: 6)
        let made = WritingText.toggleBulletList(text, selection: sel)
        XCTAssertEqual(made.text, "- alpha\nbeta")
        // Same words stay selected (web map): "alpha" + newline.
        XCTAssertEqual(made.selection, NSRange(location: 2, length: 6))
    }

    func testBlankLinesSkipped() {
        let text = "alpha\n\nbeta"
        let all = NSRange(location: 0, length: (text as NSString).length)
        XCTAssertEqual(WritingText.toggleBulletList(text, selection: all).text,
                       "- alpha\n\n- beta")
    }
}

final class MarkerRevealTests: XCTestCase {
    private func revealed(_ text: String, _ sel: NSRange) -> [WritingText.WritingMarker] {
        WritingText.revealedMarkers(in: text, selection: sel, focused: true)
    }

    func testListMarkerRules() {
        let text = "- alpha beta"
        // Cursor in item text: preview kept, nothing revealed.
        XCTAssertTrue(revealed(text, NSRange(location: 6, length: 0)).isEmpty)
        // At content start (right after "- "): still preview.
        XCTAssertTrue(revealed(text, NSRange(location: 2, length: 0)).isEmpty)
        // On the dash: raw reveals.
        XCTAssertEqual(revealed(text, NSRange(location: 0, length: 0)).map(\.kind), [.list])
        // Selection over item text only: preview kept.
        XCTAssertTrue(revealed(text, NSRange(location: 2, length: 5)).isEmpty)
        // Selection covering the dash: revealed.
        XCTAssertEqual(revealed(text, NSRange(location: 0, length: 3)).map(\.kind), [.list])
    }

    func testEmptyBulletAndCheckbox() {
        // A new empty bullet previews; caret at content start.
        let text = "- "
        XCTAssertTrue(revealed(text, NSRange(location: 2, length: 0)).isEmpty)
        let task = "- [ ] do it"
        XCTAssertTrue(revealed(task, NSRange(location: 6, length: 0)).isEmpty)
        // On the checkbox: revealed.
        XCTAssertEqual(revealed(task, NSRange(location: 3, length: 0)).map(\.kind), [.list])
    }

    func testHeadingQuoteInline() {
        let text = "## Title\n> quoted\nSome **bold** and *calm* text"
        // Heading text keeps preview; hash reveals.
        XCTAssertTrue(revealed(text, NSRange(location: 4, length: 0)).isEmpty)
        XCTAssertEqual(revealed(text, NSRange(location: 1, length: 0)).map(\.kind), [.heading])
        // Quote text vs marker.
        XCTAssertTrue(revealed(text, NSRange(location: 13, length: 0)).isEmpty)
        XCTAssertEqual(revealed(text, NSRange(location: 9, length: 0)).map(\.kind), [.quote])
        // Bold: inside word keeps, on ** reveals.
        let boldStart = (text as NSString).range(of: "**bold**").location
        XCTAssertTrue(revealed(text, NSRange(location: boldStart + 4, length: 0)).isEmpty)
        XCTAssertEqual(revealed(text, NSRange(location: boldStart + 1, length: 0)).map(\.kind), [.bold])
        // Italic opening mark reveals; unfocused never reveals.
        let itStart = (text as NSString).range(of: "*calm*").location
        XCTAssertEqual(revealed(text, NSRange(location: itStart, length: 0)).map(\.kind), [.italic])
        XCTAssertTrue(WritingText.revealedMarkers(
            in: text, selection: NSRange(location: 1, length: 0),
            focused: false).isEmpty)
    }

    func testWholeLineAndTokens() {
        let text = "---\n![alt](img.png) and [^1] ref\n[^1]: note text"
        // Rule line: anywhere on it reveals.
        XCTAssertEqual(revealed(text, NSRange(location: 1, length: 0)).map(\.kind), [.rule])
        // Image and footnote-ref tokens reveal on any character.
        let imgAt = (text as NSString).range(of: "![alt]").location
        XCTAssertEqual(revealed(text, NSRange(location: imgAt + 3, length: 0)).map(\.kind), [.image])
        let refAt = (text as NSString).range(of: "[^1] ref").location
        XCTAssertEqual(revealed(text, NSRange(location: refAt + 2, length: 0)).map(\.kind), [.footnoteRef])
        // Definition text keeps the widget; on the marker reveals.
        let defAt = (text as NSString).range(of: "[^1]:").location
        XCTAssertTrue(revealed(text, NSRange(location: defAt + 8, length: 0)).isEmpty)
        XCTAssertEqual(revealed(text, NSRange(location: defAt + 1, length: 0)).map(\.kind), [.footnoteDef])
    }
}
