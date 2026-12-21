import XCTest
@testable import CommonplaceKit

// Silent auto-refresh decisions (#543/#544, SILENT-REFRESH.md):
// cadence, skip-while-busy, publish-only-on-change, defer when
// the focused row would vanish, and selection remapping by id.
final class SilentRefreshTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_700_000_000)

    func testIntervalInsideContractRange() {
        XCTAssertGreaterThanOrEqual(silentRefreshInterval, 30)
        XCTAssertLessThanOrEqual(silentRefreshInterval, 60)
    }

    func testContentSignatureStableAcrossKeyOrder() throws {
        // Same content decoded from differently-ordered JSON
        // must signature-equal, or every poll would republish.
        let a = try JSONDecoder().decode(
            Pile.self, from: Data(#"{"_id":"p1","name":"Novel"}"#.utf8))
        let b = try JSONDecoder().decode(
            Pile.self, from: Data(#"{"name":"Novel","_id":"p1"}"#.utf8))
        XCTAssertFalse(silentShouldPublish(
            old: silentContentSignature([a]), new: silentContentSignature([b])))
        let c = try JSONDecoder().decode(
            Pile.self, from: Data(#"{"_id":"p1","name":"Novel II"}"#.utf8))
        XCTAssertTrue(silentShouldPublish(
            old: silentContentSignature([a]), new: silentContentSignature([c])))
    }

    func testFirstCycleMayRunImmediately() {
        XCTAssertNil(silentRefreshBlock(context: SilentRefreshContext(), now: t0))
    }

    func testCadenceBlocksUntilIntervalElapses() {
        let ctx = SilentRefreshContext(lastRunAt: t0)
        XCTAssertEqual(
            silentRefreshBlock(context: ctx, now: t0.addingTimeInterval(44)),
            .tooSoon)
        XCTAssertNil(
            silentRefreshBlock(context: ctx, now: t0.addingTimeInterval(45)))
    }

    func testCustomIntervalRespected() {
        let ctx = SilentRefreshContext(lastRunAt: t0)
        XCTAssertNil(silentRefreshBlock(
            context: ctx, now: t0.addingTimeInterval(31), interval: 30))
    }

    func testUserWorkBlocksCycle() {
        XCTAssertEqual(silentRefreshBlock(
            context: SilentRefreshContext(isEditing: true), now: t0),
            .editingInProgress)
        XCTAssertEqual(silentRefreshBlock(
            context: SilentRefreshContext(isConfirming: true), now: t0),
            .confirmationOpen)
        XCTAssertEqual(silentRefreshBlock(
            context: SilentRefreshContext(isPicking: true), now: t0),
            .pickerOpen)
        XCTAssertEqual(silentRefreshBlock(
            context: SilentRefreshContext(hasTextSelection: true), now: t0),
            .textSelectionActive)
        XCTAssertEqual(silentRefreshBlock(
            context: SilentRefreshContext(surfaceIsActive: false), now: t0),
            .inactiveSurface)
    }

    func testInactiveWinsOverCadence() {
        let ctx = SilentRefreshContext(surfaceIsActive: false, lastRunAt: t0)
        XCTAssertEqual(
            silentRefreshBlock(context: ctx, now: t0), .inactiveSurface)
    }

    func testPublishOnlyOnChange() {
        XCTAssertFalse(silentShouldPublish(old: [1, 2], new: [1, 2]))
        XCTAssertTrue(silentShouldPublish(old: [1, 2], new: [1, 3]))
        XCTAssertTrue(silentShouldPublish(old: "a", new: "b"))
        XCTAssertFalse(silentShouldPublish(old: Optional<Int>.none, new: nil))
    }

    func testDeferWhenFocusedRowWouldVanish() {
        XCTAssertTrue(silentWouldRemoveFocused(
            focusedId: "b", newIds: ["a", "c"]))
        XCTAssertFalse(silentWouldRemoveFocused(
            focusedId: "b", newIds: ["a", "b", "c"]))
        XCTAssertFalse(silentWouldRemoveFocused(
            focusedId: nil, newIds: []))
    }

    func testSelectionRemapsById() {
        let old = ["a", "b", "c", "d"]
        // Survives: same id, wherever it moved.
        XCTAssertEqual(silentRemappedSelection(
            selectedId: "c", oldIds: old, newIds: ["c", "a"]), "c")
        // Removed: next surviving neighbor by old position.
        XCTAssertEqual(silentRemappedSelection(
            selectedId: "b", oldIds: old, newIds: ["a", "d"]), "d")
        // Removed at the end: previous survivor.
        XCTAssertEqual(silentRemappedSelection(
            selectedId: "d", oldIds: old, newIds: ["a", "b"]), "b")
        // Nothing survives, no selection, unknown selection.
        XCTAssertNil(silentRemappedSelection(
            selectedId: "b", oldIds: old, newIds: ["z"]))
        XCTAssertNil(silentRemappedSelection(
            selectedId: nil, oldIds: old, newIds: old))
        XCTAssertNil(silentRemappedSelection(
            selectedId: "q", oldIds: old, newIds: old))
    }
}
