import XCTest
@testable import CommonplaceKit

final class ListenPlaylistTests: XCTestCase {
    private func article(
        _ id: String,
        status: String?,
        state: String? = "unread",
        fetchStatus: String? = "ok",
        duration: Double? = nil
    ) -> Article {
        var a = Article(url: "https://example.com/\(id)")
        a._id = id
        a.state = state
        a.fetchStatus = fetchStatus
        a.tts = status.map { ArticleTtsSummary(status: $0, durationSeconds: duration) }
        return a
    }

    func testOnlyUnreadReadyArticlesInQueueOrder() {
        let input = [
            article("a", status: "ready", duration: 60),
            article("b", status: "rendering"),
            article("c", status: "ready", state: "archived"),
            article("d", status: nil),
            article("e", status: "ready", fetchStatus: "failed"),
            article("f", status: "ready", duration: 120),
            article("a", status: "ready", duration: 999),
        ]
        XCTAssertEqual(listenPlaylistArticles(input).map(\.id), ["a", "f"])
        XCTAssertEqual(listenPlaylistDurationSeconds(listenPlaylistArticles(input)), 180)
    }

    func testPolledOverrideCanMakeArticleReady() {
        let input = [article("a", status: "rendering")]
        let out = listenPlaylistArticles(input, audioOverrides: [
            "a": ArticleTtsSummary(status: "ready", durationSeconds: 42),
        ])
        XCTAssertEqual(out.map(\.id), ["a"])
        XCTAssertEqual(out.first?.tts?.durationSeconds, 42)
    }

    func testPolledOverrideCanRemoveStaleReadyArticle() {
        let input = [article("a", status: "ready")]
        let out = listenPlaylistArticles(input, audioOverrides: [
            "a": ArticleTtsSummary(status: "failed"),
        ])
        XCTAssertTrue(out.isEmpty)
    }
}
