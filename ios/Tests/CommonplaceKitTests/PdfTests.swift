import XCTest
@testable import CommonplaceKit

/// Ports of site/pdfReader.ts + site/pdfSelection.ts (web PDF
/// reader), for the native Mac Reader's PDFKit viewer.
final class PdfPureLogicTests: XCTestCase {
    func testPageClampAndInput() {
        XCTAssertEqual(clampPdfPage(0, pageCount: 10), 1)
        XCTAssertEqual(clampPdfPage(99, pageCount: 10), 10)
        XCTAssertEqual(clampPdfPage(3.6, pageCount: 10), 4)
        XCTAssertEqual(clampPdfPage(.nan, pageCount: 10), 1)
        XCTAssertEqual(parsePdfPageInput("12", pageCount: 40), 12)
        XCTAssertEqual(parsePdfPageInput(" p. 12 ", pageCount: 40), 12)
        XCTAssertEqual(parsePdfPageInput("99", pageCount: 40), 40)
        XCTAssertNil(parsePdfPageInput("xii", pageCount: 40))
        XCTAssertNil(parsePdfPageInput("", pageCount: 40))
    }

    func testPositionRoundTripAndGarbage() {
        XCTAssertEqual(pdfPositionKey("abc"), "commonplace-pdf-position:abc")
        XCTAssertEqual(parsePdfPosition(serializePdfPosition(7), pageCount: 20), 7)
        XCTAssertEqual(parsePdfPosition("5", pageCount: 20), 5)
        XCTAssertEqual(parsePdfPosition("garbage", pageCount: 20), 1)
        XCTAssertEqual(parsePdfPosition(nil, pageCount: 20), 1)
        XCTAssertEqual(parsePdfPosition(serializePdfPosition(99), pageCount: 20), 20)
    }

    func testCleanQuote() {
        XCTAssertEqual(cleanPdfQuote("The oﬃce on the river-\nbank  held , softly ."),
                       "The office on the riverbank held, softly.")
        XCTAssertEqual(cleanPdfQuote("a state- of the art"), "a state- of the art")
        XCTAssertEqual(cleanPdfQuote("non\u{00A0}breaking\u{00AD} and\u{200B}more"),
                       "non breaking andmore")
    }

    func testNormalizeDropsStraysAndMergesLineRuns() {
        let page = CGRect(x: 0, y: 0, width: 100, height: 200)
        // PDFKit bounds are bottom-left; lines near the top of
        // the page have high y. Two runs on one line merge; a
        // giant stray block and off-page rect drop.
        let rects = pdfRectsFromLineBounds([
            CGRect(x: 10, y: 180, width: 30, height: 8),
            CGRect(x: 41, y: 180, width: 20, height: 8),
            CGRect(x: 10, y: 160, width: 50, height: 8),
            CGRect(x: 0, y: 0, width: 100, height: 190),
            CGRect(x: 10, y: 300, width: 20, height: 8),
        ], pageBounds: page)
        XCTAssertEqual(rects.count, 2)
        XCTAssertEqual(rects[0].x, 0.1, accuracy: 0.0001)
        XCTAssertEqual(rects[0].y, 0.06, accuracy: 0.0001) // 1 - 188/200
        XCTAssertEqual(rects[0].w, 0.51, accuracy: 0.0001)
        XCTAssertEqual(rects[1].y, 0.16, accuracy: 0.0001)
    }

    func testHighlightAnnotationQuadrilateralPointsAreRelativeToBoundsOrigin() {
        let page = CGRect(x: 10, y: 20, width: 500, height: 700)
        let bounds = pdfHighlightAnnotationBounds(
            for: PdfRect(x: 0.12, y: 0.18, w: 0.76, h: 0.2),
            pageBounds: page)

        XCTAssertEqual(bounds.origin.x, 70, accuracy: 0.0001)
        XCTAssertEqual(bounds.origin.y, 454, accuracy: 0.0001)
        XCTAssertEqual(bounds.size.width, 380, accuracy: 0.0001)
        XCTAssertEqual(bounds.size.height, 140, accuracy: 0.0001)

        // PDFKit interprets quadrilateral points relative to the
        // annotation's bounds origin, not in absolute page points.
        let points = pdfHighlightQuadrilateralPoints(for: bounds)
        XCTAssertEqual(points.count, 4)
        XCTAssertEqual(points[0].x, 0, accuracy: 0.0001)
        XCTAssertEqual(points[0].y, 140, accuracy: 0.0001)
        XCTAssertEqual(points[1].x, 380, accuracy: 0.0001)
        XCTAssertEqual(points[1].y, 140, accuracy: 0.0001)
        XCTAssertEqual(points[2].x, 0, accuracy: 0.0001)
        XCTAssertEqual(points[2].y, 0, accuracy: 0.0001)
        XCTAssertEqual(points[3].x, 380, accuracy: 0.0001)
        XCTAssertEqual(points[3].y, 0, accuracy: 0.0001)
    }

