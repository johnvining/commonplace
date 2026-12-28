import SwiftUI

/// The one login/settings server form every Mac app shows
/// (design-system `docs/server-url.md`; commonplace #626),
/// vendored into CommonplaceKit. A base URL plus an optional
/// port override, the derived-port line, inline validation,
/// Test Connection, and Reset to Default. No token field, ever.
/// Only app name/defaults and the sign-in wiring differ between
/// Commonplace, Reader, Timer, and Writing.
///
/// Settings screens edit a draft and Apply it; login screens
/// bind the fields live. Both render this form so the fields,
/// wording, and rules can never drift apart again.

/// The fields + derived line (used inside both the login card
/// and the settings draft form).
public struct ServerFormFields: View {
    @Binding public var base: String
    @Binding public var portOverride: String
    public var defaultPort: Int?

    public init(base: Binding<String>, portOverride: Binding<String>,
                defaultPort: Int? = nil) {
        _base = base
        _portOverride = portOverride
        self.defaultPort = defaultPort
    }

    public var config: ServerURLConfig {
        ServerURLConfig(base: base, portOverride: portOverride,
                        defaultPort: defaultPort)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Server URL")
                    .font(DS.ui(DS.Text.xs, .semibold))
                    .tracking(DS.Text.xs * 0.04)
                    .foregroundStyle(DS.Color.muted)
                TextField(ServerURLConfig.placeholder, text: $base)
                    .textContentType(.URL)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    #endif
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(defaultPort.map { "Port override (default \($0))" }
                        ?? "Port override (optional)")
                    .font(DS.ui(DS.Text.xs, .semibold))
                    .tracking(DS.Text.xs * 0.04)
                    .foregroundStyle(DS.Color.muted)
                TextField("Port", text: $portOverride)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .keyboardType(.numberPad)
                    .textInputAutocapitalization(.never)
                    #endif
            }
            switch config.resolve() {
            case .success(let resolved):
                Text("Port \(resolved.effectivePort) · \(resolved.apiURL.absoluteString)")
                    .font(DS.mono(DS.Text.sm))
                    .foregroundStyle(DS.Color.muted)
            case .failure(let problem) where config.isConfigured:
                Text(problem.message)
                    .font(DS.ui(DS.Text.sm))
                    .foregroundStyle(DS.Color.danger)
            case .failure:
                EmptyView()
            }
        }
    }
}

/// The sign-in card the four Mac apps share (#626): title,
/// optional intro, server fields, password, error, Test
/// connection/Reset, Sign In. Only the app name, defaults, and
/// sign-in wiring differ.
public struct SharedLoginCard: View {
    public var appName: String
    public var intro: String?
    @Binding public var base: String
    @Binding public var portOverride: String
    public var defaultPort: Int?
    public var hasServer: Bool
    public var busy: Bool
    public var error: String?
    public var test: (URL) async -> ConnectionTestOutcome
    public var onReset: () -> Void
    /// Sign in with the entered password.
    public var onSignIn: (String) -> Void
    public var onCancel: (() -> Void)?

    @State private var password = ""
    @FocusState private var passwordFocused: Bool

