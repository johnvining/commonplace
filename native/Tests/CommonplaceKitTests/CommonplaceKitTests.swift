import XCTest
@testable import CommonplaceKit

final class TimeFormattingTests: XCTestCase {
    func testFormatMinutes() {
        XCTAssertEqual(formatMinutes(0), "0m")
        XCTAssertEqual(formatMinutes(5), "5m")
        XCTAssertEqual(formatMinutes(59), "59m")
        XCTAssertEqual(formatMinutes(60), "1h")
        XCTAssertEqual(formatMinutes(75), "1h 15m")
        XCTAssertEqual(formatMinutes(120), "2h")
    }

    func testFormatElapsed() {
        XCTAssertEqual(formatElapsed(0), "0:00")
        XCTAssertEqual(formatElapsed(5_000), "0:05")
        XCTAssertEqual(formatElapsed(65_000), "1:05")
        XCTAssertEqual(formatElapsed(3_661_000), "1:01:01")
        XCTAssertEqual(formatElapsed(-1_000), "0:00")
    }

    func testDayStringAndParseDay() {
        var components = DateComponents()
        components.calendar = Calendar(identifier: .gregorian)
        components.timeZone = TimeZone(identifier: "UTC")
        components.year = 2026
        components.month = 11
        components.day = 25
        let date = components.date!
        XCTAssertEqual(dayString(date), "2026-11-25")
        XCTAssertEqual(parseDay("2026-11-25"), components.date)
        XCTAssertNil(parseDay("2026-11-5"))
        XCTAssertNil(parseDay("not-a-date"))
        XCTAssertNil(parseDay("2026/11/25"))
    }

    func testShiftDay() {
        XCTAssertEqual(shiftDay("2026-11-25", by: 1), "2026-11-26")
        XCTAssertEqual(shiftDay("2026-11-25", by: -1), "2026-11-24")
        XCTAssertEqual(shiftDay("2026-12-31", by: 1), "2027-01-01")
        XCTAssertEqual(shiftDay("2026-11-25", by: 0), "2026-11-25")
        XCTAssertNil(shiftDay("bogus", by: 1))
    }

    func testWeekRangeMidweek() {
        // 2026-11-25 is a Wednesday; Monday-start week is 11-23..11-29.
        let wednesday = parseDay("2026-11-25")!
        let (start, end) = weekRange(containing: wednesday)
        XCTAssertEqual(dayString(start), "2026-11-23")
        XCTAssertEqual(dayString(end), "2026-11-30")
        XCTAssertEqual(weekDayStrings(containing: wednesday),
                      ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26",
                       "2026-11-27", "2026-11-28", "2026-11-29"])
    }

    func testWeekRangeOnSunday() {
        // 2026-11-29 is a Sunday: still in the week starting Monday 11-23.
        let sunday = parseDay("2026-11-29")!
        let (start, end) = weekRange(containing: sunday)
        XCTAssertEqual(dayString(start), "2026-11-23")
        XCTAssertEqual(dayString(end), "2026-11-30")
    }

    func testWeekRangeOnMonday() {
        let monday = parseDay("2026-11-23")!
        let (start, end) = weekRange(containing: monday)
        XCTAssertEqual(dayString(start), "2026-11-23")
        XCTAssertEqual(dayString(end), "2026-11-30")
    }
}

final class SubjectKeyTests: XCTestCase {
    func testPileKey() {
        XCTAssertEqual(TimeSubjectKey.pileKey(pileId: "abc123"),
                       "pile:abc123")
    }

    func testTitleKeyLowercasesAndTrims() {
        XCTAssertEqual(TimeSubjectKey.titleKey(title: "  Deep Work "),
                       "title:deep work")
    }

    func testParseRoundTrip() {
        XCTAssertEqual(TimeSubjectKey.parse("pile:abc123"),
                       .pile(id: "abc123"))
        XCTAssertEqual(TimeSubjectKey.parse("title:deep work"),
                       .title(slug: "deep work"))
        XCTAssertNil(TimeSubjectKey.parse("pile:"))
        XCTAssertNil(TimeSubjectKey.parse("title:"))
        XCTAssertNil(TimeSubjectKey.parse("other:xyz"))
        XCTAssertNil(TimeSubjectKey.parse(""))
    }
}

final class TimeSubjectServiceTests: XCTestCase {
    private let pileHex = "0123456789abcdef01234567"
    private let workHex = "fedcba9876543210fedcba98"

    func testResolvePrefersRecentsThenPinThenSlug() {
        let recents = [RecentSubject(key: "title:deep work", title: "Deep Work")]
        XCTAssertEqual(resolveTimeSubject(key: "title:deep work", recents: recents)?.title, "Deep Work")
        XCTAssertEqual(resolveTimeSubject(key: "title:deep work", pinLabel: "Pinned")?.title, "Pinned")
        XCTAssertEqual(resolveTimeSubject(key: "title:deep work")?.title, "deep work")
    }

    func testResolveValidates24HexIds() {
        XCTAssertEqual(resolveTimeSubject(key: "pile:\(pileHex)")?.pileId, pileHex)
        XCTAssertEqual(resolveTimeSubject(key: "work:\(workHex)")?.workId, workHex)
        XCTAssertNil(resolveTimeSubject(key: "pile:abc123"))
        XCTAssertNil(resolveTimeSubject(key: "work:not-hex-at-all-xxxxxxxxxx"))
        XCTAssertNil(resolveTimeSubject(key: ""))
    }

    func testLabelNeverLeaksRawKey() {
        XCTAssertEqual(timeSubjectLabel(key: "pile:\(pileHex)"), "Pile")
        XCTAssertEqual(timeSubjectLabel(key: "work:\(workHex)"), "Work")
        let recents = [RecentSubject(key: "pile:\(pileHex)", title: "Notes",
                                     pile: .init(id: pileHex, name: "Reading Pile"))]
        XCTAssertEqual(timeSubjectLabel(key: "pile:\(pileHex)", recents: recents),
                       "Reading Pile")
    }

    // Timer typeahead (#553), web timerOptions order: matching
    // recents, then pile/work search hits (deduped by key),
    // then the typed-name row. Free text stays available.
    func testTimeTypeaheadOptions() {
        let recents = [
            RecentSubject(key: "pile:aaaaaaaaaaaaaaaaaaaaaaaa",
                          pile: .init(id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: "Novel draft"),
                          kind: "writing"),
            RecentSubject(key: "title:gym", title: "Gym", kind: "reading"),
        ]
        let hits = [
            RecentSubject(key: "pile:bbbbbbbbbbbbbbbbbbbbbbbb",
                          pile: .init(id: "bbbbbbbbbbbbbbbbbbbbbbbb", name: "Novel research")),
            RecentSubject(key: "work:cccccccccccccccccccccccc",
                          work: .init(id: "cccccccccccccccccccccccc", name: "Novel outline")),
            // Same key as the recent: must not appear twice.
            RecentSubject(key: "pile:aaaaaaaaaaaaaaaaaaaaaaaa",
                          pile: .init(id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: "Novel draft")),
        ]
        let options = timeTypeaheadOptions(query: "novel", recents: recents, serverHits: hits)
        XCTAssertEqual(options.map(\.key), [
            "pile:aaaaaaaaaaaaaaaaaaaaaaaa",
            "pile:bbbbbbbbbbbbbbbbbbbbbbbb",
            "work:cccccccccccccccccccccccc",
            "title:novel",
        ])
        XCTAssertEqual(options.map(\.display), [
            "Novel draft", "Pile: Novel research", "Work: Novel outline",
            "Use “novel” as a name",
        ])
        XCTAssertEqual(options.last?.isTypedName, true)
        XCTAssertEqual(options.first?.label, "Novel draft")

        // Empty query: recents unfiltered, no typed row.
        let all = timeTypeaheadOptions(query: "  ", recents: recents, serverHits: [])
        XCTAssertEqual(all.map(\.key), ["pile:aaaaaaaaaaaaaaaaaaaaaaaa", "title:gym"])
        // No match at all: only the typed row remains.
        let none = timeTypeaheadOptions(query: "zzz", recents: recents, serverHits: [])
        XCTAssertEqual(none.map(\.key), [TimeSubjectKey.titleKey(title: "zzz")])
    }

    func testMenuBarSubjectLabelDropsPilePrefix() {
        // The menubar timer has room only for the value: the
        // "Prefix: Value" pile-name prefix (web splitPileName rules)
        // is dropped, every other surface keeps the full label.
        XCTAssertEqual(menuBarSubjectLabel("Piece: You Know they Refused Jesus, Too?"),
                       "You Know they Refused Jesus, Too?")
        XCTAssertEqual(menuBarSubjectLabel("Status: To read"), "To read")
        XCTAssertEqual(menuBarSubjectLabel("Reading Pile"), "Reading Pile")
        // A multi-word head is a title with a colon, not a prefix.
        XCTAssertEqual(menuBarSubjectLabel("My Piece: Draft"), "My Piece: Draft")
        // A head over 20 chars is not a prefix either.
        XCTAssertEqual(menuBarSubjectLabel("Averylongsinglewordhead: Draft"),
                       "Averylongsinglewordhead: Draft")
        // Nothing after the colon: keep the label rather than show "".
        XCTAssertEqual(menuBarSubjectLabel("Piece:"), "Piece:")
        XCTAssertEqual(menuBarSubjectLabel(""), "")
    }

    func testEntrySubjectKeyPileWinsAndUntitledFallback() throws {
        let json = #"{"_id":"t1","title":"Draft","pile":"\#(pileHex)"}"#
        let entry = try APIClient.makeDecoder().decode(TimeEntry.self, from: Data(json.utf8))
        XCTAssertEqual(timeSubjectKey(for: entry).key, "pile:\(pileHex)")
        var bare = TimeEntry()
        bare.title = "  "
        XCTAssertEqual(timeSubjectKey(for: bare).label, "Untitled")
        XCTAssertEqual(timeSubjectKey(for: bare).key, "title:untitled")
    }

    func testOrderedValidation() {
        XCTAssertEqual(timeEntryValidationError(title: "", pileId: nil, workId: nil, minutesText: "", date: ""),
                       "Give the entry a title, a pile, or a work.")
        XCTAssertEqual(timeEntryValidationError(title: "X", pileId: nil, workId: nil, minutesText: "0", date: ""),
                       "Minutes must be a whole number of at least 1.")
        XCTAssertEqual(timeEntryValidationError(title: "X", pileId: nil, workId: nil, minutesText: "30", date: ""),
                       "Pick the day this time belongs to.")
        XCTAssertNil(timeEntryValidationError(title: "X", pileId: nil, workId: nil, minutesText: "30", date: "2026-01-01"))
    }

    func testExplicitNullClearsEncode() throws {
        let body = TimeEntryBody(pileIsNull: true, titleIsNull: true, workIsNull: true, kind: "reading", minutes: 5)
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any]
        XCTAssertTrue(object?["title"] is NSNull)
        XCTAssertTrue(object?["pile"] is NSNull)
        XCTAssertTrue(object?["work"] is NSNull)
    }

    func testLocalDayParseStaysOnTheDay() {
        let date = parseLocalDay("2026-11-25")!
        XCTAssertEqual(localDayString(date), "2026-11-25")
        XCTAssertNil(parseLocalDay("2026-13-01"))
        XCTAssertNil(parseLocalDay("bogus"))
    }

    /// Server instants are always .sssZ (JS toISOString) and must
    /// parse; the plain form older native builds persisted parses too.
    func testServerInstantParseAndIdentity() {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(secondsFromGMT: 0)!
        let noon = utc.date(from: DateComponents(year: 2026, month: 12, day: 1, hour: 12))
        XCTAssertEqual(parseServerISO8601("2026-12-01T12:00:00.123Z")?.timeIntervalSince1970 ?? 0,
                       (noon?.timeIntervalSince1970 ?? 0) + 0.123, accuracy: 0.001)
        XCTAssertEqual(parseServerISO8601("2026-12-01T12:00:00Z"), noon)
        XCTAssertNil(parseServerISO8601("bogus"))
        let base = Date(timeIntervalSince1970: 1_764_588_000.123)
        XCTAssertEqual(parseServerISO8601(formatServerISO8601(base))?.timeIntervalSince1970 ?? 0,
                       base.timeIntervalSince1970, accuracy: 0.001)
    }

    /// A locally started timer and the same timer after the
    /// server's millisecond round-trip must identify as the same
    /// Live Activity; a later timer must not.
    func testTimerActivityStartMatchesAcrossServerRounding() {
        let base = Date(timeIntervalSince1970: 1_764_588_000.123456)
        let rounded = parseServerISO8601(formatServerISO8601(base))!
        XCTAssertTrue(timerActivityStartMatches(base, rounded))
        XCTAssertFalse(timerActivityStartMatches(base, base.addingTimeInterval(1)))
    }

    func testReadingPercent() {
        XCTAssertEqual(timeReadingPercent(total: 0, reading: 0), 0)
        XCTAssertEqual(timeReadingPercent(total: 3, reading: 1), 33)
        XCTAssertEqual(timeReadingPercent(total: 200, reading: 150), 75)
    }
}

final class NoteStatusDecodingTests: XCTestCase {
    func testNoteReviewFieldsDecodeTolerantly() throws {
        let json = """
        {"_id":"n1","title":"T","reviewedAt":"2026-11-20T10:00:00Z","reviewDueAt":"2026-11-27T10:00:00Z","lastOpenedAt":"2026-11-24T10:00:00Z","titleSource":"ai","embeddingHash":"abc","embeddingStale":true,"people":[{"_id":"a1","name":"Ada"}]}
        """
        // `titleSource` was removed server-side (server/test/note.openai.test.js:
        // it now 400s on write and is never emitted); decoding must simply
        // tolerate the unknown key rather than surface it as a model field.
        let note = try APIClient.makeDecoder().decode(Note.self, from: Data(json.utf8))
        XCTAssertEqual(note.embeddingHash, "abc")
        XCTAssertEqual(note.embeddingStale, true)
        XCTAssertNotNil(note.reviewedAt)
        XCTAssertNotNil(note.reviewDueAt)
        XCTAssertEqual(note.people?.first?.name, "Ada")
    }

    func testLocalDayStringRoundTrips() {
        let s = localDayString(Date())
        XCTAssertEqual(s.count, 10)
        XCTAssertNotNil(parseDay(s))
    }

    func testWorkEntityFieldsDecode() throws {
        let json = """
        {"_id":"w1","name":"W","summary":"S","citation_information":"C","editors":[{"_id":"a1","name":"Ed"}],"translators":[]}
        """
        let work = try APIClient.makeDecoder().decode(Work.self, from: Data(json.utf8))
        XCTAssertEqual(work.summary, "S")
        XCTAssertEqual(work.editors?.first?.name, "Ed")
    }
}

final class TimerStateTests: XCTestCase {
    func testStartStopRoundTrip() {
        var timer = TimerState()
        XCTAssertFalse(timer.isRunning)
        let start = Date(timeIntervalSince1970: 1_000_000)
        timer.start(subjectKey: "title:deep work", kind: "writing", at: start)
        XCTAssertTrue(timer.isRunning)
        XCTAssertEqual(timer.elapsed(at: start.addingTimeInterval(90)), 90)
        // 90s rounds to nearest minute: 2.
        XCTAssertEqual(timer.stop(at: start.addingTimeInterval(90)), 2)
        XCTAssertFalse(timer.isRunning)
    }

    func testMinimumOneMinute() {
        var timer = TimerState()
        let start = Date(timeIntervalSince1970: 2_000_000)
        timer.start(subjectKey: "pile:abc", kind: "reading", at: start)
        // 5 seconds still logs 1 minute.
        XCTAssertEqual(timer.minutesToLog(at: start.addingTimeInterval(5)), 1)
        XCTAssertEqual(timer.stop(at: start.addingTimeInterval(5)), 1)
    }

    func testRoundingToNearest() {
        var timer = TimerState()
        let start = Date(timeIntervalSince1970: 3_000_000)
        timer.start(subjectKey: "title:x", kind: "reading", at: start)
        // 29s -> 0.48min -> rounds to 0 -> clamped to 1.
        XCTAssertEqual(timer.minutesToLog(at: start.addingTimeInterval(29)), 1)
        // 31s -> 0.52min -> rounds to 1.
        XCTAssertEqual(timer.minutesToLog(at: start.addingTimeInterval(31)), 1)
        // 89s -> 1.48min -> 1; 91s -> 1.52min -> 2.
        XCTAssertEqual(timer.minutesToLog(at: start.addingTimeInterval(89)), 1)
        XCTAssertEqual(timer.minutesToLog(at: start.addingTimeInterval(91)), 2)
    }

