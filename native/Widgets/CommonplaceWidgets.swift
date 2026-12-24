import SwiftUI
import WidgetKit
import AppIntents
import CommonplaceKit

@main
struct CommonplaceWidgets: WidgetBundle {
    var body: some Widget {
        TimerHomeWidget()
        RecentTimersWidget()
        NotesHomeWidget()
        RecentNotesWidget()
        ShowPileWidget()
        TimerLiveActivityWidget()
    }
}

// MARK: - Start timer intent

/// Starts a timer from the widget: calls the shared timer API with
/// the session the app stored in the App Group, then refreshes the
/// snapshot so every surface (and this widget) shows it running.
struct StartTimerIntent: AppIntent {
    static var title: LocalizedStringResource = "Start Timer"
    static var description = IntentDescription("Start a Commonplace timer for a recent subject.")
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Subject key") var key: String
    @Parameter(title: "Label") var label: String
    @Parameter(title: "Kind") var kind: String

    init() {}
    init(key: String, label: String, kind: String) {
        self.key = key
        self.label = label
        self.kind = kind
    }

    func perform() async throws -> some IntentResult {
        guard var snap = TimerWidgetSnapshot.load(),
              let jwt = WidgetSharing.sessionKeychain.load(),
              let base = snap.apiBaseURL else {
            return .result()
        }
        // Invariant: local/snapshot state never authorizes a
        // start. A tap on a stale widget must not overwrite a
        // timer already running on the server, and an unreachable
        // server means no start at all: only an answered "nothing
        // running" proceeds to the PUT.
        guard let existing = await fetchRunningTimer(base: base, jwt: jwt) else {
            return .result()
        }
        if let running = existing {
            applyRunningTimer(running, to: &snap)
            snap.save()
            WidgetCenter.shared.reloadAllTimelines()
            return .result()
        }
        let started = Date()
        let iso = ISO8601DateFormatter().string(from: started)
        var req = URLRequest(url: base.appendingPathComponent("time/timer"))
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        req.setValue("widget", forHTTPHeaderField: "X-Client-App")
        req.setValue("widget-intent", forHTTPHeaderField: "X-Timer-Trigger")
        req.setValue("explicit-start", forHTTPHeaderField: "X-Timer-Intent")
        req.setValue("none", forHTTPHeaderField: "X-Timer-Expected-Started-At")
        req.setValue("jwt=\(jwt)", forHTTPHeaderField: "Cookie")
        req.httpBody = try JSONEncoder().encode(
            RunningTimerState(key: key, kind: kind, label: label, startedAt: iso,
                              startedBy: "widget"))
        // Honesty (U12): only show the timer running when the PUT
        // actually landed — a failed start must not paint a
        // false-running widget the server knows nothing about.
        guard let (_, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            return .result()
        }
        snap.runningKey = key
        snap.runningLabel = label
        snap.runningKind = kind
        snap.runningStartedAt = iso
        snap.runningStartedBy = "widget"
        snap.save()
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

// MARK: - Home-screen widget

struct TimerEntry: TimelineEntry {
    let date: Date
    let snapshot: TimerWidgetSnapshot?
}

struct TimerProvider: TimelineProvider {
    func placeholder(in context: Context) -> TimerEntry {
        TimerEntry(date: Date(), snapshot: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (TimerEntry) -> Void) {
        completion(TimerEntry(date: Date(), snapshot: TimerWidgetSnapshot.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TimerEntry>) -> Void) {
        let entry = TimerEntry(date: Date(), snapshot: TimerWidgetSnapshot.load())
        // The snapshot is a cache, not the truth: a timer
        // stopped on another client would otherwise tick here
        // until the app next foregrounds. Ask the server and,
        // if its answer differs, rewrite the snapshot and
        // reload — this entry renders the cache meanwhile, the
        // reload renders the correction. An unreachable server
        // leaves the cache exactly as it is.
        refreshTimerSnapshotFromServer()
        // While a timer runs, refresh each minute (elapsed is rendered
        // from the start date, so this is just belt and braces).
        let next = Calendar.current.date(byAdding: .minute, value: 1, to: Date())!
        completion(Timeline(entries: [entry], policy: .after(next)))
    }
}

/// `GET time/timer` with the snapshot session. The outer nil
/// means "no answer" (transport failure, non-2xx, unreadable
/// body); `.some(nil)` means the server answered that no
/// timer is running. Callers must not treat the two alike.
private func fetchRunningTimer(base: URL, jwt: String) async -> RunningTimerState?? {
    var req = URLRequest(url: base.appendingPathComponent("time/timer"))
    req.timeoutInterval = 8
    req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
    req.setValue("jwt=\(jwt)", forHTTPHeaderField: "Cookie")
    guard let (data, response) = try? await URLSession.shared.data(for: req),
          let http = response as? HTTPURLResponse,
          (200..<300).contains(http.statusCode),
          let decoded = try? JSONDecoder().decode(RunningTimerResponse.self, from: data)
    else { return nil }
    return .some(decoded.timer)
}

/// Mirror a server timer (or its absence) into the snapshot.
/// A server timer without a label keeps the snapshot's label
/// when it is the same timer, so the widget does not lose the
/// display name the app resolved.
private func applyRunningTimer(_ running: RunningTimerState?,
                               to snap: inout TimerWidgetSnapshot) {
    if let running {
        if running.label == nil, snap.runningKey == running.key,
           snap.runningStartedAt == running.startedAt {
            // Same timer, keep the known label.
        } else {
            snap.runningLabel = running.label
        }
        snap.runningKey = running.key
        snap.runningKind = running.kind
        snap.runningStartedAt = running.startedAt
        snap.runningStartedBy = running.startedBy
    } else {
        snap.runningKey = nil
        snap.runningLabel = nil
        snap.runningKind = nil
        snap.runningStartedAt = nil
        snap.runningStartedBy = nil
    }
}

private func refreshTimerSnapshotFromServer() {
    guard let snap = TimerWidgetSnapshot.load(),
          let jwt = WidgetSharing.sessionKeychain.load(),
          let base = snap.apiBaseURL else { return }
    Task {
        guard let answer = await fetchRunningTimer(base: base, jwt: jwt) else { return }
        // Re-load: the app may have published a newer snapshot
        // while the fetch was in flight; only the running
        // fields are ours to correct.
        guard var fresh = TimerWidgetSnapshot.load() else { return }
        let before = (fresh.runningKey, fresh.runningLabel,
                      fresh.runningKind, fresh.runningStartedAt,
                      fresh.runningStartedBy)
        applyRunningTimer(answer, to: &fresh)
        let after = (fresh.runningKey, fresh.runningLabel,
                     fresh.runningKind, fresh.runningStartedAt,
                     fresh.runningStartedBy)
        guard before != after else { return }
        fresh.save()
        WidgetCenter.shared.reloadAllTimelines()
    }
}

/// One header rhythm for every home-screen widget in the set:
/// the context title at 13 semibold ink, an optional count or
/// status at the trailing edge in 11 medium muted tabular.
/// (The old Georgia "C" wordmark matched nothing else in the
/// design system — serif is long-form reading only.)
private struct WidgetHeader: View {
    let title: String
    var trailing: String? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(title)
                .font(WidgetDS.ui(WidgetDS.FontSize.md, weight: .semibold))
                .foregroundStyle(WidgetDS.ink)
                .lineLimit(1)
            Spacer(minLength: 8)
            if let trailing {
                Text(trailing)
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .medium))
                    .foregroundStyle(WidgetDS.muted)
                    .monospacedDigit()
            }
        }
    }
}

