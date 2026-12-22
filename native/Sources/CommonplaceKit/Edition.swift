import Foundation

// MARK: - Edition (daily RSS newspaper) — Kit core
//
// Native mirror of the web Edition surface (`site/Edition.tsx`
// + `site/editionApi.ts`) over `/api/edition` (#555/#556). The
// pure display rules port the web ones one-for-one: the front
// lead/secondaries/briefs fold back into their sections, each
// section caps at twelve stories (Weird six), overflow joins
// also-in-feeds, marked-read stories show by default and never
// consume a slot while hidden. Ranking explanations show
// interestingness for the culture sections (Arts and Culture,
// Essays) and long-term importance elsewhere (#559/#560).

/// Fixed newspaper sections, front-to-back (server
/// `edition.pure` SECTIONS).
public let editionSections = [
    "Technology", "Business", "Politics", "World", "Local",
    "Arts and Culture", "Essays", "Weird",
]

/// Sections ranked by interestingness instead of long-term
/// importance (web why-lines rule).
public let editionCultureSections: Set<String> = ["Arts and Culture", "Essays"]

/// Counts agree in number, everywhere (design-system copy rule).
public func editionPlural(_ n: Int, _ one: String, _ many: String) -> String {
    "\(n) \(n == 1 ? one : many)"
}

// MARK: - Story

public struct EditionAlsoCovered: Codable, Equatable, Sendable {
    public var title: String
    public var url: String
    public var outlet: String?
    public var dek: String?

    public init(title: String, url: String, outlet: String? = nil, dek: String? = nil) {
        self.title = title
        self.url = url
        self.outlet = outlet
        self.dek = dek
    }
}

/// The complete, quiet ranking explanation (server `whyThisRank`).
public struct EditionWhy: Codable, Equatable, Sendable {
    public var score: Double?
    public var longTermImportance: Double?
    public var interestingness: Double?
    public var vitriol: Double?
    public var weirdness: Double?
    public var affinity: Double?
    public var novelty: Double?
    public var followedTopic: String?
    public var updateOfDate: String?
    public var rationale: String?
    public var reasons: [String]?
    public var breakdown: [String: Double]?

    public init(score: Double? = nil, longTermImportance: Double? = nil,
                interestingness: Double? = nil, vitriol: Double? = nil,
                weirdness: Double? = nil, affinity: Double? = nil,
                novelty: Double? = nil, followedTopic: String? = nil,
                updateOfDate: String? = nil, rationale: String? = nil,
                reasons: [String]? = nil, breakdown: [String: Double]? = nil) {
        self.score = score
        self.longTermImportance = longTermImportance
        self.interestingness = interestingness
        self.vitriol = vitriol
        self.weirdness = weirdness
        self.affinity = affinity
        self.novelty = novelty
        self.followedTopic = followedTopic
        self.updateOfDate = updateOfDate
        self.rationale = rationale
        self.reasons = reasons
        self.breakdown = breakdown
    }
}

/// One story as `serializeStory` sends it (list form: no
/// markdown; the story endpoint adds it). Display title/dek are
/// already the translated ones when the feed's translate toggle
/// is on; the originals ride alongside and reading stays in
/// the original language.
public struct EditionStory: Codable, Equatable, Sendable, Identifiable {
    public var _id: String
    public var title: String
    public var url: String
    public var author: String?
    public var outlet: String?
    public var publishedAt: Date?
    public var summary: String?
    public var markdown: String?
    public var dek: String?
    public var wordCount: Int?
    public var summaryOnly: Bool?
    public var section: String?
    public var topic: String?
    public var longTermImportance: Double?
    public var interestingness: Double?
    public var translated: Bool?
    public var originalTitle: String?
    public var originalDek: String?
    public var language: String?
    public var vitriol: Double?
    public var weirdness: Double?
    public var disagreement: String?
    public var isUpdate: Bool?
    public var updateOfDate: String?
    public var novelty: Double?
    public var followedTopic: String?
    public var correction: Bool?
    public var sourceKind: String?
    public var why: EditionWhy?
    public var feedback: Int?
    public var feedbackComment: String?
    public var score: Double?
    public var reasons: [String]?
    public var alsoCovered: [EditionAlsoCovered]?
    public var placement: String?
    public var readAt: Date?
    public var dismissedAt: Date?
    public var emailedAt: Date?
    public var looseEndsAt: Date?
    public var readLaterAt: Date?
    public var highlightCount: Int?
    public var lookedAt: Bool?
    public var mustRead: Bool?
    public var handled: Bool?
    public var firstEditionDate: String?
    public var ageLabel: String?
    public var work: String?
    public var article: String?

