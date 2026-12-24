import Foundation

// Pure data-layer rules for U14 (no wire change): cancellation
// classification, upload MIME sniffing, filename-keyed image
// cache keys, the 5-minute stale-while-revalidate TTL, the pin
// queue overlay, the entity cache the app's EntityStore wraps,
// and the in-flight task cache behind nick lookups. Kept in the
// Kit so XCTest covers them without a view host; the observable
// stores themselves live in the app target (Stores.swift).

// MARK: - Cancellation is silent

/// True when `error` is a task cancellation in any of its forms:
/// `CancellationError`, `URLError.cancelled`, or an `NSError` in
/// `NSURLErrorDomain` with code `NSURLErrorCancelled`. Web parity
/// (site/Database.ts interceptor): aborted requests never toast;
/// native cancellation must never surface as "unreachable".
public func isCancellation(_ error: Error) -> Bool {
    if error is CancellationError { return true }
    if let urlError = error as? URLError, urlError.code == .cancelled { return true }
    let ns = error as NSError
    return ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled
}

// MARK: - Upload MIME from the data

/// Image format sniffed from magic bytes (the upload trio the
/// Notes app produces: JPEG/PNG/GIF, plus WebP). Nil when the
/// bytes match none of them — callers then fall back to the
/// filename extension, then to JPEG.
public func sniffedImageMIME(for data: Data) -> String? {
    let head = [UInt8](data.prefix(12))
    if head.count >= 3, head[0] == 0xFF, head[1] == 0xD8, head[2] == 0xFF {
        return "image/jpeg"
    }
    if head.count >= 8, Array(head[0..<8]) == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        return "image/png"
    }
    if head.count >= 4, Array(head[0..<4]) == [0x47, 0x49, 0x46, 0x38] { // "GIF8"
        return "image/gif"
    }
    if head.count >= 12,
       Array(head[0..<4]) == [0x52, 0x49, 0x46, 0x46], // "RIFF"
       Array(head[8..<12]) == [0x57, 0x45, 0x42, 0x50] { // "WEBP"
        return "image/webp"
    }
    return nil
}

/// PDF test for picked/dropped files (web WorkPdfsAdd): the
/// "%PDF-" magic in the bytes, or a `.pdf` name when bytes
/// are not at hand. Anything else is rejected before upload.
public func isPdfFile(data: Data?, filename: String) -> Bool {
    if let data {
        let head = [UInt8](data.prefix(5))
        if head == [0x25, 0x50, 0x44, 0x46, 0x2D] { return true } // %PDF-
    }
    return filename.lowercased().hasSuffix(".pdf")
}

/// The Content-Type + filename an image upload should carry:
/// MIME comes from the bytes, never assumed to be JPEG, and the
/// filename extension is aligned to the sniffed type so the
/// stored name and later image cache key agree with the content.
public func uploadImageParts(data: Data, filename: String) -> (mime: String, filename: String) {
    let mime = sniffedImageMIME(for: data) ?? mimeForExtension(filename) ?? "image/jpeg"
    let ext: String
    switch mime {
    case "image/png": ext = "png"
    case "image/gif": ext = "gif"
    case "image/webp": ext = "webp"
    default: ext = "jpg"
    }
    let base = (filename as NSString).deletingPathExtension
    let name = base.isEmpty ? "photo" : ((base as NSString).lastPathComponent)
    return (mime, "\(name).\(ext)")
}

private func mimeForExtension(_ filename: String) -> String? {
    switch (filename as NSString).pathExtension.lowercased() {
    case "jpg", "jpeg": return "image/jpeg"
    case "png": return "image/png"
    case "gif": return "image/gif"
    case "webp": return "image/webp"
    default: return nil
    }
}

// MARK: - Filename-keyed image cache

/// Cache key for one note image: the server filename when the
/// payload carries it (`Note.images`), so deleting image 1 of 3
/// never re-keys the survivors onto the wrong thumbnails. Falls
/// back to note+index only for payloads without filenames.
public func noteImageCacheKey(filename: String?, noteId: String, index: Int) -> String {
    if let filename, !filename.isEmpty { return "img:\(filename)" }
    return "img:\(noteId)-\(index)"
}

