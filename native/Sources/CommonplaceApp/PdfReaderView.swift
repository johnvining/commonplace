import CommonplaceKit
import PDFKit
import SwiftUI
#if os(macOS)
import AppKit
#endif

/// Native PDF surface (#476/#478): PDFKit rendering with
/// server-side highlight/ink overlays, find, outline, zoom, PDF
/// switching, and reading-position sync (#488/#489).
///
/// With no requested page, open resumes from the newer of the
/// server position and this device's stamped local copy. A
/// requested page is a deep link: it wins over the resume spot.
struct PdfReaderView: View {
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    let pdfId: String
    var page: Int?
    var title: String?
    var workId: String?
    var highlightId: String?

    @State private var activePdfId = ""
    @State private var requestedPage: Int?? = nil
    @State private var document: PDFDocument?
    /// Untouched downloaded bytes on disk for Original
    /// (the in-reader document has baked annotations stripped).
    @State private var originalFileURL: URL?
    @State private var loadError: String?
    @State private var currentPage = 1
    @State private var initialPage = 1
    @State private var resumedPage = 0
    @State private var pageCount = 0
    @State private var hasTextLayer = true
    @State private var pageCommand: PdfViewCommand?
    @State private var highlights: [PdfHighlight] = []
    @State private var pdfRecord: APIClient.PdfFileItem?
    @State private var attachedPdfs: [APIClient.PdfFileItem] = []
    @State private var resolvedWorkId: String?
    @State private var mode: PdfInteractionMode = .select
    @State private var findQuery = ""
    @State private var findMatches: [PdfFindMatch] = []
    @State private var findIndex = 0
    @State private var findOpen = false
    @State private var outlineItems: [PdfOutlineItem] = []
    @State private var showOutline = false
    @State private var showHighlights = false
    @State private var selectedHighlight: PdfHighlight?
    @State private var activeHighlight: PdfHighlight?
    @State private var activeIsNew = false
    @State private var editorTake = ""
    @State private var editorQuote = ""
    @State private var editorIdeas: [PickOption] = []
    @State private var editorPiles: [PickOption] = []
    @State private var editorBusy = false
    @State private var editorError: String?
    @State private var takeSaveTask: Task<Void, Never>?
    @State private var quoteSaveTask: Task<Void, Never>?
    @State private var creatingHighlight = false
    @State private var lastSelectionSignature = ""
    @State private var lastSelectionAt = Date.distantPast
    @State private var pinnedNote: PinnedPdfNote?
    @State private var statusMessage: String?
    @State private var ocrPreviewRect: PdfRect?
    @State private var ocrBusy = false
    @State private var inkPreviewStroke: PdfStroke?
    @State private var inkPreviewPage: Int?
    @State private var inkSessionId: String?
    @State private var inkSessionPage: Int?
    @State private var inkCreating = false
    @State private var inkQueued: [PdfStroke] = []
    @State private var pendingPosition: PdfReadingPosition?
    @State private var pendingPositionPdfId: String?
    @State private var positionSaveTask: Task<Void, Never>?
    @State private var programmaticPage: Int?
    @State private var lastFraction: Double?
    @State private var suppressPositionSaveUntil: Date?