    public var id: String { _id }

    public init(_id: String, title: String, url: String) {
        self._id = _id
        self.title = title
        self.url = url
    }
}

// MARK: - Payload

public struct EditionWeather: Codable, Equatable, Sendable {
    public var label: String?
    public var condition: String?
    public var highF: Double?
    public var lowF: Double?
    public var place: String?

    public init(label: String? = nil, condition: String? = nil,
                highF: Double? = nil, lowF: Double? = nil, place: String? = nil) {
        self.label = label
        self.condition = condition
        self.highF = highF
        self.lowF = lowF
        self.place = place
    }
}

public struct EditionFailure: Codable, Equatable, Sendable {
    public var feedTitle: String?
    public var xmlUrl: String?
    public var error: String?

    public init(feedTitle: String? = nil, xmlUrl: String? = nil, error: String? = nil) {
        self.feedTitle = feedTitle
        self.xmlUrl = xmlUrl
        self.error = error
    }
}

/// The frozen edition document header (date, number, counts).
public struct EditionMeta: Codable, Equatable, Sendable {
    public var date: String
    public var number: Int
    public var feedCount: Int?
    public var storyCount: Int?
    public var failures: [EditionFailure]?
    public var grouping: String?
    public var leadSection: String?
    public var weather: EditionWeather?
    public var thinDay: Bool?

    public init(date: String, number: Int) {
        self.date = date
        self.number = number
    }
}

public struct EditionSectionPayload: Codable, Equatable, Sendable {
    public var section: String
    public var lead: EditionStory?
    public var stories: [EditionStory]

    public init(section: String, lead: EditionStory? = nil, stories: [EditionStory] = []) {
        self.section = section
        self.lead = lead
        self.stories = stories
    }
}

/// GET /today and GET /:date. `edition` is nil on a publish day
/// before the fetch and before the first edition ever; the
/// today-only fields then say when the next one lands.
public struct EditionPayload: Codable, Equatable, Sendable {
    public var edition: EditionMeta?
    public var weather: EditionWeather?
    public var thinDay: Bool?
    public var sundayLongRead: EditionStory?
    public var stillToRead: [EditionStory]?
    public var stillToReadCount: Int?
    public var frontLead: EditionStory?
    public var frontSecondary: [EditionStory]?
    public var frontBriefs: [EditionStory]?
    public var sections: [EditionSectionPayload]?
    public var alsoInFeeds: [EditionStory]?
    public var alsoInFeedsCount: Int?
    public var lookedAt: Int?
    public var total: Int?
    public var today: String?
    public var isPublishDay: Bool?
    public var showingLatest: Bool?
    public var nextEditionDate: String?
    public var holidayName: String?
    public var latestDate: String?
    public var feedCount: Int?

    public init(edition: EditionMeta? = nil) { self.edition = edition }

    /// Web `patchStory`: one story patched in place wherever it
    /// sits in the frozen layout (actions never refetch).
    public mutating func patchStory(id: String, _ change: (inout EditionStory) -> Void) {
        func one(_ story: EditionStory?) -> EditionStory? {
            guard var story, story._id == id else { return story }
            change(&story)
            return story
        }
        func many(_ stories: [EditionStory]?) -> [EditionStory]? {
            stories?.map { one($0) ?? $0 }
        }
        sundayLongRead = one(sundayLongRead)
        stillToRead = many(stillToRead)
        frontLead = one(frontLead)
        frontSecondary = many(frontSecondary)
        frontBriefs = many(frontBriefs)
        sections = sections?.map { section in
            var section = section
            section.lead = one(section.lead)
            section.stories = many(section.stories) ?? []
            return section
        }
        alsoInFeeds = many(alsoInFeeds)
    }

    /// The current value of a story by id, wherever it sits.
    public func story(id: String) -> EditionStory? {
        if sundayLongRead?._id == id { return sundayLongRead }
        if let hit = stillToRead?.first(where: { $0._id == id }) { return hit }
        if frontLead?._id == id { return frontLead }
        if let hit = frontSecondary?.first(where: { $0._id == id }) { return hit }
        if let hit = frontBriefs?.first(where: { $0._id == id }) { return hit }
        for section in sections ?? [] {
            if section.lead?._id == id { return section.lead }
            if let hit = section.stories.first(where: { $0._id == id }) { return hit }
        }
        return alsoInFeeds?.first(where: { $0._id == id })
    }
}

