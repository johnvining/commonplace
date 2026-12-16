import CommonplaceKit
import SwiftUI
import UniformTypeIdentifiers

/// The reading apps' PDF library, shared by iOS and Mac (web WorkPdfs is its rows +
/// upload + remove, gathered into one list of every stored
/// PDF). Reading a row opens the PDFKit reader; adding one
/// attaches it to a chosen Work by the same deduped upload.
struct PdfLibraryView: View {
    @EnvironmentObject var state: ReaderState
    @State private var pdfs: [PdfFileRecord] = []
    @State private var hasLoaded = false
    @State private var loadError: String?
    @State private var search = ""
    @State private var pendingDelete: PdfFileRecord?
    @State private var showImporter = false
    @State private var pendingUploads: [URL] = []
    @State private var showWorkPicker = false
    @State private var uploading = false
    @State private var path: [ReaderPdfRoute] = []
    @State private var openRequests: [String: ReaderPdfOpenRequest] = [:]

    /// Separator-insensitive contains, so "frontier thesis"
    /// matches frontier-thesis.pdf and vice versa.
    private static func normalized(_ text: String) -> String {
        text.lowercased()
            .replacingOccurrences(of: "[-_]+", with: " ", options: .regularExpression)
    }

    private var filtered: [PdfFileRecord] {
        let query = Self.normalized(search.trimmingCharacters(in: .whitespaces))
        if query.isEmpty { return pdfs }
        return pdfs.filter { pdf in
            if Self.normalized(pdf.filename).contains(query) { return true }
            // Every linked Work's name, from either ref shape.
            return pdf.workNames.contains {
                Self.normalized($0).contains(query)
            }
        }
    }

    var body: some View {
        NavigationStack(path: $path) {
            VStack(alignment: .leading, spacing: 0) {
                header
                content
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(RDS.background)
            .navigationTitle("PDFs")
            .readerInlineTitle()
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button {
                        showImporter = true
                    } label: {
                        Label("Add PDF", systemImage: "plus")
                    }
                    .help("Attach a PDF to a work")
                    Button {
                        Task { await load() }
                    } label: {
                        Label("Reload", systemImage: "arrow.clockwise")
                    }
                }
            }
            .navigationDestination(for: ReaderPdfRoute.self) { route in
                if let pdf = pdfs.first(where: { $0.id == route.id }) {
                    PdfReaderView(
                        pdf: pdf,
                        initialPage: openRequests[route.id]?.page,
                        initialHighlightId: openRequests[route.id]?.highlightId,
                        onSwitchPdf: switchPdf)
                } else {
                    Text("This PDF could not be found.")
                        .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                }
            }
        }
        .task {
            await load()
            // A cold-launch Open-In/Finder drop lands before
            // this view exists, so consume on appear too.
            consumeDropped(state.droppedPDFURLs)
            consumePendingPdf()
        }
        .onChange(of: state.pendingPdf) { _, _ in
            consumePendingPdf()
        }
        .onChange(of: path) { _, newPath in
            // A deep-link request is spent once its reader pops.
            openRequests = openRequests.filter { entry in
                newPath.contains { $0.id == entry.key }
            }
        }
        .onChange(of: state.pdfImportRequest) { old, new in
            if new > old { showImporter = true }
        }
        .onChange(of: state.droppedPDFURLs) { _, urls in
            consumeDropped(urls)
        }
        .fileImporter(
            isPresented: $showImporter,
            allowedContentTypes: [.pdf],
            allowsMultipleSelection: true
        ) { result in
            if case .success(let urls) = result, !urls.isEmpty {
                pendingUploads = urls
                showWorkPicker = true
            }
        }
        .sheet(isPresented: $showWorkPicker) {
            PdfWorkPickerSheet(count: pendingUploads.count) { workId in
                showWorkPicker = false
                if let workId { Task { await upload(to: workId) } } else { pendingUploads = [] }
            }
            .environmentObject(state)
        }
        .alert(item: $pendingDelete) { pdf in
            Alert(
                title: Text("Remove \(pdf.filename)?"),
                message: Text("Highlight notes are kept."),
                primaryButton: .destructive(Text("Remove")) { Task { await remove(pdf) } },
                secondaryButton: .cancel())
        }
        .onDrop(of: [.fileURL], isTargeted: nil) { providers in
            Task { await collectDropped(providers) }
            return true
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("PDFs")
                .font(RDS.reading(28, weight: .semibold))
                .foregroundStyle(RDS.ink)
            TextField("Filter by filename or work", text: $search)
                .font(RDS.ui(14))
                .autocorrectionDisabled()
                .readerInput()
                .accessibilityLabel("Filter PDFs")
            if uploading {
                Text("Uploading…")
                    .font(RDS.ui(12)).foregroundStyle(RDS.muted)
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 12)
        .frame(maxWidth: RDS.listMaxWidth, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .center)
    }