    private var activeId: String { activePdfId.isEmpty ? pdfId : activePdfId }
    private var headerTitle: String {
        pdfRecord?.filename ?? title ?? "PDF"
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "doc.text")
                    .font(DS.ui(13)).foregroundStyle(DS.muted)
                Text(headerTitle)
                    .font(DS.ui(DS.FontSize.md, weight: .semibold))
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
                Spacer()
                if pageCount > 0 {
                    Text("p. \(currentPage) of \(pageCount)")
                        .font(DS.ui(12)).foregroundStyle(DS.muted).tabularDigits()
                }
                Button("Done") {
                    flushPendingPosition()
                    dismiss()
                }
                    .font(DS.ui(DS.FontSize.md))
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)

            Rectangle().fill(DS.hairline).frame(height: 1)
            if document != nil { controlsBar }

            if let loadError {
                LoadStateView(state: .error(loadError), retry: { Task { await load() } })
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
            } else if let document {
                if resumedPage > 1 {
                    HStack(spacing: 8) {
                        Text("Resumed at page \(resumedPage).")
                            .font(DS.ui(12)).foregroundStyle(DS.muted)
                        Button("Start over") { startOver() }
                            .font(DS.ui(12))
                        Button("Dismiss") { resumedPage = 0 }
                            .font(DS.ui(12))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
                    Rectangle().fill(DS.hairline).frame(height: 1)
                }
                if !hasTextLayer {
                    Text("This PDF has no text layer (scanned pages). Use OCR mode and drag a rectangle to create a searchable note from a region.")
                        .font(DS.ui(12)).foregroundStyle(DS.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                    Rectangle().fill(DS.hairline).frame(height: 1)
                }
                PdfKitView(
                    document: document,
                    initialPage: initialPage,
                    pageCommand: pageCommand,
                    highlights: highlights,
                    selectedHighlightId: selectedHighlight?._id,
                    previewHighlight: previewHighlight,
                    mode: mode,
                    onPageChange: recordPageChange,
                    onSelection: handleSelection,
                    onTap: handleTap,
                    onDrag: handleDrag,
                    onFraction: noteScrollFraction)
            } else {
                LoadStateView(state: .loading)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
            }
        }
        .background(DS.background)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 0) {
                if let statusMessage {
                    Text(statusMessage)
                        .font(DS.ui(DS.FontSize.sm))
                        .foregroundStyle(DS.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                        .background(DS.surface)
                }
                if activeHighlight != nil { editorBar }
            }
        }
        .task { await load() }
        // Silent 45s poll (#543/#544): PDF highlights/metadata
        // made elsewhere publish only on change. The reading
        // position is never adopted from a poll (own paging
        // writes it; resume stays a load-time decision).
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: scenePhase == .active,
                        isEditing: activeHighlight != nil || editorBusy
                            || creatingHighlight || mode != .select,
                        isPicking: showOutline || showHighlights,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentRefreshHighlights()
            }
        }
        .onDisappear { flushPendingPosition() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background || phase == .inactive {
                flushPendingPosition()
            }
        }
        .sheet(isPresented: $showOutline) { outlineSheet }
        .sheet(isPresented: $showHighlights) { highlightsSheet }
        .onChange(of: mode) { _, newMode in
            if newMode != .ink {
                inkSessionId = nil
                inkSessionPage = nil
                inkPreviewStroke = nil
                inkPreviewPage = nil
            }
            if newMode != .ocr { ocrPreviewRect = nil }
        }
        .onChange(of: editorTake) { _, _ in scheduleTakeSave() }
        .onChange(of: editorQuote) { _, _ in scheduleQuoteSave() }
        .modifier(PdfExitCommandModifier {
            if mode == .ink {
                inkSessionId = nil
                inkSessionPage = nil
                mode = .select
            } else if activeHighlight != nil {
                closeEditor()
            }
        })
    }

    /// One silent cycle: highlights (and the record's counts)
    /// publish only on change; a selected highlight remaps by
    /// id or clears if another client deleted it.
    private func silentRefreshHighlights() async {
        let id = activeId
        guard document != nil,
              let fresh = try? await state.client.pdfHighlights(id: id),
              id == activeId
        else { return }
        if silentShouldPublish(old: highlights, new: fresh) {
            highlights = fresh
            if let selected = selectedHighlight {
                selectedHighlight = fresh.first { $0._id == selected._id }
            }
        }
        if let record = try? await state.client.pdf(id: id), id == activeId,
           silentShouldPublish(
            old: silentContentSignature(pdfRecord),
            new: silentContentSignature(record)) {
            // Keep the locally-synced reading position; only
            // metadata (counts, works) is adopted.
            var merged = record
            merged.readingPosition = pdfRecord?.readingPosition
            pdfRecord = merged
        }
    }

    /// The downloaded bytes, untouched, in a per-PDF temp
    /// folder under the record's filename so Original opens
    /// and shares with the right name. Nil on any write
    /// failure (Original just stays unavailable).
    private static func writeOriginalTemp(
        data: Data, pdfId: String, filename: String
    ) -> URL? {
        let safeName = filename
            .components(separatedBy: CharacterSet(charactersIn: "/:"))
            .joined(separator: "-")
        let name = safeName.lowercased().hasSuffix(".pdf") ? safeName : "document.pdf"
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("pdf-originals", isDirectory: true)
            .appendingPathComponent(pdfId, isDirectory: true)
        let url = dir.appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(
                at: dir, withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }

    private func load() async {
        loadError = nil
        originalFileURL = nil
        if activePdfId.isEmpty { activePdfId = pdfId }
        if requestedPage == nil { requestedPage = .some(page) }
        let id = activeId
        let requested = requestedPage ?? nil
        do {
            async let fileData = state.client.pdfFileData(id: id)
            async let serverPosition = fetchServerPosition(id: id, requestedPage: requested)
            async let recordResult = try? state.client.pdf(id: id)
            async let highlightResult = try? state.client.pdfHighlights(id: id)
            let data = try await fileData
            guard id == activeId else { return }
            guard let doc = PDFDocument(data: data) else {
                loadError = "That file is not a readable PDF."
                return
            }
            stripBakedAnnotations(doc)
            let count = max(doc.pageCount, 1)
            pageCount = count
            if let record = await recordResult {
                pdfRecord = record
                resolvedWorkId = workId ?? record.works?.first
            }
            originalFileURL = Self.writeOriginalTemp(
                data: data, pdfId: id,
                filename: pdfRecord?.filename ?? title ?? "document.pdf")
            if let saved = await highlightResult {
                highlights = saved
                // A Show in PDF deep link lands with its mark
                // selected, but does not open the editor over it.
                selectedHighlight = highlightId.flatMap { id in
                    saved.first { $0._id == id }
                }
            }
            if let resolvedWorkId {
                attachedPdfs = (try? await state.client.pdfsForWork(id: resolvedWorkId)) ?? []
            }
            guard id == activeId else { return }
            if let page = requested {
                // A deep link wins over resume. Its first page
                // notification is real navigation, so it saves.
                initialPage = PdfReadingPositionSync.clampPage(page, pageCount: count)
                currentPage = initialPage
                resumedPage = 0
                programmaticPage = nil
                suppressPositionSaveUntil = nil
                savePosition(page: initialPage, id: id)
            } else {
                let local = PdfReadingPositionSync.parseStoredPosition(
                    UserDefaults.standard.string(forKey: Self.positionDefaultsKey(id)),
                    pageCount: count)
                let choice = PdfReadingPositionSync.chooseResumePosition(
                    local: local, server: await serverPosition, pageCount: count)
                initialPage = choice.page
                currentPage = choice.page
                resumedPage = choice.page > 1 ? choice.page : 0
                if let position = choice.position {
                    storeLocalPosition(position, id: id)
                    programmaticPage = position.page
                    if let fraction = choice.fraction, fraction > 0.001 {
                        // Exact spot inside the page (#647), a
                        // beat after the document lands.
                        let page = position.page
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                            issueCommand(.resume(page: page, fraction: fraction))
                        }
                    }
                    suppressPositionSaveUntil = Date().addingTimeInterval(1.5)
                    if choice.pushLocal {
                        let client = state.client
                        Task {
                            _ = try? await client.updatePdfReadingPosition(
                                id: id, position: position)
                        }
                    }
                }
            }
            document = doc
            outlineItems = Self.flattenOutline(doc.outlineRoot, document: doc)
            hasTextLayer = (0..<min(doc.pageCount, 5)).contains { i in
                !(doc.page(at: i)?.string ?? "")
                    .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
        } catch {
            loadError = "Could not load the PDF: \(describe(error))"
        }
    }

    private func fetchServerPosition(
        id: String, requestedPage: Int?
    ) async -> PdfReadingPosition? {
        guard requestedPage == nil else { return nil }
        return try? await state.client.pdfReadingPosition(id: id)
    }

    private static func positionDefaultsKey(_ pdfId: String) -> String {
        "commonplace-pdf-position:\(pdfId)"
    }

    private func storeLocalPosition(_ position: PdfReadingPosition, id: String? = nil) {
        UserDefaults.standard.set(
            PdfReadingPositionSync.serializePosition(position),
            forKey: Self.positionDefaultsKey(id ?? activeId))
    }

    private func stripBakedAnnotations(_ doc: PDFDocument) {
        for index in 0..<doc.pageCount {
            guard let pdfPage = doc.page(at: index) else { continue }
            for annotation in pdfPage.annotations {
                pdfPage.removeAnnotation(annotation)
            }
        }
    }

    private static func flattenOutline(
        _ node: PDFOutline?, document: PDFDocument, depth: Int = 0
    ) -> [PdfOutlineItem] {
        guard let node else { return [] }
        var items: [PdfOutlineItem] = []
        for childIndex in 0..<node.numberOfChildren {
            guard let child = node.child(at: childIndex) else { continue }
            let page = child.destination?.page.map { document.index(for: $0) + 1 } ?? 1
            items.append(PdfOutlineItem(
                id: "\(depth)-\(childIndex)-\(page)-\(child.label ?? "")",
                label: child.label ?? "Page \(page)", page: page, depth: depth))
            items += flattenOutline(child, document: document, depth: depth + 1)
        }
        return items
    }

    /// Within-page movement (#647): keep the device-local
    /// exact spot fresh. Local storage only — the server
    /// position keeps the page, and saving never re-stamps
    /// the canonical position from a scroll sample alone.
    private func noteScrollFraction(page: Int, fraction: Double) {
        guard page == currentPage, document != nil else { return }
        let clamped = min(1, max(0, fraction))
        if let lastFraction, abs(lastFraction - clamped) < 0.004 { return }
        lastFraction = clamped
        storeLocalPosition(
            PdfReadingPosition(page: page, updatedAt: Date(),
                               fraction: clamped),
            id: activeId)
    }

    private func recordPageChange(_ newPage: Int) {
        let clamped = PdfReadingPositionSync.clampPage(newPage, pageCount: pageCount)
        currentPage = clamped
        guard document != nil else { return }
        if let programmaticPage, programmaticPage == clamped,
           let suppressPositionSaveUntil, Date() < suppressPositionSaveUntil {
            return
        }
        savePosition(page: clamped)
    }

    private func savePosition(page: Int, id: String? = nil) {
        lastFraction = 0
        let position = PdfReadingPosition(page: page, updatedAt: Date(),
                                          fraction: 0)
        let targetId = id ?? activeId
        storeLocalPosition(position, id: targetId)
        pendingPosition = position
        pendingPositionPdfId = targetId
        positionSaveTask?.cancel()
        positionSaveTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 800_000_000)
            guard !Task.isCancelled else { return }
            flushPendingPosition()
        }
    }

    private func flushPendingPosition() {
        guard let position = pendingPosition else { return }
        let targetId = pendingPositionPdfId ?? activeId
        pendingPosition = nil
        pendingPositionPdfId = nil
        positionSaveTask?.cancel()
        positionSaveTask = nil
        let client = state.client
        Task {
            _ = try? await client.updatePdfReadingPosition(
                id: targetId, position: position)
        }
    }

    private func startOver() {
        resumedPage = 0
        programmaticPage = nil
        suppressPositionSaveUntil = nil
        currentPage = 1
        goToPage(1)
        savePosition(page: 1)
        flushPendingPosition()
    }

    private func issueCommand(_ kind: PdfViewCommand.Kind) {
        pageCommand = PdfViewCommand(
            kind: kind, sequence: (pageCommand?.sequence ?? 0) + 1)
    }

    private func goToPage(_ target: Int) {
        issueCommand(.page(min(max(target, 1), max(pageCount, 1))))
    }

    private func switchPdf(to id: String) {
        guard id != activeId else { return }
        flushPendingPosition()
        activePdfId = id
        requestedPage = .some(nil)
        document = nil
        highlights = []
        selectedHighlight = nil
        pdfRecord = attachedPdfs.first { $0.id == id }
        mode = .select
        Task { await load() }
    }

    private var previewHighlight: PdfHighlight? {
        if let stroke = inkPreviewStroke, let page = inkPreviewPage {
            return PdfHighlight(
                _id: "preview-ink", page: page,
                rects: [strokeBoundsRect([stroke])], quote: "", kind: "ink",
                strokes: [stroke])
        }
        if let rect = ocrPreviewRect {
            return PdfHighlight(
                _id: "preview-ocr", page: currentPage, rects: [rect],
                quote: "", kind: "ocr")
        }
        return nil
    }

    private func handleSelection(_ selection: PDFSelection?) {
        guard mode == .select, let document, let selection,
              let rawQuote = selection.string else { return }
        let quote = cleanPdfQuote(rawQuote)
        guard !quote.isEmpty, let firstPage = selection.pages.first else { return }
        let page = document.index(for: firstPage) + 1
        let pageBounds = firstPage.bounds(for: .cropBox)
        let rawRects = selection.selectionsByLine().compactMap { line -> PdfRect? in
            guard line.pages.first === firstPage else { return nil }
            let rect = normalizedPdfRect(line.bounds(for: firstPage), pageBounds: pageBounds)
            return rect.w >= 0.002 && rect.h >= 0.002 ? rect : nil
        }
        let rects = mergeLineRects(dropStrayRects(rawRects))
        guard !rects.isEmpty else { return }
        let signature = "\(page)|\(quote)|\(rects.map { "\($0.x),\($0.y),\($0.w),\($0.h)" }.joined(separator: ";"))"
        let now = Date()
        if signature == lastSelectionSignature, now.timeIntervalSince(lastSelectionAt) < 3 {
            return
        }
        lastSelectionSignature = signature
        lastSelectionAt = now
        if let existing = highlights.first(where: {
            $0.page == page && $0.quote == quote
                && $0.rects.contains { a in rects.contains { b in
                    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
                } }
        }), pinnedNote == nil || existing.note == pinnedNote?.noteId {
            openEditor(existing, isNew: false)
            return
        }
        Task { await createTextHighlight(page: page, rects: rects, quote: quote) }
    }

    private func handleTap(page: Int, point: PdfPoint) {
        guard mode == .select else { return }
        if let hit = highlightAtPoint(highlights, page: page, x: point.x, y: point.y) {
            openEditor(hit, isNew: false)
        }
    }

    private func handleDrag(_ event: PdfDragEvent) {
        switch event.mode {
        case .select:
            return
        case .ink:
            let points = simplifyStroke(event.points)
            if event.phase == .cancelled {
                inkPreviewStroke = nil
                inkPreviewPage = nil
                return
            }
            inkPreviewPage = event.page
            inkPreviewStroke = PdfStroke(points: points, width: inkStrokeWidth)
            if event.phase == .ended {
                let stroke = inkPreviewStroke
                inkPreviewStroke = nil
                inkPreviewPage = nil
                if let stroke { Task { await finishInkStroke(stroke, page: event.page) } }
            }
        case .ocr:
            guard let first = event.points.first, let last = event.points.last else { return }
            let rect = PdfRect(
                x: min(first.x, last.x), y: min(first.y, last.y),
                w: abs(last.x - first.x), h: abs(last.y - first.y))
            if event.phase == .cancelled {
                ocrPreviewRect = nil
                return
            }
            ocrPreviewRect = rect
            currentPage = event.page
            if event.phase == .ended {
                ocrPreviewRect = nil
                if rect.w >= 0.002, rect.h >= 0.002 {
                    Task { await captureOcr(page: event.page, rect: rect) }
                }
            }
        }
    }

    private func openEditor(_ highlight: PdfHighlight, isNew: Bool) {
        selectedHighlight = highlight
        activeHighlight = highlight
        activeIsNew = isNew
        editorTake = highlight.take ?? ""
        editorQuote = highlight.quote
        editorIdeas = (highlight.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        editorPiles = (highlight.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        editorError = nil
    }

    private func closeEditor(endInkSession: Bool = true) {
        if endInkSession {
            inkSessionId = nil
            inkSessionPage = nil
        }
        activeHighlight = nil
        selectedHighlight = nil
        activeIsNew = false
        editorError = nil
    }

    private func replaceHighlight(_ highlight: PdfHighlight) {
        highlights.removeAll { $0._id == highlight._id }
        highlights.append(highlight)
        highlights.sort { ($0.page, $0.piece ?? 0) < ($1.page, $1.piece ?? 0) }
        if selectedHighlight?._id == highlight._id { selectedHighlight = highlight }
        if activeHighlight?._id == highlight._id { activeHighlight = highlight }
    }

    private func createTextHighlight(page: Int, rects: [PdfRect], quote: String) async {
        guard !creatingHighlight else { return }
        creatingHighlight = true
        defer { creatingHighlight = false }
        let temp = PdfHighlight(
            _id: "temp-\(Date().timeIntervalSince1970)", page: page,
            rects: rects, quote: quote, kind: "text")
        highlights.append(temp)
        let pin = pinnedNote
        var appended: (text: String, appended: String)?
        do {
            let result: APIClient.PdfHighlightCreateResult
            if let pin {
                let next = appendPieceText(
                    current: pin.text, quote: quote, page: page,
                    previousPage: pin.pieces.last?.page)
                appended = next
                _ = try await state.client.updateNote(
                    id: pin.noteId, NoteUpdate(text: next.text))
                result = try await state.client.createPdfHighlight(
                    id: activeId,
                    .init(
                        page: page, rects: rects, quote: quote,
                        workId: resolvedWorkId, noteId: pin.noteId,
                        piece: pin.pieces.count))
            } else {
                result = try await state.client.createPdfHighlight(
                    id: activeId,
                    .init(page: page, rects: rects, quote: quote, workId: resolvedWorkId))
            }
            guard let saved = result.highlight else { throw APIError.decoding("Highlight was not saved") }
            highlights.removeAll { $0._id == temp._id }
            replaceHighlight(saved)
            if let pin, let appended {
                pinnedNote = PinnedPdfNote(
                    noteId: pin.noteId, text: appended.text,
                    pieces: pin.pieces + [PinPiece(
                        highlightId: saved.id, page: page, quote: quote,
                        kind: "text", appended: appended.appended)])
            }
            openEditor(saved, isNew: result.existed != true)
        } catch {
            highlights.removeAll { $0._id == temp._id }
            if let pin, appended != nil {
                _ = try? await state.client.updateNote(
                    id: pin.noteId, NoteUpdate(text: pin.text))
            }
            statusMessage = "Could not save highlight: \(describe(error))"
        }
    }

    private func finishInkStroke(_ stroke: PdfStroke, page: Int) async {
        guard isUsableInkStroke(stroke) else { return }
        if inkCreating {
            inkQueued.append(stroke)
            if let tempIndex = highlights.firstIndex(where: { $0._id?.hasPrefix("temp-ink") == true }) {
                var temp = highlights[tempIndex]
                temp.strokes = (temp.strokes ?? []) + [stroke]
                temp.rects = [strokeBoundsRect(temp.strokes ?? [])]
                highlights[tempIndex] = temp
            }
            return
        }
        if let sessionId = inkSessionId, inkSessionPage == page {
            await appendInkStrokes(highlightId: sessionId, added: [stroke])
            return
        }
        inkCreating = true
        inkQueued = []
        let temp = PdfHighlight(
            _id: "temp-ink-\(Date().timeIntervalSince1970)", page: page,
            rects: [strokeBoundsRect([stroke])], quote: "", kind: "ink", strokes: [stroke])
        highlights.append(temp)
        let pin = pinnedNote
        do {
            let result = try await state.client.createPdfHighlight(
                id: activeId,
                .init(
                    page: page, rects: temp.rects, quote: "", workId: resolvedWorkId,
                    kind: "ink", strokes: [stroke], noteId: pin?.noteId,
                    piece: pin?.pieces.count))
            guard let saved = result.highlight else { throw APIError.decoding("Freehand mark was not saved") }
            let queued = inkQueued
            inkQueued = []
            var merged = saved
            if !queued.isEmpty {
                merged.strokes = (saved.strokes ?? [stroke]) + queued
                merged.rects = [strokeBoundsRect(merged.strokes ?? [])]
            }
            highlights.removeAll { $0._id == temp._id }
            replaceHighlight(merged)
            inkSessionId = saved._id
            inkSessionPage = page
            if let pin {
                pinnedNote = PinnedPdfNote(
                    noteId: pin.noteId, text: pin.text,
                    pieces: pin.pieces + [PinPiece(
                        highlightId: saved.id, page: page, quote: "",
                        kind: "ink", appended: "")])
            }
            openEditor(merged, isNew: true)
            if !queued.isEmpty, let id = saved._id, let strokes = merged.strokes {
                _ = try? await state.client.updatePdfHighlightStrokes(
                    id: activeId, highlightId: id, strokes: strokes)
            }
        } catch {
            highlights.removeAll { $0._id == temp._id }
            statusMessage = "Could not save freehand mark: \(describe(error))"
        }
        inkCreating = false
    }

    private func appendInkStrokes(highlightId: String, added: [PdfStroke]) async {
        guard let index = highlights.firstIndex(where: { $0._id == highlightId }) else { return }
        let previous = highlights[index]
        var updated = previous
        updated.strokes = (previous.strokes ?? []) + added
        updated.rects = [strokeBoundsRect(updated.strokes ?? [])]
        highlights[index] = updated
        if activeHighlight?._id == highlightId { activeHighlight = updated }
        do {
            _ = try await state.client.updatePdfHighlightStrokes(
                id: activeId, highlightId: highlightId, strokes: updated.strokes ?? [])
        } catch {
            if let current = highlights.firstIndex(where: { $0._id == highlightId }) {
                highlights[current] = previous
            }
            statusMessage = "Could not grow freehand mark: \(describe(error))"
        }
    }

    private var editorBar: some View {
        VStack(alignment: .leading, spacing: DS.Space.sm) {
            if let active = activeHighlight {
                HStack(spacing: DS.Space.sm) {
                    Text(active.kind == "ink" ? "Freehand mark" : active.quote)
                        .font(DS.ui(DS.FontSize.sm, weight: .semibold))
                        .foregroundStyle(DS.ink)
                        .lineLimit(2)
                    Spacer()
                    Button(pinnedNote?.noteId == active.note ? "Pinned" : "Pin") {
                        Task { await pinActiveNote() }
                    }
                    Button(activeIsNew ? "Undo" : "Delete", role: .destructive) {
                        Task { await deleteActiveHighlight() }
                    }
                    .keyboardShortcut("z", modifiers: .command)
                    Button("Done") { closeEditor() }
                }
                if active.kind == "ocr" {
                    HStack(spacing: DS.Space.sm) {
                        TextField("OCR text", text: $editorQuote, axis: .vertical)
                            .textFieldStyle(.roundedBorder)
                            .lineLimit(1...4)
                        Button("Retry OCR") { Task { await retryOcr() } }
                            .disabled(ocrBusy)
                    }
                }
                TextField("Take / marginalia", text: $editorTake, axis: .vertical)
                    .textFieldStyle(.roundedBorder)
                    .lineLimit(1...4)
                PillEditor(
                    placeholder: "Add an idea…", tint: DS.accentSoft, selected: $editorIdeas,
                    load: { q in
                        let ideas: [Idea] = (try? await state.client.autocompleteIdeas(q)) ?? []
                        return ideas.compactMap { idea in
                            idea._id.map { PickOption(id: $0, name: idea.name ?? "") }
                        }
                    },
                    onAdd: { opt in
                        Task { await linkIdea(opt, create: false) }
                    },
                    onRemove: { opt in
                        Task { await unlinkIdea(opt) }
                    },
                    onCreateNew: { name in Task { await linkIdea(PickOption(id: "", name: name), create: true) } })
                PillEditor(
                    placeholder: "Add a pile…", tint: DS.pileSoft, selected: $editorPiles,
                    load: { q in
                        let piles: [Pile] = (try? await state.client.autocompletePiles(q)) ?? []
                        return piles.compactMap { pile in
                            pile._id.map { PickOption(id: $0, name: pile.name ?? "") }
                        }
                    },
                    onAdd: { opt in
                        Task { await linkPile(opt, create: false) }
                    },
                    onRemove: { opt in
                        Task { await unlinkPile(opt) }
                    },
                    onCreateNew: { name in Task { await linkPile(PickOption(id: "", name: name), create: true) } },
                    pileLabels: true)
                if let editorError {
                    Text(editorError).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger)
                }
                if editorBusy || ocrBusy { ProgressView().controlSize(.small) }
            }
        }
        .padding(DS.Space.lg)
        .background(DS.surface)
        .overlay(Rectangle().fill(DS.hairline).frame(height: 1), alignment: .top)
    }

    private func scheduleTakeSave() {
        guard let active = activeHighlight, let noteId = active.note, !noteId.isEmpty else { return }
        takeSaveTask?.cancel()
        let value = editorTake.trimmingCharacters(in: .whitespacesAndNewlines)
        takeSaveTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 600_000_000)
            guard !Task.isCancelled else { return }
            do {
                _ = try await state.client.updateNote(id: noteId, NoteUpdate(take: value))
                if let index = highlights.firstIndex(where: { $0._id == active._id }) {
                    highlights[index].take = value
                }
            } catch {
                editorError = "Could not save take: \(describe(error))"
            }
        }
    }

    private func scheduleQuoteSave() {
        guard let active = activeHighlight, active.kind == "ocr",
              let highlightId = active._id, let noteId = active.note else { return }
        quoteSaveTask?.cancel()
        let value = editorQuote.trimmingCharacters(in: .whitespacesAndNewlines)
        quoteSaveTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 600_000_000)
            guard !Task.isCancelled else { return }
            do {
                _ = try await state.client.updatePdfHighlightQuote(
                    id: activeId, highlightId: highlightId, quote: value)
                if pinnedNote?.noteId != noteId {
                    _ = try await state.client.updateNote(id: noteId, NoteUpdate(text: value))
                }
                if let index = highlights.firstIndex(where: { $0._id == highlightId }) {
                    highlights[index].quote = value
                }
            } catch {
                editorError = "Could not save OCR text: \(describe(error))"
            }
        }
    }

    private func refreshEditorLinks(from note: Note) {
        if let ideas = note.ideas {
            editorIdeas = ideas.map { PickOption(id: $0.id, name: $0.name ?? "") }
        }
        if let piles = note.piles {
            editorPiles = piles.map { PickOption(id: $0.id, name: $0.name ?? "") }
        }
        if let active = activeHighlight, let index = highlights.firstIndex(where: { $0._id == active._id }) {
            highlights[index].ideas = note.ideas
            highlights[index].piles = note.piles
        }
    }

    private func linkIdea(_ option: PickOption, create: Bool) async {
        guard let noteId = activeHighlight?.note else { return }
        do {
            let note = create
                ? try await state.client.createIdeaForNote(noteId: noteId, name: option.name)
                : try await state.client.addIdeaToNote(noteId: noteId, ideaId: option.id)
            refreshEditorLinks(from: note)
        } catch { editorError = describe(error) }
    }

    private func unlinkIdea(_ option: PickOption) async {
        guard let noteId = activeHighlight?.note else { return }
        do { refreshEditorLinks(from: try await state.client.removeIdeaFromNote(noteId: noteId, ideaId: option.id)) }
        catch { editorError = describe(error) }
    }

    private func linkPile(_ option: PickOption, create: Bool) async {
        guard let noteId = activeHighlight?.note else { return }
        do {
            let note = create
                ? try await state.client.createPileForNote(noteId: noteId, name: option.name)
                : try await state.client.addPileToNote(noteId: noteId, pileId: option.id)
            refreshEditorLinks(from: note)
        } catch { editorError = describe(error) }
    }

    private func unlinkPile(_ option: PickOption) async {
        guard let noteId = activeHighlight?.note else { return }
        do { refreshEditorLinks(from: try await state.client.removePileFromNote(noteId: noteId, pileId: option.id)) }
        catch { editorError = describe(error) }
    }

    private func pinActiveNote() async {
        guard let active = activeHighlight, let noteId = active.note else { return }
        if pinnedNote?.noteId == noteId {
            pinnedNote = nil
            return
        }
        let note = (try? await state.client.note(id: noteId))?.first
        let text = note?.text ?? active.quote
        let group = groupHighlightsByNote(highlights).first { $0.note == noteId }?.pieces ?? [active]
        var pieces: [PinPiece] = []
        var built = ""
        for (index, pieceHighlight) in group.enumerated() {
            if index == 0 {
                built = pieceHighlight.quote
                pieces.append(PinPiece(
                    highlightId: pieceHighlight.id, page: pieceHighlight.page,
                    quote: pieceHighlight.quote, kind: pieceHighlight.kind, appended: ""))
            } else {
                let next = appendPieceText(
                    current: built, quote: pieceHighlight.quote,
                    page: pieceHighlight.page, previousPage: group[index - 1].page)
                pieces.append(PinPiece(
                    highlightId: pieceHighlight.id, page: pieceHighlight.page,
                    quote: pieceHighlight.quote, kind: pieceHighlight.kind,
                    appended: pieceHighlight.quote.isEmpty ? "" : next.appended))
                built = next.text
            }
        }
        if built != text {
            pieces = pieces.map {
                PinPiece(highlightId: $0.highlightId, page: $0.page, quote: $0.quote, kind: $0.kind, appended: "")
            }
        }
        pinnedNote = PinnedPdfNote(noteId: noteId, text: text, pieces: pieces)
        statusMessage = "Pinned. Selections, OCR captures, and freehand marks now append to this note."
    }

    private func deleteActiveHighlight() async {
        guard let active = activeHighlight, let highlightId = active._id else { return }
        editorBusy = true
        defer { editorBusy = false }
        let pin = pinnedNote
        let isPinnedPiece = pin != nil && active.note == pin?.noteId && (pin?.pieces.count ?? 0) > 1
        do {
            try await state.client.deletePdfHighlight(
                id: activeId, highlightId: highlightId, keepNote: isPinnedPiece)
            if isPinnedPiece, let pin,
               let piece = pin.pieces.first(where: { $0.highlightId == highlightId }) {
                let nextText = piece.appended.isEmpty ? pin.text : exciseAppended(pin.text, piece.appended)
                if nextText != pin.text {
                    _ = try await state.client.updateNote(id: pin.noteId, NoteUpdate(text: nextText))
                }
                pinnedNote = PinnedPdfNote(
                    noteId: pin.noteId, text: nextText,
                    pieces: pin.pieces.filter { $0.highlightId != highlightId })
            } else if pin?.noteId == active.note {
                pinnedNote = nil
            }
            highlights.removeAll { $0._id == highlightId }
            if inkSessionId == highlightId {
                inkSessionId = nil
                inkSessionPage = nil
            }
            statusMessage = activeIsNew ? "Highlight undone." : "Highlight deleted."
            closeEditor()
        } catch {
            editorError = "Could not delete highlight: \(describe(error))"
        }
    }

    private func createNoteOnPage() async {
        guard let workId = resolvedWorkId else {
            statusMessage = "This PDF is not attached to a Work."
            return
        }
        do {
            let note = try await state.client.createNoteForWorkPage(workId: workId, page: currentPage)
            statusMessage = "Note created on page \(currentPage)."
            if let noteId = note._id {
                pinnedNote = PinnedPdfNote(noteId: noteId, text: note.text ?? "", pieces: [])
            }
        } catch {
            statusMessage = "Could not create note: \(describe(error))"
        }
    }

    private func captureOcr(page: Int, rect: PdfRect) async {
        guard !ocrBusy, let document, let pdfPage = document.page(at: page - 1) else { return }
        ocrBusy = true
        defer { ocrBusy = false }
        let temp = PdfHighlight(
            _id: "temp-ocr-\(Date().timeIntervalSince1970)", page: page,
            rects: [rect], quote: "", kind: "ocr")
        highlights.append(temp)
        let pin = pinnedNote
        do {
            guard let png = Self.cropPng(page: pdfPage, rect: rect) else {
                throw APIError.decoding("Could not render that PDF region")
            }
            let result = try await state.client.createPdfHighlight(
                id: activeId,
                .init(
                    page: page, rects: [rect], quote: "", workId: resolvedWorkId,
                    kind: "ocr", noteId: pin?.noteId, piece: pin?.pieces.count))
            guard var saved = result.highlight,
                  let noteId = result.note?._id ?? saved.note else {
                throw APIError.decoding("OCR note was not saved")
            }
            highlights.removeAll { $0._id == temp._id }
            replaceHighlight(saved)
            openEditor(saved, isNew: true)
            let beforeText = pin?.text
            let uploadedText = try await state.client.uploadNoteImageText(
                noteId: noteId, data: png, filename: "region.png")
            var quote = cleanPdfQuote(uploadedText ?? "")
            if let pin, let beforeText {
                var appendedQuote = quote.hasPrefix(beforeText)
                    ? String(quote.dropFirst(beforeText.count))
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    : quote
                if appendedQuote.isEmpty {
                    appendedQuote = cleanPdfQuote(
                        (try? await state.client.ocrNoteText(noteId: noteId)) ?? quote)
                }
                let next = appendPieceText(
                    current: beforeText, quote: appendedQuote, page: page,
                    previousPage: pin.pieces.last?.page)
                _ = try await state.client.updateNote(id: noteId, NoteUpdate(text: next.text))
                quote = appendedQuote
                _ = try await state.client.updatePdfHighlightQuote(
                    id: activeId, highlightId: saved.id, quote: quote)
                saved.quote = quote
                pinnedNote = PinnedPdfNote(
                    noteId: pin.noteId, text: next.text,
                    pieces: pin.pieces + [PinPiece(
                        highlightId: saved.id, page: page, quote: quote,
                        kind: "ocr", appended: next.appended)])
            } else if !quote.isEmpty {
                _ = try await state.client.updatePdfHighlightQuote(
                    id: activeId, highlightId: saved.id, quote: quote)
                saved.quote = quote
            }
            if quote.isEmpty { quote = cleanPdfQuote(try await state.client.ocrNoteText(noteId: noteId)) }
            if !quote.isEmpty {
                saved.quote = quote
                if pin == nil {
                    _ = try? await state.client.updatePdfHighlightQuote(
                        id: activeId, highlightId: saved.id, quote: quote)
                    _ = try? await state.client.updateNote(
                        id: noteId, NoteUpdate(text: quote))
                }
            }
            replaceHighlight(saved)
            if activeHighlight?._id == saved._id { editorQuote = quote }
            statusMessage = quote.isEmpty
                ? "OCR finished without text. The crop is saved; retry OCR or type the quote."
                : "OCR note saved."
        } catch {
            highlights.removeAll { $0._id == temp._id }
            statusMessage = "Could not OCR that region: \(describe(error))"
        }
    }

    private func retryOcr() async {
        guard let active = activeHighlight, let highlightId = active._id,
              let noteId = active.note, let rect = active.rects.first,
              let document, let page = document.page(at: active.page - 1) else { return }
        ocrBusy = true
        defer { ocrBusy = false }
        do {
            let quote: String
            if let fresh = try? await state.client.ocrNoteText(noteId: noteId),
               !cleanPdfQuote(fresh).isEmpty {
                quote = cleanPdfQuote(fresh)
            } else {
                guard let png = Self.cropPng(page: page, rect: rect) else {
                    throw APIError.decoding("Could not render that PDF region")
                }
                let uploadedText = try await state.client.uploadNoteImageText(
                    noteId: noteId, data: png, filename: "region.png")
                quote = cleanPdfQuote(uploadedText ?? "")
            }
            guard !quote.isEmpty else {
                editorError = "OCR still found no text in that region."
                return
            }
            _ = try await state.client.updatePdfHighlightQuote(
                id: activeId, highlightId: highlightId, quote: quote)
            if pinnedNote?.noteId != noteId {
                _ = try await state.client.updateNote(id: noteId, NoteUpdate(text: quote))
            }
            var updated = active
            updated.quote = quote
            replaceHighlight(updated)
            editorQuote = quote
        } catch {
            editorError = "OCR retry failed: \(describe(error))"
        }
    }

    private static func cropPng(page: PDFPage, rect: PdfRect) -> Data? {
        let bounds = page.bounds(for: .cropBox)
        let scale: CGFloat = 2.5
        let image = page.thumbnail(
            of: CGSize(width: bounds.width * scale, height: bounds.height * scale),
            for: .cropBox)
        #if os(macOS)
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
        else { return nil }
        #else
        guard let cg = image.cgImage else { return nil }
        #endif
        let crop = CGRect(
            x: rect.x * CGFloat(cg.width), y: rect.y * CGFloat(cg.height),
            width: rect.w * CGFloat(cg.width), height: rect.h * CGFloat(cg.height))
            .integral.intersection(CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        guard crop.width >= 2, crop.height >= 2, let cropped = cg.cropping(to: crop)
        else { return nil }
        #if os(macOS)
        return NSBitmapImageRep(cgImage: cropped).representation(using: .png, properties: [:])
        #else
        return UIImage(cgImage: cropped).pngData()
        #endif
    }

    private func runFind() {
        guard let document else { return }
        findMatches = []
        findIndex = 0
        let query = findQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return }
        for index in 0..<document.pageCount {
            guard let page = document.page(at: index), let text = page.string else { continue }
            let nsText = text as NSString
            var range = NSRange(location: 0, length: nsText.length)
            while true {
                let found = nsText.range(
                    of: query, options: [.caseInsensitive, .diacriticInsensitive], range: range)
                guard found.location != NSNotFound else { break }
                findMatches.append(PdfFindMatch(page: index + 1, range: found))
                let next = found.location + max(found.length, 1)
                guard next < nsText.length else { break }
                range = NSRange(location: next, length: nsText.length - next)
            }
        }
        if !findMatches.isEmpty { showFindMatch(0) }
    }

    private func showFindMatch(_ index: Int) {
        guard let document, findMatches.indices.contains(index) else { return }
        findIndex = index
        let match = findMatches[index]
        guard let page = document.page(at: match.page - 1),
              let selection = page.selection(for: match.range) else { return }
        issueCommand(.selection(page: match.page, selection: selection))
    }

    private var controlsBar: some View {
        VStack(spacing: 0) {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: DS.Space.md) {
                if attachedPdfs.count > 1 {
                    Menu {
                        ForEach(attachedPdfs) { item in
                            Button(item.filename ?? "PDF") { switchPdf(to: item.id) }
                        }
                    } label: {
                        Label("PDF", systemImage: "doc.on.doc")
                    }
                }
                Button { goToPage(currentPage - 1) } label: { Image(systemName: "chevron.left") }
                    .disabled(currentPage <= 1)
                Button { goToPage(currentPage + 1) } label: { Image(systemName: "chevron.right") }
                    .disabled(currentPage >= pageCount)
                Divider().frame(height: 18)
                Button { issueCommand(.zoomOut) } label: { Image(systemName: "minus.magnifyingglass") }
                Button("Fit width") { issueCommand(.fitWidth) }
                Button("Fit page") { issueCommand(.fitPage) }
                Button { issueCommand(.zoomIn) } label: { Image(systemName: "plus.magnifyingglass") }
                Divider().frame(height: 18)
                Button { findOpen.toggle() } label: { Label("Find", systemImage: "magnifyingglass") }
                if !outlineItems.isEmpty {
                    Button { showOutline = true } label: { Label("Contents", systemImage: "list.bullet.indent") }
                }
                Button { showHighlights = true } label: {
                    Label("Highlights (\(highlights.count))", systemImage: "highlighter")
                }
                Picker("Mode", selection: $mode) {
                    Text("Select").tag(PdfInteractionMode.select)
                    Text("Draw").tag(PdfInteractionMode.ink)
                    Text("OCR").tag(PdfInteractionMode.ocr)
                }
                .pickerStyle(.segmented)
                .frame(width: 190)
                Button { Task { await createNoteOnPage() } } label: {
                    Label("Note on page", systemImage: "note.text.badge.plus")
                }
                // Original (web): the untouched file — opened in
                // the default viewer on Mac, shared on iOS.
                #if os(macOS)
                Button {
                    if let originalFileURL { NSWorkspace.shared.open(originalFileURL) }
                } label: {
                    Label("Original", systemImage: "arrow.up.forward.square")
                }
                .disabled(originalFileURL == nil)
                #else
                if let originalFileURL {
                    ShareLink(item: originalFileURL) {
                        Label("Original", systemImage: "square.and.arrow.up")
                    }
                }
                #endif
                if pinnedNote != nil {
                    Label("Pinned", systemImage: "pin.fill").foregroundStyle(DS.accent)
                    Button("Unpin") { pinnedNote = nil }
                }
                if ocrBusy { ProgressView().controlSize(.small) }
            }
            .font(DS.ui(DS.FontSize.sm))
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)
        }
        .background(DS.surface)
        if findOpen {
            HStack(spacing: DS.Space.sm) {
                TextField("Find in document", text: $findQuery)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { runFind() }
                Button("Find") { runFind() }
                if !findMatches.isEmpty {
                    Text("\(findIndex + 1) of \(findMatches.count)")
                        .font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                    Button { showFindMatch((findIndex - 1 + findMatches.count) % findMatches.count) } label: {
                        Image(systemName: "chevron.up")
                    }
                    Button { showFindMatch((findIndex + 1) % findMatches.count) } label: {
                        Image(systemName: "chevron.down")
                    }
                } else if !findQuery.isEmpty {
                    Text("No matches").font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                }
            }
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.sm)
            .background(DS.surface)
        }
        Rectangle().fill(DS.hairline).frame(height: 1)
        }
    }

    private var outlineSheet: some View {
        NavigationStack {
            List(outlineItems) { item in
                Button {
                    showOutline = false
                    goToPage(item.page)
                } label: {
                    HStack {
                        Text(item.label).lineLimit(2)
                        Spacer()
                        Text("p. \(item.page)").foregroundStyle(DS.muted)
                    }
                    .padding(.leading, CGFloat(item.depth) * 16)
                }
                .buttonStyle(.plain)
            }
            .navigationTitle("Contents")
            .toolbar { ToolbarItem { Button("Done") { showOutline = false } } }
        }
    }

    private var highlightsSheet: some View {
        NavigationStack {
            List(groupHighlightsByNote(highlights), id: \.note) { group in
                let first = group.pieces[0]
                let selected = selectedHighlight?.note != nil
                    && selectedHighlight?.note == group.note
                Button {
                    openEditor(first, isNew: false)
                    showHighlights = false
                    goToPage(first.page)
                } label: {
                    HStack(spacing: DS.Space.md) {
                        Rectangle()
                            .fill(selected ? DS.accent : Color.clear)
                            .frame(width: 3)
                        VStack(alignment: .leading, spacing: DS.Space.xs) {
                            Text("p. \(first.page) · \((first.kind ?? "text").capitalized)\(group.pieces.count > 1 ? " · \(group.pieces.count) pieces" : "")")
                                .font(DS.ui(DS.FontSize.sm, weight: .semibold))
                            Text(group.pieces.map {
                                $0.quote.isEmpty ? "Freehand mark" : $0.quote
                            }.joined(separator: "\n"))
                                .lineLimit(4)
                            if let take = first.take, !take.isEmpty {
                                Text(take).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                            }
                        }
                    }
                }
                .buttonStyle(.plain)
            }
            .navigationTitle("Highlights")
            .toolbar { ToolbarItem { Button("Done") { showHighlights = false } } }
        }
    }
}