// MARK: - Stale-while-revalidate TTL (stats / recents)

/// Sidebar stats + recents are fresh for five minutes (plan
/// §2.6): inside the window the cached value paints and no
/// request runs; past it the cached value still paints while a
/// revalidation runs behind it.
public let sidebarCacheTTL: TimeInterval = 300

public func sidebarCacheIsStale(fetchedAt: Date?, now: Date = Date(),
                                ttl: TimeInterval = sidebarCacheTTL) -> Bool {
    guard let fetchedAt else { return true }
    return now.timeIntervalSince(fetchedAt) >= ttl
}

// MARK: - Paged totals

/// A paged GET result plus the server's `X-Total-Count` when it
/// sent one (web notePageTotal). Views show true totals from
/// this instead of page-size heuristics.
public struct Paged<T: Sendable>: Sendable {
    public var value: T
    public var total: Int?

    public init(value: T, total: Int?) {
        self.value = value
        self.total = total
    }
}

// MARK: - Pin queue overlay

/// The visible pin list: the server-confirmed list with the
/// local pending queue replayed on top (web pinned-items store).
/// A queued pin unshifts a `pending` copy; a queued unpin
/// removes. Pure so both the app's PinStore and tests share it.
public func applyPinOps(confirmed: [PinItem], queue: [PinSyncOp]) -> [PinItem] {
    var items = confirmed
    for op in queue {
        items.removeAll { $0.type == op.type && $0.id == op.id }
        if op.op == "pin" {
            items.insert(PinItem(type: op.type, id: op.id, label: op.label, href: op.href,
                                 pinnedAt: op.at, pending: true), at: 0)
        }
    }
    return items
}

// MARK: - Entity cache (the store's value core)

/// Notes by id, the value core of the app's EntityStore: lists
/// upsert what they fetch and render the freshest copy per id,
/// so an edit saved in a detail (or another window) shows in
/// every list without a refetch. Incoming copies replace cached
/// ones wholesale — payloads are complete records, and a field
/// cleared server-side must clear here too.
public struct EntityCache: Sendable {
    public private(set) var notesById: [String: Note] = [:]

    public init() {}

    public mutating func upsert(_ notes: [Note]) {
        for note in notes {
            if let id = note._id, !id.isEmpty { notesById[id] = note }
        }
    }

    public mutating func upsert(_ note: Note) { upsert([note]) }

    public mutating func remove(noteId: String) { notesById[noteId] = nil }

    public mutating func removeAll() { notesById = [:] }

    public func note(id: String) -> Note? { notesById[id] }

    /// The list to render: each fetched note swapped for its
    /// cached (possibly fresher) copy, order untouched, notes
    /// without ids passed through.
    public func freshened(_ notes: [Note]) -> [Note] {
        notes.map { note in
            guard let id = note._id, let cached = notesById[id] else { return note }
            return cached
        }
    }

    public func freshened(_ note: Note) -> Note {
        guard let id = note._id, let cached = notesById[id] else { return note }
        return cached
    }
}

// MARK: - In-flight task cache (nick lookups)

/// One in-flight fetch per key: concurrent callers share the
/// same task instead of minting parallel requests (entity pages
/// ask for the same nick from header + rows at once). A finished
/// task is evicted immediately — successes are memoized by the
/// caller, failures must stay retryable, never cached.
public actor InFlightCache<Value: Sendable> {
    private var tasks: [String: (token: UUID, task: Task<Value?, Never>)] = [:]

    public init() {}

    public func value(for key: String,
                      fetch: @escaping @Sendable () async -> Value?) async -> Value? {
        if let existing = tasks[key] { return await existing.task.value }
        let token = UUID()
        let task = Task { await fetch() }
        tasks[key] = (token, task)
        let result = await task.value
        if tasks[key]?.token == token { tasks[key] = nil }
        return result
    }

    public func removeAll() { tasks = [:] }
}
