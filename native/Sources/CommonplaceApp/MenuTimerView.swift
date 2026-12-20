import SwiftUI
import CommonplaceKit

#if os(macOS)
/// Menu bar timer: running timer (elapsed + kind) plus today's total,
/// or just today's total when idle. The popover can stop & log it.
struct MenuTimerLabel: View {
    @EnvironmentObject var state: AppState
    @State private var now = Date()

    // No TimelineView here: inside a MenuBarExtra label it re-invalidates
    // the host's status button in a tight loop at launch (app hangs at
    // 100% CPU resolving the symbol image). A 1s timer publisher ticks
    // the elapsed text without that feedback cycle.
    private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    private var todayText: String {
        state.todayTotalMinutes > 0 ? formatMinutes(state.todayTotalMinutes) : ""
    }

    var body: some View {
        // The app icon's C as a template image (MenuBarIcon asset),
        // then subject + elapsed. A Label maps straight onto the
        // status item's image + title, so the icon tints and
        // inverts with the bar like a system icon; arbitrary
        // multi-view stacks can collapse there.
        // System symbol + non-empty title: a custom asset with empty
        // text can collapse to a zero-width status item that never
        // registers in the menu bar / System Settings list.
        Label(timerText.isEmpty ? "Timer" : timerText, systemImage: "timer")
            .tabularDigits()
        .task {
            await state.refreshTodayTotal()
            // Keep polling alive with the menu bar even when the
            // main window is closed (its task would cancel).
            state.startTimerPolling()
        }
        .onReceive(ticker) { tick in
            if state.timerStartedAt != nil { now = tick }
        }
    }

    private var timerText: String {
        if let at = state.timerStartedAt {
            let elapsed = formatElapsed(now.timeIntervalSince(at) * 1000)
            return shortSubject.isEmpty ? elapsed : "\(shortSubject) \(elapsed)"
        }
        return todayText
    }

    private var shortSubject: String {
        // No pile-name prefix in the bar ("Piece: X" → "X"): the
        // prefix costs characters the 18-char cap needs for the
        // value, and the popover still shows the full label.
        let label = state.timerSubjectKey.map {
            menuBarSubjectLabel(timeSubjectLabel(key: $0, pinLabel: state.timerSubjectLabel))
        } ?? ""
        return label.count > 18 ? String(label.prefix(17)) + "…" : label
    }
}

