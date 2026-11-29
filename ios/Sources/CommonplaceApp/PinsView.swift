import SwiftUI
import CommonplaceKit

/// Starred items of every type, including time subjects
/// (mirrors the web sidebar stars + pins sync). Hairline rows
/// (U5): the row tap opens the item itself, the unstar is a
/// nested button that wins hit-testing and never navigates, and
/// a queued (unconfirmed) pin shows at 0.55 with "Not synced yet".
struct PinsView: View {
    @EnvironmentObject var state: AppState
    @EnvironmentObject var router: AppRouter

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                // Sync failures surface as toasts now (ToastHost +
                // the API error delegate), not per-view strings.
                let time = state.pins.filter { $0.type == "time" }
                let other = state.pins.filter { $0.type != "time" }
                ForEach(time, id: \.pinKey) { p in
                    pinRow(p) { router.navigate(to: .time(subject: p.id)) }
                }
                if other.isEmpty && time.isEmpty {
                    Text("Nothing starred yet.").font(DS.ui(13)).foregroundStyle(DS.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, DS.Space.contentMargin)
                        .padding(.vertical, DS.Space.sm)
                }
                ForEach(other, id: \.pinKey) { p in
                    pinRow(p) { openPin(p) }
                }
            }
        }
        .navigationTitle("Starred")
        .refreshable { await state.refreshPins() }
        .task { await state.refreshPins() }
    }


    private func pinRow(_ p: PinItem, action: @escaping () -> Void) -> some View {
        HairlineRow(action: action) {
            HStack(spacing: 8) {
                pinLabel(p)
                if p.pending == true {
                    Text("Not synced yet")
                        .font(DS.ui(DS.FontSize.micro)).foregroundStyle(DS.faint)
                }
                Spacer()
                StarButton(starred: true, variant: .iconOnly) { unpin(p) }
            }
        }
    }

    private func openPin(_ p: PinItem) {
        switch p.type {
        case "note": router.push(.note(id: p.id, editFirst: false))
        case "pile": router.push(.pile(id: p.id))
        case "work": router.push(.work(id: p.id))
        case "idea": router.push(.idea(id: p.id))
        case "auth", "author": router.push(.author(id: p.id))
        default: break
        }
    }

    private func pinLabel(_ p: PinItem) -> some View {
        // "Untitled" fallback — never the raw id (U13).
        let label = (p.label?.isEmpty == false ? p.label : nil) ?? "Untitled"
        return HStack(spacing: 8) {
            Image(systemName: p.typeIcon)
                .font(DS.ui(13))
                .foregroundStyle(DS.muted)
                .frame(width: 18)
            if p.type == "pile" {
                // PileName prefix split, like every pile label.
                let parts = pileNameParts(label)
                if let pre = parts.pre {
                    Text(pre.uppercased())
                        .font(DS.ui(10, weight: .semibold)).tracking(0.6)
                        .foregroundStyle(DS.faint)
                }
                Text(parts.value)
                    .font(DS.reading(DS.FontSize.lg))
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
            } else {
                Text(label)
                    .font(p.type == "work" ? DS.reading(DS.FontSize.lg).italic() : DS.reading(DS.FontSize.lg))
                    .foregroundStyle(DS.ink)
                    .lineLimit(1)
            }
        }
        .opacity(p.pending == true ? 0.55 : 1)
    }

    private func unpin(_ p: PinItem) {
        state.queueUnpin(type: p.type, id: p.id)
    }
}

private extension PinItem {
    var pinKey: String { "\(type):\(id)" }
}
