import CommonplaceKit
import SwiftUI
#if os(iOS)
import UIKit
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
    @FocusState private var serverFocused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Read later")
                    .font(RDS.ui(20, weight: .semibold))
                    .foregroundStyle(RDS.ink)
                field("Server URL") {
                    TextField("https://example.invalid/api", text: $state.serverURLString)
                        .font(RDS.mono(13))
                        .autocorrectionDisabled()
                        .focused($serverFocused)
#if os(iOS)
.textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                    #endif
                }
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
                    Text("First time here? Set your server above (include /api), then sign in.")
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
            else { serverFocused = true }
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
                VStack(alignment: .leading, spacing: 4) {
                    Text("SERVER URL")
                        .font(RDS.ui(12)).tracking(12 * 0.04).foregroundStyle(RDS.muted)
                    TextField("Server URL", text: $state.serverURLString)
                        .font(RDS.mono(13))
                        .autocorrectionDisabled()
#if os(iOS)
.textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                    #endif
                        .readerInput()
                        .onSubmit { retry() }
                }
                Text("First time here? Set your server above (include /api), then Retry.")
                    .font(RDS.ui(12)).foregroundStyle(RDS.muted)
                HStack(spacing: 6) {
                    Button("Retry") { retry() }.buttonStyle(ReaderButtonStyle())
                    Button("Go to sign-in") {
                        state.applyServerChange(oldURLString: serverOnAppear)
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
        .onAppear { serverOnAppear = state.serverURLString }
    }

    private func retry() {
        state.applyServerChange(oldURLString: serverOnAppear)
        serverOnAppear = state.serverURLString
        Task { await state.validateSession() }
    }
}

/// Settings: server URL, sign out, web version. The queue page's
/// bookmarklet block owns save-token create/rotate/revoke, as on
/// the web.
struct ReaderSettingsView: View {
    @EnvironmentObject var state: ReaderState
    @State private var serverOnAppear = ""

    var body: some View {
        Form {
            Section("Server") {
                TextField("Server URL", text: $state.serverURLString)
                    .font(RDS.mono(13))
                    .autocorrectionDisabled()
#if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                #endif
                TextField("Username", text: $state.username)
                    .autocorrectionDisabled()
#if os(iOS)
.textInputAutocapitalization(.never)
                #endif
                Button("Apply server change") {
                    state.applyServerChange(oldURLString: serverOnAppear)
                    serverOnAppear = state.serverURLString
                    Task { await state.validateSession() }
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
        .onAppear { serverOnAppear = state.serverURLString }
    }
}