struct TimerWidgetView: View {
    let entry: TimerEntry

    // iOS replaces widget content with a system "Please adopt
    // containerBackground API" placeholder unless every
    // home-screen widget declares its background (#436).
    @Environment(\.widgetFamily) private var family

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(title: "Timer")
            if let snap = entry.snapshot, let startedISO = snap.runningStartedAt,
               let started = ISO8601DateFormatter().date(from: startedISO) {
                Spacer(minLength: 0)
                VStack(alignment: .leading, spacing: 4) {
                    Text(snap.runningKind == "reading" ? "READING" : "WRITING")
                        .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .semibold))
                        .tracking(0.5).foregroundStyle(WidgetDS.muted)
                    Text(snap.runningLabel ?? snap.runningKey ?? "")
                        .font(WidgetDS.ui(WidgetDS.FontSize.lg, weight: .semibold))
                        .foregroundStyle(WidgetDS.ink)
                        .lineLimit(2)
                    // Elapsed is a stat value: xxl 20 semibold tabular.
                    Text(started, style: .timer)
                        .font(WidgetDS.ui(WidgetDS.FontSize.xxl, weight: .semibold))
                        .foregroundStyle(WidgetDS.ink)
                        .monospacedDigit()
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if family != .systemSmall {
                    HStack {
                        Text("Started by \(clientAppLabel(snap.runningStartedBy))")
                            .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
                            .lineLimit(1)
                        Spacer()
                        Text(started.formatted(date: .omitted, time: .shortened))
                            .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .medium)).foregroundStyle(WidgetDS.muted)
                            .monospacedDigit()
                    }
                }
            } else if let snap = entry.snapshot, !snap.recents.isEmpty {
                ForEach(snap.recents.prefix(4), id: \.key) { recent in
                    Button(intent: StartTimerIntent(key: recent.key, label: recent.label, kind: recent.kind)) {
                        HStack(spacing: 6) {
                            Image(systemName: "play.circle.fill").foregroundStyle(WidgetDS.iconAccent)
                            Text(recent.label)
                                .font(WidgetDS.ui(WidgetDS.FontSize.sm))
                                .foregroundStyle(WidgetDS.ink)
                                .lineLimit(1)
                            Spacer()
                        }
                    }
                    .buttonStyle(.plain)
                }
            } else {
                Text("Open Commonplace to load your recent timers.")
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(4)
        .containerBackground(WidgetDS.widgetBackground, for: .widget)
        .widgetURL(URL(string: "commonplace://time"))
    }
}