    func testStopWhenIdleReturnsNil() {
        var timer = TimerState()
        XCTAssertNil(timer.minutesToLog())
        XCTAssertNil(timer.stop())
    }

    func testCancel() {
        var timer = TimerState()
        timer.start(subjectKey: "title:x", kind: "reading")
        timer.cancel()
        XCTAssertFalse(timer.isRunning)
        XCTAssertNil(timer.minutesToLog())
    }
}

final class TimerReconciliationTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_765_000_000)
    private var local: TimerMirrorState {
        TimerMirrorState(key: "pile:abc", label: "Piece", kind: "reading", startedAt: start)
    }

    /// Stopped elsewhere: the mirror clears and is never pushed
    /// back up; the Live Activity may reconcile (to ended).
    func testServerStoppedClearsLocalMirror() {
        let result = reconcileTimer(local: local, server: .stopped)
        XCTAssertEqual(result.action, .clearLocal)
        XCTAssertTrue(result.serverAnswered)
        XCTAssertTrue(result.mayReconcileLiveActivity)
    }

    func testServerStoppedWithNoMirrorIsNoOp() {
        let result = reconcileTimer(local: nil, server: .stopped)
        XCTAssertEqual(result.action, .keepLocal)
        XCTAssertTrue(result.serverAnswered)
    }

    /// Unreachable on wake: keep the mirror on screen, but do
    /// not re-assert it to the Live Activity / widget — that
    /// re-assertion is the foreground "restart".
    func testUnreachableKeepsMirrorWithoutReasserting() {
        let result = reconcileTimer(local: local, server: .unreachable)
        XCTAssertEqual(result.action, .keepLocal)
        XCTAssertFalse(result.serverAnswered)
        XCTAssertFalse(result.mayReconcileLiveActivity)
    }

    func testServerTimerAdoptedWhenMirrorDiffers() {
        let remote = TimerMirrorState(key: "pile:xyz", label: "Other",
                                      kind: "writing", startedAt: start.addingTimeInterval(600))
        let result = reconcileTimer(local: local, server: .running(remote))
        XCTAssertEqual(result.action, .adoptServer)
        XCTAssertTrue(result.mayReconcileLiveActivity)
    }

    func testSameTimerAcrossMillisecondRoundTripKeepsLocal() {
        let remote = TimerMirrorState(key: "pile:abc", label: "Piece", kind: "reading",
                                      startedAt: start.addingTimeInterval(0.4))
        let result = reconcileTimer(local: local, server: .running(remote))
        XCTAssertEqual(result.action, .keepLocal)
        XCTAssertTrue(result.serverAnswered)
    }

    func testStopLogsOnlyWhenServerStillHoldsTheTimer() {
        XCTAssertEqual(timerStopDecision(local: local, server: .running(local)), .log)
        XCTAssertEqual(timerStopDecision(local: local, server: .stopped),
                       .alreadyStoppedElsewhere)
        XCTAssertEqual(timerStopDecision(local: local, server: .unreachable),
                       .cannotVerify)
    }

    func testStopIgnoresLabelDifference() {
        var remote = local
        remote.label = nil
        XCTAssertEqual(timerStopDecision(local: local, server: .running(remote)), .log)
    }

    /// A timer this client started whose start push never
    /// landed is legitimately absent server-side; Stop still
    /// logs it instead of discarding the minutes.
    func testStopLogsWhenLocalStartPushFailed() {
        XCTAssertEqual(
            timerStopDecision(local: local, server: .stopped, localStartPushFailed: true),
            .log)
    }

    func testStopReplacedTimerDoesNotLog() {
        let remote = TimerMirrorState(key: "pile:xyz", kind: "reading",
                                      startedAt: start.addingTimeInterval(600))
        XCTAssertEqual(timerStopDecision(local: local, server: .running(remote)),
                       .alreadyStoppedElsewhere)
    }

    // MARK: Invariant: local state never authorizes a start

    /// Local-present + server-null: the mirror clears; nothing
    /// may PUT the local copy back up.
    func testInvariantLocalPresentServerNullClearsAndNeverPuts() {
        let result = reconcileTimer(local: local, server: .stopped)
        XCTAssertEqual(result.action, .clearLocal)
        // An explicit tap after that answer is a fresh start, not
        // a resurrection of the local copy.
        XCTAssertEqual(timerStartDecision(server: .stopped), .mayStart)
    }

    /// Local-present + server-unreachable: keep the display, but
    /// no start, no PUT, no Live Activity recreation.
    func testInvariantLocalPresentServerUnreachableNoPutNoActivity() {
        let result = reconcileTimer(local: local, server: .unreachable)
        XCTAssertEqual(result.action, .keepLocal)
        XCTAssertFalse(result.mayReconcileLiveActivity)
        XCTAssertEqual(timerStartDecision(server: .unreachable), .doNotStart)
    }

    /// Stale explicit tap: the server check comes first, and a
    /// timer already running elsewhere is adopted, never
    /// overwritten.
    func testInvariantStaleExplicitTapAdoptsRunningTimer() {
        let remote = TimerMirrorState(key: "pile:xyz", label: "Other",
                                      kind: "writing",
                                      startedAt: start.addingTimeInterval(600),
                                      startedBy: "commonplace-ios")
        XCTAssertEqual(timerStartDecision(server: .running(remote)),
                       .adoptRunning(remote))
    }

    func testClientAppIdentityAndLabels() {
        XCTAssertEqual(clientAppID(bundleID: "com.commonplacejv.app", isMac: false),
                       "commonplace-ios")
        XCTAssertEqual(clientAppID(bundleID: "com.commonplacejv.app.mac", isMac: true),
                       "commonplace-mac")
        XCTAssertEqual(clientAppID(bundleID: "com.commonplacejv.timer", isMac: false),
                       "timer-ios")
        XCTAssertEqual(clientAppID(bundleID: "com.commonplacejv.timer.mac", isMac: true),
                       "timer-mac")
        XCTAssertEqual(clientAppID(bundleID: "com.commonplacejv.app.widgets", isMac: false),
                       "widget")
        XCTAssertEqual(clientAppLabel("commonplace-web"), "Commonplace web")
        XCTAssertEqual(clientAppLabel("api"), "API")
        XCTAssertEqual(clientAppLabel(nil), "unknown app")
    }

    func testRunningTimerDecodesStartedByAndLegacyNil() throws {
        let json = #"{"key":"pile:abc","kind":"writing","label":"Piece","startedAt":"2026-12-20T21:22:00.000Z","startedBy":"api"}"#
        let timer = try JSONDecoder().decode(RunningTimerState.self, from: Data(json.utf8))
        XCTAssertEqual(timer.startedBy, "api")
        let legacy = #"{"key":"pile:abc","kind":"writing","startedAt":"2026-12-20T21:22:00.000Z"}"#
        let old = try JSONDecoder().decode(RunningTimerState.self, from: Data(legacy.utf8))
        XCTAssertNil(old.startedBy)
    }
}

final class ServerConfigTests: XCTestCase {
    // A fresh install has no valid server until one is entered;
    // nothing may silently fall back to a placeholder host.
    func testEmptyAndMalformedHaveNoServerURL() {
        XCTAssertNil(validServerURL(from: ""))
        XCTAssertNil(validServerURL(from: "   "))
        XCTAssertNil(validServerURL(from: "example.invalid/api"))
        XCTAssertNil(validServerURL(from: "ftp://example.invalid/api"))
        XCTAssertNil(validServerURL(from: "https://"))
        XCTAssertNil(validServerURL(from: "not a url"))
    }

    func testValidServerURLsPassThroughTrimmed() {
        XCTAssertEqual(
            validServerURL(from: " https://example.invalid/api ")?.absoluteString,
            "https://example.invalid/api")
        XCTAssertEqual(
            validServerURL(from: "http://127.0.0.1:3000/api")?.absoluteString,
            "http://127.0.0.1:3000/api")
    }

    func testBareServerBaseGainsAPIPath() {
        // The standardized entered form is the bare base, like
        // every sibling app; the /api mount is appended here.
        XCTAssertEqual(
            validServerURL(from: "https://example.invalid")?.absoluteString,
            "https://example.invalid/api")
        XCTAssertEqual(
            validServerURL(from: "https://example.invalid/")?.absoluteString,
            "https://example.invalid/api")
        XCTAssertEqual(
            validServerURL(from: "http://127.0.0.1:3000")?.absoluteString,
            "http://127.0.0.1:3000/api")
        XCTAssertEqual(
            validServerURL(from: "https://example.invalid/api/")?.absoluteString,
            "https://example.invalid/api")
        // A deliberate non-/api path is kept verbatim.
        XCTAssertEqual(
            validServerURL(from: "https://example.invalid/custom")?.absoluteString,
            "https://example.invalid/custom")
    }

    func testHasValidServerURL() {
        XCTAssertTrue(hasValidServerURL("https://example.invalid/api"))
        XCTAssertFalse(hasValidServerURL(""))
        XCTAssertFalse(hasValidServerURL("example.invalid"))
    }

    func testConfigUnconfiguredAndProblems() {
        XCTAssertEqual(ServerURLConfig(base: "").resolve(), .failure(.unconfigured))
        XCTAssertEqual(ServerURLConfig(base: "  ").resolve(), .failure(.unconfigured))
        XCTAssertFalse(ServerURLConfig(base: "").isConfigured)
        XCTAssertEqual(ServerURLConfig(base: "example.invalid").resolve(),
                       .failure(.missingScheme))
        XCTAssertEqual(ServerURLConfig(base: "ftp://example.invalid").resolve(),
                       .failure(.missingScheme))
        XCTAssertEqual(ServerURLConfig(base: "https://").resolve(), .failure(.missingHost))
        XCTAssertEqual(
            ServerURLConfig(base: "https://example.invalid", portOverride: "abc").resolve(),
            .failure(.invalidPortOverride))
        XCTAssertEqual(
            ServerURLConfig(base: "https://example.invalid", portOverride: "70000").resolve(),
            .failure(.invalidPortOverride))
        XCTAssertEqual(
            ServerURLConfig(base: "https://example.invalid", portOverride: "0").resolve(),
            .failure(.invalidPortOverride))
    }

    func testConfigPortPrecedenceAndComposition() {
        // Scheme default.
        var resolved = ServerURLConfig(base: "https://example.invalid").resolved
        XCTAssertEqual(resolved?.effectivePort, 443)
        XCTAssertEqual(resolved?.apiURL.absoluteString, "https://example.invalid/api")
        XCTAssertEqual(resolved?.webOrigin.absoluteString, "https://example.invalid")
        // App default port beats scheme default.
        resolved = ServerURLConfig(base: "http://example.invalid", defaultPort: 3000).resolved
        XCTAssertEqual(resolved?.effectivePort, 3000)
        XCTAssertEqual(resolved?.apiURL.absoluteString, "http://example.invalid:3000/api")
        // Port in base beats app default.
        resolved = ServerURLConfig(base: "http://example.invalid:8080", defaultPort: 3000).resolved
        XCTAssertEqual(resolved?.effectivePort, 8080)
        // Override field beats everything.
        resolved = ServerURLConfig(base: "http://example.invalid:8080",
                                   portOverride: "9000", defaultPort: 3000).resolved
        XCTAssertEqual(resolved?.effectivePort, 9000)
        XCTAssertEqual(resolved?.apiURL.absoluteString, "http://example.invalid:9000/api")
        // Trim + trailing slash; deliberate paths preserved.
        resolved = ServerURLConfig(base: " https://example.invalid/custom/ ").resolved
        XCTAssertEqual(resolved?.apiURL.absoluteString, "https://example.invalid/custom")
        resolved = ServerURLConfig(base: "https://example.invalid/api").resolved
        XCTAssertEqual(resolved?.apiURL.absoluteString, "https://example.invalid/api")
        XCTAssertEqual(ServerURLConfig(base: "https://example.invalid").effectivePort, 443)
    }
}

final class YearsLabelTests: XCTestCase {
    // Web site/utils.ts formatYear/yearsLabel (plan U3): BC years,
    // author b./d. forms, idea/pile ranges. The dash is U+2013.
    func testFormatYear() {
        XCTAssertEqual(formatYear(2020), "2020")
        XCTAssertEqual(formatYear(0), "0")
        XCTAssertEqual(formatYear(-384), "384 BC")
    }

    func testAuthorYears() {
        XCTAssertEqual(yearsLabel(birthYear: 1924, deathYear: 2020), "1924\u{2013}2020")
        XCTAssertEqual(yearsLabel(birthYear: 1962, deathYear: nil), "b. 1962")
        XCTAssertEqual(yearsLabel(birthYear: nil, deathYear: 1980), "d. 1980")
        XCTAssertNil(yearsLabel(birthYear: nil, deathYear: nil))
        XCTAssertEqual(yearsLabel(birthYear: -384, deathYear: -322), "384 BC\u{2013}322 BC")
        XCTAssertEqual(yearsLabel(birthYear: -384, deathYear: nil), "b. 384 BC")
    }

    // Web ageAtYear cases (site/test/utils.test.tsx, #444): the
    // native author page must agree with the website work by work.
    func testAgeAtYear() {
        XCTAssertEqual(ageAtYear(birthYear: 1842, year: 1890), 48)
        XCTAssertEqual(ageAtYear(birthYear: 1842, year: 1842), 0)
        XCTAssertNil(ageAtYear(birthYear: nil, year: 1890))
        XCTAssertNil(ageAtYear(birthYear: 1842, year: nil))
        XCTAssertNil(ageAtYear(birthYear: 1842, year: 1800))
        // BC spans do not invent a year zero.
        XCTAssertEqual(ageAtYear(birthYear: -384, year: -350), 34)
        XCTAssertEqual(ageAtYear(birthYear: -4, year: 65), 68)
        // No age for a work dated after a known death year.
        XCTAssertEqual(ageAtYear(birthYear: -384, year: -322, deathYear: -322), 62)
        XCTAssertNil(ageAtYear(birthYear: -384, year: 2001, deathYear: -322))
        XCTAssertNil(ageAtYear(birthYear: 1842, year: 2020, deathYear: 1924))
    }

    func testRangeYears() {
        XCTAssertEqual(yearsLabel(startYear: 1947, endYear: 1991), "1947\u{2013}1991")
        XCTAssertEqual(yearsLabel(startYear: 1947, endYear: nil), "1947\u{2013}")
        XCTAssertEqual(yearsLabel(startYear: nil, endYear: 1991), "\u{2013}1991")
        XCTAssertEqual(yearsLabel(startYear: 1783, endYear: 1783), "1783")
        XCTAssertNil(yearsLabel(startYear: nil, endYear: nil))
        XCTAssertEqual(yearsLabel(startYear: -500, endYear: -400), "500 BC\u{2013}400 BC")
    }

    func testModelOverloads() {
        var author = Author()
        author.birth_year = 1924
        author.death_year = 2020
        XCTAssertEqual(yearsLabel(author), "1924\u{2013}2020")
        var idea = Idea()
        idea.start_year = 1783
        idea.end_year = 1783
        XCTAssertEqual(yearsLabel(idea), "1783")
        var pile = Pile()
        XCTAssertNil(yearsLabel(pile))
        pile.start_year = -384
        XCTAssertEqual(yearsLabel(pile), "384 BC\u{2013}")
    }
}

final class KeyboardResolverTests: XCTestCase {
    // Plan §2.7/U4, mirroring site/KeyboardContext.tsx: priorities
    // autocomplete 0 > search/note-edit 1 > note-selected 2 >
    // note-list 4 > flip 5 > entity-edit 6 > entity-page 7 > global 10.
    func testScopePrioritiesMatchWeb() {
        XCTAssertEqual(KeyboardScopeID.autocomplete.priority, 0)
        XCTAssertEqual(KeyboardScopeID.searchBar.priority, 1)
        XCTAssertEqual(KeyboardScopeID.noteEdit.priority, 1)
        XCTAssertEqual(KeyboardScopeID.noteEditIdeas.priority, 1)
        XCTAssertEqual(KeyboardScopeID.noteEditPiles.priority, 1)
        XCTAssertEqual(KeyboardScopeID.noteEditLinks.priority, 1)
        XCTAssertEqual(KeyboardScopeID.noteSelected.priority, 2)
        XCTAssertEqual(KeyboardScopeID.noteList.priority, 4)
        XCTAssertEqual(KeyboardScopeID.flip.priority, 5)
        XCTAssertEqual(KeyboardScopeID.entityEdit.priority, 6)
        XCTAssertEqual(KeyboardScopeID.entityPage.priority, 7)
        XCTAssertEqual(KeyboardScopeID.global.priority, 10)
    }