private struct PdfExitCommandModifier: ViewModifier {
    var action: () -> Void

    func body(content: Content) -> some View {
        #if os(macOS)
        content.onExitCommand(perform: action)
        #else
        content
        #endif
    }
}

private struct PinnedPdfNote {
    var noteId: String
    var text: String
    var pieces: [PinPiece]
}

private enum PdfInteractionMode: Hashable {
    case select, ink, ocr
}

private struct PdfFindMatch {
    var page: Int
    var range: NSRange
}

private struct PdfOutlineItem: Identifiable {
    var id: String
    var label: String
    var page: Int
    var depth: Int
}

private struct PdfDragEvent {
    enum Phase { case began, changed, ended, cancelled }
    var mode: PdfInteractionMode
    var page: Int
    var points: [PdfPoint]
    var phase: Phase
}

private struct PdfViewCommand {
    enum Kind {
        case page(Int)
        case resume(page: Int, fraction: Double)
        case zoomIn, zoomOut, fitWidth, fitPage
        case selection(page: Int, selection: PDFSelection)
    }
    var kind: Kind
    var sequence: Int
}

/// PDFKit in SwiftUI, same setup on both platforms: continuous
/// single-page scroll, auto-scaled, opened at `initialPage`
/// (1-based, clamped).
private struct PdfKitView: View {
    let document: PDFDocument
    let initialPage: Int
    let pageCommand: PdfViewCommand?
    let highlights: [PdfHighlight]
    let selectedHighlightId: String?
    let previewHighlight: PdfHighlight?
    let mode: PdfInteractionMode
    let onPageChange: (Int) -> Void
    let onSelection: (PDFSelection?) -> Void
    let onTap: (Int, PdfPoint) -> Void
    let onDrag: (PdfDragEvent) -> Void
    var onFraction: ((Int, Double) -> Void)? = nil

