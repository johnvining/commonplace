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
    /// A pile id scopes the timeline to that pile (#464; web
    /// `/timeline?pile=<id>` from the pile page).
    var pileId: String? = nil
    @State private var data: TimelineData?
    @State private var error: String?
    @State private var loading = true
    @State private var showFullRange = false

    private var currentYear: Int { Calendar.current.component(.year, from: Date()) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DS.Space.xl) {
                if loading {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 180)
                } else if let error {
                    Text(error).font(DS.ui(13)).foregroundStyle(DS.danger)
                } else if let data, let range = data.range, !isEmpty(data) {
                    content(data: data, fullRange: range)
                } else if let subset = data?.subset {
                    // Web pile-scoped empty state.
                    VStack(alignment: .leading, spacing: DS.Space.md) {
                        Text("Nothing dated in the pile “\(subset.name)” yet.")
                            .font(DS.ui(DS.FontSize.md))
                            .foregroundStyle(DS.muted)
                        Button("Show everything") { router.navigate(to: .timeline()) }
                            .buttonStyle(.plain)
                            .font(DS.ui(DS.FontSize.md))
                            .foregroundStyle(DS.accent)
                            .dsHandCursor()
                    }
                    .frame(maxWidth: 560, alignment: .leading)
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
        .task(id: pileId) { await load() }
        // Silent 45s poll (#543/#544): signature-gated publish,
        // failures keep the stale chart. No editing happens on
        // this surface, so the gate is cadence-only.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
    }

    private func isEmpty(_ data: TimelineData) -> Bool {
        data.authors.isEmpty && data.ideas.isEmpty && data.piles.isEmpty
            && data.works.isEmpty && data.noteYears.isEmpty
    }

    @ViewBuilder
    private func content(data: TimelineData, fullRange: TimelineRange) -> some View {
        // Web: default 1000 BC–present; a subset's axis fits the
        // subset, so no toggle there. Open spans end present-side.
        let subset = data.subset
        let range = timelineVisibleRange(full: fullRange,
                                         showFull: showFullRange || subset != nil,
                                         currentYear: currentYear)
        let openEnd = min(range.max, currentYear)
        let canToggle = subset == nil
            && (fullRange.min < timelineDefaultRangeMin || fullRange.max > currentYear)
        let hidden = showFullRange ? 0
            : (data.authors + data.ideas + data.piles)
                .filter { !timelineSpanVisible(start: $0.start, end: $0.end, range: range) }.count
                + data.works.filter { !timelinePointVisible(year: $0.year, range: range) }.count
        let visibleWorks = data.works.filter { timelinePointVisible(year: $0.year, range: range) }
        let visibleNoteYears = data.noteYears.filter { timelinePointVisible(year: $0.year, range: range) }

        Text("\(formatYear(range.min)) – \(formatYear(range.max))")
            .font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.muted)

        if let subset {
            subsetLine(data: data, subset: subset)
        }

        if canToggle {
            HStack(spacing: 8) {
                DSButton(title: showFullRange
                         ? "Show \(formatYear(timelineDefaultRangeMin))–present"
                         : "Show full range") {
                    showFullRange.toggle()
                }
                if hidden > 0 {
                    Text("\(hidden) row\(hidden == 1 ? "" : "s") outside this range.")
                        .font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                }
            }
        }

        spanSection(title: "Authors", rows: data.authors, range: range, openEnd: openEnd) { .author(id: $0) }
        spanSection(title: "Ideas", rows: data.ideas, range: range, openEnd: openEnd) { .idea(id: $0) }
        spanSection(title: "Piles", rows: data.piles, range: range, openEnd: openEnd) { .pile(id: $0) }

        if !visibleWorks.isEmpty {
            section("Works") {
                Chart(visibleWorks) { work in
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
                .frame(height: CGFloat(max(60, visibleWorks.count * 22)))
                linkList(visibleWorks.map { (id: $0.id, label: "\($0.name) (\($0.estimated == true ? "AI-filled " : "")\(formatYear($0.year)))") }) {
                    .work(id: $0)
                }
            }
        }

        if !visibleNoteYears.isEmpty {
            section("Notes by year") {
                Chart(visibleNoteYears, id: \.year) { entry in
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

    /// Web subset header: the pile, a way back to everything,
    /// and the undated-works count for the pile.
    private func subsetLine(data: TimelineData, subset: TimelineSubset) -> some View {
        HStack(spacing: 6) {
            Text("Pile:")
                .font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.muted)
            Button(subset.name) { router.navigate(to: .pile(id: subset.id)) }
                .buttonStyle(.plain)
                .font(DS.ui(DS.FontSize.md))
                .foregroundStyle(DS.accent)
                .dsHandCursor()
            Text("·").foregroundStyle(DS.muted)
            Button("Show everything") { router.navigate(to: .timeline()) }
                .buttonStyle(.plain)
                .font(DS.ui(DS.FontSize.md))
                .foregroundStyle(DS.accent)
                .dsHandCursor()
            if let undated = data.undatedWorks, undated > 0 {
                Text("· \(undated) work\(undated == 1 ? "" : "s") in this pile \(undated == 1 ? "has" : "have") no year.")
                    .font(DS.ui(DS.FontSize.md)).foregroundStyle(DS.muted)
            }
        }
    }

    @ViewBuilder
    private func spanSection(
        title: String,
        rows: [TimelineSpan],
        range: TimelineRange,
        openEnd: Int,
        route: @escaping (String) -> Route
    ) -> some View {
        let visible = rows.filter { timelineSpanVisible(start: $0.start, end: $0.end, range: range) }
        if !visible.isEmpty {
            section(title) {
                Chart(visible) { row in
                    BarMark(
                        xStart: .value("Start", row.start),
                        xEnd: .value("End", row.end ?? openEnd),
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
                .frame(height: CGFloat(max(60, visible.count * 24)))
                linkList(visible.map {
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
            data = try await state.client.timeline(pileId: pileId)
            error = nil
        } catch {
            self.error = "Could not load the timeline."
        }
        loading = false
    }

    /// One silent cycle: publish only on signature change
    /// (TimelineData is Codable, not Equatable); a failure
    /// keeps the stale chart and paints no error.
    private func silentLoad() async {
        guard let current = data,
              let fresh = try? await state.client.timeline(pileId: pileId)
        else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            data = fresh
        }
    }
}
