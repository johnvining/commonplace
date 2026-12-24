import Foundation
#if canImport(Security)
import Security
#endif

/// The login session's durable store: the Keychain, this device
/// only — never a copy in UserDefaults or an App Group snapshot.
/// The httpOnly `jwt` cookie still rides requests via the shared
/// cookie storage; its value is captured here after login so the
/// app can reinstall it if the cookie store loses it, and widget /
/// share extensions read it through the shared Keychain access
/// group instead of a plaintext snapshot copy.
public final class SessionKeychain: @unchecked Sendable {
    private let service: String
    private let account: String
    private let accessGroup: String?

    /// `accessGroup` is the Keychain access group shared with the
    /// app's extensions (iOS; requires the matching entitlement).
    /// Pass nil where no group entitlement exists (Mac), which
    /// uses the app's own default group.
    public init(service: String, account: String = "session-jwt",
                accessGroup: String? = nil) {
        self.service = service
        self.account = account
        self.accessGroup = accessGroup
    }

    #if canImport(Security)
    private var baseQuery: [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
        if let accessGroup {
            query[kSecAttrAccessGroup as String] = accessGroup
        }
        return query
    }

    public func load() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let value = String(data: data, encoding: .utf8), !value.isEmpty
        else { return nil }
        return value
    }

    public func save(_ value: String?) {
        SecItemDelete(baseQuery as CFDictionary)
        guard let value, !value.isEmpty else { return }
        var attrs = baseQuery
        attrs[kSecValueData as String] = Data(value.utf8)
        attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(attrs as CFDictionary, nil)
    }
    #else
    public func load() -> String? { nil }
    public func save(_ value: String?) {}
    #endif

    public func delete() { save(nil) }
}

/// Scoped article-save token storage shares the Keychain (it used
/// to ride in the App Group snapshot in plaintext).
public extension SessionKeychain {
    static func saveToken(service: String, accessGroup: String? = nil) -> SessionKeychain {
        SessionKeychain(service: service, account: "article-save-token",
                        accessGroup: accessGroup)
    }
}