    var body: some View {
        #if os(macOS)
        PdfKitNSView(
            document: document, initialPage: initialPage,
            pageCommand: pageCommand, highlights: highlights,
            selectedHighlightId: selectedHighlightId,
            previewHighlight: previewHighlight, mode: mode,
            onPageChange: onPageChange, onSelection: onSelection,
            onTap: onTap, onDrag: onDrag, onFraction: onFraction)
        #else
        PdfKitUIView(
            document: document, initialPage: initialPage,
            pageCommand: pageCommand, highlights: highlights,
            selectedHighlightId: selectedHighlightId,
            previewHighlight: previewHighlight, mode: mode,
            onPageChange: onPageChange, onSelection: onSelection,
            onTap: onTap, onDrag: onDrag, onFraction: onFraction)
        #endif
    }

    static func configure(_ view: PDFView, document: PDFDocument, initialPage: Int) {
        view.document = document
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        let target = min(max(initialPage - 1, 0), max(document.pageCount - 1, 0))
        if let page = document.page(at: target) {
            view.go(to: page)
        }
    }

    final class Coordinator {
        var token: NSObjectProtocol?
        var lastPageCommandSequence: Int?
        var annotationSignature: String?
        var fractionTimer: Timer?
        var lastFraction: Double?
        deinit {
            if let token { NotificationCenter.default.removeObserver(token) }
            fractionTimer?.invalidate()
        }