    func testResolvePicksHighestPriorityScope() {
        // Ctrl+S exists in note-edit (suggest), note-list (bulk
        // suggest), entity-page (star) and autocomplete (AI ideas):
        // the most specific active scope wins, exactly one binding.
        let all: Set<KeyboardScopeID> = [.global, .entityPage, .noteList, .noteEdit, .autocomplete]
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .ctrl("s"), activeScopes: all)?.id,
            ShortcutID.autocompleteSuggestIdeas)
        XCTAssertEqual(
            KeyboardResolver.resolve(
                chord: .ctrl("s"),
                activeScopes: all.subtracting([.autocomplete]))?.id,
            ShortcutID.noteEditSuggest)
        XCTAssertEqual(
            KeyboardResolver.resolve(
                chord: .ctrl("s"),
                activeScopes: all.subtracting([.autocomplete, .noteEdit]))?.id,
            ShortcutID.noteListSuggestSelected)
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .ctrl("s"), activeScopes: [.global, .entityPage])?.id,
            ShortcutID.entityStar)
        XCTAssertNil(KeyboardResolver.resolve(chord: .ctrl("s"), activeScopes: [.global]))
        // Plain letters fall through note-list to global.
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .plain("h"), activeScopes: [.noteList, .global])?.id,
            ShortcutID.globalHome)
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .plain("j"), activeScopes: [.noteList, .global])?.id,
            ShortcutID.noteListNext)
        // Search bar outranks note-edit on the priority-1 tie (it is
        // a modal overlay above the page).
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .escape, activeScopes: [.searchBar, .noteEdit, .global])?.id,
            ShortcutID.searchClose)
        // Flip digits do not leak into the global view-mode digits.
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .plain("1"), activeScopes: [.flip, .global])?.id,
            ShortcutID.flipFast)
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .ctrlShift("1"), activeScopes: [.flip, .global])?.id,
            ShortcutID.globalViewFull)
    }

    func testEscapeAliasesNormalizeToEscape() {
        XCTAssertTrue(KeyChord(key: ".", modifiers: [.command]).isEscapeAlias)
        XCTAssertTrue(KeyChord(key: "[", modifiers: [.control]).isEscapeAlias)
        // Web isEscapeAlias rejects shifted/alt and mixed Cmd+Ctrl forms.
        XCTAssertFalse(KeyChord(key: ".", modifiers: [.command, .shift]).isEscapeAlias)
        XCTAssertFalse(KeyChord(key: ".", modifiers: [.command, .control]).isEscapeAlias)
        XCTAssertFalse(KeyChord(key: "[", modifiers: [.control, .option]).isEscapeAlias)
        XCTAssertFalse(KeyChord.plain(".").isEscapeAlias)
        XCTAssertEqual(KeyChord(key: ".", modifiers: [.command]).normalized, .escape)
        XCTAssertEqual(KeyChord(key: "[", modifiers: [.control]).normalized, .escape)
        XCTAssertEqual(KeyChord.plain("j").normalized, .plain("j"))
        // The alias resolves exactly like a real Escape, layering included.
        XCTAssertEqual(
            KeyboardResolver.resolve(
                chord: KeyChord(key: ".", modifiers: [.command]),
                activeScopes: [.autocomplete, .noteEdit, .global])?.id,
            ShortcutID.autocompleteClose)
        XCTAssertEqual(
            KeyboardResolver.resolve(
                chord: KeyChord(key: "[", modifiers: [.control]),
                activeScopes: [.noteEdit, .global])?.id,
            ShortcutID.noteEditExit)
    }

    // Registry core on the Mac surface (#455/#458, PR #456
    // shortcuts.json): every concept the registry binds for
    // Commonplace resolves in the native table, and the rulings
    // (plain edits, Ctrl jumps; Cmd/Ctrl+K search; no native `d`)
    // hold. Scope names differ natively (noteList/noteSelected/
    // entityPage cover registry list/selected).
    func testRegistryCoreBindingsResolve() {
        let global: Set<KeyboardScopeID> = [.global]
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("o"), activeScopes: global)?.id,
                       ShortcutID.globalToggleSearch)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("/"), activeScopes: global)?.id,
                       ShortcutID.globalSearch)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .cmd("k"), activeScopes: global)?.id,
                       ShortcutID.globalQuickSearch)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("k"), activeScopes: global)?.id,
                       ShortcutID.globalQuickSearchCtrl)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .questionMark, activeScopes: global)?.id,
                       ShortcutID.globalHelpQuestion)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("/"), activeScopes: global)?.id,
                       ShortcutID.globalHelpCtrlSlash)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("h"), activeScopes: global)?.id,
                       ShortcutID.globalHome)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("c"), activeScopes: global)?.id,
                       ShortcutID.globalCreateNote)
        for (digit, id) in [("1", ShortcutID.globalViewFull), ("2", ShortcutID.globalViewSlim),
                            ("3", ShortcutID.globalViewGrid), ("4", ShortcutID.globalViewTile)] {
            XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrlShift(digit), activeScopes: global)?.id, id)
        }
        // `d` theme cycle is web-only; native follows the OS.
        XCTAssertNil(KeyboardResolver.resolve(chord: .plain("d"), activeScopes: global))
        XCTAssertFalse(ShortcutTable.all.contains {
            $0.scope == .global && $0.chord == .plain("d")
        })

        let list: Set<KeyboardScopeID> = [.noteList, .global]
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("j"), activeScopes: list)?.id,
                       ShortcutID.noteListNext)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("k"), activeScopes: list)?.id,
                       ShortcutID.noteListPrev)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .returnKey, activeScopes: list)?.id,
                       ShortcutID.noteListOpenReturn)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("e"), activeScopes: list)?.id,
                       ShortcutID.noteListEditKey)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("o"), activeScopes: list)?.id,
                       ShortcutID.noteListOpen)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("x"), activeScopes: list)?.id,
                       ShortcutID.noteListToggleSelect)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .asterisk, activeScopes: list)?.id,
                       ShortcutID.noteListSelectAll)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .hash, activeScopes: list)?.id,
                       ShortcutID.noteListDeleteSelected)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("y"), activeScopes: list)?.id,
                       ShortcutID.noteListCopySelected)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("["), activeScopes: list)?.id,
                       ShortcutID.noteListPrevPage)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("]"), activeScopes: list)?.id,
                       ShortcutID.noteListNextPage)
        // Plain p edits the pile assignment, Ctrl+P jumps to it.
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("p"), activeScopes: list)?.id,
                       ShortcutID.noteListAddPile)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("p"), activeScopes: list)?.id,
                       ShortcutID.noteListJumpPile)

        let selected: Set<KeyboardScopeID> = [.noteSelected, .global]
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("e"), activeScopes: selected)?.id,
                       ShortcutID.noteSelectedEdit)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("p"), activeScopes: selected)?.id,
                       ShortcutID.noteSelectedEditPiles)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("p"), activeScopes: selected)?.id,
                       ShortcutID.noteSelectedJumpPile)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("t"), activeScopes: selected)?.id,
                       ShortcutID.noteSelectedEditIdeas)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("s"), activeScopes: selected)?.id,
                       ShortcutID.noteSelectedStar)

        let entity: Set<KeyboardScopeID> = [.entityPage, .global]
        XCTAssertEqual(KeyboardResolver.resolve(chord: .plain("p"), activeScopes: entity)?.id,
                       ShortcutID.entityEditPiles)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("p"), activeScopes: entity)?.id,
                       ShortcutID.entityJumpPile)
        XCTAssertEqual(KeyboardResolver.resolve(chord: .ctrl("n"), activeScopes: entity)?.id,
                       ShortcutID.entityNewNote)

        // Edit-scope Ctrl+K stays next-image and outranks global
        // quick search, exactly like other scope layering.
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .ctrl("k"), activeScopes: [.noteEdit, .global])?.id,
            ShortcutID.noteEditNextImage)
        XCTAssertEqual(
            KeyboardResolver.resolve(chord: .ctrl("a"), activeScopes: [.noteEdit, .global])?.id,
            ShortcutID.noteEditSave)
        XCTAssertEqual(
            KeyboardResolver.resolve(
                chord: KeyChord(key: "return", modifiers: [.control]),
                activeScopes: [.entityEdit, .global])?.id,
            ShortcutID.entityImportDone)
    }

    private struct RegistryFile: Decodable {
        struct Binding: Decodable {
            let apps: [String]
            let chord: String
            let concept: String
            let scope: String
        }
        let bindings: [Binding]
    }

    /// Registry chord grammar (SHORTCUT_SYSTEM.md §2): modifiers
    /// plus the unmodified base key. Returns nil for a chord the
    /// test cannot read, so new grammar fails loudly here.
    private func parseRegistryChord(_ raw: String) -> KeyChord? {
        let parts = raw.split(separator: "+").map(String.init)
        guard let key = parts.last else { return nil }
        var modifiers: KeyModifiers = []
        for part in parts.dropLast() {
            switch part {
            case "ctrl": modifiers.insert(.control)
            case "shift": modifiers.insert(.shift)
            case "cmd": modifiers.insert(.command)
            case "opt": modifiers.insert(.option)
            default: return nil
            }
        }
        return KeyChord(key: key, modifiers: modifiers)
    }

    // The registry is the contract (#455/#458): every binding it
    // assigns to Commonplace (or the Mac variant) must resolve in
    // the native table to the concept's native id below. A new
    // registry binding with no manifest row fails this test until
    // the Mac surface implements it — that is the point.
    func testNativeTableMatchesRegistryFile() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // drop the file name
            .deletingLastPathComponent() // CommonplaceKitTests/
            .deletingLastPathComponent() // Tests/
            .deletingLastPathComponent() // native/ -> repo root
        let data = try Data(contentsOf: root.appendingPathComponent("shortcuts.json"))
        let registry = try JSONDecoder().decode(RegistryFile.self, from: data)

        // Registry scope -> native scopes checked (edit covers the
        // note and entity edit scopes; resolver priority picks).
        let nativeScopes: [String: Set<KeyboardScopeID>] = [
            "autocomplete": [.autocomplete],
            "search_bar": [.searchBar],
            "edit": [.noteEdit, .entityEdit],
            "selected": [.noteSelected],
            "list": [.noteList],
            "review": [.flip],
            "edition": [.edition],
            "entity_edit": [.entityEdit],
            "entity_page": [.entityPage],
            // The registry scopes dialog.accept as global (one
            // web handler); native checks it in the topmost
            // dialog scope, active here alongside global.
            "global": [.global, .dialog],
            "writing": [.writing],
        ]
        // Concepts with one native id regardless of chord; the
        // two-alias concepts are keyed by chord underneath.
        let byConcept: [String: String] = [
            "quickbar.toggle": ShortcutID.globalToggleSearch,
            "quickbar.open": ShortcutID.globalSearch,
            "nav.home": ShortcutID.globalHome,
            "item.create": ShortcutID.globalCreateNote,
            "view.full": ShortcutID.globalViewFull,
            "view.slim": ShortcutID.globalViewSlim,
            "view.grid": ShortcutID.globalViewGrid,
            "view.tile": ShortcutID.globalViewTile,
            "escape": ShortcutID.globalEscape,
            "list.next": ShortcutID.noteListNext,
            "list.prev": ShortcutID.noteListPrev,
            "item.open": ShortcutID.noteListOpenReturn,
            "item.openPage": ShortcutID.noteListOpen,
            "select.toggle": ShortcutID.noteListToggleSelect,
            "select.range": ShortcutID.noteListSelectRange,
            "select.all": ShortcutID.noteListSelectAll,
            "item.delete": ShortcutID.noteListDeleteSelected,
            "item.copy": ShortcutID.noteListCopySelected,
            "page.prev": ShortcutID.noteListPrevPage,
            "page.next": ShortcutID.noteListNextPage,
            "assign.container": ShortcutID.noteSelectedEditPiles,
            "assign.tags": ShortcutID.noteSelectedEditIdeas,
            "item.link": ShortcutID.noteSelectedLinks,
            "item.starOrSuggest": ShortcutID.noteSelectedStar,
            "edit.save": ShortcutID.noteEditSave,
            "item.createInContext": ShortcutID.entityNewNote,
            "form.submit": ShortcutID.entityImportDone,
            "jump.container": ShortcutID.noteSelectedJumpPile,
            "nav.reload": ShortcutID.nativeRefresh,
            "review.fast": ShortcutID.flipFast,
            "review.med": ShortcutID.flipMed,
            "review.slow": ShortcutID.flipSlow,
            "review.next": ShortcutID.flipNext,
            "review.prev": ShortcutID.flipPrev,
            "review.dealAgain": ShortcutID.flipDealAgain,
            "maintenance.dryRun": ShortcutID.maintenanceDryRun,
            "maintenance.run": ShortcutID.maintenanceRun,
            "edition.next": ShortcutID.editionNext,
            "edition.prev": ShortcutID.editionPrev,
            "edition.read": ShortcutID.editionRead,
            "edition.email": ShortcutID.editionEmail,
            "edition.looseEnds": ShortcutID.editionLooseEnds,
            "edition.readLater": ShortcutID.editionReadLater,
            "edition.markRead": ShortcutID.editionMarkRead,
            "edition.showRead": ShortcutID.editionShowRead,
            "edition.coverage": ShortcutID.editionCoverage,
            "edition.thumbDown": ShortcutID.editionThumbDown,
            "edition.back": ShortcutID.editionBack,
            "edit.bulletList": ShortcutID.writingBulletList,
        ]
        // concepts added in #550/#551 for the platform menu chords
        // (nav.section's Cmd+digit was removed in #579: Cmd+digit
        // is never bound by the app).
        let byConceptPlatform: [String: String] = [
            "timer.stop": ShortcutID.nativeStopTimer,
        ]
        let byConceptMerged = byConcept.merging(byConceptPlatform) { a, _ in a }
        let byConceptChord: [String: String] = [
            "item.create|cmd+n": ShortcutID.nativeNewNote,
            "dialog.accept|ctrl+a": ShortcutID.dialogAccept,
            "help.toggle|shift+/": ShortcutID.globalHelpQuestion,
            "help.toggle|ctrl+/": ShortcutID.globalHelpCtrlSlash,
            "search.quick|cmd+k": ShortcutID.globalQuickSearch,
            "search.quick|ctrl+k": ShortcutID.globalQuickSearchCtrl,
            "item.edit|e": ShortcutID.noteListEditKey,
            "item.edit|ctrl+e": ShortcutID.noteSelectedEdit,
            "item.link|ctrl+shift+l": ShortcutID.noteSelectedLinksAlias,
            "edition.next|down": ShortcutID.editionNextArrow,
            "edition.prev|up": ShortcutID.editionPrevArrow,
            "edition.thumbUp|shift+=": ShortcutID.editionThumbUp,
            "edition.thumbUp|=": ShortcutID.editionThumbUpAlias,
            "edition.section|1": ShortcutID.editionSection(1),
            "edition.section|2": ShortcutID.editionSection(2),
            "edition.section|3": ShortcutID.editionSection(3),
            "edition.section|4": ShortcutID.editionSection(4),
            "edition.section|5": ShortcutID.editionSection(5),
            "edition.section|6": ShortcutID.editionSection(6),
            "edition.section|7": ShortcutID.editionSection(7),
            "edition.section|8": ShortcutID.editionSection(8),
        ]

        var checked = 0
        for binding in registry.bindings {
            // Native surfaces carry `commonplace` and the mac
            // variant; web-only and todo-only rows are not ours.
            let applicable = binding.apps.contains("commonplace")
                || binding.apps.contains("commonplace-mac")
            guard applicable else { continue }
            checked += 1
            let label = "\(binding.concept) \(binding.chord) (\(binding.scope))"
            let expected = byConceptChord["\(binding.concept)|\(binding.chord)"]
                ?? byConceptMerged[binding.concept]
            let expectedId = try XCTUnwrap(expected, "no native manifest row for \(label)")
            let chord = try XCTUnwrap(parseRegistryChord(binding.chord), "unreadable chord \(label)")
            let scopes = try XCTUnwrap(nativeScopes[binding.scope], "unmapped scope \(label)")
            XCTAssertEqual(
                KeyboardResolver.resolve(chord: chord, activeScopes: scopes)?.id,
                expectedId, label)
        }
        // Guard against the file drifting empty under the test.
        XCTAssertGreaterThanOrEqual(checked, 30)
    }

    // Help renders from the bundled registry (#550/#551): the
    // resource loads in the test bundle, every help row under it
    // is concept-backed (or a search-bar field key, web's one
    // exception), and a registry missing a concept hides its rows
    // without touching dispatch.
    func testHelpRendersFromBundledRegistry() throws {
        let registry = try XCTUnwrap(ShortcutRegistryFile.bundled(),
                                     "bundled shortcuts.json must load (run gen_shortcuts.py)")
        XCTAssertEqual(registry.version, 1)
        XCTAssertGreaterThanOrEqual(registry.bindings.count, 94)
        XCTAssertTrue(registry.commonplaceConcepts.contains("dialog.accept"))
        XCTAssertFalse(registry.commonplaceConcepts.contains("nav.section"),
                       "Cmd+digit sections were removed (#579)")
        XCTAssertTrue(registry.commonplaceConcepts.contains("timer.stop"))

        // Under the real registry every help row is concept-backed
        // (Shift+X range select registered as select.range, #551):
        // rows only leave help when the registry drops a concept.
        let allHelp = HelpModel.sections(
            activeScopes: Set(KeyboardScopeID.allCases), viewModeFull: true,
            registry: registry)
        let visible = Set(allHelp.flatMap { $0.rows.map(\.id) })
        XCTAssertFalse(visible.contains("native.sections"),
                       "no Cmd+digit row in help (#579)")
        XCTAssertTrue(visible.contains(ShortcutID.searchExecute),
                      "search-bar field keys stay listed (web exception)")
        XCTAssertTrue(visible.contains(ShortcutID.editionNext),
                      "edition rows render while the edition scope is live")
        // Range select's row lives in Selecting Notes (slim
        // mode, no search bar open).
        let selectingVisible = Set(HelpModel.sections(
            activeScopes: [.global, .noteList], viewModeFull: false,
            registry: registry).flatMap { $0.rows.map(\.id) })
        XCTAssertTrue(selectingVisible.contains(ShortcutID.noteListSelectRange),
                      "registered concept, help row shows")

        let unfiltered = HelpModel.sections(
            activeScopes: Set(KeyboardScopeID.allCases), viewModeFull: true,
            bindings: ShortcutTable.all, registry: nil)
        XCTAssertTrue(Set(unfiltered.flatMap { $0.rows.map(\.id) })
            .isSuperset(of: visible))

        // A registry without a concept hides exactly its rows.
        let thinned = ShortcutRegistryFile(
            version: 1,
            bindings: registry.bindings.filter { $0.concept != "help.toggle" },
            scopes: registry.scopes)
        let thinnedHelp = HelpModel.sections(
            activeScopes: [.global], viewModeFull: true, registry: thinned)
        let thinnedIds = Set(thinnedHelp.flatMap { $0.rows.map(\.id) })
        XCTAssertFalse(thinnedIds.contains(ShortcutID.globalHelpQuestion))
        XCTAssertFalse(thinnedIds.contains(ShortcutID.globalHelpCtrlSlash))
        XCTAssertTrue(thinnedIds.contains(ShortcutID.globalToggleSearch),
                      "unrelated rows survive a thinned registry")
        // Dispatch is unaffected by help filtering.
        XCTAssertNotNil(ShortcutTable.binding(id: ShortcutID.noteListSelectRange))
    }

    func testInputShield() {
        // Outside fields everything dispatches; Cmd chords never
        // trigger note keys (only explicit Cmd bindings / aliases).
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.plain("j"), inTextInput: false))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.ctrl("a"), inTextInput: false))
        XCTAssertFalse(KeyboardResolver.shouldDispatch(.cmd("c"), inTextInput: false))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.cmd("k"), inTextInput: false))
        // Inside fields only Escape, Enter and Ctrl combos escape;
        // plain letters always type.
        XCTAssertFalse(KeyboardResolver.shouldDispatch(.plain("j"), inTextInput: true))
        XCTAssertFalse(KeyboardResolver.shouldDispatch(.plain("h"), inTextInput: true))
        XCTAssertFalse(KeyboardResolver.shouldDispatch(.shift("3"), inTextInput: true))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.escape, inTextInput: true))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.returnKey, inTextInput: true))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.ctrl("a"), inTextInput: true))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.ctrlShift("1"), inTextInput: true))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(
            KeyChord(key: ".", modifiers: [.command]), inTextInput: true))
        XCTAssertFalse(KeyboardResolver.shouldDispatch(.cmd("k"), inTextInput: true) == false)
        // Backspace escapes only for shortcut-allowing inputs (web
        // data-allow-shortcuts, e.g. pill fields).
        XCTAssertFalse(KeyboardResolver.shouldDispatch(.delete, inTextInput: true))
        XCTAssertTrue(KeyboardResolver.shouldDispatch(
            .delete, inTextInput: true, allowInputShortcuts: true))
    }

    func testTableHasNoDuplicateChordWithinAScope() {
        var seen: [String: String] = [:]
        for binding in ShortcutTable.all {
            let key = "\(binding.scope)|\(binding.chord)"
            XCTAssertNil(seen[key], "duplicate chord in scope: \(binding.id) vs \(seen[key] ?? "")")
            seen[key] = binding.id
        }
        // Ids are unique too (help rows and action maps key on them).
        XCTAssertEqual(Set(ShortcutTable.all.map(\.id)).count, ShortcutTable.all.count)
    }

    func testHelpSectionsAreMutuallyExclusiveLikeWeb() {
        // Global always; Selecting vs Full never both (web HelpOverlay).
        let selecting = HelpModel.sections(
            activeScopes: [.global, .noteList], viewModeFull: false)
        XCTAssertEqual(selecting.map(\.id), [.global, .selectingNotes])
        let full = HelpModel.sections(
            activeScopes: [.global, .noteList], viewModeFull: true)
        XCTAssertEqual(full.map(\.id), [.global, .noteListFull])
        // Search bar open hides the note-list sections entirely.
        let searching = HelpModel.sections(
            activeScopes: [.global, .noteList, .searchBar], viewModeFull: true)
        XCTAssertEqual(searching.map(\.id), [.global, .searchBar])
        // Entity + Flip + note-editing stack in web order.
        let stacked = HelpModel.sections(
            activeScopes: [.global, .entityEdit, .flip, .noteSelected], viewModeFull: true)
        XCTAssertEqual(stacked.map(\.id), [.global, .entityPage, .flip, .noteEditing])
        // Note-editing rows follow the mode: selected gets the star /
        // nick / zoom rows, edit gets the text-tool rows, neither both.
        let selectedRows = HelpModel.sections(
            activeScopes: [.global, .noteSelected], viewModeFull: true)
            .first { $0.id == .noteEditing }?.rows.map(\.id) ?? []
        XCTAssertTrue(selectedRows.contains(ShortcutID.noteSelectedCopyNick))
        XCTAssertFalse(selectedRows.contains(ShortcutID.noteEditFormat))
        let editRows = HelpModel.sections(
            activeScopes: [.global, .noteEdit], viewModeFull: true)
            .first { $0.id == .noteEditing }?.rows.map(\.id) ?? []
        XCTAssertTrue(editRows.contains(ShortcutID.noteEditFormat))
        XCTAssertFalse(editRows.contains(ShortcutID.noteSelectedCopyNick))
        // Every help row is a real table binding (help cannot lie).
        let tableIds = Set(ShortcutTable.all.map(\.id))
        for section in HelpModel.sections(
            activeScopes: Set(KeyboardScopeID.allCases), viewModeFull: true) {
            for row in section.rows {
                XCTAssertTrue(tableIds.contains(row.id), "help row \(row.id) not in table")
            }
        }
    }

    /// #459 iOS surface rules that are pure table facts: native
    /// has no `d` theme key (appearance follows the OS), and the
    /// Mac-only registry extras live in their own list so iOS
    /// builds neither resolve nor advertise them.
    func testIOSSurfaceTableRules() {
        // The one plain-d binding is the Edition scope's
        // show/hide-read (web Edition's own d, registry
        // edition.showRead) — never a global theme key.
        let plainD = ShortcutTable.all.filter {
            $0.chord == KeyChord(key: "d", modifiers: []) && $0.scope != .edition
        }
        XCTAssertTrue(plainD.isEmpty, "native must not bind plain d (theme follows the OS)")
        XCTAssertEqual(
            ShortcutTable.binding(id: ShortcutID.editionShowRead)?.chord,
            KeyChord(key: "d", modifiers: []))
        #if os(macOS)
        XCTAssertEqual(ShortcutTable.macGlobalExtras.map(\.id), [ShortcutID.nativeRefresh])
        #else
        XCTAssertTrue(ShortcutTable.macGlobalExtras.isEmpty)
        XCTAssertNil(ShortcutTable.binding(id: ShortcutID.nativeRefresh))
        #endif
    }
}

