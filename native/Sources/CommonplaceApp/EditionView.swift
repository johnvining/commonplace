import SwiftUI
import CommonplaceKit

/// Edition front page (#555/#556): the daily RSS newspaper,
/// mirroring web `site/Edition.tsx`. Sticky brand header +
/// section label row above one scroll: Sunday long read,
/// Still to read, section grids (front stories folded back
/// into their sections by the Kit display model), and Also in
/// today's feeds. Stories are plain rows on the page ground,
/// never cards; selection is hover ground + a straight 2pt
/// accent bar. Reading happens in Read Later: Read saves the
/// story there and pushes the in-app reader, Back returns
/// here with selection intact. The edition is frozen for the
/// day, so there is no refresh control — only the app-wide
/// silent poll, publishing on change.
struct EditionView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.isKeyboardScopeActive) private var isActiveSection
    @Environment(\.openURL) private var openURL

    /// nil = today; a YYYY-MM-DD key = that frozen edition.
    var date: String? = nil

    @State private var payload: EditionPayload?
    @State private var loadError: String?
    @State private var selectedId: String?
    @State private var previousFlat: [EditionStory] = []
    @State private var whyOpen: Set<String> = []
    @State private var coverageOpen: Set<String> = []
    @State private var commentFor: String?
    @State private var busyActions: Set<String> = []
    @State private var alsoOpen = false
    @State private var looseEnds: [String: LooseEndsSendState] = [:]
    /// Marked-read stories show by default; the choice persists
    /// across visits and editions (web localStorage key).
    @AppStorage("edition-show-read") private var showDismissed = true

    /// Per-story Loose Ends send state (web SendToLooseEndsButton):
    /// the clientId is minted once per send and reused on retry.
    private enum LooseEndsSendState {
        case idle(clientId: String?)
        case sending(clientId: String)
        case sent(itemId: String?)
        case undoing(itemId: String?)
    }

    private var display: EditionDisplay? {
        payload.map { editionDisplay($0, showDismissed: showDismissed) }
    }

    var body: some View {
        VStack(spacing: 0) {
            brandHeader
            if let payload, payload.edition != nil, let display {
                sectionRow(display)
            }
            content
        }
        .background(DS.background)
        .navigationTitle(navigationTitle)
        // Edition scope (registry `edition`): active only while
        // this front page is the visible one — section root, or
        // its own route on top of the stack (dated editions,
        // the compact More push); the reader pushed over it
        // stands it down.
        .keyboardShortcuts(.edition, isActive: keyboardActive, actions: editionActions)
        .task { if payload == nil { await load() } }
        // Silent 45s poll (#543/#544 contract): publish only on
        // change, never while a thumb comment is being typed.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: isActiveSection,
                        isEditing: commentFor != nil,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
        .onChange(of: display?.flatStories.map(\._id) ?? []) { _, _ in
            repairSelection()
        }
    }

    private var keyboardActive: Bool {
        guard isActiveSection, payload?.edition != nil else { return false }
        let mine = Route.edition(date: date)
        return router.currentStack.last == mine
            || (router.currentStack.isEmpty && date == nil)
    }

    private var selectedStory: EditionStory? {
        guard let selectedId else { return nil }
        return payload?.story(id: selectedId)
    }

    private var editionActions: [String: () -> Void] {
        var actions: [String: () -> Void] = [
            ShortcutID.editionNext: { moveSelection(by: 1) },
            ShortcutID.editionNextArrow: { moveSelection(by: 1) },
            ShortcutID.editionPrev: { moveSelection(by: -1) },
            ShortcutID.editionPrevArrow: { moveSelection(by: -1) },
            ShortcutID.editionRead: {
                if let story = selectedStory { read(story: story) }
            },
            ShortcutID.editionEmail: {
                if let story = selectedStory { email(story: story) }
            },
            ShortcutID.editionLooseEnds: {
                if let story = selectedStory { toggleLooseEnds(story: story) }
            },
            ShortcutID.editionReadLater: {
                if let story = selectedStory { toggleReadLater(story: story) }
            },
            ShortcutID.editionMarkRead: {
                if let story = selectedStory { toggleMarkRead(story: story) }
            },
            ShortcutID.editionShowRead: { showDismissed.toggle() },
            ShortcutID.editionCoverage: {
                if let story = selectedStory,
                   !(story.alsoCovered ?? []).isEmpty {
                    toggle(coverageOpen, story._id) { coverageOpen = $0 }
                }
            },
            ShortcutID.editionThumbUp: {
                if let story = selectedStory { setThumb(story: story, sign: 1) }
            },
            ShortcutID.editionThumbUpAlias: {
                if let story = selectedStory { setThumb(story: story, sign: 1) }
            },
            ShortcutID.editionThumbDown: {
                if let story = selectedStory { setThumb(story: story, sign: -1) }
            },
            ShortcutID.editionBack: {
                // Back out one level: an open thumb comment
                // first (help closes above every scope), then
                // the selection.
                if commentFor != nil { commentFor = nil } else { selectedId = nil }
            },
        ]
        for n in 1...8 {
            actions[ShortcutID.editionSection(n)] = {
                if let display { jumpToSection(n - 1, in: display) }
            }
        }
        return actions
    }

    private func moveSelection(by delta: Int) {
        guard let display, !display.flatStories.isEmpty else { return }
        let stories = display.flatStories
        let index = stories.firstIndex { $0._id == selectedId } ?? -1
        let next = min(max(index + delta, 0), stories.count - 1)
        selectedId = stories[next]._id
        scrollTarget = stories[next]._id
    }

    private var navigationTitle: String {
        if let edition = payload?.edition {
            return editionDateLabel(edition.date)
        }
        return date.map { editionDateLabel($0) } ?? "Edition"
    }

    // MARK: Load

    private func load() async {
        do {
            payload = try await fetch()
            loadError = nil
        } catch {
            loadError = "Could not load the edition."
        }
    }

    private func silentLoad() async {
        guard payload != nil, let fresh = try? await fetch() else { return }
        if fresh != payload { payload = fresh }
    }

    private func fetch() async throws -> EditionPayload {
        if let date { return try await state.client.edition(date: date) }
        return try await state.client.editionToday()
    }

    /// First story selected on open; a hidden selection moves
    /// to the next visible story (Kit repair rule).
    private func repairSelection() {
        guard let display else { return }
        let current = display.flatStories
        let repaired = editionRepairedSelection(
            selectedId: selectedId, previous: previousFlat, current: current)
        if repaired != selectedId { selectedId = repaired }
        previousFlat = current
    }

    // MARK: Header + section row (sticky: outside the scroll)

    /// Standard header row: lowercase brand + full date + muted
    /// tabular system details left, global view actions right,
    /// 44pt including the hairline.
    private var brandHeader: some View {
        HStack(spacing: DS.Space.lg) {
            Button { if date != nil { router.navigate(to: .edition()) } } label: {
                Text("edition")
                    .font(DS.ui(DS.FontSize.noteTitle, weight: .semibold))
                    .foregroundStyle(DS.ink)
            }
            .buttonStyle(.plain)
            .dsHandCursor()
            .help("Today's edition")
            .accessibilityLabel("Today's edition")
            if let edition = payload?.edition {
                Text(editionDateLabel(edition.date, withYear: true))
                    .font(DS.ui(DS.FontSize.sm))
                    .tabularDigits()
                    .foregroundStyle(DS.muted)
                    .lineLimit(1)
            }
            Text(headerDetailsText)
                .font(DS.ui(DS.FontSize.sm))
                .tabularDigits()
                .foregroundStyle(DS.muted)
                .lineLimit(1)
                .truncationMode(.tail)
            Spacer(minLength: DS.Space.md)
            if date != nil {
                DSButton(title: "Today") { router.navigate(to: .edition()) }
            }
            DSButton(title: "Archive") { router.push(.editionArchive) }
            DSButton(title: "Feeds") { router.push(.editionFeeds) }
        }
        .padding(.horizontal, DS.Space.contentMargin)
        .frame(height: DS.Space.topbarHeight)
        .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DS.background)
        .overlay(alignment: .bottom) {
            Rectangle().fill(DS.hairline).frame(height: 1)
        }
    }

    private var headerDetailsText: String {
        guard let payload else { return "" }
        return editionHeaderDetails(
            payload, stillRemaining: display?.stillRemaining ?? 0)
    }

    /// Section label row: one quiet button per section present
    /// today (plain digit 1-8 jumps too), read toggle at right.
    private func sectionRow(_ display: EditionDisplay) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: DS.Space.xxs) {
                ForEach(Array(display.sections.enumerated()), id: \.element.id) { index, section in
                    DSButton(title: section.section, size: .compact,
                             shortcut: "\(index + 1)",
                             help: "\(section.section) (\(index + 1))") {
                        jumpToSection(index, in: display)
                    }
                }
                DSButton(
                    title: showDismissed
                        ? "Hide read"
                        : "Show read\(display.dismissedCount > 0 ? " (\(display.dismissedCount))" : "")",
                    size: .compact, selected: showDismissed, shortcut: "d",
                    help: showDismissed ? "Hide read stories (d)" : "Show read stories (d)"
                ) { showDismissed.toggle() }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)
        }
        .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DS.background)
        .overlay(alignment: .bottom) {
            Rectangle().fill(DS.hairline).frame(height: 1)
        }
    }

    /// Set by section jumps so the scroll position follows the
    /// selection the keyboard set (web scrollIntoView).
    @State private var scrollTarget: String?

    private func jumpToSection(_ index: Int, in display: EditionDisplay) {
        guard display.sections.indices.contains(index),
              let first = display.sections[index].stories.first else { return }
        selectedId = first._id
        scrollTarget = "section:\(display.sections[index].section)"
    }

    // MARK: Content

    @ViewBuilder
    private var content: some View {
        if let payload, let display {
            if payload.edition != nil {
                frontPage(payload: payload, display: display)
            } else {
                noEdition(payload: payload, display: display)
            }
        } else if let loadError {
            VStack(alignment: .leading, spacing: DS.Space.md) {
                LoadStateView(state: .error(loadError)) { Task { await load() } }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.top, DS.Space.lg)
        } else {
            Text("Loading…")
                .font(DS.ui(DS.FontSize.md))
                .foregroundStyle(DS.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.top, DS.Space.lg)
        }
    }

    private func frontPage(payload: EditionPayload, display: EditionDisplay) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if payload.thinDay == true || payload.edition?.thinDay == true {
                        Text("A thin day — \(editionPlural(display.ephemeralCount, "story", "stories")) made the paper. Everything else is in Also in today's feeds below.")
                            .font(DS.ui(DS.FontSize.sm))
                            .foregroundStyle(DS.muted)
                            .padding(.top, DS.Space.lg)
                    }
                    if let sunday = display.sundayLongRead {
                        sectionBlock(title: "Sunday long read") {
                            storyGrid([sunday], showSection: true)
                        }
                    }
                    if !display.stillToRead.isEmpty {
                        sectionBlock(title: "Still to read") {
                            storyGrid(display.stillToRead, showSection: true)
                        }
                    }
                    ForEach(display.sections) { section in
                        sectionBlock(title: section.section) {
                            storyGrid(section.stories, showSection: false)
                        }
                        .id("section:\(section.section)")
                    }
                    if !display.alsoStories.isEmpty {
                        alsoBlock(display.alsoStories)
                    }
                    Text(editionProgressText(display))
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.muted)
                        .padding(.top, DS.Space.xl)
                        .padding(.bottom, DS.Space.xl)
                }
                .padding(.horizontal, DS.Space.contentMargin)
                .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .onChange(of: scrollTarget) { _, target in
                guard let target else { return }
                // Section jumps land at the top; keyboard story
                // moves center the story (web 'nearest').
                proxy.scrollTo(
                    target, anchor: target.hasPrefix("section:") ? .top : .center)
                scrollTarget = nil
            }
        }
    }

    private func noEdition(payload: EditionPayload, display: EditionDisplay) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DS.Space.md) {
                Text(editionNoEditionMessage(payload))
                    .font(DS.ui(DS.FontSize.md))
                    .foregroundStyle(DS.ink)
                if let latest = payload.latestDate {
                    DSButton(title: "Read the \(latest) edition") {
                        router.push(.edition(date: latest))
                    }
                }
                if let sunday = payload.sundayLongRead {
                    sectionBlock(title: "Sunday long read") {
                        storyGrid([sunday], showSection: true)
                    }
                }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.top, DS.Space.lg)
            .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Section band: hairline rule + small-caps label (web
    /// .edition-section h2), then the grid.
    private func sectionBlock<Body: View>(
        title: String, @ViewBuilder body: () -> Body
    ) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(DS.hairline).frame(height: 1)
                .padding(.top, DS.Space.xl)
            Text(title.uppercased())
                .font(DS.ui(DS.FontSize.xs, weight: .semibold))
                .tracking(0.66)
                .foregroundStyle(DS.muted)
                .padding(.top, DS.Space.lg)
                .padding(.bottom, DS.Space.md)
            body()
        }
    }

    /// Three columns wide, one on phone (adaptive min width).
    private func storyGrid(_ stories: [EditionStory], showSection: Bool) -> some View {
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 240), spacing: DS.Space.xl,
                               alignment: .top)],
            alignment: .leading, spacing: DS.Space.xl
        ) {
            ForEach(stories) { story in
                EditionStoryView(
                    story: story, showSection: showSection,
                    selected: selectedId == story._id,
                    whyOpen: whyOpen.contains(story._id),
                    coverageOpen: coverageOpen.contains(story._id),
                    commentOpen: commentFor == story._id,
                    looseEndsSent: isLooseEndsSent(story._id),
                    busy: busyActions.contains(story._id),
                    onSelect: { selectedId = story._id },
                    onAction: { action in handle(action, story: story) }
                )
                .id(story._id)
            }
        }
    }

    /// Also in today's feeds: a closed-by-default list, always
    /// checkable (web <details>), rows in the keyboard order.
    private func alsoBlock(_ stories: [EditionStory]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(DS.hairline).frame(height: 1)
                .padding(.top, DS.Space.xl)
            Button {
                alsoOpen.toggle()
            } label: {
                HStack(spacing: DS.Space.sm) {
                    Image(systemName: alsoOpen ? "chevron.down" : "chevron.right")
                        .font(DS.ui(DS.FontSize.xs, weight: .semibold))
                        .foregroundStyle(DS.muted)
                    Text("Also in today's feeds (\(stories.count))")
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(DS.ink)
                    Spacer()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .dsHandCursor()
            .padding(.vertical, DS.Space.md)
            .accessibilityLabel("Also in today's feeds, \(stories.count)")
            if alsoOpen {
                ForEach(stories) { story in
                    alsoRow(story)
                        .id(story._id)
                }
            }
        }
    }

    private func alsoRow(_ story: EditionStory) -> some View {
        VStack(alignment: .leading, spacing: DS.Space.xs) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Space.sm) {
                if let url = URL(string: story.url) {
                    Link(story.title, destination: url)
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(DS.ink)
                } else {
                    Text(story.title)
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(DS.ink)
                }
                Text(story.outlet ?? story.section ?? "")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                    .italic(story.outlet != nil)
                Spacer()
                thumbButton(story: story, value: 1)
                thumbButton(story: story, value: -1)
            }
            if commentFor == story._id, story.feedback != nil {
                EditionFeedbackCommentView(story: story) { text in
                    saveFeedbackComment(story: story, text: text)
                } onDone: {
                    commentFor = nil
                }
            } else if let comment = story.feedbackComment, !comment.isEmpty {
                Text("\(story.feedback == 1 ? "More" : "Less"): \(comment)")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
        }
        .padding(DS.Space.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(selectedId == story._id ? DS.hover : Color.clear)
        .overlay(alignment: .leading) {
            if selectedId == story._id {
                Rectangle().fill(DS.accent).frame(width: 2)
            }
        }
        .opacity(story.dismissedAt != nil ? 0.55 : 1)
        .contentShape(Rectangle())
        .onTapGesture { selectedId = story._id }
    }

    // MARK: Actions (web StoryActions: patch after the server
    // answers; failures toast through the client error delegate
    // and leave the story untouched)

    fileprivate enum StoryAction {
        case read, readLater, email, looseEnds, markRead
        case thumb(Int), followTopic, why, coverage
        case saveComment(String), closeComment
    }

    private func isLooseEndsSent(_ id: String) -> Bool {
        if case .sent = looseEnds[id] ?? .idle(clientId: nil) { return true }
        if case .undoing = looseEnds[id] ?? .idle(clientId: nil) { return true }
        return false
    }

    private func handle(_ action: StoryAction, story: EditionStory) {
        selectedId = story._id
        switch action {
        case .read: read(story: story)
        case .readLater: toggleReadLater(story: story)
        case .email: email(story: story)
        case .looseEnds: toggleLooseEnds(story: story)
        case .markRead: toggleMarkRead(story: story)
        case .thumb(let sign): setThumb(story: story, sign: sign)
        case .followTopic: followTopic(story: story)
        case .why: toggle(whyOpen, story._id) { whyOpen = $0 }
        case .coverage: toggle(coverageOpen, story._id) { coverageOpen = $0 }
        case .saveComment(let text): saveFeedbackComment(story: story, text: text)
        case .closeComment: commentFor = nil
        }
    }

    private func toggle(_ set: Set<String>, _ id: String, apply: (Set<String>) -> Void) {
        var set = set
        if set.contains(id) { set.remove(id) } else { set.insert(id) }
        apply(set)
    }

    /// Busy-guard + server call + local patch (web `act`).
    private func act(
        _ story: EditionStory,
        _ work: @escaping () async throws -> (inout EditionStory) -> Void
    ) {
        guard !busyActions.contains(story._id) else { return }
        busyActions.insert(story._id)
        Task {
            defer { busyActions.remove(story._id) }
            if let patch = try? await work() {
                payload?.patchStory(id: story._id, patch)
            }
        }
    }

    private func read(story: EditionStory) {
        guard !busyActions.contains(story._id) else { return }
        busyActions.insert(story._id)
        Task {
            defer { busyActions.remove(story._id) }
            guard let result = try? await state.client.editionReadNow(id: story._id)
            else { return }
            payload?.patchStory(id: story._id) {
                $0.readLaterAt = Date()
                $0.handled = true
            }
            if let articleId = editionReaderArticleId(
                result, fallbackArticleId: story.article) {
                router.push(.editionArticle(id: articleId))
            } else {
                state.showToast(.info, "Saved to Read Later.")
            }
        }
    }

    private func toggleReadLater(story: EditionStory) {
        if story.readLaterAt != nil {
            act(story) {
                try await state.client.editionUndoReadLater(id: story._id)
                return { patched in
                    patched.readLaterAt = nil
                    patched.handled = patched.readAt != nil || patched.dismissedAt != nil
                }
            }
        } else {
            act(story) {
                _ = try await state.client.editionReadLater(id: story._id)
                return { patched in
                    patched.readLaterAt = Date()
                    patched.handled = true
                }
            }
        }
    }

    private func email(story: EditionStory) {
        // mailto opens the user's mail app; record only that it
        // was opened — edition cannot know if it was sent.
        if let url = editionStoryMailtoURL(story) { openURL(url) }
        payload?.patchStory(id: story._id) { $0.emailedAt = Date() }
        Task { try? await state.client.editionMarkEmailOpened(id: story._id) }
    }

    private func toggleLooseEnds(story: EditionStory) {
        switch looseEnds[story._id] ?? .idle(clientId: nil) {
        case .sending, .undoing:
            return
        case .sent(let itemId):
            guard let itemId else {
                looseEnds[story._id] = .idle(clientId: nil)
                return
            }
            looseEnds[story._id] = .undoing(itemId: itemId)
            Task {
                do {
                    try await state.client.undoLooseEnds(itemId: itemId)
                    looseEnds[story._id] = .idle(clientId: nil)
                    payload?.patchStory(id: story._id) { $0.looseEndsAt = nil }
                    try? await state.client.editionMarkLooseEnds(
                        id: story._id, undo: true)
                } catch {
                    looseEnds[story._id] = .sent(itemId: itemId)
                }
            }
        case .idle(let existing):
            let clientId = existing ?? editionLooseEndsClientId()
            looseEnds[story._id] = .sending(clientId: clientId)
            Task {
                do {
                    let result = try await state.client.sendToLooseEnds(
                        kind: "article", title: story.title, url: story.url,
                        outlet: story.outlet, source: "edition", clientId: clientId)
                    looseEnds[story._id] = .sent(itemId: result.itemId)
                    payload?.patchStory(id: story._id) { $0.looseEndsAt = Date() }
                    try? await state.client.editionMarkLooseEnds(id: story._id)
                } catch {
                    // Same clientId on retry: a send that landed
                    // without a response dedupes server-side.
                    looseEnds[story._id] = .idle(clientId: clientId)
                }
            }
        }
    }

    private func toggleMarkRead(story: EditionStory) {
        let undo = story.dismissedAt != nil
        act(story) {
            _ = try await state.client.editionDismiss(id: story._id, undo: undo)
            return { patched in
                patched.dismissedAt = undo ? nil : Date()
                patched.lookedAt = !undo || patched.readAt != nil
                patched.handled = !undo
                    || patched.readAt != nil || patched.readLaterAt != nil
            }
        }
    }

    fileprivate func setThumb(story: EditionStory, sign: Int) {
        selectedId = story._id
        let value = story.feedback == sign ? 0 : sign
        act(story) {
            _ = try await state.client.editionSetFeedback(id: story._id, value: value)
            return { patched in
                patched.feedback = value == 0 ? nil : value
                if value == 0 { patched.feedbackComment = nil }
            }
        }
        // The why-comment opens right after a thumb (never blocks it).
        commentFor = value == 0 ? nil : story._id
    }

    fileprivate func saveFeedbackComment(story: EditionStory, text: String) {
        commentFor = nil
        guard let value = story.feedback else { return }
        Task {
            if let result = try? await state.client.editionSetFeedback(
                id: story._id, value: value, comment: text) {
                payload?.patchStory(id: story._id) {
                    $0.feedbackComment = result.feedbackComment
                }
            }
        }
    }

    private func followTopic(story: EditionStory) {
        guard let topic = story.topic, story.followedTopic == nil else { return }
        act(story) {
            _ = try await state.client.editionFollowTopic(topic)
            return { patched in patched.followedTopic = topic }
        }
    }

    private func thumbButton(story: EditionStory, value: Int) -> some View {
        DSIconButton(
            systemImage: value == 1 ? "hand.thumbsup" : "hand.thumbsdown",
            selected: story.feedback == value,
            label: value == 1 ? "More like this" : "Less like this",
            shortcut: value == 1 ? "+" : "-"
        ) {
            setThumb(story: story, sign: value)
        }
        .disabled(busyActions.contains(story._id))
    }
}