        /// Sample the visible within-page spot (#647) and
        /// report real movement only, so the parent can keep
        /// the local exact position fresh without server churn.
        func sampleFraction(_ view: PDFView,
                            onFraction: @escaping (Int, Double) -> Void) {
            guard fractionTimer == nil else { return }
            fractionTimer = Timer.scheduledTimer(withTimeInterval: 0.6,
                                                 repeats: true) { [weak view, weak self] _ in
                guard let self, let view, let dest = view.currentDestination,
                      let page = dest.page,
                      let document = view.document else { return }
                let bounds = page.bounds(for: .cropBox)
                let fraction = PdfReadingPositionSync.withinPageFraction(
                    pageTopY: Double(bounds.maxY),
                    pageHeight: Double(bounds.height),
                    destinationY: Double(dest.point.y))
                if let last = self.lastFraction, abs(last - fraction) < 0.002 { return }
                self.lastFraction = fraction
                onFraction(document.index(for: page) + 1, fraction)
            }
        }
    }

    static func applyPageCommand(
        _ view: PDFView, coordinator: Coordinator, command: PdfViewCommand?
    ) {
        guard let command, coordinator.lastPageCommandSequence != command.sequence,
              let document = view.document else { return }
        coordinator.lastPageCommandSequence = command.sequence
        func go(to pageNumber: Int) {
            let target = min(max(pageNumber - 1, 0), max(document.pageCount - 1, 0))
            if let page = document.page(at: target) { view.go(to: page) }
        }
        switch command.kind {
        case .page(let page):
            go(to: page)
        case .resume(let page, let fraction):
            // Exact within-page spot (#647): page top from the
            // pure fraction math, destination does the rest.
            go(to: page)
            let target = min(max(page - 1, 0), max(document.pageCount - 1, 0))
            if let pdfPage = document.page(at: target) {
                let bounds = pdfPage.bounds(for: .cropBox)
                let y = PdfReadingPositionSync.destinationY(
                    pageTopY: Double(bounds.maxY),
                    pageHeight: Double(bounds.height),
                    fraction: fraction)
                view.go(to: PDFDestination(
                    page: pdfPage,
                    at: CGPoint(x: Double(bounds.minX), y: y)))
            }
        case .zoomIn:
            view.autoScales = false
            view.scaleFactor = min(view.scaleFactor * 1.25, view.maxScaleFactor)
        case .zoomOut:
            view.autoScales = false
            view.scaleFactor = max(view.scaleFactor / 1.25, view.minScaleFactor)
        case .fitWidth:
            view.autoScales = true
        case .fitPage:
            view.autoScales = false
            if let page = view.currentPage {
                let bounds = page.bounds(for: .cropBox)
                if bounds.width > 0, bounds.height > 0, view.bounds.width > 0, view.bounds.height > 0 {
                    view.scaleFactor = min(
                        view.bounds.width / bounds.width,
                        view.bounds.height / bounds.height)
                }
                view.go(to: page)
            }
        case .selection(let page, let selection):
            go(to: page)
            view.setCurrentSelection(selection, animate: true)
        }
    }