// MARK: - Archive, read result

public struct EditionArchiveEntry: Codable, Equatable, Sendable, Identifiable {
    public var date: String
    public var number: Int
    public var storyCount: Int?
    public var feedCount: Int?
    public var weather: EditionWeather?
    public var thinDay: Bool?

    public var id: String { date }

    public init(date: String, number: Int) {
        self.date = date
        self.number = number
    }
}

public struct EditionArchivePayload: Codable, Equatable, Sendable {
    public var editions: [EditionArchiveEntry]
    public init(editions: [EditionArchiveEntry] = []) { self.editions = editions }
}

/// POST read-now / read-later: the Read Later article it saved.
public struct EditionReadResult: Codable, Equatable, Sendable {
    public var read: Bool?
    public var inReadLater: Bool?
    public var handled: Bool?
    public var articleId: String?
    public var workId: String?
    public var readerPath: String?

    public init(articleId: String? = nil, workId: String? = nil,
                readerPath: String? = nil) {
        self.articleId = articleId
        self.workId = workId
        self.readerPath = readerPath
    }
}

/// The article to open for a read/read-later result: the direct
/// id first, then the id inside a `/article/<id>` readerPath,
/// then the story's already-known article (web readLaterRoute,
/// reduced to the id native navigation needs).
public func editionReaderArticleId(
    _ result: EditionReadResult?, fallbackArticleId: String?
) -> String? {
    if let id = result?.articleId, !id.isEmpty { return id }
    if let path = result?.readerPath, path.hasPrefix("/article/") {
        let id = path.dropFirst("/article/".count)
            .prefix { !"/ ?#".contains($0) }
        if !id.isEmpty { return String(id) }
    }
    return fallbackArticleId
}

public struct EditionDismissResult: Codable, Equatable, Sendable {
    public var dismissed: Bool?
    public init(dismissed: Bool? = nil) { self.dismissed = dismissed }
}

public struct EditionFeedbackResult: Codable, Equatable, Sendable {
    public var feedback: Int?
    public var feedbackComment: String?
    public init(feedback: Int? = nil, feedbackComment: String? = nil) {
        self.feedback = feedback
        self.feedbackComment = feedbackComment
    }
}

public struct EditionEmailResult: Codable, Equatable, Sendable {
    public var emailOpened: Bool?
    public init(emailOpened: Bool? = nil) { self.emailOpened = emailOpened }
}

public struct EditionLooseEndsMarker: Codable, Equatable, Sendable {
    public var inLooseEnds: Bool?
    public init(inLooseEnds: Bool? = nil) { self.inLooseEnds = inLooseEnds }
}

/// POST /api/loose-ends (the Commonplace server proxies the
/// send; `clientId` is minted once per send and reused on
/// retry so a lost response cannot duplicate the item).
public struct LooseEndsSendResult: Codable, Equatable, Sendable {
    public var itemId: String?
    public init(itemId: String? = nil) { self.itemId = itemId }
}

public func editionLooseEndsClientId(now: Date = Date()) -> String {
    let ms = Int(now.timeIntervalSince1970 * 1000)
    let suffix = UUID().uuidString.lowercased()
        .filter { $0.isLetter || $0.isNumber }.prefix(8)
    return "cp-" + String(ms, radix: 36) + "-" + suffix
}

