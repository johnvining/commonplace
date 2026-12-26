import SwiftUI
import CommonplaceKit

/// Maintenance (web site/Maintenance.tsx): tasks run in order; a
/// dry run changes nothing, a real run confirms first. Job output
/// polls every second, unbounded, until the job leaves "running";
/// losing the job reads "Lost track of the job". Shift+D dry-runs
/// and Shift+R arms the next pending task (Enter confirms, Esc
/// cancels). Plain DS list — no List/NavigationLink rows.
struct MaintenanceView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.isKeyboardScopeActive) private var isActiveSection
    @State private var tasks: [MaintenanceItem]?
    @State private var jobs: [String: MaintenanceJob] = [:]
    @State private var confirming: String?
    @State private var loadFailed = false

    private var pendingCount: Int { tasks?.filter { $0.pending == true }.count ?? 0 }
    private var nextTask: MaintenanceItem? { tasks?.first { $0.pending == true } }

    private var subtitle: String {
        guard let tasks else { return "Loading…" }
        return pendingCount > 0
            ? "\(pendingCount) of \(tasks.count) tasks still to run, in this order"
            : "All tasks have been run"
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Maintenance").font(DS.ui(DS.FontSize.xxl, weight: .semibold))
                    Text(subtitle).font(DS.ui(12)).foregroundStyle(DS.muted)
                }
                .padding(.horizontal, DS.Space.contentMargin)
                .padding(.vertical, DS.Space.md)
                if tasks == nil && loadFailed {
                    HStack(spacing: DS.Space.sm) {
                        Text("Couldn't load tasks.").font(DS.ui(13)).foregroundStyle(DS.muted)
                        DSButton(title: "Retry") { Task { await load() } }
                    }
                    .padding(.horizontal, DS.Space.contentMargin)
                }
                ForEach(tasks ?? [], id: \.stableId) { task in
                    taskBlock(task)
                    Rectangle().fill(DS.hairline).frame(height: 1)
                        .padding(.horizontal, DS.Space.contentMargin)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .iosPullToRefresh { await load() }
        .navigationTitle("Maintenance")
        .keyboardShortcuts(.entityPage, actions: [
            ShortcutID.maintenanceDryRun: { dryRunNext() },
            ShortcutID.maintenanceRun: { armNext() },
            ShortcutID.maintenanceConfirm: { confirmArmed() },
            ShortcutID.maintenanceCancel: { confirming = nil },
        ])
        .task { await load() }
        // Silent 45s poll of the task list (#543/#544): the 1s
        // job poll owns a running job's output and reloads the
        // list when it finishes, so this cycle only runs while
        // no job is running and no run is being confirmed.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let topmost = router.currentStack.isEmpty
                    || router.currentStack.last == .maintenance
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: isActiveSection && topmost,
                        isEditing: jobs.values.contains { $0.status == "running" },
                        isConfirming: confirming != nil,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoad()
            }
        }
    }

    /// One silent cycle: publish only on change (canonical-JSON
    /// signature; MaintenanceItem is Codable, not Equatable).
    private func silentLoad() async {
        guard tasks != nil,
              let fresh = try? await state.client.maintenanceList()
        else { return }
        if silentShouldPublish(
            old: silentContentSignature(tasks ?? []),
            new: silentContentSignature(fresh)) {
            tasks = fresh
            loadFailed = false
            state.maintenancePending = fresh.filter { $0.pending == true }.count
        }
    }

    private func taskBlock(_ task: MaintenanceItem) -> some View {
        let job = jobs[task.id ?? ""]
        let running = job?.status == "running"
        let isNext = task.id != nil && task.id == nextTask?.id
        return VStack(alignment: .leading, spacing: DS.Space.xs) {
            HStack(alignment: .top, spacing: DS.Space.md) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(task.title ?? task.id ?? "")
                        .font(DS.ui(14, weight: .medium)).foregroundStyle(DS.ink)
                    Text(statusLine(task)).font(DS.ui(11)).foregroundStyle(DS.muted)
                }
                Spacer()
                if confirming == task.id {
                    HStack(spacing: 0) {
                        DSButton(title: "Confirm run", shortcut: "Enter", position: .left) {
                            run(task, dry: false)
                        }
                        DSButton(title: "Cancel", shortcut: "Esc", position: .right) {
                            confirming = nil
                        }
                    }
                } else {
                    HStack(spacing: 0) {
                        DSButton(title: "Dry run", shortcut: isNext ? "Shift+D" : nil,
                                 position: .left) { if !running { run(task, dry: true) } }
                            .disabled(running)
                        DSButton(title: "Run", shortcut: isNext ? "Shift+R" : nil,
                                 position: .right) { if !running { confirming = task.id } }
                            .disabled(running)
                    }
                }
            }
            if let d = task.description {
                Text(d).font(DS.ui(12)).foregroundStyle(DS.muted)
            }
            if let job {
                Text(maintenanceOutputHeader(dryRun: job.dryRun, status: job.status) + "\n"
                     + (job.output ?? []).joined(separator: "\n"))
                    .font(DS.mono(11))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(DS.Space.sm)
                    .background(DS.surface)
            }
        }
        .padding(.horizontal, DS.Space.contentMargin)
        .padding(.vertical, DS.Space.md)
    }

    /// "#376 · Ran 11/27/26, 3:04 PM · done" (web status line).
    private func statusLine(_ task: MaintenanceItem) -> String {
        var line = task.issue.map { "#\($0) · " } ?? ""
        if let run = task.lastRun {
            line += maintenanceLastRunLabel(
                status: run.status, ok: run.ok,
                startedAt: run.startedAt.map(Self.formatDate),
                finishedAt: run.finishedAt.map(Self.formatDate))
        } else {
            line += "Not run yet"
        }
        if task.pending != true { line += " · done" }
        return line
    }

    private static func formatDate(_ date: Date) -> String {
        date.formatted(date: .numeric, time: .shortened)
    }

    private func dryRunNext() {
        guard confirming == nil, let next = nextTask,
              jobs[next.id ?? ""]?.status != "running" else { return }
        run(next, dry: true)
    }

    private func armNext() {
        guard confirming == nil, let next = nextTask,
              jobs[next.id ?? ""]?.status != "running" else { return }
        confirming = next.id
    }

    private func confirmArmed() {
        guard let id = confirming, let task = tasks?.first(where: { $0.id == id }) else { return }
        run(task, dry: false)
    }

    private func load() async {
        do {
            let loaded = try await state.client.maintenanceList()
            tasks = loaded
            loadFailed = false
            state.maintenancePending = loaded.filter { $0.pending == true }.count
        } catch {
            // The toast carries the failure (error delegate); the
            // page keeps its last list, or offers Retry when empty.
            if tasks == nil { loadFailed = true }
        }
    }

    private func run(_ task: MaintenanceItem, dry: Bool) {
        guard let id = task.id else { return }
        confirming = nil
        jobs[id] = MaintenanceJob(status: "running", dryRun: dry, output: [])
        Task {
            do {
                let ref = try await state.client.runMaintenance(id: id, dryRun: dry)
                if let jobId = ref.jobId { poll(taskId: id, jobId: jobId) }
            } catch let error as APIError {
                await MainActor.run {
                    jobs[id] = MaintenanceJob(
                        status: "failed", dryRun: dry,
                        output: [Self.serverMessage(error) ?? "Could not start the task"])
                }
            }
        }
    }

    /// 1s unbounded poll (web): while the job runs, poll again;
    /// a lost job becomes a failed output, never an endless spin.
    private func poll(taskId: String, jobId: String) {
        Task {
            while true {
                do {
                    let job = try await state.client.maintenanceJob(id: jobId)
                    await MainActor.run { jobs[taskId] = job }
                    if job.status != "running" { break }
                } catch let error as APIError {
                    await MainActor.run {
                        jobs[taskId] = MaintenanceJob(
                            status: "failed", dryRun: jobs[taskId]?.dryRun,
                            output: [Self.serverMessage(error) ?? "Lost track of the job"])
                    }
                    break
                } catch {
                    await MainActor.run {
                        jobs[taskId] = MaintenanceJob(
                            status: "failed", dryRun: jobs[taskId]?.dryRun,
                            output: ["Lost track of the job"])
                    }
                    break
                }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
            await load()
        }
    }

    private static func serverMessage(_ error: APIError) -> String? {
        switch error {
        case .unauthorized(let m), .forbidden(let m), .notFound(let m),
             .clientError(_, let m), .serverError(_, let m):
            return m
        case .transport, .decoding:
            return nil
        }
    }
}

