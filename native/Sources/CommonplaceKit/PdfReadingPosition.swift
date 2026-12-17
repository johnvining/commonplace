import Foundation

/// One stamped PDF reading position. The stamp is the saving
/// client's clock; the latest stamp wins across devices.
public struct PdfReadingPosition: Codable, Equatable, Sendable {
    public var page: Int
    public var updatedAt: Date

    public init(page: Int, updatedAt: Date) {
        self.page = page
        self.updatedAt = updatedAt
    }

    public var updatedAtMilliseconds: Int64 {
        Int64((updatedAt.timeIntervalSince1970 * 1_000).rounded())
    }

    public init(page: Int, updatedAtMilliseconds: Int64) {
        self.init(
            page: page,
            updatedAt: Date(timeIntervalSince1970: Double(updatedAtMilliseconds) / 1_000))
    }
}

/// Pure resume and local-storage rules for synced PDF positions,
/// mirroring the web reader (`site/pdfReader.ts`).
public enum PdfReadingPositionSync {
    public enum Source: Equatable, Sendable {
        case local
        case server
        case none
    }

    public struct ResumeChoice: Equatable, Sendable {
        public var page: Int
        public var updatedAtMilliseconds: Int64
        public var source: Source
        public var pushLocal: Bool

        public var position: PdfReadingPosition? {
            source == .none
                ? nil
                : PdfReadingPosition(page: page, updatedAtMilliseconds: updatedAtMilliseconds)
        }
    }

    private struct StoredPosition: Codable {
        var page: Int
        var updatedAt: Int64?
    }

    public static func clampPage(_ page: Int, pageCount: Int) -> Int {
        min(max(page, 1), max(pageCount, 1))
    }

    public static func parseStoredPosition(
        _ raw: String?, pageCount: Int
    ) -> PdfReadingPosition? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty else { return nil }
        if let page = Int(raw) {
            guard page >= 1 else { return nil }
            return PdfReadingPosition(
                page: clampPage(page, pageCount: pageCount),
                updatedAtMilliseconds: 0)
        }
        guard let data = raw.data(using: .utf8),
              let stored = try? JSONDecoder().decode(StoredPosition.self, from: data),
              stored.page >= 1 else { return nil }
        return PdfReadingPosition(
            page: clampPage(stored.page, pageCount: pageCount),
            updatedAtMilliseconds: max(stored.updatedAt ?? 0, 0))
    }

    public static func serializePosition(
        page: Int, updatedAtMilliseconds: Int64
    ) -> String {
        let stored = StoredPosition(page: max(page, 1), updatedAt: max(updatedAtMilliseconds, 0))
        guard let data = try? JSONEncoder().encode(stored),
              let raw = String(data: data, encoding: .utf8) else {
            return "{\"page\":\(max(page, 1)),\"updatedAt\":\(max(updatedAtMilliseconds, 0))}"
        }
        return raw
    }

    public static func serializePosition(_ position: PdfReadingPosition) -> String {
        serializePosition(
            page: position.page,
            updatedAtMilliseconds: position.updatedAtMilliseconds)
    }

    public static func chooseResumePosition(
        local: PdfReadingPosition?,
        server: PdfReadingPosition?,
        pageCount: Int
    ) -> ResumeChoice {
        let local = local.map {
            PdfReadingPosition(
                page: clampPage($0.page, pageCount: pageCount), updatedAt: $0.updatedAt)
        }
        let server = server.map {
            PdfReadingPosition(
                page: clampPage($0.page, pageCount: pageCount), updatedAt: $0.updatedAt)
        }
        guard let server else {
            guard let local else {
                return ResumeChoice(
                    page: 1, updatedAtMilliseconds: 0, source: .none, pushLocal: false)
            }
            return ResumeChoice(
                page: local.page,
                updatedAtMilliseconds: local.updatedAtMilliseconds,
                source: .local,
                pushLocal: local.page > 1 || local.updatedAtMilliseconds > 0)
        }
        if let local, local.updatedAtMilliseconds > server.updatedAtMilliseconds {
            return ResumeChoice(
                page: local.page,
                updatedAtMilliseconds: local.updatedAtMilliseconds,
                source: .local,
                pushLocal: true)
        }
        return ResumeChoice(
            page: server.page,
            updatedAtMilliseconds: server.updatedAtMilliseconds,
            source: .server,
            pushLocal: false)
    }
}
