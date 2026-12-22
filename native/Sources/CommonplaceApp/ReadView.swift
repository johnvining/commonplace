import SwiftUI
import CommonplaceKit
import PhotosUI
import UniformTypeIdentifiers

/// Read page (web /read/:id, plan U9): the citation header —
/// linked first author, italic linked work, YearUrlCombo —
/// over the shared NoteListView in RESULT mode (web forces
/// RESULT there), the work's notes in reverse order,
/// replace-paged at 500. Add Note is Ctrl+N; each uploaded
/// image becomes one "Quick Photo Note — <date>" note.
struct ReadView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter
    @Environment(\.isKeyboardScopeActive) private var isActiveSection
    let workId: String
    let title: String
    @State private var error: String?
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showUploader = false
    @State private var uploading = false
    @State private var uploadDone = 0
    @State private var uploadTotal = 0
    @State private var work: Work?
    @State private var nick: String?
    @State private var didRecordOpen = false
    /// Remounts the list after photo notes are created.
    @State private var listGeneration = 0

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: DS.Space.sm) {
                if let error { Text(error).font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.danger) }
                // Web WorkCitationSpan + YearUrlCombo at title
                // size: first author only, work in italics.
                HStack(spacing: 0) {
                    if let first = work?.authors?.first {
                        AuthorLinks(authors: [first])
                        Text(", ")
                    }
                    Button { router.push(.work(id: workId)) } label: {
                        Text(work?.name ?? title).italic()
                    }
                    .buttonStyle(DSButtonStyle(size: .labelOnly))
                    YearUrlCombo(year: work?.year, url: work?.url)
                }
                .font(DS.pageTitle())
                .foregroundStyle(DS.ink)
                .textSelection(.enabled)
                HStack(spacing: DS.Space.sm) {
                    DSButton(title: "Add Note", shortcut: "Ctrl+N") { addNote() }
                    DSButton(title: uploading ? uploadingLabel(done: uploadDone, total: uploadTotal) : "Upload Images") {
                        showUploader = true
                    }
                    .disabled(uploading)
                    if let nick { CopyNickButton(nick: nick) }
                    Spacer()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.Space.contentMargin)
            .padding(.vertical, DS.Space.md)
            NoteListView(
                fetchPage: { page in
                    let r = try await state.client.workNotesPaged(
                        id: workId,
                        skip: (page - 1) * entityNotesPageSize, limit: entityNotesPageSize,
                        reverse: true)
                    return (r.value, r.total)
                },
                pageSize: entityNotesPageSize,
                forcedMode: .result
            )
            .id(listGeneration)
        }
        .navigationTitle(work.map { titleWithNick($0.name ?? title, nick: nick) } ?? "Read")
        .keyboardShortcuts(.entityPage, actions: [
            ShortcutID.entityNewNote: addNote
        ])
        #if os(iOS)
        .photosPicker(isPresented: $showUploader, selection: $photoItems, matching: .images)
        .onChange(of: photoItems) { uploadPickedPhotos() }
        #else
        .fileImporter(isPresented: $showUploader, allowedContentTypes: [.image],
                      allowsMultipleSelection: true) { result in
            handleFileImport(result)
        }
        #endif
        .onDrop(of: [.image], isTargeted: nil) { providers in
            loadDroppedImages(providers)
            return !providers.isEmpty
        }
        .task { loadWork() }
        // Silent 45s poll of the header work (#543/#544); the
        // notes list below polls itself. Skipped mid-upload,
        // published only on change, never re-records the opening.
        .task {
            var lastRun: Date?
            while !Task.isCancelled {
                try? await Task.sleep(
                    nanoseconds: UInt64(silentRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                let topmost = router.currentStack.last
                    == .read(workId: workId)
                let blocked = silentRefreshBlock(
                    context: SilentRefreshContext(
                        surfaceIsActive: isActiveSection && topmost,
                        isEditing: uploading,
                        isPicking: showUploader,
                        lastRunAt: lastRun),
                    now: Date())
                if blocked != nil { continue }
                lastRun = Date()
                await silentLoadWork()
            }
        }
    }

    private func silentLoadWork() async {
        guard work != nil,
              let fresh = try? await state.client.work(id: workId)
        else { return }
        guard let current = work else { return }
        if silentShouldPublish(
            old: silentContentSignature(current),
            new: silentContentSignature(fresh)) {
            work = fresh
            nick = await state.nick(type: "work", id: workId)
        }
    }

    /// Header only; the list loads its own notes (a list failure
    /// no longer blanks the header, plan §2.6). Opening the Read
    /// page records an opening of the work, best-effort silent.
    private func loadWork() {
        Task {
            do {
                work = try await state.client.work(id: workId)
                nick = await state.nick(type: "work", id: workId)
                if !didRecordOpen {
                    didRecordOpen = true
                    await state.recordOpened(workId: workId)
                }
            } catch { self.error = "Load failed: \(describe(error))" }
        }
    }

    private func addNote() {
        Task {
            do {
                let created = try await state.client.createNote(work: workId)
                guard let id = created._id else { self.error = "Create returned no id."; return }
                router.push(.note(id: id, editFirst: true))
            } catch { self.error = "Add note failed: \(describe(error))" }
        }
    }

    private func uploadPickedPhotos() {
        guard !photoItems.isEmpty else { return }
        let items = photoItems
        photoItems = []
        Task {
            var files: [(data: Data, name: String)] = []
            for item in items {
                if let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty {
                    files.append((data, "photo.jpg"))
                }
            }
            await createQuickPhotoNotes(files)
        }
    }

    #if os(macOS)
    private func handleFileImport(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result, !urls.isEmpty else { return }
        var files: [(data: Data, name: String)] = []
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if let data = try? Data(contentsOf: url), !data.isEmpty {
                files.append((data, url.lastPathComponent))
            }
        }
        Task { await createQuickPhotoNotes(files) }
    }
    #endif

    private func loadDroppedImages(_ providers: [NSItemProvider]) {
        guard !uploading else { return }
        Task {
            var files: [(data: Data, name: String)] = []
            for provider in providers {
                let item: NSSecureCoding? = await withCheckedContinuation { continuation in
                    provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
                        continuation.resume(returning: item)
                    }
                }
                if let data = item as? Data, !data.isEmpty {
                    files.append((data, "photo.jpg"))
                } else if let url = item as? URL,
                          let data = try? Data(contentsOf: url), !data.isEmpty {
                    files.append((data, url.lastPathComponent))
                }
            }
            await createQuickPhotoNotes(files)
        }
    }

    /// One Quick Photo Note per image, titled at creation time
    /// (web createNotesWithImagesForWork); the upload reads the
    /// image into the note's text. The list remounts at the end
    /// so the new notes show (web reloads the page).
    private func createQuickPhotoNotes(_ files: [(data: Data, name: String)]) async {
        guard !files.isEmpty, !uploading else { return }
        uploading = true
        uploadTotal = files.count
        uploadDone = 0
        for file in files {
            do {
                let created = try await state.client.createNote(
                    title: quickPhotoNoteTitle(Date()), work: workId)
                if let id = created._id {
                    try await state.client.uploadNoteImage(noteId: id, data: file.data, filename: file.name)
                }
            } catch {
                self.error = "Photo note failed: \(describe(error))"
            }
            uploadDone += 1
        }
        uploading = false
        uploadDone = 0
        uploadTotal = 0
        listGeneration += 1
    }
}
