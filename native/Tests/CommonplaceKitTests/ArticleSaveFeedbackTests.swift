import XCTest
@testable import CommonplaceKit

/// #615: save feedback distinguishes an upgraded re-save from
/// a plain already-saved one, matching web wording.
final class ArticleSaveFeedbackTests: XCTestCase {
    private func article(
        outcome: String? = nil, upgraded: Bool? = nil,
        existed: Bool? = nil, fetchStatus: String? = nil
    ) -> Article {
        var a = Article(url: "https://example.com/x")
        a.outcome = outcome
        a.upgraded = upgraded
        a.existed = existed
        a.fetchStatus = fetchStatus
        return a
    }

    func testFeedbackWording() {
        XCTAssertEqual(articleSaveFeedback(article(outcome: "upgraded")).message,
                       "Upgraded the existing article.")
        XCTAssertEqual(articleSaveFeedback(article(upgraded: true, existed: true)).message,
                       "Upgraded the existing article.")
        XCTAssertFalse(articleSaveFeedback(article(outcome: "upgraded")).isError)
        XCTAssertEqual(articleSaveFeedback(article(outcome: "already-saved", existed: true)).message,
                       "Already in your queue.")
        XCTAssertEqual(articleSaveFeedback(article(outcome: "created")).message,
                       "Saved to read later.")
        let failed = articleSaveFeedback(article(outcome: "upgraded", fetchStatus: "failed"))
        XCTAssertTrue(failed.isError)
        XCTAssertTrue(failed.message.hasPrefix("Saved, but fetching"))
    }
}
