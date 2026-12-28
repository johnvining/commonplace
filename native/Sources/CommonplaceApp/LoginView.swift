import SwiftUI
import CommonplaceKit

/// Sign-in screen. Mirrors the web single-password form (site/Login.tsx):
/// server fields, secure password field, error banner, retry on
/// unreachable. No username field anywhere (#585 decision): the
/// server's one fixed account name stays internal.
struct LoginView: View {
    @EnvironmentObject var state: AppState
    @State private var password = ""
    @State private var busy = false
    @FocusState private var focusedInput: String?
    @State private var error: String?

    /// Tab walks Server → Password (U4 FormFocus chain).
    private static let formChain = FormFocusChain<String>(order: ["server", "password"])

    var body: some View {
        NavigationStack {
            List {
                SharedLoginCard(
                    appName: "Commonplace",
                    base: Binding(get: { state.serverURLString }, set: { state.serverURLString = $0 }),
                    portOverride: Binding(get: { state.portOverrideString }, set: { state.portOverrideString = $0 }),
                    hasServer: state.serverConfig.resolved != nil,
                    busy: busy,
                    error: error ?? state.authError,
                    test: { url in await APIClient(baseURL: url).testConnection() },
                    onReset: {
                        state.serverURLString = ""
                        state.portOverrideString = ""
                    },
                    onSignIn: { password in signIn(password: password) })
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
        }
    }

    private func signIn(password: String) {
        busy = true
        self.error = nil
        Task {
            do {
                _ = try await state.client.login(username: state.username, password: password)
                await MainActor.run {
                    state.isSignedIn = true
                    state.captureSession()
                    state.authError = nil
                    busy = false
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