    @ViewBuilder
    private var content: some View {
        if !hasLoaded {
            Text("Loading…").font(RDS.ui(13)).foregroundStyle(RDS.muted)
                .readerListColumn()
        } else if let loadError {
            VStack(alignment: .leading, spacing: 8) {
                Text(loadError).font(RDS.ui(13)).foregroundStyle(RDS.rowError)
                Button("Retry") { Task { await load() } }
                    .buttonStyle(ReaderButtonStyle())
            }
            .readerListColumn()
        } else if filtered.isEmpty {
            Text(search.isEmpty
                 ? "No PDFs yet. Add one — or attach PDFs to works on the web."
                 : "No PDFs match.")
                .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                .readerListColumn()
        } else {
            #if os(macOS)
            // A SwiftUI List adds its own row inset on top of
            // listRowInsets on macOS, pushing rows right of the
            // header; a stack in the same column aligns exactly.
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(filtered) { pdf in
                        rowLink(pdf)
                    }
                }
                .readerListColumn()
            }
            #else
            List(filtered) { pdf in
                rowLink(pdf)
                    .listRowBackground(RDS.background)
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button("Remove", systemImage: "trash", role: .destructive) {
                            pendingDelete = pdf
                        }
                    }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .frame(maxWidth: RDS.listMaxWidth)
            .frame(maxWidth: .infinity, alignment: .center)
            #endif
        }
    }

    private func rowLink(_ pdf: PdfFileRecord) -> some View {
        NavigationLink(value: pdf.readerRoute) {
            row(pdf)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contextMenu {
            Button(role: .destructive) { pendingDelete = pdf } label: {
                Label("Remove", systemImage: "trash")
            }
        }
    }

    private func row(_ pdf: PdfFileRecord) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(pdf.displayWorkName.isEmpty ? pdf.filename : pdf.displayWorkName)
                .font(RDS.reading(19, weight: .semibold))
                .foregroundStyle(RDS.ink)
                .lineLimit(2)
            Text(metaLine(pdf))
                .font(RDS.ui(12))
                .foregroundStyle(RDS.muted)
        }
        .padding(.vertical, 5)
        .contentShape(Rectangle())
    }

    private func metaLine(_ pdf: PdfFileRecord) -> String {
        var parts: [String] = [pdf.filename]
        if let pages = pdf.pageCount { parts.append("\(pages) pages") }
        if let size = pdf.size, size > 0 { parts.append(Self.formatSize(size)) }
        let count = pdf.highlightCount ?? pdf.highlights?.count ?? 0
        if count > 0 { parts.append(count == 1 ? "1 highlight" : "\(count) highlights") }
        return parts.joined(separator: " · ")
    }

    /// Web formatSize (WorkPdfs.tsx), exactly: bytes under
    /// 1 KB, rounded KB, one-decimal MB.
    static func formatSize(_ bytes: Int64) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return "\(Int((Double(bytes) / 1024).rounded())) KB" }
        return String(format: "%.1f MB", Double(bytes) / 1048576)
    }

    private func load() async {
        do {
            pdfs = try await state.client.pdfs()
            loadError = nil
            await resolveWorkNames()
        } catch {
            if loadError == nil { loadError = describeReaderError(error) }
            // The API error reporter toasts as usual.
        }
        hasLoaded = true
    }

    /// Route a Work-page deep link into this stack. If the
    /// record is not in the loaded library yet, fetch just it
    /// so an older/filtered list cannot strand the link.
    private func consumePendingPdf() {
        guard let request = state.pendingPdf else { return }
        if pdfs.contains(where: { $0.id == request.pdfId }) {
            open(request)
            return
        }
        guard hasLoaded else { return }
        Task {
            do {
                let fetched = try await state.client.pdf(id: request.pdfId)
                if !pdfs.contains(where: { $0.id == fetched.id }) {
                    pdfs.insert(fetched, at: 0)
                }
                open(request)
            } catch {
                loadError = describeReaderError(error)
                state.pendingPdf = nil
            }
        }
    }

    private func open(_ request: ReaderPdfOpenRequest) {
        openRequests[request.pdfId] = request
        path = [ReaderPdfRoute(id: request.pdfId)]
        state.pendingPdf = nil
    }

    private func switchPdf(_ candidate: PdfFileRecord) {
        if !pdfs.contains(where: { $0.id == candidate.id }) {
            pdfs.insert(candidate, at: 0)
        }
        path = [candidate.readerRoute]
    }

    /// Rows title and search by Work name. When the list
    /// response carries only bare Work ids (older server
    /// builds), fetch the missing names once per Work and
    /// patch them into the records.
    private func resolveWorkNames() async {
        let missing = Set(pdfs.flatMap { pdf in
            pdf.resolvedWorkRefs.filter { ($0.name ?? "").isEmpty }.map(\.id)
        })
        guard !missing.isEmpty else { return }
        let client = state.client
        var names: [String: String] = [:]
        await withTaskGroup(of: (String, String?).self) { group in
            for id in missing {
                group.addTask { (id, (try? await client.work(id: id))?.name) }
            }
            for await (id, name) in group {
                if let name, !name.isEmpty { names[id] = name }
            }
        }
        guard !names.isEmpty else { return }
        pdfs = pdfs.map { pdf in
            var pdf = pdf
            pdf.workRecords = pdf.resolvedWorkRefs.map { ref in
                (ref.name?.isEmpty == false)
                    ? ref
                    : PopulatedRef(id: ref.id, name: names[ref.id])
            }
            return pdf
        }
    }

    private func remove(_ pdf: PdfFileRecord) async {
        do {
            _ = try await state.client.deletePdf(id: pdf.id)
            pdfs.removeAll { $0.id == pdf.id }
            state.showToast(.success, "Removed.")
        } catch {
            // Toasted by the API error reporter.
        }
    }

    /// Files handed in from outside (Finder Open With and
    /// window drops on the Mac, Open-In on iOS) wait in
    /// ReaderState; take them exactly once into the picker.
    private func consumeDropped(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        state.droppedPDFURLs = []
        pendingUploads = urls
        showWorkPicker = true
    }

    private func collectDropped(_ providers: [NSItemProvider]) async {
        var urls: [URL] = []
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            if let item = try? await provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier),
               let data = item as? Data,
               let url = URL(dataRepresentation: data, relativeTo: nil),
               url.pathExtension.lowercased() == "pdf" {
                urls.append(url)
            }
        }
        if !urls.isEmpty {
            pendingUploads = urls
            showWorkPicker = true
        } else if !providers.isEmpty {
            state.showToast(.error, "That is not a PDF.")
        }
    }

    private func upload(to workId: String) async {
        let files = pendingUploads
        pendingUploads = []
        uploading = true
        for file in files {
            let scoped = file.startAccessingSecurityScopedResource()
            do {
                let result = try await state.client.uploadPdf(workId: workId, fileURL: file)
                state.showToast(.success, result.existed == true
                    ? "That PDF was already stored; linked to this work."
                    : "Added \(file.lastPathComponent).")
            } catch {
                // Toasted by the API error reporter.
            }
            if scoped { file.stopAccessingSecurityScopedResource() }
        }
        uploading = false
        await load()
    }
}

