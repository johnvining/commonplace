import SwiftUI
import CommonplaceKit

/// Settings — a documented **native-only** surface (no web page):
/// server URL, username, appearance/reading size, change password,
/// log out / log out everywhere. One view (U11): the in-app
/// section/route once signed in, and a sheet over the pre-auth
/// gates (login/unreachable, Mac Cmd+,) so first-run server
/// setup is reachable; there is still no separate Settings scene.
/// The standard server fields (base URL + optional port
/// override) with inline validation and the derived effective
/// port, updating as the fields change. Shared by Settings,
/// Login, and the unreachable gate.
struct ServerFields: View {
    @Binding var base: String
    @Binding var portOverride: String
    var topLevel = false

    private var config: ServerURLConfig {
        ServerURLConfig(base: base, portOverride: portOverride)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                DSLabel(text: "Server URL", variant: topLevel ? .topLevel : .noteForm)
                TextField(ServerURLConfig.placeholder, text: $base)
                    .font(DS.mono(13))
                    .autocorrectionDisabled()
                #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                #endif
            }
            VStack(alignment: .leading, spacing: 4) {
                DSLabel(text: "Port override (optional)", variant: topLevel ? .topLevel : .noteForm)
                TextField("Port", text: $portOverride)
                    .font(DS.mono(13))
                    .autocorrectionDisabled()
                #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.numberPad)
                #endif
            }
            switch config.resolve() {
            case .success(let resolved):
                Text("Port \(resolved.effectivePort) · \(resolved.apiURL.absoluteString)")
                    .font(DS.mono(12)).foregroundStyle(DS.muted)
            case .failure(let problem) where config.isConfigured:
                Text(problem.message)
                    .font(DS.ui(12)).foregroundStyle(DS.danger)
            case .failure:
                EmptyView()
            }
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject var state: AppState
    @State private var message: String?
    @State private var oldPassword = ""
    @State private var newPassword = ""
    @State private var draftBase = ""
    @State private var draftPort = ""
    @State private var testResult: String?
    @State private var testing = false
    @State private var tokenName = ""
    @State private var mintedToken: String?
    @State private var tokens: [APIClient.PersonalAPIToken] = []
    @State private var tokenMessage: String?
    @FocusState private var focusedInput: String?

    private var draftConfig: ServerURLConfig {
        ServerURLConfig(base: draftBase, portOverride: draftPort)
    }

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
                // Draft fields: the saved configuration stays in
                // effect until a valid one is applied.
                ServerFields(base: $draftBase, portOverride: $draftPort)
                    .listRowInsets(.standardRow)
                    .listRowSeparator(.hidden)
                field("Username") {
                    TextField("Username", text: Binding(get: { state.username }, set: { state.username = $0 }))
                        .dsInput(focused: $focusedInput, equals: "username").font(DS.ui(13))
                        .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                        .autocorrectionDisabled()
                    #if os(iOS)
                        .textInputAutocapitalization(.never)
                    #endif
                }
                HStack(spacing: 6) {
                    DSButton(title: "Apply") {
                        state.serverURLString = draftBase
                        state.portOverrideString = draftPort
                        state.applyServerSwitch()
                        Task { await state.validateSession() }
                    }
                    .disabled(draftConfig.resolved == nil)
                    DSButton(title: testing ? "Testing…" : "Test connection") {
                        guard let resolved = draftConfig.resolved else { return }
                        testing = true
                        testResult = nil
                        Task {
                            let outcome = await APIClient(baseURL: resolved.apiURL).testConnection()
                            await MainActor.run {
                                testResult = outcome.message
                                testing = false
                            }
                        }
                    }
                    .disabled(testing || draftConfig.resolved == nil)
                    DSButton(title: "Reset to default") {
                        // The documented default is unconfigured:
                        // no host is shipped in the app.
                        draftBase = ""
                        draftPort = ""
                        state.serverURLString = ""
                        state.portOverrideString = ""
                        state.applyServerSwitch()
                        Task { await state.validateSession() }
                    }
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
                .listRowInsets(.standardRow)
                .listRowSeparator(.hidden)
                if let testResult {
                    Text(testResult).font(DS.ui(12)).foregroundStyle(DS.muted)
                        .listRowInsets(.standardRow)
                        .listRowSeparator(.hidden)
                }
            } header: { DSLabel(text: "Server") }

