#if os(macOS)
import CommonplaceKit
import SwiftUI

/// The native Mac reading app's shell: a sidebar between the
/// two reading surfaces the web keeps apart — the Read Later
/// queue and PDFs (attached to Works on the web; a library of
/// their own here). The queue/reader themselves are the shared
/// Reader views; only the chrome is Mac-shaped.
struct ReaderMacRootView: View {
    @EnvironmentObject var state: ReaderState

    private enum Section: String, CaseIterable, Identifiable {
        case readLater = "Read later"
        case pdfs = "PDFs"
        var id: String { rawValue }
        var symbol: String {
            switch self {
            case .readLater: return "bookmark"
            case .pdfs: return "doc.richtext"
            }
        }
    }

    @State private var section: Section? = .readLater

    var body: some View {
        NavigationSplitView {
            List(Section.allCases, selection: $section) { item in
                Label(item.rawValue, systemImage: item.symbol)
                    .font(RDS.ui(13))
                    .tag(item)
            }
            .navigationSplitViewColumnWidth(min: 190, ideal: 210, max: 260)
            .navigationTitle("Read Later")
        } detail: {
            switch section ?? .readLater {
            case .readLater:
                ArticleListView()
            case .pdfs:
                PdfLibraryView()
            }
        }
        .onChange(of: state.pdfImportRequest) { _, _ in section = .pdfs }
        .onChange(of: state.droppedPDFURLs) { _, urls in
            if !urls.isEmpty { section = .pdfs }
        }
        .onChange(of: state.pendingPdf) { _, request in
            if request != nil { section = .pdfs }
        }
        .task {
            if state.pendingPdf != nil || !state.droppedPDFURLs.isEmpty {
                section = .pdfs
            }
        }
    }
}
#endif
