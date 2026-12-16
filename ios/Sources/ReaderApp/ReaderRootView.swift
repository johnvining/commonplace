#if os(iOS)
import CommonplaceKit
import SwiftUI

/// The iOS reading app's shell. Compact width keeps the two
/// surfaces as bottom tabs; regular width (iPad portrait,
/// landscape, and wide Stage Manager/Split View windows) gets
/// the Mac-shaped sidebar. In the split shell only the selected
/// surface is mounted: each owns a NavigationStack, and keeping
/// both stacks in the detail at once makes pushes resolve
/// against the hidden stack instead of the visible one.
struct ReaderRootView: View {
    @EnvironmentObject var state: ReaderState
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    @State private var tab: ReaderSection = .readLater

    var body: some View {
        Group {
            if horizontalSizeClass == .regular {
                splitShell
            } else {
                tabShell
            }
        }
        .task { syncSectionWithPendingRoutes() }
        .onChange(of: state.pendingArticleId) { _, _ in
            syncSectionWithPendingRoutes()
        }
        .onChange(of: state.pendingSaveURL) { _, _ in
            syncSectionWithPendingRoutes()
        }
        .onChange(of: state.droppedPDFURLs) { _, _ in
            syncSectionWithPendingRoutes()
        }
        .onChange(of: state.pendingPdf) { _, _ in
            syncSectionWithPendingRoutes()
        }
    }

    private var tabShell: some View {
        TabView(selection: $tab) {
            ArticleListView()
                .tabItem { Label("Read later", systemImage: "bookmark") }
                .tag(ReaderSection.readLater)
            PdfLibraryView()
                .tabItem { Label("PDFs", systemImage: "doc.richtext") }
                .tag(ReaderSection.pdfs)
        }
        .tint(RDS.accent)
    }

    private var splitShell: some View {
        NavigationSplitView {
            List {
                sidebarButton(
                    title: "Read later", systemImage: "bookmark", tab: .readLater,
                    shortcut: "1")
                sidebarButton(
                    title: "PDFs", systemImage: "doc.richtext", tab: .pdfs,
                    shortcut: "2")
            }
            .listStyle(.sidebar)
            .navigationTitle("Read Later")
            .navigationSplitViewColumnWidth(min: 210, ideal: 240, max: 300)
        } detail: {
            // Exactly one of these is in the hierarchy at a time.
            // See readerSplitMountedSections: two sibling
            // NavigationStacks in the split detail compete for
            // the same navigation authority, so taps warn/do
            // nothing and a deep link can push into a hidden one.
            ForEach(readerSplitMountedSections(selected: tab)) { section in
                switch section {
                case .readLater:
                    ArticleListView()
                case .pdfs:
                    PdfLibraryView()
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
    }

    private func sidebarButton(
        title: String, systemImage: String, tab target: ReaderSection,
        shortcut: KeyEquivalent
    ) -> some View {
        Button {
            tab = target
        } label: {
            Label(title, systemImage: systemImage)
                .font(RDS.ui(15))
                .foregroundStyle(RDS.ink)
                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .keyboardShortcut(shortcut, modifiers: .command)
        .listRowBackground(tab == target ? RDS.accentSoft : Color.clear)
        .accessibilityAddTraits(tab == target ? .isSelected : [])
    }

    /// Deep links can arrive before sign-in (or before this
    /// shell exists), so onChange alone misses the first value.
    private func syncSectionWithPendingRoutes() {
        tab = readerSectionForPendingRoute(
            hasPdf: state.pendingPdf != nil,
            hasDroppedPdfs: !state.droppedPDFURLs.isEmpty,
            hasArticle: state.pendingArticleId != nil,
            hasSaveURL: state.pendingSaveURL != nil,
            current: tab)
    }
}
#endif
