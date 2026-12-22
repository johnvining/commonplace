import XCTest
@testable import CommonplaceKit

final class PdfPassageSearchTests: XCTestCase {
    /// Server shape (pdfSearch.ts via note unified-search): a
    /// `type: "pdf"` item carrying pdfId/page/filename/snippet,
    /// the linked work, and the semantic flag (#484/#485).
    func testDecodesPdfPassageItem() throws {
        let json = """
        [
          {"type": "note", "score": 0.9, "item": {"_id": "n1", "text": "hello"}},
          {"type": "pdf", "score": 0.4, "item": {
              "_id": "chunk1", "pdfId": "pdf9", "page": 12,
              "filename": "paper.pdf", "snippet": "…the matched words…",
              "work": {"_id": "w1", "name": "Some Paper", "year": 2020,
                       "authors": [{"_id": "a1", "name": "Ada Lovelace"}]},
              "_semantic": true, "_hybridScore": 0.42
          }},
          {"type": "pdf", "score": 0.3, "item": {
              "_id": "chunk2", "pdfId": "pdf7", "page": 3,
              "filename": "orphan.pdf", "snippet": "no work linked",
              "work": null, "_semantic": false
          }}
        ]
        """.data(using: .utf8)!

        let items = try JSONDecoder().decode([UnifiedSearchItem].self, from: json)
        XCTAssertEqual(items.count, 3)
        XCTAssertNil(items[0].pdfPassage)

        let passage = try XCTUnwrap(items[1].pdfPassage)
        XCTAssertEqual(passage.pdfId, "pdf9")
        XCTAssertEqual(passage.page, 12)
        XCTAssertEqual(passage.filename, "paper.pdf")
        XCTAssertEqual(passage.snippet, "…the matched words…")
        XCTAssertEqual(passage.work?.id, "w1")
        XCTAssertEqual(passage.work?.name, "Some Paper")
        XCTAssertEqual(passage.work?.year, 2020)
        XCTAssertEqual(passage.work?.authors?.first?.name, "Ada Lovelace")
        XCTAssertTrue(passage.semantic)

        let orphan = try XCTUnwrap(items[2].pdfPassage)
        XCTAssertNil(orphan.work)
        XCTAssertFalse(orphan.semantic)
    }

    /// Mixed payload (#562): the wire `page` key is a String
    /// citation on note hits and an Int on pdf hits. The decode
    /// must survive the mix, keep the citation on the note, and
    /// keep the pdf page openable.
    func testMixedPageTypesDecode() throws {
        let json = """
        [
          {"type": "note", "score": 0.9, "item": {
              "_id": "n1", "text": "cited", "page": "Page: 86"}},
          {"type": "note", "score": 0.8, "item": {
              "_id": "n2", "text": "uncited", "page": ""}},
          {"type": "note", "score": 0.7, "item": {
              "_id": "n3", "text": "no page key"}},
          {"type": "pdf", "score": 0.4, "item": {
              "_id": "c1", "pdfId": "p1", "page": 17, "snippet": "s"}}
        ]
        """.data(using: .utf8)!

        let items = try JSONDecoder().decode([UnifiedSearchItem].self, from: json)
        XCTAssertEqual(items.count, 4)
        XCTAssertEqual(items[0].note?.page, "Page: 86")
        XCTAssertNil(items[0].item?.page)
        XCTAssertEqual(items[1].note?.page, "")
        XCTAssertNil(items[2].note?.page)
        XCTAssertNil(items[2].item?.notePage)
        XCTAssertEqual(items[3].pdfPassage?.page, 17)
        XCTAssertNil(items[3].item?.notePage)
        // Note hits never pose as passages, pdf hits never as notes.
        XCTAssertNil(items[0].pdfPassage)
        XCTAssertNil(items[3].note)
    }

    /// A pdf item missing its page must not pose as openable.
    func testPassageWithoutPageIsNil() throws {
        let json = """
        [{"type": "pdf", "item": {"_id": "c1", "pdfId": "p1"}}]
        """.data(using: .utf8)!
        let items = try JSONDecoder().decode([UnifiedSearchItem].self, from: json)
        XCTAssertNil(items.first?.pdfPassage)
    }
}