/// The send/undo state machine behind every Loose Ends button
/// (web SendToLooseEndsButton), shared by Edition story rows
/// and the reader surfaces (#557/#558). Pure transitions; the
/// view performs the client calls the machine asks for. The
/// clientId is minted once per send and kept across a failed
/// attempt, so a retry dedupes instead of duplicating.
public struct LooseEndsSendMachine: Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case idle(clientId: String?)
        case sending(clientId: String)
        case sent(itemId: String?)
        case undoing(itemId: String?)
    }

    public var phase: Phase = .idle(clientId: nil)
    public init() {}

    public var isSent: Bool {
        switch phase {
        case .sent, .undoing: return true
        case .idle, .sending: return false
        }
    }

    public var isBusy: Bool {
        switch phase {
        case .sending, .undoing: return true
        case .idle, .sent: return false
        }
    }

    /// Start a send; returns the clientId to send with, or nil
    /// when a send/undo is already in flight (or already sent).
    public mutating func beginSend(mint: () -> String = { editionLooseEndsClientId() }) -> String? {
        guard case .idle(let existing) = phase else { return nil }
        let clientId = existing ?? mint()
        phase = .sending(clientId: clientId)
        return clientId
    }

    public mutating func sendSucceeded(itemId: String?) {
        phase = .sent(itemId: itemId)
    }

    /// Keep the clientId: the send may have landed without a
    /// response, and the same id makes the retry idempotent.
    public mutating func sendFailed() {
        if case .sending(let clientId) = phase {
            phase = .idle(clientId: clientId)
        }
    }

    /// Start an undo; returns the item id to delete. A nil item
    /// id (sent elsewhere, id unknown) just resets locally.
    public mutating func beginUndo() -> String? {
        guard case .sent(let itemId) = phase else { return nil }
        guard let itemId else {
            phase = .idle(clientId: nil)
            return nil
        }
        phase = .undoing(itemId: itemId)
        return itemId
    }

    public mutating func undoSucceeded() {
        phase = .idle(clientId: nil)
    }

    public mutating func undoFailed() {
        if case .undoing(let itemId) = phase {
            phase = .sent(itemId: itemId)
        }
    }

    /// A different article/highlight now owns the button.
    public mutating func reset() {
        phase = .idle(clientId: nil)
    }
}

// MARK: - Feeds and settings

public struct EditionFeedHealth: Codable, Equatable, Sendable {
    public var lastSuccessAt: String?
    public var contributed: Int?
    public var inPaper: Int?
    public var paperShare: Double?

    public init(lastSuccessAt: String? = nil) { self.lastSuccessAt = lastSuccessAt }
}

public struct EditionFeedStats: Codable, Equatable, Sendable {
    public var fetched: Int?
    public var placed: Int?
    public var alsoInFeeds: Int?
    public var clustered: Int?
    public var read: Int?
    public var saved: Int?
    public var dismissed: Int?
    public var thumbsUp: Int?
    public var thumbsDown: Int?
    public var emailed: Int?
    public var looseEnds: Int?
    public var editionsActive: Int?
    public var editionsSincePlaced: Int?
    public var lastPlacedDate: String?
    public var lastSavedDate: String?
    public var placementRate: Double?
    public var saveRate: Double?
    public var trimCandidate: Bool?
    public var trimReasons: [String]?

    public init() {}
}

public struct EditionFeed: Codable, Equatable, Sendable, Identifiable {
    public var _id: String
    public var title: String
    /// 'rss' fetched feed or 'intake' pseudo-feed (scheduled-job
    /// source, listed distinctly in Feeds).
    public var type: String?
    public var xmlUrl: String
    public var sourceWeight: Double?
    public var mustRead: Bool?
    /// Translate displayed title/dek to English; reading stays
    /// in the original (#559/#560).
    public var translate: Bool?
    public var language: String?
    public var enabled: Bool?
    public var lastFetchedAt: Date?
    public var lastIntakeAt: Date?
    public var lastError: String?
    public var health: EditionFeedHealth?
    public var stats: EditionFeedStats?

    public var id: String { _id }

    public init(_id: String, title: String, xmlUrl: String) {
        self._id = _id
        self.title = title
        self.xmlUrl = xmlUrl
    }
}

public struct EditionFeedsPayload: Codable, Equatable, Sendable {
    public var feeds: [EditionFeed]
    public init(feeds: [EditionFeed] = []) { self.feeds = feeds }
}

public struct EditionFeedResult: Codable, Equatable, Sendable {
    public var feed: EditionFeed?
    public var existed: Bool?
    public var deleted: Bool?
    public init(feed: EditionFeed? = nil) { self.feed = feed }
}

public struct EditionOpmlResult: Codable, Equatable, Sendable {
    public var added: Int?
    public var existed: Int?
    public var total: Int?
    public init() {}
}

public struct EditionFollowedTopic: Codable, Equatable, Sendable {
    public var topic: String
    public var expiresAt: String
    public init(topic: String, expiresAt: String) {
        self.topic = topic
        self.expiresAt = expiresAt
    }
}

public struct EditionFollowResult: Codable, Equatable, Sendable {
    public var followedTopics: [EditionFollowedTopic]?
    public init(followedTopics: [EditionFollowedTopic]? = nil) {
        self.followedTopics = followedTopics
    }
}

public struct EditionAffinityEntry: Codable, Equatable, Sendable {
    public var kind: String?
    public var label: String?
    public var value: Double?
    public init() {}
}