struct TimerHomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TimerHomeWidget", provider: TimerProvider()) { entry in
            TimerWidgetView(entry: entry)
        }
        .configurationDisplayName("Timer")
        .description("See the running timer, or start a recent one.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

// MARK: - Recent timers widget

struct RecentTimersWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: TimerEntry

    private var rowLimit: Int {
        switch family {
        case .systemLarge: return 7
        case .systemMedium: return 4
        default: return 3
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            WidgetHeader(title: "Recent timers")
            if let snap = entry.snapshot, !snap.recents.isEmpty {
                ForEach(snap.recents.prefix(rowLimit), id: \.key) { recent in
                    if recent.key == snap.runningKey, let iso = snap.runningStartedAt,
                       let started = ISO8601DateFormatter().date(from: iso) {
                        HStack(spacing: 6) {
                            Image(systemName: "timer").foregroundStyle(WidgetDS.iconAccent)
                            Text(recent.label)
                                .font(WidgetDS.ui(WidgetDS.FontSize.sm, weight: .semibold))
                                .foregroundStyle(WidgetDS.ink)
                                .lineLimit(1)
                            Spacer()
                            Text(started, style: .timer)
                                .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .semibold))
                                .foregroundStyle(WidgetDS.ink)
                                .monospacedDigit()
                        }
                    } else {
                        Button(intent: StartTimerIntent(key: recent.key, label: recent.label, kind: recent.kind)) {
                            HStack(spacing: 6) {
                                Image(systemName: "play.circle.fill").foregroundStyle(WidgetDS.iconAccent)
                                Text(recent.label)
                                    .font(WidgetDS.ui(WidgetDS.FontSize.sm))
                                    .foregroundStyle(WidgetDS.ink)
                                    .lineLimit(1)
                                Spacer()
                                Text(recent.kind == "reading" ? "Reading" : "Writing")
                                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            } else {
                Text("Open Commonplace to load your recent timers.")
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(4)
        .containerBackground(WidgetDS.widgetBackground, for: .widget)
        .widgetURL(URL(string: "commonplace://time"))
    }
}

struct RecentTimersWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RecentTimersWidget", provider: TimerProvider()) { entry in
            RecentTimersWidgetView(entry: entry)
        }
        .configurationDisplayName("Recent Timers")
        .description("Restart a recent timer in one tap.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

// MARK: - Notes home-screen widget

/// Rates the featured review note from the widget. Honesty rules
/// match StartTimerIntent: the deck only changes when the server
/// accepted the rating.
struct ReviewNoteIntent: AppIntent {
    static var title: LocalizedStringResource = "Review Note"
    static var description = IntentDescription("Rate a Commonplace review note.")
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Note ID") var noteId: String
    @Parameter(title: "Rating") var rating: String

    init() {}
    init(noteId: String, rating: String) {
        self.noteId = noteId
        self.rating = rating
    }

    func perform() async throws -> some IntentResult {
        guard let snap = TimerWidgetSnapshot.load(),
              let jwt = WidgetSharing.sessionKeychain.load(),
              let base = snap.apiBaseURL else {
            return .result()
        }
        var req = URLRequest(url: base.appendingPathComponent("note/\(noteId)/review"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        req.setValue("jwt=\(jwt)", forHTTPHeaderField: "Cookie")
        req.httpBody = try JSONEncoder().encode(["rating": rating])
        guard let (_, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode),
              var notes = NotesWidgetSnapshot.load() else {
            return .result()
        }
        notes.removeReviewNote(id: noteId)
        notes.save()
        WidgetCenter.shared.reloadTimelines(ofKind: "NotesHomeWidget")
        return .result()
    }
}

struct NotesEntry: TimelineEntry {
    let date: Date
    let snapshot: NotesWidgetSnapshot?
    let featured: WidgetNote?
}

struct NotesProvider: TimelineProvider {
    func placeholder(in context: Context) -> NotesEntry {
        NotesEntry(date: Date(), snapshot: nil, featured: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (NotesEntry) -> Void) {
        let now = Date()
        let snapshot = NotesWidgetSnapshot.load()
        completion(NotesEntry(date: now, snapshot: snapshot, featured: featuredReviewNote(in: snapshot, at: now)))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NotesEntry>) -> Void) {
        let snapshot = NotesWidgetSnapshot.load()
        let now = Date()
        // One entry per hour so the featured card rotates through
        // today's deck; the app refreshes the snapshot itself.
        var entries: [NotesEntry] = []
        for offset in 0..<6 {
            let date = now.addingTimeInterval(Double(offset) * 3600)
            entries.append(NotesEntry(date: date, snapshot: snapshot, featured: featuredReviewNote(in: snapshot, at: date)))
        }
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(6 * 3600))))
    }
}

private func noteURL(_ note: WidgetNote) -> URL {
    URL(string: "commonplace://note/\(note.id)")!
}

struct NotesWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: NotesEntry

    private var reviewCount: Int { entry.snapshot?.reviewNotes.count ?? 0 }

    var body: some View {
        Group {
            if family == .accessoryRectangular {
                accessoryBody
            } else {
                homeBody
            }
        }
        .containerBackground(WidgetDS.widgetBackground, for: .widget)
    }

    private var accessoryBody: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(reviewCount > 0 ? "\(reviewCount) to review" : "Commonplace")
                .font(WidgetDS.ui(WidgetDS.FontSize.md, weight: .semibold))
                .monospacedDigit()
            Text(entry.featured?.title ?? entry.snapshot?.recentNotes.first?.title ?? "Open to load your notes")
                .font(WidgetDS.ui(WidgetDS.FontSize.xs))
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(URL(string: "commonplace://flip")!)
    }

    private var homeBody: some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(
                title: "Notes",
                trailing: reviewCount > 0 ? "\(reviewCount) to review" : nil)
            if let featured = entry.featured {
                featuredBlock(featured)
            } else if let recent = entry.snapshot?.recentNotes.first {
                noteBlock(recent, label: "LATEST")
            } else {
                Text("Open Commonplace to load your notes.")
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
                Spacer()
            }
            if family != .systemSmall, let snapshot = entry.snapshot, !snapshot.recentNotes.isEmpty {
                Divider().overlay(WidgetDS.hairline)
                ForEach(snapshot.recentNotes.prefix(family == .systemLarge ? 4 : 2), id: \.id) { note in
                    Link(destination: noteURL(note)) {
                        HStack(spacing: 6) {
                            Text(note.title)
                                .font(WidgetDS.ui(WidgetDS.FontSize.sm))
                                .foregroundStyle(WidgetDS.ink)
                                .lineLimit(1)
                            Spacer()
                            if let work = note.workName {
                                Text(work)
                                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).italic()
                                    .foregroundStyle(WidgetDS.muted).lineLimit(1)
                            }
                        }
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(4)
    }

    @ViewBuilder
    private func featuredBlock(_ note: WidgetNote) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            noteBlock(note, label: "TO REVIEW")
            if family != .systemSmall {
                HStack(spacing: 6) {
                    ForEach(["fast", "med", "slow"], id: \.self) { rating in
                        Button(intent: ReviewNoteIntent(noteId: note.id, rating: rating)) {
                            Text(rating == "fast" ? "Fast" : rating == "med" ? "Med" : "Slow")
                                .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .semibold))
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        .tint(WidgetDS.accent)
                        .controlSize(.small)
                    }
                }
            }
        }
        .widgetURL(noteURL(note))
    }

    private func noteBlock(_ note: WidgetNote, label: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .semibold))
                .tracking(0.5).foregroundStyle(WidgetDS.muted)
            // A note's title in a list is UI (sans); only its
            // body is reading text, and a 3-line excerpt at
            // detail size is metadata, not a reading surface.
            Text(note.title)
                .font(WidgetDS.ui(WidgetDS.FontSize.lg, weight: .semibold))
                .foregroundStyle(WidgetDS.ink)
                .lineLimit(2)
            if !note.excerpt.isEmpty {
                Text(note.excerpt)
                    .font(WidgetDS.ui(WidgetDS.FontSize.sm))
                    .foregroundStyle(WidgetDS.muted)
                    .lineLimit(family == .systemLarge ? 5 : 3)
            }
            if let work = note.workName {
                Text(work)
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).italic()
                    .foregroundStyle(WidgetDS.muted).lineLimit(1)
            }
        }
    }
}