    func testHighlightAtPointLaterWins() {
        let a = PdfHighlight(_id: "a", page: 2, rects: [PdfRect(x: 0.1, y: 0.1, w: 0.5, h: 0.05)])
        let b = PdfHighlight(_id: "b", page: 2, rects: [PdfRect(x: 0.2, y: 0.1, w: 0.5, h: 0.05)])
        XCTAssertEqual(pdfHighlightAtPoint([a, b], page: 2, x: 0.3, y: 0.12)?._id, "b")
        XCTAssertNil(pdfHighlightAtPoint([a, b], page: 3, x: 0.3, y: 0.12))
        XCTAssertNil(pdfHighlightAtPoint([a], page: 2, x: 0.9, y: 0.12))
    }

    func testPinAppendAndExcise() {
        let first = appendPdfPieceText(current: "", quote: " One ", page: 3, previousPage: nil)
        XCTAssertEqual(first.text, "One")
        XCTAssertEqual(first.appended, "")
        let second = appendPdfPieceText(current: first.text, quote: "Two", page: 3, previousPage: 3)
        XCTAssertEqual(second.text, "One\n\nTwo")
        XCTAssertEqual(second.appended, "\n\nTwo")
        let third = appendPdfPieceText(current: second.text, quote: "Three", page: 5, previousPage: 3)
        XCTAssertEqual(third.text, "One\n\nTwo\n\np. 5 — Three")
        XCTAssertEqual(excisePdfAppended(third.text, appended: third.appended), "One\n\nTwo")
        XCTAssertEqual(excisePdfAppended("One\n\nTwo\n\nTwo", appended: "\n\nTwo"), "One\n\nTwo")
        XCTAssertEqual(excisePdfAppended("One", appended: ""), "One")
    }

    func testGroupByNotePinOrder() {
        let h = [
            PdfHighlight(_id: "2", note: PopulatedRef(id: "n1"), page: 7, piece: 1),
            PdfHighlight(_id: "1", note: PopulatedRef(id: "n1"), page: 3, piece: 0),
            PdfHighlight(_id: "3", note: PopulatedRef(id: "n2"), page: 1, piece: 0),
        ]
        let groups = groupPdfHighlightsByNote(h)
        XCTAssertEqual(groups.map(\.note), ["n2", "n1"])
        XCTAssertEqual(groups[1].pieces.map(\._id), ["1", "2"])
    }

    func testPdfRecordDecoding() throws {
        let json = #"{"_id":"65f000000000000000000001","sha256":"abc","filename":"Book.pdf","size":12345,"pageCount":null,"works":["65f0000000000000000000aa"],"highlightCount":2,"createdAt":"2026-12-01T00:00:00.000Z"}"#
        let pdf = try APIClient.makeDecoder().decode(PdfFileRecord.self, from: Data(json.utf8))
        XCTAssertEqual(pdf.id, "65f000000000000000000001")
        XCTAssertEqual(pdf.filename, "Book.pdf")
        XCTAssertEqual(pdf.works?.first?.id, "65f0000000000000000000aa")
        XCTAssertNil(pdf.pageCount)
        let hl = #"{"_id":"h1","note":"65f0000000000000000000bb","page":4,"rects":[{"x":0.1,"y":0.2,"w":0.3,"h":0.02}],"quote":"Hi","color":"yellow","kind":"ocr","piece":1,"take":"T","ideas":[{"_id":"i1","name":"Mind"}],"piles":[]}"#
        let decoded = try APIClient.makeDecoder().decode(PdfHighlight.self, from: Data(hl.utf8))
        XCTAssertEqual(decoded.noteId, "65f0000000000000000000bb")
        XCTAssertEqual(decoded.ideas?.first?.name, "Mind")
        XCTAssertEqual(decoded.kind, "ocr")
    }

