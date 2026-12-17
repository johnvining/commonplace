import SwiftUI
import CommonplaceKit

/// Notes to file (web /file FileList): the shared NoteListView
/// over `note/file/:page`, replace-paged like every list. Filing
/// is the FULL card's inline pile editing (U7/U13 adoption), and a
/// failed load still lands loaded — "Couldn't load notes." + Retry
/// (NoteListView listStates), never an endless spinner.
struct FileListView: View {
    @EnvironmentObject var state: AppState

    var body: some View {
        NoteListView(fetchPage: { page in
            let r = try await state.client.unfiledNotesPaged(page: page)
            return (r.value, r.total)
        })
        .navigationTitle("Notes to file")
    }
}
