import SwiftUI
import CommonplaceKit

/// Timer-first time log (mirrors site/Time.tsx). The page is a
/// stack of `.time-card` surfaces (surface, r6, pad 14×16) — the
/// timer row wraps, which a List row cannot. Top: subject picker
/// (starred unfiltered, then recents, then pile/work search, then
/// the typed-name row; arrows + Enter/Tab pick, Enter alone uses
/// the typed name, Esc closes), Reading/Writing toggle, Start/Stop
/// + elapsed. Below: day nav + entries (toggling star, Start again,
/// Edit into the one shared form, Delete confirming by
/// minutes/kind/subject), KindTotals pills + split bar, subject
/// tables with links, by-day rows that jump to the day, and the
/// "Log manually" disclosure holding the shared entry editor
/// ("Log time" creating, Save+Cancel editing). Subject resolution,
/// labels and validation all go through the Kit service
/// (TimeFormatting); stopping goes through the one validated
/// AppState path.
struct TimeView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    var preselectSubject: String? = nil
    @State private var subjects: [RecentSubject] = []
    @State private var selection = ""
    @State private var selectionLabel = ""
    @State private var kind = "writing"
    @State private var day = localDayString()
    @State private var entries: [TimeEntry] = []
    @State private var auditEvents: [TimerAuditEntry] = []
    @State private var summary: TimeSummary?
    @State private var isLoading = true
    @State private var error: String?
    @State private var customTitles: [String: String] = [:]
    @State private var subjectQuery = ""
    @State private var pickingSubject = false
    @State private var subjectHighlight = 0
    @State private var serverSubjects: [RecentSubject] = []
    @State private var subjectSearchTask: Task<Void, Never>?
    @FocusState private var subjectFocused: Bool
    @State private var scope = "today"
    @State private var appliedPreselect: String?
    // The one shared entry editor (web: the same form logs manually
    // and edits; Edit fills it, opens the disclosure and scrolls).
    @State private var manualOpen = false
    @State private var editingId: String?
    @State private var formTitle = ""
    @State private var formPileId: String?
    @State private var formPileName = ""
    @State private var formWorkId: String?
    @State private var formWorkName = ""
    @State private var formKind = "writing"
    @State private var formMinutes = ""
    @State private var formDate = localDayString()
    @State private var scrollTarget: String?
    // Tab chain for the shared editor (U4 FormFocus): web DOM
    // order Title → Pile → Work → Minutes. Staged pile/work
    // chips unmount their typeaheads, so those stops drop out
    // until cleared. Kind (segmented) and Day (DatePicker) keep
    // native focus — not text stops, as in the note form.
    private enum FormField: Hashable { case title, pile, work, minutes }
    private static let formChain = FormFocusChain<FormField>(
        order: [.title, .pile, .work, .minutes])
    @FocusState private var focusedFormField: FormField?
    @State private var formPileFocusTick = 0
    @State private var formWorkFocusTick = 0
    @State private var formMinutesFocusTick = 0

    private var formAvailable: Set<FormField> {
        var available = Set(Self.formChain.order)
        if formPileId != nil { available.remove(.pile) }
        if formWorkId != nil { available.remove(.work) }
        return available
    }

    private func moveFormFocus(from field: FormField, backward: Bool) {
        let target = backward
            ? Self.formChain.previous(before: field, available: formAvailable)
            : Self.formChain.next(after: field, available: formAvailable)
        guard let target else { return }
        switch target {
        case .title: focusedFormField = .title
        case .pile: focusedFormField = nil; formPileFocusTick += 1
        case .work: focusedFormField = nil; formWorkFocusTick += 1
        case .minutes: focusedFormField = nil; formMinutesFocusTick += 1
        }
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: DS.Space.xl) {
                    timerCard.id("timer-card")
                    if !auditEvents.isEmpty { auditCard }
                    if isLoading || summary == nil {
                        Text("Loading…")
                            .font(DS.ui(DS.FontSize.md))
                            .foregroundStyle(DS.muted)
                    } else {
                        entriesSection
                        analysisCard
                        manualCard.id("manual-form")
                    }
                }
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.vertical, DS.Space.mainPad)
                .frame(maxWidth: DS.maxContentWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .background(DS.background)
            // Pull-to-refresh (#449): re-run the day load.
            .refreshable { reload(); await reloadTask?.value }
            .onChange(of: scrollTarget) { _, target in
                guard let target else { return }
                proxy.scrollTo(target, anchor: .top)
                scrollTarget = nil
            }
        }
        .navigationTitle("Timer")
        .inlineNavigationTitleOnIOS()
        .task { syncControlsFromRunningTimer(); initialLoad() }
        // Silent 45s poll (#543/#544) for entries/summary/recents
        // (the running timer itself already syncs faster via
        // AppState): skip while the entry form is open or the
        // subject picker is up, publish only on signature change.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        isEditing: manualOpen,
                        isPicking: pickingSubject,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentReload()
            }
        }
        // A timer started on web/phone must show ITS subject/kind
        // here, not whatever the picker last held.
        .onChange(of: state.timerSubjectKey) { syncControlsFromRunningTimer() }
        .onChange(of: state.timerKind) { if state.timerIsRunning { kind = state.timerKind } }
        .onChange(of: preselectSubject) { applyPreselectIfNeeded() }
        .onChange(of: subjects.map(\.key)) { applyPreselectIfNeeded(); refreshSelectionLabel() }
        .onChange(of: selection) { refreshSelectionLabel() }
    }

    // MARK: - Timer card

    private var timerCard: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            DSLabel(text: "Start Entry")
            FlowLayout(spacing: 10) {
                subjectField
                KindPicker(kind: $kind)
                    .disabled(state.timerIsRunning)
                    .opacity(state.timerIsRunning ? DS.disabledOpacity : 1)
                if state.timerIsRunning, let at = state.timerStartedAt {
                    TimelineView(.periodic(from: Date(), by: 1.0)) { ctx in
                        Text(formatElapsed(ctx.date.timeIntervalSince(at) * 1000))
                            .font(DS.ui(DS.FontSize.xxl, weight: .semibold))
                            .tabularDigits()
                            .foregroundStyle(DS.ink)
                    }
                    DSButton(title: "Stop") { stopTimer() }
                        .accessibilityIdentifier(A11yID.timerStop)
                    // Discard without logging (the only way out of
                    // an accidentally left-on timer besides Stop).
                    DSButton(title: "Discard") { state.clearTimer() }
                        .accessibilityIdentifier("timer.discard")
                        .help("Discard the running timer without logging it")
                } else {
                    DSButton(title: "Start") {
                        state.startTimer(key: selection, kind: kind,
                                         label: selectionLabel.isEmpty ? nil : selectionLabel)
                    }
                    .accessibilityIdentifier(A11yID.timerStart)
                    .disabled(resolvedSelection == nil)
                    .help(resolvedSelection == nil ? "Pick or type a subject first" : "Start timer")
                }
            }
            if pickingSubject { subjectPanel }
            if state.timerIsRunning, let at = state.timerStartedAt {
                Text("Timing \(state.timerKind) — started \(at.formatted(date: .omitted, time: .shortened)) by \(clientAppLabel(state.timerStartedBy)). Stopping logs it to today.")
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
            }
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
        }
        .timeCard()
    }

    private var resolvedSelection: ResolvedTimeSubject? {
        resolveTimeSubject(key: selection, recents: subjects, pinLabel: pinLabel(for: selection))
    }

    private func pinLabel(for key: String) -> String? {
        customTitles[key] ?? state.pins.first { $0.type == "time" && $0.id == key }?.label
    }

    // MARK: - Subject picker (U3 .timeManual profile: ≥2/250ms search)

    private struct SubjectOption {
        let key: String
        /// Row text as shown (★ / "Pile: " / "Work: " / Use "…"…).
        let display: String
        /// Clean label kept for the chip (prefixes stripped).
        let label: String
        var isUseRow = false
    }

    /// Web `timerOptions`: starred first and unfiltered, then
    /// recents, then pile/work search hits, then the typed-name row.
    private var subjectOptions: [SubjectOption] {
        var out: [SubjectOption] = []
        for pin in state.pins.filter({ $0.type == "time" }) {
            let label = timeSubjectLabel(key: pin.id, recents: subjects, pinLabel: pinLabel(for: pin.id))
            out.append(SubjectOption(key: pin.id, display: "★ \(label)", label: label))
        }
        let q = subjectQuery.trimmingCharacters(in: .whitespaces).lowercased()
        for sub in subjects where !state.pins.contains(where: { $0.type == "time" && $0.id == sub.key }) {
            let label = timeSubjectLabel(sub)
            if !q.isEmpty && !label.lowercased().contains(q) { continue }
            out.append(SubjectOption(key: sub.key, display: label, label: label))
        }
        for sub in serverSubjects where !out.contains(where: { $0.key == sub.key }) {
            if let pile = sub.pile?.name {
                out.append(SubjectOption(key: sub.key, display: "Pile: \(pile)", label: pile))
            } else if let work = sub.work?.name {
                out.append(SubjectOption(key: sub.key, display: "Work: \(work)", label: work))
            }
        }
        // Locally remembered typed names (time_custom_titles —
        // server-sync-or-delete is a user decision still pending).
        for kv in customTitles.sorted(by: { $0.value < $1.value })
        where !out.contains(where: { $0.key == kv.key }) {
            if !q.isEmpty && !kv.value.lowercased().contains(q) { continue }
            out.append(SubjectOption(key: kv.key, display: kv.value, label: kv.value))
        }
        let typed = subjectQuery.trimmingCharacters(in: .whitespaces)
        if !typed.isEmpty {
            out.append(SubjectOption(key: TimeSubjectKey.titleKey(title: typed),
                                     display: "Use “\(typed)” as a name", label: typed, isUseRow: true))
        }
        return out
    }

    @ViewBuilder
    private var subjectField: some View {
        if !selection.isEmpty && !pickingSubject {
            HStack(spacing: DS.Space.sm) {
                selectionChip
                Button("×") {
                    selection = ""; selectionLabel = ""; subjectQuery = ""
                    subjectHighlight = 0; pickingSubject = true
                }
                .font(DS.ui(12, weight: .bold)).foregroundStyle(DS.muted)
                .buttonStyle(DSButtonStyle(size: .labelOnly))
                .help("Clear subject")
                .accessibilityLabel("Clear subject")
            }
            .padding(.horizontal, DS.Space.md)
            .frame(minHeight: 36)
            .background(DS.surface)
            .overlay(RoundedRectangle(cornerRadius: DS.Radius.input).stroke(DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
        } else {
            TextField("Type a name, pick a recent, or search a pile…", text: $subjectQuery)
                .dsInput(focused: $subjectFocused)
                .font(DS.ui(DS.FontSize.md))
                .dsNoAutofill()
                // Fills the row's leftover width (web picker
                // flex 1 1 200px) and anchors the 36pt row height
                // the other controls centre against.
                .frame(minWidth: 220, minHeight: 36)
                .layoutPriority(1)
                .onTapGesture { pickingSubject = true }
                .onChange(of: subjectFocused) { _, focused in if focused { pickingSubject = true } }
                .onChange(of: subjectQuery) { subjectHighlight = 0; scheduleSubjectSearch() }
                .onKeyPress(phases: .down) { press in
                    let options = subjectOptions
                    if press.key == .downArrow {
                        guard !options.isEmpty else { return .ignored }
                        pickingSubject = true
                        subjectHighlight = min(max(0, options.count - 1), subjectHighlight + 1)
                        return .handled
                    }
                    if press.key == .upArrow {
                        guard !options.isEmpty else { return .ignored }
                        subjectHighlight = max(0, subjectHighlight - 1)
                        return .handled
                    }
                    if press.key == .return || press.key == .tab {
                        // Web: Enter/Tab picks the highlighted row
                        // while open; Enter alone uses the typed name.
                        if pickingSubject, options.indices.contains(subjectHighlight) {
                            pickOption(options[subjectHighlight])
                            return .handled
                        }
                        if press.key == .return {
                            useTypedName()
                            return .handled
                        }
                        return .ignored
                    }
                    if press.key == .escape {
                        if pickingSubject { pickingSubject = false; return .handled }
                        return .ignored
                    }
                    return .ignored
                }
                .keyboardTextInput(subjectFocused)
        }
    }

    /// The picked subject chip: pile = pile pill, work = italic,
    /// title = plain (web `.time-subject-chip`).
    @ViewBuilder
    private var selectionChip: some View {
        let label = selectionLabel.isEmpty
            ? timeSubjectLabel(key: selection, recents: subjects, pinLabel: pinLabel(for: selection))
            : selectionLabel
        switch TimeSubjectKey.parse(selection) {
        case .pile:
            // Pile reads as plain sans text here (web
            // .time-pile-pill drops the box); work/title
            // subjects keep the chip below.
            Text(label)
                .font(DS.ui(12))
                .foregroundStyle(DS.pile)
                .frame(height: DS.Space.tagHeight)
        case .work:
            Text(label).italic()
                .font(DS.reading(DS.FontSize.md)).lineLimit(1).foregroundStyle(DS.ink)
        default:
            Text(label)
                .font(DS.reading(DS.FontSize.md)).lineLimit(1).foregroundStyle(DS.ink)
        }
    }

    private var subjectPanel: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(subjectOptions.enumerated()), id: \.offset) { idx, opt in
                Button { pickOption(opt) } label: {
                    HStack(spacing: 0) {
                        if idx == subjectHighlight {
                            Rectangle().fill(DS.accent).frame(width: 2)
                        }
                        Text(opt.display)
                            .font(DS.ui(DS.FontSize.md))
                            .foregroundStyle(opt.isUseRow ? DS.accent : DS.ink)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, DS.Space.buttonPadH).padding(.vertical, 5)
                    }
                    .background(idx == subjectHighlight ? DS.accentSoft : Color.clear)
                    .contentShape(Rectangle())
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
                .focusable(false)
                .onHover { if $0 { subjectHighlight = idx } }
            }
            if subjectOptions.isEmpty {
                Text("No matches — type a name and press Enter.")
                    .font(DS.ui(DS.FontSize.md))
                    .foregroundStyle(DS.muted)
                    .padding(.horizontal, DS.Space.buttonPadH).padding(.vertical, 5)
            }
        }
        .background(DS.surface)
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.input).stroke(DS.hairline, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
    }

    private func pickOption(_ opt: SubjectOption) {
        if opt.isUseRow { useTypedName(); return }
        selectSubject(key: opt.key, label: opt.label)
    }

    /// Web `selectTimerKey`: keep the label, infer the kind from
    /// the matching recent (writing only when the recent says so).
    private func selectSubject(key: String, label: String? = nil) {
        selection = key
        selectionLabel = label ?? timeSubjectLabel(key: key, recents: subjects, pinLabel: pinLabel(for: key))
        if let recent = subjects.first(where: { $0.key == key }) {
            kind = recent.kind == "writing" ? "writing" : "reading"
        }
        subjectQuery = ""; pickingSubject = false; subjectFocused = false
    }

    private func useTypedName() {
        let name = subjectQuery.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return }
        let key = TimeSubjectKey.titleKey(title: name)
        customTitles[key] = name
        if let data = try? JSONEncoder().encode(customTitles) {
            UserDefaults.standard.set(data, forKey: "time_custom_titles")
        }
        selectSubject(key: key, label: name)
    }

    private func scheduleSubjectSearch() {
        subjectSearchTask?.cancel()
        let q = subjectQuery.trimmingCharacters(in: .whitespaces)
        guard pickingSubject, selection.isEmpty, q.count >= 2 else { serverSubjects = []; return }
        subjectSearchTask = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if Task.isCancelled { return }
            async let piles = (try? await state.client.autocompletePiles(q)) ?? []
            async let works = (try? await state.client.autocompleteWorks(q)) ?? []
            let (pp, ww) = await (piles, works)
            if Task.isCancelled { return }
            await MainActor.run {
                serverSubjects =
                    pp.compactMap { p in p._id.map { RecentSubject(key: "pile:\($0)", pile: .init(id: $0, name: p.name)) } } +
                    ww.compactMap { w in w._id.map { RecentSubject(key: "work:\($0)", work: .init(id: $0, name: w.name)) } }
            }
        }
    }

    /// Web's label effect: once recents arrive (or a deep-linked
    /// pile/work name is fetched) the chip shows the real name;
    /// until then the Kit fallback is "Pile"/"Work", never the key.
    private func refreshSelectionLabel() {
        guard !selection.isEmpty else { return }
        let label = timeSubjectLabel(key: selection, recents: subjects, pinLabel: pinLabel(for: selection))
        if label != "Pile" && label != "Work" {
            if selectionLabel.isEmpty || selectionLabel == "Pile" || selectionLabel == "Work" {
                selectionLabel = label
            }
            return
        }
        let key = selection
        Task {
            var name: String?
            if case .pile(let id) = TimeSubjectKey.parse(key) {
                name = (try? await state.client.pile(id: id))?.name
            } else if case .work(let id) = TimeSubjectKey.parse(key) {
                name = (try? await state.client.work(id: id))?.name
            }
            await MainActor.run {
                if selection == key, let name { selectionLabel = name }
            }
        }
    }

    // MARK: - Day entries

    private var dayTitle: some View {
        Text(day == localDayString() ? "Today" : day)
            .font(DS.ui(15, weight: .semibold)).foregroundStyle(DS.ink)
    }

    private var daySwitcher: some View {
        HStack(spacing: DS.Space.md) {
            DSButton(title: "‹") { shift(-1) }
            DatePicker("", selection: dayBinding, displayedComponents: .date)
                .labelsHidden()
            DSButton(title: "›") { shift(1) }
            DSButton(title: "Today", selected: day == localDayString()) {
                day = localDayString(); reload()
            }
        }
    }

    private var entriesSection: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            // Wide: title and switcher share a row. Narrow: the
            // switcher drops to its own right-aligned row instead
            // of squeezing the title off the left edge.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DS.Space.md) {
                    dayTitle
                    Spacer()
                    daySwitcher
                }
                VStack(alignment: .leading, spacing: DS.Space.sm) {
                    dayTitle
                    HStack(spacing: DS.Space.md) {
                        Spacer()
                        daySwitcher
                    }
                }
            }
            if entries.isEmpty {
                Text("No entries this day.").font(DS.ui(13)).foregroundStyle(DS.muted)
            }
            ForEach(entries, id: \.stableId) { e in
                TimeEntryRowView(entry: e, isStarred: isStarred(e),
                                 onToggleStar: { toggleStar(e) },
                                 onStartAgain: { startAgain(e) },
                                 onEdit: { edit(e) },
                                 onDelete: { delete(e) })
            }
        }
    }

    private func isStarred(_ e: TimeEntry) -> Bool {
        let key = timeSubjectKey(for: e).key
        return state.pins.contains { $0.type == "time" && $0.id == key }
    }

    private func toggleStar(_ e: TimeEntry) {
        let subject = timeSubjectKey(for: e)
        if isStarred(e) {
            state.queueUnpin(type: "time", id: subject.key)
        } else {
            state.queuePin(type: "time", id: subject.key, label: subject.label,
                           href: "/time?subject=\(subject.key)")
        }
    }

    /// Web `startAgain`: pick the entry's subject, start it (never
    /// while running), scroll to the timer.
    private func startAgain(_ e: TimeEntry) {
        guard !state.timerIsRunning else { return }
        let subject = timeSubjectKey(for: e)
        selectSubject(key: subject.key, label: subject.label)
        state.startTimer(key: subject.key, kind: e.kind == "reading" ? "reading" : "writing",
                         label: subject.label, trigger: "start-again")
        scrollTarget = "timer-card"
    }

    private func delete(_ e: TimeEntry) {
        guard let id = e._id else { return }
        Task {
            do {
                try await state.client.deleteTimeEntry(id: id)
                await state.refreshTodayTotal()
                await MainActor.run {
                    if editingId == id { resetForm() }
                    reload()
                }
            } catch {
                await MainActor.run { self.error = "Delete failed: \(describe(error))" }
            }
        }
    }

    // MARK: - Timer history (audit trail)

    /// Every start/stop/discard/rejection with which application
    /// did it — the diagnostic trail for a timer that appears,
    /// vanishes, or restarts unexpectedly.
    private var auditCard: some View {
        VStack(alignment: .leading, spacing: DS.Space.sm) {
            DSLabel(text: "Timer history")
            ForEach(auditEvents, id: \.auditStableId) { event in
                VStack(alignment: .leading, spacing: 2) {
                    Text(auditEventText(event))
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.ink)
                    if let old = event.oldTimer,
                       let at = parseServerISO8601(old.startedAt) {
                        Text("timer started \(at.formatted(date: .abbreviated, time: .shortened)) by \(clientAppLabel(old.startedBy))")
                            .font(DS.ui(DS.FontSize.sm))
                            .foregroundStyle(DS.muted)
                    }
                }
            }
        }
        .timeCard()
    }

    private func auditEventText(_ event: TimerAuditEntry) -> String {
        let when = event.at.map {
            $0.formatted(date: .abbreviated, time: .shortened)
        } ?? ""
        let by = clientAppLabel(event.clientApp)
        let label = event.newTimer?.label ?? event.oldTimer?.label ?? ""
        let subject = label.isEmpty ? "" : " “\(label)”"
        let trigger = (event.trigger == nil || event.trigger == "unknown")
            ? ""
            : " (\(event.trigger!.replacingOccurrences(of: "-", with: " ")))"
        switch event.action {
        case "start": return "\(when) — started\(subject) by \(by)\(trigger)"
        case "replace": return "\(when) — replaced the running timer with\(subject) by \(by)\(trigger)"
        case "start-duplicate": return "\(when) — duplicate start of\(subject) by \(by)\(trigger) (already running)"
        case "start-rejected": return "\(when) — start of\(subject) by \(by)\(trigger) rejected"
        case "discard": return "\(when) — discarded\(subject) by \(by)\(trigger)"
        case "clear-empty": return "\(when) — clear by \(by)\(trigger) (nothing was running)"
        case "clear-rejected": return "\(when) — clear by \(by)\(trigger) rejected (a different timer is running)"
        case "entry-created": return "\(when) — logged an entry by \(by)\(trigger)"
        default: return "\(when) — \(event.action ?? "event") by \(by)\(trigger)"
        }
    }

    // MARK: - Analysis (KindTotals + tables)

    private var scopePicker: some View {
        Picker("Scope", selection: $scope) {
            Text("Today").tag("today")
            Text("This week").tag("week")
            Text("Last 7 days").tag("last7")
            Text("This month").tag("month")
        }
        .pickerStyle(.segmented).labelsHidden().fixedSize()
    }

    private func scopeWhenText(_ when: String) -> some View {
        Text(when).font(DS.ui(11)).foregroundStyle(DS.muted)
    }

    private var analysisCard: some View {
        VStack(alignment: .leading, spacing: DS.Space.md) {
            DSLabel(text: "Analysis")
            // Wide: picker + range date on one line. Narrow: the
            // segmented picker takes the full row and the date drops
            // under it instead of clipping "This month" off-screen.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DS.Space.sm) {
                    scopePicker
                    if let scopeWhen { scopeWhenText(scopeWhen) }
                    Spacer()
                }
                VStack(alignment: .leading, spacing: DS.Space.sm) {
                    scopePicker
                    if let scopeWhen { scopeWhenText(scopeWhen) }
                }
            }
            FlowLayout(spacing: DS.Space.md) {
                Text(formatMinutes(analysis.total) + " total")
                    .font(DS.reading(DS.FontSize.xxl)).foregroundStyle(DS.ink)
                kindPill(kind: "reading", minutes: analysis.reading)
                kindPill(kind: "writing", minutes: analysis.writing)
                Text("\(analysis.count) \(analysis.count == 1 ? "entry" : "entries")")
                    .font(DS.ui(12)).foregroundStyle(DS.faint)
            }
            if analysis.total > 0 {
                let pct = timeReadingPercent(total: analysis.total, reading: analysis.reading)
                GeometryReader { proxy in
                    HStack(spacing: 0) {
                        Rectangle().fill(DS.accent)
                            .frame(width: proxy.size.width * CGFloat(pct) / 100)
                        Rectangle().fill(DS.pile)
                            .frame(width: proxy.size.width * CGFloat(100 - pct) / 100)
                    }
                }
                .frame(height: 4)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(pct)% reading, \(100 - pct)% writing")
            }
            if let rows = analysis.byPile, !rows.isEmpty {
                DSLabel(text: "By pile")
                tableHeader(firstColumn: "Pile")
                ForEach(rows, id: \.pile) { r in
                    tableRow(reading: r.readingMinutes ?? 0, writing: r.writingMinutes ?? 0,
                             total: r.minutes ?? 0) {
                        if let pileId = r.pile {
                            Button { router.navigate(to: .pile(id: pileId)) } label: {
                                PileLabel(name: r.name ?? "")
                                    .font(DS.ui(12)).foregroundStyle(DS.pile)
                                    .padding(.horizontal, DS.Space.tagPadH)
                                    .frame(height: DS.Space.tagHeight)
                                    .background(DS.pileSoft)
                                    .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
                            }
                            .buttonStyle(DSButtonStyle(size: .labelOnly))
                        } else {
                            Text(r.name ?? "").font(DS.reading(DS.FontSize.md)).foregroundStyle(DS.ink)
                        }
                    }
                }
            }
            if let rows = analysis.byWork, !rows.isEmpty {
                DSLabel(text: "By work")
                tableHeader(firstColumn: "Work")
                ForEach(rows, id: \.work) { r in
                    tableRow(reading: r.readingMinutes ?? 0, writing: r.writingMinutes ?? 0,
                             total: r.minutes ?? 0) {
                        if let workId = r.work {
                            Button { router.navigate(to: .work(id: workId)) } label: {
                                Text(r.name ?? "").italic()
                                    .font(DS.reading(DS.FontSize.md)).foregroundStyle(DS.ink).lineLimit(1)
                            }
                            .buttonStyle(DSButtonStyle(size: .labelOnly))
                        } else {
                            Text(r.name ?? "").italic()
                                .font(DS.reading(DS.FontSize.md)).foregroundStyle(DS.ink)
                        }
                    }
                }
            }
            if let rows = analysis.byTitle, !rows.isEmpty {
                DSLabel(text: "By title")
                tableHeader(firstColumn: "Title")
                ForEach(rows, id: \.title) { r in
                    tableRow(reading: r.readingMinutes ?? 0, writing: r.writingMinutes ?? 0,
                             total: r.minutes ?? 0) {
                        Text(r.title ?? "").font(DS.reading(DS.FontSize.md))
                            .foregroundStyle(DS.ink).lineLimit(1)
                    }
                }
            }
            if let days = analysis.byDay, !days.isEmpty {
                DSLabel(text: "By day")
                tableHeader(firstColumn: "Day")
                ForEach(days, id: \.date) { d in
                    tableRow(reading: d.readingMinutes ?? 0, writing: d.writingMinutes ?? 0,
                             total: d.totalMinutes ?? 0) {
                        Button { if let date = d.date { day = date; reload() } } label: {
                            Text(d.date ?? "")
                                .font(DS.ui(DS.FontSize.sm, weight: d.date == day ? .bold : .regular))
                                .foregroundStyle(DS.accent)
                        }
                        .buttonStyle(DSButtonStyle(size: .labelOnly))
                    }
                }
            }
            if analysis.count == 0 {
                Text("Nothing logged in this range.").font(DS.ui(13)).foregroundStyle(DS.muted)
            }
        }
        .timeCard()
    }

    /// Slight per-kind tint (#419, shared with web): Reading is
    /// the accent blue, Writing the pile purple. Text/bars only —
    /// no new grounds, so rows stay quiet.
    private func kindColor(_ kind: String?) -> Color {
        kind == "writing" ? DS.pile : DS.accent
    }

    private func kindPill(kind: String, minutes: Int) -> some View {
        Text("\(formatMinutes(minutes)) \(kind.capitalized)")
            .font(DS.ui(DS.FontSize.sm)).tabularDigits().foregroundStyle(kindColor(kind))
            .padding(.horizontal, DS.Space.tagPadH)
            .frame(height: DS.Space.tagHeight)
            .overlay(RoundedRectangle(cornerRadius: DS.Radius.pill).stroke(DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
    }

    private func tableHeader(firstColumn: String) -> some View {
        HStack(spacing: DS.Space.md) {
            Text(firstColumn)
            Spacer()
            ForEach(["Reading", "Writing", "Total"], id: \.self) { label in
                Text(label).frame(width: 56, alignment: .trailing)
                    .foregroundStyle(label == "Total" ? DS.faint : kindColor(label.lowercased()))
            }
        }
        .font(DS.ui(12, weight: .semibold)).tracking(0.6).foregroundStyle(DS.faint)
    }

    private func tableRow<Name: View>(reading: Int, writing: Int, total: Int,
                                      @ViewBuilder name: () -> Name) -> some View {
        HStack(spacing: DS.Space.md) {
            name()
            Spacer()
            Text(formatMinutes(reading)).frame(width: 56, alignment: .trailing)
            Text(formatMinutes(writing)).frame(width: 56, alignment: .trailing)
            Text(formatMinutes(total)).frame(width: 56, alignment: .trailing)
                .font(DS.ui(12, weight: .semibold)).foregroundStyle(DS.ink)
        }
        .font(DS.ui(12)).tabularDigits().foregroundStyle(DS.muted)
    }

    // MARK: - Shared entry editor (manual log + edit)

    private var manualCard: some View {
        DisclosureGroup(isExpanded: $manualOpen) {
            VStack(alignment: .leading, spacing: DS.Space.md) {
                Grid(alignment: .leading, horizontalSpacing: DS.Space.md, verticalSpacing: DS.Space.md) {
                    GridRow {
                        DSLabel(text: "Title")
                        TextField("e.g. Morning pages", text: $formTitle)
                            .focused($focusedFormField, equals: .title)
                            .accessibilityIdentifier(A11yID.timeTitleField)
                            .keyboardTextInput(focusedFormField == .title)
                            .onTabKey { moveFormFocus(from: .title, backward: $0) }
                    }
                    GridRow {
                        DSLabel(text: "Pile")
                        if let pileId = formPileId {
                            HStack(spacing: DS.Space.sm) {
                                Button { router.navigate(to: .pile(id: pileId)) } label: {
                                    Text(formPileName).font(DS.reading(DS.FontSize.md)).foregroundStyle(DS.accent)
                                }
                                .buttonStyle(DSButtonStyle(size: .labelOnly))
                                Button("×") { formPileId = nil; formPileName = "" }
                                    .font(DS.ui(12, weight: .bold)).foregroundStyle(DS.muted)
                                    .buttonStyle(DSButtonStyle(size: .labelOnly))
                                    .accessibilityLabel("Clear pile")
                            }
                        } else {
                            TypeaheadField(
                                placeholder: "Link a pile (optional)", profile: .timeManual, pileLabels: true,
                                load: { q in ((try? await state.client.autocompletePiles(q)) ?? []).compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "", subtitle: yearsLabel(p)) } } },
                                onPick: { opt in formPileId = opt.id; formPileName = opt.name },
                                onCreate: { name in createFormRecord(name, work: false) },
                                focusSignal: $formPileFocusTick,
                                onTab: { moveFormFocus(from: .pile, backward: $0) }
                            )
                        }
                    }
                    GridRow {
                        DSLabel(text: "Work")
                        if let workId = formWorkId {
                            HStack(spacing: DS.Space.sm) {
                                Button { router.navigate(to: .work(id: workId)) } label: {
                                    Text(formWorkName).italic()
                                        .font(DS.reading(DS.FontSize.md)).foregroundStyle(DS.accent)
                                }
                                .buttonStyle(DSButtonStyle(size: .labelOnly))
                                Button("×") { formWorkId = nil; formWorkName = "" }
                                    .font(DS.ui(12, weight: .bold)).foregroundStyle(DS.muted)
                                    .buttonStyle(DSButtonStyle(size: .labelOnly))
                                    .accessibilityLabel("Clear work")
                            }
                        } else {
                            TypeaheadField(
                                placeholder: "Link a work (optional)", profile: .timeManual,
                                load: { q in ((try? await state.client.autocompleteWorks(q)) ?? []).compactMap { w in w._id.map { PickOption(id: $0, name: w.name ?? "") } } },
                                onPick: { opt in formWorkId = opt.id; formWorkName = opt.name },
                                onCreate: { name in createFormRecord(name, work: true) },
                                focusSignal: $formWorkFocusTick,
                                onTab: { moveFormFocus(from: .work, backward: $0) }
                            )
                        }
                    }
                    GridRow {
                        DSLabel(text: "Kind")
                        KindPicker(kind: $formKind)
                    }
                    GridRow {
                        DSLabel(text: "Minutes")
                        MinutesField(minutes: $formMinutes,
                                     focusSignal: $formMinutesFocusTick,
                                     onTab: { moveFormFocus(from: .minutes, backward: $0) })
                    }
                    GridRow {
                        DSLabel(text: "Day")
                        DatePicker("", selection: formDayBinding, displayedComponents: .date)
                            .labelsHidden()
                    }
                }
                if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger) }
                HStack(spacing: DS.Space.md) {
                    DSButton(title: editingId != nil ? "Save" : "Log time") { saveForm() }
                    if editingId != nil {
                        DSButton(title: "Cancel") { resetForm() }
                    }
                }
            }
            .padding(.top, DS.Space.md)
        } label: {
            DSLabel(text: "Log manually")
        }
        .timeCard()
    }

    private var formDayBinding: Binding<Date> {
        Binding(
            get: { parseLocalDay(formDate) ?? Date() },
            set: { formDate = localDayString($0) }
        )
    }

    /// Create-and-pick for the editor's pile/work pickers (web
    /// `createPile`/`createWork`); a failure keeps the form and
    /// shows why (web lets it throw to the toast).
    private func createFormRecord(_ name: String, work: Bool) {
        Task {
            do {
                if work {
                    let record = try await state.client.createWork(name: name)
                    await MainActor.run { formWorkId = record._id; formWorkName = record.name ?? name }
                } else {
                    let record = try await state.client.createPile(name: name)
                    await MainActor.run { formPileId = record._id; formPileName = record.name ?? name }
                }
            } catch {
                await MainActor.run { self.error = "\(work ? "Work" : "Pile") create failed: \(describe(error))" }
            }
        }
    }

    /// Web `edit`: fill the shared form, open the disclosure,
    /// scroll to it. The entry date keeps the web's UTC date slice
    /// (`new Date(entry.date).toISOString().slice(0, 10)`) — the
    /// picker then renders that day via the local binding.
    private func edit(_ e: TimeEntry) {
        editingId = e._id
        formTitle = e.title ?? ""
        formKind = e.kind ?? "writing"
        formMinutes = String(e.minutes ?? 0)
        formDate = e.date.map(dayString) ?? day
        formPileId = e.pile?.id
        formPileName = e.pile?.name ?? ""
        formWorkId = e.work?.id
        formWorkName = e.work?.name ?? ""
        error = nil
        manualOpen = true
        scrollTarget = "manual-form"
    }

    private func resetForm() {
        formTitle = ""
        formKind = "writing"
        formMinutes = ""
        formDate = day
        formPileId = nil; formPileName = ""
        formWorkId = nil; formWorkName = ""
        editingId = nil
        error = nil
        manualOpen = false
    }

    private func saveForm() {
        if let message = timeEntryValidationError(
            title: formTitle, pileId: formPileId, workId: formWorkId,
            minutesText: formMinutes, date: formDate) {
            self.error = message
            return
        }
        self.error = nil
        let trimmedTitle = formTitle.trimmingCharacters(in: .whitespaces)
        let editing = editingId
        // Editing with a field emptied sends explicit null so the
        // clear really lands (pileIsNull + its title/work twins);
        // creating just omits empty fields.
        let body = TimeEntryBody(
            title: trimmedTitle.isEmpty ? nil : trimmedTitle,
            pile: formPileId, work: formWorkId,
            pileIsNull: editing != nil && formPileId == nil,
            titleIsNull: editing != nil && trimmedTitle.isEmpty,
            workIsNull: editing != nil && formWorkId == nil,
            kind: formKind, minutes: Int(formMinutes), date: formDate)
        Task {
            do {
                if let editing {
                    _ = try await state.client.updateTimeEntry(id: editing, body)
                } else {
                    _ = try await state.client.createTimeEntry(body)
                }
                await state.refreshTodayTotal()
                await MainActor.run { resetForm(); reload() }
            } catch {
                await MainActor.run { self.error = "Save failed: \(describe(error))" }
            }
        }
    }

    // MARK: - Loading, day, preselect, stop

    private func syncControlsFromRunningTimer() {
        guard state.timerIsRunning, let key = state.timerSubjectKey else { return }
        if selection != key {
            selection = key
            selectionLabel = state.timerSubjectLabel
                ?? timeSubjectLabel(key: key, recents: subjects, pinLabel: pinLabel(for: key))
        }
        kind = state.timerKind
    }

    private func initialLoad() {
        if let data = UserDefaults.standard.data(forKey: "time_custom_titles"),
           let map = try? JSONDecoder().decode([String: String].self, from: data) {
            customTitles = map
        }
        formDate = day
        reload()
    }

    @State private var reloadTask: Task<Void, Never>?

    /// Web `load`: summary + entries + recents together, loading
    /// shown until they land (never a false empty day).
    private func reload() {
        reloadTask?.cancel()
        isLoading = true
        let forDay = day
        reloadTask = Task {
            do {
                async let e = state.client.listTimeEntries(from: forDay, to: forDay)
                async let s = state.client.timeSummary(date: forDay)
                async let r = state.client.recentSubjects(limit: 20)
                async let a = try? state.client.timerAudit(limit: 30)
                let (entriesResult, summaryResult, recentsResult) = try await (e, s, r)
                let auditResult = await a
                if Task.isCancelled { return }
                await MainActor.run {
                    subjects = recentsResult
                    state.publishWidgetSnapshot(recents: recentsResult.map {
                        WidgetRecent(key: $0.key, label: timeSubjectLabel($0), kind: $0.kind ?? "writing")
                    })
                    if day == forDay {
                        entries = entriesResult
                        summary = summaryResult
                    }
                    if let auditResult { auditEvents = auditResult }
                    isLoading = false
                    applyPreselectIfNeeded()
                }
            } catch {
                if !Task.isCancelled {
                    await MainActor.run {
                        isLoading = false
                        self.error = "Load failed: \(describe(error))"
                    }
                }
            }
        }
    }

    /// One silent cycle against the shown day: same fetches as
    /// reload(), but no loading UI, no error surface, and no
    /// publish at all when the combined signature is unchanged.
    /// A manual reload in flight (reloadTask) is never raced.
    private func silentReload() async {
        guard summary != nil, !isLoading else { return }
        let forDay = day
        async let e = try? state.client.listTimeEntries(from: forDay, to: forDay)
        async let s = try? state.client.timeSummary(date: forDay)
        async let r = try? state.client.recentSubjects(limit: 20)
        async let a = try? state.client.timerAudit(limit: 30)
        let (entriesResult, summaryResult, recentsResult) = await (e, s, r)
        let auditResult = await a
        guard let entriesResult, let summaryResult, let recentsResult,
              day == forDay else { return }
        func signature(
            _ entries: [TimeEntry], _ summary: TimeSummary?,
            _ subjects: [RecentSubject], _ audit: [TimerAuditEntry]
        ) -> Data {
            silentContentSignature(entries) + silentContentSignature(summary)
                + silentContentSignature(subjects) + silentContentSignature(audit)
        }
        let changed = silentShouldPublish(
            old: signature(entries, summary, subjects, auditEvents),
            new: signature(entriesResult, summaryResult, recentsResult,
                           auditResult ?? auditEvents))
        guard changed else { return }
        subjects = recentsResult
        state.publishWidgetSnapshot(recents: recentsResult.map {
            WidgetRecent(key: $0.key, label: timeSubjectLabel($0), kind: $0.kind ?? "writing")
        })
        entries = entriesResult
        summary = summaryResult
        if let auditResult { auditEvents = auditResult }
        applyPreselectIfNeeded()
    }

    /// DatePicker bound to the LOCAL day: parse to local noon and
    /// format in the local calendar (the UTC pair rendered a day
    /// early west of UTC).
    private var dayBinding: Binding<Date> {
        Binding(
            get: { parseLocalDay(day) ?? Date() },
            set: { day = localDayString($0); reload() }
        )
    }

    private func shift(_ delta: Int) {
        if let s = shiftDay(day, by: delta) { day = s; reload() }
    }

    /// A starred subject lands here via /time?subject=…: select it
    /// once (kind inferred), then clear the router slot so leaving
    /// and returning does not re-apply it (web replaces the param).
    private func applyPreselectIfNeeded() {
        guard let key = preselectSubject, !key.isEmpty, appliedPreselect != key,
              !subjects.isEmpty || !state.pins.isEmpty else { return }
        appliedPreselect = key
        selectSubject(key: key)
        if router.timePreselect == key { router.timePreselect = nil }
    }

    private func stopTimer() {
        Task {
            if let message = await state.stopAndLogTimer() {
                error = message
            } else {
                error = nil
                reload()
            }
        }
    }

    /// Normalised view over the four summary scopes.
    private var analysis: (total: Int, reading: Int, writing: Int, count: Int,
                           byDay: [DaySummary]?, byPile: [PileSubjectRow]?,
                           byWork: [WorkSubjectRow]?, byTitle: [TitleSubjectRow]?) {
        switch scope {
        case "week":
            let w = summary?.weekly
            return (w?.totalMinutes ?? 0, w?.readingMinutes ?? 0, w?.writingMinutes ?? 0,
                    w?.entryCount ?? 0, w?.byDay, w?.byPile, w?.byWork, w?.byTitle)
        case "last7":
            let s = summary?.last7
            return (s?.totalMinutes ?? 0, s?.readingMinutes ?? 0, s?.writingMinutes ?? 0,
                    s?.entryCount ?? 0, s?.byDay, s?.byPile, s?.byWork, s?.byTitle)
        case "month":
            let s = summary?.monthly
            return (s?.totalMinutes ?? 0, s?.readingMinutes ?? 0, s?.writingMinutes ?? 0,
                    s?.entryCount ?? 0, s?.byDay, s?.byPile, s?.byWork, s?.byTitle)
        default:
            let d = summary?.daily
            return (d?.totalMinutes ?? 0, d?.readingMinutes ?? 0, d?.writingMinutes ?? 0,
                    d?.entryCount ?? 0, nil, d?.byPile, d?.byWork, d?.byTitle)
        }
    }

    private var scopeWhen: String? {
        switch scope {
        case "today": return summary?.daily?.date
        case "week":
            guard let w = summary?.weekly else { return nil }
            return "\(w.weekStart ?? "") – \(w.weekEnd ?? "")"
        case "last7":
            guard let x = summary?.last7 else { return nil }
            return "\(x.start ?? "") – \(x.end ?? "")"
        default:
            guard let x = summary?.monthly else { return nil }
            return "\(x.start ?? "") – \(x.end ?? "")"
        }
    }
}