    static func syncAnnotations(
        _ view: PDFView,
        coordinator: Coordinator,
        highlights: [PdfHighlight],
        selectedHighlightId: String?,
        previewHighlight: PdfHighlight?
    ) {
        guard let document = view.document else { return }
        var all = highlights
        if let previewHighlight { all.append(previewHighlight) }
        let signature = all.map {
            "\($0.id)|\($0.page)|\($0.kind ?? "text")|\($0.rects.count)|\($0.strokes?.reduce(0) { $0 + $1.points.count } ?? 0)|\($0.quote)"
        }.joined(separator: ";") + "|selected=\(selectedHighlightId ?? "")"
        guard coordinator.annotationSignature != signature else { return }
        coordinator.annotationSignature = signature
        for pageIndex in 0..<document.pageCount {
            guard let page = document.page(at: pageIndex) else { continue }
            for annotation in page.annotations
            where annotation is PdfOverlayAnnotation {
                page.removeAnnotation(annotation)
            }
            let bounds = page.bounds(for: .cropBox)
            for highlight in all where highlight.page == pageIndex + 1 {
                page.addAnnotation(PdfOverlayAnnotation(
                    highlight: highlight,
                    pageBounds: bounds,
                    selected: highlight._id != nil && highlight._id == selectedHighlightId))
            }
        }
        view.layoutDocumentView()
    }