    public init(appName: String, intro: String? = nil,
                base: Binding<String>, portOverride: Binding<String>,
                defaultPort: Int? = nil, hasServer: Bool, busy: Bool,
                error: String?,
                test: @escaping (URL) async -> ConnectionTestOutcome,
                onReset: @escaping () -> Void,
                onSignIn: @escaping (String) -> Void,
                onCancel: (() -> Void)? = nil) {
        self.appName = appName
        self.intro = intro
        _base = base
        _portOverride = portOverride
        self.defaultPort = defaultPort
        self.hasServer = hasServer
        self.busy = busy
        self.error = error
        self.test = test
        self.onReset = onReset
        self.onSignIn = onSignIn
        self.onCancel = onCancel
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(appName)
                .font(DS.ui(DS.Text.xxl, .semibold))
                .foregroundStyle(DS.Color.ink)
            if let intro {
                Text(intro)
                    .font(DS.ui(DS.Text.md))
                    .foregroundStyle(DS.Color.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ServerFormFields(base: $base, portOverride: $portOverride,
                             defaultPort: defaultPort)
            VStack(alignment: .leading, spacing: 4) {
                Text("Password")
                    .font(DS.ui(DS.Text.xs, .semibold))
                    .tracking(DS.Text.xs * 0.04)
                    .foregroundStyle(DS.Color.muted)
                SecureField("Password", text: $password)
                    .textContentType(.password)
                    .focused($passwordFocused)
                    .onSubmit { if canSignIn { onSignIn(password) } }
            }
            if !hasServer {
                Text("First time here? Set your server above, then sign in.")
                    .font(DS.ui(DS.Text.sm))
                    .foregroundStyle(DS.Color.muted)
            }
            if let error {
                Text(error)
                    .font(DS.ui(DS.Text.sm))
                    .foregroundStyle(DS.Color.danger)
            }
            ServerFormActions(
                config: ServerURLConfig(base: base, portOverride: portOverride,
                                        defaultPort: defaultPort),
                onReset: onReset, test: test)
            HStack(spacing: 6) {
                if let onCancel {
                    Button("Cancel") { onCancel() }
                }
                Spacer()
                Button(busy ? "Signing in…" : "Sign In") { onSignIn(password) }
                    .disabled(!canSignIn)
                    .keyboardShortcut(.return, modifiers: .command)
            }
        }
        .padding(24)
        .frame(maxWidth: 420, alignment: .leading)
        .background(DS.Color.surface,
                    in: RoundedRectangle(cornerRadius: DS.Radius.panel))
        .overlay(RoundedRectangle(cornerRadius: DS.Radius.panel)
            .strokeBorder(DS.Color.hairline, lineWidth: 1))
        .onAppear { if hasServer { passwordFocused = true } }
    }

    private var canSignIn: Bool { !busy && !password.isEmpty && hasServer }
}

/// The action row under the fields: Apply (settings drafts
/// only), Test connection against the draft, Reset. Reset asks
/// first (the vendored dialog) because it clears both fields.

public struct ServerFormActions: View {
    public var config: ServerURLConfig
    /// Apply (settings draft forms); nil on a live-bound login.
    public var onApply: (() -> Void)?
    public var onReset: () -> Void
    /// Reachability probe: any HTTP answer proves reachability.
    public var test: (URL) async -> ConnectionTestOutcome

    @State private var testResult: String?
    @State private var testing = false
    @State private var confirmingReset = false

    public init(config: ServerURLConfig,
                onApply: (() -> Void)? = nil,
                onReset: @escaping () -> Void,
                test: @escaping (URL) async -> ConnectionTestOutcome) {
        self.config = config
        self.onApply = onApply
        self.onReset = onReset
        self.test = test
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                if let onApply {
                    Button("Apply") { onApply() }
                        .disabled(config.resolved == nil)
                }
                Button(testing ? "Testing…" : "Test connection") {
                    guard let resolved = config.resolved else { return }
                    testing = true
                    testResult = nil
                    Task {
                        let outcome = await test(resolved.apiURL)
                        testResult = outcome.message
                        testing = false
                    }
                }
                .disabled(testing || config.resolved == nil)
                Button("Reset") { confirmingReset = true }
                Spacer()
            }
            if let testResult {
                Text(testResult)
                    .font(DS.ui(DS.Text.sm))
                    .foregroundStyle(DS.Color.muted)
            }
        }
        .confirmationDialog("Reset server settings to the default?",
                            isPresented: $confirmingReset) {
            Button("Reset", role: .destructive) {
                baseDraftReset()
            }
        }
    }

    private func baseDraftReset() {
        onReset()
    }
}