    /// The library titles/searches by Work name; it must be
    /// found in whichever shape the server sent — named refs
    /// under works, under workRecords, or split across both.
    func testWorkNameResolutionAcrossShapes() throws {
        let base = #""_id":"p1","sha256":"abc","filename":"w647005.pdf""#
        // Names only on works (populated refs), no workRecords.
        let a = try APIClient.makeDecoder().decode(
            PdfFileRecord.self,
            from: Data(#"{\#(base),"works":[{"_id":"w1","name":"Attention"}]}"#.utf8))
        XCTAssertEqual(a.displayWorkName, "Attention")
        XCTAssertEqual(a.workNames, ["Attention"])
        // Bare ids on works, names on workRecords (list endpoint).
        let b = try APIClient.makeDecoder().decode(
            PdfFileRecord.self,
            from: Data(#"{\#(base),"works":["w1"],"workRecords":[{"_id":"w1","name":"Attention"}]}"#.utf8))
        XCTAssertEqual(b.displayWorkName, "Attention")
        XCTAssertEqual(b.workNames, ["Attention"])
        // First ref unnamed everywhere; the named one still wins.
        let c = try APIClient.makeDecoder().decode(
            PdfFileRecord.self,
            from: Data(#"{\#(base),"works":["w1","w2"],"workRecords":[{"_id":"w2","name":"Attention"}]}"#.utf8))
        XCTAssertEqual(c.displayWorkName, "Attention")
        // No names anywhere: empty, so the row falls back to filename.
        let d = try APIClient.makeDecoder().decode(
            PdfFileRecord.self,
            from: Data(#"{\#(base),"works":["w1"]}"#.utf8))
        XCTAssertEqual(d.displayWorkName, "")
        XCTAssertEqual(d.workNames, [])
        XCTAssertEqual(d.resolvedWorkRefs.map(\.id), ["w1"])
    }

    func testWorkPdfMetadataDecodingAndChipLabel() throws {
        let json = """
        {"_id":"w1","name":"Attention","pdfCount":2,
         "pdfAnchors":{"n1":[
           {"pdfId":"pdf2","anchorId":"a7","page":46},
           {"pdfId":"pdf1","anchorId":"a1","page":46},
           {"pdfId":"pdf1","anchorId":"a2","page":112}]},
         "pdfNoteCounts":{"total":12,"linked":3}}
        """
        let work = try APIClient.makeDecoder().decode(Work.self, from: Data(json.utf8))

        XCTAssertEqual(work.pdfCount, 2)
        XCTAssertEqual(work.pdfNoteCounts?.total, 12)
        XCTAssertEqual(work.pdfNoteCounts?.linked, 3)
        XCTAssertEqual(work.pdfNoteCounts?.unlinked, 9)
        XCTAssertEqual(work.pdfAnchors(for: "n1").map(\.anchorId), ["a7", "a1", "a2"])
        XCTAssertEqual(pdfChipLabel(work.pdfAnchors(for: "n1")), "p. 46, 112")
        XCTAssertEqual(work.pdfAnchors(for: "missing"), [])
    }

    func testReaderPdfOpenRequestRoundTrip() {
        let anchor = PdfNoteAnchor(pdfId: "pdf 1", anchorId: "anchor/2", page: 46)
        let request = ReaderPdfOpenRequest(anchor: anchor)

        XCTAssertEqual(request.pdfId, "pdf 1")
        XCTAssertEqual(request.page, 46)
        XCTAssertEqual(request.highlightId, "anchor/2")
        XCTAssertEqual(ReaderPdfOpenRequest(url: request.url), request)
        XCTAssertEqual(
            ReaderPdfOpenRequest(url: URL(string: "commonplacereader://pdf/p1?page=0&highlight=")!),
            ReaderPdfOpenRequest(pdfId: "p1"))
        XCTAssertNil(ReaderPdfOpenRequest(url: URL(string: "commonplace://pdf/p1")!))
        XCTAssertNil(ReaderPdfOpenRequest(url: URL(string: "commonplacereader://article/a1")!))
        XCTAssertNil(ReaderPdfOpenRequest(url: URL(string: "commonplacereader://pdf/")!))
    }
}