private extension View {
    /// Web `.time-card`: surface card, r6, pad 14×16.
    func timeCard() -> some View {
        self
            .padding(.vertical, 14)
            .padding(.horizontal, DS.Space.xl)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DS.surface)
            .overlay(RoundedRectangle(cornerRadius: DS.Radius.focusRing).stroke(DS.hairline, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.focusRing))
    }
}

private extension TimerAuditEntry {
    var auditStableId: String {
        _id ?? [action, clientApp, trigger,
                at.map { String($0.timeIntervalSince1970) }]
            .compactMap { $0 }.joined(separator: "|")
    }
}

private extension TimeEntry {
    /// Stable across renders (no fresh UUID per evaluation).
    var stableId: String {
        _id ?? ["t", title, kind,
                minutes.map(String.init), date.map(dayString),
                pile?.id].compactMap { $0 }.joined(separator: "|")
    }
}

/// One day entry (web `.time-entry`): kind pill 64×19, minutes 64
/// tabular, linked pile pill / italic work + " — title" (or the
/// title, else "Untitled"), then toggling star, Start again, Edit,
/// Delete (confirming with minutes/kind/subject).
private struct TimeEntryRowView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    let entry: TimeEntry
    let isStarred: Bool
    let onToggleStar: () -> Void
    let onStartAgain: () -> Void
    let onEdit: () -> Void
    let onDelete: () -> Void
    @State private var confirming = false

    private var deletePrompt: String {
        let label = entry.pile?.name ?? entry.title ?? "this entry"
        return "Delete \(entry.minutes ?? 0)m of \(entry.kind ?? "") on ‘\(label)’?"
    }

    var body: some View {
        // Narrow widths wrap the actions to their own row (web
        // #416) instead of crushing the subject into a strip.
        ViewThatFits(in: .horizontal) {
            wideRow
            wrappedRow
        }
    }

    private var wideRow: some View {
        HStack(spacing: DS.Space.md) {
            Text((entry.kind ?? "").capitalized)
                .font(DS.ui(12))
                .foregroundStyle(entry.kind == "writing" ? DS.pile : DS.accent)
                .frame(width: 64, height: DS.Space.tagHeight)
                .overlay(RoundedRectangle(cornerRadius: DS.Radius.pill).stroke(DS.hairline, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
            Text(formatMinutes(entry.minutes ?? 0))
                .font(DS.ui(13)).tabularDigits()
                .frame(width: 64, alignment: .trailing)
                .foregroundStyle(DS.muted)
            subjectLine
            Spacer()
            StarButton(starred: isStarred, variant: .iconOnly) { onToggleStar() }
            DSButton(title: "Start again") { onStartAgain() }
                .disabled(state.timerIsRunning)
                .help(state.timerIsRunning ? "Stop the running timer first" : "Start this again")
            DSButton(title: "Edit") { onEdit() }
            DSButton(title: "Delete") { confirming = true }
                .confirmationDialog(deletePrompt, isPresented: $confirming, titleVisibility: .visible) {
                    Button("Delete", role: .destructive, action: onDelete)
                    Button("Cancel", role: .cancel) {}
                }
        }
    }

    private var wrappedRow: some View {
        VStack(alignment: .leading, spacing: DS.Space.xs) {
            HStack(spacing: DS.Space.md) {
                Text((entry.kind ?? "").capitalized)
                    .font(DS.ui(12))
                    .foregroundStyle(entry.kind == "writing" ? DS.pile : DS.accent)
                    .frame(width: 64, height: DS.Space.tagHeight)
                    .overlay(RoundedRectangle(cornerRadius: DS.Radius.pill).stroke(DS.hairline, lineWidth: 1))
                    .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
                Text(formatMinutes(entry.minutes ?? 0))
                    .font(DS.ui(13)).tabularDigits()
                    .frame(width: 64, alignment: .trailing)
                    .foregroundStyle(DS.muted)
                subjectLine
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .layoutPriority(1)
            }
            HStack(spacing: DS.Space.md) {
                Spacer()
                StarButton(starred: isStarred, variant: .iconOnly) { onToggleStar() }
                DSButton(title: "Start again") { onStartAgain() }
                    .disabled(state.timerIsRunning)
                    .help(state.timerIsRunning ? "Stop the running timer first" : "Start this again")
                DSButton(title: "Edit") { onEdit() }
                DSButton(title: "Delete") { confirming = true }
                    .confirmationDialog(deletePrompt, isPresented: $confirming, titleVisibility: .visible) {
                        Button("Delete", role: .destructive, action: onDelete)
                        Button("Cancel", role: .cancel) {}
                    }
            }
        }
    }

    private var provenanceText: String {
        var parts: [String] = []
        if let start = entry.startedAt, let end = entry.endedAt {
            parts.append("\(start.formatted(date: .omitted, time: .shortened))–\(end.formatted(date: .omitted, time: .shortened))")
        } else if let start = entry.startedAt {
            parts.append("started \(start.formatted(date: .omitted, time: .shortened))")
        } else if let end = entry.endedAt {
            parts.append("ended \(end.formatted(date: .omitted, time: .shortened))")
        }
        if entry.startedAt != nil || entry.startedBy != nil {
            parts.append("started by \(clientAppLabel(entry.startedBy))")
        }
        if entry.endedAt != nil || entry.endedBy != nil {
            parts.append("ended by \(clientAppLabel(entry.endedBy))")
        }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private var subjectLine: some View {
        VStack(alignment: .leading, spacing: 2) {
            subjectTitle
            if !provenanceText.isEmpty {
                Text(provenanceText)
                    .font(DS.ui(DS.FontSize.sm))
                    .foregroundStyle(DS.muted)
                    .lineLimit(1)
            }
        }
    }

    @ViewBuilder
    private var subjectTitle: some View {
        if let pile = entry.pile {
            HStack(spacing: DS.Space.xs) {
                Button { router.navigate(to: .pile(id: pile.id)) } label: {
                    PileLabel(name: pile.name ?? "Pile")
                        .font(DS.ui(12)).foregroundStyle(DS.pile)
                        .padding(.horizontal, DS.Space.tagPadH)
                        .frame(height: DS.Space.tagHeight)
                        .background(DS.pileSoft)
                        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.pill))
                }
                .buttonStyle(DSButtonStyle(size: .labelOnly))
                if let work = entry.work {
                    Text("·").foregroundStyle(DS.muted)
                    workLink(work)
                }
            }
        } else if let work = entry.work {
            HStack(spacing: DS.Space.xs) {
                workLink(work)
            }
        } else {
            Text(entry.title?.isEmpty == false ? entry.title! : "Untitled")
                .font(DS.reading(DS.FontSize.md)).foregroundStyle(DS.ink).lineLimit(1)
        }
    }

    private func workLink(_ work: PopulatedRef) -> some View {
        Button { router.navigate(to: .work(id: work.id)) } label: {
            Text(work.name ?? "Work").italic()
                .font(DS.reading(DS.FontSize.md)).foregroundStyle(DS.ink).lineLimit(1)
        }
        .buttonStyle(DSButtonStyle(size: .labelOnly))
    }
}

private extension View {
    /// A large iOS title re-measures as the elapsed timer ticks
    /// and can visibly flash between presentations. Pinning the
    /// Timer title inline keeps one stable bar. macOS has no such
    /// display mode, so this is a no-op there.
    @ViewBuilder func inlineNavigationTitleOnIOS() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }
}