final class FormFocusChainTests: XCTestCase {
    private enum Field: Hashable { case title, text, take, url, page, authors }

    func testClampsAtEndsByDefault() {
        let chain = FormFocusChain<Field>(order: [.title, .text, .take])
        XCTAssertEqual(chain.next(after: .title), .text)
        XCTAssertEqual(chain.previous(before: .text), .title)
        XCTAssertNil(chain.next(after: .take))
        XCTAssertNil(chain.previous(before: .title))
        XCTAssertNil(chain.next(after: .authors))
    }

    func testWrapsWhenAsked() {
        let chain = FormFocusChain<Field>(order: [.title, .text, .authors], wraps: true)
        XCTAssertEqual(chain.next(after: .authors), .title)
        XCTAssertEqual(chain.previous(before: .title), .authors)
    }

    func testSkipsUnavailableFields() {
        // Compact note edit: Take/URL/Page unmounted, Tab from Text
        // must land on Authors and Shift-Tab back on Text.
        let chain = FormFocusChain<Field>(
            order: [.title, .text, .take, .url, .page, .authors], wraps: true)
        let available: Set<Field> = [.title, .text, .authors]
        XCTAssertEqual(chain.next(after: .text, available: available), .authors)
        XCTAssertEqual(chain.previous(before: .authors, available: available), .text)
        XCTAssertEqual(chain.next(after: .authors, available: available), .title)
        XCTAssertNil(chain.next(after: .text, available: [.text]))
    }
}

final class RouteTests: XCTestCase {
    func testCommonplaceSchemeURLs() {
        XCTAssertEqual(Route(url: URL(string: "commonplace://note/abc")!), .note(id: "abc", editFirst: false))
        XCTAssertEqual(Route(url: URL(string: "commonplace://note/abc/edit")!), .note(id: "abc", editFirst: true))
        XCTAssertEqual(Route(url: URL(string: "commonplace://work/w1")!), .work(id: "w1"))
        XCTAssertEqual(Route(url: URL(string: "commonplace://read/w1")!), .read(workId: "w1"))
        XCTAssertEqual(Route(url: URL(string: "commonplace://auth/a1")!), .author(id: "a1"))
        XCTAssertEqual(Route(url: URL(string: "commonplace://idea/i1")!), .idea(id: "i1"))
        XCTAssertEqual(Route(url: URL(string: "commonplace://pile/p1")!), .pile(id: "p1"))
        XCTAssertEqual(Route(url: URL(string: "commonplace://nick/n123456")!), .noteByNick("n123456"))
        XCTAssertEqual(Route(url: URL(string: "commonplace://time?subject=pile%3Aabc")!), .time(subject: "pile:abc"))
        XCTAssertEqual(Route(url: URL(string: "commonplace://time")!), .time(subject: nil))
        XCTAssertEqual(Route(url: URL(string: "commonplace://piles")!), .piles)
        XCTAssertEqual(Route(url: URL(string: "commonplace://flip")!), .flip)
        XCTAssertEqual(Route(url: URL(string: "commonplace://articles?listen=1")!), .listen)
        XCTAssertNil(Route(url: URL(string: "commonplace://bogus/x")!))
    }

    func testWebPathsMatchSiteRoutes() {
        // Every path in site/App.tsx <Routes>.
        XCTAssertEqual(Route(path: "/"), .notes)
        XCTAssertEqual(Route(path: "/auth/a1"), .author(id: "a1"))
        XCTAssertEqual(Route(path: "/auth/a1/notes"), .authorNotes(id: "a1"))
        XCTAssertEqual(Route(path: "/file"), .files)
        XCTAssertEqual(Route(path: "/flip"), .flip)
        XCTAssertEqual(Route(path: "/load"), .load)
        XCTAssertEqual(Route(path: "/maintenance"), .maintenance)
        XCTAssertEqual(Route(path: "/filter?piles=p1,p2&ideas=i1"), .filter(pileIds: ["p1", "p2"], ideaIds: ["i1"]))
        XCTAssertEqual(Route(path: "/find/cats"), .find(query: "cats", category: nil))
        XCTAssertEqual(Route(path: "/find/cats/work"), .find(query: "cats", category: "work"))
        XCTAssertEqual(Route(path: "/idea/i1"), .idea(id: "i1"))
        XCTAssertEqual(Route(path: "/note/n1"), .note(id: "n1", editFirst: false))
        XCTAssertEqual(Route(path: "/note/n1/edit"), .note(id: "n1", editFirst: true))
        XCTAssertEqual(Route(path: "/nick/w654321"), .noteByNick("w654321"))
        XCTAssertEqual(Route(path: "/p111222"), .noteByNick("p111222"))
        XCTAssertEqual(Route(path: "/pile/p1"), .pile(id: "p1"))
        XCTAssertEqual(Route(path: "/pile/p1/notes"), .pileNotes(id: "p1"))
        XCTAssertEqual(Route(path: "/piles"), .piles)
        XCTAssertEqual(Route(path: "/work/w1"), .work(id: "w1"))
        XCTAssertEqual(Route(path: "/work/w1?scan=1"), .scan(workId: "w1"))
        XCTAssertEqual(Route(path: "/read/w1"), .read(workId: "w1"))
        XCTAssertEqual(Route(path: "/recent/works"), .recent(type: "works"))
        XCTAssertEqual(Route(path: "/time"), .time(subject: nil))
        XCTAssertEqual(Route(path: "/timeline"), .timeline(pileId: nil))
        XCTAssertEqual(Route(path: "/timeline?pile=p9"), .timeline(pileId: "p9"))
        XCTAssertEqual(Route(path: "/articles?listen=1"), .listen)
        XCTAssertNil(Route(path: "/articles"))
        XCTAssertNil(Route(path: "/nope/deep/path"))
    }

    func testUniversalLinkURLsUseWebPaths() {
        XCTAssertEqual(Route(url: URL(string: "https://example.com/note/n1/edit")!), .note(id: "n1", editFirst: true))
        XCTAssertEqual(Route(url: URL(string: "https://example.com/find/a%20b/pile")!), .find(query: "a b", category: "pile"))
        XCTAssertEqual(Route(url: URL(string: "http://192.168.1.5:3000/pile/p9/notes")!), .pileNotes(id: "p9"))
    }

    func testPathRoundTrips() {
        let routes: [Route] = [
            .notes, .note(id: "n1", editFirst: false), .note(id: "n1", editFirst: true),
            .noteByNick("a123456"), .work(id: "w"), .read(workId: "w"), .scan(workId: "w"), .author(id: "a"),
            .authorNotes(id: "a"), .idea(id: "i"), .pile(id: "p"), .pileNotes(id: "p"), .piles,
            .find(query: "a b", category: nil), .find(query: "q", category: "idea"),
            .filter(pileIds: ["p1"], ideaIds: ["i1", "i2"]), .recent(type: "notes"),
            .time(subject: nil), .time(subject: "title:my book"),
            .timeline(pileId: nil), .timeline(pileId: "p9"),
            .flip, .files, .load, .maintenance, .starred, .search, .settings, .listen,
        ]
        for route in routes {
            XCTAssertEqual(Route(path: route.path), route, "round trip failed for \(route.path)")
        }
    }

    func testLegacyPendingStrings() {
        XCTAssertEqual(Route(path: "notes"), .notes)
        XCTAssertEqual(Route(path: "time?subject=pile:abc"), .time(subject: "pile:abc"))
        XCTAssertEqual(Route(path: "piles"), .piles)
        XCTAssertEqual(Route(path: "search"), .search)
    }

    func testHomeSections() {
        XCTAssertEqual(Route.note(id: "x", editFirst: true).section, .notes)
        XCTAssertEqual(Route.work(id: "x").section, .works)
        XCTAssertEqual(Route.read(workId: "x").section, .works)
        XCTAssertEqual(Route.authorNotes(id: "x").section, .authors)
        XCTAssertEqual(Route.idea(id: "x").section, .ideas)
        XCTAssertEqual(Route.pileNotes(id: "x").section, .piles)
        XCTAssertEqual(Route.find(query: "q", category: nil).section, .search)
        XCTAssertEqual(Route.filter(pileIds: [], ideaIds: []).section, .filter)
        XCTAssertEqual(Route.recent(type: "ideas").section, .ideas)
        XCTAssertEqual(Route.load.section, .importLoad)
        XCTAssertEqual(Route.listen.section, .listen)
    }
}