public struct EditionFeedbackCommentEntry: Codable, Equatable, Sendable {
    public var value: Int?
    public var comment: String?
    public var title: String?
    public var feedbackAt: String?
    public init() {}
}

public struct EditionFeedbackSummary: Codable, Equatable, Sendable {
    public var liked: [EditionAffinityEntry]?
    public var disliked: [EditionAffinityEntry]?
    public var recentComments: [EditionFeedbackCommentEntry]?
    public init() {}
}

public struct EditionWindow: Codable, Equatable, Sendable {
    public var lastEditionDate: String?
    public var lastWindowStart: String?
    public var lastWindowEnd: String?
    public var nextWindowStart: String?
    public init() {}
}

public struct EditionSettings: Codable, Equatable, Sendable {
    public var fetchTime: String?
    public var timeZone: String?
    public var publishDays: [Int]?
    public var skipHolidays: Bool?
    public var perSectionCap: Int?
    public var vitriolWeight: Double?
    public var sections: [String]?
    public var sectionOrder: [String]?
    public var weights: [String: Double]?
    public var weatherLat: Double?
    public var weatherLon: Double?
    public var weatherPlace: String?
    public var weirdCap: Int?
    public var weirdThreshold: Double?
    public var followedTopics: [EditionFollowedTopic]?
    public var feedbackSummary: EditionFeedbackSummary?
    public var window: EditionWindow?

    public init() {}
}

public struct EditionFeedbackResetResult: Codable, Equatable, Sendable {
    public var cleared: Int?
    public init(cleared: Int? = nil) { self.cleared = cleared }
}

// MARK: - Front-page display (web Edition memos, ported)

/// One section as displayed: the payload's lead and stories
/// with the front-page stories folded back into their own
/// sections, ranked by score, capped (twelve; Weird six).
public struct EditionDisplaySection: Equatable, Sendable, Identifiable {
    public var section: String
    public var stories: [EditionStory]
    public var id: String { section }
    public init(section: String, stories: [EditionStory]) {
        self.section = section
        self.stories = stories
    }
}

/// The page model the front page renders and the keyboard
/// walks: visible sections, the also-in-feeds tail (section
/// overflow first, then the payload's), and the flat story
/// order (Sunday long read, still to read, sections, also).
public struct EditionDisplay: Equatable, Sendable {
    public var sections: [EditionDisplaySection]
    public var alsoStories: [EditionStory]
    public var stillToRead: [EditionStory]
    public var sundayLongRead: EditionStory?
    public var flatStories: [EditionStory]
    public var dismissedCount: Int
    /// Looked-at progress over the ephemeral (in-paper) stories.
    public var lookedAtCount: Int
    public var ephemeralCount: Int
    public var stillRemaining: Int
}

