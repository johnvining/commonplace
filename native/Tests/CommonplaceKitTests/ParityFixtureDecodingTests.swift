import XCTest
@testable import CommonplaceKit

/// U0 golden-fixture decoding: every payload in parity/golden (written by
/// server/scripts/export-fixtures.mjs from the deterministic seed) must
/// decode into the Kit models with the client's decoder. This is the
/// native half of the "golden fixtures decode on both sides" gate;
/// site/test/parityFixtures.test.tsx is the web half.
final class ParityFixtureDecodingTests: XCTestCase {
    private func goldenData(_ name: String) throws -> Data {
        // native/Tests/CommonplaceKitTests/<this file> -> repo root -> parity/golden
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // CommonplaceKitTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // native
            .deletingLastPathComponent() // repo root
        let url = root.appendingPathComponent("parity/golden/\(name)")
        return try Data(contentsOf: url)
    }

    private func decodeEnvelope<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
        try APIClient.makeDecoder().decode(APIEnvelope<T>.self, from: goldenData(name)).data
    }

    func testNotesRecentDecodesWithBCYear() throws {
        let notes = try decodeEnvelope("notes-recent.json", as: [Note].self)
        XCTAssertEqual(notes.count, 6)
        let long = try XCTUnwrap(notes.first { $0.title == "Parity Long Note" })
        XCTAssertEqual(long.year, -384)
        XCTAssertEqual(long.text?.split(separator: "\n").count, 14)
        XCTAssertEqual(long.work?.name, "Parity Poetics")
        let overdue = try XCTUnwrap(notes.first { $0.title == "Parity Overdue Review" })
        XCTAssertEqual(overdue.reviewCount, 2)
        XCTAssertNotNil(overdue.reviewDueAt)
        XCTAssertTrue(notes.contains { $0.title == nil || $0.title?.isEmpty == true },
                      "the empty seeded note should be in the recent list")
    }

    func testNoteLongDecodesFixedDates() throws {
        let notes = try decodeEnvelope("note-long.json", as: [Note].self)
        let note = try XCTUnwrap(notes.first)
        XCTAssertEqual(note.ideas?.first?.name, "Parity Idea")
        XCTAssertEqual(note.piles?.first?.name, "Piece: Parity Piece")
        XCTAssertEqual(note.people?.first?.name, "Aristotle")
        let created = try XCTUnwrap(note.createdAt)
        XCTAssertEqual(ISO8601DateFormatter().string(from: created), "2026-01-10T12:00:00Z")
    }

    func testImageNoteDecodesFilename() throws {
        let notes = try decodeEnvelope("note-image.json", as: [Note].self)
        XCTAssertEqual(notes.first?.images?.count, 1)
        XCTAssertTrue(notes.first?.images?.first?.hasSuffix("-parity-seed.jpg") == true)
    }

    func testWorkCreditedDecodesEditorsAndTranslators() throws {
        let work = try decodeEnvelope("work-credited.json", as: Work.self)
        XCTAssertEqual(work.name, "Parity Poetics")
        XCTAssertEqual(work.authors?.first?.name, "Aristotle")
        XCTAssertEqual(work.editors?.first?.name, "Parity Editor")
        XCTAssertEqual(work.translators?.first?.name, "Parity Translator")
        XCTAssertEqual(work.year, 2001)
        XCTAssertNotNil(work.summary)
    }

    func testAuthorAristotleDecodesBCYears() throws {
        let author = try decodeEnvelope("author-aristotle.json", as: Author.self)
        XCTAssertEqual(author.birth_year, -384)
        XCTAssertEqual(author.death_year, -322)
        XCTAssertEqual(author.usernames, ["aristotle"])
    }

    func testIdeaAndPileDecode() throws {
        let idea = try decodeEnvelope("idea-main.json", as: Idea.self)
        XCTAssertEqual(idea.name, "Parity Idea")
        XCTAssertEqual(idea.start_year, 2020)
        let pile = try decodeEnvelope("pile-main.json", as: Pile.self)
        XCTAssertEqual(pile.name, "Piece: Parity Piece")
    }

    func testPinsAndPendingOpDecode() throws {
        let pins = try decodeEnvelope("pins.json", as: [PinItem].self)
        XCTAssertEqual(pins.count, 2)
        XCTAssertEqual(Set(pins.map(\.type)), ["note", "pile"])
        XCTAssertTrue(pins.allSatisfy { $0.pinnedAt != nil })
        let op = try APIClient.makeDecoder().decode(PinSyncOp.self, from: goldenData("pin-pending-op.json"))
        XCTAssertEqual(op.op, "pin")
        XCTAssertEqual(op.type, "note")
        XCTAssertFalse(pins.contains { $0.id == op.id }, "a pending op must not already be confirmed")
    }

    func testRunningTimerDecodesOnPile() throws {
        let response = try decodeEnvelope("running-timer.json", as: RunningTimerResponse.self)
        let timer = try XCTUnwrap(response.timer)
        XCTAssertTrue(timer.key.hasPrefix("pile:"))
        XCTAssertEqual(timer.kind, "writing")
        XCTAssertEqual(timer.startedAt, "2026-01-15T09:00:00.000Z")
    }

    func testTimeEntriesDecode() throws {
        let entries = try decodeEnvelope("time-entries.json", as: [TimeEntry].self)
        XCTAssertEqual(entries.count, 1)
        XCTAssertEqual(entries.first?.kind, "reading")
        XCTAssertEqual(entries.first?.minutes, 45)
        XCTAssertEqual(entries.first?.pile?.name, "Piece: Parity Piece")
    }

    func testNickFixturesDecode() throws {
        let retired = try decodeEnvelope("nick-retired.json", as: NickLookup.self)
        XCTAssertEqual(retired.state, "retired")
        XCTAssertEqual(retired.retired, true)
        XCTAssertEqual(retired.name, "Parity Retired Note")
        XCTAssertNotNil(retired.retiredAt)
        let alias = try decodeEnvelope("nick-alias.json", as: NickLookup.self)
        XCTAssertEqual(alias.state, "alias")
        XCTAssertEqual(alias.mergedFrom, "Parity Merge Drop")
        XCTAssertNotNil(alias.work)
    }

    func testStatsDecode() throws {
        // GET /api/stats answers {success, data} without the usual envelope.
        let stats = try APIClient.makeDecoder().decode(StatsResponse.self, from: goldenData("stats.json"))
        XCTAssertEqual(stats.data?.notes, 6)
        XCTAssertEqual(stats.data?.authors, 4)
        XCTAssertEqual(stats.data?.works, 2)
        XCTAssertEqual(stats.data?.piles, 2)
    }
}
