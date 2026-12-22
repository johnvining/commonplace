import Foundation

// MARK: - Silent auto-refresh decisions (SILENT-REFRESH.md)
//
// The pure half of the silent-refresh contract, shared by every
// native surface that polls: when a cycle may run, whether its
// result may publish, how selection survives a publish, and when
// a publish must defer instead. Surfaces own their fetch and
// their state; these functions only decide, so cadence,
// publish-only-on-change, and focus/selection remapping are
// testable without a server or a view.

/// Poll cadence while a surface is active (contract range 30-60s).
public let silentRefreshInterval: TimeInterval = 45

/// Why a poll cycle must not run right now, if it must not.
public enum SilentRefreshBlock: Equatable, Sendable {
    case inactiveSurface
    case editingInProgress
    case confirmationOpen
    case pickerOpen
    case textSelectionActive
    case tooSoon
}

/// Inputs a surface reports each cycle. Everything defaults to
/// "may run", so a surface opts into each protection it needs.
public struct SilentRefreshContext: Equatable, Sendable {
    public var surfaceIsActive: Bool
    public var isEditing: Bool
    public var isConfirming: Bool
    public var isPicking: Bool
    public var hasTextSelection: Bool
    public var lastRunAt: Date?

    public init(surfaceIsActive: Bool = true, isEditing: Bool = false,
                isConfirming: Bool = false, isPicking: Bool = false,
                hasTextSelection: Bool = false, lastRunAt: Date? = nil) {
        self.surfaceIsActive = surfaceIsActive
        self.isEditing = isEditing
        self.isConfirming = isConfirming
        self.isPicking = isPicking
        self.hasTextSelection = hasTextSelection
        self.lastRunAt = lastRunAt
    }
}

/// Nil = the cycle may run. Protections win in contract order:
/// an inactive surface, user work in progress, then cadence.
public func silentRefreshBlock(
    context: SilentRefreshContext, now: Date = Date(),
    interval: TimeInterval = silentRefreshInterval
) -> SilentRefreshBlock? {
    if !context.surfaceIsActive { return .inactiveSurface }
    if context.isEditing { return .editingInProgress }
    if context.isConfirming { return .confirmationOpen }
    if context.isPicking { return .pickerOpen }
    if context.hasTextSelection { return .textSelectionActive }
    if let lastRunAt = context.lastRunAt,
       now.timeIntervalSince(lastRunAt) < interval {
        return .tooSoon
    }
    return nil
}

/// Publish only on change: identical data must not re-render.
public func silentShouldPublish<T: Equatable>(old: T, new: T) -> Bool {
    old != new
}

/// Canonical-JSON content signature for payloads that are
/// Codable but not Equatable: two fetches of the same content
/// produce the same bytes, so `silentShouldPublish` works on
/// signatures exactly as on Equatable values.
public func silentContentSignature<T: Encodable>(_ value: T) -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return (try? encoder.encode(value)) ?? Data()
}

/// The reader-page merge (web Article.tsx silent poll, #530
/// there): highlights/metadata made on another client publish
/// only on change. Position/progress are excluded from the
/// comparison (own scrolling writes them) and the local ones
/// are kept in the published value; `updatedAt` is excluded
/// too, because those same position writes may bump it. A
/// changed body is deferred whole while the reader is
/// scrolled — re-rendering then would shift the reading
/// place; at the top it lands. Returns nil for no publish.
public func articleSilentMerge(
    current: Article, fresh: Article, scrolled: Bool
) -> Article? {
    guard fresh._id == current._id else { return nil }
    func stripped(_ article: Article) -> Article {
        var copy = article
        copy.position = nil
        copy.progress = nil
        copy.updatedAt = nil
        return copy
    }
    if stripped(current) == stripped(fresh) { return nil }
    if fresh.markdown != current.markdown, scrolled { return nil }
    var merged = fresh
    merged.position = current.position
    merged.progress = current.progress
    return merged
}

/// True when publishing `newIds` would remove the row the user is
/// focused on: the cycle defers (data stays stale one cycle)
/// rather than moving focus out from under the keyboard.
public func silentWouldRemoveFocused(focusedId: String?, newIds: [String]) -> Bool {
    guard let focusedId else { return false }
    return !newIds.contains(focusedId)
}

/// Selection after a publish, remapped by id: the same id when
/// it survives; otherwise the nearest surviving neighbor by old
/// position (next first, then previous), or nil when nothing
/// from the old list survives. The caller applies this id only;
/// it never scrolls or refocuses on its own.
public func silentRemappedSelection(
    selectedId: String?, oldIds: [String], newIds: [String]
) -> String? {
    guard let selectedId else { return nil }
    if newIds.contains(selectedId) { return selectedId }
    guard let oldIndex = oldIds.firstIndex(of: selectedId) else { return nil }
    let newSet = Set(newIds)
    for candidate in oldIds[(oldIndex + 1)...] where newSet.contains(candidate) {
        return candidate
    }
    for candidate in oldIds[..<oldIndex].reversed() where newSet.contains(candidate) {
        return candidate
    }
    return nil
}
