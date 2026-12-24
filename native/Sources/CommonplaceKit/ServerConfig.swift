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