/// Pick the Work a chosen PDF attaches to (web upload is
/// per-Work; the native library picker asks once per batch).
private struct PdfWorkPickerSheet: View {
    @EnvironmentObject var state: ReaderState
    @Environment(\.dismiss) private var dismiss
    var count: Int
    var onPick: (String?) -> Void

    @State private var query = ""
    @State private var results: [Work] = []
    @State private var picked: Work?

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                Text(count == 1 ? "Attach this PDF to…" : "Attach these \(count) PDFs to…")
                    .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                TextField("Search works", text: $query)
                    .font(RDS.ui(14))
                    .autocorrectionDisabled()
                    .readerInput()
                    .onChange(of: query) { _, value in
                        Task { await search(value) }
                    }
                if let picked {
                    Text("Selected: \(picked.name ?? "Untitled work")")
                        .font(RDS.ui(13, weight: .medium)).foregroundStyle(RDS.ink)
                }
                List(results, id: \._id) { work in
                    Button {
                        picked = work
                    } label: {
                        HStack {
                            Text(work.name ?? "Untitled work")
                                .font(RDS.reading(15))
                                .foregroundStyle(RDS.ink)
                            Spacer()
                            if picked?._id == work._id {
                                Image(systemName: "checkmark").foregroundStyle(RDS.accent)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowSeparator(.hidden)
                }
                .listStyle(.plain)
                Spacer()
            }
            .padding(20)
            .background(RDS.background)
            .navigationTitle("Add PDF")
            .readerInlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { onPick(nil); dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Attach") {
                        onPick(picked?._id)
                        dismiss()
                    }
                    .disabled(picked?._id == nil)
                }
            }
        }
        .readerSheetDetents()
        .task { await search("") }
    }

    private func search(_ value: String) async {
        let trimmed = value.trimmingCharacters(in: .whitespaces)
        do {
            results = try await state.client.autocompleteWorks(trimmed)
        } catch {
            // Quiet: typing keeps the last results.
        }
    }
}
