import SwiftUI
import Charts
import CommonplaceKit

/// Native timeline (web site/Timeline.tsx) drawn with Swift
/// Charts: lifespans and periods as bars, works as points, note
/// density by year. AI-filled years are drawn faded/hollow and
/// labeled as estimates, matching the website.
struct LibraryTimelineView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var data: TimelineData?
    @State private var error: String?
    @State private var loading = true

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DS.Space.xl) {
                if loading {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 180)
                } else if let error {
                    Text(error).font(DS.ui(13)).foregroundStyle(DS.danger)
                } else if let data, let range = data.range {
                    content(data: data, range: range)
                } else {
                    Text("Nothing is dated yet. Add years to authors, ideas, piles, works, or notes — or run “Fill in missing author, idea, and work years (AI)” from Maintenance — and they will appear here.")
                        .font(DS.ui(DS.FontSize.md))
                        .foregroundStyle(DS.muted)
                        .frame(maxWidth: 560, alignment: .leading)
                }
            }
            .padding(DS.Space.contentMargin)
            .frame(maxWidth: DS.maxContentWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .background(DS.background)
        .navigationTitle("Timeline")
        .refreshable { await load() }
        .task { await load() }
    }

    @ViewBuilder
    private func content(data: TimelineData, range: TimelineRange) -> some View {
        Text("\(formatYear(range.min)) – \(formatYear(range.max))")
            .font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.muted)

        spanSection(title: "Authors", rows: data.authors, range: range) { .author(id: $0) }
        spanSection(title: "Ideas", rows: data.ideas, range: range) { .idea(id: $0) }
        spanSection(title: "Piles", rows: data.piles, range: range) { .pile(id: $0) }

        if !data.works.isEmpty {
            section("Works") {
                Chart(data.works) { work in
                    PointMark(
                        x: .value("Year", work.year),
                        y: .value("Work", work.name)
                    )
                    .symbolSize(work.estimated == true ? 50 : 70)
                    .foregroundStyle(DS.accent.opacity(work.estimated == true ? 0.45 : 0.9))
                    .annotation(position: .trailing, alignment: .leading) {
                        Text(formatYear(work.year))
                            .font(DS.ui(DS.FontSize.xs)).foregroundStyle(DS.muted)
                    }
                }
                .chartXScale(domain: range.min...range.max)
                .chartXAxis { axis }
                .chartYAxis {
                    AxisMarks { value in
                        AxisValueLabel {
                            if let name = value.as(String.self) {
                                Text(name).font(DS.ui(DS.FontSize.xs)).lineLimit(1)
                            }
                        }
                    }
                }
                .frame(height: CGFloat(max(60, data.works.count * 22)))
                linkList(data.works.map { (id: $0.id, label: "\($0.name) (\($0.estimated == true ? "AI-filled " : "")\(formatYear($0.year)))") }) {
                    .work(id: $0)
                }
            }
        }

        if !data.noteYears.isEmpty {
            section("Notes by year") {
                Chart(data.noteYears, id: \.year) { entry in
                    BarMark(
                        x: .value("Year", entry.year),
                        y: .value("Notes", entry.count)
                    )
                    .foregroundStyle(DS.accent.opacity(0.65))
                }
                .chartXScale(domain: range.min...range.max)
                .chartXAxis { axis }
                .frame(height: 120)
                if data.derivedNoteCount > 0 || hasEstimates(data) {
                    Text(footnote(data))
                        .font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                }
            }
        }
    }

    private var axis: some AxisContent {
        AxisMarks(values: .automatic(desiredCount: 8)) { value in
            AxisGridLine().foregroundStyle(DS.hairline)
            AxisTick().foregroundStyle(DS.faint)
            AxisValueLabel {
                if let year = value.as(Int.self) {
                    Text(formatYear(year)).font(DS.ui(DS.FontSize.xs)).foregroundStyle(DS.faint)
                }
            }
        }
    }

    @ViewBuilder
    private func section<Content: View>(_ title: String, @ViewBuilder inner: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            Text(title)
                .font(DS.ui(DS.FontSize.md, weight: .semibold))
                .foregroundStyle(DS.ink)
            inner()
        }
    }

    @ViewBuilder
    private func spanSection(
        title: String,
        rows: [TimelineSpan],
        range: TimelineRange,
        route: @escaping (String) -> Route
    ) -> some View {
        if !rows.isEmpty {
            section(title) {
                Chart(rows) { row in
                    BarMark(
                        xStart: .value("Start", row.start),
                        xEnd: .value("End", row.end ?? range.max),
                        y: .value(title, row.name)
                    )
                    .cornerRadius(4)
                    .foregroundStyle(DS.accent.opacity(
                        row.estimated == true ? 0.35 : row.end == nil ? 0.4 : 0.75))
                }
                .chartXScale(domain: range.min...range.max)
                .chartXAxis { axis }
                .chartYAxis {
                    AxisMarks { value in
                        AxisValueLabel {
                            if let name = value.as(String.self) {
                                Text(name).font(DS.ui(DS.FontSize.xs)).lineLimit(1)
                            }
                        }
                    }
                }
                .frame(height: CGFloat(max(60, rows.count * 24)))
                linkList(rows.map {
                    (id: $0.id, label: "\($0.name) · \(formatYear($0.start))\($0.end != nil ? "–\(formatYear($0.end!))" : "–")\($0.estimated == true ? " · AI-filled" : "")")
                }, route: route)
            }
        }
    }

    private func linkList(
        _ rows: [(id: String, label: String)],
        route: @escaping (String) -> Route
    ) -> some View {
        LazyVStack(alignment: .leading, spacing: 2) {
            ForEach(rows, id: \.id) { row in
                Button { router.navigate(to: route(row.id)) } label: {
                    Text(row.label)
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.accent)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .dsHandCursor()
            }
        }
    }

    private func hasEstimates(_ data: TimelineData) -> Bool {
        data.authors.contains { $0.estimated == true }
            || data.ideas.contains { $0.estimated == true }
            || data.works.contains { $0.estimated == true }
    }

    private func footnote(_ data: TimelineData) -> String {
        var parts: [String] = []
        if data.derivedNoteCount > 0 {
            parts.append("\(data.derivedNoteCount) note\(data.derivedNoteCount == 1 ? "" : "s") dated by their work's year (the notes themselves have no year set).")
        }
        if hasEstimates(data) {
            parts.append("Faded bars and small points are AI-filled years.")
        }
        return parts.joined(separator: " ")
    }

    private func load() async {
        loading = data == nil
        do {
            data = try await state.client.timeline()
            error = nil
        } catch {
            self.error = "Could not load the timeline."
        }
        loading = false
    }
}
