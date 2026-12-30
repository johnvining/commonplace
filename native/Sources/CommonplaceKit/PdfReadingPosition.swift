import Foundation

/// One stamped PDF reading position. The stamp is the saving
/// client's clock; the latest stamp wins across devices.
public struct PdfReadingPosition: Codable, Equatable, Sendable {
    public var page: Int
    public var updatedAt: Date
    /// Within-page spot (0 at page top), local only (#647):
    /// the server keeps the page; this device keeps the exact
    /// spot inside it.
    public var fraction: Double?

    public init(page: Int, updatedAt: Date, fraction: Double? = nil) {
        self.page = page
        self.updatedAt = updatedAt
        self.fraction = fraction.map { min(1, max(0, $0)) }
    }

    public var updatedAtMilliseconds: Int64 {
        Int64((updatedAt.timeIntervalSince1970 * 1_000).rounded())
    }

    public init(page: Int, updatedAtMilliseconds: Int64, fraction: Double? = nil) {
        self.init(
            page: page,
            updatedAt: Date(timeIntervalSince1970: Double(updatedAtMilliseconds) / 1_000),
            fraction: fraction)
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
        /// Exact within-page spot to restore, when this device
        /// still holds it (#647).
        public var fraction: Double? = nil

        public var position: PdfReadingPosition? {
            source == .none
                ? nil
                : PdfReadingPosition(page: page,
                                     updatedAtMilliseconds: updatedAtMilliseconds,
                                     fraction: fraction)
        }
    }

    private struct StoredPosition: Codable {
        var page: Int
        var updatedAt: Int64?
        var fraction: Double?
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
            updatedAtMilliseconds: max(stored.updatedAt ?? 0, 0),
            fraction: stored.fraction)
    }

    public static func serializePosition(
        page: Int, updatedAtMilliseconds: Int64, fraction: Double? = nil
    ) -> String {
        let stored = StoredPosition(
            page: max(page, 1), updatedAt: max(updatedAtMilliseconds, 0),
            fraction: fraction.map { min(1, max(0, $0)) })
        guard let data = try? JSONEncoder().encode(stored),
              let raw = String(data: data, encoding: .utf8) else {
            return "{\"page\":\(max(page, 1)),\"updatedAt\":\(max(updatedAtMilliseconds, 0))}"
        }
        return raw
    }

    public static func serializePosition(_ position: PdfReadingPosition) -> String {
        serializePosition(
            page: position.page,
            updatedAtMilliseconds: position.updatedAtMilliseconds,
            fraction: position.fraction)
    }

    /// Within-page fraction from a PDFDestination-style point
    /// (page space, origin bottom-left): how far the visible
    /// top sits from the page top, 0...1 (#647).
    public static func withinPageFraction(pageTopY: Double, pageHeight: Double,
                                          destinationY: Double) -> Double {
        guard pageHeight > 0 else { return 0 }
        return min(1, max(0, (pageTopY - destinationY) / pageHeight))
    }

    /// The destination Y (page space) that restores a fraction.
    public static func destinationY(pageTopY: Double, pageHeight: Double,
                                    fraction: Double) -> Double {
        pageTopY - min(1, max(0, fraction)) * pageHeight
    }

    public static func chooseResumePosition(
        local: PdfReadingPosition?,
        server: PdfReadingPosition?,
        pageCount: Int
    ) -> ResumeChoice {
        let local = local.map {
            PdfReadingPosition(
                page: clampPage($0.page, pageCount: pageCount),
                updatedAt: $0.updatedAt, fraction: $0.fraction)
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
            var choice = ResumeChoice(
                page: local.page,
                updatedAtMilliseconds: local.updatedAtMilliseconds,
                source: .local,
                pushLocal: local.page > 1 || local.updatedAtMilliseconds > 0)
            choice.fraction = local.fraction
            return choice
        }
        if let local, local.updatedAtMilliseconds > server.updatedAtMilliseconds {
            var choice = ResumeChoice(
                page: local.page,
                updatedAtMilliseconds: local.updatedAtMilliseconds,
                source: .local,
                pushLocal: true)
            choice.fraction = local.fraction
            return choice
        }
        var choice = ResumeChoice(
            page: server.page,
            updatedAtMilliseconds: server.updatedAtMilliseconds,
            source: .server,
            pushLocal: false)
        // Same page on both: this device's within-page spot is
        // still exact (#647); a different page makes it stale.
        if let local, local.page == server.page {
            choice.fraction = local.fraction
        }
        return choice
    }
}