struct MenuTimerView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var now = Date()
    @State private var subjects: [RecentSubject] = []
    @State private var filter = ""

    private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let at = state.timerStartedAt {
                Text(formatElapsed(now.timeIntervalSince(at) * 1000))
                    .font(DS.ui(DS.FontSize.xxl, weight: .semibold))
                    .tabularDigits()
                    .onReceive(ticker) { now = $0 }
                KindSubjectLine(kind: state.timerKind, subject: subjectName)
                Text("Started \(at.formatted(date: .omitted, time: .shortened)) by \(clientAppLabel(state.timerStartedBy))")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                if state.todayTotalMinutes > 0 {
                    HStack(spacing: 6) {
                        Text("TODAY")
                            .font(DS.ui(10, weight: .semibold)).tracking(0.8)
                            .foregroundStyle(DS.muted)
                        Text(formatMinutes(state.todayTotalMinutes))
                            .font(DS.ui(13, weight: .semibold)).tabularDigits()
                    }
                }
                Button("Stop & log") {
                    Task { await state.stopAndLogTimer() }
                }
                Button("Open Time to modify…") {
                    router.navigate(to: .time(subject: nil))
                    NSApp.activate(ignoringOtherApps: true)
                }
                Button("Discard timer", role: .destructive) {
                    state.clearTimer()
                }
            } else {
                Text("No timer running.").font(DS.ui(13)).foregroundStyle(DS.muted)
                if state.todayTotalMinutes > 0 {
                    HStack(spacing: 6) {
                        Text("TODAY")
                            .font(DS.ui(10, weight: .semibold)).tracking(0.8)
                            .foregroundStyle(DS.muted)
                        Text(formatMinutes(state.todayTotalMinutes))
                            .font(DS.ui(13, weight: .semibold)).tabularDigits()
                    }
                }
                Button("Open Time…") {
                    router.navigate(to: .time(subject: nil))
                    NSApp.activate(ignoringOtherApps: true)
                }
            }

            // Start a recent timer, Tyme-style: tap ▶ on a recent or
            // starred subject and it starts (switching logs the current
            // one first).
            Divider()
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").font(DS.ui(11)).foregroundStyle(DS.faint)
                TextField("Start a recent timer", text: $filter)
                    .textFieldStyle(.plain)
                    .font(DS.ui(12))
            }
            recentGroup("Starred", rows: starredRows)
            recentGroup("Reading", rows: kindRows("reading"))
            recentGroup("Writing", rows: kindRows("writing"))
            recentGroup("Recent", rows: otherRows)
        }
        .padding(12)
        .frame(width: 260)
        .task { await loadRecents() }
        .task(id: state.timerSubjectKey) { await resolveSubject() }
    }

    private func loadRecents() async {
        subjects = (try? await state.client.recentSubjects(limit: 20)) ?? []
        state.publishWidgetSnapshot(recents: subjects.map {
            WidgetRecent(key: $0.key, label: timeSubjectLabel($0), kind: $0.kind ?? "writing")
        })
    }

    private var starredRows: [RecentSubject] {
        state.pins.filter { $0.type == "time" }.compactMap { pin in
            subjects.first { $0.key == pin.id }
                ?? RecentSubject(key: pin.id, title: pin.label, pile: nil, work: nil,
                                 kind: nil, minutes: nil, lastDate: nil)
        }
        .filter(matchesFilter)
    }

    private func kindRows(_ kind: String) -> [RecentSubject] {
        subjects.filter { $0.kind == kind && !isStarred($0) }.filter(matchesFilter)
    }

    private var otherRows: [RecentSubject] {
        subjects.filter { $0.kind != "reading" && $0.kind != "writing" && !isStarred($0) }
            .filter(matchesFilter)
    }

    private func isStarred(_ s: RecentSubject) -> Bool {
        state.pins.contains { $0.type == "time" && $0.id == s.key }
    }

    private func matchesFilter(_ s: RecentSubject) -> Bool {
        let q = filter.trimmingCharacters(in: .whitespaces).lowercased()
        return q.isEmpty || timeSubjectLabel(s).lowercased().contains(q)
    }

    @ViewBuilder
    private func recentGroup(_ title: String, rows: [RecentSubject]) -> some View {
        if !rows.isEmpty {
            DSLabel(text: title)
            ForEach(rows.prefix(6), id: \.key) { s in
                Button {
                    startRecent(s)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "play.circle.fill")
                            .font(DS.ui(15))
                            .foregroundStyle(DS.accent)
                        Text(timeSubjectLabel(s))
                            .font(DS.reading(DS.FontSize.md))
                            .foregroundStyle(DS.ink)
                            .lineLimit(1)
                        Spacer()
                    }
                }
                .buttonStyle(.plain)
                .dsHandCursor()
                .help(state.timerIsRunning ? "Log current timer and start this one" : "Start timer")
            }
        }
    }

    private func startRecent(_ s: RecentSubject) {
        let kind = s.kind ?? state.timerKind
        if state.timerIsRunning {
            // Switching subjects logs the running timer first.
            Task {
                await state.stopAndLogTimer()
                state.startTimer(key: s.key, kind: kind, label: timeSubjectLabel(s),
                                 trigger: "switch-subject")
            }
        } else {
            state.startTimer(key: s.key, kind: kind, label: timeSubjectLabel(s),
                             trigger: "menu-recents")
        }
    }

    @State private var resolvedSubject = ""

    /// Labels via the one Kit subject service (U12): recents, then
    /// the kept label, then the slug — never the raw key.
    private var subjectName: String {
        guard let key = state.timerSubjectKey else { return "" }
        if !resolvedSubject.isEmpty { return resolvedSubject }
        return timeSubjectLabel(key: key, recents: subjects, pinLabel: state.timerSubjectLabel)
    }

    private func resolveSubject() async {
        guard let key = state.timerSubjectKey else { return }
        let label = timeSubjectLabel(key: key, recents: subjects, pinLabel: state.timerSubjectLabel)
        guard label == "Pile" || label == "Work" else { return }
        if case .pile(let id) = TimeSubjectKey.parse(key),
           let pile = try? await state.client.pile(id: id), let name = pile.name {
            resolvedSubject = name
        } else if case .work(let id) = TimeSubjectKey.parse(key),
                  let work = try? await state.client.work(id: id), let name = work.name {
            resolvedSubject = name
        }
    }
}
#endif
