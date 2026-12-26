import SwiftUI
import CommonplaceKit

/// Writing on iOS (#612): the pieces surface the Commonplace
/// app was missing. A list of pieces (same data as web and
/// WritingMac), and a piece page: files on the left/top,
/// read-only versions and scraps, an editable draft, and Save.
/// Materials and the version navigator stay the Mac app's
/// richer surface; this is the writing core, not a stub.
struct WritingListView: View {
    @EnvironmentObject var state: AppState
    @State private var pieces: [WritingPiece]?
    @State private var loadError = ""

    var body: some View {
        Group {
            if let pieces {
                List {
                    ForEach(pieces) { piece in
                        NavigationLink(value: Route.writingPiece(id: piece.id)) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(piece.title.isEmpty ? "Untitled piece" : piece.title)
                                    .font(DS.ui(DS.FontSize.lg, weight: .medium))
                                    .foregroundStyle(DS.ink)
                                    .lineLimit(1)
                                Text(statusLine(piece))
                                    .font(DS.ui(DS.FontSize.sm))
                                    .foregroundStyle(DS.muted)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
                .listStyle(.plain)
            } else if loadError.isEmpty {
                LoadStateView(state: .loading)
            } else {
                LoadStateView(state: .error(loadError), retry: { Task { await load() } })
            }
        }
        .navigationTitle("Writing")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    Task { await createPiece() }
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("New piece")
            }
        }
        .task { if pieces == nil { await load() } }
        .refreshable { await load() }
    }

    private func statusLine(_ piece: WritingPiece) -> String {
        let versions = piece.versions.count
        return [
            piece.status,
            "draft v\(piece.draftVersion)",
            versions > 0 ? "\(versions) version\(versions == 1 ? "" : "s")" : nil,
            piece.scraps.isEmpty ? nil : "\(piece.scraps.count) scrap\(piece.scraps.count == 1 ? "" : "s")",
        ].compactMap { $0 }.joined(separator: " · ")
    }

    private func load() async {
        do {
            pieces = try await state.client.writingPieces()
            loadError = ""
        } catch {
            if pieces == nil { loadError = "Could not load writing pieces." }
        }
    }

    private func createPiece() async {
        let piece = WritingPiece.newPiece()
        do {
            let saved = try await state.client.saveWritingPiece(piece)
            pieces = (pieces ?? []) + [saved]
            state.router.push(.writingPiece(id: saved.id))
        } catch {
            state.showToast(.error, "Could not create the piece.")
        }
    }
}

/// One piece: file picker (draft/versions/scraps), version
/// files read-only, the draft editable, Save writes the whole
/// piece back through the same API WritingMac uses.
struct WritingPieceView: View {
    @EnvironmentObject var state: AppState
    let pieceId: String
    @State private var piece: WritingPiece?
    @State private var selectedFileId = "draft"
    @State private var draftText = ""
    @State private var saving = false
    @State private var loadError = ""

    private var selectedFile: WritingFile? { piece?.file(selectedFileId) }
    private var isDraftSelected: Bool { selectedFile?.kind == .draft }

    var body: some View {
        Group {
            if let piece {
                VStack(alignment: .leading, spacing: 0) {
                    Picker("File", selection: $selectedFileId) {
                        ForEach(piece.files) { file in
                            Text(fileLabel(file)).tag(file.id)
                        }
                    }
                    .pickerStyle(.menu)
                    .padding(.horizontal, DS.Space.contentMargin)
                    .padding(.vertical, DS.Space.sm)
                    if isDraftSelected {
                        TextEditor(text: $draftText)
                            .font(DS.reading(DS.FontSize.lg))
                            .padding(.horizontal, DS.Space.contentMargin)
                            .accessibilityLabel("Draft")
                    } else if let file = selectedFile {
                        ScrollView {
                            Text(file.text)
                                .font(DS.reading(DS.FontSize.lg))
                                .foregroundStyle(DS.ink)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, DS.Space.contentMargin)
                                .padding(.vertical, DS.Space.sm)
                                .textSelection(.enabled)
                        }
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Save") { Task { await save() } }
                            .disabled(saving || !isDraftSelected)
                    }
                }
            } else if loadError.isEmpty {
                LoadStateView(state: .loading)
            } else {
                LoadStateView(state: .error(loadError), retry: { Task { await load() } })
            }
        }
        .navigationTitle(piece?.title ?? "Piece")
        .task { await load() }
        .onChange(of: selectedFileId) { _, _ in syncDraftText() }
    }

    private func fileLabel(_ file: WritingFile) -> String {
        switch file.kind {
        case .draft: return "Draft"
        case .version: return file.name
        case .scrap: return file.name
        }
    }

    private func syncDraftText() {
        draftText = piece?.draft?.text ?? ""
    }

    private func load() async {
        do {
            let all = try await state.client.writingPieces()
            piece = all.first { $0.id == pieceId }
            loadError = piece == nil ? "Piece not found." : ""
            selectedFileId = piece?.draft?.id ?? "draft"
            syncDraftText()
        } catch {
            if piece == nil { loadError = "Could not load the piece." }
        }
    }

    private func save() async {
        guard var updated = piece, let draft = updated.draft else { return }
        saving = true
        defer { saving = false }
        updated.files = updated.files.map {
            $0.id == draft.id
                ? WritingFile(id: $0.id, kind: $0.kind, name: $0.name,
                              text: draftText, createdAt: $0.createdAt)
                : $0
        }
        updated.updatedAt = Date()
        do {
            piece = try await state.client.saveWritingPiece(updated)
            state.showToast(.success, "Saved.")
        } catch {
            state.showToast(.error, "Could not save the piece.")
        }
    }
}
