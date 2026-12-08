import SwiftUI
import WidgetKit
import AppIntents
import CommonplaceKit

@main
struct CommonplaceWidgets: WidgetBundle {
    var body: some Widget {
        TimerHomeWidget()
        NotesHomeWidget()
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
              let jwt = snap.jwt,
              let base = URL(string: snap.serverURL) else {
            return .result()
        }
        let started = Date()
        let iso = ISO8601DateFormatter().string(from: started)
        var req = URLRequest(url: base.appendingPathComponent("time/timer"))
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        req.setValue("jwt=\(jwt)", forHTTPHeaderField: "Cookie")
        req.httpBody = try JSONEncoder().encode(
            RunningTimerState(key: key, kind: kind, label: label, startedAt: iso))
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
        // While a timer runs, refresh each minute (elapsed is rendered
        // from the start date, so this is just belt and braces).
        let next = Calendar.current.date(byAdding: .minute, value: 1, to: Date())!
        completion(Timeline(entries: [entry], policy: .after(next)))
    }
}

struct TimerWidgetView: View {
    let entry: TimerEntry

    // iOS replaces widget content with a system "Please adopt
    // containerBackground API" placeholder unless every
    // home-screen widget declares its background (#436).
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Text("C").font(.custom("Georgia", size: 14).weight(.bold))
                Text("Commonplace").font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
            }
            if let snap = entry.snapshot, let startedISO = snap.runningStartedAt,
               let started = ISO8601DateFormatter().date(from: startedISO) {
                Text(snap.runningKind == "reading" ? "READING" : "WRITING")
                    .font(.system(size: 9, weight: .semibold)).tracking(0.7).foregroundStyle(.secondary)
                Text(snap.runningLabel ?? snap.runningKey ?? "")
                    .font(.system(.body, design: .serif).weight(.semibold))
                    .lineLimit(1)
                Text(started, style: .timer)
                    .font(.system(size: 20, weight: .semibold)).monospacedDigit()
            } else if let snap = entry.snapshot, !snap.recents.isEmpty {
                ForEach(snap.recents.prefix(4), id: \.key) { recent in
                    Button(intent: StartTimerIntent(key: recent.key, label: recent.label, kind: recent.kind)) {
                        HStack(spacing: 6) {
                            Image(systemName: "play.circle.fill").foregroundStyle(.tint)
                            Text(recent.label)
                                .font(.system(.footnote, design: .serif))
                                .lineLimit(1)
                            Spacer()
                        }
                    }
                    .buttonStyle(.plain)
                }
            } else {
                Text("Open Commonplace to load your recent timers.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(4)
        .containerBackground(for: .widget) { Color(.systemBackground) }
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
              let jwt = snap.jwt,
              let base = URL(string: snap.serverURL) else {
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
        .containerBackground(for: .widget) { Color(.systemBackground) }
    }

    private var accessoryBody: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(reviewCount > 0 ? "\(reviewCount) to review" : "Commonplace")
                .font(.headline)
            Text(entry.featured?.title ?? entry.snapshot?.recentNotes.first?.title ?? "Open to load your notes")
                .font(.caption)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(URL(string: "commonplace://flip")!)
    }

    private var homeBody: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Text("C").font(.custom("Georgia", size: 14).weight(.bold))
                Text("Commonplace").font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
                Spacer()
                if reviewCount > 0 {
                    Text("\(reviewCount) TO REVIEW")
                        .font(.system(size: 9, weight: .semibold)).tracking(0.7).foregroundStyle(.secondary)
                }
            }
            if let featured = entry.featured {
                featuredBlock(featured)
            } else if let recent = entry.snapshot?.recentNotes.first {
                noteBlock(recent, label: "LATEST")
            } else {
                Text("Open Commonplace to load your notes.")
                    .font(.footnote).foregroundStyle(.secondary)
                Spacer()
            }
            if family != .systemSmall, let snapshot = entry.snapshot, !snapshot.recentNotes.isEmpty {
                Divider()
                ForEach(snapshot.recentNotes.prefix(family == .systemLarge ? 4 : 2), id: \.id) { note in
                    Link(destination: noteURL(note)) {
                        HStack(spacing: 6) {
                            Text(note.title)
                                .font(.system(.footnote, design: .serif))
                                .lineLimit(1)
                            Spacer()
                            if let work = note.workName {
                                Text(work).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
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
                                .font(.caption.weight(.semibold))
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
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
                .font(.system(size: 9, weight: .semibold)).tracking(0.7).foregroundStyle(.secondary)
            Text(note.title)
                .font(.system(.body, design: .serif).weight(.semibold))
                .lineLimit(2)
            if !note.excerpt.isEmpty {
                Text(note.excerpt)
                    .font(.system(.footnote, design: .serif))
                    .foregroundStyle(.secondary)
                    .lineLimit(family == .systemLarge ? 5 : 3)
            }
            if let work = note.workName {
                Text(work).font(.caption2).italic().foregroundStyle(.secondary).lineLimit(1)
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

// MARK: - Live Activity

struct TimerLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimerActivityAttributes.self) { context in
            HStack(spacing: 10) {
                Text("C").font(.custom("Georgia", size: 20).weight(.bold))
                VStack(alignment: .leading, spacing: 1) {
                    Text(context.state.kind == "reading" ? "READING" : "WRITING")
                        .font(.system(size: 9, weight: .semibold)).tracking(0.7).foregroundStyle(.secondary)
                    Text(context.state.label)
                        .font(.system(.body, design: .serif).weight(.semibold))
                        .lineLimit(1)
                }
                Spacer()
                Text(context.attributes.startedAt, style: .timer)
                    .font(.system(size: 22, weight: .semibold)).monospacedDigit()
                    .frame(maxWidth: 90)
            }
            .padding(14)
            // DS tokens (DesignSystem.swift light values; the
            // widget target cannot import the app's DS).
            .activityBackgroundTint(Color(red: 0.984, green: 0.984, blue: 0.980))
            .activitySystemActionForegroundColor(Color(red: 0.106, green: 0.106, blue: 0.102))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("C").font(.custom("Georgia", size: 15).weight(.bold))
                        Text(context.state.label)
                            .font(.system(.footnote, design: .serif).weight(.semibold))
                            .lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.attributes.startedAt, style: .timer)
                        .font(.system(size: 18, weight: .semibold)).monospacedDigit()
                        .frame(maxWidth: 80)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.kind == "reading" ? "Reading" : "Writing")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } compactLeading: {
                Text("C").font(.custom("Georgia", size: 12).weight(.bold))
            } compactTrailing: {
                Text(context.attributes.startedAt, style: .timer)
                    .font(.system(size: 12, weight: .semibold)).monospacedDigit()
                    .frame(maxWidth: 60)
            } minimal: {
                Text("C").font(.custom("Georgia", size: 11).weight(.bold))
            }
        }
    }
}
