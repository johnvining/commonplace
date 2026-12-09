import SwiftUI
import CommonplaceKit

/// Sign-in screen. Mirrors the web single-password form (site/Login.tsx):
/// secure password field, error banner, retry on unreachable.
struct LoginView: View {
    @EnvironmentObject var state: AppState
    @State private var password = ""
    @State private var busy = false
    @FocusState private var focusedInput: String?
    @State private var error: String?

    /// Tab walks Server → Username → Password (U4 FormFocus chain).
    private static let formChain = FormFocusChain<String>(order: ["server", "username", "password"])

    var body: some View {
        NavigationStack {
            List {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Commonplace")
                        .font(DS.ui(DS.FontSize.xxl, weight: .semibold)).foregroundStyle(DS.ink)
                    VStack(alignment: .leading, spacing: 4) {
                        DSLabel(text: "Server URL", variant: .topLevel)
                        TextField("Server URL", text: Binding(get: { state.serverURLString }, set: { state.serverURLString = $0 }))
                            .dsInput(.topLevel, focused: $focusedInput, equals: "server").font(DS.mono(13))
                            .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                            .autocorrectionDisabled()
                            .onSubmit { state.applyServerSwitch() }
                        #if os(iOS)
                            .textInputAutocapitalization(.never)
                        #endif
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        DSLabel(text: "Username", variant: .topLevel)
                        TextField("Username", text: Binding(get: { state.username }, set: { state.username = $0 }))
                            .dsInput(.topLevel, focused: $focusedInput, equals: "username")
                            .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                            .autocorrectionDisabled()
                        #if os(iOS)
                            .textInputAutocapitalization(.never)
                        #endif
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        DSLabel(text: "Password", variant: .topLevel)
                        SecureField("Password", text: $password)
                            .textContentType(.password)
                            .dsInput(.topLevel, focused: $focusedInput, equals: "password")
                            .onTabKey { FormFocus.move($focusedInput, chain: Self.formChain, backward: $0) }
                            .keyboardTextInput(focusedInput != nil)
                            .onSubmit { signIn() }
                    }
                    if let error {
                        Text(error).font(DS.ui(12)).foregroundStyle(DS.danger)
                    } else if let authError = state.authError {
                        Text(authError).font(DS.ui(12)).foregroundStyle(DS.danger)
                    }
                    HStack {
                        DSButton(title: busy ? "Signing in…" : "Sign In", submit: true) { signIn() }
                            .disabled(busy || password.isEmpty)
                        Spacer()
                    }
                }
                .padding(24)
                .frame(maxWidth: 420, alignment: .leading)
                .background(DS.surface)
                .overlay(RoundedRectangle(cornerRadius: DS.Radius.overlay).stroke(DS.hairline, lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: DS.Radius.overlay))
                .listRowInsets(EdgeInsets(top: 32, leading: 24, bottom: 24, trailing: 24))
                .listRowSeparator(.hidden)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .listStyle(.plain)
            .navigationTitle("Commonplace")
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        state.settingsPresented = true
                    } label: {
                        Label("Settings", systemImage: "gearshape")
                    }
                    .help("Settings — server URL, reading size")
                    .accessibilityLabel("Settings")
                }
            }
            // Autofocus the password (web focuses its only field).
            .onAppear { focusedInput = "password" }
        }
    }

    private func signIn() {
        busy = true
        self.error = nil
        Task {
            do {
                _ = try await state.client.login(username: state.username, password: password)
                await MainActor.run {
                    state.isSignedIn = true
                    state.authError = nil
                    busy = false
                    password = ""
                }
                // Exact redirect-restore happens in ContentView's
                // isSignedIn observer; warm the shell here.
                await state.warmupAfterLogin()
            } catch let error as APIError {
                await MainActor.run {
                    // Full web error map (Kit loginErrorMessage):
                    // 429, 400 server text, 5xx with its code.
                    self.error = loginErrorMessage(for: error)
                    busy = false
                }
            } catch {
                await MainActor.run {
                    self.error = loginErrorMessage(status: nil, serverMessage: nil)
                    busy = false
                }
            }
        }
    }
}
