import SwiftUI
import CommonplaceKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Edition feeds + settings (#555/#556), mirroring web
/// EditionFeeds as a native list instead of the web table:
/// per-feed must-read, translate toggle + language (#559/#560),
/// weight, on/off, health and scoring lines, trim candidates
/// (suggest only), add feed, delete. Intake sources are listed
/// distinctly; their name/url cannot change server-side.
struct EditionFeedsView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter

    @State private var feeds: [EditionFeed]?
    @State private var loadError: String?
    @State private var trimOnly = false
    @State private var feedToDelete: EditionFeed?
    @State private var newURL = ""
    @State private var newMustRead = false
    @State private var newTranslate = false
    @State private var newLanguage = ""
    @State private var opml = ""
    @FocusState private var newURLFocused: Bool

    private var shownFeeds: [EditionFeed] {
        (feeds ?? []).filter { !trimOnly || $0.stats?.trimCandidate == true }
    }

    private var trimCount: Int {
        (feeds ?? []).filter { $0.stats?.trimCandidate == true }.count
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: DS.Space.lg) {
                    Text(editionPlural(feeds?.count ?? 0, "feed", "feeds"))
                        .font(DS.ui(DS.FontSize.sm))
                        .tabularDigits()
                        .foregroundStyle(DS.muted)
                    Spacer()
                    DSButton(title: "Today") { router.navigate(to: .edition()) }
                    DSButton(title: "Archive") { router.push(.editionArchive) }
                }
                .padding(.vertical, DS.Space.md)
                if let loadError {
                    LoadStateView(state: .error(loadError)) { Task { await load() } }
                        .padding(.vertical, DS.Space.md)
                } else if feeds == nil {
                    Text("Loading…")
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(DS.muted)
                        .padding(.vertical, DS.Space.md)
                }
                Toggle(isOn: $trimOnly) {
                    Text("Trim candidates only (\(trimCount)) — never placed, not placed lately, or placed but never saved. Suggest only; nothing is deleted automatically.")
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.muted)
                }
                .padding(.vertical, DS.Space.sm)
                ForEach(shownFeeds) { feed in
                    feedRow(feed)
                    Rectangle().fill(DS.hairline).frame(height: 1)
                }
                addFeedForm
                opmlBlock
                intakeBlock
                EditionSettingsSection()
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(DS.background)
        .navigationTitle("Feeds")
        .task { if feeds == nil { await load() } }
        .confirmationDialog(
            feedToDelete.map { "Delete feed \u{201c}\($0.title)\u{201d}?" } ?? "",
            isPresented: Binding(
                get: { feedToDelete != nil },
                set: { if !$0 { feedToDelete = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete Feed", role: .destructive) {
                if let feed = feedToDelete {
                    Task {
                        try? await state.client.editionDeleteFeed(id: feed._id)
                        await load()
                    }
                }
                feedToDelete = nil
            }
            Button("Cancel", role: .cancel) { feedToDelete = nil }
        } message: {
            Text("Its past stories stay in their editions.")
        }
    }

    private func load() async {
        do {
            feeds = try await state.client.editionFeeds().feeds
            loadError = nil
        } catch {
            loadError = "Could not load feeds."
        }
    }

    private func update(_ feed: EditionFeed, _ body: EditionFeedBody) {
        Task {
            _ = try? await state.client.editionUpdateFeed(id: feed._id, body)
            await load()
        }
    }

    private func toggleBinding(
        _ feed: EditionFeed, _ value: Bool?,
        apply: @escaping (Bool) -> EditionFeedBody
    ) -> Binding<Bool> {
        Binding(
            get: { value ?? false },
            set: { update(feed, apply($0)) }
        )
    }

    private func feedRow(_ feed: EditionFeed) -> some View {
        VStack(alignment: .leading, spacing: DS.Space.xs) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Space.sm) {
                Text(feed.title)
                    .font(DS.ui(DS.FontSize.md, weight: .medium))
                    .italic()
                    .foregroundStyle(DS.ink)
                Spacer()
                DSButton(title: "Delete", size: .compact) { feedToDelete = feed }
            }
            if feed.type == "intake" {
                note("Intake source — posted by a scheduled job, not fetched")
            } else {
                note(feed.xmlUrl)
            }
            if let error = feed.lastError, !error.isEmpty {
                note("Last fetch: \(error)")
            }
            if feed.mustRead == true {
                note("Must read — keep until read")
            }
            if feed.stats?.trimCandidate == true {
                note("Trim candidate: \((feed.stats?.trimReasons ?? []).joined(separator: "; "))")
            }
            note(statsLine(feed))
            HStack(spacing: DS.Space.xl) {
                Toggle("Must read", isOn: toggleBinding(feed, feed.mustRead) {
                    EditionFeedBody(mustRead: $0)
                })
                Toggle("On", isOn: toggleBinding(feed, feed.enabled) {
                    EditionFeedBody(enabled: $0)
                })
                Picker("Weight", selection: Binding(
                    get: { feed.sourceWeight ?? 1 },
                    set: { update(feed, EditionFeedBody(sourceWeight: $0)) }
                )) {
                    Text("background").tag(0.5)
                    Text("normal").tag(1.0)
                    Text("heavy").tag(2.0)
                }
                .labelsHidden()
                .accessibilityLabel("Weight: \(feed.title)")
            }
            .font(DS.ui(DS.FontSize.sm))
            HStack(spacing: DS.Space.md) {
                Toggle("Translate to English", isOn: toggleBinding(feed, feed.translate) {
                    EditionFeedBody(translate: $0)
                })
                .font(DS.ui(DS.FontSize.sm))
                EditionLanguageField(feed: feed) { language in
                    update(feed, EditionFeedBody(language: language))
                }
            }
        }
        .padding(.vertical, DS.Space.md)
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(DS.ui(DS.FontSize.sm))
            .foregroundStyle(DS.muted)
    }

    /// The web table's scoring columns, one quiet line.
    private func statsLine(_ feed: EditionFeed) -> String {
        let stats = feed.stats
        let lastSuccess = feed.health?.lastSuccessAt.map { String($0.prefix(10)) } ?? "never"
        return "Last success \(lastSuccess)"
            + " · fetched \(stats?.fetched ?? 0)"
            + " · placed \(stats?.placed ?? 0)"
            + " · also \(stats?.alsoInFeeds ?? 0)"
            + " · place \(editionPercentText(stats?.placementRate))"
            + " · read \(stats?.read ?? 0)"
            + " · saved \(stats?.saved ?? 0)"
            + " · save \(editionPercentText(stats?.saveRate))"
            + " · marked read \(stats?.dismissed ?? 0)"
            + " · thumbs \(stats?.thumbsUp ?? 0)/\(stats?.thumbsDown ?? 0)"
            + " · emailed \(stats?.emailed ?? 0)"
            + " · loose ends \(stats?.looseEnds ?? 0)"
            + " · \(editionPlural(stats?.editionsActive ?? 0, "edition", "editions"))"
            + " · last placed \(stats?.lastPlacedDate ?? "never")"
            + " · last saved \(stats?.lastSavedDate ?? "never")"
    }

    private var addFeedForm: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            Text("Add feed")
                .font(DS.ui(DS.FontSize.lg, weight: .semibold))
                .foregroundStyle(DS.ink)
                .padding(.top, DS.Space.xl)
            LabeledContent("Feed URL") {
                TextField("https://example.com/feed", text: $newURL)
                    .dsInput(focused: $newURLFocused)
                    .keyboardTextInput(newURLFocused)
                    .autocorrectionDisabled()
                #if os(iOS)
                    .textInputAutocapitalization(.never)
                #endif
            }
            Toggle(isOn: $newMustRead) {
                Text("Must read — keep until read (otherwise stories are ephemeral: that day's edition only)")
                    .font(DS.ui(DS.FontSize.sm))
            }
            Toggle(isOn: $newTranslate) {
                Text("Translate displayed headlines to English (reading stays in the original)")
                    .font(DS.ui(DS.FontSize.sm))
            }
            LabeledContent("Language") {
                TextField("e.g. German", text: $newLanguage)
                    .dsInput(isFocused: false)
            }
            DSButton(title: "Add feed", submit: true) {
                let url = newURL.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !url.isEmpty else { return }
                Task {
                    _ = try? await state.client.editionCreateFeed(EditionFeedBody(
                        xmlUrl: url, mustRead: newMustRead,
                        translate: newTranslate, language: newLanguage))
                    newURL = ""
                    newMustRead = false
                    newTranslate = false
                    newLanguage = ""
                    await load()
                }
            }
            .disabled(newURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(.bottom, DS.Space.md)
    }

    private var opmlBlock: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            Text("Import OPML")
                .font(DS.ui(DS.FontSize.lg, weight: .semibold))
                .foregroundStyle(DS.ink)
                .padding(.top, DS.Space.xl)
            TextEditor(text: $opml)
                .font(DS.mono(DS.FontSize.sm))
                .frame(height: 110)
                .overlay(
                    RoundedRectangle(cornerRadius: DS.Radius.input)
                        .stroke(DS.hairline, lineWidth: 1))
                .accessibilityLabel("OPML text")
            HStack(spacing: DS.Space.md) {
                DSButton(title: "Import") {
                    let text = opml
                    Task {
                        if let result = try? await state.client.editionImportOpml(text) {
                            state.showToast(.info, "Imported \(editionPlural(result.added ?? 0, "feed", "feeds")) (\(result.existed ?? 0) already there).")
                            opml = ""
                            await load()
                        }
                    }
                }
                .disabled(opml.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                DSButton(title: "Export OPML") {
                    Task {
                        if let text = try? await state.client.editionExportOpml() {
                            editionCopyToPasteboard(text)
                            state.showToast(.info, "OPML copied.")
                        }
                    }
                }
            }
        }
        .padding(.bottom, DS.Space.md)
    }

    private var intakeBlock: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            Text("Intake")
                .font(DS.ui(DS.FontSize.lg, weight: .semibold))
                .foregroundStyle(DS.ink)
                .padding(.top, DS.Space.xl)
            Text("A scheduled job can post candidates to POST /api/edition/intake with the same signed-in session auth as the rest of the API. Items compete exactly like feed items (dedupe by URL, grouping, ranking, sections, thumbs); the named source appears above as an intake source with its own weight and must-read setting, and is shown as the outlet. Posting after today's edition is frozen waits for the next published edition. Re-posting the same URL is idempotent. Full text, when provided, is stored and used for Read / Read Later instead of refetching.")
                .font(DS.ui(DS.FontSize.sm))
                .foregroundStyle(DS.muted)
            Text("curl -X POST https://<host>/api/edition/intake \\\n  -H 'Content-Type: application/json' \\\n  -H 'X-Requested-With: XMLHttpRequest' \\\n  -H 'Cookie: jwt=<session cookie>' \\\n  -d '{\"items\":[{\"title\":\"Headline\",\"url\":\"https://example.com/story\",\"source\":\"Example Wire\",\"author\":\"Jane Doe\",\"summary\":\"One line.\",\"fullText\":\"Full story text...\",\"mustRead\":false,\"sectionHint\":\"World\"}]}'")
                .font(DS.mono(DS.FontSize.xs))
                .foregroundStyle(DS.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.bottom, DS.Space.md)
    }
}