    static func observePageChanges(_ view: PDFView, coordinator: Coordinator,
                                   onPageChange: @escaping (Int) -> Void) {
        coordinator.token = NotificationCenter.default.addObserver(
            forName: .PDFViewPageChanged, object: view, queue: .main
        ) { _ in
            guard let page = view.currentPage,
                  let doc = view.document else { return }
            onPageChange(doc.index(for: page) + 1)
        }
    }
}

#if os(macOS)
private struct PdfKitNSView: NSViewRepresentable {
    let document: PDFDocument
    let initialPage: Int
    let pageCommand: PdfViewCommand?
    let highlights: [PdfHighlight]
    let selectedHighlightId: String?
    let previewHighlight: PdfHighlight?
    let mode: PdfInteractionMode
    let onPageChange: (Int) -> Void
    let onSelection: (PDFSelection?) -> Void
    let onTap: (Int, PdfPoint) -> Void
    let onDrag: (PdfDragEvent) -> Void
    var onFraction: ((Int, Double) -> Void)? = nil

    func makeCoordinator() -> PdfKitView.Coordinator { PdfKitView.Coordinator() }

    static func dismantleNSView(_ view: InteractivePDFView,
                                coordinator: PdfKitView.Coordinator) {
        coordinator.fractionTimer?.invalidate()
        coordinator.fractionTimer = nil
    }

    func makeNSView(context: Context) -> InteractivePDFView {
        let view = InteractivePDFView()
        PdfKitView.configure(view, document: document, initialPage: initialPage)
        PdfKitView.observePageChanges(view, coordinator: context.coordinator, onPageChange: onPageChange)
        updateHandlers(view)
        return view
    }

    func updateNSView(_ view: InteractivePDFView, context: Context) {
        if view.document !== document {
            context.coordinator.annotationSignature = nil
            PdfKitView.configure(view, document: document, initialPage: initialPage)
        }
        updateHandlers(view)
        PdfKitView.syncAnnotations(
            view, coordinator: context.coordinator, highlights: highlights,
            selectedHighlightId: selectedHighlightId, previewHighlight: previewHighlight)
        PdfKitView.applyPageCommand(
            view, coordinator: context.coordinator, command: pageCommand)
        if let onFraction {
            context.coordinator.sampleFraction(view, onFraction: onFraction)
        }
    }

    private func updateHandlers(_ view: InteractivePDFView) {
        view.mode = mode
        view.onSelectionSettled = onSelection
        view.onTap = onTap
        view.onDrag = onDrag
    }
}
#else
private struct PdfKitUIView: UIViewRepresentable {
    let document: PDFDocument
    let initialPage: Int
    let pageCommand: PdfViewCommand?
    let highlights: [PdfHighlight]
    let selectedHighlightId: String?
    let previewHighlight: PdfHighlight?
    let mode: PdfInteractionMode
    let onPageChange: (Int) -> Void
    let onSelection: (PDFSelection?) -> Void
    let onTap: (Int, PdfPoint) -> Void
    let onDrag: (PdfDragEvent) -> Void
    var onFraction: ((Int, Double) -> Void)? = nil

    func makeCoordinator() -> PdfKitView.Coordinator { PdfKitView.Coordinator() }

    static func dismantleUIView(_ view: InteractivePDFView,
                                coordinator: PdfKitView.Coordinator) {
        coordinator.fractionTimer?.invalidate()
        coordinator.fractionTimer = nil
    }

    func makeUIView(context: Context) -> InteractivePDFView {
        let view = InteractivePDFView()
        PdfKitView.configure(view, document: document, initialPage: initialPage)
        PdfKitView.observePageChanges(view, coordinator: context.coordinator, onPageChange: onPageChange)
        updateHandlers(view)
        return view
    }