public func editionDisplay(_ payload: EditionPayload, showDismissed: Bool) -> EditionDisplay {
    let front = [payload.frontLead].compactMap { $0 }
        + (payload.frontSecondary ?? []) + (payload.frontBriefs ?? [])
    var seen = Set<String>()
    var overflow: [EditionStory] = []
    let displaySections = (payload.sections ?? []).map { section in
        var merged = ([section.lead].compactMap { $0 } + section.stories
            + front.filter { $0.section == section.section })
            .filter { story in
                if seen.contains(story._id) { return false }
                seen.insert(story._id)
                // Hidden dismissed stories do not consume a slot.
                if !showDismissed && story.dismissedAt != nil { return false }
                return true
            }
        merged.sort {
            ($0.why?.score ?? $0.score ?? 0) > ($1.why?.score ?? $1.score ?? 0)
        }
        let cap = section.section == "Weird" ? 6 : 12
        overflow.append(contentsOf: merged.dropFirst(cap))
        return EditionDisplaySection(
            section: section.section, stories: Array(merged.prefix(cap)))
    }
    // Front stories whose section is absent today still show.
    for story in front where !seen.contains(story._id) {
        seen.insert(story._id)
        overflow.append(story)
    }
    var alsoSeen = Set<String>()
    let alsoStories = (overflow + (payload.alsoInFeeds ?? [])).filter { story in
        if alsoSeen.contains(story._id) { return false }
        alsoSeen.insert(story._id)
        if !showDismissed && story.dismissedAt != nil { return false }
        return true
    }
    let visibleSections = displaySections.filter { !$0.stories.isEmpty }

    var dismissedIds = Set<String>()
    func noteDismissed(_ story: EditionStory?) {
        if let story, story.dismissedAt != nil { dismissedIds.insert(story._id) }
    }
    noteDismissed(payload.sundayLongRead)
    payload.stillToRead?.forEach(noteDismissed)
    noteDismissed(payload.frontLead)
    payload.frontSecondary?.forEach(noteDismissed)
    payload.frontBriefs?.forEach(noteDismissed)
    for section in payload.sections ?? [] {
        noteDismissed(section.lead)
        section.stories.forEach(noteDismissed)
    }
    payload.alsoInFeeds?.forEach(noteDismissed)

    let stillToRead = (payload.stillToRead ?? []).filter {
        $0.handled != true || (showDismissed && $0.dismissedAt != nil)
    }
    let sunday = payload.sundayLongRead
        .flatMap { (showDismissed || $0.dismissedAt == nil) ? $0 : nil }

    var flat: [EditionStory] = []
    if payload.edition != nil {
        if let sunday { flat.append(sunday) }
        flat.append(contentsOf: stillToRead)
        for section in visibleSections { flat.append(contentsOf: section.stories) }
        flat.append(contentsOf: alsoStories)
    }

    let stillIds = Set(stillToRead.map(\._id))
    let alsoIds = Set(alsoStories.map(\._id))
    let ephemeral = flat.filter {
        !stillIds.contains($0._id) && $0._id != sunday?._id && !alsoIds.contains($0._id)
    }
    return EditionDisplay(
        sections: visibleSections,
        alsoStories: alsoStories,
        stillToRead: stillToRead,
        sundayLongRead: sunday,
        flatStories: flat,
        dismissedCount: dismissedIds.count,
        lookedAtCount: ephemeral.filter { $0.lookedAt == true }.count,
        ephemeralCount: ephemeral.count,
        stillRemaining: stillToRead.filter { $0.handled != true }.count
    )
}

/// Selection repair (web): hiding the selected story moves the
/// selection to the next visible story at its old position.
public func editionRepairedSelection(
    selectedId: String?, previous: [EditionStory], current: [EditionStory]
) -> String? {
    if let selectedId, current.contains(where: { $0._id == selectedId }) {
        return selectedId
    }
    guard !current.isEmpty else { return nil }
    guard let selectedId else { return current[0]._id }
    let oldIndex = previous.firstIndex { $0._id == selectedId } ?? 0
    return current[min(max(oldIndex, 0), current.count - 1)]._id
}

// MARK: - Labels

/// "Wednesday, December 17" from a YYYY-MM-DD date key (noon
/// local, like the web; dates only — no clock times anywhere).
public func editionDateLabel(_ dateKey: String?, withYear: Bool = false) -> String {
    guard let dateKey, let date = editionDate(fromKey: dateKey) else { return "" }
    let formatter = DateFormatter()
    formatter.dateFormat = withYear
        ? "EEEE, MMMM d, yyyy" : "EEEE, MMMM d"
    return formatter.string(from: date)
}

/// Short label for the next-edition note ("Mon, Dec 22").
public func editionShortDateLabel(_ dateKey: String?) -> String {
    guard let dateKey, let date = editionDate(fromKey: dateKey) else { return "" }
    let formatter = DateFormatter()
    formatter.dateFormat = "EEE, MMM d"
    return formatter.string(from: date)
}

public func editionDate(fromKey dateKey: String) -> Date? {
    let formatter = DateFormatter()
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
    return formatter.date(from: dateKey + "T12:00:00")
}

/// The header's muted system details (web EditionHeader
/// details): weather, story/feed counts, still-to-read, the
/// showing-latest note, unreachable feeds, basic grouping.
public func editionHeaderDetails(
    _ payload: EditionPayload, stillRemaining: Int
) -> String {
    guard let edition = payload.edition else {
        return payload.feedCount.map { editionPlural($0, "feed", "feeds") } ?? ""
    }
    let weather = payload.weather?.label ?? edition.weather?.label
    var details = (weather.map { "· \($0) " } ?? "")
        + "· \(editionPlural(edition.storyCount ?? 0, "story", "stories"))"
        + " · \(editionPlural(edition.feedCount ?? 0, "feed", "feeds"))"
    if stillRemaining > 0 { details += " · \(stillRemaining) still to read" }
    if payload.showingLatest == true {
        details += " · no edition today"
        if let holiday = payload.holidayName { details += " (\(holiday))" }
        if let next = payload.nextEditionDate {
            details += " · next edition \(editionShortDateLabel(next))"
        }
    }
    let failures = edition.failures?.count ?? 0
    if failures > 0 {
        details += " · \(editionPlural(failures, "feed", "feeds")) unreachable"
    }
    if edition.grouping == "basic" { details += " · grouping was basic" }
    return details
}

