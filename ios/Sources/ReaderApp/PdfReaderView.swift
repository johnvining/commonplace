import CommonplaceKit
import PDFKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// The PDF reader at web parity (site/Pdf.tsx), shared by the
/// iOS and Mac Read Later apps: continuous
/// vertical page column at 760pt, saved highlights drawn as an
/// overlay (never written into the PDF), highlight-on-select,
/// OCR region capture for scanned pages, pin-to-append,
/// find, outline/highlights panels, page resume kept locally
/// like the web's localStorage position.
struct PdfReaderView: View {
    @EnvironmentObject var state: ReaderState
    @Environment(\.openURL) private var openURL
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var layoutWidth: CGFloat = 1_024

    /// The toolbar follows the real detail width as well as
    /// the size class: iPad Split View and narrow Mac windows
    /// can both stay "regular" below a comfortable toolbar.
    private var compactToolbar: Bool {
        sizeClass == .compact || layoutWidth < 760
    }

    private struct ActiveBar {
        var highlight: PdfHighlight
        var isNew: Bool
    }
    private struct PinPiece {
        var highlightId: String
        var page: Int
        var quote: String
        var kind: String
        var appended: String
    }
    private struct PinnedNote {
        var noteId: String
        var text: String
        var pieces: [PinPiece]
    }
    private struct OutlineItem: Identifiable {
        var id = UUID()
        var title: String
        var depth: Int
        /// Nil for titled entries with no destination: the web
        /// still lists them; tapping one goes nowhere.
        var page: Int?
    }
    private enum Panel { case none, contents, highlights }

    @State private var record: PdfFileRecord
    @State private var document: PDFDocument?
    @State private var localURL: URL?
    @State private var highlights: [PdfHighlight] = []
    @State private var marksVersion = 0
    @State private var loadError: String?
    @State private var titleLine = ""
    @State private var currentPage = 1
    @State private var pageCount = 0
    @State private var pageInput = ""
    @State private var goToPage = 1
    @State private var goToToken = 0
    @State private var zoom = 1.0
    @State private var fitPage = false
    @State private var resumedPage = 0
    @State private var noTextLayer = false
    @State private var panel: Panel = .none
    @State private var outline: [OutlineItem] = []
    /// Per-note panel cycling position (web panelCycleRef).
    @State private var panelCycle: [String: Int] = [:]
    /// The mark a panel jump flashes on its page.
    @State private var flash: (page: Int, rects: [PdfRect], token: Int) = (1, [], 0)
    /// j/k scroll-by requests to the PDFKit bridge.
    @State private var scrollBy: (token: Int, fraction: Double) = (0, 0)
    @FocusState private var takeFocused: Bool
    @FocusState private var searchFocused: Bool

    @State private var active: ActiveBar?
    @State private var take = ""
    @State private var savedTake = ""
    @State private var noteIdeas: [PopulatedRef] = []
    @State private var notePiles: [PopulatedRef] = []
    @State private var barTouched = false
    @State private var barIdleTask: Task<Void, Never>?
    @State private var ocrText = ""
    @FocusState private var ocrFocused: Bool
    @State private var failedPending: (page: Int, rects: [PdfRect], quote: String)?
    @State private var saving = false
    @State private var clearSelectionToken = 0
    @State private var pinned: PinnedNote?

    @State private var ocrMode = false
    @State private var ocrBusy = false
    @State private var ocrFailed: (page: Int, rect: PdfRect, noteId: String?, message: String)?
    @State private var ocrBlob: Data?

    @State private var searchOpen = false
    @State private var searchText = ""
    @State private var searchSelections: [PDFSelection] = []
    @State private var searchIndex = 0
    @State private var searching = false
    @State private var searchToken = 0

    @State private var positionSaveTask: Task<Void, Never>?
    @State private var workPdfs: [PdfFileRecord] = []

    /// One-shot deep-link destination from a Work page. An
    /// explicit page/mark outranks the saved reading position.
    private let initialPage: Int?
    private let initialHighlightId: String?
    private let onSwitchPdf: ((PdfFileRecord) -> Void)?

    init(
        pdf: PdfFileRecord,
        initialPage: Int? = nil,
        initialHighlightId: String? = nil,
        onSwitchPdf: ((PdfFileRecord) -> Void)? = nil
    ) {
        _record = State(initialValue: pdf)
        self.initialPage = initialPage.flatMap { $0 > 0 ? $0 : nil }
        self.initialHighlightId = initialHighlightId.flatMap { $0.isEmpty ? nil : $0 }
        self.onSwitchPdf = onSwitchPdf
    }

    private var workId: String? {
        record.resolvedWorkRefs.first?.id
    }
    private var canGoBack: Bool { currentPage > 1 }
    private var canGoForward: Bool { pageCount > 0 && currentPage < pageCount }

