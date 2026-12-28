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
/// Server fields (#626): the shared CommonplaceKit form — see
/// ServerSettingsForm.swift in the kit. Kept as a Reader name
/// so the unreachable gate and Settings read the same form.

/// Sign-in (#626): the shared login card; only the name,
/// defaults, and state wiring are Reader's. #585: no username
/// field; the fixed account name stays internal.
struct ReaderLoginView: View {
    @EnvironmentObject var state: ReaderState
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            SharedLoginCard(
                appName: "Read later",
                base: $state.serverURLString,
                portOverride: $state.portOverrideString,
                hasServer: state.hasServer,
                busy: busy,
                error: error,
                test: { url in await APIClient(baseURL: url).testConnection() },
                onReset: {
                    state.serverURLString = ""
                    state.portOverrideString = ""
                },
                onSignIn: { password in signIn(password: password) })
                .padding(24)
                .frame(maxWidth: .infinity)
        }
        .background(RDS.background)
    }

    private func signIn(password: String) {
        busy = true
        error = nil
        Task {
            do {
                _ = try await state.client.login(username: state.username, password: password)
                state.captureSession()
                state.isSignedIn = true
                state.unreachable = false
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
                ServerFormFields(base: $state.serverURLString,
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
                ServerFormFields(base: $draftBase, portOverride: $draftPort)
                // The saved configuration stays in effect until a
                // valid one is applied; invalid drafts never land.
                ServerFormActions(
                    config: draftConfig,
                    onApply: {
                        state.serverURLString = draftBase
                        state.portOverrideString = draftPort
                        state.applyServerChange(oldConfig: serverOnAppear)
                        serverOnAppear = state.serverIdentity
                        Task { await state.validateSession() }
                    },
                    onReset: {
                        // The documented default is unconfigured: no
                        // host is shipped in the app.
                        draftBase = ""
                        draftPort = ""
                        state.serverURLString = ""
                        state.portOverrideString = ""
                        state.applyServerChange(oldConfig: serverOnAppear)
                        serverOnAppear = state.serverIdentity
                        Task { await state.validateSession() }
                    },
                    test: { url in await APIClient(baseURL: url).testConnection() })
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
