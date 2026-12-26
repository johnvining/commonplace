import SwiftUI
import CommonplaceKit

/// Keyboard shortcuts help (? / Ctrl+/): the one big list
/// (#597), matching the web's Help overlay — a dim backdrop and
/// a centred card, max 600 wide. Sections and rows come from
/// the same Kit shortcut table the router dispatches from
/// (HelpModel.allSections, Universal first, then by page/view),
/// never a hand-kept copy. Esc (or ⌘./Ctrl+[, ?, Ctrl+/)
/// closing is the host's overlay layer in CommonplaceApp,
/// above every scope; a backdrop tap closes too.
struct HelpOverlayView: View {
    @EnvironmentObject var state: AppState

    private var sections: [HelpSection] {
        HelpModel.allSections()
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color.black.opacity(0.35)
                    .ignoresSafeArea()
                    .onTapGesture { state.helpOpen = false }
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        VStack(spacing: 2) {
                            Text("Keyboard Shortcuts")
                                .font(DS.ui(16, weight: .semibold)).foregroundStyle(DS.ink)
                            Text("? or Esc to close").font(DS.ui(12)).foregroundStyle(DS.faint)
                        }
                        HStack {
                            Spacer()
                            Button { state.helpOpen = false } label: {
                                Text("×").font(DS.ui(DS.FontSize.xl)).foregroundStyle(DS.muted)
                            }.buttonStyle(DSButtonStyle(size: .labelOnly))
                        }
                        ForEach(sections, id: \.id) { section in
                            VStack(alignment: .leading, spacing: 6) {
                                DSLabel(text: section.title)
                                ForEach(section.rows, id: \.id) { row in
                                    HStack(spacing: 12) {
                                        Text(row.display)
                                            .font(DS.mono(11))
                                            .padding(.horizontal, DS.Space.kbdPadH).padding(.vertical, 1)
                                            .background(DS.surface)
                                            .overlay(RoundedRectangle(cornerRadius: DS.Radius.input).stroke(DS.hairline, lineWidth: 1))
                                            .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
                                            .frame(minWidth: 150, alignment: .leading)
                                            .foregroundStyle(DS.ink)
                                        Text(row.action)
                                            .font(DS.ui(DS.FontSize.sm)).foregroundStyle(DS.muted)
                                        Spacer()
                                    }
                                }
                            }
                        }
                    }
                    .padding(24)
                }
                .frame(width: min(600, geo.size.width * 0.9), height: min(640, geo.size.height * 0.85))
                .background(DS.surface)
                .overlay(RoundedRectangle(cornerRadius: DS.Radius.overlay).stroke(DS.hairline, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: DS.Radius.overlay))
                .shadow(color: .black.opacity(0.3), radius: 20, y: 4)
            }
        }
    }
}