final class NickResolutionTests: XCTestCase {
    private func lookup(key: String? = nil, note: String? = nil, work: String? = nil,
                        idea: String? = nil, pile: String? = nil, auth: String? = nil,
                        retired: Bool? = nil, name: String? = nil, retiredAt: Date? = nil) -> NickLookup {
        var l = NickLookup()
        l.key = key; l.note = note; l.work = work; l.idea = idea; l.pile = pile
        l.auth = auth; l.retired = retired; l.name = name; l.retiredAt = retiredAt
        return l
    }

    func testDispatchesOnReturnedKeyFirstCharacter() {
        XCTAssertEqual(resolveNick("n123456", lookup: lookup(key: "n123456", note: "noteId")),
                       .resolved(.note(id: "noteId", editFirst: false)))
        XCTAssertEqual(resolveNick("w123456", lookup: lookup(key: "w123456", work: "workId")),
                       .resolved(.work(id: "workId")))
        XCTAssertEqual(resolveNick("i123456", lookup: lookup(key: "i123456", idea: "ideaId")),
                       .resolved(.idea(id: "ideaId")))
        XCTAssertEqual(resolveNick("p123456", lookup: lookup(key: "p123456", pile: "pileId")),
                       .resolved(.pile(id: "pileId")))
        XCTAssertEqual(resolveNick("a123456", lookup: lookup(key: "a123456", auth: "authId")),
                       .resolved(.author(id: "authId")))
    }

    func testRetiredNotANickInvalidNotFound() {
        let at = Date(timeIntervalSince1970: 1_700_000_000)
        XCTAssertEqual(resolveNick("n123456", lookup: lookup(key: "n123456", retired: true, name: "Old Note", retiredAt: at)),
                       .retired(key: "n123456", name: "Old Note", retiredAt: at))
        XCTAssertEqual(resolveNick("hello", lookup: nil), .notANick)
        XCTAssertEqual(resolveNick("x123456", lookup: nil), .notANick)
        XCTAssertEqual(resolveNick("n12345", lookup: nil), .notANick)
        XCTAssertEqual(resolveNick("n123456", lookup: nil), .notFound)
        // Returned key whose type letter has no matching id field.
        XCTAssertEqual(resolveNick("n123456", lookup: lookup(key: "n123456")), .invalid)
    }

    func testNickShapeAndMessages() {
        XCTAssertTrue(isNickShape("a000001"))
        XCTAssertFalse(isNickShape("A000001"))
        XCTAssertFalse(isNickShape("n12345a"))
        XCTAssertEqual(retiredNickMessage(key: "n123456", name: nil, retiredAt: nil),
                       "n123456 pointed to something that has since been deleted.")
        let named = retiredNickMessage(key: "w111111", name: "Some Book", retiredAt: nil)
        XCTAssertEqual(named, "w111111 pointed to “Some Book”, which was deleted.")
        let dated = retiredNickMessage(key: "w111111", name: "Some Book", retiredAt: Date(timeIntervalSince1970: 1_700_000_000))
        XCTAssertTrue(dated.hasPrefix("w111111 pointed to “Some Book”, which was deleted on "))
    }

    func testTitlesAndGroupedCounts() {
        XCTAssertEqual(titleWithNick("My Note", nick: "n123456"), "My Note")
        XCTAssertEqual(titleWithNick("My Note", nick: nil), "My Note")
        XCTAssertEqual(notePageTitle(title: "T", text: "x", nick: nil), "T")
        XCTAssertEqual(notePageTitle(title: "", text: "body text", nick: "n000002"), "body text")
        XCTAssertEqual(notePageTitle(title: nil, text: nil, nick: nil), "Untitled Note")
        XCTAssertEqual(groupedCount(999), "999")
        XCTAssertEqual(groupedCount(1234567).filter(\.isNumber), "1234567")
        XCTAssertNotEqual(groupedCount(1234567), "1234567")
    }
}

final class MaintenanceDecodingTests: XCTestCase {
    /// The server sends `issue` as a number; decoding it as a string
    /// failed the whole maintenance list (#398).
    func testMaintenanceItemDecodesNumericIssue() throws {
        let json = """
        {"id":"trim-names","title":"Trim names","issue":51,\
        "description":"Trim whitespace","pending":true,"lastRun":null}
        """
        let item = try JSONDecoder().decode(MaintenanceItem.self, from: Data(json.utf8))
        XCTAssertEqual(item.issue, 51)
        XCTAssertEqual(item.title, "Trim names")
        XCTAssertEqual(item.pending, true)
    }
}

// MARK: - U6 markdown blocks, status, worn

final class MarkdownBlockTests: XCTestCase {
    func testHeadingsListsCodeQuoteAndBreak() {
        let blocks = markdownBlocks("""
        # Title
        Some *text* here.

        - one
        - two

        1. first
        2. second

        > quoted line

        ```
        let x = "*not italic*"
        ```

        ---

        Done.
        """)
        XCTAssertEqual(blocks, [
            .heading(level: 1, text: "Title"),
            .paragraph("Some *text* here."),
            .bulletList(["one", "two"]),
            .numberedList(start: 1, items: ["first", "second"]),
            .blockquote("quoted line"),
            .code("let x = \"*not italic*\""),
            .thematicBreak,
            .paragraph("Done."),
        ])
    }

    func testTableAndSetextAndMultilineParagraph() {
        let blocks = markdownBlocks("""
        Heading Two
        -----------

        first line
        second line

        | A | B |
        | --- | --- |
        | 1 | 2 |
        | 3 | 4 |
        """)
        XCTAssertEqual(blocks, [
            .heading(level: 2, text: "Heading Two"),
            .paragraph("first line\nsecond line"),
            .table(header: ["A", "B"], rows: [["1", "2"], ["3", "4"]]),
        ])
    }

    func testLiteralMarkdownCharactersSurviveInlineParse() {
        let s = markdownInline("2 * 3 _ [brackets] and a_b_c", linksFocusable: true, rewriteNicks: false)
        XCTAssertEqual(String(s.characters), "2 * 3 _ [brackets] and a_b_c")
    }

    func testInlineLinksStrippedWhenNotFocusable() {
        let src = "see [the site](https://example.com) now"
        let linked = markdownInline(src, linksFocusable: true, rewriteNicks: false)
        XCTAssertTrue(linked.runs.contains { $0.link != nil })
        let plain = markdownInline(src, linksFocusable: false, rewriteNicks: false)
        XCTAssertFalse(plain.runs.contains { $0.link != nil })
        XCTAssertEqual(String(plain.characters), "see the site now")
    }

    func testNickRewritingLinksBareNicksOnly() {
        let s = markdownInline("see n123456 and [w999](https://example.com) and x123", linksFocusable: true, rewriteNicks: true)
        let links = s.runs.compactMap { $0.link?.absoluteString }
        XCTAssertEqual(links, ["commonplace://n123456", "https://example.com"])
    }
}

// MARK: - Stored HTML in article markdown (#569)

final class ArticleHTMLCleaningTests: XCTestCase {
    private func blocks(_ markdown: String) -> [MarkdownBlock] {
        markdownBlocks(articleMarkdownCleaningHTML(markdown))
    }

    func testParagraphTagsBecomeParagraphBreaks() {
        XCTAssertEqual(blocks("<p>First para.</p><p>Second para.</p>"), [
            .paragraph("First para."),
            .paragraph("Second para."),
        ])
        // The issue's inline form: the break must survive, not just
        // lose the tags.
        XCTAssertEqual(articleMarkdownCleaningHTML("one</p><p>two"), "one\n\ntwo")
    }

    func testMarkupBearingArticleTextRendersClean() {
        let stored = "<p>Body text runs on<sup>1</sup> until it stops.</p>"
            + "<p>Next thought, with a <a href=\"https://example.com\">link</a> "
            + "and <em>emphasis</em>.</p>"
        let cleaned = articleMarkdownCleaningHTML(stored)
        XCTAssertFalse(cleaned.contains("<p>"), cleaned)
        XCTAssertFalse(cleaned.contains("<sup>"), cleaned)
        XCTAssertEqual(markdownBlocks(cleaned), [
            .paragraph("Body text runs on\u{00B9} until it stops."),
            .paragraph("Next thought, with a [link](https://example.com) and *emphasis*."),
        ])
    }

    func testSupAndSubBecomeScriptCharacters() {
        XCTAssertEqual(articleMarkdownCleaningHTML("marker<sup>12</sup> end"),
                       "marker\u{00B9}\u{00B2} end")
        XCTAssertEqual(articleMarkdownCleaningHTML("H<sub>2</sub>O"), "H\u{2082}O")
        // No raised form for these letters: the text stays, tags go.
        XCTAssertEqual(articleMarkdownCleaningHTML("x<sup>abc</sup>y"), "xabcy")
    }

    func testBreaksRulesListsAndHeadings() {
        XCTAssertEqual(blocks("a<br>b"), [.paragraph("a\nb")])
        XCTAssertEqual(blocks("a<hr>b"), [.paragraph("a"), .thematicBreak, .paragraph("b")])
        XCTAssertEqual(blocks("<ul><li>one</li><li>two</li></ul>"), [.bulletList(["one", "two"])])
        XCTAssertEqual(blocks("<h2>Head</h2><p>body</p>"), [
            .heading(level: 2, text: "Head"),
            .paragraph("body"),
        ])
    }

    func testInlineTagsBecomeMarkdown() {
        XCTAssertEqual(
            articleMarkdownCleaningHTML(
                "<strong>bold</strong> <em>em</em> <a href=\"https://example.com\">link</a>"),
            "**bold** *em* [link](https://example.com)")
        XCTAssertEqual(
            articleMarkdownCleaningHTML("<img src=\"https://e.com/a.png\" alt=\"A\">"),
            "![A](https://e.com/a.png)")
    }

    func testUnknownTagsDropButTextStaysAndScriptVanishes() {
        XCTAssertEqual(
            articleMarkdownCleaningHTML("<span class=\"x\">keep me</span> <mark>too</mark>"),
            "keep me too")
        XCTAssertEqual(articleMarkdownCleaningHTML("<script>evil()</script>Keep"), "Keep")
    }

    func testCodeFencesAndSpansStayVerbatim() {
        XCTAssertEqual(blocks("```\n<p>x</p>\n```\n\n<p>y</p>"), [
            .code("<p>x</p>"),
            .paragraph("y"),
        ])
        XCTAssertEqual(blocks("use `<p>` here <p>next</p>"), [
            .paragraph("use `<p>` here"),
            .paragraph("next"),
        ])
    }

    func testProseAnglesAndPlainMarkdownUntouched() {
        let prose = "a < b and c > d, heart <3"
        XCTAssertEqual(articleMarkdownCleaningHTML(prose), prose)
        let plain = "# Title\n\nSome *markdown* &amp; entities.\n"
        XCTAssertEqual(articleMarkdownCleaningHTML(plain), plain)
        // Entities are the inline parser's job, not the cleaner's.
        let rendered = markdownInline(
            articleMarkdownCleaningHTML("fish &amp; chips <p>next</p>"),
            linksFocusable: true, rewriteNicks: false)
        XCTAssertTrue(String(rendered.characters).contains("fish & chips"))
    }
}

final class NoteStatusTextTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func daysAgo(_ d: Double) -> Date { now.addingTimeInterval(-d * 86_400) }

    func testUsesServerReviewState() {
        var n = Note()
        n.reviewState = "unreviewed"; n.reviewedAt = daysAgo(1); n.reviewCount = 0
        XCTAssertTrue(noteStatusText(note: n, now: now).contains("never reviewed"))

        var o = Note()
        o.reviewState = "overdue"; o.reviewedAt = daysAgo(40); o.reviewDueAt = daysAgo(20); o.reviewCount = 1
        let overdue = noteStatusText(note: o, now: now)
        XCTAssertTrue(overdue.contains("reviewed last month (1×)"), overdue)
        XCTAssertTrue(overdue.contains("overdue (due 3 weeks ago)"), overdue)

        var s = Note()
        s.reviewState = "scheduled"; s.reviewedAt = daysAgo(1); s.reviewDueAt = daysAgo(-5); s.reviewCount = 2
        XCTAssertTrue(noteStatusText(note: s, now: now).contains("due in 5 days"))
    }

    func testFallsBackToRatingCountWithoutState() {
        var n = Note()
        n.reviewedAt = daysAgo(1)
        XCTAssertTrue(noteStatusText(note: n, now: now).contains("never reviewed"))
    }

    func testCreatedEditedOpenedPartsJoinInWebOrder() {
        var n = Note()
        n.createdAt = daysAgo(2); n.updatedAt = daysAgo(1)
        n.reviewState = "unreviewed"
        n.lastOpenedAt = daysAgo(0.5); n.openCount = 7
        XCTAssertEqual(noteStatusText(note: n, now: now),
                       "Created 2 days ago · edited yesterday · never reviewed · opened 12 hours ago (7×)")

        var m = Note()
        m.reviewState = "unreviewed"
        XCTAssertEqual(noteStatusText(note: m, now: now), "never reviewed · never opened")
    }

    func testRelativeLabels() {
        XCTAssertEqual(relativeTimeLabel(for: now.addingTimeInterval(-30), now: now), "just now")
        XCTAssertEqual(relativeTimeLabel(for: daysAgo(1), now: now), "yesterday")
        XCTAssertEqual(relativeTimeLabel(for: daysAgo(-1), now: now), "tomorrow")
        XCTAssertEqual(relativeTimeLabel(for: daysAgo(-14), now: now), "in 2 weeks")
        XCTAssertEqual(relativeTimeLabel(for: daysAgo(400), now: now), "last year")
    }
}

final class WornTests: XCTestCase {
    func testThresholdsAndTitle() {
        // #656: every Fibonacci boundary, plus the approved
        // cool-to-warm progression's first and last steps.
        let cases: [(Int?, Int?)] = [
            (nil, nil), (0, nil), (1, 1), (2, 1), (3, 2), (4, 2),
            (5, 3), (7, 3), (8, 4), (12, 4), (13, 5), (20, 5),
            (21, 6), (33, 6), (34, 7), (54, 7), (55, 8), (200, 8),
        ]
        for (count, step) in cases {
            XCTAssertEqual(wornStripeStep(openCount: count), step,
                           "openCount \(String(describing: count))")
        }
        XCTAssertEqual(wornProgressionHex.count, 8)
        XCTAssertEqual(wornProgressionHex.first?.light, 0x2E7D32)
        XCTAssertEqual(wornProgressionHex.last?.light, 0xB3261E)
        XCTAssertNil(wornTitle(openCount: 0))
        XCTAssertEqual(wornTitle(openCount: 1), "Opened 1 time")
        XCTAssertEqual(wornTitle(openCount: 12), "Opened 12 times")
    }
}

final class NoteListCoreTests: XCTestCase {
    func testViewModeCompactSet() {
        XCTAssertTrue(NoteViewMode.slim.isCompact)
        XCTAssertTrue(NoteViewMode.grid.isCompact)
        XCTAssertTrue(NoteViewMode.tile.isCompact)
        XCTAssertFalse(NoteViewMode.full.isCompact)
        XCTAssertFalse(NoteViewMode.result.isCompact)
    }

    func testLastPageAndPagerLabel() {
        XCTAssertNil(noteListLastPage(total: nil, pageSize: 500))
        XCTAssertNil(noteListLastPage(total: 10, pageSize: nil))
        XCTAssertEqual(noteListLastPage(total: 0, pageSize: 500), 1)
        XCTAssertEqual(noteListLastPage(total: 501, pageSize: 500), 2)
        XCTAssertEqual(noteListPagerLabel(page: 2, lastPage: 3, total: 1400, pageLoading: false),
                       "p. 2 of 3 · 1,400 notes")
        XCTAssertEqual(noteListPagerLabel(page: 1, lastPage: 1, total: 4, pageLoading: false),
                       "p. 1 of 1")
        XCTAssertEqual(noteListPagerLabel(page: 2, lastPage: nil, total: nil, pageLoading: true),
                       "p. …")
        XCTAssertTrue(noteListCanPageForward(page: 1, lastPage: 2, atEnd: false, pageLoading: false))
        XCTAssertFalse(noteListCanPageForward(page: 2, lastPage: 2, atEnd: false, pageLoading: false))
        XCTAssertFalse(noteListCanPageForward(page: 1, lastPage: nil, atEnd: true, pageLoading: false))
    }

