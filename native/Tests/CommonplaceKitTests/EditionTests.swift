import XCTest
@testable import CommonplaceKit

/// Edition core (#555/#556): payload decoding, the web front
/// page fold/cap rules, why-this-rank (interestingness for the
/// culture sections, #559/#560), and the mailto port.
final class EditionTests: XCTestCase {
    private func story(
        _ id: String, section: String? = nil, score: Double? = nil
    ) -> EditionStory {
        var s = EditionStory(_id: id, title: "Story \(id)", url: "https://example.com/\(id)")
        s.section = section
        s.score = score
        return s
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try APIClient.makeDecoder().decode(T.self, from: Data(json.utf8))
    }

    func testDecodesTodayPayloadWithTranslation() throws {
        let payload = try decode(EditionPayload.self, #"""
        {
          "edition": {"date": "2026-12-22", "number": 12, "feedCount": 3,
                      "storyCount": 2, "failures": [], "grouping": "ai"},
          "weather": {"label": "Sunny 40°/28°", "condition": "Clear",
                      "highF": 40, "lowF": 28},
          "stillToRead": [],
          "frontLead": null, "frontSecondary": [], "frontBriefs": [],
          "sections": [{
            "section": "World",
            "lead": {"_id": "a1", "title": "Translated head",
                     "url": "https://example.de/a", "dek": "English dek",
                     "originalTitle": "Deutsche Zeile",
                     "originalDek": "Deutscher Dek", "translated": true,
                     "language": "German", "outlet": "Example Zeitung",
                     "section": "World", "summaryOnly": false,
                     "lookedAt": false, "handled": false,
                     "alsoCovered": [], "highlightCount": 0,
                     "readLaterAt": "2026-12-22T13:00:00.000Z",
                     "why": {"score": 4.2, "longTermImportance": 71,
                             "interestingness": null, "vitriol": 5,
                             "weirdness": null, "affinity": null,
                             "novelty": null, "followedTopic": null,
                             "updateOfDate": null, "rationale": "Durable.",
                             "reasons": [], "breakdown": {"importance": 4.97}}},
            "stories": []
          }],
          "alsoInFeeds": [], "today": "2026-12-22", "isPublishDay": true
        }
        """#)
        XCTAssertEqual(payload.edition?.number, 12)
        let lead = try XCTUnwrap(payload.sections?.first?.lead)
        XCTAssertEqual(lead.title, "Translated head")
        XCTAssertEqual(lead.originalTitle, "Deutsche Zeile")
        XCTAssertEqual(lead.language, "German")
        XCTAssertNotNil(lead.readLaterAt)
        XCTAssertEqual(
            editionBylineText(lead), "Example Zeitung · translated from German")
    }

    func testDecodesNoEditionTodayPayload() throws {
        let payload = try decode(EditionPayload.self, #"""
        {"edition": null, "sundayLongRead": null, "today": "2026-12-27",
         "isPublishDay": false, "nextEditionDate": "2026-12-28",
         "holidayName": null, "latestDate": "2026-12-24", "feedCount": 0}
        """#)
        XCTAssertNil(payload.edition)
        XCTAssertEqual(payload.latestDate, "2026-12-24")
        XCTAssertTrue(editionNoEditionMessage(payload)
            .hasPrefix("No edition today. Next edition"))
        XCTAssertTrue(editionNoEditionMessage(payload)
            .hasSuffix("Add feeds or import OPML to get started."))
    }

    func testFrontFoldsIntoSectionsRankedAndCapped() {
        var payload = EditionPayload(edition: EditionMeta(date: "2026-12-22", number: 1))
        payload.frontLead = story("lead", section: "Technology", score: 9)
        payload.frontSecondary = [story("sec", section: "Technology", score: 1)]
        payload.frontBriefs = [story("orphan", section: "Local", score: 3)]
        payload.sections = [
            EditionSectionPayload(
                section: "Technology",
                lead: story("tlead", section: "Technology", score: 5),
                stories: (0..<12).map { story("t\($0)", section: "Technology", score: Double($0)) }),
            EditionSectionPayload(
                section: "Weird",
                lead: story("wlead", section: "Weird", score: 2),
                stories: (0..<6).map { story("w\($0)", section: "Weird", score: Double($0)) }),
        ]
        payload.alsoInFeeds = [story("also1", section: "World")]
        let display = editionDisplay(payload, showDismissed: true)
        let tech = display.sections.first { $0.section == "Technology" }
        // 1 lead + 12 stories + 2 folded front stories = 15 -> 12 kept.
        XCTAssertEqual(tech?.stories.count, 12)
        XCTAssertEqual(tech?.stories.first?._id, "t11")
        XCTAssertTrue(tech?.stories.contains { $0._id == "lead" } ?? false)
        // Weird caps at six.
        XCTAssertEqual(display.sections.first { $0.section == "Weird" }?.stories.count, 6)
        // Overflow + the orphaned front story + payload also, in order.
        XCTAssertEqual(display.alsoStories.suffix(2).map(\._id), ["orphan", "also1"])
        XCTAssertEqual(display.alsoStories.count, 3 + 1 + 1 + 1)
        // Flat order: sections then also.
        XCTAssertEqual(display.flatStories.count, 12 + 6 + display.alsoStories.count)
    }

    func testHiddenDismissedDoNotConsumeSlots() {
        var payload = EditionPayload(edition: EditionMeta(date: "2026-12-22", number: 1))
        var dismissed = story("gone", section: "World", score: 99)
        dismissed.dismissedAt = Date(timeIntervalSince1970: 0)
        payload.sections = [EditionSectionPayload(
            section: "World", lead: story("top", section: "World", score: 50),
            stories: [dismissed] + (0..<12).map { story("s\($0)", section: "World", score: Double($0)) })]
        let hidden = editionDisplay(payload, showDismissed: false)
        XCTAssertEqual(hidden.sections.first?.stories.count, 12)
        XCTAssertFalse(hidden.flatStories.contains { $0._id == "gone" })
        XCTAssertEqual(hidden.dismissedCount, 1)
        let shown = editionDisplay(payload, showDismissed: true)
        XCTAssertEqual(shown.sections.first?.stories.first?._id, "gone")
    }

    func testHiddenDismissedCoverOverflowAndSundayLongRead() {
        var payload = EditionPayload(edition: EditionMeta(date: "2026-12-22", number: 1))
        var orphan = story("front-gone", section: "Absent", score: 5)
        orphan.dismissedAt = Date(timeIntervalSince1970: 0)
        payload.frontBriefs = [orphan]
        var sunday = story("sunday-gone")
        sunday.dismissedAt = Date(timeIntervalSince1970: 0)
        payload.sundayLongRead = sunday
        payload.sections = [EditionSectionPayload(
            section: "World", lead: story("w1", section: "World"), stories: [])]
        let hidden = editionDisplay(payload, showDismissed: false)
        XCTAssertFalse(hidden.alsoStories.contains { $0._id == "front-gone" })
        XCTAssertNil(hidden.sundayLongRead)
        XCTAssertEqual(hidden.dismissedCount, 2)
        let shown = editionDisplay(payload, showDismissed: true)
        XCTAssertTrue(shown.alsoStories.contains { $0._id == "front-gone" })
        XCTAssertEqual(shown.sundayLongRead?._id, "sunday-gone")
    }

    func testStillToReadAndSelectionRepair() {
        var payload = EditionPayload(edition: EditionMeta(date: "2026-12-22", number: 1))
        var handled = story("done")
        handled.handled = true
        var carried = story("carry")
        carried.handled = false
        payload.stillToRead = [handled, carried]
        payload.sections = [EditionSectionPayload(
            section: "World", lead: story("w1", section: "World"), stories: [])]
        let display = editionDisplay(payload, showDismissed: true)
        XCTAssertEqual(display.stillToRead.map(\._id), ["carry"])
        XCTAssertEqual(display.stillRemaining, 1)
        XCTAssertEqual(display.flatStories.map(\._id), ["carry", "w1"])
        // Hiding "carry" (old index 0) lands on the next visible.
        let repaired = editionRepairedSelection(
            selectedId: "carry", previous: display.flatStories,
            current: [display.flatStories[1]])
        XCTAssertEqual(repaired, "w1")
    }

    func testWhyLinesCultureUsesInterestingness() {
        var culture = story("c", section: "Arts and Culture")
        culture.why = EditionWhy(
            score: 3.5, longTermImportance: 40, interestingness: 82,
            vitriol: 2, affinity: 0.3, rationale: "Vivid.",
            breakdown: ["interestingness": 5.74, "noise": 0.001])
        XCTAssertEqual(editionWhyLines(culture), [
            "interestingness 82/100", "vitriol 2/100", "your thumbs +0.30",
            "Vivid.", "interestingness +5.74", "score 3.50",
        ])
        var news = story("n", section: "Politics")
        news.why = EditionWhy(longTermImportance: 64, interestingness: 90)
        XCTAssertEqual(editionWhyLines(news), ["long-term importance 64/100"])
        var bare = story("b")
        bare.reasons = ["fallback reason"]
        XCTAssertEqual(editionWhyLines(bare), ["fallback reason"])
    }

    func testBylineKickerAndAlsoCovered() {
        var s = story("x", section: "World")
        s.author = "Jane Doe"
        s.outlet = "The Example Post"
        s.summaryOnly = true
        s.mustRead = true
        s.ageLabel = "2 editions ago"
        s.isUpdate = true
        XCTAssertEqual(editionBylineParts(s).map(\.text),
                       ["Jane Doe", "The Example Post", "summary only"])
        XCTAssertEqual(editionBylineParts(s)[1].isPublication, true)
        XCTAssertEqual(editionKicker(s, showSection: true),
                       "World · Update · 2 editions ago")
        XCTAssertEqual(editionKicker(s, showSection: false),
                       "Update · 2 editions ago")
        s.alsoCovered = [
            EditionAlsoCovered(title: "T1", url: "https://e/1", outlet: "Wire A"),
            EditionAlsoCovered(title: "T2", url: "https://e/2", outlet: "Wire A"),
            EditionAlsoCovered(title: "T3", url: "https://e/3", outlet: "Wire B"),
            EditionAlsoCovered(title: "T4", url: "https://e/4", outlet: "Wire C"),
            EditionAlsoCovered(title: "T5", url: "https://e/5", outlet: "Wire D"),
        ]
        XCTAssertEqual(editionAlsoCoveredText(s),
                       "Also covered by Wire A (2), Wire B, Wire C +1")
        s.alsoCovered = [EditionAlsoCovered(
            title: "T", url: "https://e/9", outlet: "The Example Post")]
        XCTAssertEqual(editionAlsoCoveredText(s), "Related in The Example Post")
    }

    func testHeaderDetailsAndDateLabels() {
        var payload = EditionPayload(edition: EditionMeta(date: "2026-12-22", number: 3))
        payload.edition?.storyCount = 1
        payload.edition?.feedCount = 2
        payload.edition?.grouping = "basic"
        payload.weather = EditionWeather(label: "Sunny 40°/28°")
        XCTAssertEqual(
            editionHeaderDetails(payload, stillRemaining: 2),
            "· Sunny 40°/28° · 1 story · 2 feeds · 2 still to read · grouping was basic")
        XCTAssertTrue(editionDateLabel("2026-12-22").contains("December 22"))
        XCTAssertTrue(editionDateLabel("2026-12-22", withYear: true).contains("2026"))
    }

    func testPatchStoryEverywhereItSits() {
        var payload = EditionPayload(edition: EditionMeta(date: "2026-12-22", number: 1))
        payload.stillToRead = [story("a")]
        payload.sections = [EditionSectionPayload(
            section: "World", lead: story("a"), stories: [story("b")])]
        payload.patchStory(id: "a") { $0.feedback = -1 }
        XCTAssertEqual(payload.stillToRead?.first?.feedback, -1)
        XCTAssertEqual(payload.sections?.first?.lead?.feedback, -1)
        XCTAssertNil(payload.sections?.first?.stories.first?.feedback)
        XCTAssertEqual(payload.story(id: "b")?._id, "b")
    }

    func testReaderArticleIdResolution() {
        XCTAssertEqual(
            editionReaderArticleId(
                EditionReadResult(articleId: "x1"), fallbackArticleId: "old"), "x1")
        XCTAssertEqual(
            editionReaderArticleId(
                EditionReadResult(readerPath: "/article/y2?from=edition"),
                fallbackArticleId: nil), "y2")
        XCTAssertEqual(
            editionReaderArticleId(nil, fallbackArticleId: "old"), "old")
        XCTAssertNil(editionReaderArticleId(
            EditionReadResult(readerPath: "/articles"), fallbackArticleId: nil))
    }

    func testMailtoCapsBodyAndKeepsOriginalURL() {
        var s = EditionStory(
            _id: "m", title: "A headline & more", url: "https://example.com/story")
        s.dek = "The dek."
        s.markdown = "# Head\n\n" + String(repeating: "word ", count: 600)
        let url = try! XCTUnwrap(editionStoryMailtoURL(s))
        let text = url.absoluteString
        XCTAssertTrue(text.hasPrefix("mailto:?subject=A%20headline%20%26%20more&body="))
        let body = try! XCTUnwrap(
            text.components(separatedBy: "&body=").last?.removingPercentEncoding)
        XCTAssertLessThanOrEqual(body.count, 1600)
        XCTAssertTrue(body.hasPrefix("A headline & more\nhttps://example.com/story\n"))
        XCTAssertTrue(body.contains("\nThe dek.\n"))
        XCTAssertTrue(body.hasSuffix("Full text: https://example.com/story"))
        XCTAssertTrue(body.contains(" …\n\nFull text:"))
        XCTAssertFalse(body.contains("# Head"))
    }

    func testFeedAndSettingsDecode() throws {
        let feeds = try decode(EditionFeedsPayload.self, #"""
        {"feeds": [{"_id": "f1", "title": "Example Wire", "type": "rss",
                    "xmlUrl": "https://example.com/feed", "sourceWeight": 0.5,
                    "mustRead": true, "translate": true, "language": "German",
                    "enabled": true,
                    "health": {"lastSuccessAt": "2026-12-22T11:00:00.000Z"},
                    "stats": {"fetched": 10, "placed": 4, "trimCandidate": false}}]}
        """#)
        let feed = try XCTUnwrap(feeds.feeds.first)
        XCTAssertEqual(feed.translate, true)
        XCTAssertEqual(feed.language, "German")
        XCTAssertEqual(editionWeightLabel(feed.sourceWeight), "background")
        let settings = try decode(EditionSettings.self, #"""
        {"fetchTime": "05:30", "timeZone": "America/Chicago",
         "publishDays": [1,2,3,4,5], "skipHolidays": true,
         "perSectionCap": 12, "vitriolWeight": 1,
         "sections": ["Technology"], "sectionOrder": ["Technology"],
         "weights": {"importance": 1}, "weatherPlace": "",
         "weirdCap": 6, "weirdThreshold": 50,
         "followedTopics": [{"topic": "Rates", "expiresAt": "2026-12-29"}],
         "feedbackSummary": {"liked": [], "disliked": []},
         "window": {"lastEditionDate": "2026-12-22"}}
        """#)
        XCTAssertEqual(settings.publishDays, [1, 2, 3, 4, 5])
        XCTAssertEqual(settings.followedTopics?.first?.topic, "Rates")
    }

    func testLooseEndsSendMachine() {
        var machine = LooseEndsSendMachine()
        var mints = 0
        let mint = { mints += 1; return "cp-test-\(mints)" }
        XCTAssertEqual(machine.beginSend(mint: mint), "cp-test-1")
        XCTAssertTrue(machine.isBusy)
        XCTAssertNil(machine.beginSend(mint: mint), "no double send in flight")
        machine.sendFailed()
        XCTAssertEqual(machine.beginSend(mint: mint), "cp-test-1",
                       "retry reuses the clientId (idempotent)")
        XCTAssertEqual(mints, 1)
        machine.sendSucceeded(itemId: "item-9")
        XCTAssertTrue(machine.isSent)
        XCTAssertNil(machine.beginSend(mint: mint))
        XCTAssertEqual(machine.beginUndo(), "item-9")
        machine.undoFailed()
        XCTAssertTrue(machine.isSent)
        XCTAssertEqual(machine.beginUndo(), "item-9")
        machine.undoSucceeded()
        XCTAssertFalse(machine.isSent)
        XCTAssertEqual(machine.beginSend(mint: mint), "cp-test-2",
                       "a fresh send mints a fresh clientId")
        machine.sendSucceeded(itemId: nil)
        XCTAssertNil(machine.beginUndo(), "unknown item id resets locally")
        XCTAssertFalse(machine.isSent)
    }

    func testEditionRoutesRoundTrip() {
        let routes: [Route] = [
            .edition(), .edition(date: "2026-12-22"),
            .editionArchive, .editionFeeds,
            .editionStory(id: "abc"), .editionArticle(id: "xyz"),
        ]
        for route in routes {
            XCTAssertEqual(Route(path: route.path), route, route.path)
            XCTAssertEqual(route.section, .edition, route.path)
        }
        XCTAssertNil(Route(path: "/edition/not-a-date"))
        XCTAssertNil(Route(path: "/edition/2026-1-2"))
    }

    func testSettingsBodyOmitsUntouchedAndNullsCleared() throws {
        var body = EditionSettingsBody()
        body.skipHolidays = false
        var json = String(data: try JSONEncoder().encode(body), encoding: .utf8) ?? ""
        XCTAssertEqual(json, #"{"skipHolidays":false}"#)
        body.weatherLat = .some(nil)
        body.weatherLon = .some(nil)
        json = String(data: try JSONEncoder().encode(body), encoding: .utf8) ?? ""
        XCTAssertTrue(json.contains(#""weatherLat":null"#), json)
        XCTAssertTrue(json.contains(#""weatherLon":null"#), json)
        body.weatherLat = .some(43.07)
        json = String(data: try JSONEncoder().encode(body), encoding: .utf8) ?? ""
        XCTAssertTrue(json.contains(#""weatherLat":43.07"#), json)
    }

    func testFeedBodyOmitsNilKeepsEmptyLanguage() throws {
        let body = EditionFeedBody(translate: true, language: "")
        let json = String(data: try JSONEncoder().encode(body), encoding: .utf8) ?? ""
        XCTAssertTrue(json.contains(#""translate":true"#), json)
        XCTAssertTrue(json.contains(#""language":"""#), json)
        XCTAssertFalse(json.contains("xmlUrl"), json)
    }

    func testArchiveDecodeAndPlural() throws {
        let archive = try decode(EditionArchivePayload.self, #"""
        {"editions": [{"date": "2026-12-22", "number": 3, "storyCount": 1,
                       "weather": {"label": "Cold"}}]}
        """#)
        XCTAssertEqual(archive.editions.first?.id, "2026-12-22")
        XCTAssertEqual(editionPlural(1, "story", "stories"), "1 story")
        XCTAssertEqual(editionPlural(0, "story", "stories"), "0 stories")
    }
}
