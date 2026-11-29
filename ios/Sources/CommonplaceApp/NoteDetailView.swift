import SwiftUI
import CommonplaceKit
import PhotosUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Single note: full card, star, edit, delete (mirrors NoteView).
struct NoteDetailView: View {
    @EnvironmentObject var state: AppState
    let noteId: String
    var editFirst: Bool = false
    @State private var note: Note?
    @State private var loaded = false
    @State private var editing = false
    @State private var title = ""
    @State private var text = ""
    @State private var take = ""
    @State private var urlField = ""
    @State private var yearField = ""
    @State private var pageField = ""
    @State private var authorOptions: [PickOption] = []
    @State private var peopleOptions: [PickOption] = []
    @State private var pileOptions: [PickOption] = []
    @State private var ideaOptions: [PickOption] = []
    @State private var linked: [Note] = []
    @State private var linkNick = ""
    @State private var imageDatas: [Data] = []
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var uploading = false
    @State private var lightboxIndex: Int?
    @State private var showFullscreenImage = false
    @State private var showReader = false
    /// In-card navigation: buttons, NOT NavigationLinks — a link
    /// anywhere in a List row makes the whole row navigate, so
    /// clicking the note text used to open the work.
    private enum CardRoute: Identifiable, Hashable {
        case author(String), work(String), idea(String), pile(String)
        var id: String {
            switch self {
            case .author(let v): return "author-" + v
            case .work(let v): return "work-" + v
            case .idea(let v): return "idea-" + v
            case .pile(let v): return "pile-" + v
            }
        }
    }
    @State private var cardRoute: CardRoute?
    @State private var ocrResult: String?
    @State private var suggestedTitle: String?
    @State private var fewerFields = false
    // Tab-chain continuation into the link editors (Page -> Authors
    // -> About -> Work -> Piles -> Ideas -> back to Title).
    @State private var focusTickAuthors = 0
    @State private var focusTickPeople = 0
    @State private var focusTickWork = 0
    @State private var changingWork = false
    @State private var stagedWorkId: String?
    @State private var stagedWorkName = ""
    @State private var focusTickPiles = 0
    @State private var focusTickIdeas = 0
    @State private var ideasActive = false
    @State private var suggestedIdeas: [String] = []
    @State private var suggestBusy = false
    @State private var error: String?
    @State private var toast: String?
    @State private var confirming = false
    @State private var confirmingDismiss = false
    /// The edit form's tab chain. Every field is bound so Tab walks
    /// Title → Text → Take → URL → Year → Page instead of dropping
    /// focus into the surrounding List.
    private enum EditField: Hashable { case title, text, take, url, year, page }
    @FocusState private var focusedField: EditField?
    @Environment(\.dismiss) private var dismiss
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #endif

    private var dirty: Bool {
        guard let n = note else { return false }
        let linksChanged = authorOptions.map(\.id) != (n.authors ?? []).map(\.id)
            || peopleOptions.map(\.id) != (n.people ?? []).map(\.id)
            || pileOptions.map(\.id) != (n.piles ?? []).map(\.id)
            || ideaOptions.map(\.id) != (n.ideas ?? []).map(\.id)
            || stagedWorkId != n.work?.id
        return editing && (linksChanged || title != (n.title ?? "") || text != (n.text ?? "") || take != (n.take ?? "")
            || urlField != (n.url ?? "") || yearField != (n.year.map(String.init) ?? "") || pageField != (n.page ?? ""))
    }