    var body: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                toolbarRow
                if searchOpen { searchRow }
                notices
                GeometryReader { geo in
                    // Width, not just size class: an iPad in a
                    // narrow Split View (or a narrow Mac window)
                    // can report regular while leaving too
                    // little room for page + panel side by side.
                    if sizeClass == .compact || geo.size.width < 720 {
                        // Phone-width: the panel floats over the
                        // page instead of squeezing it.
                        pdfArea
                            .overlay(alignment: .trailing) {
                                if panel != .none {
                                    sidePanel
                                        .frame(maxWidth: 300)
                                        .frame(maxHeight: .infinity)
                                        .shadow(color: .black.opacity(0.18), radius: 16, x: -4)
                                }
                            }
                    } else {
                        HStack(spacing: 0) {
                            pdfArea
                            if panel != .none {
                                Divider()
                                sidePanel.frame(width: geo.size.width < 900 ? 260 : 300)
                            }
                        }
                    }
                }
            }
            if ocrBusy {
                ReaderBarShell { Text("OCR… Reading the selected image.").font(RDS.ui(13)) }
            } else if let ocrFailed {
                ReaderBarShell {
                    HStack(spacing: 8) {
                        Text(ocrFailed.message + (ocrFailed.noteId != nil ? " The image note is saved." : ""))
                            .font(RDS.ui(13)).foregroundStyle(RDS.ink)
                        Button("Retry OCR") {
                            Task { await captureOcr(page: ocrFailed.page, rect: ocrFailed.rect, retryNoteId: ocrFailed.noteId) }
                        }
                        .buttonStyle(ReaderButtonStyle())
                        Button("Dismiss") { self.ocrFailed = nil }
                            .buttonStyle(ReaderButtonStyle())
                    }
                }
            } else if let failedPending {
                ReaderBarShell {
                    HStack(spacing: 8) {
                        Text("Highlight failed.").font(RDS.ui(13)).foregroundStyle(RDS.ink)
                        Button("Retry") {
                            self.failedPending = nil
                            Task { await createHighlight(page: failedPending.page, rects: failedPending.rects, quote: failedPending.quote) }
                        }
                        .buttonStyle(ReaderButtonStyle())
                        Button("Dismiss") { self.failedPending = nil }
                            .buttonStyle(ReaderButtonStyle())
                    }
                    barQuote(failedPending.quote)
                }
            } else if active != nil {
                highlightBar
            }
        }
        .background {
            GeometryReader { geo in
                Color.clear.task(id: geo.size.width) {
                    layoutWidth = geo.size.width
                }
            }
        }
        .background(RDS.background)
        .navigationTitle(record.displayWorkName.isEmpty ? record.filename : record.displayWorkName)
        .task { await load() }
        .onDisappear {
            savePositionNow()
            barIdleTask?.cancel()
            Task { await flushTake() }
        }
        .onKeyPress(.escape) {
            if ocrMode { ocrMode = false; return .handled }
            if active != nil { dismissBar(); return .handled }
            if panel != .none || searchOpen { panel = .none; searchOpen = false; return .handled }
            if pinned != nil { pinned = nil; return .handled }
            return .ignored
        }
        .pdfTouchPagingKeys(
            isTyping: { takeFocused || searchFocused || ocrFocused },
            onPageDelta: { goTo(currentPage + $0) },
            onScroll: { scrollBy = (scrollBy.token + 1, $0) })
        .onChange(of: searchOpen) { _, open in
            if open { searchFocused = true }
        }
        .background(
            Group {
                Button("Find") { searchOpen = true }
                    .keyboardShortcut("f", modifiers: .command)
                Button("Zoom In") { zoomBy(1.2) }
                    .keyboardShortcut("+", modifiers: .command)
                Button("Zoom In") { zoomBy(1.2) }
                    .keyboardShortcut("=", modifiers: .command)
                Button("Zoom Out") { zoomBy(1 / 1.2) }
                    .keyboardShortcut("-", modifiers: .command)
                Button("Actual Size") { zoom = 1; fitPage = false; goTo(currentPage) }
                    .keyboardShortcut("0", modifiers: .command)
                if active?.isNew == true, !takeFocused, !ocrFocused, !searchFocused {
                    Button("Undo Highlight") { Task { await deleteActive() } }
                        .keyboardShortcut("z", modifiers: .command)
                }
            }
            .opacity(0)
        )
    }

    private var toolbarRow: some View {
        HStack(spacing: 8) {
            if let workId {
                Button(compactToolbar ? "←" : "← Work") { openWork(workId) }
                    .buttonStyle(ReaderButtonStyle())
                    .help("Back to work")
                    .accessibilityLabel("Back to work")
            }
            if workPdfs.count > 1, let onSwitchPdf {
                Menu {
                    ForEach(workPdfs) { candidate in
                        Button {
                            onSwitchPdf(candidate)
                        } label: {
                            if candidate.id == record.id {
                                Label(candidate.filename, systemImage: "checkmark")
                            } else {
                                Text(candidate.filename)
                            }
                        }
                        .disabled(candidate.id == record.id)
                    }
                } label: {
                    Image(systemName: "doc.on.doc")
                }
                .buttonStyle(.borderless)
                .help("Switch PDF")
                .accessibilityLabel("Switch PDF")
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(record.displayWorkName.isEmpty ? record.filename : record.displayWorkName)
                    .font(RDS.reading(16, weight: .semibold))
                    .foregroundStyle(RDS.ink)
                    .lineLimit(1)
                    .onTapGesture { if let workId { openWork(workId) } }
                if !titleLine.isEmpty {
                    Text(titleLine).font(RDS.ui(11)).foregroundStyle(RDS.muted).lineLimit(1)
                }
            }
            .frame(maxWidth: compactToolbar ? 150 : 300, alignment: .leading)
            if let pinned {
                HStack(spacing: 6) {
                    if compactToolbar {
                        Image(systemName: "pin.fill")
                            .foregroundStyle(RDS.accent)
                            .accessibilityLabel("Pinned: adding to this note")
                        Button("Unpin") { self.pinned = nil }
                            .buttonStyle(ReaderButtonStyle())
                    } else {
                        Text("Pinned: adding to this note (\(pinned.pieces.count) \(pinned.pieces.count == 1 ? "piece" : "pieces"))")
                            .font(RDS.ui(11)).foregroundStyle(RDS.accent)
                        Button("Unpin") { self.pinned = nil }
                            .buttonStyle(ReaderButtonStyle())
                    }
                }
            }
            Spacer()
            HStack(spacing: 4) {
                Button { goTo(currentPage - 1) } label: { Image(systemName: "chevron.left") }
                    .disabled(!canGoBack).help("Previous page")
                TextField("Page", text: $pageInput, prompt: Text(String(currentPage)))
                    .font(RDS.mono(12))
                    .frame(width: compactToolbar ? 36 : 44)
                    .readerInput()
                    .onSubmit {
                        if let target = parsePdfPageInput(pageInput, pageCount: pageCount) {
                            goTo(target)
                        }
                        pageInput = ""
                    }
                    .accessibilityLabel("Page")
                if !compactToolbar {
                    Text("/ \(pageCount > 0 ? String(pageCount) : "…")")
                        .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                }
                Button { goTo(currentPage + 1) } label: { Image(systemName: "chevron.right") }
                    .disabled(!canGoForward).help("Next page")
            }
            Divider().frame(height: 20)
            HStack(spacing: 4) {
                Button { zoomBy(1 / 1.2) } label: { Image(systemName: "minus") }
                    .help("Zoom out (⌘-)")
                if !compactToolbar {
                    Button(fitPage ? "Fit page" : "\(Int((zoom * 100).rounded()))%") {
                        zoom = 1; fitPage = false; goTo(currentPage)
                    }
                    .font(RDS.mono(11)).help("Reset zoom (⌘0)")
                }
                Button { zoomBy(1.2) } label: { Image(systemName: "plus") }
                    .help("Zoom in (⌘+)")
                if !compactToolbar {
                    Button {
                        fitPage.toggle(); goTo(currentPage)
                    } label: {
                        Image(systemName: "rectangle.arrowtriangle.2.inward")
                    }
                    .help("Fit page")
                }
            }
            Divider().frame(height: 20)
            HStack(spacing: 4) {
                if !outline.isEmpty {
                    Button {
                        panel = panel == .contents ? .none : .contents
                    } label: {
                        Image(systemName: "list.bullet.indent")
                            .foregroundStyle(panel == .contents ? RDS.accent : RDS.ink)
                    }
                    .help("Contents")
                }
                Button {
                    panel = panel == .highlights ? .none : .highlights
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "highlighter")
                        if !highlights.isEmpty { Text("\(highlights.count)").font(RDS.mono(10)) }
                    }
                    .foregroundStyle(panel == .highlights ? RDS.accent : RDS.ink)
                }
                .help("Highlights")
                Button { searchOpen.toggle() } label: {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(searchOpen ? RDS.accent : RDS.ink)
                }
                    .help("Find (⌘F)")
                Button {
                    ocrMode.toggle()
                } label: {
                    Image(systemName: "text.viewfinder")
                        .foregroundStyle(ocrMode ? RDS.accent : RDS.ink)
                }
                .help("Select image for OCR")
                Button { Task { await addPageNote() } } label: {
                    Image(systemName: "note.text.badge.plus")
                }
                .help("Note on this page")
                if let localURL {
                    // The web's Original opens the raw file: the
                    // Mac hands it to the default viewer, iOS to
                    // the share sheet (Files/Preview live there).
                    #if os(macOS)
                    Button {
                        NSWorkspace.shared.open(localURL)
                    } label: { Text("Original") }
                    .buttonStyle(ReaderButtonStyle())
                    #else
                    ShareLink(item: localURL) {
                        if compactToolbar {
                            Image(systemName: "square.and.arrow.up")
                        } else {
                            Text("Original")
                        }
                    }
                    .buttonStyle(ReaderButtonStyle())
                    .accessibilityLabel("Original")
                    #endif
                }
            }
        }
        .buttonStyle(.borderless)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(alignment: .bottomLeading) {
            GeometryReader { geo in
                VStack {
                    ZStack(alignment: .leading) {
                        RDS.hairline.frame(height: 2)
                        RDS.accent.frame(
                            width: pageCount > 0 ? geo.size.width * min(1, Double(currentPage) / Double(pageCount)) : 0,
                            height: 2)
                    }
                    Spacer()
                }
            }
        }
    }

    private var searchRow: some View {
        HStack(spacing: 8) {
            TextField("Find in PDF", text: $searchText)
                .font(RDS.ui(13))
                .readerInput(focused: $searchFocused)
                .frame(maxWidth: 320)
                .onSubmit { jumpToMatch(searchIndex + 1) }
                .onChange(of: searchText) { _, _ in runSearch() }
            Text(searchStatus)
                .font(RDS.ui(12)).foregroundStyle(RDS.muted)
            Button { jumpToMatch(searchIndex - 1) } label: { Image(systemName: "chevron.up") }
                .disabled(searchSelections.isEmpty)
            Button { jumpToMatch(searchIndex + 1) } label: { Image(systemName: "chevron.down") }
                .disabled(searchSelections.isEmpty)
            Button("Done") {
                searchOpen = false
                document?.cancelFindString()
            }
            .buttonStyle(ReaderButtonStyle())
            Spacer()
        }
        .buttonStyle(.borderless)
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
    }

    private var searchStatus: String {
        if searchText.trimmingCharacters(in: .whitespaces).count < 2 { return "" }
        if searching { return "\(searchSelections.count) found, searching…" }
        if searchSelections.isEmpty { return "No matches" }
        return "\(searchIndex + 1) of \(searchSelections.count)"
    }

    // Notices stack independently, as on the web: a resumed
    // scan shows the resume line and the no-text line at once.
    @ViewBuilder
    private var notices: some View {
        VStack(spacing: 0) {
            if resumedPage > 1 {
                noticeRow {
                    Text("Resumed at page \(resumedPage).").font(RDS.ui(12))
                    Button("Start over") { resumedPage = 0; goTo(1) }
                        .buttonStyle(ReaderButtonStyle())
                    Button("Dismiss") { resumedPage = 0 }
                        .buttonStyle(ReaderButtonStyle())
                }
            }
            if noTextLayer {
                noticeRow {
                    Text("This PDF has no text layer (likely a scan), so text highlighting and find will not work.")
                        .font(RDS.ui(12))
                    Button("Select image for OCR") { ocrMode = true }
                        .buttonStyle(ReaderButtonStyle())
                }
            }
            if ocrMode {
                noticeRow {
                    Text("Drag a rectangle over part of a page. It is sent for OCR right away and becomes a note. Esc cancels.")
                        .font(RDS.ui(12))
                    Button("Done") { ocrMode = false }.buttonStyle(ReaderButtonStyle())
                }
            }
        }
    }

    private func noticeRow<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 8) { content(); Spacer() }
            .foregroundStyle(RDS.ink)
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .background(RDS.accentSoft)
    }

    @ViewBuilder
    private var pdfArea: some View {
        if let document {
            PdfKitView(
                document: document,
                highlights: highlights,
                marksVersion: marksVersion,
                goToPage: goToPage,
                goToToken: goToToken,
                zoom: zoom,
                fitPage: fitPage,
                clearSelectionToken: clearSelectionToken,
                searchSelection: searchSelections.indices.contains(searchIndex) ? searchSelections[searchIndex] : nil,
                searchToken: searchToken,
                flashPage: flash.page,
                flashRects: flash.rects,
                flashToken: flash.token,
                scrollByFraction: scrollBy.fraction,
                scrollByToken: scrollBy.token,
                ocrMode: ocrMode,
                onPageChanged: { pageChanged($0) },
                onSettledSelection: { page, rects, quote in
                    Task { await createHighlight(page: page, rects: rects, quote: quote) }
                },
                onClick: { page, x, y in handleClick(page: page, x: x, y: y) },
                onOcrRect: { page, rect in
                    ocrMode = false
                    Task { await captureOcr(page: page, rect: rect) }
                })
                .frame(maxWidth: 760)
                .frame(maxWidth: .infinity, alignment: .center)
        } else if let loadError {
            VStack(spacing: 10) {
                Text(loadError).font(RDS.ui(13)).foregroundStyle(RDS.rowError)
                Button("Retry") { Task { await load() } }.buttonStyle(ReaderButtonStyle())
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            Text("Loading…").font(RDS.ui(13)).foregroundStyle(RDS.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ViewBuilder
    private var sidePanel: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                if !outline.isEmpty {
                    panelTab("Contents", panel == .contents) { panel = .contents }
                }
                panelTab("Highlights", panel == .highlights) { panel = .highlights }
                Spacer()
                Button { panel = .none } label: { Image(systemName: "xmark") }
                    .buttonStyle(.borderless)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            if panel == .contents {
                List(outline) { item in
                    Button {
                        if let page = item.page {
                            goTo(page)
                            panel = .none
                        }
                    } label: {
                        Text(item.title)
                            .font(RDS.ui(13)).foregroundStyle(RDS.ink)
                            .padding(.leading, CGFloat(item.depth * 16))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowSeparator(.hidden)
                }
                .listStyle(.plain)
            } else {
                highlightsPanel
            }
        }
        .background(RDS.surface)
    }

    private func panelTab(_ label: String, _ selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(RDS.ui(13, weight: selected ? .semibold : .regular))
                .foregroundStyle(selected ? RDS.ink : RDS.muted)
        }
        .buttonStyle(.plain)
    }

    private var highlightsPanel: some View {
        Group {
            if highlights.isEmpty {
                Text("No highlights yet. Select text in the PDF and it becomes a highlight and a Note at once. Pin a note to keep adding pieces from other pages or columns to the same note.")
                    .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                    .padding(14)
                Spacer()
            } else {
                List(groupPdfHighlightsByNote(highlights)) { group in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(groupLabel(group))
                                .font(RDS.ui(11, weight: .semibold)).foregroundStyle(RDS.muted)
                            Spacer()
                            Button(pinned?.noteId == group.note ? "Pinned" : "Pin") {
                                if pinned?.noteId == group.note {
                                    pinned = nil
                                } else if let first = group.pieces.first {
                                    openBar(first, isNew: false)
                                    Task { await pin(first) }
                                }
                            }
                            .buttonStyle(ReaderButtonStyle())
                        }
                        Button {
                            cycleGroup(group)
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(groupQuoteText(group))
                                    .font(RDS.reading(13)).foregroundStyle(RDS.ink)
                                    .multilineTextAlignment(.leading)
                                if let take = group.pieces.first?.take, !take.isEmpty {
                                    Text(take).font(RDS.ui(12).italic()).foregroundStyle(RDS.muted)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        if let noteId = group.pieces.first?.noteId {
                            Button("Open note in Commonplace") {
                                openNote(noteId)
                            }
                            .buttonStyle(ReaderButtonStyle())
                        }
                    }
                    .padding(.vertical, 4)
                    .listRowSeparator(.hidden)
                }
                .listStyle(.plain)
            }
        }
    }

    private func groupLabel(_ group: PdfHighlightGroup) -> String {
        let pages = Set(group.pieces.map(\.page)).sorted()
        let pageText = pages.map(String.init).joined(separator: ", ")
        var parts = ["p. \(pageText)"]
        if group.pieces.count == 1, group.pieces.first?.isOcr == true { parts.insert("OCR", at: 0) }
        if group.pieces.count > 1 { parts.append("\(group.pieces.count) pieces") }
        return parts.joined(separator: " · ")
    }

    /// Panel click: jump to the piece and flash its mark (the
    /// web does not open the bar here; tapping the mark does).
    /// Repeated clicks cycle a multi-piece note's pieces.
    private func cycleGroup(_ group: PdfHighlightGroup) {
        let next = ((panelCycle[group.note] ?? -1) + 1) % group.pieces.count
        panelCycle[group.note] = next
        let piece = group.pieces[next]
        goTo(piece.page, flashRects: piece.rects)
    }

    private func groupQuoteText(_ group: PdfHighlightGroup) -> String {
        let joined = group.pieces.compactMap(\.quote).filter { !$0.isEmpty }
            .joined(separator: " … ")
        if joined.isEmpty { return "OCR image — no text read" }
        return joined.count > 160 ? String(joined.prefix(160)) + "…" : joined
    }

    private func barQuote(_ quote: String) -> some View {
        Text(String(quote.prefix(90)) + (quote.count > 90 ? "…" : ""))
            .font(RDS.reading(13).italic())
            .foregroundStyle(RDS.muted)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var highlightBar: some View {
        if let active {
            ReaderBarShell {
                HStack(spacing: 8) {
                    Text("\(active.highlight.isOcr ? "OCR" : "Highlighted") · p. \(active.highlight.page)")
                        .font(RDS.ui(13, weight: .semibold)).foregroundStyle(RDS.ink)
                    Button(active.isNew ? "Undo" : "Delete") { Task { await deleteActive() } }
                        .buttonStyle(ReaderButtonStyle())
                    Button(pinned?.noteId == active.highlight.noteId ? "Pinned" : "Pin") {
                        Task {
                            if pinned?.noteId == active.highlight.noteId { pinned = nil }
                            else { await pin(active.highlight) }
                        }
                    }
                    .buttonStyle(ReaderButtonStyle())
                    if let noteId = active.highlight.noteId {
                        Button("Note") { openNote(noteId) }
                            .buttonStyle(ReaderButtonStyle())
                    }
                    Spacer()
                    Button("Done") { dismissBar() }
                        .buttonStyle(ReaderButtonStyle())
                }
                if active.highlight.isOcr {
                    // The web's 3-row textarea: fixed height (an
                    // unbounded TextEditor swallows the window),
                    // surface ground instead of the editor's white.
                    ZStack(alignment: .topLeading) {
                        TextEditor(text: $ocrText)
                            .font(RDS.ui(13))
                            .scrollContentBackground(.hidden)
                            .frame(height: 58)
                            .readerInput(focused: $ocrFocused)
                        if ocrText.isEmpty {
                            Text("OCR read no text. Type it here, or retry OCR.")
                                .font(RDS.ui(13)).foregroundStyle(RDS.faint)
                                .padding(.leading, 13)
                                .padding(.top, 7)
                                .allowsHitTesting(false)
                        }
                    }
                    .onChange(of: ocrFocused) { _, focused in
                        touchBar()
                        if !focused { Task { await saveOcrText() } }
                    }
                    if ocrText.trimmingCharacters(in: .whitespaces).isEmpty {
                        Button("Retry OCR") { Task { await retryActiveOcr() } }
                            .buttonStyle(ReaderButtonStyle())
                            .disabled(ocrBusy)
                    }
                } else {
                    barQuote(active.highlight.quote ?? "")
                }
                TextField("Add a take…", text: $take)
                    .font(RDS.ui(13))
                    .readerInput(focused: $takeFocused)
                    .onChange(of: take) { _, _ in touchBar() }
                    .onSubmit {
                        Task { await flushTake() }
                        dismissBar()
                    }
                pillRow("Ideas", kind: .idea)
                pillRow("Piles", kind: .pile)
            }
        }
    }

    private func pillRow(_ label: String, kind: ReaderPillList.Kind) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label.uppercased())
                .font(RDS.ui(12)).tracking(12 * 0.04)
                .foregroundStyle(RDS.muted)
                .frame(width: 44, alignment: .leading)
                .padding(.top, 9)
            ReaderPillList(
                kind: kind,
                value: kind == .idea ? noteIdeas : notePiles,
                suggestions: { query in
                    let client = state.client
                    do {
                        if kind == .idea {
                            return try await client.autocompleteIdeas(query)
                                .map { PopulatedRef(id: $0._id ?? "", name: $0.name) }
                        }
                        return try await client.autocompletePiles(query)
                            .map { PopulatedRef(id: $0._id ?? "", name: $0.name) }
                    } catch { return [] }
                },
                onAddExisting: { addPill(kind: kind, pill: $0) },
                onCreateNew: { createPill(kind: kind, name: $0) },
                onRemove: { removePill(kind: kind, id: $0) },
                onInteract: { touchBar() })
        }
    }

    // MARK: Loading + navigation

    private func cacheURL(for record: PdfFileRecord) -> URL {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ReaderPDFs", isDirectory: true)
        return dir.appendingPathComponent("\(record.id)-\(record.sha256).pdf")
    }

    private func load() async {
        if document != nil { return }
        do {
            async let fresh = state.client.pdf(id: record.id)
            async let fetched = state.client.listPdfHighlights(id: record.id)
            record = try await fresh
            highlights = (try? await fetched) ?? []
            marksVersion += 1
            let dest = cacheURL(for: record)
            let cachedSize = (try? FileManager.default.attributesOfItem(atPath: dest.path)[.size] as? NSNumber)?.int64Value
            if cachedSize == nil || (record.size != nil && cachedSize != record.size) {
                try await state.client.downloadPdfFile(id: record.id, to: dest)
            }
            localURL = dest
            guard let doc = PDFDocument(url: dest) else {
                loadError = "Could not load this PDF."
                return
            }
            stripBakedAnnotations(from: doc)
            document = doc
            pageCount = doc.pageCount
            if record.pageCount != doc.pageCount {
                let client = state.client
                Task { _ = try? await client.updatePdfPageCount(id: record.id, pageCount: doc.pageCount) }
            }
            outline = flattenOutline(doc.outlineRoot, depth: 0)
            noTextLayer = (0..<min(3, doc.pageCount)).reduce(0) {
                $0 + (doc.page(at: $1)?.string?.count ?? 0)
            } < 20
            registerSearchObservers(doc)
            let saved = parsePdfPosition(
                UserDefaults.standard.string(forKey: pdfPositionKey(record.id)),
                pageCount: doc.pageCount)
            let linkedHighlight = initialHighlightId.flatMap { id in
                highlights.first(where: { $0._id == id })
            }
            let startPage = linkedHighlight?.page
                ?? initialPage.map { clampPdfPage(Double($0), pageCount: doc.pageCount) }
                ?? saved
            currentPage = startPage
            goToPage = startPage
            goToToken += 1
            if let linkedHighlight {
                flash = (linkedHighlight.page, linkedHighlight.rects, flash.token + 1)
            } else if initialPage == nil && saved > 1 {
                resumedPage = saved
            }
            if let firstWork = record.workRecords?.first?.id ?? record.works?.first?.id,
               let work = try? await state.client.work(id: firstWork) {
                let authors = (work.authors ?? []).compactMap(\.name).joined(separator: ", ")
                titleLine = [authors, record.filename].filter { !$0.isEmpty }.joined(separator: " · ")
            } else {
                titleLine = record.displayWorkName.isEmpty ? "" : record.filename
            }
            if let wid = workId,
               let siblings = try? await state.client.pdfsForWork(wid) {
                workPdfs = siblings
            }
        } catch {
            loadError = describeReaderError(error)
        }
    }

    /// Embedded PDF annotations (including highlights made by
    /// some other reader) never paint; only Commonplace's own
    /// overlay anchors, added after this pass, are visible.
    /// This mutates only the in-memory PDFDocument.
    private func stripBakedAnnotations(from document: PDFDocument) {
        for index in 0..<document.pageCount {
            guard let page = document.page(at: index) else { continue }
            for annotation in Array(page.annotations) {
                page.removeAnnotation(annotation)
            }
        }
    }

    private func flattenOutline(_ node: PDFOutline?, depth: Int) -> [OutlineItem] {
        guard let node else { return [] }
        var out: [OutlineItem] = []
        for index in 0..<node.numberOfChildren {
            guard let child = node.child(at: index) else { continue }
            if let title = child.label, !title.isEmpty {
                let page = child.destination?.page.map {
                    (document?.index(for: $0) ?? 0) + 1
                }
                out.append(OutlineItem(title: title, depth: depth, page: page))
            }
            out += flattenOutline(child, depth: depth + 1)
        }
        return out
    }

    private func goTo(_ page: Int, flashRects: [PdfRect] = []) {
        let target = clampPdfPage(Double(page), pageCount: pageCount)
        currentPage = target
        goToPage = target
        goToToken += 1
        savePositionNow()
        if !flashRects.isEmpty {
            flash = (target, flashRects, flash.token + 1)
        }
    }

    private func pageChanged(_ page: Int) {
        guard page != currentPage else { return }
        currentPage = page
        pageInput = ""
        positionSaveTask?.cancel()
        positionSaveTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if !Task.isCancelled { savePositionNow() }
        }
    }

    private func savePositionNow() {
        UserDefaults.standard.set(
            serializePdfPosition(currentPage), forKey: pdfPositionKey(record.id))
    }

    private func zoomBy(_ factor: Double) {
        fitPage = false
        zoom = min(2.5, max(0.6, zoom * factor))
    }

    // MARK: Find (PDFDocument notifications)

    private func registerSearchObservers(_ doc: PDFDocument) {
        let center = NotificationCenter.default
        center.addObserver(forName: .PDFDocumentDidFindMatch,
                           object: doc, queue: .main) { note in
            if let selection = note.userInfo?[PDFDocumentFoundSelectionKey] as? PDFSelection {
                searchSelections.append(selection)
                if searchSelections.count == 1 { jumpToMatch(0) }
            }
        }
        center.addObserver(forName: .PDFDocumentDidEndFind,
                           object: doc, queue: .main) { _ in
            searching = false
        }
    }

    private func runSearch() {
        guard let document else { return }
        document.cancelFindString()
        searchSelections = []
        searchIndex = 0
        let query = searchText.trimmingCharacters(in: .whitespaces)
        guard query.count >= 2 else { searching = false; return }
        searching = true
        document.beginFindString(query, withOptions: [.caseInsensitive])
    }

    private func jumpToMatch(_ index: Int) {
        guard !searchSelections.isEmpty else { return }
        searchIndex = ((index % searchSelections.count) + searchSelections.count) % searchSelections.count
        searchToken += 1
        if let page = searchSelections[searchIndex].pages.first,
           let document {
            currentPage = document.index(for: page) + 1
        }
    }

    private func openWork(_ id: String) {
        let deep = URL(string: "commonplace://work/\(id)")!
        if ReaderPlatform.canOpen(deep) {
            openURL(deep)
        } else if let web = state.webURL(path: "work/\(id)") {
            openURL(web)
        }
    }

    private func openNote(_ noteId: String) {
        let deep = URL(string: "commonplace://note/\(noteId)")!
        if ReaderPlatform.canOpen(deep) {
            openURL(deep)
        } else if let web = state.webURL(path: "note/\(noteId)") {
            openURL(web)
        }
    }

    private func addPageNote() async {
        guard let workId else { return }
        do {
            let note = try await state.client.createNoteForWorkPage(workId: workId, page: currentPage)
            state.showToast(.success, "Note created for page \(currentPage).")
            if let id = note._id { openNote(id) }
        } catch {
            // Toasted by the API error reporter.
        }
    }

    // MARK: Highlights + bar

    private func handleClick(page: Int, x: Double, y: Double) {
        guard let hit = pdfHighlightAtPoint(highlights, page: page, x: x, y: y),
              !hit.isPending else { return }
        Task {
            await flushTake()
            openBar(hit, isNew: false)
        }
    }

    private func createHighlight(page: Int, rects: [PdfRect], quote rawQuote: String) async {
        if saving { return }
        let quote = cleanPdfQuote(rawQuote)
        guard quote.count >= 2, !rects.isEmpty else { return }
        await flushTake()
        // Same passage already marked: open it, no new Note —
        // unless appending to a different pinned note (web rule).
        if let existing = highlights.first(where: { $0.page == page && ($0.quote ?? "") == quote }),
           pinned == nil || existing.noteId == pinned?.noteId {
            clearSelectionToken += 1
            openBar(existing, isNew: false)
            return
        }
        saving = true
        let temp = PdfHighlight(
            _id: "temp-\(Int(Date().timeIntervalSince1970 * 1000))",
            page: page, rects: rects, quote: quote)
        highlights.append(temp)
        marksVersion += 1
        let pin = pinned
        var appended: (text: String, appended: String)?
        do {
            let result: PdfHighlightCreateResult
            if let pin {
                let next = appendPdfPieceText(
                    current: pin.text, quote: quote, page: page,
                    previousPage: pin.pieces.last?.page)
                appended = next
                _ = try await state.client.updateNote(id: pin.noteId, NoteUpdate(text: next.text))
                result = try await state.client.createPdfHighlight(
                    id: record.id,
                    PdfHighlightInput(page: page, rects: rects, quote: quote,
                                      noteId: pin.noteId, piece: pin.pieces.count,
                                      workId: workId))
            } else {
                result = try await state.client.createPdfHighlight(
                    id: record.id,
                    PdfHighlightInput(page: page, rects: rects, quote: quote, workId: workId))
            }
            guard var highlight = result.highlight else { throw APIError.clientError(status: 0, message: "Highlight was not saved.") }
            if highlight.note == nil, let noteRef = result.note { highlight.note = noteRef }
            if result.existed == true, pin == nil,
               let known = highlights.first(where: { $0._id == highlight._id }) {
                // The server's bare anchor lacks take/ideas/piles;
                // the list's enriched copy is the one to open.
                highlight = known
            }
            highlights.removeAll { $0._id == temp._id || $0._id == highlight._id }
            highlights.append(highlight)
            marksVersion += 1
            clearSelectionToken += 1
            if let pin, let appended {
                pinned = PinnedNote(noteId: pin.noteId, text: appended.text, pieces: pin.pieces + [
                    PinPiece(highlightId: highlight.id, page: page, quote: quote,
                             kind: "text", appended: appended.appended),
                ])
            }
            openBar(highlight, isNew: result.existed != true)
        } catch {
            if let pin, let appended {
                _ = try? await state.client.updateNote(
                    id: pin.noteId, NoteUpdate(text: excisePdfAppended(appended.text, appended: appended.appended)))
            }
            highlights.removeAll { $0._id == temp._id }
            marksVersion += 1
            failedPending = (page, rects, quote)
        }
        saving = false
    }

    private func openBar(_ highlight: PdfHighlight, isNew: Bool) {
        ocrText = highlight.isOcr ? (highlight.quote ?? "") : ""
        let appending = pinned != nil && highlight.noteId == pinned?.noteId
        if !appending || highlight.take != nil {
            take = highlight.take ?? ""
            savedTake = highlight.take ?? ""
        }
        if !appending || highlight.ideas != nil { noteIdeas = highlight.ideas ?? [] }
        if !appending || highlight.piles != nil { notePiles = highlight.piles ?? [] }
        barTouched = false
        active = ActiveBar(highlight: highlight, isNew: isNew)
        armBarIdleDismiss()
    }

    private func dismissBar() {
        Task {
            await flushTake()
            await saveOcrText()
        }
        pinned = nil
        active = nil
        take = ""
        savedTake = ""
        noteIdeas = []
        notePiles = []
        barTouched = false
        barIdleTask?.cancel()
    }

    private func touchBar() {
        barTouched = true
        barIdleTask?.cancel()
    }

    private func armBarIdleDismiss() {
        barIdleTask?.cancel()
        barIdleTask = Task {
            try? await Task.sleep(nanoseconds: 15_000_000_000)
            if !Task.isCancelled, !barTouched, pinned == nil { dismissBar() }
        }
    }

    private func flushTake() async {
        guard let noteId = active?.highlight.noteId else { return }
        let value = take.trimmingCharacters(in: .whitespaces)
        if value == savedTake { return }
        savedTake = value
        let highlightId = active?.highlight._id
        _ = try? await state.client.updateNote(id: noteId, NoteUpdate(take: value))
        if let highlightId, let index = highlights.firstIndex(where: { $0._id == highlightId }) {
            highlights[index].take = value
        }
    }

    private func syncActivePills() {
        guard let id = active?.highlight._id,
              let index = highlights.firstIndex(where: { $0._id == id }) else { return }
        highlights[index].ideas = noteIdeas
        highlights[index].piles = notePiles
        highlights[index].take = take
        active?.highlight.ideas = noteIdeas
        active?.highlight.piles = notePiles
    }

    private func addPill(kind: ReaderPillList.Kind, pill: PopulatedRef) {
        guard let noteId = active?.highlight.noteId else { return }
        touchBar()
        if kind == .pile {
            if !notePiles.contains(where: { $0.id == pill.id }) { notePiles.append(pill) }
        } else if !noteIdeas.contains(where: { $0.id == pill.id }) { noteIdeas.append(pill) }
        syncActivePills()
        let client = state.client
        Task {
            do {
                _ = kind == .pile
                    ? try await client.addPileToNote(noteId: noteId, pileId: pill.id)
                    : try await client.addIdeaToNote(noteId: noteId, ideaId: pill.id)
            } catch {
                if kind == .pile { notePiles.removeAll { $0.id == pill.id } }
                else { noteIdeas.removeAll { $0.id == pill.id } }
                syncActivePills()
            }
        }
    }

    private func createPill(kind: ReaderPillList.Kind, name: String) {
        guard let noteId = active?.highlight.noteId else { return }
        touchBar()
        let client = state.client
        Task {
            do {
                let note = kind == .pile
                    ? try await client.createPileForNote(noteId: noteId, name: name)
                    : try await client.createIdeaForNote(noteId: noteId, name: name)
                let found = (kind == .pile ? note.piles : note.ideas)?
                    .first { ($0.name ?? "").lowercased() == name.lowercased() }
                if let found {
                    if kind == .pile {
                        if !notePiles.contains(where: { $0.id == found.id }) { notePiles.append(found) }
                    } else if !noteIdeas.contains(where: { $0.id == found.id }) { noteIdeas.append(found) }
                    syncActivePills()
                }
            } catch {}
        }
    }

    private func removePill(kind: ReaderPillList.Kind, id: String) {
        guard let noteId = active?.highlight.noteId else { return }
        touchBar()
        let removed = (kind == .pile ? notePiles : noteIdeas).first { $0.id == id }
        if kind == .pile { notePiles.removeAll { $0.id == id } }
        else { noteIdeas.removeAll { $0.id == id } }
        syncActivePills()
        let client = state.client
        Task {
            do {
                _ = kind == .pile
                    ? try await client.removePileFromNote(noteId: noteId, pileId: id)
                    : try await client.removeIdeaFromNote(noteId: noteId, ideaId: id)
            } catch {
                if let removed {
                    if kind == .pile { notePiles.append(removed) } else { noteIdeas.append(removed) }
                    syncActivePills()
                }
            }
        }
    }

    // MARK: Pin-to-append + delete

    /// Pieces are rebuilt from the note's existing marks —
    /// including each piece's appended chunk, so excising one
    /// later removes exactly its text — exactly like the web,
    /// so pinning an old note works after reload.
    private func pin(_ highlight: PdfHighlight) async {
        guard let noteId = highlight.noteId else { return }
        let group = groupPdfHighlightsByNote(highlights).first { $0.note == noteId }?.pieces
            ?? [highlight]
        var text = group.compactMap(\.quote).filter { !$0.isEmpty }
            .joined(separator: "\n\n")
        if let note = (try? await state.client.note(id: noteId))?.first {
            if let noteText = note.text, !noteText.isEmpty { text = noteText }
            if let noteTake = note.take, !noteTake.isEmpty {
                take = noteTake
                savedTake = noteTake
            }
        }
        var pieces: [PinPiece] = []
        var built = ""
        for (index, piece) in group.enumerated() {
            let quote = piece.quote ?? ""
            if index == 0 {
                built = quote
                pieces.append(PinPiece(highlightId: piece.id, page: piece.page,
                                       quote: quote, kind: piece.kind ?? "text",
                                       appended: ""))
            } else {
                let next = appendPdfPieceText(
                    current: built, quote: quote, page: piece.page,
                    previousPage: group[index - 1].page)
                built = next.text
                pieces.append(PinPiece(highlightId: piece.id, page: piece.page,
                                       quote: quote, kind: piece.kind ?? "text",
                                       appended: quote.isEmpty ? "" : next.appended))
            }
        }
        pinned = PinnedNote(noteId: noteId, text: text, pieces: pieces)
        barIdleTask?.cancel()
        state.showToast(.info, "Pinned. Selections and OCR captures now append to this note, on any page.")
    }

    private func deleteActive() async {
        guard let current = active, let highlightId = current.highlight._id else { return }
        let pin = pinned
        let multiPiece = pin != nil && pin?.noteId == current.highlight.noteId && (pin?.pieces.count ?? 0) > 1
        do {
            _ = try await state.client.deletePdfHighlight(
                id: record.id, highlightId: highlightId, keepNote: multiPiece)
        } catch { return }
        highlights.removeAll { $0._id == highlightId }
        marksVersion += 1
        if multiPiece, let pin {
            let piece = pin.pieces.first { $0.highlightId == highlightId }
            let remaining = pin.pieces.filter { $0.highlightId != highlightId }
            let newText = excisePdfAppended(pin.text, appended: piece?.appended ?? "")
            _ = try? await state.client.updateNote(id: pin.noteId, NoteUpdate(text: newText))
            pinned = PinnedNote(noteId: pin.noteId, text: newText, pieces: remaining)
            state.showToast(.success, "Last piece removed. Note kept, still pinned.")
            if let last = highlights.first(where: { $0._id == remaining.last?.highlightId }) {
                // As new, like the web: Undo in the bar chains
                // to removing this piece too.
                openBar(last, isNew: true)
            } else {
                active = nil
            }
        } else {
            if pin?.noteId == current.highlight.noteId { pinned = nil }
            active = nil
            state.showToast(.success, current.isNew ? "Highlight undone." : "Highlight deleted.")
        }
    }

    // MARK: OCR region capture

    /// Re-render the page region at 2-4x (~1600px wide, capped
    /// like the web) and crop it to a PNG for the note image.
    private func cropPageRegion(page number: Int, rect: PdfRect) throws -> Data {
        guard let document, let page = document.page(at: number - 1) else {
            throw APIError.clientError(status: 0, message: "PDF not loaded")
        }
        let bounds = page.bounds(for: .mediaBox)
        var scale = min(4, max(2, 1600 / max(1, rect.w * Double(bounds.width))))
        while Double(bounds.width) * scale * (Double(bounds.height) * scale) > 16_000_000 {
            scale *= 0.8
        }
        let fullSize = CGSize(width: bounds.width * CGFloat(scale),
                              height: bounds.height * CGFloat(scale))
        let image = page.thumbnail(of: fullSize, for: .mediaBox)
        #if os(macOS)
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            throw APIError.clientError(status: 0, message: "Could not encode the cropped image")
        }
        #else
        guard let cg = image.cgImage else {
            throw APIError.clientError(status: 0, message: "Could not encode the cropped image")
        }
        #endif
        let cropRect = CGRect(
            x: rect.x * Double(cg.width), y: rect.y * Double(cg.height),
            width: max(1, rect.w * Double(cg.width)), height: max(1, rect.h * Double(cg.height)))
        guard let cropped = cg.cropping(to: cropRect) else {
            throw APIError.clientError(status: 0, message: "Could not encode the cropped image")
        }
        #if os(macOS)
        guard let data = NSBitmapImageRep(cgImage: cropped).representation(using: .png, properties: [:])
        else { throw APIError.clientError(status: 0, message: "Could not encode the cropped image") }
        #else
        guard let data = UIImage(cgImage: cropped).pngData()
        else { throw APIError.clientError(status: 0, message: "Could not encode the cropped image") }
        #endif
        return data
    }

    private func captureOcr(page: Int, rect: PdfRect, retryNoteId: String? = nil) async {
        guard let workId else { return }
        ocrBusy = true
        ocrFailed = nil
        let pin = pinned
        var noteId = retryNoteId ?? pin?.noteId
        do {
            let blob = try ocrBlob ?? cropPageRegion(page: page, rect: rect)
            ocrBlob = blob
            if noteId == nil {
                let note = try await state.client.createNoteForWorkPage(workId: workId, page: page)
                guard let id = note._id else { throw APIError.clientError(status: 0, message: "Note was not created") }
                noteId = id
            }
            guard let resolvedNoteId = noteId else { throw APIError.clientError(status: 0, message: "Note was not created") }
            var text = (try await state.client.uploadNoteImageText(
                noteId: resolvedNoteId, data: blob, filename: "pdf-page-\(page).png") ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            var appended: (text: String, appended: String)?
            if let pin {
                if text.hasPrefix(pin.text), text.count > pin.text.count {
                    text = String(text.dropFirst(pin.text.count))
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                } else if text == pin.text.trimmingCharacters(in: .whitespacesAndNewlines) || text.isEmpty {
                    let all = (try? await state.client.ocrText(noteId: resolvedNoteId)) ?? ""
                    let chunks = all.components(separatedBy: "\n\n")
                        .filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                    text = chunks.last?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                }
                if !text.isEmpty {
                    let next = appendPdfPieceText(
                        current: pin.text, quote: text, page: page,
                        previousPage: pin.pieces.last?.page)
                    appended = next
                    _ = try await state.client.updateNote(id: pin.noteId, NoteUpdate(text: next.text))
                }
            }
            let result = try await state.client.createPdfHighlight(
                id: record.id,
                PdfHighlightInput(page: page, rects: [rect], quote: text, kind: "ocr",
                                  noteId: resolvedNoteId,
                                  piece: pin.map { $0.pieces.count }, workId: workId))
            guard var highlight = result.highlight else { throw APIError.clientError(status: 0, message: "OCR mark was not saved") }
            if highlight.note == nil { highlight.note = result.note }
            highlights.removeAll { $0._id == highlight._id }
            highlights.append(highlight)
            marksVersion += 1
            ocrBlob = nil
            if let pin {
                pinned = PinnedNote(noteId: pin.noteId, text: appended?.text ?? pin.text, pieces: pin.pieces + [
                    PinPiece(highlightId: highlight.id, page: page, quote: text,
                             kind: "ocr", appended: appended?.appended ?? ""),
                ])
            }
            openBar(highlight, isNew: true)
            if text.isEmpty {
                state.showToast(.error, "OCR read no text. The image note is saved; retry from the bar.")
            }
        } catch {
            ocrFailed = (page, rect, noteId, describeReaderError(error))
        }
        ocrBusy = false
    }

    private func retryActiveOcr() async {
        guard let current = active, let noteId = current.highlight.noteId else { return }
        ocrBusy = true
        let text = ((try? await state.client.retryNoteOcr(noteId: noteId)) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            ocrText = text
            if let index = highlights.firstIndex(where: { $0._id == current.highlight._id }) {
                highlights[index].quote = text
            }
            active?.highlight.quote = text
        } else {
            state.showToast(.error, "OCR still read no text. The image note is saved.")
        }
        ocrBusy = false
    }

    private func saveOcrText() async {
        guard let current = active, current.highlight.isOcr,
              let noteId = current.highlight.noteId else { return }
        let text = ocrText.trimmingCharacters(in: .whitespacesAndNewlines)
        if text == (current.highlight.quote ?? "") { return }
        _ = try? await state.client.updateNote(id: noteId, NoteUpdate(text: text))
        if let index = highlights.firstIndex(where: { $0._id == current.highlight._id }) {
            highlights[index].quote = text
        }
        active?.highlight.quote = text
    }
}

extension View {
    /// Hardware-keyboard paging on iOS (arrows/space turn a
    /// page, j/k scroll 40% — the web's keys). The Mac needs
    /// none of this: PDFView there owns arrows/space natively
    /// and ReaderPdfViewMac handles j/k itself.
    @ViewBuilder
    func pdfTouchPagingKeys(
        isTyping: @escaping () -> Bool,
        onPageDelta: @escaping (Int) -> Void,
        onScroll: @escaping (Double) -> Void
    ) -> some View {
        #if os(iOS)
        self
            .onKeyPress(keys: [.leftArrow, .rightArrow, .space]) { press in
                if isTyping() { return .ignored }
                switch press.key {
                case .leftArrow: onPageDelta(-1)
                case .rightArrow: onPageDelta(1)
                default: onPageDelta(press.modifiers.contains(.shift) ? -1 : 1)
                }
                return .handled
            }
            .onKeyPress("j") {
                if isTyping() { return .ignored }
                onScroll(0.4)
                return .handled
            }
            .onKeyPress("k") {
                if isTyping() { return .ignored }
                onScroll(-0.4)
                return .handled
            }
        #else
        self
        #endif
    }
}
