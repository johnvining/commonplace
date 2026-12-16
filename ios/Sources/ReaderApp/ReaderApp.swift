import CommonplaceKit
import SwiftUI

/// Read Later: the separate reading app for Commonplace saved
/// articles (web /articles + /article/:id) and PDFs (web
/// /pdf/:id) — its own app on both platforms, apart from the
/// Commonplace app. Opens on the queue; both readers are
/// distraction-free, with highlight-on-select into Notes.
@main
struct ReaderApp: App {
    @StateObject private var state = ReaderState()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        #if os(macOS)
        WindowGroup { root }
            .commands {
                CommandGroup(replacing: .newItem) {
                    Button("Save URL to Read Later…") { state.saveURLRequest += 1 }
                        .keyboardShortcut("d", modifiers: [.command, .shift])
                    Button("Add PDF…") { state.pdfImportRequest += 1 }
                        .keyboardShortcut("o", modifiers: .command)
                }
            }
        Settings {
            ReaderSettingsView()
                .environmentObject(state)
                .frame(minWidth: 460, minHeight: 420)
        }
        #else
        WindowGroup { root }
        #endif
    }

    private var root: some View {
            ZStack {
                Group {
                    if state.authChecking && !state.isSignedIn {
                        // No login flash for a signed-in user (web AuthGate).
                        RDS.background
                    } else if state.unreachable && !state.isSignedIn {
                        ReaderUnreachableView()
                    } else if state.isSignedIn {
                        #if os(macOS)
                        ReaderMacRootView()
                        #else
                        ReaderRootView()
                        #endif
                    } else {
                        ReaderLoginView()
                    }
                }
                ReaderToastHost()
            }
            .environmentObject(state)
            .task {
                await state.validateSession()
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active && state.isSignedIn {
                    state.publishShareSnapshot()
                }
            }
            .onOpenURL { url in
                if url.isFileURL, url.pathExtension.lowercased() == "pdf" {
                    state.droppedPDFURLs = [url]
                    return
                }
                guard url.scheme == "commonplacereader" else { return }
                if url.host == "save",
                   let target = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                       .queryItems?.first(where: { $0.name == "url" })?.value, !target.isEmpty {
                    // commonplacereader://save?url=<page>: the
                    // web queue's ?save=, prefilled in the save
                    // sheet exactly once (refreshes never resave).
                    state.pendingSaveURL = target
                    return
                }
                if let pdf = ReaderPdfOpenRequest(url: url) {
                    state.pendingPdf = pdf
                    return
                }
                // Widget rows: commonplacereader://article/<id>
                guard url.host == "article",
                      let id = url.pathComponents.dropFirst().first, !id.isEmpty
                else { return }
                state.pendingArticleId = id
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
                    .font(RDS.reading(28, weight: .semibold))
                    .foregroundStyle(RDS.ink)
                field("Server URL") {
                    TextField("Server URL", text: $state.serverURLString)
                        .font(RDS.mono(13))
                        .autocorrectionDisabled()
                        .readerNoAutocapitalization()
                        .readerURLKeyboard()
                }
                field("Username") {
                    TextField("Username", text: $state.username)
                        .autocorrectionDisabled()
                        .readerNoAutocapitalization()
                }
                field("Password") {
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .focused($passwordFocused)
                        .onSubmit { signIn() }
                }
                if let error {
                    Text(error).font(RDS.ui(12)).foregroundStyle(RDS.danger)
                }
                HStack {
                    Button(busy ? "Signing in…" : "Sign In") { signIn() }
                        .buttonStyle(ReaderButtonStyle())
                        .disabled(busy || password.isEmpty)
                    Spacer()
                }
            }
            .padding(24)
            .frame(maxWidth: 460, alignment: .leading)
            .background(RDS.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RDS.hairline, lineWidth: 1))
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(RDS.background)
        .onAppear { passwordFocused = true }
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

/// Cold-launch unreachable gate, with the server URL editable
/// (a fresh install defaults to localhost).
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
                        .readerNoAutocapitalization()
                        .readerURLKeyboard()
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
            .frame(maxWidth: 460, alignment: .leading)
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
                    .readerNoAutocapitalization()
                    .readerURLKeyboard()
                TextField("Username", text: $state.username)
                    .autocorrectionDisabled()
                    .readerNoAutocapitalization()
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
                     ? "A save token is stored for the share extension. Saving from the share sheet uses it first. Manage the token in the queue's bookmarklet section."
                     : "The share sheet signs in with this app's session. Browser bookmarklet tokens are managed in the queue's bookmarklet section.")
                    .font(RDS.ui(12))
                    .foregroundStyle(RDS.muted)
            }
        }
        .navigationTitle("Settings")
        .readerInlineTitle()
        .onAppear { serverOnAppear = state.serverURLString }
    }
}