    func testMoveCrossesPages() {
        func move(_ cur: Int?, _ step: Int, page: Int = 1) -> NoteListMove {
            noteListMove(currentIndex: cur, count: 3, step: step, page: page,
                         lastPage: 2, atEnd: false, pages: true, pageLoading: false)
        }
        XCTAssertEqual(move(nil, 1), .focus(0))
        XCTAssertEqual(move(nil, -1), .focus(0))
        XCTAssertEqual(move(0, 1), .focus(1))
        XCTAssertEqual(move(2, 1), .nextPageFirst)
        XCTAssertEqual(move(0, -1, page: 2), .prevPageLast)
        XCTAssertEqual(move(0, -1, page: 1), .none)
        XCTAssertEqual(noteListMove(currentIndex: 2, count: 3, step: 1, page: 2,
                                    lastPage: 2, atEnd: false, pages: true, pageLoading: false),
                       .none)
    }

    func testFetchTwice() async {
        var attempts = 0
        let ok: Int? = await fetchTwice {
            attempts += 1
            if attempts < 2 { throw APIError.transport("down") }
            return 7
        }
        XCTAssertEqual(ok, 7)
        XCTAssertEqual(attempts, 2)
        let failed: Int? = await fetchTwice { throw APIError.transport("down") }
        XCTAssertNil(failed)
    }

    func testPresentationFallbacks() {
        var n = Note()
        XCTAssertEqual(n.slimTitleChunk, "no title. ")
        XCTAssertEqual(n.tileTitle, "no title.")
        n.title = "Hello"
        XCTAssertEqual(n.slimTitleChunk, "Hello. ")
        XCTAssertEqual(n.tileTitle, "Hello.")
        XCTAssertEqual(imageCountLabel(nil), "")
        XCTAssertEqual(imageCountLabel(0), "")
        XCTAssertEqual(imageCountLabel(1), "[1 image] ")
        XCTAssertEqual(imageCountLabel(3), "[3 images] ")
    }

    func testSnippetWindowsFirstMatch() {
        let text = String(repeating: "a", count: 100) + "NEEDLE" + String(repeating: "b", count: 100)
        let s = NoteSnippet(text: text, query: "needle")
        XCTAssertTrue(s.leadingEllipsis)
        XCTAssertTrue(s.trailingEllipsis)
        XCTAssertEqual(s.before.count, 40)
        XCTAssertEqual(s.highlight, "NEEDLE")
        XCTAssertEqual(s.after.count, 80)
        let whole = NoteSnippet(text: "short", query: "absent")
        XCTAssertEqual(whole.before, "short")
        XCTAssertEqual(whole.highlight, "")
    }

    func testResultTextPlan() {
        var n = Note()
        n.title = "A title"
        n.text = "body with needle inside"
        let titled = NoteResultText(note: n, highlight: "needle", hasAttribution: false)
        XCTAssertEqual(titled.primary, "A title")
        XCTAssertEqual(titled.secondary, "body with needle inside")

        var bare = Note()
        bare.images = ["a.jpg", "b.jpg"]
        let imageOnly = NoteResultText(note: bare, highlight: nil, hasAttribution: false)
        XCTAssertEqual(imageOnly.fallback, "Image note (2 images)")

        var empty = Note()
        empty.ideas = [PopulatedRef(id: "i1", name: "Time")]
        let ideaOnly = NoteResultText(note: empty, highlight: nil, hasAttribution: false)
        XCTAssertEqual(ideaOnly.fallback, "Time")
        XCTAssertNil(ideaOnly.ideaNames)
    }
}

final class NoteEditCoreTests: XCTestCase {
    func testModeScopesAndEditing() {
        XCTAssertFalse(NoteMode.view.isEditing)
        XCTAssertFalse(NoteMode.selected.isEditing)
        XCTAssertTrue(NoteMode.edit.isEditing)
        XCTAssertTrue(NoteMode.editIdeas.isEditing)
        XCTAssertTrue(NoteMode.editPiles.isEditing)
        XCTAssertTrue(NoteMode.editLinks.isEditing)
        XCTAssertNil(NoteMode.view.keyboardScope)
        XCTAssertEqual(NoteMode.selected.keyboardScope, .noteSelected)
        XCTAssertEqual(NoteMode.edit.keyboardScope, .noteEdit)
        XCTAssertEqual(NoteMode.editIdeas.keyboardScope, .noteEditIdeas)
        XCTAssertEqual(NoteMode.editPiles.keyboardScope, .noteEditPiles)
        XCTAssertEqual(NoteMode.editLinks.keyboardScope, .noteEditLinks)
    }

    func testFormatMatchesWebExactly() {
        // Web formatMainText: newlines to spaces, then ONE
        // non-overlapping pass of double-space to single — no trim,
        // no full collapse (three spaces become two).
        XCTAssertEqual(formatNoteText("a\nb  c\n\n d"), "a b c  d")
        XCTAssertEqual(formatNoteText(" x "), " x ")
        XCTAssertEqual(formatNoteText("a    b"), "a  b")
        XCTAssertEqual(formatNoteText(""), "")
    }

    func testTitleNewlineCollapse() {
        XCTAssertEqual(collapsedNoteTitle("a\n\n b \r\n c"), "a b c")
        XCTAssertEqual(collapsedNoteTitle("a  b"), "a  b")
        XCTAssertEqual(collapsedNoteTitle("plain"), "plain")
    }

    func testGuessYearFromURL() {
        XCTAssertEqual(guessYearFromURL("https://x.com/2020/post", currentYear: 2026), 2020)
        XCTAssertEqual(guessYearFromURL("https://x.com/2020", currentYear: 2026), 2020)
        XCTAssertNil(guessYearFromURL("https://x.com/2019/2020/post", currentYear: 2026))
        XCTAssertNil(guessYearFromURL("https://x.com/1899/post", currentYear: 2026))
        XCTAssertEqual(guessYearFromURL("https://x.com/2027/post", currentYear: 2026), 2027)
        XCTAssertNil(guessYearFromURL("https://x.com/2028/post", currentYear: 2026))
        XCTAssertNil(guessYearFromURL("2020", currentYear: 2026))
        XCTAssertNil(guessYearFromURL("https://x.com/20201/post", currentYear: 2026))
        XCTAssertNil(guessYearFromURL("", currentYear: 2026))
        XCTAssertNil(guessYearFromURL(nil, currentYear: 2026))
    }

    func testYearDecision() {
        XCTAssertEqual(NoteYearDecision(field: ""), .clear)
        XCTAssertEqual(NoteYearDecision(field: "2020"), .value(2020))
        XCTAssertEqual(NoteYearDecision(field: "-384"), .value(-384))
        XCTAssertEqual(NoteYearDecision(field: "2099"), .value(2099))
        XCTAssertEqual(NoteYearDecision(field: "2100"), .omit)
        XCTAssertEqual(NoteYearDecision(field: "-5000"), .omit)
        XCTAssertEqual(NoteYearDecision(field: "abc"), .omit)
    }

    func testPutBodyExplicitNullsAndOmittedYear() throws {
        func json(_ body: NotePutBody) throws -> [String: Any] {
            let data = try JSONEncoder().encode(body)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        let cleared = try json(NotePutBody(
            title: "T", text: "x", take: "", urlField: "", yearField: "",
            pageField: "", workId: nil, authorIds: [], peopleIds: ["p1"]))
        XCTAssertTrue(cleared["url"] is NSNull)
        XCTAssertTrue(cleared["page"] is NSNull)
        XCTAssertTrue(cleared["year"] is NSNull)
        XCTAssertTrue(cleared["work"] is NSNull)
        XCTAssertEqual(cleared["title"] as? String, "T")
        XCTAssertEqual((cleared["authors"] as? [String])?.count, 0)
        XCTAssertEqual(cleared["people"] as? [String], ["p1"])

        let filled = try json(NotePutBody(
            title: "", text: "", take: "k", urlField: "https://x", yearField: "-384",
            pageField: "12", workId: "w1", authorIds: ["a1"], peopleIds: []))
        XCTAssertEqual(filled["url"] as? String, "https://x")
        XCTAssertEqual(filled["page"] as? String, "12")
        XCTAssertEqual(filled["year"] as? Int, -384)
        XCTAssertEqual(filled["work"] as? String, "w1")

        // Out-of-range year: web omits the key (server keeps the old year).
        let omitted = try json(NotePutBody(
            title: "", text: "", take: "", urlField: "", yearField: "9999",
            pageField: "", workId: nil, authorIds: [], peopleIds: []))
        XCTAssertNil(omitted["year"])
    }

    func testOcrMergeGuard() {
        // Clean editor adopts the server's auto-OCR text; a typed-in
        // draft is never overwritten (web _serverText guard).
        XCTAssertEqual(
            ocrAdoptedText(draft: "old", lastServer: "old", newServer: "ocr text"),
            "ocr text")
        XCTAssertNil(ocrAdoptedText(draft: "typed", lastServer: "old", newServer: "ocr text"))
        XCTAssertNil(ocrAdoptedText(draft: "old", lastServer: "old", newServer: "old"))
        XCTAssertNil(ocrAdoptedText(draft: "old", lastServer: "old", newServer: nil))
        XCTAssertEqual(
            ocrAdoptedText(draft: "", lastServer: "", newServer: "ocr text"),
            "ocr text")
    }

    func testStartModeResolution() {
        XCTAssertEqual(noteStartMode(editFirst: false, startMode: .selected), .selected)
        XCTAssertEqual(noteStartMode(editFirst: true, startMode: .selected), .edit)
        XCTAssertEqual(noteStartMode(editFirst: false, startMode: .editPiles), .editPiles)
        XCTAssertEqual(noteStartMode(editFirst: true, startMode: .editIdeas), .editIdeas)
        XCTAssertEqual(Route.note(id: "n1", editFirst: false, startMode: .edit).path, "/note/n1/edit")
        XCTAssertEqual(Route.note(id: "n1", editFirst: false, startMode: .editIdeas).path, "/note/n1")
    }

    func testUploadingLabelAndAiTitle() {
        XCTAssertEqual(uploadingLabel(done: 0, total: 1), "Uploading...")
        XCTAssertEqual(uploadingLabel(done: 1, total: 3), "Uploading 1/3")
        XCTAssertTrue(isAiTitle(origin: .suggestion, title: "Idea"))
        XCTAssertFalse(isAiTitle(origin: .typed, title: "Idea"))
        XCTAssertFalse(isAiTitle(origin: .saved, title: "Idea"))
        XCTAssertFalse(isAiTitle(origin: .suggestion, title: ""))
    }
}

// MARK: - U9 entities: EntityEditor + edited-fields-only bodies

final class EntityEditCoreTests: XCTestCase {
    private func json<E: Encodable>(_ body: E) throws -> [String: Any] {
        let data = try JSONEncoder().encode(body)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testEditorLoadCancelSaveCycle() {
        var editor = EntityEditor(empty: PileDraft())
        editor.load(PileDraft(name: "P", startYearText: "1900"))
        XCTAssertFalse(editor.isDirty)
        editor.begin()
        editor.values.name = "Changed"
        XCTAssertTrue(editor.isDirty)
        XCTAssertTrue(editor.editing)
        // Cancel restores the saved values (web useEntityEditor):
        // an abandoned edit must not ride along later.
        editor.cancel()
        XCTAssertEqual(editor.values.name, "P")
        XCTAssertFalse(editor.editing)
        editor.begin()
        editor.values.name = "Kept"
        editor.markSaved()
        XCTAssertEqual(editor.saved.name, "Kept")
        XCTAssertFalse(editor.isDirty)
        XCTAssertFalse(editor.editing)
    }

    func testWorkBodySendsEditedFieldsOnly() throws {
        let saved = WorkDraft(
            name: "Old", originalName: "", authors: [PopulatedRef(id: "a1", name: "Ann")],
            citationInformation: "", url: "https://x.test/2001/a", yearText: "2001", summary: "S")
        var draft = saved
        draft.name = "New"
        draft.yearText = ""
        draft.authors = []
        let body = try json(draft.updateBody(comparedTo: saved))
        XCTAssertEqual(Set(body.keys), ["name", "year", "authors"])
        XCTAssertEqual(body["name"] as? String, "New")
        XCTAssertTrue(body["year"] is NSNull) // cleared year clears
        XCTAssertEqual((body["authors"] as? [String])?.count, 0)
        // No change at all -> empty body (nothing stale echoed back).
        XCTAssertTrue(try json(saved.updateBody(comparedTo: saved)).isEmpty)
        // Unparseable year edit is omitted, stored year survives.
        var badYear = saved
        badYear.yearText = "long ago"
        XCTAssertNil(try json(badYear.updateBody(comparedTo: saved))["year"])
        // Editors/translators ride only when that list changed.
        var credits = saved
        credits.editors = [PopulatedRef(id: "e1", name: "Ed")]
        let creditBody = try json(credits.updateBody(comparedTo: saved))
        XCTAssertEqual(Set(creditBody.keys), ["editors"])
        XCTAssertEqual(creditBody["editors"] as? [String], ["e1"])
    }

    func testAuthorBodyAndUsernames() throws {
        XCTAssertEqual(parseUsernames("smith,  jones ,, "), ["smith", "jones"])
        XCTAssertEqual(parseUsernames(""), [])
        XCTAssertEqual(usernamesDisplay(["smith", "jones"]), "@smith, @jones")
        XCTAssertEqual(usernamesDisplay([]), "")
        let saved = AuthorDraft(name: "A", birthYearText: "1900", deathYearText: "", usernamesText: "a")
        var draft = saved
        draft.usernamesText = "a, b"
        draft.deathYearText = "-384"
        let body = try json(draft.updateBody(comparedTo: saved))
        XCTAssertEqual(Set(body.keys), ["usernames", "death_year"])
        XCTAssertEqual(body["usernames"] as? [String], ["a", "b"])
        XCTAssertEqual(body["death_year"] as? Int, -384)
        // Re-spaced but identical usernames are not an edit.
        var respaced = saved
        respaced.usernamesText = " a "
        XCTAssertTrue(try json(respaced.updateBody(comparedTo: saved)).isEmpty)
    }

    func testAuthorSynonymsDraftAndMatching() throws {
        XCTAssertEqual(
            parseAuthorSynonyms(" Charles  Sanders Peirce ; C S Peirce; c   s peirce "),
            ["Charles Sanders Peirce", "C S Peirce"])
        XCTAssertEqual(
            cleanAuthorSynonyms(
                ["Charles Sanders Peirce", "C. S. Peirce", "C S Peirce"], canonicalName: "C. S. Peirce"),
            ["Charles Sanders Peirce", "C S Peirce"])
        let saved = AuthorDraft(name: "C. S. Peirce", synonymsText: "Charles Sanders Peirce")
        var draft = saved
        draft.synonymsText = "Charles Sanders Peirce; C S Peirce"
        let body = try json(draft.updateBody(comparedTo: saved))
        XCTAssertEqual(body["synonyms"] as? [String], ["Charles Sanders Peirce", "C S Peirce"])
        var author = Author()
        author.name = "C. S. Peirce"
        author.synonyms = ["Charles Sanders Peirce"]
        XCTAssertTrue(isExactAuthorLabel(author, text: "  charles   sanders peirce "))
        XCTAssertEqual(matchedAuthorSynonym(author, query: "Charles San"), "Charles Sanders Peirce")
        XCTAssertNil(matchedAuthorSynonym(author, query: "Peirce"))
        XCTAssertTrue(authorLabelMatchesQuery("Jean-Paul Sartre", query: "paul sar"))
    }

    func testAuthorOnlyNotesExcludeWorkNotes() {
        func note(_ id: String, work: String?) -> Note {
            var n = Note()
            n._id = id
            n.work = work.map { WorkRef(id: $0) }
            return n
        }
        let notes = [note("1", work: "w1"), note("2", work: nil), note("3", work: "w9")]
        let filtered = authorOnlyNotes(notes, workIds: ["w1", "w2"])
        XCTAssertEqual(filtered.compactMap(\._id), ["2", "3"])
        XCTAssertEqual(unfetchedCount(total: 510, fetched: 500), 10)
        XCTAssertEqual(unfetchedCount(total: 3, fetched: 500), 0)
        XCTAssertEqual(unfetchedCount(total: nil, fetched: 5), 0)
    }

    func testIdeaAndPileBodies() throws {
        let savedIdea = IdeaDraft(name: "I", person: false, text: "t")
        var idea = savedIdea
        idea.person = true
        let ideaBody = try json(idea.updateBody(comparedTo: savedIdea))
        XCTAssertEqual(Set(ideaBody.keys), ["person"])
        XCTAssertEqual(ideaBody["person"] as? Bool, true)

        let savedPile = PileDraft(name: "P", startYearText: "1900")
        var pile = savedPile
        pile.startYearText = ""
        pile.text = "overview"
        let pileBody = try json(pile.updateBody(comparedTo: savedPile))
        XCTAssertEqual(Set(pileBody.keys), ["start_year", "text"])
        XCTAssertTrue(pileBody["start_year"] is NSNull)
    }

    func testPileTimeTotalsIsReadingPlusWriting() {
        func entry(_ kind: String, _ minutes: Int) -> TimeEntry {
            var e = TimeEntry()
            e.kind = kind
            e.minutes = minutes
            return e
        }
        let totals = pileTimeTotals([entry("reading", 30), entry("writing", 12),
                                     entry("reading", 10), entry("other", 99)])
        XCTAssertEqual(totals.reading, 40)
        XCTAssertEqual(totals.writing, 12)
        XCTAssertEqual(totals.total, 52) // reading + writing only (web Pile)
        XCTAssertEqual(totals.count, 4)
    }

    func testQuickPhotoNoteTitle() {
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.timeZone = TimeZone(secondsFromGMT: 0)
        comps.year = 2026; comps.month = 11; comps.day = 29
        comps.hour = 13; comps.minute = 45; comps.second = 30
        let title = quickPhotoNoteTitle(comps.date!)
        XCTAssertTrue(title.hasPrefix("Quick Photo Note — "), title)
        XCTAssertTrue(title.contains("Nov 29 2026"), title)
        // Hour is timezone-local like web; only the shape is stable here.
        XCTAssertTrue(title.contains(":45:30"), title)
    }

    func testFormerOutcomeAndNotFound() {
        var alias = NickLookup()
        alias.state = "alias"
        alias.work = "w2"
        XCTAssertEqual(formerOutcome(alias, type: "work"), .forward("w2"))
        // Alias for another type does not forward this page.
        XCTAssertEqual(formerOutcome(alias, type: "idea"), .gone(name: nil))
        var retired = NickLookup()
        retired.name = "Gone Work"
        XCTAssertEqual(formerOutcome(retired, type: "work"), .gone(name: "Gone Work"))
        XCTAssertEqual(formerOutcome(nil, type: "work"), .gone(name: nil))
        XCTAssertTrue(isNotFoundError(APIError.notFound(message: nil)))
        XCTAssertFalse(isNotFoundError(APIError.transport("down")))
        XCTAssertFalse(isNotFoundError(APIError.decoding("bad")))
    }

    func testWorkPageModes() {
        XCTAssertFalse(WorkPageMode.viewing.keyboardIsEditing)
        XCTAssertTrue(WorkPageMode.editing.keyboardIsEditing)
        XCTAssertTrue(WorkPageMode.editPiles.keyboardIsEditing)
        XCTAssertTrue(WorkPageMode.editIdeas.keyboardIsEditing)
        XCTAssertTrue(WorkPageMode.importing.keyboardIsEditing)
    }

    func testDraftsSeedAndApply() {
        var work = Work()
        work.name = "W"
        work.year = -384
        work.url = "https://x.test"
        let draft = WorkDraft(work)
        XCTAssertEqual(draft.yearText, "-384")
        var edited = draft
        edited.name = "W2"
        edited.url = ""
        let applied = edited.applied(to: work)
        XCTAssertEqual(applied.name, "W2")
        XCTAssertNil(applied.url)
        XCTAssertEqual(applied.year, -384)
    }
}

/// U10 QuickBar raw-text commands (web SearchBar handleExecute):
/// direct/view commands match the field value exactly — no trim,
/// no case folding; the entity exact test trims + folds both sides.
final class QuickBarCoreTests: XCTestCase {
    func testDirectCommandsAreRawExact() {
        XCTAssertEqual(quickBarDirectRoute(rawText: "flip"), .flip)
        XCTAssertEqual(quickBarDirectRoute(rawText: "file"), .files)
        XCTAssertEqual(quickBarDirectRoute(rawText: "home"), .notes)
        XCTAssertEqual(quickBarDirectRoute(rawText: "time"), .time(subject: nil))
        XCTAssertNil(quickBarDirectRoute(rawText: "Time"))
        XCTAssertEqual(quickBarDirectRoute(rawText: "writing time"), .time(subject: nil))
        XCTAssertEqual(quickBarDirectRoute(rawText: "reading time"), .time(subject: nil))
        XCTAssertEqual(quickBarDirectRoute(rawText: "time log"), .time(subject: nil))
        XCTAssertNil(quickBarDirectRoute(rawText: "Writing time"))
        XCTAssertNil(quickBarDirectRoute(rawText: "writing time "))
        XCTAssertEqual(quickBarDirectRoute(rawText: "load"), .load)
        XCTAssertEqual(quickBarDirectRoute(rawText: "maintenance"), .maintenance)
        XCTAssertNil(quickBarDirectRoute(rawText: "Flip"))
        XCTAssertNil(quickBarDirectRoute(rawText: "flip "))
        XCTAssertNil(quickBarDirectRoute(rawText: " flip"))
        XCTAssertNil(quickBarDirectRoute(rawText: ""))
    }

