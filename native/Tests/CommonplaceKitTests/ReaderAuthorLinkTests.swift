import XCTest
@testable import CommonplaceKit

/// #599: reader byline author records link to /auth/:id; the
/// raw-byline fallback (no records) stays plain text.
final class ReaderAuthorLinkTests: XCTestCase {
    private func article(authors: [PopulatedRef]?, byline: String?) -> Article {
        var a = Article(url: "https://example.com/x")
        a.workAuthors = authors
        a.byline = byline
        return a
    }

    func testRecordsWithNamesLinkIndividually() {
        let a = article(authors: [
            PopulatedRef(id: "au1", name: "Jane Smith"),
            PopulatedRef(id: "au2", name: "John Doe"),
        ], byline: "Staff Writer")
        XCTAssertEqual(articleAuthorRecords(a).map(\.id), ["au1", "au2"])
        XCTAssertEqual(
            articleAuthorLinksMarkdown(articleAuthorRecords(a)),
            "[Jane Smith](commonplace://auth/au1), [John Doe](commonplace://auth/au2)")
    }

    func testNoRecordsFallsBackToPlainByline() {
        let a = article(authors: nil, byline: "Staff Writer")
        XCTAssertTrue(articleAuthorRecords(a).isEmpty)
        XCTAssertEqual(articleAuthorLine(a), "Staff Writer")
        let unnamed = article(authors: [PopulatedRef(id: "au9", name: nil)], byline: "Wire")
        XCTAssertTrue(articleAuthorRecords(unnamed).isEmpty)
        XCTAssertEqual(articleAuthorLine(unnamed), "Wire")
    }
}
