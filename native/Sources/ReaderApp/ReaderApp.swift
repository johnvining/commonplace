import CommonplaceKit
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

#if os(iOS)
/// Home-screen icon long-press actions arrive through the
/// scene delegate, not SwiftUI: cold launch carries the item
/// in the connection options, a warm app gets
/// `performActionFor`. Both queue on ReaderState for the
/// queue view to land once it is up and signed in.
final class ReaderSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        if let item = connectionOptions.shortcutItem {
            ReaderState.enqueueHomeAction(type: item.type)
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        ReaderState.enqueueHomeAction(type: shortcutItem.type)
        completionHandler(true)
    }
}

final class ReaderAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(
            name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = ReaderSceneDelegate.self
        return configuration
    }
}
#endif

/// Read Later: the separate reading app for Commonplace saved
/// articles (web /articles + /article/:id). Opens on the queue;
/// the reader is distraction-free, with highlight-on-select.
/// Audio is the web's v0 Listen (system speech over paragraphs);
/// the fuller audio work lands separately.
@main
struct ReaderApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(ReaderAppDelegate.self)
    private var appDelegate
    #endif
    @StateObject private var state = ReaderState()
    @StateObject private var playlist = ReaderPlaylistController()
    @State private var settingsPresented = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ZStack {
                Group {
                    if state.authChecking && !state.isSignedIn {
                        // No login flash for a signed-in user (web AuthGate).
                        RDS.background
                    } else if state.unreachable && !state.isSignedIn {
                        ReaderUnreachableView()
                    } else if state.isSignedIn {
                        ArticleListView()
                    } else {
                        ReaderLoginView()
                    }
                }
                ReaderToastHost()
            }
            .environmentObject(state)
            .environmentObject(playlist)
            .transaction { $0.animation = nil }
            .onChange(of: state.isSignedIn) { _, signedIn in
                if !signedIn { playlist.stop() }
            }
            .onChange(of: state.serverURLString) { _, _ in
                playlist.stop()
            }
            .task {
                await state.validateSession()
            }
            // Warm home-screen icon action: hand the queued ask
            // to the queue view (cold launches load it there).
            .onReceive(NotificationCenter.default.publisher(
                for: ReaderState.homeActionNotification)) { _ in
                state.loadPendingHomeAction()
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active && state.isSignedIn {
                    state.publishShareSnapshot()
                    state.syncReaderProgressNow()
                } else if phase == .background {
                    // Best effort while the process still has time;
                    // anything unacknowledged stays in the outbox.
                    state.syncReaderProgressNow()
                }
            }
            .onOpenURL { url in
                // Widget rows: commonplacereader://article/<id>
                guard url.scheme == "commonplacereader",
                      url.host == "article",
                      let id = url.pathComponents.dropFirst().first, !id.isEmpty
                else { return }
                state.pendingArticleId = id
            }
            // Mac Settings… (Cmd+,) presents the same settings
            // view the toolbar gear reaches signed-in, so
            // first-run server setup is reachable pre-auth too.
            .sheet(isPresented: $settingsPresented) {
                NavigationStack {
                    ReaderSettingsView()
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { settingsPresented = false }
                            }
                        }
                }
                .environmentObject(state)
                #if os(macOS)
                .frame(minWidth: 440, minHeight: 420)
                #endif
            }
        }
        #if os(macOS)
        .commands {
            CommandGroup(after: .appInfo) {
                Button("Settings\u{2026}") { settingsPresented = true }
                    .keyboardShortcut(",", modifiers: .command)
            }
        }
        #endif
    }
}

/// The standard server fields (base URL + optional port
/// override) with inline validation and the derived effective
/// port, updating as the fields change. Shared by sign-in,
/// the unreachable gate, and Settings.
struct ReaderServerFields: View {
    @Binding var base: String
    @Binding var portOverride: String

    private var config: ServerURLConfig {
        ServerURLConfig(base: base, portOverride: portOverride)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            field("Server URL") {
                TextField(ServerURLConfig.placeholder, text: $base)
                    .font(RDS.mono(13))
                    .autocorrectionDisabled()
#if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
#endif
            }
            field("Port override (optional)") {
                TextField("Port", text: $portOverride)
                    .font(RDS.mono(13))
                    .autocorrectionDisabled()
#if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.numberPad)
#endif
            }
            switch config.resolve() {
            case .success(let resolved):
                Text("Port \(resolved.effectivePort) · \(resolved.apiURL.absoluteString)")
                    .font(RDS.mono(12)).foregroundStyle(RDS.muted)
            case .failure(let problem) where config.isConfigured:
                Text(problem.message)
                    .font(RDS.ui(12)).foregroundStyle(RDS.danger)
            case .failure:
                EmptyView()
            }
        }
    }

    @ViewBuilder
    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label.uppercased())
                .font(RDS.ui(12))
                .tracking(12 * 0.04)
                .foregroundStyle(RDS.muted)
            content().readerInput()
        }
    }
}

