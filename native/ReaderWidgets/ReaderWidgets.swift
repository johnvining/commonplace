import CommonplaceKit
import SwiftUI
import WidgetKit

/// Next to read: the head of the unread queue, in the shared
/// widget style (13 semibold header, sans rows, one quiet
/// detail line). Timeline refresh fetches the queue from
/// the server with the app's session, like Show Pile fetches
/// works; the app-written snapshot is the first paint and the
/// offline fallback. Tapping a row opens that article in the
/// Read Later app (commonplacereader://article/<id>).
@main
struct ReaderWidgetsBundle: WidgetBundle {
    var body: some Widget {
        ReaderQueueWidget()
    }
}

struct ReaderQueueEntry: TimelineEntry {
    let date: Date
    let items: [ReaderQueueItem]
    let total: Int
    let loaded: Bool
}

struct ReaderQueueProvider: TimelineProvider {
    func placeholder(in context: Context) -> ReaderQueueEntry {
        ReaderQueueEntry(date: Date(), items: [], total: 0, loaded: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (ReaderQueueEntry) -> Void) {
        completion(snapshotEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ReaderQueueEntry>) -> Void) {
        Task {
            let entry = await refreshedEntry()
            completion(Timeline(
                entries: [entry],
                policy: .after(Date().addingTimeInterval(3600))))
        }
    }

    private func snapshotEntry() -> ReaderQueueEntry {
        let snapshot = ReaderShareSnapshot.load()
        let items = snapshot?.queueItems ?? []
        return ReaderQueueEntry(
            date: Date(), items: items,
            total: snapshot?.queueCount ?? items.count,
            loaded: snapshot != nil)
    }

    private func refreshedEntry() async -> ReaderQueueEntry {
        guard let snapshot = ReaderShareSnapshot.load(),
              let jwt = ReaderSharing.sessionKeychain.load(), !jwt.isEmpty,
              let base = snapshot.apiBaseURL else {
            return snapshotEntry()
        }
        installCookie(jwt: jwt, base: base)
        guard let articles = try? await APIClient(baseURL: base).articles(state: "unread")
        else { return snapshotEntry() }
        let items: [ReaderQueueItem] = articles.prefix(8).compactMap { article in
            guard let id = article._id else { return nil }
            return ReaderQueueItem(
                id: id,
                title: article.title ?? article.url,
                detail: articleQueueMetaLine(article))
        }
        var updated = snapshot
        updated.queueItems = items
        updated.queueCount = articles.count
        updated.save()
        return ReaderQueueEntry(
            date: Date(), items: items, total: articles.count, loaded: true)
    }

    private func installCookie(jwt: String, base: URL) {
        guard let host = base.host else { return }
        var properties: [HTTPCookiePropertyKey: Any] = [
            .name: "jwt", .value: jwt, .domain: host, .path: "/",
        ]
        if base.scheme == "https" { properties[.secure] = "TRUE" }
        if let cookie = HTTPCookie(properties: properties) {
            HTTPCookieStorage.shared.setCookie(cookie)
        }
    }
}

struct ReaderQueueWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ReaderQueueEntry

    private var rowLimit: Int {
        switch family {
        case .systemExtraLarge: return 8
        case .systemLarge: return 6
        case .systemMedium: return 4
        default: return 3
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("Read later")
                    .font(WidgetDS.ui(WidgetDS.FontSize.md, weight: .semibold))
                    .foregroundStyle(WidgetDS.ink)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if entry.loaded {
                    Text("\(entry.total)")
                        .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .medium))
                        .foregroundStyle(WidgetDS.muted)
                        .monospacedDigit()
                }
            }
            if entry.items.isEmpty {
                Text(entry.loaded
                     ? "Nothing to read. Save a URL in Read Later."
                     : "Open Read Later to load your queue.")
                    .font(WidgetDS.ui(WidgetDS.FontSize.xs)).foregroundStyle(WidgetDS.muted)
            } else {
                VStack(alignment: .leading, spacing: 7) {
                    ForEach(entry.items.prefix(rowLimit)) { item in
                        Link(destination: URL(string: "commonplacereader://article/\(item.id)")!) {
                            VStack(alignment: .leading, spacing: 1) {
                                // Article titles in a list are UI
                                // (sans); serif is the article body.
                                Text(item.title)
                                    .font(WidgetDS.ui(WidgetDS.FontSize.md))
                                    .foregroundStyle(WidgetDS.ink)
                                    .lineLimit(1)
                                if let detail = item.detail, !detail.isEmpty {
                                    Text(detail)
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
                if entry.total > rowLimit {
                    Text("+ \(entry.total - rowLimit) more")
                        .font(WidgetDS.ui(WidgetDS.FontSize.xs, weight: .medium))
                        .foregroundStyle(WidgetDS.muted)
                }
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(4)
        .containerBackground(WidgetDS.widgetBackground, for: .widget)
        .widgetURL(URL(string: "commonplacereader://queue"))
    }
}

struct ReaderQueueWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ReaderQueueWidget", provider: ReaderQueueProvider()) { entry in
            ReaderQueueWidgetView(entry: entry)
        }
        .configurationDisplayName("Read Later")
        .description("The next articles in your queue.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge])
    }
}
