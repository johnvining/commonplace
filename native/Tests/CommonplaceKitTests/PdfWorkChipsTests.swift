import XCTest
@testable import CommonplaceKit

final class PdfWorkChipsTests: XCTestCase {
    func testChipLabelDistinctSortedPages() {
        let anchors = [
            PdfNoteAnchor(pdfId: "p1", anchorId: "a2", page: 112),
            PdfNoteAnchor(pdfId: "p1", anchorId: "a1", page: 46),
            PdfNoteAnchor(pdfId: "p2", anchorId: "a3", page: 46),
        ]
        XCTAssertEqual(pdfChipLabel(anchors), "Show in PDF · p. 46, 112")
        XCTAssertEqual(pdfChipLabel([anchors[1]]), "Show in PDF · p. 46")
    }

    /// Work detail payload additions (#479/#480), including a
    /// counts block; older payloads without them still decode.
    func testWorkDecodesPdfFields() throws {
        let json = """
        {"_id": "w1", "name": "Paper", "pdfCount": 2,
         "pdfAnchors": {"n1": [{"pdfId": "p1", "anchorId": "a1", "page": 46}]},
         "pdfNoteCounts": {"total": 10, "linked": 3}}
        """.data(using: .utf8)!
        let work = try APIClient.sharedDecoder.decode(Work.self, from: json)
        XCTAssertEqual(work.pdfCount, 2)
        XCTAssertEqual(work.pdfAnchors?["n1"]?.first?.page, 46)
        XCTAssertEqual(work.pdfAnchors?["n1"]?.first?.anchorId, "a1")
        XCTAssertEqual(work.pdfNoteCounts?.linked, 3)
        XCTAssertEqual(work.pdfNoteCounts?.unlinked, 7)

        let plain = try APIClient.sharedDecoder.decode(
            Work.self, from: #"{"_id": "w2", "name": "Plain"}"#.data(using: .utf8)!)
        XCTAssertNil(plain.pdfCount)
        XCTAssertNil(plain.pdfAnchors)
    }

    /// Note payload anchors (#509/#510): every note surface can
    /// render Show in PDF from the note itself, while older
    /// payloads without the field still decode as unanchored.
    func testNoteDecodesPdfAnchorsAndResolvedFallback() throws {
        let json = """
        {"_id": "n1", "title": "Anchored",
         "pdfAnchors": [
           {"pdfId": "p1", "anchorId": "a46", "page": 46},
           {"pdfId": "p2", "anchorId": "a90", "page": 90}
         ]}
        """.data(using: .utf8)!
        let note = try APIClient.sharedDecoder.decode(Note.self, from: json)
        XCTAssertEqual(note.pdfAnchors?.map(\.anchorId), ["a46", "a90"])
        XCTAssertEqual(note.resolvedPdfAnchors(explicit: []).first?.anchorId, "a46")

        let explicit = [PdfNoteAnchor(pdfId: "p9", anchorId: "ax", page: 3)]
        XCTAssertEqual(note.resolvedPdfAnchors(explicit: explicit), explicit)

        let plain = try APIClient.sharedDecoder.decode(
            Note.self, from: #"{"_id": "n2", "title": "Plain"}"#.data(using: .utf8)!)
        XCTAssertNil(plain.pdfAnchors)
        XCTAssertTrue(plain.resolvedPdfAnchors(explicit: []).isEmpty)
    }
}