/// Sign-in: server URL, username, password, as the main app.
struct ReaderLoginView: View {
    @EnvironmentObject var state: ReaderState
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var passwordFocused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Read later")
                    .font(RDS.ui(20, weight: .semibold))
                    .foregroundStyle(RDS.ink)
                ReaderServerFields(base: $state.serverURLString,
                                   portOverride: $state.portOverrideString)
                field("Username") {
                    TextField("Username", text: $state.username)
                        .autocorrectionDisabled()
#if os(iOS)
.textInputAutocapitalization(.never)
                    #endif
}
            
                field("Password") {
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .focused($passwordFocused)
                        .onSubmit { signIn() }
                }
                if !state.hasServer {
                    Text("First time here? Set your server above, then sign in.")
                        .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                }
                if let error {
                    Text(error).font(RDS.ui(12)).foregroundStyle(RDS.danger)
                }
                HStack {
                    Button(busy ? "Signing in…" : "Sign In") { signIn() }
                        .buttonStyle(ReaderButtonStyle())
                        .disabled(busy || password.isEmpty || !state.hasServer)
                    Spacer()
                }
            }
            .padding(24)
            .frame(maxWidth: 420, alignment: .leading)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(RDS.background)
        .onAppear {
            if state.hasServer { passwordFocused = true }
        }
    }

    @ViewBuilder
    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label.uppercased())
                .font(RDS.ui(12))
                .tracking(12 * 0.04)
                .foregroundStyle(RDS.muted)
            content().readerInput()
        }
    }

    private func signIn() {
        guard state.hasServer else {
            error = "Set the server URL first."
            return
        }
        busy = true
        error = nil
        Task {
            do {
                _ = try await state.client.login(username: state.username, password: password)
                state.captureSession()
                state.isSignedIn = true
                state.unreachable = false
                password = ""
                state.publishShareSnapshot()
            } catch let e as APIError {
                error = loginErrorMessage(for: e)
            } catch {
                self.error = loginErrorMessage(status: nil, serverMessage: nil)
            }
            busy = false
        }
    }
}

/// Cold-launch unreachable gate for a configured server that
/// did not answer, with the server URL editable. A fresh
/// install has no server and goes to sign-in setup instead.
struct ReaderUnreachableView: View {
    @EnvironmentObject var state: ReaderState
    @State private var serverOnAppear = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Can't reach the Commonplace server.")
                    .font(RDS.ui(13)).foregroundStyle(RDS.muted)
                ReaderServerFields(base: $state.serverURLString,
                                   portOverride: $state.portOverrideString)
                Text("First time here? Set your server above, then Retry.")
                    .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                HStack(spacing: 6) {
                    Button("Retry") { retry() }.buttonStyle(ReaderButtonStyle())
                    Button("Go to sign-in") {
                        state.applyServerChange(oldConfig: serverOnAppear)
                        state.unreachable = false
                    }
                    .buttonStyle(ReaderButtonStyle())
                    Spacer()
                }
            }
            .padding(24)
            .frame(maxWidth: 420, alignment: .leading)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(RDS.background)
        .onAppear { serverOnAppear = state.serverIdentity }
    }

    private func retry() {
        state.applyServerChange(oldConfig: serverOnAppear)
        serverOnAppear = state.serverIdentity
        Task { await state.validateSession() }
    }
}

/// Settings: server URL, sign out, web version. The queue page's
/// bookmarklet block owns save-token create/rotate/revoke, as on
/// the web.
struct ReaderSettingsView: View {
    @EnvironmentObject var state: ReaderState
    @State private var serverOnAppear = ""
    @State private var draftBase = ""
    @State private var draftPort = ""
    @State private var testResult: String?
    @State private var testing = false
    @State private var tokenName = ""
    @State private var mintedToken: String?
    @State private var tokens: [APIClient.PersonalAPIToken] = []
    @State private var tokenMessage: String?

