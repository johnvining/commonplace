import SwiftUI
import CommonplaceKit

/// Settings — a documented **native-only** surface (no web page):
/// server URL, username, appearance/reading size, change password,
/// log out / log out everywhere. Single host (U11): this in-app
/// section/route only; the duplicate macOS Settings scene is gone.
struct SettingsView: View {
    @EnvironmentObject var state: AppState
    @State private var message: String?
    @State private var oldPassword = ""
    @State private var newPassword = ""
    @FocusState private var focusedInput: String?

    /// Tab walks the text fields top-to-bottom (U4 FormFocus,
    /// same String chain as Login): Server → Username →
    /// Current password → New password. The segmented pickers
    /// keep native focus; they are not text stops.
    private static let formChain = FormFocusChain<String>(
        order: ["server", "username", "current", "new"])
    @AppStorage("reading_scale") private var readingScale: Double = 1.0

    var body: some View {
        settingsList
            .keyboardTextInput(focusedInput != nil)
    }

    private var settingsList: some View {
        List {
            Section {
                field("Server URL") {
                    TextField("Server URL", text: Binding(get: { state.serverURLString }, set: { state.serverURLString = $0 }))
                        .dsInput(focused: $focusedInput, equals: "server").font(DS.mono(13))
                        .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                        .autocorrectionDisabled()
                        .onSubmit { state.applyServerSwitch() }
                    #if os(iOS)
                        .textInputAutocapitalization(.never)
                    #endif
                }
                field("Username") {
                    TextField("Username", text: Binding(get: { state.username }, set: { state.username = $0 }))
                        .dsInput(focused: $focusedInput, equals: "username").font(DS.ui(13))
                        .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                        .autocorrectionDisabled()
                    #if os(iOS)
                        .textInputAutocapitalization(.never)
                    #endif
                }
                HStack {
                    DSButton(title: "Check session") {
                        Task {
                            await state.validateSession()
                            await MainActor.run {
                                message = state.isSignedIn ? "Session valid." : "Not signed in."
                            }
                        }
                    }
                    Spacer()
                }
            } header: { DSLabel(text: "Server") }

            Section {
                Picker("Appearance", selection: Binding(get: { state.themeMode }, set: { state.themeMode = $0 })) {
                    Text("System").tag("system")
                    Text("Day").tag("day")
                    Text("Night").tag("night")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            } header: { DSLabel(text: "Appearance") }

            Section {
                Picker("Reading size", selection: $readingScale) {
                    Text("Small").tag(0.9)
                    Text("Default").tag(1.0)
                    Text("Large").tag(1.15)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            } header: { DSLabel(text: "Reading size") }

            Section {
                field("Current password") {
                    SecureField("Current password", text: $oldPassword)
                        .dsInput(focused: $focusedInput, equals: "current").font(DS.ui(13))
                        .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                }
                field("New password") {
                    SecureField("New password", text: $newPassword)
                        .dsInput(focused: $focusedInput, equals: "new").font(DS.ui(13))
                        .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                }
                HStack {
                    DSButton(title: "Change password") {
                        Task {
                            do {
                                _ = try await state.client.changePassword(
                                    username: state.username, oldPassword: oldPassword, newPassword: newPassword)
                                // The session cookie rotated: refresh
                                // the widget snapshot's JWT (U14).
                                await MainActor.run {
                                    state.publishWidgetSnapshot()
                                    message = "Password changed."
                                    oldPassword = ""; newPassword = ""
                                }
                            } catch {
                                await MainActor.run { message = "Change failed — check the current password." }
                            }
                        }
                    }
                    .disabled(oldPassword.isEmpty || newPassword.isEmpty)
                    Spacer()
                }
            } header: { DSLabel(text: "Change password") }

            Section {
                HStack(spacing: 6) {
                    DSButton(title: "Log out") {
                        Task {
                            try? await state.client.logout()
                            await MainActor.run {
                                state.isSignedIn = false
                                // Publish now so the widget JWT
                                // clears with the session (U14).
                                state.publishWidgetSnapshot()
                                message = "Logged out."
                            }
                        }
                    }
                    DSButton(title: "Log out everywhere") {
                        Task {
                            try? await state.client.logoutEverywhere()
                            await MainActor.run {
                                state.isSignedIn = false
                                state.publishWidgetSnapshot()
                                message = "Logged out everywhere."
                            }
                        }
                    }
                    Spacer()
                }
            } header: { DSLabel(text: "Account") }

            if let message {
                Text(message).font(DS.ui(12)).foregroundStyle(DS.muted)
                    .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .navigationTitle("Settings")
    }

    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            DSLabel(text: label)
            content()
        }
        .listRowInsets(.standardRow)
        .listRowSeparator(.hidden)
    }
}