// MARK: - Story row (web StoryBlock)

private struct EditionStoryView: View {
    let story: EditionStory
    var showSection: Bool
    var selected: Bool
    var whyOpen: Bool
    var coverageOpen: Bool
    var commentOpen: Bool
    var looseEndsSent: Bool
    var busy: Bool
    var onSelect: () -> Void
    var onAction: (EditionView.StoryAction) -> Void

    @State private var hovering = false
    @Environment(\.horizontalSizeClass) private var sizeClass

    /// Hover/selected reveals the actions (web rule); touch has
    /// no hover, so compact widths always show them. Space is
    /// reserved either way — zero layout shift.
    private var actionsVisible: Bool {
        selected || hovering || sizeClass == .compact
    }

    private var faded: Bool { story.dismissedAt != nil || story.readAt != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.xs) {
            if let kicker = editionKicker(story, showSection: showSection) {
                Text(kicker.uppercased())
                    .font(DS.ui(DS.FontSize.xs, weight: .semibold))
                    .tracking(0.44)
                    .foregroundStyle(DS.muted)
            }
            titleLink
            // Original headline access (#560): the web shows it
            // as the title tooltip; native puts it quietly under
            // the translated headline, where touch can reach it.
            if story.translated == true, let original = story.originalTitle {
                Text(original)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            if let dek = story.dek, !dek.isEmpty {
                Text(dek)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            let byline = editionBylineParts(story)
            if !byline.isEmpty {
                bylineText(byline)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            if let covered = editionAlsoCoveredText(story) {
                Button {
                    onAction(.coverage)
                } label: {
                    HStack(spacing: DS.Space.xs) {
                        Image(systemName: "newspaper")
                            .font(DS.ui(DS.FontSize.xs))
                        Text(covered)
                            .font(DS.ui(DS.FontSize.sm))
                    }
                    .foregroundStyle(DS.muted)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .dsHandCursor()
                .help("Other outlets covering this story (o)")
                .accessibilityLabel(covered)
            } else if let disagreement = story.disagreement {
                Text(disagreement)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            if coverageOpen { coveragePanel }
            Spacer(minLength: 0)
            actionRow
                .opacity(actionsVisible ? 1 : 0)
                .allowsHitTesting(actionsVisible)
            if commentOpen, story.feedback != nil {
                EditionFeedbackCommentView(story: story) { text in
                    onAction(.saveComment(text))
                } onDone: {
                    onAction(.closeComment)
                }
            } else if let comment = story.feedbackComment, !comment.isEmpty {
                Text("\(story.feedback == 1 ? "More like this" : "Less like this"): \(comment)")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            let whyLines = editionWhyLines(story)
            if whyOpen, !whyLines.isEmpty {
                Text(whyLines.joined(separator: " · "))
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
        }
        .padding(DS.Space.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(selected ? DS.hover : Color.clear)
        .overlay(alignment: .leading) {
            if selected {
                Rectangle().fill(DS.accent).frame(width: 2)
            }
        }
        .opacity(faded ? 0.55 : 1)
        .contentShape(Rectangle())
        .onTapGesture { onSelect() }
        .onHover { hovering = $0 }
    }

    /// Headline links to the original article (web anchor).
    @ViewBuilder
    private var titleLink: some View {
        let title = Text(story.title)
            .font(DS.ui(DS.FontSize.noteTitle, weight: .semibold))
            .foregroundStyle(DS.ink)
        if let url = URL(string: story.url) {
            Link(destination: url) { title }
                .buttonStyle(.plain)
                .dsHandCursor()
                .help(story.originalTitle.map { "Original: \($0)" }
                    ?? "Open the original article")
        } else {
            title
        }
    }

    /// Byline with the publication name italic, rest upright.
    private func bylineText(_ parts: [EditionBylinePart]) -> Text {
        parts.enumerated().reduce(Text("")) { text, pair in
            let part = pair.element
            let chunk = part.isPublication ? Text(part.text).italic() : Text(part.text)
            return pair.offset == 0 ? text + chunk : text + Text(" · ") + chunk
        }
    }

    private var coveragePanel: some View {
        VStack(alignment: .leading, spacing: DS.Space.xs) {
            if let disagreement = story.disagreement {
                Text(disagreement)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            coverageRow(
                outlet: story.outlet ?? "This outlet",
                title: story.title, url: story.url, dek: story.dek)
            ForEach(story.alsoCovered ?? [], id: \.url) { other in
                coverageRow(
                    outlet: other.outlet ?? "Another outlet",
                    title: other.title, url: other.url, dek: other.dek)
            }
        }
        .padding(.top, DS.Space.xs)
    }

    private func coverageRow(outlet: String, title: String, url: String, dek: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Space.sm) {
                Text(outlet)
                    .font(DS.ui(DS.FontSize.sm))
                    .italic()
                    .foregroundStyle(DS.muted)
                if let link = URL(string: url) {
                    Link(title, destination: link)
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.ink)
                } else {
                    Text(title)
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.ink)
                }
            }
            if let dek, !dek.isEmpty {
                Text(dek)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
        }
    }

    /// One compact icon row, in the order John scans: read,
    /// save, send, mark read, thumbs, then the quiet extras.
    private var actionRow: some View {
        HStack(spacing: DS.Space.xs) {
            DSIconButton(systemImage: "book", label: "Read in Read Later",
                         shortcut: "Enter") { onAction(.read) }
            DSIconButton(
                systemImage: story.readLaterAt != nil ? "bookmark.fill" : "bookmark",
                selected: story.readLaterAt != nil,
                label: story.readLaterAt != nil ? "In Read Later — undo" : "Read later",
                shortcut: "r") { onAction(.readLater) }
            DSIconButton(
                systemImage: story.emailedAt != nil ? "envelope.fill" : "envelope",
                selected: story.emailedAt != nil,
                label: story.emailedAt != nil ? "Email opened — email again" : "Email",
                shortcut: "e") { onAction(.email) }
            DSIconButton(
                systemImage: "tray", selected: looseEndsSent,
                label: looseEndsSent ? "In Loose Ends — undo" : "Send to Loose Ends",
                shortcut: "l") { onAction(.looseEnds) }
            DSIconButton(
                systemImage: "xmark",
                selected: story.dismissedAt != nil,
                label: story.dismissedAt != nil ? "Mark unread" : "Mark read",
                shortcut: "x") { onAction(.markRead) }
            Rectangle().fill(DS.hairline)
                .frame(width: 1, height: DS.Space.xl)
                .padding(.horizontal, DS.Space.xs)
            DSIconButton(systemImage: "hand.thumbsup",
                         selected: story.feedback == 1,
                         label: "More like this", shortcut: "+") {
                onAction(.thumb(1))
            }
            DSIconButton(systemImage: "hand.thumbsdown",
                         selected: story.feedback == -1,
                         label: "Less like this", shortcut: "-") {
                onAction(.thumb(-1))
            }
            if let topic = story.topic {
                DSIconButton(
                    systemImage: story.followedTopic != nil ? "pin.fill" : "pin",
                    selected: story.followedTopic != nil,
                    label: story.followedTopic.map { "Following \($0)" }
                        ?? "Follow topic: \(topic)") { onAction(.followTopic) }
                    .disabled(story.followedTopic != nil)
            }
            if !editionWhyLines(story).isEmpty {
                DSIconButton(systemImage: "list.number", selected: whyOpen,
                             label: "Why this rank") { onAction(.why) }
            }
            Spacer(minLength: 0)
        }
        .disabled(busy)
        .padding(.top, DS.Space.sm)
    }
}

/// Optional small comment on why, right after a thumb. Enter
/// saves, Escape (or Done) skips — it never blocks the thumb,
/// which is already saved before this opens.
private struct EditionFeedbackCommentView: View {
    let story: EditionStory
    var onSave: (String) -> Void
    var onDone: () -> Void

    @State private var text: String
    @FocusState private var focused: Bool

    init(story: EditionStory, onSave: @escaping (String) -> Void,
         onDone: @escaping () -> Void) {
        self.story = story
        self.onSave = onSave
        self.onDone = onDone
        _text = State(initialValue: story.feedbackComment ?? "")
    }

    var body: some View {
        HStack(spacing: DS.Space.sm) {
            TextField(
                story.feedback == 1
                    ? "Why more like this? (optional)"
                    : "Why less like this? (optional)",
                text: $text
            )
            .dsInput(focused: $focused)
            .keyboardTextInput(focused)
            .onSubmit { onSave(text) }
            #if os(macOS)
            .onExitCommand { onDone() }
            #endif
            // Web onBlur: leaving the field skips the comment
            // (the iOS path, where onExitCommand does not exist).
            .onChange(of: focused) { _, isFocused in
                if !isFocused { onDone() }
            }
            .accessibilityLabel("Comment on this thumb")
            Text("Enter saves · Esc skips")
                .font(DS.ui(DS.FontSize.xs))
                .foregroundStyle(DS.faint)
                .lineLimit(1)
        }
        .onAppear { focused = true }
        .onChange(of: text) { _, new in
            if new.count > 280 { text = String(new.prefix(280)) }
        }
    }
}

// MARK: - Archive (web EditionArchive)

struct EditionArchiveView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var editions: [EditionArchiveEntry]?
    @State private var loadError: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: DS.Space.lg) {
                    Text(editionPlural(editions?.count ?? 0, "edition", "editions"))
                        .font(DS.ui(DS.FontSize.sm))
                        .tabularDigits()
                        .foregroundStyle(DS.muted)
                    Spacer()
                    DSButton(title: "Today") { router.navigate(to: .edition()) }
                    DSButton(title: "Feeds") { router.push(.editionFeeds) }
                }
                .padding(.vertical, DS.Space.md)
                if let loadError {
                    LoadStateView(state: .error(loadError)) { Task { await load() } }
                        .padding(.vertical, DS.Space.md)
                } else if editions == nil {
                    Text("Loading…")
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(DS.muted)
                        .padding(.vertical, DS.Space.md)
                }
                ForEach(editions ?? []) { entry in
                    Button {
                        router.push(.edition(date: entry.date))
                    } label: {
                        HStack(spacing: DS.Space.sm) {
                            Text("No. \(entry.number) — \(entry.date)")
                                .font(DS.ui(DS.FontSize.md))
                                .foregroundStyle(DS.ink)
                            Text(archiveDetail(entry))
                                .font(DS.ui(DS.FontSize.sm))
                                .foregroundStyle(DS.muted)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .dsHandCursor()
                    .padding(.vertical, DS.Space.sm)
                    Rectangle().fill(DS.hairline).frame(height: 1)
                }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .frame(maxWidth: DS.detailContentMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(DS.background)
        .navigationTitle("Archive")
        .task { if editions == nil { await load() } }
    }

    private func archiveDetail(_ entry: EditionArchiveEntry) -> String {
        var detail = editionPlural(entry.storyCount ?? 0, "story", "stories")
        if let weather = entry.weather?.label { detail += " · \(weather)" }
        return detail
    }

    private func load() async {
        do {
            editions = try await state.client.editionArchive().editions
            loadError = nil
        } catch {
            loadError = "Could not load the archive."
        }
    }
}

// MARK: - Retired story route (web EditionReader)

/// /edition/story/:id has no reader of its own: save the story
/// to Read Later and open it there, replacing this route in
/// the stack so Back goes straight to wherever the link was
/// followed from, never to this redirect.
struct EditionStoryRedirectView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let storyId: String
    @State private var failed = false
    @State private var homeSection: SectionID = .edition

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            if failed {
                LoadStateView(state: .error("Could not open that story.")) {
                    Task { await open() }
                }
            } else {
                Text("Opening in Read Later…")
                    .font(DS.ui(DS.FontSize.md))
                    .foregroundStyle(DS.muted)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.top, DS.Space.lg)
        .background(DS.background)
        .navigationTitle("Edition")
        .task {
            homeSection = router.section
            await open()
        }
    }

    private func open() async {
        failed = false
        guard let result = try? await state.client.editionReadNow(id: storyId),
              let articleId = editionReaderArticleId(result, fallbackArticleId: nil)
        else {
            failed = true
            return
        }
        router.replaceTop(with: .editionArticle(id: articleId), in: homeSection)
    }
}