    var body: some View {
        List {
            if let error { Text(error).font(DS.ui(12)).foregroundStyle(DS.danger).listRowSeparator(.hidden) }
            if let note {
                Section {
                    noteActionBar(note: note)
                    if editing {
                        editField("Title", actions: {
                            labelAction("Suggest") { suggestTitle() }
                        }) {
                            TextField("Title", text: $title)
                                .dsInput()
                                .font(DS.noteTitle())
                                .focused($focusedField, equals: .title)
                                .onKeyPress(phases: .down) { press in
                                    guard press.key == .tab else { return .ignored }
                                    focusedField = tabTarget(from: .title, backward: press.modifiers.contains(.shift))
                                    return .handled
                                }
                        }
                        editField("Text", actions: {
                            HStack(spacing: 10) {
                                labelAction("OCR") { runOCR() }
                                labelAction("Format") { formatText() }
                            }
                        }) {
                            multilineField(placeholder: "Text", text: $text, field: .text, size: 15)
                        }
                        if let t = suggestedTitle {
                            HStack(spacing: 8) {
                                Text(t).font(DS.reading(13)).italic().foregroundStyle(DS.muted).lineLimit(1)
                                labelAction("Use title") { title = t; suggestedTitle = nil }
                                Spacer()
                            }
                        }
                        if editing {
                            // One image place (web): thumbs under Title,
                            // add/delete/lightbox all right here.
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 6) {
                                    ForEach(Array(imageDatas.enumerated()), id: \.offset) { idx, data in
                                        VStack(spacing: 2) {
                                            NoteImageView(data: data)
                                                .frame(width: 120, height: 80)
                                                .clipShape(RoundedRectangle(cornerRadius: 4))
                                                .onTapGesture { lightboxIndex = idx }
                                            DSButton(title: "Delete") { deleteImage(idx) }
                                        }
                                    }
                                    PhotosPicker(selection: $photoItems, matching: .images) {
                                        Text(uploading ? "Uploading…" : "Add photos")
                                            .font(DS.ui(12, weight: .medium))
                                            .foregroundStyle(DS.muted)
                                            .frame(width: 120, height: 80)
                                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(DS.hairline, lineWidth: 1))
                                    }
                                    .buttonStyle(.plain)
                                    .handPointer()
                                    .keyboardShortcut("u", modifiers: [.control])
                                    .onChange(of: photoItems) { uploadPhotos() }
                                    if uploading { ProgressView() }
                                }
                            }
                            lightboxView
                            if let toast { Text(toast).font(DS.ui(12)).foregroundStyle(DS.muted) }
                        }
                        if !fewerFields {
                            editField("Take") {
                                multilineField(placeholder: "Take", text: $take, field: .take, size: 14)
                            }
                            editField("URL") {
                                TextField("URL", text: $urlField)
                                    .dsInput()
                                    .font(DS.mono(13))
                                    .autocorrectionDisabled()
                                    .focused($focusedField, equals: .url)
                                    .onKeyPress(phases: .down) { press in
                                        guard press.key == .tab else { return .ignored }
                                        focusedField = tabTarget(from: .url, backward: press.modifiers.contains(.shift))
                                        return .handled
                                    }
                            }
                            HStack(spacing: 12) {
                                editField("Year") {
                                    TextField("Year", text: $yearField).dsInput().font(DS.ui(13)).focused($focusedField, equals: .year)
                                        .onKeyPress(phases: .down) { press in
                                            guard press.key == .tab else { return .ignored }
                                            focusedField = tabTarget(from: .year, backward: press.modifiers.contains(.shift))
                                            return .handled
                                        }
                                }
                                editField("Page") {
                                    TextField("Page", text: $pageField).dsInput().font(DS.ui(13)).focused($focusedField, equals: .page)
                                        .onKeyPress(phases: .down) { press in
                                            guard press.key == .tab else { return .ignored }
                                            if press.modifiers.contains(.shift) {
                                                focusedField = .year
                                            } else {
                                                focusTickAuthors += 1
                                            }
                                            return .handled
                                        }
                                }
                            }
                        }
                        if dirty { Text("Unsaved changes").font(DS.ui(11)).foregroundStyle(DS.danger) }
                    } else {
                        NoteStatusLine(note: note)
                        // Reading card like the web note: image on top,
                        // serif title, take in italics. (No accent edge:
                        // on the web the blue bar means keyboard-selected,
                        // and this note is not in a selection.)
                        readingCard(note: note)
                        .listRowInsets(.readingRow)
                        .listRowBackground(DS.background)
                    }
                }
                .listRowSeparator(.hidden)
                .listSectionSeparator(.hidden)
                // Labels (Authors/Work/Piles/…) belong to the edit form
                // only. Read mode shows the linked things themselves,
                // unlabeled, and tapping one opens it — never deletes.
                if editing {
                  Group {
                    Section("Authors") {
                        PillEditor(
                            placeholder: "Add an author…", tint: DS.accentSoft, selected: $authorOptions,
                            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { a in a._id.map { PickOption(id: $0, name: a.name ?? "") } } },
                            onAdd: { opt in authorOptions.append(opt) },
                            onRemove: { opt in authorOptions.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in createAuthorNamed(name) },
                            focusSignal: $focusTickAuthors,
                            onTab: { back in if back { focusedField = fewerFields ? .text : .page } else { focusTickPeople += 1 } }
                        )
                    }
                    Section("About (people)") {
                        PillEditor(
                            placeholder: "Add a person this is about…", tint: DS.accentSoft, selected: $peopleOptions,
                            load: { q in ((try? await state.client.autocompleteAuthors(q)) ?? []).compactMap { a in a._id.map { PickOption(id: $0, name: a.name ?? "", subtitle: yearsLabel(a)) } } },
                            onAdd: { opt in peopleOptions.append(opt) },
                            onRemove: { opt in peopleOptions.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in createPersonNamed(name) },
                            focusSignal: $focusTickPeople,
                            onTab: { back in if back { focusTickAuthors += 1 } else { focusTickWork += 1 } }
                        )
                    }
                    Section("Work") {
                        if stagedWorkId != nil, !changingWork {
                            HStack(spacing: 8) {
                                Text(stagedWorkName).font(DS.reading(14.5)).italic().foregroundStyle(DS.ink)
                                Spacer()
                                DSButton(title: "Change") { changingWork = true }
                            }
                        } else {
                        TypeaheadField(
                            placeholder: "Link a work…",
                            load: { q in ((try? await state.client.autocompleteWorks(q)) ?? []).compactMap { w in w._id.map { PickOption(id: $0, name: w.name ?? "") } } },
                            onPick: { opt in changingWork = false; stagedWorkId = opt.id; stagedWorkName = opt.name },
                            onCreate: { name in Task { do { let created = try await state.client.createWork(name: name); await MainActor.run { changingWork = false; stagedWorkId = created._id; stagedWorkName = created.name ?? name } } catch { await MainActor.run { self.error = "Work create failed: \(describe(error))" } } } },
                            focusSignal: $focusTickWork,
                            onTab: { back in if back { focusTickPeople += 1 } else { focusTickPiles += 1 } }
                        )
                        }
                    }
                    // Ideas and piles edit inline, the web way: the
                    // chip row itself becomes chips-with-x and a
                    // typeahead — no labelled form sections.
                    Group {
                        PillEditor(
                            placeholder: "Add a pile…", tint: DS.pileSoft, selected: $pileOptions,
                            load: { q in ((try? await state.client.autocompletePiles(q)) ?? []).compactMap { p in p._id.map { PickOption(id: $0, name: p.name ?? "") } } },
                            onAdd: { opt in pileOptions.append(opt) },
                            onRemove: { opt in pileOptions.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in Task { if let created = try? await state.client.createPile(name: name), let id = created._id { await MainActor.run { pileOptions.append(PickOption(id: id, name: created.name ?? name)) } } } },
                            focusSignal: $focusTickPiles,
                            onTab: { back in if back { focusTickWork += 1 } else { focusTickIdeas += 1 } }
                        )
                    }
                    Group {
                        PillEditor(
                            placeholder: "Add an idea…", tint: DS.accentSoft, selected: $ideaOptions,
                            load: { q in ((try? await state.client.autocompleteIdeas(q)) ?? []).compactMap { i in i._id.map { PickOption(id: $0, name: i.name ?? "") } } },
                            onAdd: { opt in ideaOptions.append(opt) },
                            onRemove: { opt in ideaOptions.removeAll { $0.id == opt.id } },
                            onCreateNew: { name in Task { if let created = try? await state.client.createIdea(name: name), let id = created._id { await MainActor.run { ideaOptions.append(PickOption(id: id, name: created.name ?? name)) } } } },
                            focusSignal: $focusTickIdeas,
                            onTab: { back in if back { focusTickPiles += 1 } else { focusedField = .title } },
                            onFocusChange: { ideasActive = $0 }
                        )
                        // Web: AI suggestions belong to the ideas editor
                        // (its lightbulb), not floating elsewhere.
                        if ideasActive {
                            HStack(spacing: 8) {
                                Button {
                                    suggestIdeas()
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "lightbulb").font(DS.ui(11))
                                        Text(suggestBusy ? "Suggesting…" : "Suggest ideas").font(DS.ui(12, weight: .medium))
                                    }
                                }
                                .buttonStyle(.plain).handPointer()
                                .disabled(suggestBusy).opacity(suggestBusy ? 0.5 : 1)
                                ForEach(suggestedIdeas, id: \.self) { idea in
                                    DSButton(title: "Add: \(idea)") { addSuggestedIdea(idea) }
                                }
                                Spacer()
                            }
                        }
                    }
                  }
                  .listRowSeparator(.hidden)
                  .listSectionSeparator(.hidden)
                }
                // (Read-mode tags live in the reading card now, right-
                // aligned under the text — nothing more to render here.)
                if editing || !linked.isEmpty {
                    Section("Linked notes") {
                        ForEach(linked, id: \.stableId) { n in
                            HStack {
                                NavigationLink { NoteDetailView(noteId: n._id ?? "") } label: {
                                    NoteRow(note: n)
                                }
                                if editing {
                                    DSButton(title: "Unlink") { unlink(n) }
                                }
                            }
                        }
                        if editing {
                            HStack {
                                TextField("Link by nick (e.g. n123456)", text: $linkNick)
                                DSButton(title: "Link") { linkByNick() }
                                    .disabled(linkNick.trimmingCharacters(in: .whitespaces).isEmpty)
                                    .opacity(linkNick.trimmingCharacters(in: .whitespaces).isEmpty ? 0.5 : 1)
                            }
                        }
                    }
                }
            } else if loaded {
                MissingEntityView(type: "note", id: noteId)
            } else {
                LoadingBlock()
            }
        }
        .listStyle(.plain)
        .listSectionSeparator(.hidden)
        .listRowSeparator(.hidden)
        .navigationDestination(item: $cardRoute) { route in
            switch route {
            case .author(let id): AuthorDetailView(authorId: id)
            case .work(let id): WorkDetailView(workId: id)
            case .idea(let id): IdeaDetailView(ideaId: id)
            case .pile(let id): PileDetailView(pileId: id)
            }
        }
        .navigationTitle("Note")
        .interactiveDismissDisabled(dirty)
        .confirmationDialog("Discard unsaved changes?", isPresented: $confirmingDismiss) {
            Button("Discard", role: .destructive) { dismiss() }
            Button("Keep editing", role: .cancel) {}
        }
        .toolbar {
            if dirty {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Back") { confirmingDismiss = true }
                }
            }
            #if os(macOS)
            ToolbarItem(placement: .primaryAction) {
                Button {
                    openWindow(value: noteId)
                } label: {
                    Label("Open in New Window", systemImage: "macwindow.badge.plus")
                }
                .help("Open this note in its own window")
            }
            #endif
        }
        .background { noteShortcutButtons }
        #if os(iOS)
        .fullScreenCover(isPresented: $showFullscreenImage) { fullscreenImageView }
        #else
        .sheet(isPresented: $showFullscreenImage) { fullscreenImageView }
        #endif
        .sheet(isPresented: $showReader) { readerView }
        .onChange(of: editing) { nowEditing in
            // Entering edit mode lands in Title, ready to type (web
            // edit form focus), instead of leaving focus nowhere.
            if nowEditing {
                DispatchQueue.main.async { focusedField = .title }
            } else {
                focusedField = nil
            }
        }
        .task { load() }
    }

    /// Web note shortcuts (Help overlay, Note Editing): Ctrl+E/A/S/F/R,
    /// images, nick, delete, fields. Only the active mode's set is in
    /// the hierarchy, so read and edit shortcuts never collide.
    private var noteShortcutButtons: some View {
        Group {
            if editing {
                Button("") { save() }.keyboardShortcut("a", modifiers: [.control])
                Button("") { editing = false }.keyboardShortcut(.escape)
                Button("") { formatText() }.keyboardShortcut("f", modifiers: [.control])
                Button("") { if ideasActive { suggestIdeas() } else { suggestTitle() } }
                    .keyboardShortcut("s", modifiers: [.control])
                Button("") { runOCR() }.keyboardShortcut("r", modifiers: [.control])
                Button("") { fewerFields.toggle() }.keyboardShortcut("m", modifiers: [.control])
                Button("") { fewerFields = false }.keyboardShortcut("l", modifiers: [.control])
            } else {
                Button("") { beginEditing() }.keyboardShortcut("e", modifiers: [.control])
                Button("") { toggleStar() }.keyboardShortcut("s", modifiers: [.control])
                Button("") { confirming = true }.keyboardShortcut("#", modifiers: [.shift])
                Button("") { copyNick() }.keyboardShortcut("y", modifiers: [])
                Button("") { if !imageDatas.isEmpty { lightboxIndex = 0 } }
                    .keyboardShortcut("z", modifiers: [])
                Button("") { if !imageDatas.isEmpty { lightboxIndex = lightboxIndex ?? 0; showReader = true } }
                    .keyboardShortcut("i", modifiers: [.control])
                Button("") { beginEditing(); fewerFields = false }
                    .keyboardShortcut("l", modifiers: [.control])
            }
            if lightboxIndex != nil {
                Button("") { lightboxIndex = max(0, (lightboxIndex ?? 1) - 1) }
                    .keyboardShortcut("j", modifiers: [.control])
                Button("") { lightboxIndex = min(imageDatas.count - 1, (lightboxIndex ?? -1) + 1) }
                    .keyboardShortcut("k", modifiers: [.control])
                Button("") { lightboxIndex = max(0, (lightboxIndex ?? 1) - 1) }
                    .keyboardShortcut(.leftArrow)
                Button("") { lightboxIndex = min(imageDatas.count - 1, (lightboxIndex ?? -1) + 1) }
                    .keyboardShortcut(.rightArrow)
            }
        }
        .hidden()
    }

    /// Inline lightbox under whichever image strip opened it.
    @ViewBuilder
    private var lightboxView: some View {
        if let idx = lightboxIndex, imageDatas.indices.contains(idx) {
            VStack(spacing: 6) {
                NoteImageView(data: imageDatas[idx], contentMode: .fit)
                    .frame(maxHeight: 420)
                    .onTapGesture { showFullscreenImage = true }
                    .help("View fullscreen")
                HStack(spacing: 6) {
                    DSButton(title: "‹ Prev") { lightboxIndex = max(0, idx - 1) }.disabled(idx == 0).opacity(idx == 0 ? 0.5 : 1)
                    Text("\(idx + 1) / \(imageDatas.count)").font(DS.ui(11)).foregroundStyle(DS.muted)
                    DSButton(title: "Next ›") { lightboxIndex = min(imageDatas.count - 1, idx + 1) }.disabled(idx >= imageDatas.count - 1).opacity(idx >= imageDatas.count - 1 ? 0.5 : 1)
                    DSButton(title: "Close") { lightboxIndex = nil }
                }
            }
        }
    }

    /// Image-beside-text reader (web Ctrl+I): text left, image right.
    @ViewBuilder
    private var readerView: some View {
        if let note {
            HStack(alignment: .top, spacing: 16) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        if let t = note.title, !t.isEmpty {
                            Text(t).font(DS.noteTitle()).foregroundStyle(DS.ink)
                        }
                        if let body = note.text, !body.isEmpty {
                            NoteText(text: body).foregroundStyle(DS.ink)
                        }
                        if let takeText = note.take, !takeText.isEmpty {
                            Text(takeText).font(DS.reading(14)).italic().foregroundStyle(DS.muted).lineSpacing(5)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Divider()
                VStack(spacing: 8) {
                    if let idx = lightboxIndex, imageDatas.indices.contains(idx) {
                        NoteImageView(data: imageDatas[idx], contentMode: .fit)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                        HStack(spacing: 6) {
                            DSButton(title: "‹ Prev") { lightboxIndex = max(0, idx - 1) }
                            Text("\(idx + 1) / \(imageDatas.count)").font(DS.ui(11)).foregroundStyle(DS.muted)
                            DSButton(title: "Next ›") { lightboxIndex = min(imageDatas.count - 1, idx + 1) }
                            Spacer()
                            DSButton(title: "Close") { showReader = false }
                                .keyboardShortcut(.escape)
                        }
                    }
                }
                .frame(minWidth: 280)
            }
            .padding(16)
            .background(DS.background)
            #if os(macOS)
            .frame(minWidth: 900, minHeight: 600)
            #endif
        }
    }

    /// Web fullscreen lightbox: black backdrop, image fit, tap/Esc out.
    @ViewBuilder
    private var fullscreenImageView: some View {
        if let idx = lightboxIndex, imageDatas.indices.contains(idx) {
            ZStack(alignment: .topTrailing) {
                Color.black.ignoresSafeArea()
                NoteImageView(data: imageDatas[idx], contentMode: .fit)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .onTapGesture { showFullscreenImage = false }
                VStack(spacing: 8) {
                    HStack {
                        Spacer()
                        Button { showFullscreenImage = false } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 22)).foregroundStyle(.white.opacity(0.9))
                        }
                        .buttonStyle(.plain)
                        .keyboardShortcut(.escape)
                        .help("Close")
                    }
                    Spacer()
                    HStack(spacing: 6) {
                        DSButton(title: "‹ Prev") { lightboxIndex = max(0, idx - 1) }
                            .disabled(idx == 0).opacity(idx == 0 ? 0.5 : 1)
                        Text("\(idx + 1) / \(imageDatas.count)").font(DS.ui(11)).foregroundStyle(.white.opacity(0.8))
                        DSButton(title: "Next ›") { lightboxIndex = min(imageDatas.count - 1, idx + 1) }
                            .disabled(idx >= imageDatas.count - 1).opacity(idx >= imageDatas.count - 1 ? 0.5 : 1)
                    }
                }
                .padding(16)
            }
            #if os(macOS)
            .frame(minWidth: 640, minHeight: 480)
            #endif
        }
    }

    /// Tab out of a multiline field. In compact edit the Take/URL/
    /// Year/Page fields aren't mounted, so forward from Text goes
    /// straight to the Authors editor (and back lands on Title).
    private func advanceFromMultiline(_ field: EditField, backward: Bool) {
        if fewerFields {
            if backward {
                focusedField = .title
            } else if field == .text {
                focusTickAuthors += 1
            } else {
                focusedField = .text
            }
            return
        }
        focusedField = tabTarget(from: field, backward: backward)
    }

    /// Tab order for the edit form. SwiftUI's own focus ring wanders
    /// into the sidebar, so every field hands focus on explicitly.
    private func tabTarget(from field: EditField, backward: Bool) -> EditField {
        let order: [EditField] = [.title, .text, .take, .url, .year, .page]
        guard let idx = order.firstIndex(of: field) else { return field }
        return order[min(max(idx + (backward ? -1 : 1), 0), order.count - 1)]
    }

    /// Web citation line: linked authors, then the linked work italic.
    @ViewBuilder
    private func citationLine(note: Note) -> some View {
        if !note.displayAuthors.isEmpty || note.work != nil {
            HStack(spacing: 4) {
                ForEach(note.displayAuthors, id: \.id) { a in
                    Button { cardRoute = .author(a.id) } label: {
                        Text(a.name ?? "")
                    }.buttonStyle(.plain).handPointer()
                }
                if let wid = note.work?.id, let w = note.work?.name, !w.isEmpty {
                    Button { cardRoute = .work(wid) } label: {
                        Text(w).italic()
                    }.buttonStyle(.plain).handPointer()
                }
            }
            .font(DS.ui(13))
            .foregroundStyle(DS.muted)
        }
    }

    /// The reading card (extracted so the List body type-checks).
    private func readingCard(note: Note) -> some View {
    HStack(alignment: .top, spacing: 12) {
        VStack(alignment: .leading, spacing: 10) {
            if !imageDatas.isEmpty {
                // Web image row: every image once,
                // small — never a giant cropped hero.
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(imageDatas.enumerated()), id: \.offset) { idx, data in
                            NoteImageView(data: data)
                                .frame(width: 120, height: 80)
                                .clipShape(RoundedRectangle(cornerRadius: 4))
                                .onTapGesture { lightboxIndex = idx }
                        }
                    }
                }
            }
            lightboxView
            // The note page shows the real title
            // only — the title→text→take→URL cascade
            // is for list rows, which need something
            // to show. No fake titles here.
            if let realTitle = note.title?.trimmingCharacters(in: .whitespacesAndNewlines), !realTitle.isEmpty {
                Text(realTitle)
                    .font(DS.noteTitle())
                    .tracking(-0.075)
                    .lineSpacing(2)
                    .foregroundStyle(DS.ink)
            }
            citationLine(note: note)
            if let t = note.text, !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                NoteText(text: t)
            }
            if let k = note.take, !k.isEmpty {
                HStack(alignment: .top, spacing: 0) {
                    Rectangle().fill(DS.hairline).frame(width: 2)
                    Text(k).font(DS.reading(14)).italic().foregroundStyle(DS.muted).lineSpacing(5).padding(.leading, 10)
                }
            }
            if let u = (note.url ?? note.work?.url), !u.isEmpty,
               u != note.text?.trimmingCharacters(in: .whitespacesAndNewlines) {
                if let link = URL(string: u) {
                    Link(u, destination: link).font(DS.ui(11)).foregroundStyle(DS.muted).handPointer()
                } else {
                    Text(u).font(DS.ui(11)).foregroundStyle(DS.muted)
                }
            }
            if (note.year ?? note.work?.year) != nil || (note.page?.isEmpty == false) {
                Text([(note.year ?? note.work?.year).map(String.init), note.page].compactMap { $0 }.joined(separator: " · "))
                    .font(DS.ui(11)).foregroundStyle(DS.muted)
            }
            // Piles/ideas (and people/work) tags at
            // the top of the page, right-aligned, in
            // the web's square kind-tag format.
            if !(note.piles ?? []).isEmpty || !(note.ideas ?? []).isEmpty
                || !(note.people ?? []).isEmpty {
                HStack(alignment: .top, spacing: 0) {
                    Spacer(minLength: 24)
                    FlowLayout(spacing: 4) {
                        ForEach(note.piles ?? [], id: \.id) { p in
                            Button { cardRoute = .pile(p.id) } label: {
                                linkTag(p.name ?? "", color: DS.pile, tint: DS.pileSoft)
                            }.buttonStyle(.plain).handPointer()
                        }
                        ForEach(note.ideas ?? [], id: \.id) { i in
                            Button { cardRoute = .idea(i.id) } label: {
                                linkTag(i.name ?? "", color: DS.accent, tint: DS.accentSoft)
                            }.buttonStyle(.plain).handPointer()
                        }
                        ForEach(note.people ?? [], id: \.id) { a in
                            Button { cardRoute = .author(a.id) } label: {
                                linkTag(a.name ?? "", color: DS.muted, tint: .clear)
                            }.buttonStyle(.plain).handPointer()
                        }
                    }
                }
            }
        }
        .padding(.vertical, 2)
    }
    }

    /// Multiline fields: on macOS a real NSTextView, because SwiftUI's
    /// vertical TextField swallows Tab before .onKeyPress can move
    /// focus (Tab past Text never left the field). The text view
    /// forwards Tab/Shift-Tab to the form's tab chain. iOS keeps the
    /// SwiftUI field.
    @ViewBuilder
    private func multilineField(placeholder: String, text: Binding<String>, field: EditField, size: CGFloat) -> some View {
        #if os(macOS)
        MacMultilineField(
            text: text,
            font: NSFont(name: "Iowan Old Style", size: size) ?? NSFont(name: "Georgia", size: size) ?? .systemFont(ofSize: size),
            isFocused: focusedField == field,
            onFocus: { focusedField = field },
            onTab: { backward in advanceFromMultiline(field, backward: backward) }
        )
        .dsInput()
        #else
        TextField(placeholder, text: text, axis: .vertical)
            .dsInput()
            .font(DS.reading(size))
            .focused($focusedField, equals: field)
        #endif
    }

    private func beginEditing() {
        guard let note else { return }
        title = note.title ?? ""; text = note.text ?? ""; take = note.take ?? ""
        urlField = note.url ?? ""; yearField = note.year.map(String.init) ?? ""; pageField = note.page ?? ""
        fewerFields = true
        editing = true
    }

    private func copyNick() {
        guard let nick = note?.nick else { return }
        #if os(iOS)
        UIPasteboard.general.string = nick
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(nick, forType: .string)
        #endif
    }

    /// Edit-form field: small-caps label above a bordered input,
    /// like the web edit form (TITLE / TEXT / AUTHORS …).
    /// One tag in the read-mode link flow: the web's kind tags —
    /// small, square, kind-coloured text on the kind tint.
    private func linkTag(_ name: String, color: Color, tint: Color, italic: Bool = false) -> some View {
        Text(name)
            .font(DS.ui(11))
            .italic(italic)
            .foregroundStyle(color)
            .lineLimit(1)
            .padding(.horizontal, 6)
            .frame(height: 19)
            .background(tint)
            .overlay(RoundedRectangle(cornerRadius: 0).stroke(tint == .clear ? DS.hairline : Color.clear, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 0))
    }

    private func editField<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        editField(label, actions: { EmptyView() }, content: content)
    }

    /// Web edit-form label row: small caps left, quiet label buttons
    /// (SUGGEST, OCR, FORMAT) on the right of the same line.
    private func editField<Content: View, Actions: View>(
        _ label: String,
        @ViewBuilder actions: () -> Actions,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                DSLabel(text: label)
                Spacer()
                actions()
            }
            content()
        }
    }

    /// The small ghost label button (web ClickableLabelButton).
    private func labelAction(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title.uppercased(), action: action)
            .buttonStyle(.plain)
            .font(DS.ui(10, weight: .semibold))
            .foregroundStyle(DS.muted)
            .handPointer()
    }

    /// One action bar for the note, same place in both modes: nick,
    /// star, Edit (or Save/Cancel), delete, web — top right of the card.
    private func noteActionBar(note: Note) -> some View {
        HStack(spacing: 6) {
            Spacer()
            if let nick = note.nick { CopyNickButton(nick: nick) }
            DSIconButton(systemImage: starred ? "star.fill" : "star", selected: starred, label: starred ? "Starred" : "Star") { toggleStar() }
                .keyboardShortcut("s", modifiers: [.control])
            if editing {
                DSIconButton(systemImage: "checkmark", label: "Save") { save() }
                    .keyboardShortcut("a", modifiers: [.control])
                DSIconButton(systemImage: "xmark", label: "Cancel") { editing = false }
                    .keyboardShortcut(.escape)
            } else {
                DSIconButton(systemImage: "pencil", label: "Edit") { beginEditing() }
                    .keyboardShortcut("e", modifiers: [.control])
            }
            DSIconButton(systemImage: "trash", label: "Delete") { confirming = true }
                .keyboardShortcut("#", modifiers: [.shift])
            if let web = state.webURL(path: "note/\(noteId)") {
                Link(destination: web) {
                    Image(systemName: "arrow.up.forward.square")
                        .font(DS.ui(12, weight: .medium))
                        .frame(width: 26, height: 26)
                }
                .buttonStyle(.plain)
                .foregroundStyle(DS.ink)
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(DS.hairline, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 5))
                .help("Open in web")
                .handPointer()
            }
        }
        .confirmationDialog("Delete note?", isPresented: $confirming) {
            Button("Delete", role: .destructive) { remove() }
        }
    }

    private func formatText() {
        // Web Format-text: newlines become spaces, double spaces collapse.
        text = text
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: " {2,}", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func yearsLabel(_ a: Author) -> String? {
        if a.birth_year == nil && a.death_year == nil { return nil }
        return "\(a.birth_year.map(String.init) ?? "?")–\(a.death_year.map(String.init) ?? "")"
    }

    private var starred: Bool {
        state.pins.contains { $0.type == "note" && $0.id == noteId }
    }

    private func load() {
        Task {
            do {
                let rows = try await state.client.note(id: noteId)
                await MainActor.run {
                    note = rows.first; loaded = true; syncOptions(from: rows.first)
                    if editFirst, let n = rows.first {
                        title = n.title ?? ""; text = n.text ?? ""; take = n.take ?? ""
                        urlField = n.url ?? ""; yearField = n.year.map(String.init) ?? ""; pageField = n.page ?? ""
                        editing = true
                    }
                }
                do { _ = try await state.client.recordNoteOpened(id: noteId) }
                catch { await MainActor.run { self.toast = "Opened-count failed: \(describe(error))" } }
                do { let links = try await state.client.linkedNotes(noteId: noteId); await MainActor.run { linked = links } }
                catch { await MainActor.run { self.error = "Linked notes failed: \(describe(error))" } }
                loadImages()
            } catch {
                await MainActor.run { self.error = "Load failed: \(describe(error))"; loaded = true }
            }
        }
    }

    private func save() {
        // One staged save (web handleAccept): nothing above persisted
        // per chip, so Esc/Cancel truly discard. Authors/people ride
        // the main update; pile/idea/work link diffs follow it.
        let originalPiles = Set((note?.piles ?? []).map(\.id))
        let originalIdeas = Set((note?.ideas ?? []).map(\.id))
        let originalWork = note?.work?.id
        let stagedPiles = pileOptions.map(\.id)
        let stagedIdeas = ideaOptions.map(\.id)
        let stagedWork = stagedWorkId
        Task {
            do {
                var updated = try await state.client.updateNote(
                    id: noteId, NoteUpdate(title: title, text: text, take: take,
                                           url: urlField.isEmpty ? nil : urlField,
                                           year: Int(yearField), page: pageField.isEmpty ? nil : pageField,
                                           authors: authorOptions.map(\.id), people: peopleOptions.map(\.id)))
                for pid in stagedPiles where !originalPiles.contains(pid) {
                    updated = try await state.client.addPileToNote(noteId: noteId, pileId: pid)
                }
                for pid in originalPiles where !stagedPiles.contains(pid) {
                    updated = try await state.client.removePileFromNote(noteId: noteId, pileId: pid)
                }
                for iid in stagedIdeas where !originalIdeas.contains(iid) {
                    updated = try await state.client.addIdeaToNote(noteId: noteId, ideaId: iid)
                }
                for iid in originalIdeas where !stagedIdeas.contains(iid) {
                    updated = try await state.client.removeIdeaFromNote(noteId: noteId, ideaId: iid)
                }
                if let stagedWork, stagedWork != originalWork {
                    updated = try await state.client.addWorkToNote(noteId: noteId, workId: stagedWork)
                }
                await MainActor.run { note = updated; editing = false; syncOptions(from: updated) }
            } catch {
                await MainActor.run { self.error = "Save failed — still editing: \(describe(error))" }
            }
        }
    }

    private func remove() {
        Task {
            do { try await state.client.deleteNote(id: noteId); await MainActor.run { dismiss() } }
            catch { await MainActor.run { self.error = "Delete failed: \(describe(error))" } }
        }
    }

    private func loadImages() {
        // Fetch images concurrently; preserving index order matters
        // (lightbox and delete address images by position).
        Task {
            guard let count = note?.images?.count, count > 0 else { return }
            do {
                let datas = try await withThrowingTaskGroup(of: (Int, Data).self) { group in
                    for i in 1...count {
                        group.addTask { (i, try await state.client.noteImageData(noteId: noteId, index: i)) }
                    }
                    var collected: [(Int, Data)] = []
                    for try await pair in group { collected.append(pair) }
                    return collected.sorted { $0.0 < $1.0 }.map(\.1)
                }
                await MainActor.run { imageDatas = datas }
            } catch { await MainActor.run { self.error = "Images failed: \(describe(error))" } }
        }
    }

    private func uploadPhotos() {
        let items = photoItems
        guard !items.isEmpty else { return }
        uploading = true
        Task {
            do {
                for item in items {
                    guard let data = try await item.loadTransferable(type: Data.self), !data.isEmpty else { continue }
                    try await state.client.uploadNoteImage(noteId: noteId, data: data)
                    // Merge OCR text like the web multi-upload auto-OCR.
                    do {
                        let ocr = try await state.client.ocrText(noteId: noteId)
                        if !ocr.isEmpty { await MainActor.run { ocrResult = ocr } }
                    } catch { await MainActor.run { self.toast = "OCR after upload failed: \(describe(error))" } }
                }
                reloadNote()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { loadImages() }
            } catch { await MainActor.run { self.error = "Photo upload failed: \(describe(error))" } }
            await MainActor.run { photoItems = []; uploading = false }
        }
    }

    private func deleteImage(_ idx: Int) {
        guard let filename = note?.images?[idx] else { return }
        Task {
            do { try await state.client.deleteNoteImage(noteId: noteId, filename: filename); reloadNote(); DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { loadImages() } }
            catch { await MainActor.run { self.error = "Image delete failed: \(describe(error))" } }
        }
    }

    private func runOCR() {
        Task {
            do {
                let result = try await state.client.ocrText(noteId: noteId)
                await MainActor.run {
                    if result.isEmpty { toast = "No text found in images."; ocrResult = nil }
                    else { text = result; ocrResult = nil }
                }
            } catch { await MainActor.run { self.error = "OCR failed: \(describe(error))" } }
        }
    }

    private func suggestTitle() {
        Task {
            do { let s = try await state.client.suggestTitle(noteId: noteId); await MainActor.run { suggestedTitle = s.suggested_title } }
            catch { await MainActor.run { self.error = "Title suggestion failed: \(describe(error))" } }
        }
    }

    private func suggestIdeas() {
        suggestBusy = true
        Task {
            do {
                let s = try await state.client.suggestIdeas(noteId: noteId)
                await MainActor.run {
                    suggestedIdeas = (s.suggested_ideas ?? []).filter { name in !ideaOptions.contains { $0.name.lowercased() == name.lowercased() } }
                }
            } catch { await MainActor.run { self.error = "Idea suggestions failed: \(describe(error))" } }
            await MainActor.run { suggestBusy = false }
        }
    }

    private func addSuggestedIdea(_ name: String) {
        // Staged like every other link edit: create the idea, stage
        // the link; Save persists it.
        Task {
            do {
                let created = try await state.client.createIdea(name: name)
                guard let id = created._id else { return }
                await MainActor.run {
                    suggestedIdeas.removeAll { $0 == name }
                    if !ideaOptions.contains(where: { $0.id == id }) {
                        ideaOptions.append(PickOption(id: id, name: created.name ?? name))
                    }
                }
            }
            catch { await MainActor.run { self.error = "Add idea failed: \(describe(error))" } }
        }
    }

    private func reloadLinked() {
        Task {
            do { let links = try await state.client.linkedNotes(noteId: noteId); await MainActor.run { linked = links } }
            catch { await MainActor.run { self.error = "Linked notes failed: \(describe(error))" } }
        }
    }

    private func linkByNick() {
        let nick = linkNick.trimmingCharacters(in: .whitespaces)
        guard !nick.isEmpty else { return }
        Task {
            do {
                let own = try await state.client.nickFor(type: "note", id: noteId)
                guard let ownKey = own.key, !ownKey.isEmpty else {
                    await MainActor.run { self.error = "Could not resolve this note's nick." }
                    return
                }
                _ = try await state.client.linkNotes(leftNick: ownKey, rightNick: nick)
                await MainActor.run { linkNick = "" }
                reloadLinked()
            } catch {
                await MainActor.run { self.error = "Link failed — check the nick." }
            }
        }
    }

    private func unlink(_ n: Note) {
        guard let other = n._id else { return }
        Task {
            do { try await state.client.unlinkNotes(a: noteId, b: other); reloadLinked() }
            catch { await MainActor.run { self.error = "Unlink failed: \(describe(error))" } }
        }
    }

    private func reloadNote() {
        Task {
            do { let rows = try await state.client.note(id: noteId); await MainActor.run { note = rows.first; syncOptions(from: rows.first) } }
            catch { await MainActor.run { self.error = "Reload failed: \(describe(error))" } }
        }
    }

    private func syncOptions(from n: Note?) {
        guard let n else { return }
        authorOptions = (n.authors ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        peopleOptions = (n.people ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        pileOptions = (n.piles ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        ideaOptions = (n.ideas ?? []).map { PickOption(id: $0.id, name: $0.name ?? "") }
        stagedWorkId = n.work?.id
        stagedWorkName = n.work?.name ?? ""
    }


    private func createPersonNamed(_ name: String) {
        Task {
            do {
                let a = try await state.client.createAuthor(name: name)
                guard let id = a._id else { await MainActor.run { self.error = "Person create returned no id." }; return }
                await MainActor.run { peopleOptions.append(PickOption(id: id, name: a.name ?? name)) }
            } catch { await MainActor.run { self.error = "Person create failed: \(describe(error))" } }
        }
    }


    private func createAuthorNamed(_ name: String) {
        Task {
            do {
                let a = try await state.client.createAuthor(name: name)
                guard let id = a._id else { await MainActor.run { self.error = "Author create returned no id." }; return }
                await MainActor.run { authorOptions.append(PickOption(id: id, name: a.name ?? name)) }
            } catch { await MainActor.run { self.error = "Author create failed: \(describe(error))" } }
        }
    }


    private func toggleStar() {
        if starred {
            state.queueUnpin(type: "note", id: noteId)
        } else {
            state.queuePin(type: "note", id: noteId,
                           label: note?.title, href: "/note/\(noteId)")
        }
    }
}

private extension Pile {
    var stableId: String { _id ?? ["p", name].compactMap { $0 }.joined(separator: "|") }
}
private extension Idea {
    var stableId: String { _id ?? ["i", name].compactMap { $0 }.joined(separator: "|") }
}

private extension Note {
    var stableId: String { _id ?? ["n", title, text].compactMap { $0 }.joined(separator: "|") }
}

#if os(macOS)
/// NSTextView wrapper whose Tab/Shift-Tab leave the field (form
/// navigation) instead of inserting a tab character.
private struct MacMultilineField: NSViewRepresentable {
    @Binding var text: String
    var font: NSFont
    var isFocused: Bool
    var onFocus: () -> Void
    var onTab: (Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        scroll.borderType = .noBorder
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        guard let tv = scroll.documentView as? NSTextView else { return scroll }
        tv.delegate = context.coordinator
        tv.font = font
        tv.isRichText = false
        tv.allowsUndo = true
        tv.drawsBackground = false
        tv.textContainerInset = NSSize(width: 2, height: 4)
        tv.string = text
        context.coordinator.textView = tv
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let tv = scroll.documentView as? NSTextView else { return }
        context.coordinator.parent = self
        if tv.string != text {
            let sel = tv.selectedRange()
            tv.string = text
            tv.setSelectedRange(NSRange(location: min(sel.location, (text as NSString).length), length: 0))
        }
        tv.font = font
        if isFocused, tv.window?.firstResponder !== tv {
            DispatchQueue.main.async { tv.window?.makeFirstResponder(tv) }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        let width = proposal.width ?? 520
        let approxChars = max(30, Int(width / (font.pointSize * 0.55)))
        let paragraphs = text.components(separatedBy: "\n")
        let lines = paragraphs.reduce(0) { $0 + max(1, Int(ceil(Double(max($1.count, 1)) / Double(approxChars)))) }
        let height = min(max(CGFloat(lines) * font.pointSize * 1.5 + 12, 64), 360)
        return CGSize(width: width, height: height)
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MacMultilineField
        weak var textView: NSTextView?
        init(_ parent: MacMultilineField) { self.parent = parent }

        func textDidChange(_ notification: Notification) {
            guard let tv = notification.object as? NSTextView else { return }
            parent.text = tv.string
        }

        func textDidBeginEditing(_ notification: Notification) { parent.onFocus() }

        func textView(_ textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
            if commandSelector == #selector(NSResponder.insertTab(_:)) {
                parent.onTab(false); return true
            }
            if commandSelector == #selector(NSResponder.insertBacktab(_:)) {
                parent.onTab(true); return true
            }
            return false
        }
    }
}
#endif