private extension MaintenanceItem {
    var stableId: String { id ?? title ?? "" }
}

/// Import (web site/Load.tsx): ONE format picker — Kindlescrape CSV
/// (default), Instapaper TSV, or a URL list — with the per-format
/// help text above it. Submitting clears the text box at once;
/// Ctrl+Enter submits, Cancel/Esc stops a URL run between lines;
/// progress reads done/total; failed rows link to any note made.
/// Time-entry CSV is a native extra and lives in its own section.
struct ImportView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @State private var format = "csv"
    @State private var text = ""
    @State private var importing = false
    @State private var progress: (done: Int, total: Int)?
    @State private var importError: String?
    @State private var notesImported: Int?
    @State private var failedRows: [TimeImportRow] = []
    @State private var cancelRequested = false
    @State private var timeText = ""
    @State private var timeReport: String?
    @State private var timeBusy = false
    /// Both import boxes are SwiftUI TextEditors, so a FocusState
    /// case per box plus one shield registration keeps plain
    /// letters typing instead of firing global shortcuts (#452).
    private enum EditorField: Hashable { case notes, time }
    @FocusState private var focusedEditor: EditorField?

    private var helpText: String {
        switch format {
        case "csv":
            return "author,title,text,workName,url,ideas,externalImageUrls,piles,year,page,take"
        case "instapaper":
            return "Paste TSV from the IFTTT Instapaper Google Sheet. Columns: Article, Text, Note Url, Image Url, Title.\nTo export: select all rows in Google Sheets and copy (Cmd+C), then paste here. Or use File → Download → Tab Separated Values (.tsv) and paste the file contents."
        default:
            return "One URL per line. Each URL creates a note with Title and URL set,\nand adds the pile \"Status: URL to Review\"."
        }
    }

    private var editorLabel: String {
        format == "csv" ? "Import CSV" : format == "instapaper" ? "Import Instapaper TSV" : "Import URLs"
    }

    private var statusText: String? {
        if importing, let progress { return "Importing… \(progress.done) / \(progress.total)" }
        if importing { return "Importing…" }
        if let importError { return importError }
        if let notesImported {
            return "\(notesImported) notes imported"
                + (failedRows.isEmpty ? "" : ", \(failedRows.count) with problems:")
        }
        return nil
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DS.Space.md) {
                Text(helpText)
                    .font(DS.mono(11)).foregroundStyle(DS.muted)
                    .textSelection(.enabled)
                // One picker (native segmented; the web's radios).
                // Full names: Kindlescrape Import (CSV) / Instapaper
                // (IFTTT Google Sheet TSV) / URL List (one per line).
                Picker("Import format", selection: $format) {
                    Text("CSV").tag("csv")
                    Text("Instapaper").tag("instapaper")
                    Text("URLs").tag("urls")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                VStack(alignment: .leading, spacing: DS.Space.xs) {
                    DSLabel(text: editorLabel, variant: .topLevel)
                    TextEditor(text: $text)
                        .font(DS.mono(12))
                        .focused($focusedEditor, equals: .notes)
                        .accessibilityIdentifier(A11yID.importNotesEditor)
                        .frame(minHeight: 160)
                        .overlay(RoundedRectangle(cornerRadius: DS.Radius.input)
                            .stroke(DS.hairline, lineWidth: 1))
                }
                HStack(spacing: DS.Space.sm) {
                    DSButton(title: "Submit", shortcut: "Ctrl+Enter", submit: true) { run() }
                        .disabled(importing)
                    if importing {
                        DSButton(title: "Cancel", shortcut: "Esc") { cancelRequested = true }
                    }
                    Spacer()
                }
                if let statusText {
                    Text(statusText).font(DS.ui(12))
                        .foregroundStyle(importError == nil ? DS.muted : DS.danger)
                }
                if !failedRows.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(failedRows.enumerated()), id: \.offset) { _, row in
                            HStack(spacing: 4) {
                                Text("Row \(row.row ?? 0): \(row.error ?? "")")
                                    .font(DS.ui(12))
                                if let id = row.id {
                                    Button("(note made)") { router.push(.note(id: id, editFirst: false)) }
                                        .buttonStyle(DSButtonStyle(size: .labelOnly))
                                        .font(DS.ui(12))
                                }
                            }
                        }
                    }
                }
                Rectangle().fill(DS.hairline).frame(height: 1)
                timeSection
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.md)
        }
        .navigationTitle("Import Notes")
        .keyboardTextInput(focusedEditor != nil)
        .keyboardShortcuts(.entityEdit, actions: [
            ShortcutID.entityImportDone: { if !importing { run() } },
            ShortcutID.entityExitEdit: { if importing { cancelRequested = true } },
        ])
    }

    /// Time CSV import — its own section, not a fourth format.
    private var timeSection: some View {
        VStack(alignment: .leading, spacing: DS.Space.xs) {
            DSLabel(text: "Import time entries (CSV)", variant: .topLevel)
            Text("date,kind,minutes,title,pile").font(DS.mono(11)).foregroundStyle(DS.muted)
            TextEditor(text: $timeText)
                .font(DS.mono(12))
                .focused($focusedEditor, equals: .time)
                .accessibilityIdentifier(A11yID.importTimeEditor)
                .frame(minHeight: 100)
                .overlay(RoundedRectangle(cornerRadius: DS.Radius.input)
                    .stroke(DS.hairline, lineWidth: 1))
            HStack {
                DSButton(title: timeBusy ? "Importing…" : "Import time") { runTime() }
                    .disabled(timeBusy || timeText.isEmpty)
                Spacer()
            }
            if let timeReport {
                Text(timeReport).font(DS.mono(11)).textSelection(.enabled)
            }
        }
    }

    private func run() {
        cancelRequested = false
        importing = true
        notesImported = nil
        failedRows = []
        importError = nil
        progress = nil
        // Clear-on-submit (web): the box empties before the call.
        let importText = text
        text = ""
        let chosenFormat = format
        Task {
            do {
                switch chosenFormat {
                case "csv":
                    showResult(try await state.client.importNotesCsv(importText))
                case "instapaper":
                    showResult(try await state.client.importNotesInstapaper(importText))
                default:
                    try await importUrls(importText)
                }
            } catch let error as APIError {
                await MainActor.run {
                    if case .clientError(let status, _) = error, status == 413 {
                        importError = "The import text is too large. Try splitting it into smaller batches."
                    } else if case .serverError(let status, _) = error, status == 413 {
                        importError = "The import text is too large. Try splitting it into smaller batches."
                    } else {
                        importError = "Import failed. Check that the format matches the selected import type."
                    }
                }
            } catch {
                await MainActor.run {
                    importError = "Import failed. Check that the format matches the selected import type."
                }
            }
            await MainActor.run { importing = false; progress = nil }
        }
    }

    private func showResult(_ result: TimeImportResult) {
        Task { @MainActor in
            notesImported = result.imported ?? 0
            failedRows = (result.rows ?? []).filter { $0.ok == false }
        }
    }

    /// Client-side URL list import (web importUrlsAsNotes): one
    /// note per line under "Status: URL to Review", https://
    /// prepended to bare hosts, progress + cancel between lines.
    private func importUrls(_ list: String) async throws {
        let lines = list.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        var pileId: String?
        if let found = try? await state.client.autocompletePiles("Status: URL to Review")
            .first(where: { $0.name?.lowercased() == "status: url to review" }) {
            pileId = found._id
        }
        if pileId == nil {
            pileId = (try? await state.client.createPile(name: "Status: URL to Review"))?._id
        }
        var imported = 0
        for line in lines {
            if cancelRequested { break }
            await MainActor.run { progress = (imported, lines.count) }
            guard let url = importURLLine(line) else { continue }
            let note = try await state.client.createNote(title: url, work: nil)
            guard let noteId = note._id else { continue }
            _ = try await state.client.updateNote(id: noteId, NoteUpdate(title: url, url: url))
            if let pileId { _ = try? await state.client.addPileToNote(noteId: noteId, pileId: pileId) }
            imported += 1
        }
        await MainActor.run { notesImported = imported; progress = nil }
    }

    private func runTime() {
        timeBusy = true
        let csv = timeText
        timeText = ""
        Task {
            do {
                let result = try await state.client.importTimeEntries(parseTimeCsv(csv))
                await MainActor.run { timeReport = describeResult(result); timeBusy = false }
            } catch let error as APIError {
                await MainActor.run {
                    if case .clientError(let status, _) = error, status == 413 {
                        timeReport = "The import text is too large. Try splitting it into smaller batches."
                    } else {
                        timeReport = "Import failed. Check that the format matches the selected import type."
                    }
                    timeBusy = false
                }
            } catch {
                await MainActor.run { timeReport = "Import failed."; timeBusy = false }
            }
        }
    }

    private func describeResult(_ r: TimeImportResult) -> String {
        var s = "Imported \(r.imported ?? 0)"
        let failed = (r.rows ?? []).filter { $0.ok == false }
        if !failed.isEmpty {
            s += ", \(failed.count) with problems:"
            for row in failed {
                s += "\n  row \(row.row ?? 0): \(row.error ?? "")"
            }
        }
        return s
    }

    private func parseTimeCsv(_ csv: String) -> [TimeEntryBody] {
        let lines = csv.split(whereSeparator: \.isNewline).map(String.init)
        guard let header = lines.first else { return [] }
        let cols = header.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        func idx(_ name: String) -> Int? { cols.firstIndex(of: name) }
        return lines.dropFirst().compactMap { line in
            let cells = splitCsvLine(line)
            func cell(_ name: String) -> String {
                guard let i = idx(name), i < cells.count else { return "" }
                return cells[i].trimmingCharacters(in: .whitespaces)
            }
            let pile = cell("pile")
            return TimeEntryBody(
                title: cell("title").isEmpty ? nil : cell("title"),
                pile: pile.isEmpty ? nil : pile,
                kind: cell("kind"), minutes: Int(cell("minutes")), date: cell("date"))
        }
    }

    private func splitCsvLine(_ line: String) -> [String] {
        var out: [String] = []
        var field = ""
        var quoted = false
        let chars = Array(line)
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if quoted {
                if c == "\"" {
                    if i + 1 < chars.count, chars[i + 1] == "\"" { field.append("\""); i += 1 }
                    else { quoted = false }
                } else { field.append(c) }
            } else if c == "\"" { quoted = true }
            else if c == "," { out.append(field); field = "" }
            else { field.append(c) }
            i += 1
        }
        out.append(field)
        return out
    }
}
