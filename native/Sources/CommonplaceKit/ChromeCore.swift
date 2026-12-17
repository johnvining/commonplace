import Foundation

// Pure web-parity rules for chrome/auth (U11) and the Flip/File/
// Import/Maintenance/Pins surfaces (U13). The web sources are
// site/Login.tsx `loginErrorMessage`, site/App.tsx `validateAuth`,
// site/ThemeToggle.tsx, site/FlipList.tsx `move`, site/Load.tsx
// `parseUrlLine`, and site/Maintenance.tsx `lastRunLabel` + the
// job-output header. Kept in the Kit so XCTest covers them without
// a view host.

/// Web `loginErrorMessage` (site/Login.tsx:12), branch for branch.
/// `status` is nil when no response arrived at all.
public func loginErrorMessage(status: Int?, serverMessage: String?) -> String {
    guard let status else {
        return "Can't reach the server — check your connection and try again"
    }
    if status >= 500 { return "Server unavailable — try again shortly (\(status))" }
    if status == 429 { return "Too many tries — wait a minute and try again" }
    if status == 400 || status == 401 || status == 403 {
        if serverMessage == "Incorrect password" || status != 400 {
            return "Incorrect password"
        }
        return serverMessage ?? "Could not sign in"
    }
    return serverMessage ?? "Could not sign in (\(status))"
}

/// The same map over the Kit's typed errors (login surface).
public func loginErrorMessage(for error: APIError) -> String {
    switch error {
    case .transport, .decoding:
        return loginErrorMessage(status: nil, serverMessage: nil)
    case .unauthorized(let m):
        return loginErrorMessage(status: 401, serverMessage: m)
    case .forbidden(let m):
        return loginErrorMessage(status: 403, serverMessage: m)
    case .notFound(let m):
        return loginErrorMessage(status: 404, serverMessage: m)
    case .clientError(let s, let m), .serverError(let s, let m):
        return loginErrorMessage(status: s, serverMessage: m)
    }
}

/// Where a failed session check lands (site/App.tsx validateAuth):
/// only a real 401 signs out; anything else — transport, decoding,
/// or a cold 5xx — is "unreachable", never the login form.
public enum AuthCheckOutcome: Equatable, Sendable {
    case signedOut
    case unreachable
}

public func authCheckOutcome(for error: APIError) -> AuthCheckOutcome {
    if case .unauthorized = error { return .signedOut }
    return .unreachable
}

/// Theme cycle labels/icons (site/ThemeToggle.tsx LABELS + icons).
/// Native modes are system/day/night for web auto/light/dark.
public func themeLabel(mode: String) -> String {
    switch mode {
    case "day": return "Theme: day"
    case "night": return "Theme: night"
    default: return "Theme: follow system"
    }
}

/// SF Symbol stand-in for the web's drawn sun / moon / half icons.
public func themeSymbol(mode: String) -> String {
    switch mode {
    case "day": return "sun.max"
    case "night": return "moon"
    default: return "circle.lefthalf.filled"
    }
}

/// Web Flip stepping (FlipList `move`): clamp into 0...deckCount,
/// where deckCount itself is the "Done." position past the end.
public func flipClampedIndex(_ index: Int, step: Int, deckCount: Int) -> Int {
    min(deckCount, max(0, index + step))
}

/// Web Load `parseUrlLine`: bare hosts get `https://` prepended;
/// an existing http(s) scheme (any case) is kept verbatim.
public func importURLLine(_ line: String) -> String? {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }
    let lower = trimmed.lowercased()
    if lower.hasPrefix("http://") || lower.hasPrefix("https://") { return trimmed }
    return "https://" + trimmed
}

/// Web Maintenance `lastRunLabel`: status wins, `ok` decides when
/// status is absent. Dates are pre-formatted by the caller.
public func maintenanceLastRunLabel(status: String?, ok: Bool?,
                                    startedAt: String?, finishedAt: String?) -> String {
    func at(_ when: String?) -> String { when.map { " " + $0 } ?? "" }
    switch status ?? (ok == true ? "done" : "failed") {
    case "running": return "Running since" + at(startedAt)
    case "interrupted": return "Interrupted" + at(startedAt) + " (the server stopped mid-run)"
    case "done": return "Ran" + at(finishedAt)
    default: return "Failed" + at(finishedAt)
    }
}

/// Web Maintenance job-output header line ("Dry run (running…)" …).
public func maintenanceOutputHeader(dryRun: Bool?, status: String?) -> String {
    let base = dryRun == true ? "Dry run" : "Run"
    switch status {
    case "running": return base + " (running…)"
    case "failed": return base + " (failed)"
    case "interrupted": return base + " (interrupted: the server stopped before it finished)"
    default: return base + " (finished)"
    }
}

/// Web axios-interceptor rule (site/Database.ts): which failures
/// surface as an error toast. 401 is the auth flow's, cancellation
/// is silent (native cancellation never reaches an APIError).
public func toastMessage(for error: APIError) -> String? {
    switch error {
    case .unauthorized:
        return nil
    case .forbidden(let m), .notFound(let m):
        return m ?? "Request failed"
    case .clientError(let s, let m), .serverError(let s, let m):
        return m ?? "Request failed (\(s))"
    case .transport(let m):
        return m
    case .decoding(let m):
        return m
    }
}
