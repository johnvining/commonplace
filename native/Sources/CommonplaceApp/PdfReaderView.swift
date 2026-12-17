import CommonplaceKit
import PDFKit
import SwiftUI

/// Native PDF surface (#484/#485, first slice of #476/#478):
/// opens an attached PDF so find passages and Work page chips
/// land somewhere real. Downloads the file with the session
/// cookie (`GET /pdf/:id/file`) and renders with PDFKit.
/// Highlighting, note creation, OCR select, and find-in-document
/// remain in #476/#478; reading position sync is #488/#489.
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

    @State private var document: PDFDocument?
    @State private var loadError: String?
    @State private var currentPage = 1
    @State private var initialPage = 1
    @State private var resumedPage = 0
    @State private var pageCount = 0
    @State private var hasTextLayer = true
    @State private var pageCommand: PdfPageCommand?
    @State private var pendingPosition: PdfReadingPosition?
    @State private var positionSaveTask: Task<Void, Never>?
    @State private var programmaticPage: Int?
    @State private var suppressPositionSaveUntil: Date?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "doc.text")
                    .font(DS.ui(13)).foregroundStyle(DS.muted)
                Text(title ?? "PDF")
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
                    Text("This PDF has no text layer (scanned pages). Reading works; text search and highlighting need OCR, which the web reader does with OCR select.")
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
                    onPageChange: recordPageChange)
            } else {
                LoadStateView(state: .loading)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
            }
        }
        .background(DS.background)
        .task { await load() }
        .onDisappear { flushPendingPosition() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background || phase == .inactive {
                flushPendingPosition()
            }
        }
    }

    private func load() async {
        loadError = nil
        do {
            async let fileData = state.client.pdfFileData(id: pdfId)
            async let serverPosition = fetchServerPosition()
            let data = try await fileData
            guard let doc = PDFDocument(data: data) else {
                loadError = "That file is not a readable PDF."
                return
            }
            let count = max(doc.pageCount, 1)
            pageCount = count
            if let page {
                // A deep link wins over resume. Its first page
                // notification is real navigation, so it saves.
                initialPage = PdfReadingPositionSync.clampPage(page, pageCount: count)
                currentPage = initialPage
                resumedPage = 0
                programmaticPage = nil
                suppressPositionSaveUntil = nil
                savePosition(page: initialPage)
            } else {
                let local = PdfReadingPositionSync.parseStoredPosition(
                    UserDefaults.standard.string(forKey: Self.positionDefaultsKey(pdfId)),
                    pageCount: count)
                let choice = PdfReadingPositionSync.chooseResumePosition(
                    local: local, server: await serverPosition, pageCount: count)
                initialPage = choice.page
                currentPage = choice.page
                resumedPage = choice.page > 1 ? choice.page : 0
                if let position = choice.position {
                    storeLocalPosition(position)
                    programmaticPage = position.page
                    suppressPositionSaveUntil = Date().addingTimeInterval(1.5)
                    if choice.pushLocal {
                        let client = state.client
                        Task {
                            _ = try? await client.updatePdfReadingPosition(
                                id: pdfId, position: position)
                        }
                    }
                }
            }
            document = doc
            hasTextLayer = (0..<min(doc.pageCount, 5)).contains { i in
                !(doc.page(at: i)?.string ?? "")
                    .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
        } catch {
            loadError = "Could not load the PDF: \(describe(error))"
        }
    }

    private func fetchServerPosition() async -> PdfReadingPosition? {
        guard page == nil else { return nil }
        return try? await state.client.pdfReadingPosition(id: pdfId)
    }

    private static func positionDefaultsKey(_ pdfId: String) -> String {
        "commonplace-pdf-position:\(pdfId)"
    }

    private func storeLocalPosition(_ position: PdfReadingPosition) {
        UserDefaults.standard.set(
            PdfReadingPositionSync.serializePosition(position),
            forKey: Self.positionDefaultsKey(pdfId))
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

    private func savePosition(page: Int) {
        let position = PdfReadingPosition(page: page, updatedAt: Date())
        storeLocalPosition(position)
        pendingPosition = position
        positionSaveTask?.cancel()
        positionSaveTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 800_000_000)
            guard !Task.isCancelled else { return }
            flushPendingPosition()
        }
    }

    private func flushPendingPosition() {
        guard let position = pendingPosition else { return }
        pendingPosition = nil
        positionSaveTask?.cancel()
        positionSaveTask = nil
        let client = state.client
        Task {
            _ = try? await client.updatePdfReadingPosition(
                id: pdfId, position: position)
        }
    }

    private func startOver() {
        resumedPage = 0
        programmaticPage = nil
        suppressPositionSaveUntil = nil
        currentPage = 1
        pageCommand = PdfPageCommand(
            page: 1, sequence: (pageCommand?.sequence ?? 0) + 1)
        savePosition(page: 1)
        flushPendingPosition()
    }
}

private struct PdfPageCommand: Equatable {
    var page: Int
    var sequence: Int
}

/// PDFKit in SwiftUI, same setup on both platforms: continuous
/// single-page scroll, auto-scaled, opened at `initialPage`
/// (1-based, clamped).
private struct PdfKitView: View {
    let document: PDFDocument
    let initialPage: Int
    let pageCommand: PdfPageCommand?
    let onPageChange: (Int) -> Void

    var body: some View {
        #if os(macOS)
        PdfKitNSView(
            document: document, initialPage: initialPage,
            pageCommand: pageCommand, onPageChange: onPageChange)
        #else
        PdfKitUIView(
            document: document, initialPage: initialPage,
            pageCommand: pageCommand, onPageChange: onPageChange)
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
        deinit {
            if let token { NotificationCenter.default.removeObserver(token) }
        }
    }

    static func applyPageCommand(
        _ view: PDFView, coordinator: Coordinator, command: PdfPageCommand?
    ) {
        guard let command, coordinator.lastPageCommandSequence != command.sequence,
              let document = view.document else { return }
        coordinator.lastPageCommandSequence = command.sequence
        let target = min(max(command.page - 1, 0), max(document.pageCount - 1, 0))
        if let page = document.page(at: target) {
            view.go(to: page)
        }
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
    let pageCommand: PdfPageCommand?
    let onPageChange: (Int) -> Void

    func makeCoordinator() -> PdfKitView.Coordinator { PdfKitView.Coordinator() }

    func makeNSView(context: Context) -> PDFView {
        let view = PDFView()
        PdfKitView.configure(view, document: document, initialPage: initialPage)
        PdfKitView.observePageChanges(view, coordinator: context.coordinator, onPageChange: onPageChange)
        return view
    }

    func updateNSView(_ view: PDFView, context: Context) {
        if view.document !== document {
            PdfKitView.configure(view, document: document, initialPage: initialPage)
        }
        PdfKitView.applyPageCommand(
            view, coordinator: context.coordinator, command: pageCommand)
    }
}
#else
private struct PdfKitUIView: UIViewRepresentable {
    let document: PDFDocument
    let initialPage: Int
    let pageCommand: PdfPageCommand?
    let onPageChange: (Int) -> Void

    func makeCoordinator() -> PdfKitView.Coordinator { PdfKitView.Coordinator() }

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        PdfKitView.configure(view, document: document, initialPage: initialPage)
        PdfKitView.observePageChanges(view, coordinator: context.coordinator, onPageChange: onPageChange)
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document {
            PdfKitView.configure(view, document: document, initialPage: initialPage)
        }
        PdfKitView.applyPageCommand(
            view, coordinator: context.coordinator, command: pageCommand)
    }
}
#endif
