import XCTest
@testable import CommonplaceKit

/// #593: the Copy PNG layout, ported from the web's notePng.ts
/// with the same cases as site/test/notePng.test.tsx. Measure
/// is half the font size per character, as in the web test.
final class NotePngTests: XCTestCase {
    private func measure(_ text: String, _ size: Double, _ italic: Bool) -> Double {
        Double(text.count) * size * 0.5
    }

    func testStripMarkdownKeepsParagraphsDropsMarkup() {
        let md = [
            "# Heading",
            "",
            "A **bold** and *italic* [link](https://example.com) with `code`.",
            "",
            "> quoted line",
            "",
            "- one",
            "- two",
        ].joined(separator: "\n")
        XCTAssertEqual(
            NotePng.stripMarkdown(md),
            "Heading\n\nA bold and italic link with code.\n\nquoted line\n\n• one\n• two")
    }

    func testStripMarkdownEmpty() {
        XCTAssertEqual(NotePng.stripMarkdown(""), "")
        XCTAssertEqual(NotePng.stripMarkdown("---\n\n"), "")
    }

    func testLayoutTextThenAuthorAndItalicWork() {
        let layout = NotePng.layout(
            text: "Short note.", authors: ["Jane Smith", "John Doe"],
            work: "The Work", measure: measure)!
        XCTAssertEqual(layout.width, NotePng.width)
        let rendered = layout.lines
            .map { $0.segments.map(\.text).joined() }
            .joined(separator: "\n")
        XCTAssertEqual(rendered, "Short note.\n— Jane Smith & John Doe, The Work")
        let attribution = layout.lines[layout.lines.count - 1]
        XCTAssertTrue(attribution.segments.contains { $0.italic && $0.text.contains("The Work") })
        XCTAssertLessThan(attribution.size, layout.lines[0].size)
        XCTAssertGreaterThan(layout.height, attribution.y)
    }

    func testLayoutAttributionVariants() {
        let workOnly = NotePng.layout(text: "Hi.", authors: [], work: "W", measure: measure)!
        XCTAssertEqual(workOnly.lines.count, 2)
        let neither = NotePng.layout(text: "Hi.", authors: [], work: nil, measure: measure)!
        XCTAssertEqual(neither.lines.count, 1)
        XCTAssertNil(NotePng.layout(text: "  ", authors: [], work: nil, measure: measure))
    }

    func testLayoutWrapsInsideMargins() {
        let long = String(repeating: "word ", count: 400).trimmingCharacters(in: .whitespaces)
        let layout = NotePng.layout(text: long, authors: [], work: "W", measure: measure)!
        let maxWidth = NotePng.width - NotePng.padding * 2
        for line in layout.lines {
            let w = line.segments.reduce(0) { $0 + measure($1.text, line.size, $1.italic) }
            XCTAssertLessThanOrEqual(w, maxWidth)
        }
        XCTAssertGreaterThan(layout.height, 1000)
        let words = layout.lines.flatMap { $0.segments.map(\.text) }
            .joined(separator: " ").split(separator: " ").count
        XCTAssertEqual(words, 400 + 2) // body words + "—" and "W"
    }

    func testJoinAuthorNames() {
        XCTAssertEqual(NotePng.joinAuthorNames([]), "")
        XCTAssertEqual(NotePng.joinAuthorNames(["A"]), "A")
        XCTAssertEqual(NotePng.joinAuthorNames(["A", "B"]), "A & B")
        XCTAssertEqual(NotePng.joinAuthorNames(["A", "B", "C"]), "A, B & C")
    }
}