            Section {
                Picker("Reading size", selection: $readingScale) {
                    Text("Small").tag(0.9)
                    Text("Default").tag(1.0)
                    Text("Large").tag(1.15)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            } header: { DSLabel(text: "Reading size") }

            // The one big shortcut list (#598): same list ?
            // opens with a hardware keyboard, from Settings too.
            Section {
                DSButton(title: "Keyboard Shortcuts") { state.helpOpen = true }
                    .listRowInsets(.standardRow)
                    .listRowSeparator(.hidden)
            } header: { DSLabel(text: "Help") }

            // Password/account actions need a session; signed out
            // (pre-auth sheet) only Server + Reading size apply.
            if state.isSignedIn {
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
                                // The session cookie rotated: capture
                                // the new one into the Keychain.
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
                                // Publish now so the Keychain session
                                // clears with the logout.
                                state.publishWidgetSnapshot()
                                state.clearSpotlightIndex()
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
                                state.clearSpotlightIndex()
                                message = "Logged out everywhere."
                            }
                        }
                    }
                    Spacer()
                }
            } header: { DSLabel(text: "Account") }

            Section {
                Text("For API and CLI use. A new token is shown once — copy it now. This app never asks you to paste one back in.")
                    .font(DS.ui(12)).foregroundStyle(DS.muted)
                    .listRowInsets(.standardRow)
                    .listRowSeparator(.hidden)
                field("Token name") {
                    TextField("Token name", text: $tokenName)
                        .autocorrectionDisabled()
                        .font(DS.ui(13))
                }
                HStack {
                    DSButton(title: "Create token") {
                        Task {
                            do {
                                let created = try await state.client.createPersonalAPIToken(
                                    name: tokenName.isEmpty ? "API token" : tokenName)
                                await MainActor.run {
                                    mintedToken = created.token
                                    tokenName = ""
                                    tokenMessage = nil
                                }
                                await loadTokens()
                            } catch {
                                await MainActor.run { tokenMessage = "Couldn't create the token." }
                            }
                        }
                    }
                    Spacer()
                }
                .listRowInsets(.standardRow)
                .listRowSeparator(.hidden)
                if let mintedToken {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(mintedToken).font(DS.mono(12)).textSelection(.enabled)
                        DSButton(title: "Copy token") {
                            copyToPasteboard(mintedToken)
                            tokenMessage = "Copied."
                        }
                    }
                    .listRowInsets(.standardRow)
                    .listRowSeparator(.hidden)
                }
                ForEach(tokens.filter { $0.revokedAt == nil }) { token in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(token.name).font(DS.ui(13))
                            Text(token.prefix).font(DS.mono(11)).foregroundStyle(DS.muted)
                        }
                        Spacer()
                        DSButton(title: "Revoke") {
                            Task {
                                _ = try? await state.client.revokePersonalAPIToken(id: token.id)
                                await loadTokens()
                            }
                        }
                    }
                    .listRowInsets(.standardRow)
                    .listRowSeparator(.hidden)
                }
                if let tokenMessage {
                    Text(tokenMessage).font(DS.ui(12)).foregroundStyle(DS.muted)
                        .listRowInsets(.standardRow)
                        .listRowSeparator(.hidden)
                }
            } header: { DSLabel(text: "API tokens") }
            }

            if let message {
                Text(message).font(DS.ui(12)).foregroundStyle(DS.muted)
                    .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .dsListContentMargin()
        .navigationTitle("Settings")
        .onAppear {
            draftBase = state.serverURLString
            draftPort = state.portOverrideString
        }
        .task { await loadTokens() }
    }

    private func loadTokens() async {
        guard state.isSignedIn else { return }
        let loaded = (try? await state.client.listPersonalAPITokens()) ?? tokens
        await MainActor.run { tokens = loaded }
    }

    private func copyToPasteboard(_ value: String) {
        #if os(iOS)
        UIPasteboard.general.string = value
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(value, forType: .string)
        #endif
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