private func editionCopyToPasteboard(_ text: String) {
    #if os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #else
    UIPasteboard.general.string = text
    #endif
}

/// Per-feed language editor: commits on focus loss/submit
/// when the text changed (web onBlur).
private struct EditionLanguageField: View {
    let feed: EditionFeed
    var onCommit: (String) -> Void
    @State private var text: String
    @FocusState private var focused: Bool

    init(feed: EditionFeed, onCommit: @escaping (String) -> Void) {
        self.feed = feed
        self.onCommit = onCommit
        _text = State(initialValue: feed.language ?? "")
    }

    var body: some View {
        TextField("language", text: $text)
            .dsInput(focused: $focused)
            .keyboardTextInput(focused)
            .frame(maxWidth: 140)
            .accessibilityLabel("Language of \(feed.title)")
            .onSubmit { commit() }
            .onChange(of: focused) { _, isFocused in
                if !isFocused { commit() }
            }
            .onChange(of: feed.language ?? "") { _, new in
                if !focused { text = new }
            }
    }

    private func commit() {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed != (feed.language ?? "") { onCommit(trimmed) }
    }
}

/// Settings half of the Feeds page (web EditionFeeds below the
/// table): publish schedule, weather, caps, followed topics,
/// feedback summary. Each field commits on its own and the
/// section reloads, exactly like the web controls.
private struct EditionSettingsSection: View {
    @EnvironmentObject var state: AppState
    @State private var settings: EditionSettings?

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            if let settings {
                Text("Edition")
                    .font(DS.ui(DS.FontSize.lg, weight: .semibold))
                    .foregroundStyle(DS.ink)
                    .padding(.top, DS.Space.xl)
                EditionCommitField(
                    label: "Fetch time on publish days",
                    value: settings.fetchTime ?? ""
                ) { text in
                    var body = EditionSettingsBody()
                    body.fetchTime = text
                    update(body)
                }
                EditionCommitField(
                    label: "Time zone (IANA name; edition dates use it)",
                    value: settings.timeZone ?? ""
                ) { text in
                    var body = EditionSettingsBody()
                    body.timeZone = text
                    update(body)
                }
                publishDays(settings)
                Toggle(isOn: Binding(
                    get: { settings.skipHolidays ?? true },
                    set: { value in
                        var body = EditionSettingsBody()
                        body.skipHolidays = value
                        update(body)
                    }
                )) {
                    Text("Skip US federal holidays (observed dates)")
                        .font(DS.ui(DS.FontSize.sm))
                }
                Text("No edition on non-publish days; stories accumulate into the next edition. Sunday surfaces one long read from the prior week, not a full edition.")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                EditionCommitField(
                    label: "Weather place (city name; blank = no weather)",
                    value: settings.weatherPlace ?? ""
                ) { text in
                    var body = EditionSettingsBody()
                    body.weatherPlace = text
                    update(body)
                }
                EditionCommitField(
                    label: "Weather latitude (optional, with longitude)",
                    value: settings.weatherLat.map { String($0) } ?? ""
                ) { text in
                    var body = EditionSettingsBody()
                    let lat = Double(text)
                    body.weatherLat = .some(lat)
                    body.weatherLon = .some(lat == nil ? nil : settings.weatherLon)
                    update(body)
                }
                EditionCommitField(
                    label: "Weather longitude",
                    value: settings.weatherLon.map { String($0) } ?? ""
                ) { text in
                    var body = EditionSettingsBody()
                    let lon = Double(text)
                    body.weatherLon = .some(lon)
                    body.weatherLat = .some(lon == nil ? nil : settings.weatherLat)
                    update(body)
                }
                EditionCommitField(
                    label: "Weird stories per edition",
                    value: String(settings.weirdCap ?? 6)
                ) { text in
                    guard let cap = Int(text) else { return }
                    var body = EditionSettingsBody()
                    body.weirdCap = cap
                    update(body)
                }
                followedTopics(settings)
                EditionCommitField(
                    label: "Stories per section",
                    value: String(settings.perSectionCap ?? 12)
                ) { text in
                    guard let cap = Int(text) else { return }
                    var body = EditionSettingsBody()
                    body.perSectionCap = cap
                    update(body)
                }
                EditionCommitField(
                    label: "Vitriol weight",
                    value: String(settings.vitriolWeight ?? settings.weights?["vitriol"] ?? 1)
                ) { text in
                    guard let weight = Double(text) else { return }
                    var body = EditionSettingsBody()
                    body.vitriolWeight = weight
                    update(body)
                }
                EditionCommitField(
                    label: "Section order (comma separated; sections are fixed: \((settings.sections ?? editionSections).joined(separator: ", ")))",
                    value: (settings.sectionOrder ?? []).joined(separator: ", ")
                ) { text in
                    var body = EditionSettingsBody()
                    body.sectionOrder = text
                        .split(separator: ",")
                        .map { $0.trimmingCharacters(in: .whitespaces) }
                        .filter { !$0.isEmpty }
                    update(body)
                }
                feedbackBlock(settings)
            }
        }
        .task { if settings == nil { await load() } }
    }

    private func load() async {
        settings = try? await state.client.editionSettings()
    }

    private func update(_ body: EditionSettingsBody) {
        Task {
            try? await state.client.editionUpdateSettings(body)
            await load()
        }
    }

    private func publishDays(_ settings: EditionSettings) -> some View {
        let days = settings.publishDays ?? [1, 2, 3, 4, 5]
        let labels: [(Int, String)] = [
            (1, "Monday"), (2, "Tuesday"), (3, "Wednesday"),
            (4, "Thursday"), (5, "Friday"), (6, "Saturday"), (0, "Sunday"),
        ]
        return VStack(alignment: .leading, spacing: DS.Space.xs) {
            ForEach(labels, id: \.0) { day, label in
                Toggle(isOn: Binding(
                    get: { days.contains(day) },
                    set: { on in
                        let next = on
                            ? days + [day]
                            : days.filter { $0 != day }
                        guard !next.isEmpty else { return }
                        var body = EditionSettingsBody()
                        body.publishDays = next
                        update(body)
                    }
                )) {
                    Text("Publish \(label)").font(DS.ui(DS.FontSize.sm))
                }
            }
        }
    }

    @ViewBuilder
    private func followedTopics(_ settings: EditionSettings) -> some View {
        let topics = settings.followedTopics ?? []
        if !topics.isEmpty {
            VStack(alignment: .leading, spacing: DS.Space.xs) {
                Text("Following:").font(DS.ui(DS.FontSize.sm))
                ForEach(topics, id: \.topic) { topic in
                    HStack(spacing: DS.Space.sm) {
                        Text("\(topic.topic) until \(String(topic.expiresAt.prefix(10)))")
                            .font(DS.ui(DS.FontSize.sm))
                        DSButton(title: "Stop", size: .compact) {
                            Task {
                                _ = try? await state.client.editionUnfollowTopic(topic.topic)
                                await load()
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func feedbackBlock(_ settings: EditionSettings) -> some View {
        let summary = settings.feedbackSummary
        Text("Feedback")
            .font(DS.ui(DS.FontSize.lg, weight: .semibold))
            .foregroundStyle(DS.ink)
            .padding(.top, DS.Space.lg)
        Text("Thumbs up/down (+ / - on a story) shape the next edition's ranking by feed, author, section, and topic, fading over about three months. They never reorder today's edition and never hide a must-read story.")
            .font(DS.ui(DS.FontSize.sm))
            .foregroundStyle(DS.muted)
        if let liked = summary?.liked, !liked.isEmpty {
            Text("More like: " + liked.map { "\($0.label ?? "") (\($0.kind ?? ""))" }
                .joined(separator: " · "))
                .font(DS.ui(DS.FontSize.sm))
        }
        if let disliked = summary?.disliked, !disliked.isEmpty {
            Text("Less like: " + disliked.map { "\($0.label ?? "") (\($0.kind ?? ""))" }
                .joined(separator: " · "))
                .font(DS.ui(DS.FontSize.sm))
        }
        if let comments = summary?.recentComments, !comments.isEmpty {
            Text("Recent thumb comments guide the next edition's ranking:")
                .font(DS.ui(DS.FontSize.sm))
                .foregroundStyle(DS.muted)
            ForEach(Array(comments.enumerated()), id: \.offset) { _, comment in
                Text("\(comment.value == 1 ? "More like this" : "Less like this"): \(comment.comment ?? "") — \(comment.title ?? "")")
                    .font(DS.ui(DS.FontSize.sm))
            }
        }
        if let next = settings.window?.nextWindowStart {
            Text("Each edition covers items published since the previous standard edition was generated (Monday since Friday morning). Next window opens \(next).")
                .font(DS.ui(DS.FontSize.sm))
                .foregroundStyle(DS.muted)
        }
        DSButton(title: "Reset feedback") {
            Task {
                if let result = try? await state.client.editionResetFeedback() {
                    state.showToast(.info, "Cleared feedback on \(editionPlural(result.cleared ?? 0, "story", "stories")).")
                    await load()
                }
            }
        }
        Text("Email button opens your mail app with the story filled in (mailto); edition sends nothing itself.")
            .font(DS.ui(DS.FontSize.sm))
            .foregroundStyle(DS.muted)
            .padding(.bottom, DS.Space.xl)
    }
}

/// Labeled text field that commits on submit/focus loss when
/// the text changed (web onBlur settings fields).
private struct EditionCommitField: View {
    let label: String
    let value: String
    var onCommit: (String) -> Void
    @State private var text: String
    @FocusState private var focused: Bool

    init(label: String, value: String, onCommit: @escaping (String) -> Void) {
        self.label = label
        self.value = value
        self.onCommit = onCommit
        _text = State(initialValue: value)
    }

    var body: some View {
        LabeledContent(label) {
            TextField("", text: $text)
                .dsInput(focused: $focused)
                .keyboardTextInput(focused)
                .autocorrectionDisabled()
                .onSubmit { commit() }
                .onChange(of: focused) { _, isFocused in
                    if !isFocused { commit() }
                }
                .onChange(of: value) { _, new in
                    if !focused { text = new }
                }
        }
        .font(DS.ui(DS.FontSize.sm))
    }

    private func commit() {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed != value { onCommit(trimmed) }
    }
}
