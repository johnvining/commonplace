import CommonplaceKit
import PDFKit
import SwiftUI

/// First native PDF surface (#484/#485, first slice of
/// #476/#478): opens an attached PDF at a 1-based page so find
/// passages and Work page chips land somewhere real. Downloads
/// the file with the session cookie (`GET /pdf/:id/file`) and
/// renders with PDFKit. Highlighting, note creation, OCR select,
/// find-in-document, and resume position are the remaining
/// parity work in #476/#478.
struct PdfReaderView: View {
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss

    let pdfId: String
    var page: Int = 1
    var title: String?

    @State private var document: PDFDocument?
    @State private var loadError: String?
    @State private var currentPage = 1
    @State private var pageCount = 0
    @State private var hasTextLayer = true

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
                Button("Done") { dismiss() }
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
                    initialPage: page,
                    onPageChange: { currentPage = $0 })
            } else {
                LoadStateView(state: .loading)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
            }
        }
        .background(DS.background)
        .task { await load() }
    }

    private func load() async {
        loadError = nil
        do {
            let data = try await state.client.pdfFileData(id: pdfId)
            guard let doc = PDFDocument(data: data) else {
                loadError = "That file is not a readable PDF."
                return
            }
            document = doc
            pageCount = doc.pageCount
            currentPage = min(max(page, 1), max(doc.pageCount, 1))
            hasTextLayer = (0..<min(doc.pageCount, 5)).contains { i in
                !(doc.page(at: i)?.string ?? "")
                    .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
        } catch {
            loadError = "Could not load the PDF: \(describe(error))"
        }
    }
}

/// PDFKit in SwiftUI, same setup on both platforms: continuous
/// single-page scroll, auto-scaled, opened at `initialPage`
/// (1-based, clamped).
private struct PdfKitView: View {
    let document: PDFDocument
    let initialPage: Int
    let onPageChange: (Int) -> Void

    var body: some View {
        #if os(macOS)
        PdfKitNSView(document: document, initialPage: initialPage, onPageChange: onPageChange)
        #else
        PdfKitUIView(document: document, initialPage: initialPage, onPageChange: onPageChange)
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
        deinit {
            if let token { NotificationCenter.default.removeObserver(token) }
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
    }
}
#else
private struct PdfKitUIView: UIViewRepresentable {
    let document: PDFDocument
    let initialPage: Int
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
    }
}
#endif