    func testViewCommandsAreRawExact() {
        XCTAssertEqual(quickBarViewMode(rawText: "slim"), "slim")
        XCTAssertEqual(quickBarViewMode(rawText: "full"), "full")
        XCTAssertEqual(quickBarViewMode(rawText: "grid"), "grid")
        XCTAssertEqual(quickBarViewMode(rawText: "tile"), "tile")
        XCTAssertNil(quickBarViewMode(rawText: "Slim"))
        XCTAssertNil(quickBarViewMode(rawText: "slim "))
        XCTAssertNil(quickBarViewMode(rawText: "result"))
    }

    func testExactMatchTrimsAndFolds() {
        let options = [(id: "1", name: "Meditations"), (id: "2", name: " Meditations II ")]
        XCTAssertEqual(quickBarExactMatchId(options, text: "meditations"), "1")
        XCTAssertEqual(quickBarExactMatchId(options, text: "  MEDITATIONS "), "1")
        XCTAssertEqual(quickBarExactMatchId(options, text: "Meditations II"), "2")
        XCTAssertNil(quickBarExactMatchId(options, text: "Meditation"))
        XCTAssertNil(quickBarExactMatchId(options, text: "   "))
        XCTAssertNil(quickBarExactMatchId([], text: "Meditations"))
    }

    func testExactMatchAcceptsUniqueSubtitle() {
        let options = [
            (id: "w1", name: "Israel: What Went Wrong?"),
            (id: "w2", name: "What Went Wrong with Economics"),
        ]
        XCTAssertEqual(quickBarExactMatchId(options, text: "what went wrong"), "w1")
        XCTAssertNil(quickBarExactMatchId([
            (id: "a", name: "One: Same Subtitle"),
            (id: "b", name: "Two: Same Subtitle"),
        ], text: "same subtitle"))
    }

    func testFirstArrowChoosesVisibleRowInsteadOfAdvancingPastIt() {
        var state = quickBarArrowHighlight(current: 0, delta: 1, count: 2, chosen: false)
        XCTAssertEqual(state.highlighted, 0)
        XCTAssertTrue(state.chosen)
        state = quickBarArrowHighlight(
            current: state.highlighted, delta: 1, count: 2, chosen: state.chosen)
        XCTAssertEqual(state.highlighted, 1)

        let up = quickBarArrowHighlight(current: 0, delta: -1, count: 3, chosen: false)
        XCTAssertEqual(up.highlighted, 2)
        XCTAssertTrue(up.chosen)
    }

    /// The enriched unified-search note payload (server
    /// `hybridSearch` populated notes) decodes into the shared
    /// `Note` projection Find renders.
    func testUnifiedNoteProjection() throws {
        let json = """
        {"type":"note","score":0.9,"item":{"_id":"n1","title":"T","text":"body",
         "authors":[{"_id":"a1","name":"Seneca"}],
         "work":{"_id":"w1","name":"Letters","authors":[{"_id":"a1","name":"Seneca"}]},
         "ideas":[{"_id":"i1","name":"Stoicism"}],
         "images":["x.jpg"],"openCount":7,"_semantic":true}}
        """
        let item = try JSONDecoder().decode(UnifiedSearchItem.self, from: Data(json.utf8))
        let note = try XCTUnwrap(item.note)
        XCTAssertEqual(note._id, "n1")
        XCTAssertEqual(note.work?.name, "Letters")
        XCTAssertEqual(note.work?.authors?.first?.name, "Seneca")
        XCTAssertEqual(note.ideas?.first?.name, "Stoicism")
        XCTAssertEqual(note.images, ["x.jpg"])
        XCTAssertEqual(note.openCount, 7)
        XCTAssertEqual(item.item?._semantic, true)

        let workJson = #"{"type":"work","item":{"_id":"w1","name":"Letters"}}"#
        let workItem = try JSONDecoder().decode(UnifiedSearchItem.self, from: Data(workJson.utf8))
        XCTAssertNil(workItem.note)
    }
}

/// U11/U13 chrome rules (ChromeCore): the web login error map, the
/// auth-check outcome, theme labels, flip clamping, URL prepend,
/// maintenance labels, and the toast (interceptor) rule.
final class ChromeCoreTests: XCTestCase {
    func testLoginErrorMap() {
        XCTAssertEqual(loginErrorMessage(status: nil, serverMessage: nil),
                       "Can't reach the server — check your connection and try again")
        XCTAssertEqual(loginErrorMessage(status: 503, serverMessage: "down"),
                       "Server unavailable — try again shortly (503)")
        XCTAssertEqual(loginErrorMessage(status: 429, serverMessage: nil),
                       "Too many tries — wait a minute and try again")
        // 400 keeps the server's own text, except the one message
        // the web normalizes; 401/403 always read the same.
        XCTAssertEqual(loginErrorMessage(status: 400, serverMessage: "Username required"),
                       "Username required")
        XCTAssertEqual(loginErrorMessage(status: 400, serverMessage: "Incorrect password"),
                       "Incorrect password")
        XCTAssertEqual(loginErrorMessage(status: 400, serverMessage: nil), "Could not sign in")
        XCTAssertEqual(loginErrorMessage(status: 401, serverMessage: "whatever"), "Incorrect password")
        XCTAssertEqual(loginErrorMessage(status: 403, serverMessage: nil), "Incorrect password")
        XCTAssertEqual(loginErrorMessage(status: 418, serverMessage: nil), "Could not sign in (418)")
        XCTAssertEqual(loginErrorMessage(for: .serverError(status: 500, message: nil)),
                       "Server unavailable — try again shortly (500)")
        XCTAssertEqual(loginErrorMessage(for: .transport("offline")),
                       "Can't reach the server — check your connection and try again")
    }

    func testAuthCheckOutcomeOnly401SignsOut() {
        XCTAssertEqual(authCheckOutcome(for: .unauthorized(message: nil)), .signedOut)
        XCTAssertEqual(authCheckOutcome(for: .serverError(status: 500, message: nil)), .unreachable)
        XCTAssertEqual(authCheckOutcome(for: .forbidden(message: nil)), .unreachable)
        XCTAssertEqual(authCheckOutcome(for: .transport("down")), .unreachable)
        XCTAssertEqual(authCheckOutcome(for: .decoding("bad")), .unreachable)
    }

    func testThemeLabelsAndSymbols() {
        XCTAssertEqual(themeLabel(mode: "system"), "Theme: follow system")
        XCTAssertEqual(themeLabel(mode: "day"), "Theme: day")
        XCTAssertEqual(themeLabel(mode: "night"), "Theme: night")
        XCTAssertEqual(themeSymbol(mode: "day"), "sun.max")
        XCTAssertEqual(themeSymbol(mode: "night"), "moon")
        XCTAssertEqual(themeSymbol(mode: "system"), "circle.lefthalf.filled")
    }

    func testFlipClamping() {
        XCTAssertEqual(flipClampedIndex(0, step: -1, deckCount: 3), 0)
        XCTAssertEqual(flipClampedIndex(2, step: 1, deckCount: 3), 3) // past-end = Done.
        XCTAssertEqual(flipClampedIndex(3, step: 1, deckCount: 3), 3)
        XCTAssertEqual(flipClampedIndex(1, step: -1, deckCount: 0), 0)
    }

    func testImportURLPrepend() {
        XCTAssertEqual(importURLLine("example.com/a"), "https://example.com/a")
        XCTAssertEqual(importURLLine("  http://x.test  "), "http://x.test")
        XCTAssertEqual(importURLLine("HTTPS://x.test"), "HTTPS://x.test")
        XCTAssertNil(importURLLine("   "))
    }

    func testMaintenanceLabels() {
        XCTAssertEqual(maintenanceLastRunLabel(status: "running", ok: nil, startedAt: "T", finishedAt: nil),
                       "Running since T")
        XCTAssertEqual(maintenanceLastRunLabel(status: "interrupted", ok: nil, startedAt: "T", finishedAt: nil),
                       "Interrupted T (the server stopped mid-run)")
        XCTAssertEqual(maintenanceLastRunLabel(status: nil, ok: true, startedAt: nil, finishedAt: "F"), "Ran F")
        XCTAssertEqual(maintenanceLastRunLabel(status: nil, ok: false, startedAt: nil, finishedAt: nil), "Failed")
        XCTAssertEqual(maintenanceOutputHeader(dryRun: true, status: "running"), "Dry run (running…)")
        XCTAssertEqual(maintenanceOutputHeader(dryRun: false, status: "failed"), "Run (failed)")
        XCTAssertEqual(maintenanceOutputHeader(dryRun: nil, status: "interrupted"),
                       "Run (interrupted: the server stopped before it finished)")
        XCTAssertEqual(maintenanceOutputHeader(dryRun: false, status: "done"), "Run (finished)")
    }

    func testToastRuleSuppresses401() {
        XCTAssertNil(toastMessage(for: .unauthorized(message: "no")))
        XCTAssertEqual(toastMessage(for: .serverError(status: 500, message: nil)), "Request failed (500)")
        XCTAssertEqual(toastMessage(for: .clientError(status: 413, message: "too big")), "too big")
        XCTAssertEqual(toastMessage(for: .transport("offline")), "offline")
    }

    func testMaintenanceLastRunDecodes() throws {
        let json = """
        {"id":"t1","title":"Fix","issue":376,"pending":false,
         "lastRun":{"status":"done","ok":true,"finishedAt":"2026-11-27T10:00:00.000Z"}}
        """
        let item = try APIClient.makeDecoder().decode(MaintenanceItem.self, from: Data(json.utf8))
        XCTAssertEqual(item.lastRun?.status, "done")
        XCTAssertEqual(item.lastRun?.ok, true)
        XCTAssertNotNil(item.lastRun?.finishedAt)
    }
}

// MARK: - U14 data stores core

final class DataStoresCoreTests: XCTestCase {
    func testCancellationClassification() {
        XCTAssertTrue(isCancellation(CancellationError()))
        XCTAssertTrue(isCancellation(URLError(.cancelled)))
        XCTAssertTrue(isCancellation(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)))
        XCTAssertFalse(isCancellation(URLError(.notConnectedToInternet)))
        XCTAssertFalse(isCancellation(APIError.transport("offline")))
    }

