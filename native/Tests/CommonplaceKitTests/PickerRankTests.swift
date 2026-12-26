import XCTest
@testable import CommonplaceKit

/// #607: picker ranking mirrors web Autocomplete #461 — exact
/// name, synonym, prefix, surname, word, rest — with a 25-row
/// rendered cap and exact-match create suppression.
final class PickerRankTests: XCTestCase {
    private func c(_ name: String, _ aliases: [String] = []) -> PickerRank.Candidate {
        PickerRank.Candidate(name: name, aliases: aliases)
    }

    func testRankOrderExactSynonymPrefixSurnameWordRest() {
        let candidates = [
            c("Zed Peirce"),              // rest
            c("Peirce, Charles"),         // surname
            c("Charles Peirce"),          // word
            c("Peirce"),                  // exact
            c("C. S. Peirce", ["Peirce"]), // exact synonym
            c("Peirce Jr."),              // prefix
        ]
        let order = PickerRank.rankedIndices(candidates, query: "peirce")
        // "Peirce, Charles" is a name-prefix match (rank 2);
        // both remaining Peirces are surname matches (rank 4,
        // stable in input order).
        XCTAssertEqual(order.map { candidates[$0].name }, [
            "Peirce", "C. S. Peirce", "Peirce, Charles", "Peirce Jr.",
            "Zed Peirce", "Charles Peirce",
        ])
    }

    func testRankIsStableAndEmptyQueryKeepsOrder() {
        let candidates = [c("Beta"), c("Alpha")]
        XCTAssertEqual(PickerRank.rankedIndices(candidates, query: ""), [0, 1])
        XCTAssertEqual(PickerRank.rankedIndices(candidates, query: "zzz"), [0, 1])
    }

    func testExactMatchSuppressesCreateByNameOrSynonym() {
        let candidates = [c("C. S. Peirce", ["Charles Sanders Peirce"])]
        XCTAssertTrue(PickerRank.hasExactMatch(candidates, query: "c. s. peirce"))
        XCTAssertTrue(PickerRank.hasExactMatch(candidates, query: "Charles Sanders Peirce"))
        XCTAssertFalse(PickerRank.hasExactMatch(candidates, query: "Charles Peirce"))
        XCTAssertFalse(PickerRank.hasExactMatch(candidates, query: ""))
    }

    func testVisibleCapIs25() {
        XCTAssertEqual(PickerRank.maxVisibleMatches, 25)
    }
}
