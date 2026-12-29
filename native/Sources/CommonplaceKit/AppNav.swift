import SwiftUI

/// Quick app navigation (#613, web Ctrl+Shift+O / appnav.toggle):
/// one picker implementation shared by every app in the suite.
/// Lists the suite's apps, the current app highlighted, and
/// opens the picked app's URL scheme; a scheme nothing answers
/// to (app not installed) shows the failure in the picker
/// instead of failing silently.
public enum SuiteApp: String, CaseIterable, Identifiable, Sendable {
    case commonplace
    case reader
    case timer
    case writing

    public var id: String { rawValue }

    /// Brand names are lowercase wherever they name the
    /// app (design update, #633).
    public var name: String {
        switch self {
        case .commonplace: return "commonplace"
        case .reader: return "read later"
        case .timer: return "timer"
        case .writing: return "writing"
        }
    }

    public var scheme: String {
        switch self {
        case .commonplace: return "commonplace"
        case .reader: return "commonplacereader"
        case .timer: return "commonplacetimer"
        case .writing: return "commonplacewriting"
        }
    }

    public var url: URL { URL(string: "\(scheme)://")! }

    /// Suite apps that exist on this platform (#627): Writing
    /// is Mac-only (pieces are part of the Commonplace iOS app),
    /// so on iOS it can only ever report not installed.
    public static var platformCases: [SuiteApp] {
        #if os(iOS)
        return allCases.filter { $0 != .writing }
        #else
        return allCases
        #endif
    }
}

/// Whether any installed app answers to the suite scheme.
public func suiteAppCanOpen(_ app: SuiteApp) -> Bool {
    #if os(iOS)
    return UIApplication.shared.canOpenURL(app.url)
    #elseif os(macOS)
    return NSWorkspace.shared.urlForApplication(toOpen: app.url) != nil
    #else
    return false
    #endif
}

/// The shared picker. `current` is the hosting app (highlighted,
/// not openable); `onOpen` performs the open so each platform
/// shell keeps its own openURL handling; `onClose` dismisses.
public struct AppNavPickerView: View {
    public let current: SuiteApp
    public let onOpen: (SuiteApp) -> Void
    public let onClose: () -> Void
    @State private var failedName: String?

    public init(current: SuiteApp,
                onOpen: @escaping (SuiteApp) -> Void,
                onClose: @escaping () -> Void) {
        self.current = current
        self.onOpen = onOpen
        self.onClose = onClose
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Go to app")
                .font(DS.ui(DS.Text.sm, .semibold))
                .foregroundStyle(DS.Color.muted)
                .padding(.horizontal, 10)
                .padding(.bottom, 4)
            ForEach(SuiteApp.platformCases) { app in
                Button {
                    if suiteAppCanOpen(app) {
                        onOpen(app)
                    } else {
                        failedName = app.name
                    }
                } label: {
                    HStack {
                        Text(app.name)
                            .font(DS.ui(DS.Text.md, app == current ? .semibold : .regular))
                            .foregroundStyle(DS.Color.ink)
                        Spacer()
                        if app == current {
                            Text("current")
                                .font(DS.ui(DS.Text.xs))
                                .foregroundStyle(DS.Color.muted)
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(app == current ? DS.Color.hover : Color.clear)
                    .clipShape(RoundedRectangle(cornerRadius: DS.Radius.input))
                }
                .buttonStyle(.plain)
                .disabled(app == current)
            }
            if let failedName {
                Text("\(failedName) isn't installed or didn't answer.")
                    .font(DS.ui(DS.Text.sm))
                    .foregroundStyle(DS.Color.danger)
                    .padding(.horizontal, 10)
                    .padding(.top, 4)
            }
        }
        .padding(8)
        .frame(width: 260)
        .background(DS.Color.surface)
        .clipShape(RoundedRectangle(cornerRadius: DS.Radius.overlay))
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.overlay)
            .stroke(DS.Color.hairline, lineWidth: 1))
        .shadow(color: .black.opacity(0.2), radius: 16, y: 6)
    }
}

/// Dim backdrop + centered picker, the suite's overlay shape.
public struct AppNavOverlayView: View {
    public let current: SuiteApp
    public let onOpen: (SuiteApp) -> Void
    public let onClose: () -> Void

    public init(current: SuiteApp,
                onOpen: @escaping (SuiteApp) -> Void,
                onClose: @escaping () -> Void) {
        self.current = current
        self.onOpen = onOpen
        self.onClose = onClose
    }

    public var body: some View {
        ZStack {
            Color.black.opacity(0.25)
                .ignoresSafeArea()
                .onTapGesture { onClose() }
            AppNavPickerView(current: current, onOpen: onOpen, onClose: onClose)
        }
        #if os(macOS)
        .onExitCommand { onClose() }
        #endif
    }
}