    func updateUIView(_ view: InteractivePDFView, context: Context) {
        if view.document !== document {
            context.coordinator.annotationSignature = nil
            PdfKitView.configure(view, document: document, initialPage: initialPage)
        }
        updateHandlers(view)
        PdfKitView.syncAnnotations(
            view, coordinator: context.coordinator, highlights: highlights,
            selectedHighlightId: selectedHighlightId, previewHighlight: previewHighlight)
        PdfKitView.applyPageCommand(
            view, coordinator: context.coordinator, command: pageCommand)
        if let onFraction {
            context.coordinator.sampleFraction(view, onFraction: onFraction)
        }
    }

    private func updateHandlers(_ view: InteractivePDFView) {
        view.mode = mode
        view.onSelectionSettled = onSelection
        view.onTap = onTap
        view.onDrag = onDrag
    }
}
#endif

private final class InteractivePDFView: PDFView {
    var mode: PdfInteractionMode = .select {
        didSet { updateScrolling() }
    }
    var onSelectionSettled: ((PDFSelection?) -> Void)?
    var onTap: ((Int, PdfPoint) -> Void)?
    var onDrag: ((PdfDragEvent) -> Void)?

    private var dragPage: Int?
    private var dragPoints: [PdfPoint] = []
    private var downViewPoint: CGPoint?
    private var selectionWork: DispatchWorkItem?
    #if !os(macOS)
    private var drawRecognizersInstalled = false

    override func didMoveToSuperview() {
        super.didMoveToSuperview()
        guard superview != nil, !drawRecognizersInstalled else { return }
        drawRecognizersInstalled = true
        let pan = UIPanGestureRecognizer(target: self, action: #selector(handleDrawPan(_:)))
        pan.delegate = self
        pan.cancelsTouchesInView = true
        addGestureRecognizer(pan)
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTapGesture(_:)))
        tap.delegate = self
        tap.cancelsTouchesInView = false
        addGestureRecognizer(tap)
        updateScrolling()
    }

    @objc private func handleDrawPan(_ recognizer: UIPanGestureRecognizer) {
        let point = recognizer.location(in: self)
        switch recognizer.state {
        case .began: event(at: point, phase: .began)
        case .changed: event(at: point, phase: .changed)
        case .ended: event(at: point, phase: .ended)
        case .cancelled, .failed: event(at: point, phase: .cancelled)
        default: break
        }
    }

    @objc private func handleTapGesture(_ recognizer: UITapGestureRecognizer) {
        guard mode == .select, (currentSelection?.string ?? "").isEmpty else { return }
        tap(at: recognizer.location(in: self))
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer is UIPanGestureRecognizer { return mode != .select }
        return true
    }

    override func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool { true }
    #endif

    private func updateScrolling() {
        #if !os(macOS)
        findScrollView(in: self)?.panGestureRecognizer.isEnabled = mode == .select
        #endif
    }

    #if !os(macOS)
    private func findScrollView(in view: UIView) -> UIScrollView? {
        if let scroll = view as? UIScrollView { return scroll }
        for child in view.subviews {
            if let found = findScrollView(in: child) { return found }
        }
        return nil
    }
    #endif

    private func event(at viewPoint: CGPoint, phase: PdfDragEvent.Phase) {
        guard let document, let page = page(for: viewPoint, nearest: true) else { return }
        let pageNumber = document.index(for: page) + 1
        let point = normalizedPdfPoint(
            convert(viewPoint, to: page), pageBounds: page.bounds(for: .cropBox))
        if phase == .began {
            dragPage = pageNumber
            dragPoints = [point]
        } else if dragPage == pageNumber {
            dragPoints.append(point)
        }
        onDrag?(PdfDragEvent(
            mode: mode, page: dragPage ?? pageNumber, points: dragPoints, phase: phase))
        if phase == .ended || phase == .cancelled {
            dragPage = nil
            dragPoints = []
        }
    }

    private func tap(at viewPoint: CGPoint) {
        guard let document, let page = page(for: viewPoint, nearest: true) else { return }
        onTap?(
            document.index(for: page) + 1,
            normalizedPdfPoint(
                convert(viewPoint, to: page), pageBounds: page.bounds(for: .cropBox)))
    }

    private func scheduleSelection() {
        selectionWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.onSelectionSettled?(self?.currentSelection)
        }
        selectionWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }

    private func movedFar(from point: CGPoint) -> Bool {
        guard let downViewPoint else { return false }
        return hypot(point.x - downViewPoint.x, point.y - downViewPoint.y) > 6
    }

    #if os(macOS)
    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        downViewPoint = point
        if mode == .select { super.mouseDown(with: event) } else { self.event(at: point, phase: .began) }
    }

    override func mouseDragged(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        if mode == .select { super.mouseDragged(with: event) } else { self.event(at: point, phase: .changed) }
    }

    override func mouseUp(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        if mode == .select {
            super.mouseUp(with: event)
            if !(currentSelection?.string ?? "").isEmpty || movedFar(from: point) {
                scheduleSelection()
            } else { tap(at: point) }
        } else {
            self.event(at: point, phase: .ended)
        }
        downViewPoint = nil
    }
    #else
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first else {
            super.touchesBegan(touches, with: event)
            return
        }
        let point = touch.location(in: self)
        downViewPoint = point
        if mode == .select {
            super.touchesBegan(touches, with: event)
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first else {
            super.touchesMoved(touches, with: event)
            return
        }
        let point = touch.location(in: self)
        if mode == .select {
            super.touchesMoved(touches, with: event)
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first else {
            super.touchesEnded(touches, with: event)
            return
        }
        let point = touch.location(in: self)
        if mode == .select {
            super.touchesEnded(touches, with: event)
            if !(currentSelection?.string ?? "").isEmpty || movedFar(from: point) {
                scheduleSelection()
            }
        }
        downViewPoint = nil
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if mode != .select, let touch = touches.first {
            self.event(at: touch.location(in: self), phase: .cancelled)
        }
        super.touchesCancelled(touches, with: event)
        downViewPoint = nil
    }
    #endif
}

private final class PdfOverlayAnnotation: PDFAnnotation {
    static let subtypeName = PDFAnnotationSubtype.square.rawValue

    private let highlight: PdfHighlight
    private let pageBounds: CGRect
    private let selected: Bool

    init(highlight: PdfHighlight, pageBounds: CGRect, selected: Bool) {
        self.highlight = highlight
        self.pageBounds = pageBounds
        self.selected = selected
        let rects = highlight.rects.map { pdfPageRect($0, pageBounds: pageBounds) }
        let bounds = rects.reduce(CGRect.null) { $0.union($1) }
        super.init(
            bounds: bounds.isNull ? pageBounds : bounds.insetBy(dx: -2, dy: -2),
            forType: PDFAnnotationSubtype(rawValue: Self.subtypeName),
            withProperties: nil)
        self.shouldPrint = false
    }

    required init?(coder: NSCoder) {
        self.highlight = PdfHighlight(page: 1, rects: [], quote: "")
        self.pageBounds = .zero
        self.selected = false
        super.init(coder: coder)
    }

    override func draw(with box: PDFDisplayBox, in context: CGContext) {
        let fillAlpha: CGFloat = selected ? 0.55 : 0.34
        let yellow = CGColor(srgbRed: 1, green: 0.84, blue: 0.05, alpha: fillAlpha)
        if highlight.kind == "ink" {
            context.setStrokeColor(CGColor(
                srgbRed: 1, green: 0.72, blue: 0, alpha: selected ? 0.85 : 0.62))
            context.setLineCap(.round)
            context.setLineJoin(.round)
            for stroke in highlight.strokes ?? [] where !stroke.points.isEmpty {
                context.setLineWidth(max(1, stroke.width * pageBounds.width))
                let points = stroke.points.map { pdfPagePoint($0, pageBounds: pageBounds) }
                context.beginPath()
                context.move(to: points[0])
                for point in points.dropFirst() { context.addLine(to: point) }
                if points.count == 1 { context.addLine(to: points[0]) }
                context.strokePath()
            }
            return
        }
        context.setFillColor(yellow)
        for rect in highlight.rects {
            let pageRect = pdfPageRect(rect, pageBounds: pageBounds)
            context.fill(pageRect)
            if highlight.kind == "ocr" || selected {
                context.setStrokeColor(CGColor(
                    srgbRed: 0.85, green: 0.55, blue: 0, alpha: 0.9))
                context.setLineWidth(selected ? 1.6 : 1)
                context.stroke(pageRect)
            }
        }
    }
}
