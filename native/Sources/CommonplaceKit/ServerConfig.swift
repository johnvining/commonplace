import Foundation

/// The one rule every app's server field follows: a stored
/// string counts as a server only when it is a complete
/// http(s) URL with a host. A fresh install stores nothing, so
/// it has no server until the user enters one — no placeholder
/// or localhost address is ever substituted silently. A URL a
/// user deliberately stored (including a local dev server) is
/// kept verbatim.
///
/// The entered form is the bare server base, like every
/// sibling app (`scheme://host[:port]`): this API lives under
/// `/api`, so a base with no path gains it here, once. Values
/// already stored with `/api` (or any deliberate path) pass
/// through unchanged, so existing installs keep working.
public func validServerURL(from raw: String) -> URL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
          let url = URL(string: trimmed),
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          let host = url.host, !host.isEmpty
    else { return nil }
    let path = url.path
    guard path.isEmpty || path == "/" || path == "/api" else { return url }
    var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    components?.path = "/api"
    return components?.url ?? url
}

public func hasValidServerURL(_ raw: String) -> Bool {
    validServerURL(from: raw) != nil
}

// MARK: - Standard server URL configuration

/// The standard server form every app's settings show (design-system
/// `docs/server-url.md`): a server base URL plus an optional port
/// override. Port precedence is override field > port in the base
/// URL > the app's default port > the scheme default. An empty base
/// is **unconfigured**, not invalid: the app prompts for setup and
/// makes no request. There is no default host anywhere — the only
/// literal allowed is the placeholder example.
public struct ServerURLConfig: Equatable, Sendable {
    public var base: String
    public var portOverride: String
    /// The app's documented default port, or nil to use the
    /// scheme default (443/80). Commonplace's public entry is the
    /// root port, so it passes nil.
    public var defaultPort: Int?
    /// API path appended to a bare base (Commonplace: `/api`).
    public var apiPath: String

    public init(base: String = "", portOverride: String = "",
                defaultPort: Int? = nil, apiPath: String = "/api") {
        self.base = base
        self.portOverride = portOverride
        self.defaultPort = defaultPort
        self.apiPath = apiPath
    }

    /// Placeholder shown in an empty field — never a real host.
    public static let placeholder = "https://example.invalid"

    public enum Problem: Error, Equatable, Sendable {
        case unconfigured
        case malformed
        case missingScheme
        case missingHost
        case invalidPortOverride

        public var message: String {
            switch self {
            case .unconfigured: return "No server set yet."
            case .malformed: return "That URL isn't valid."
            case .missingScheme: return "Start with https:// or http://."
            case .missingHost: return "Enter the server host."
            case .invalidPortOverride: return "Port must be a number from 1 to 65535."
            }
        }
    }

    /// The composed result when the form is valid.
    public struct Resolved: Equatable, Sendable {
        /// API base URL (base + resolved port + API path).
        public var apiURL: URL
        /// Web origin (base + resolved port, no API path).
        public var webOrigin: URL
        /// The port that will actually be used.
        public var effectivePort: Int
    }

    public var isConfigured: Bool {
        !base.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Parsed override port, or nil when the field is blank.
    /// A non-blank field that is not a valid port yields nil here
    /// and `.invalidPortOverride` from `resolve()`.
    public var parsedPortOverride: Int? {
        let raw = portOverride.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty, let value = Int(raw), (1...65535).contains(value),
              raw.allSatisfy(\.isNumber) else { return nil }
        return value
    }

    private var trimmedBase: String {
        var value = base.trimmingCharacters(in: .whitespacesAndNewlines)
        while value.hasSuffix("/") { value = String(value.dropLast()) }
        return value
    }

    /// Validate and compose. Returns the first problem instead of
    /// a URL so the form can show it inline and keep the last
    /// working configuration untouched.
    public func resolve() -> Result<Resolved, Problem> {
        let trimmed = trimmedBase
        guard !trimmed.isEmpty else { return .failure(.unconfigured) }
        let overrideText = portOverride.trimmingCharacters(in: .whitespacesAndNewlines)
        if !overrideText.isEmpty, parsedPortOverride == nil {
            return .failure(.invalidPortOverride)
        }
        guard var components = URLComponents(string: trimmed) else {
            return .failure(.malformed)
        }
        guard let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            return .failure(.missingScheme)
        }
        guard let host = components.host, !host.isEmpty else {
            return .failure(.missingHost)
        }
        guard components.query == nil, components.fragment == nil,
              components.user == nil, components.password == nil else {
            return .failure(.malformed)
        }
        if let port = components.port, !(1...65535).contains(port) {
            return .failure(.malformed)
        }
        let schemeDefault = scheme == "https" ? 443 : 80
        let effective = parsedPortOverride ?? components.port
            ?? defaultPort ?? schemeDefault
        // An explicit scheme-default port stays out of the URL so
        // composed URLs match what users already have stored.
        components.port = effective == schemeDefault ? nil : effective
        let deliberatePath = components.path
        components.path = ""
        guard let origin = components.url else { return .failure(.malformed) }
        let api: URL
        if deliberatePath.isEmpty || deliberatePath == "/" || deliberatePath == apiPath {
            api = origin.appendingPathComponent(
                apiPath.hasPrefix("/") ? String(apiPath.dropFirst()) : apiPath)
        } else {
            components.path = deliberatePath
            guard let kept = components.url else { return .failure(.malformed) }
            api = kept
        }
        return .success(Resolved(apiURL: api, webOrigin: origin,
                                 effectivePort: effective))
    }

    public var resolved: Resolved? {
        if case .success(let value) = resolve() { return value }
        return nil
    }

    /// The port that will be used, for the derived-port display.
    /// Nil while the form doesn't resolve.
    public var effectivePort: Int? { resolved?.effectivePort }
}

/// Outcome of a Test Connection probe: any HTTP answer (even 401)
/// proves the server is reachable at the attempted host/port.
public enum ConnectionTestOutcome: Equatable, Sendable {
    case reachable(status: Int)
    case unreachable(attempted: String)

    public var message: String {
        switch self {
        case .reachable: return "Connected."
        case .unreachable(let attempted):
            return "Couldn't reach \(attempted)."
        }
    }
}