    func testUploadMIMEFromData() {
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00])
        let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        let gif = Data("GIF89a".utf8)
        // Bytes win over a lying filename; extension follows bytes.
        XCTAssertEqual(uploadImageParts(data: png, filename: "photo.jpg").mime, "image/png")
        XCTAssertEqual(uploadImageParts(data: png, filename: "photo.jpg").filename, "photo.png")
        XCTAssertEqual(uploadImageParts(data: jpeg, filename: "scan.png").filename, "scan.jpg")
        XCTAssertEqual(uploadImageParts(data: gif, filename: "a.jpg").mime, "image/gif")
        // Unknown bytes fall back to the extension, then JPEG.
        XCTAssertEqual(uploadImageParts(data: Data([0x00]), filename: "x.png").mime, "image/png")
        XCTAssertEqual(uploadImageParts(data: Data(), filename: "x").mime, "image/jpeg")
        XCTAssertEqual(uploadImageParts(data: Data(), filename: "x").filename, "x.jpg")
    }

    func testIsPdfFileSniffsMagicAndName() {
        let pdf = Data("%PDF-1.7\n".utf8)
        XCTAssertTrue(isPdfFile(data: pdf, filename: "scan.bin"))
        XCTAssertTrue(isPdfFile(data: nil, filename: "Paper.PDF"))
        XCTAssertTrue(isPdfFile(data: Data("junk".utf8), filename: "paper.pdf"))
        XCTAssertFalse(isPdfFile(data: Data([0xFF, 0xD8, 0xFF]), filename: "photo.jpg"))
        XCTAssertFalse(isPdfFile(data: nil, filename: "notes.txt"))
        XCTAssertFalse(isPdfFile(data: Data(), filename: "x"))
    }

    func testPdfUploadResultDecodes() throws {
        let json = """
        {"data":{"pdf":{"_id":"p1","filename":"paper.pdf","pageCount":12},"existed":true}}
        """
        let result = try APIClient.makeDecoder().decode(
            APIEnvelope<APIClient.PdfUploadResult>.self, from: Data(json.utf8)).data
        XCTAssertTrue(result.existed)
        XCTAssertEqual(result.pdf?._id, "p1")
    }

    func testImageCacheKeyPrefersFilename() {
        XCTAssertEqual(noteImageCacheKey(filename: "abc-photo.jpg", noteId: "n1", index: 2),
                       "img:abc-photo.jpg")
        XCTAssertEqual(noteImageCacheKey(filename: nil, noteId: "n1", index: 2), "img:n1-2")
        XCTAssertEqual(noteImageCacheKey(filename: "", noteId: "n1", index: 1), "img:n1-1")
    }

    func testSidebarTTLStaleness() {
        let now = Date(timeIntervalSince1970: 10_000)
        XCTAssertTrue(sidebarCacheIsStale(fetchedAt: nil, now: now))
        XCTAssertFalse(sidebarCacheIsStale(fetchedAt: now.addingTimeInterval(-299), now: now))
        XCTAssertTrue(sidebarCacheIsStale(fetchedAt: now.addingTimeInterval(-300), now: now))
        XCTAssertTrue(sidebarCacheIsStale(fetchedAt: now.addingTimeInterval(-301), now: now))
    }

    func testPinOpsOverlay() {
        let confirmed = [PinItem(type: "note", id: "a", label: "A"),
                         PinItem(type: "pile", id: "b", label: "B")]
        let queue = [PinSyncOp(op: "unpin", type: "note", id: "a", at: 1),
                     PinSyncOp(op: "pin", type: "work", id: "c", label: "C", at: 2)]
        let out = applyPinOps(confirmed: confirmed, queue: queue)
        XCTAssertEqual(out.map(\.id), ["c", "b"])
        XCTAssertEqual(out.first?.pending, true)
        XCTAssertEqual(applyPinOps(confirmed: confirmed, queue: []).map(\.id), ["a", "b"])
    }

    func testEntityCacheFreshensAndRemoves() {
        var stale = Note(); stale._id = "n1"; stale.title = "old"
        var other = Note(); other._id = "n2"; other.title = "two"
        var cache = EntityCache()
        cache.upsert([stale, other])
        var edited = Note(); edited._id = "n1"; edited.title = "new"
        cache.upsert(edited)
        XCTAssertEqual(cache.freshened([stale, other]).map(\.title), ["new", "two"])
        XCTAssertEqual(cache.note(id: "n1")?.title, "new")
        cache.remove(noteId: "n1")
        XCTAssertNil(cache.note(id: "n1"))
        XCTAssertEqual(cache.freshened(stale).title, "old")
        // Id-less notes pass through untouched.
        var anon = Note(); anon.title = "anon"
        XCTAssertEqual(cache.freshened(anon).title, "anon")
    }

    func testInFlightCacheSharesAndEvictsOnFailure() async {
        let cache = InFlightCache<String>()
        actor Counter { var n = 0; func bump() -> Int { n += 1; return n } }
        let counter = Counter()
        // The fetch must stay in flight long enough for the second
        // caller to arrive; an instant fetch can finish (and be
        // evicted, by design) before the sibling task is scheduled.
        async let a = cache.value(for: "k") { _ = await counter.bump(); try? await Task.sleep(nanoseconds: 200_000_000); return "v1" }
        async let b = cache.value(for: "k") { _ = await counter.bump(); try? await Task.sleep(nanoseconds: 200_000_000); return "v2" }
        let (ra, rb) = await (a, b)
        XCTAssertEqual(ra, rb)
        let runs = await counter.n
        XCTAssertEqual(runs, 1, "concurrent callers share one fetch")
        // A nil (failed) fetch is evicted: the next call retries.
        let failed = await cache.value(for: "f") { _ = await counter.bump(); return nil }
        XCTAssertNil(failed)
        let retried = await cache.value(for: "f") { _ = await counter.bump(); return "ok" }
        XCTAssertEqual(retried, "ok")
        let total = await counter.n
        XCTAssertEqual(total, 3)
    }

    func testPagedCarriesTotal() {
        let paged = Paged(value: [1, 2], total: 42)
        XCTAssertEqual(paged.value, [1, 2])
        XCTAssertEqual(paged.total, 42)
        XCTAssertNil(Paged(value: "x", total: nil).total)
    }
}

final class NotesWidgetSnapshotTests: XCTestCase {
    func testFeaturedReviewNoteRotatesHourlyAndWraps() {
        let notes = (0..<3).map { WidgetNote(id: "n\($0)", title: "Note \($0)", excerpt: "") }
        let snapshot = NotesWidgetSnapshot(updatedAt: Date(), reviewNotes: notes, recentNotes: [])
        let base = Date(timeIntervalSince1970: 3600 * 100)
        XCTAssertEqual(featuredReviewNote(in: snapshot, at: base)?.id, "n1")
        XCTAssertEqual(featuredReviewNote(in: snapshot, at: base.addingTimeInterval(3600))?.id, "n2")
        XCTAssertEqual(featuredReviewNote(in: snapshot, at: base.addingTimeInterval(7200))?.id, "n0")
        XCTAssertNil(featuredReviewNote(in: nil, at: base))
    }

    func testStatusPilesScopeShowPileSelection() {
        let snapshot = PilesWidgetSnapshot(
            updatedAt: Date(timeIntervalSince1970: 0),
            piles: [
                WidgetPile(id: "topic", name: "Economics"),
                WidgetPile(id: "reading", name: "status: reading"),
                WidgetPile(id: "toread", name: "Status - To read"),
                WidgetPile(id: "wordy", name: "Statuses"),
                WidgetPile(id: "plain", name: " status"),
            ]
        )
        XCTAssertEqual(snapshot.statusPiles.map(\.id), ["reading", "toread", "wordy", "plain"],
                       "the rule is a literal name prefix, as asked")
        XCTAssertEqual(snapshot.statusPile(id: nil)?.id, "reading")
        XCTAssertEqual(snapshot.statusPile(id: "toread")?.id, "toread")
        XCTAssertEqual(snapshot.statusPile(id: "topic")?.id, "reading",
                       "a saved non-status choice falls back to the first status pile")
    }

    func testPileWidgetWorkCarriesAuthorLineAndOldSnapshotsStillDecode() throws {
        let work = WidgetPileWork(id: "w1", name: "Demons", authorLine: "Fyodor Dostoevsky")
        XCTAssertEqual(work.authorLine, "Fyodor Dostoevsky")

        let legacy = Data(#"{"id":"w0","name":"Legacy Work"}"#.utf8)
        let decoded = try JSONDecoder().decode(WidgetPileWork.self, from: legacy)
        XCTAssertNil(decoded.authorLine)

        XCTAssertNil(widgetAuthorLine([nil, "  "]))
        XCTAssertEqual(widgetAuthorLine(["Ada Lovelace"]), "Ada Lovelace")
        XCTAssertEqual(widgetAuthorLine(["Ada Lovelace", "Charles Babbage"]),
                       "Ada Lovelace & Charles Babbage")
        XCTAssertEqual(widgetAuthorLine(["A", "B", "C"]), "A, B & C")
    }

    func testPileWidgetSnapshotSelectionAndWorksCache() {
        var snapshot = PilesWidgetSnapshot(
            updatedAt: Date(timeIntervalSince1970: 0),
            piles: [
                WidgetPile(id: "p1", name: "Reading"),
                WidgetPile(id: "p2", name: "Archive"),
            ]
        )
        XCTAssertEqual(snapshot.pile(id: nil)?.id, "p1")
        XCTAssertEqual(snapshot.pile(id: "p2")?.name, "Archive")
        XCTAssertEqual(snapshot.pile(id: "gone")?.id, "p1", "a deleted choice falls back, never blanks")
        snapshot.setWorks([WidgetPileWork(id: "w1", name: "Work One")], forPile: "p2")
        XCTAssertEqual(snapshot.pile(id: "p2")?.works.map(\.name), ["Work One"])
    }

    func testRemoveReviewNote() {
        var snapshot = NotesWidgetSnapshot(
            updatedAt: Date(),
            reviewNotes: [WidgetNote(id: "a", title: "A", excerpt: ""), WidgetNote(id: "b", title: "B", excerpt: "")],
            recentNotes: [WidgetNote(id: "a", title: "A", excerpt: "")]
        )
        snapshot.removeReviewNote(id: "a")
        XCTAssertEqual(snapshot.reviewNotes.map(\.id), ["b"])
        XCTAssertEqual(snapshot.recentNotes.map(\.id), ["a"], "recents are history, not the deck")
    }
}

/// #464: web `site/Timeline.tsx` range rules — default 1000 BC to
/// the present year, full range on request, rows outside the
/// visible range counted, open spans ending at the present.
final class TimelineRangeTests: XCTestCase {
    func testDefaultRangeClampsTo1000BCAndPresent() {
        let full = TimelineRange(min: -10000, max: 2100)
        let visible = timelineVisibleRange(full: full, showFull: false, currentYear: 2026)
        XCTAssertEqual(visible.min, -1000)
        XCTAssertEqual(visible.max, 2026)
    }

    func testShowFullReturnsFullRange() {
        let full = TimelineRange(min: -10000, max: 2100)
        let visible = timelineVisibleRange(full: full, showFull: true, currentYear: 2026)
        XCTAssertEqual(visible.min, -10000)
        XCTAssertEqual(visible.max, 2100)
    }

    func testRangeInsideDefaultIsUnchanged() {
        let full = TimelineRange(min: 1200, max: 2000)
        let visible = timelineVisibleRange(full: full, showFull: false, currentYear: 2026)
        XCTAssertEqual(visible.min, 1200)
        XCTAssertEqual(visible.max, 2000)
    }

    func testDegenerateClampFallsBackToFull() {
        // Everything sits before 1000 BC: clamping would invert
        // the range, so the full range wins (web rule).
        let full = TimelineRange(min: -8000, max: -5000)
        let visible = timelineVisibleRange(full: full, showFull: false, currentYear: 2026)
        XCTAssertEqual(visible.min, -8000)
        XCTAssertEqual(visible.max, -5000)
    }

    func testSpanVisibilityAndOpenEnd() {
        let range = TimelineRange(min: -1000, max: 2026)
        XCTAssertFalse(timelineSpanVisible(start: -9000, end: -8000, range: range))
        XCTAssertTrue(timelineSpanVisible(start: -9000, end: -500, range: range))
        XCTAssertTrue(timelineSpanVisible(start: 1900, end: nil, range: range),
                      "an open span runs to the present")
        XCTAssertFalse(timelineSpanVisible(start: 3000, end: 3100, range: range))
    }

    func testPointVisibilityIsInclusive() {
        let range = TimelineRange(min: -1000, max: 2026)
        XCTAssertTrue(timelinePointVisible(year: -1000, range: range))
        XCTAssertTrue(timelinePointVisible(year: 2026, range: range))
        XCTAssertFalse(timelinePointVisible(year: -1001, range: range))
        XCTAssertFalse(timelinePointVisible(year: 2027, range: range))
    }

    func testTimelineDecodesPileSubset() throws {
        let json = """
        {"authors":[],"ideas":[],"piles":[],"works":[],"noteYears":[],
         "derivedNoteCount":0,"range":{"min":1900,"max":2026},
         "subset":{"type":"pile","id":"p1","name":"Essays"},"undatedWorks":3}
        """
        let data = try JSONDecoder().decode(TimelineData.self, from: Data(json.utf8))
        XCTAssertEqual(data.subset?.type, "pile")
        XCTAssertEqual(data.subset?.id, "p1")
        XCTAssertEqual(data.subset?.name, "Essays")
        XCTAssertEqual(data.undatedWorks, 3)
    }
}

/// #465: web `site/RelatedNotes.tsx` `pickRelated` — nearest
/// first, self and linked dropped, list refills to the count.
final class RelatedPickTests: XCTestCase {
    private func note(_ id: String) -> Note {
        var n = Note()
        n._id = id
        return n
    }

    func testDropsSelfAndLinkedAndRefills() {
        let candidates = (1...8).map { note("n\($0)") }
        let picked = pickRelatedNotes(candidates: candidates,
                                      excludeIds: ["self", "n2", "n4"], count: 3)
        XCTAssertEqual(picked.map(\._id), ["n1", "n3", "n5"])
    }

    func testDedupesAndKeepsOrder() {
        let candidates = [note("b"), note("a"), note("b"), note("c")]
        let picked = pickRelatedNotes(candidates: candidates, excludeIds: [], count: 10)
        XCTAssertEqual(picked.map(\._id), ["b", "a", "c"])
    }

    func testSkipsNotesWithoutId() {
        let picked = pickRelatedNotes(candidates: [Note(), note("x")],
                                      excludeIds: [], count: 10)
        XCTAssertEqual(picked.map(\._id), ["x"])
    }
}

/// Dialog accept + modifier-hold: Ctrl+A accepts an open
/// dialog (#611 — Cmd+A never does; it stays native
/// select-all), destructive confirms excluded unless sole
/// primary; hints track the held modifier only.
final class DialogAcceptPolicyTests: XCTestCase {
    func testDialogScopeOutranksEverything() {
        let order = KeyboardScopeID.dispatchOrder([.global, .noteEdit, .dialog, .autocomplete])
        XCTAssertEqual(order.first, .dialog)
        let hit = KeyboardResolver.resolve(
            chord: .ctrl("a"), activeScopes: [.dialog, .noteEdit])
        XCTAssertEqual(hit?.id, ShortcutID.dialogAccept)
        // Cmd+A never resolves to the dialog accept (#611):
        // it must stay native select-all, dialog or not.
        let cmdHit = KeyboardResolver.resolve(
            chord: .cmd("a"), activeScopes: [.dialog, .global])
        XCTAssertNil(cmdHit)
    }

    func testAcceptChordsAreExact() {
        XCTAssertTrue(KeyChord.ctrl("a").isDialogAccept)
        XCTAssertFalse(KeyChord.cmd("a").isDialogAccept)
        XCTAssertFalse(KeyChord.plain("a").isDialogAccept)
        XCTAssertFalse(KeyChord.shift("a").isDialogAccept)
        XCTAssertFalse(KeyChord(key: "a", modifiers: [.command, .shift]).isDialogAccept)
        XCTAssertFalse(KeyChord(key: "a", modifiers: [.control, .option]).isDialogAccept)
        XCTAssertFalse(KeyChord.ctrl("b").isDialogAccept)
    }

    func testDestructiveExclusionAndSolePrimaryException() {
        XCTAssertTrue(DialogAcceptPolicy.allows(chord: .ctrl("a")))
        XCTAssertFalse(DialogAcceptPolicy.allows(chord: .cmd("a")))
        XCTAssertFalse(DialogAcceptPolicy.allows(chord: .cmd("a"), isSolePrimary: true))
        XCTAssertFalse(DialogAcceptPolicy.allows(chord: .ctrl("a"), isDestructive: true))
        XCTAssertTrue(DialogAcceptPolicy.allows(
            chord: .ctrl("a"), isDestructive: true, isSolePrimary: true))
        XCTAssertFalse(DialogAcceptPolicy.allows(chord: .ctrl("a"), isEnabled: false))
        XCTAssertFalse(DialogAcceptPolicy.allows(chord: .returnKey))
    }

    func testAcceptEscapesTextInputShieldCtrlOnly() {
        XCTAssertTrue(KeyboardResolver.shouldDispatch(.ctrl("a"), inTextInput: true))
        // Cmd+A never dispatches through the resolver (#611):
        // in a text field it is native select-all, handled by
        // the field itself, dialog or not.
        XCTAssertFalse(KeyboardResolver.shouldDispatch(.cmd("a"), inTextInput: true))
        XCTAssertNil(KeyboardResolver.resolve(chord: .cmd("a"), activeScopes: [.global]))
        XCTAssertNil(KeyboardResolver.resolve(chord: .cmd("a"), activeScopes: [.dialog]))
    }

    func testModifierHoldReveal() {
        XCTAssertTrue(ModifierHold.hintsRevealed(
            command: true, control: false, commandAvailable: true))
        XCTAssertFalse(ModifierHold.hintsRevealed(
            command: false, control: true, commandAvailable: true))
        XCTAssertTrue(ModifierHold.hintsRevealed(
            command: false, control: true, commandAvailable: false))
        XCTAssertFalse(ModifierHold.hintsRevealed(
            command: false, control: false, commandAvailable: false))
    }
}