/// The no-edition message (web): plain words, dates only.
public func editionNoEditionMessage(_ payload: EditionPayload) -> String {
    var message: String
    if payload.isPublishDay == false {
        message = "No edition today"
        if let holiday = payload.holidayName { message += " — \(holiday)" }
        message += "."
        if let next = payload.nextEditionDate {
            message += " Next edition \(editionDateLabel(next))."
        }
    } else {
        message = "No edition yet today."
    }
    if payload.feedCount == 0 {
        message += " Add feeds or import OPML to get started."
    }
    return message
}

/// Footer progress line (web).
public func editionProgressText(_ display: EditionDisplay) -> String {
    var text = display.lookedAtCount >= display.ephemeralCount && display.ephemeralCount > 0
        ? "That's today's edition."
        : "Looked at \(display.lookedAtCount) of \(display.ephemeralCount)."
    if display.stillRemaining > 0 {
        text += " \(display.stillRemaining) still to read."
    }
    return text
}

// MARK: - Story text (web StoryBlock, ported)

/// One byline part; publication names render italic in the view.
public struct EditionBylinePart: Equatable, Sendable {
    public var text: String
    public var isPublication: Bool
    public init(_ text: String, isPublication: Bool = false) {
        self.text = text
        self.isPublication = isPublication
    }
}

/// Author · *Outlet* · translated-from/language · summary only.
public func editionBylineParts(_ story: EditionStory) -> [EditionBylinePart] {
    var parts: [EditionBylinePart] = []
    if let author = story.author, !author.isEmpty {
        parts.append(EditionBylinePart(author))
    }
    if let outlet = story.outlet, !outlet.isEmpty {
        parts.append(EditionBylinePart(outlet, isPublication: true))
    }
    if story.translated == true {
        parts.append(EditionBylinePart(
            story.language.map { "translated from \($0)" } ?? "translated"))
    } else if let language = story.language, !language.isEmpty {
        parts.append(EditionBylinePart(language))
    }
    if story.summaryOnly == true { parts.append(EditionBylinePart("summary only")) }
    return parts
}

public func editionBylineText(_ story: EditionStory) -> String {
    editionBylineParts(story).map(\.text).joined(separator: " · ")
}

/// The kicker line above a headline: section (only where the
/// heading does not already name it), Corrected/Update,
/// followed topic, must-read age.
public func editionKicker(_ story: EditionStory, showSection: Bool) -> String? {
    var parts: [String] = []
    if showSection, let section = story.section { parts.append(section) }
    if story.correction == true { parts.append("Corrected") }
    if story.isUpdate == true && story.correction != true { parts.append("Update") }
    if let topic = story.followedTopic { parts.append("Following \(topic)") }
    if story.mustRead == true, let age = story.ageLabel, age != "today" {
        parts.append(age)
    }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
}

/// "Also covered by X, Y +2" / "Related in X" (first three
/// outlets named, same-outlet repeats counted once).
public func editionAlsoCoveredText(_ story: EditionStory) -> String? {
    let others = story.alsoCovered ?? []
    guard !others.isEmpty else { return nil }
    let rawNames = others.compactMap { $0.outlet }.filter { !$0.isEmpty }
    if rawNames.isEmpty {
        return "Also covered by "
            + editionPlural(others.count, "other outlet", "other outlets")
    }
    var counts: [(name: String, count: Int)] = []
    for name in rawNames {
        if let index = counts.firstIndex(where: { $0.name == name }) {
            counts[index].count += 1
        } else {
            counts.append((name, 1))
        }
    }
    let names = counts.map { $0.count > 1 ? "\($0.name) (\($0.count))" : $0.name }
    let shown = names.prefix(3).joined(separator: ", ")
    let rest = names.count - 3
    let related = rawNames.allSatisfy { $0 == story.outlet }
    return (related ? "Related in " : "Also covered by ")
        + shown + (rest > 0 ? " +\(rest)" : "")
}

