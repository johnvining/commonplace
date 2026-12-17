import XCTest
@testable import CommonplaceKit

final class ListenMarkTests: XCTestCase {
    private func words(_ spans: [(Double, Double)]) -> [APIClient.ArticleTtsWord] {
        spans.enumerated().map { i, span in
            APIClient.ArticleTtsWord(
                w: "w\(i)", start: span.0, end: span.1,
                charStart: i * 3, charEnd: i * 3 + 2)
        }
    }

    func testWindowIncludesOverlappingWordsOnly() {
        // 10 words, one per second: mark at t=25 with ±12s covers
        // words overlapping [13, 37] → indices 13...36 (word 37
        // starts at 37.5 in this fixture's second half).
        let ws = words((0..<50).map { (Double($0), Double($0) + 0.9) })
        XCTAssertEqual(listenMarkWordRange(words: ws, at: 25, window: 12), 13..<38)
    }

    func testMarkAtStartAndEndClamps() {
        let ws = words([(0, 1), (1, 2), (2, 3)])
        XCTAssertEqual(listenMarkWordRange(words: ws, at: 0, window: 12), 0..<3)
        XCTAssertEqual(listenMarkWordRange(words: ws, at: 2.5, window: 0.4), 2..<3)
    }

    func testNoWordsOrNoOverlapIsNil() {
        XCTAssertNil(listenMarkWordRange(words: [], at: 5))
        let ws = words([(0, 1), (10, 11)])
        XCTAssertNil(listenMarkWordRange(words: ws, at: 100, window: 12))
    }

    func testBodyRangeSpansMappedWords() {
        let mapping: [HighlightRange?] = [
            HighlightRange(start: 0, end: 5),
            nil,
            HighlightRange(start: 10, end: 16),
            HighlightRange(start: 17, end: 22),
        ]
        XCTAssertEqual(
            listenMarkBodyRange(mapping: mapping, wordRange: 0..<4),
            HighlightRange(start: 0, end: 22))
        XCTAssertEqual(
            listenMarkBodyRange(mapping: mapping, wordRange: 1..<3),
            HighlightRange(start: 10, end: 16))
        XCTAssertNil(listenMarkBodyRange(mapping: mapping, wordRange: 1..<2))
    }
}
