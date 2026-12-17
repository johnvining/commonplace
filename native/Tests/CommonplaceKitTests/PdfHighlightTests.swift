import CoreGraphics
import XCTest
@testable import CommonplaceKit

final class PdfHighlightTests: XCTestCase {
    func testDecodesTextAndInkHighlights() throws {
        let json = """
        [
          {"_id":"h1","note":"n1","work":"w1","page":4,
           "rects":[{"x":0.1,"y":0.2,"w":0.3,"h":0.02}],"quote":"Hello",
           "kind":"text","take":"My take","ideas":[{"_id":"i1","name":"Idea"}]},
          {"_id":"h2","note":"n2","work":"w1","page":4,
           "rects":[{"x":0.1,"y":0.2,"w":0.2,"h":0.1}],"quote":"",
           "kind":"ink","strokes":[{"points":[{"x":0.1,"y":0.2},{"x":0.3,"y":0.3}],"width":0.006}],
           "take":"Marginalia","piles":[{"_id":"p1","name":"Pile"}]}
        ]
        """
        let highlights = try APIClient.makeDecoder().decode(
            [PdfHighlight].self, from: Data(json.utf8))
        XCTAssertEqual(highlights.count, 2)
        XCTAssertEqual(highlights[0].ideas?.first?.name, "Idea")
        XCTAssertEqual(highlights[1].strokes?.first?.points.count, 2)
        XCTAssertEqual(highlights[1].take, "Marginalia")
    }

    func testNormalizedGeometryConvertsToPdfKitCoordinates() {
        let page = CGRect(x: 10, y: 20, width: 400, height: 600)
        let rect = pdfPageRect(PdfRect(x: 0.25, y: 0.1, w: 0.5, h: 0.2), pageBounds: page)
        XCTAssertEqual(rect, CGRect(x: 110, y: 440, width: 200, height: 120))
        XCTAssertEqual(
            pdfPagePoint(PdfPoint(x: 0.5, y: 0.25), pageBounds: page),
            CGPoint(x: 210, y: 470))
        let roundTrip = normalizedPdfPoint(CGPoint(x: 210, y: 470), pageBounds: page)
        XCTAssertEqual(roundTrip.x, 0.5, accuracy: 0.0001)
        XCTAssertEqual(roundTrip.y, 0.25, accuracy: 0.0001)
    }

    func testMergeLineRectsKeepsColumnsSeparate() {
        let merged = mergeLineRects([
            PdfRect(x: 0.1, y: 0.1, w: 0.1, h: 0.02),
            PdfRect(x: 0.21, y: 0.101, w: 0.1, h: 0.02),
            PdfRect(x: 0.6, y: 0.1, w: 0.1, h: 0.02),
        ])
        XCTAssertEqual(merged.count, 2)
        XCTAssertEqual(merged[0].w, 0.21, accuracy: 0.0001)
    }

    func testStrokeSimplifyBoundsAndSliverRules() {
        let points = [
            PdfPoint(x: 0.1, y: 0.1), PdfPoint(x: 0.1005, y: 0.1005),
            PdfPoint(x: 0.2, y: 0.2), PdfPoint(x: 0.3, y: 0.2),
        ]
        XCTAssertEqual(simplifyStroke(points).count, 3)
        let stroke = PdfStroke(points: points, width: 0.006)
        XCTAssertGreaterThan(strokeLength(points), 0.2)
        XCTAssertTrue(isUsableInkStroke(stroke))
        XCTAssertFalse(isUsableInkStroke(
            PdfStroke(points: [points[0], PdfPoint(x: 0.101, y: 0.101)], width: 0.006)))
        let bounds = strokeBoundsRect([stroke])
        XCTAssertEqual(bounds.x, 0.097, accuracy: 0.0001)
        XCTAssertEqual(bounds.w, 0.206, accuracy: 0.0001)
    }

    func testHighlightHitTestingUsesInkStrokesNotBounds() {
        let ink = PdfHighlight(
            _id: "ink", note: "n", page: 2,
            rects: [PdfRect(x: 0.1, y: 0.1, w: 0.6, h: 0.6)],
            quote: "", kind: "ink",
            strokes: [PdfStroke(
                points: [PdfPoint(x: 0.1, y: 0.1), PdfPoint(x: 0.7, y: 0.1)],
                width: 0.006)])
        XCTAssertEqual(highlightAtPoint([ink], page: 2, x: 0.4, y: 0.1)?._id, "ink")
        XCTAssertNil(highlightAtPoint([ink], page: 2, x: 0.4, y: 0.6))
    }

    func testCleanQuoteAndPinTextHelpers() {
        XCTAssertEqual(cleanPdfQuote("  river-\nbank  \u{FB01}sh , ok "), "riverbank fish, ok")
        let appended = appendPieceText(
            current: "First", quote: "Second", page: 3, previousPage: 2)
        XCTAssertEqual(appended.text, "First\n\np. 3 — Second")
        XCTAssertEqual(exciseAppended(appended.text, appended.appended), "First")
    }
}