/// Why this rank, complete and quiet (web StoryBlock): the
/// culture sections lead with interestingness, everything else
/// with long-term importance (#559/#560).
public func editionWhyLines(_ story: EditionStory) -> [String] {
    func score(_ value: Double) -> String {
        value == value.rounded() ? String(Int(value)) : String(value)
    }
    func blend(_ value: Double) -> String {
        (value > 0 ? "+" : "") + String(format: "%.2f", value)
    }
    var lines: [String] = []
    if let why = story.why {
        if let section = story.section, editionCultureSections.contains(section) {
            if let value = why.interestingness {
                lines.append("interestingness \(score(value))/100")
            }
        } else if let value = why.longTermImportance {
            lines.append("long-term importance \(score(value))/100")
        }
        if let value = why.vitriol { lines.append("vitriol \(score(value))/100") }
        if let value = why.weirdness, value >= 50 {
            lines.append("weirdness \(score(value))/100")
        }
        if let affinity = why.affinity, abs(affinity) >= 0.05 {
            lines.append("your thumbs \(blend(affinity))")
        }
        if let value = why.novelty { lines.append("novelty \(score(value))/100") }
        if let rationale = why.rationale { lines.append(rationale) }
        let parts = (why.breakdown ?? [:])
            .filter { abs($0.value) >= 0.01 }
            .sorted { $0.key < $1.key }
            .map { "\($0.key) \(blend($0.value))" }
        if !parts.isEmpty { lines.append(parts.joined(separator: ", ")) }
        if let value = why.score {
            lines.append("score " + String(format: "%.2f", value))
        }
    } else if let reasons = story.reasons {
        lines.append(contentsOf: reasons)
    }
    return lines
}

/// Feed weight words (web Feeds select).
public func editionWeightLabel(_ weight: Double?) -> String {
    switch weight {
    case 0.5: return "background"
    case 2: return "heavy"
    default: return "normal"
    }
}

/// Percentage cell (web Feeds `pct`).
public func editionPercentText(_ value: Double?) -> String {
    value.map { "\(Int(($0 * 100).rounded()))%" } ?? "—"
}

// MARK: - Email (site/editionMailto.ts, ported)
//
// The user's own mail app does the sending; edition never
// sends mail and cannot know whether the message was sent,
// only that the compose window was opened. The body caps at
// ~1600 characters because mailto URLs get unreliable past a
// couple thousand: byline, original URL, dek, then as much
// story text as fits, cut at a word boundary.

private func editionPlainText(_ markdown: String) -> String {
    var text = markdown
    func replace(_ pattern: String, with template: String) {
        text = text.replacingOccurrences(
            of: pattern, with: template, options: .regularExpression)
    }
    replace(#"!\[[^\]]*\]\([^)]*\)"#, with: "")
    replace(#"\[([^\]]*)\]\([^)]*\)"#, with: "$1")
    replace(#"^#{1,6}\s+"#, with: "")
    text = text.filter { !"*_`>".contains($0) }
    replace(#"\n{3,}"#, with: "\n\n")
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
}

private func editionEncodeURIComponent(_ value: String) -> String {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-_.!~*'()")
    return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
}

/// The mailto URL for a story, or nil if it cannot be built.
public func editionStoryMailtoURL(_ story: EditionStory) -> URL? {
    let date = story.publishedAt.map { date in
        let formatter = DateFormatter()
        formatter.dateFormat = "MMMM d, yyyy"
        return formatter.string(from: date)
    } ?? ""
    let byline = [story.author ?? "", story.outlet ?? "", date]
        .filter { !$0.isEmpty }.joined(separator: " · ")
    // Web: [title, byline, url, ''] keeping the trailing blank.
    let head = [story.title, byline, story.url, ""]
        .enumerated().filter { !$0.element.isEmpty || $0.offset == 3 }
        .map(\.element).joined(separator: "\n")
    let dek = (story.dek ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let text = editionPlainText(story.markdown ?? story.summary ?? "")
    let tail = "\n\nFull text: \(story.url)"
    var body = head + (dek.isEmpty ? "" : "\n\(dek)\n")
    let room = 1600 - body.count - tail.count
    if !text.isEmpty && room > 80 {
        if text.count <= room {
            body += "\n" + text
        } else {
            let cut = String(text.prefix(room))
            let atWord = cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? cut
            body += "\n" + atWord + " …"
        }
    }
    body += tail
    return URL(string: "mailto:?subject="
        + editionEncodeURIComponent(story.title)
        + "&body=" + editionEncodeURIComponent(body))
}
