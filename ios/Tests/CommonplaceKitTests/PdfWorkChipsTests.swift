import XCTest
@testable import CommonplaceKit

final class PdfWorkChipsTests: XCTestCase {
    func testChipLabelDistinctSortedPages() {
        let anchors = [
            PdfNoteAnchor(pdfId: "p1", anchorId: "a2", page: 112),
            PdfNoteAnchor(pdfId: "p1", anchorId: "a1", page: 46),
            PdfNoteAnchor(pdfId: "p2", anchorId: "a3", page: 46),
        ]
        XCTAssertEqual(pdfChipLabel(anchors), "p. 46, 112")
        XCTAssertEqual(pdfChipLabel([anchors[1]]), "p. 46")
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
}