struct NotesHomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NotesHomeWidget", provider: NotesProvider()) { entry in
            NotesWidgetView(entry: entry)
        }
        .configurationDisplayName("Notes & Review")
        .description("A note to revisit, plus your latest notes.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

// MARK: - Recent notes widget

struct RecentNotesWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: NotesEntry

    private var rowLimit: Int {
        switch family {
        case .systemLarge: return 6
        case .systemMedium: return 4
        default: return 2
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            WidgetHeader(title: "Recent notes")
            if let notes = entry.snapshot?.recentNotes, !notes.isEmpty {
                ForEach(notes.prefix(rowLimit), id: \.id) { note in
                    Link(destination: noteURL(note)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(note.title)
                                .font(WidgetDS.ui(WidgetDS.FontSize.sm, weight: .semibold))
                                .foregroundStyle(WidgetDS.ink)
                                .lineLimit(1)
                            if family != .systemSmall, !note.excerpt.isEmpty {
                                Text(note.excerpt)
                                    .font(WidgetDS.ui(WidgetDS.FontSize.xs))
                                    .foregroundStyle(WidgetDS.muted)
                                    .lineLimit(1)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            } else {
                Text("Open Commonplace to load your recent notes.")
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(4)
        .containerBackground(WidgetDS.widgetBackground, for: .widget)
        .widgetURL(URL(string: "commonplace://notes"))
    }
}

struct RecentNotesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RecentNotesWidget", provider: NotesProvider()) { entry in
            RecentNotesWidgetView(entry: entry)
        }
        .configurationDisplayName("Recent Notes")
        .description("Your latest notes, one tap away.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

// MARK: - Show Pile widget

struct PileWidgetEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Pile"
    static var defaultQuery = PileWidgetEntityQuery()

    var id: String
    var name: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }
}

struct PileWidgetEntityQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [PileWidgetEntity] {
        await load().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [PileWidgetEntity] {
        await load()
    }

    func defaultResult() async -> PileWidgetEntity? {
        await load().first
    }

    /// Selection is status piles only (the reader's shelves), by
    /// raw pile name. The app keeps the snapshot fresh, but if it
    /// has no status piles yet (fresh install, or a build that
    /// predates the snapshot), fetch them by prefix directly so
    /// the picker is not stranded empty.
    private func load() async -> [PileWidgetEntity] {
        let cached = PilesWidgetSnapshot.load()?.statusPiles ?? []
        if !cached.isEmpty {
            return cached.map { PileWidgetEntity(id: $0.id, name: $0.name) }
        }
        guard let fetched = await fetchStatusPiles() else { return [] }
        return fetched.map { PileWidgetEntity(id: $0.id, name: $0.name) }
    }

    private func fetchStatusPiles() async -> [WidgetPile]? {
        guard let snap = TimerWidgetSnapshot.load(),
              let jwt = WidgetSharing.sessionKeychain.load(),
              let base = snap.apiBaseURL else { return nil }
        var req = URLRequest(url: base.appendingPathComponent("pile/autocomplete"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        req.setValue("jwt=\(jwt)", forHTTPHeaderField: "Cookie")
        req.httpBody = try? JSONEncoder().encode(["string": "status"])
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode),
              let decoded = try? JSONDecoder().decode(PileNamesEnvelope.self, from: data)
        else { return nil }

        let cachedWorks = Dictionary(
            uniqueKeysWithValues: (PilesWidgetSnapshot.load()?.piles ?? [])
                .map { ($0.id, $0.works) }
        )
        let piles = decoded.data.compactMap { pile -> WidgetPile? in
            guard let id = pile._id, let name = pile.name else { return nil }
            let widgetPile = WidgetPile(id: id, name: name, works: cachedWorks[id] ?? [])
            return widgetPile.isStatusPile ? widgetPile : nil
        }
        if !piles.isEmpty {
            PilesWidgetSnapshot(updatedAt: Date(), piles: piles).save()
        }
        return piles
    }

    private struct PileNamesEnvelope: Decodable {
        struct PileDTO: Decodable {
            var _id: String?
            var name: String?
        }
        var data: [PileDTO]
    }
}

struct ShowPileConfigurationIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Choose Pile"
    static var description = IntentDescription("Show the works in one pile.")

    @Parameter(title: "Pile") var pile: PileWidgetEntity?
}

struct PileEntry: TimelineEntry {
    let date: Date
    let pile: WidgetPile?
}

struct PileProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> PileEntry {
        PileEntry(date: Date(), pile: nil)
    }

    func snapshot(for configuration: ShowPileConfigurationIntent, in context: Context) async -> PileEntry {
        await entry(for: configuration, allowFetch: false)
    }

    func timeline(for configuration: ShowPileConfigurationIntent, in context: Context) async -> Timeline<PileEntry> {
        let current = await entry(for: configuration, allowFetch: true)
        return Timeline(entries: [current], policy: .after(Date().addingTimeInterval(3600)))
    }

    private func entry(for configuration: ShowPileConfigurationIntent, allowFetch: Bool) async -> PileEntry {
        var snapshot = PilesWidgetSnapshot.load()
        var pile = snapshot?.statusPile(id: configuration.pile?.id)
        if allowFetch, let selected = pile,
           let works = await fetchWorks(pileId: selected.id) {
            snapshot?.setWorks(works, forPile: selected.id)
            if let snapshot { snapshot.save() }
            pile = snapshot?.statusPile(id: selected.id)
        }
        return PileEntry(date: Date(), pile: pile)
    }

    private func fetchWorks(pileId: String) async -> [WidgetPileWork]? {
        guard let snap = TimerWidgetSnapshot.load(),
              let jwt = WidgetSharing.sessionKeychain.load(),
              let base = snap.apiBaseURL else { return nil }
        var req = URLRequest(url: base.appendingPathComponent("pile/\(pileId)/works"))
        req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        req.setValue("jwt=\(jwt)", forHTTPHeaderField: "Cookie")
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode),
              let decoded = try? JSONDecoder().decode(PileWorksEnvelope.self, from: data)
        else { return nil }
        return decoded.data.compactMap { work in
            guard let id = work._id, let name = work.name else { return nil }
            return WidgetPileWork(
                id: id,
                name: name,
                authorLine: widgetAuthorLine((work.authors ?? []).map(\.name))
            )
        }
    }

    private struct PileWorksEnvelope: Decodable {
        struct AuthorDTO: Decodable {
            var name: String?
        }
        struct WorkDTO: Decodable {
            var _id: String?
            var name: String?
            var authors: [AuthorDTO]?
        }
        var data: [WorkDTO]
    }
}

struct ShowPileWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: PileEntry

    private var rowLimit: Int {
        switch family {
        case .systemLarge: return 7
        case .systemMedium: return 3
        default: return 3
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(
                title: entry.pile?.name ?? "Pile",
                trailing: entry.pile.map { "\($0.works.count)" }
            )
            if let pile = entry.pile {
                if pile.works.isEmpty {
                    Text("No works in this pile yet.")
                        .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
                } else {
                    VStack(alignment: .leading, spacing: 7) {
                        ForEach(pile.works.prefix(rowLimit), id: \.id) { work in
                            Link(destination: URL(string: "commonplace://work/\(work.id)")!) {
                                VStack(alignment: .leading, spacing: 1) {
                                    // Work names stay italic
                                    // (publication-name rule) but in
                                    // the UI sans, not serif.
                                    Text(work.name)
                                        .font(WidgetDS.ui(WidgetDS.FontSize.md))
                                        .italic()
                                        .foregroundStyle(WidgetDS.ink)
                                        .lineLimit(1)
                                    if let author = work.authorLine, !author.isEmpty {
                                        Text(author)
                                            .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .medium))
                                            .foregroundStyle(WidgetDS.muted)
                                            .lineLimit(1)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                        }
                    }
                    if pile.works.count > rowLimit {
                        Text("+ \(pile.works.count - rowLimit) more")
                            .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .medium))
                            .foregroundStyle(WidgetDS.muted)
                    }
                }
            } else {
                Text("No status pile found. Name one “status: …”, open Commonplace to refresh, then edit this widget to choose it.")
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(4)
        .containerBackground(WidgetDS.widgetBackground, for: .widget)
        .widgetURL(URL(string: entry.pile.map { "commonplace://pile/\($0.id)" } ?? "commonplace://piles"))
    }
}

struct ShowPileWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "ShowPileWidget", intent: ShowPileConfigurationIntent.self, provider: PileProvider()) { entry in
            ShowPileWidgetView(entry: entry)
        }
        .configurationDisplayName("Show Pile")
        .description("The works in a pile you choose.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

// MARK: - Live Activity

struct TimerLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimerActivityAttributes.self) { context in
            // Two rows, taller than the old single row: kind and
            // elapsed time on top, the label full-width below at a
            // smaller size over two reserved lines, so long titles
            // stop truncating and the height never changes. The
            // elapsed time sits in a fixed-width, trailing-aligned
            // frame: its right edge is anchored and extra digits
            // (9:59 -> 1:00:00) grow leftward instead of shoving
            // the layout around every minute.
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("C")
                        .font(WidgetDS.ui(WidgetDS.FontSize.xl, weight: .semibold))
                        .foregroundStyle(WidgetDS.ink)
                    Text(context.state.kind == "reading" ? "READING" : "WRITING")
                        .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .semibold))
                        .tracking(0.5).foregroundStyle(WidgetDS.muted)
                    Spacer(minLength: 12)
                    Text(context.attributes.startedAt, style: .timer)
                        .font(WidgetDS.ui(WidgetDS.FontSize.xxl, weight: .semibold)).monospacedDigit()
                        .foregroundStyle(WidgetDS.ink)
                        .lineLimit(1)
                        .frame(width: 104, alignment: .trailing)
                }
                Text(context.state.label)
                    .font(WidgetDS.ui(WidgetDS.FontSize.lg, weight: .semibold))
                    .foregroundStyle(WidgetDS.ink)
                    .lineLimit(2, reservesSpace: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text("Started \(context.attributes.startedAt.formatted(date: .omitted, time: .shortened)) by \(clientAppLabel(context.state.startedBy))")
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
                    .lineLimit(1)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .activityBackgroundTint(WidgetDS.widgetBackground)
            .activitySystemActionForegroundColor(WidgetDS.ink)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("C").font(WidgetDS.ui(WidgetDS.FontSize.lg, weight: .semibold))
                        Text(context.state.label)
                            .font(WidgetDS.ui(WidgetDS.FontSize.sm, weight: .semibold))
                            .lineLimit(2)
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.attributes.startedAt, style: .timer)
                        .font(WidgetDS.ui(WidgetDS.FontSize.xl, weight: .semibold)).monospacedDigit()
                        .lineLimit(1)
                        .frame(width: 84, alignment: .trailing)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text("\(context.state.kind == "reading" ? "Reading" : "Writing") · started \(context.attributes.startedAt.formatted(date: .omitted, time: .shortened)) by \(clientAppLabel(context.state.startedBy))")
                        .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
                        .lineLimit(1)
                }
            } compactLeading: {
                Text("C").font(WidgetDS.ui(WidgetDS.FontSize.sm, weight: .semibold))
            } compactTrailing: {
                Text(context.attributes.startedAt, style: .timer)
                    .font(WidgetDS.ui(WidgetDS.FontSize.sm, weight: .semibold)).monospacedDigit()
                    .lineLimit(1)
                    .frame(width: 52, alignment: .trailing)
            } minimal: {
                Text("C").font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .semibold))
            }
        }
    }
}