    private var draftConfig: ServerURLConfig {
        ServerURLConfig(base: draftBase, portOverride: draftPort)
    }

    var body: some View {
        Form {
            Section("Server") {
                ReaderServerFields(base: $draftBase, portOverride: $draftPort)
                TextField("Username", text: $state.username)
                    .autocorrectionDisabled()
#if os(iOS)
.textInputAutocapitalization(.never)
                #endif
                // The saved configuration stays in effect until a
                // valid one is applied; invalid drafts never land.
                Button("Apply server change") {
                    state.serverURLString = draftBase
                    state.portOverrideString = draftPort
                    state.applyServerChange(oldConfig: serverOnAppear)
                    serverOnAppear = state.serverIdentity
                    Task { await state.validateSession() }
                }
                .disabled(draftConfig.resolved == nil)
                Button(testing ? "Testing…" : "Test connection") {
                    guard let resolved = draftConfig.resolved else { return }
                    testing = true
                    testResult = nil
                    Task {
                        let outcome = await APIClient(baseURL: resolved.apiURL).testConnection()
                        testResult = outcome.message
                        testing = false
                    }
                }
                .disabled(testing || draftConfig.resolved == nil)
                if let testResult {
                    Text(testResult).font(RDS.ui(12)).foregroundStyle(RDS.muted)
                }
                Button("Reset to default") {
                    // The documented default is unconfigured: no
                    // host is shipped in the app.
                    draftBase = ""
                    draftPort = ""
                    state.serverURLString = ""
                    state.portOverrideString = ""
                    state.applyServerChange(oldConfig: serverOnAppear)
                    serverOnAppear = state.serverIdentity
                    Task { await state.validateSession() }
                }
            }
            Section("API tokens") {
                Text("For API and CLI use. A new token is shown once — copy it now. This app never asks you to paste one back in.")
                    .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                TextField("Token name", text: $tokenName)
                    .autocorrectionDisabled()
                Button("Create token") {
                    Task {
                        do {
                            let created = try await state.client.createPersonalAPIToken(
                                name: tokenName.isEmpty ? "API token" : tokenName)
                            mintedToken = created.token
                            tokenName = ""
                            tokenMessage = nil
                            await loadTokens()
                        } catch {
                            tokenMessage = "Couldn't create the token."
                        }
                    }
                }
                .disabled(!state.isSignedIn)
                if let mintedToken {
                    Text(mintedToken).font(RDS.mono(12)).textSelection(.enabled)
                    Button("Copy token") {
                        copyToPasteboard(mintedToken)
                        tokenMessage = "Copied."
                    }
                }
                ForEach(tokens.filter { $0.revokedAt == nil }) { token in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(token.name).font(RDS.ui(13))
                            Text(token.prefix).font(RDS.mono(11)).foregroundStyle(RDS.muted)
                        }
                        Spacer()
                        Button("Revoke", role: .destructive) {
                            Task {
                                _ = try? await state.client.revokePersonalAPIToken(id: token.id)
                                await loadTokens()
                            }
                        }
                    }
                }
                if let tokenMessage {
                    Text(tokenMessage).font(RDS.ui(12)).foregroundStyle(RDS.muted)
                }
            }
            Section {
                if let web = state.webURL {
                    Link(destination: web) {
                        HStack {
                            Text("Open web version")
                            Spacer()
                            Image(systemName: "safari").foregroundStyle(RDS.muted)
                        }
                    }
                }
                Button("Sign out", role: .destructive) {
                    Task { await state.signOut() }
                }
            }
            Section {
                Text(state.storedSaveToken != nil
                     ? "A save token is stored for the share extension. Saving from the share sheet uses it first."
                     : "The share sheet signs in with this app's session. Browser bookmarklet tokens are managed on the web read later page.")
                    .font(RDS.ui(12))
                    .foregroundStyle(RDS.muted)
            }
        }
        .navigationTitle("Settings")
#if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .onAppear {
            serverOnAppear = state.serverIdentity
            draftBase = state.serverURLString
            draftPort = state.portOverrideString
        }
        .task { await loadTokens() }
    }

    private func loadTokens() async {
        guard state.isSignedIn else { return }
        tokens = (try? await state.client.listPersonalAPITokens()) ?? tokens
    }

    private func copyToPasteboard(_ value: String) {
#if os(iOS)
        UIPasteboard.general.string = value
#elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(value, forType: .string)
#endif
    }
}
