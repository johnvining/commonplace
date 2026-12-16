#if os(macOS)
import AppKit
import CommonplaceKit
import PDFKit

/// The Mac PDFView: plain click (no selection) hit-tests
/// saved marks, and in OCR mode a mouse drag draws the region
/// rectangle. The iOS twin (ReaderPdfView.swift) exposes the
/// same surface over touch gestures; PdfKitBridge.swift drives
/// both through one coordinator.
final class ReaderPdfView: PDFView {
    var ocrMode = false
    var onPlainClick: ((Int, Double, Double) -> Void)?
    var onOcrRect: ((Int, PdfRect) -> Void)?
    private var dragPage: PDFPage?
    private var dragStart: NSPoint?
    private var dragAnnotation: PDFAnnotation?

    override func mouseDown(with event: NSEvent) {
        if ocrMode {
            runOcrDrag(with: event)
            return
        }
        super.mouseDown(with: event)
        if (currentSelection?.string ?? "").isEmpty, let point = pagePoint(for: event) {
            onPlainClick?(point.page, point.x, point.y)
        }
    }

    override func keyDown(with event: NSEvent) {
        // j/k scroll by 40% of the visible height, like the
        // web; arrows/space/Home/End are PDFView's own.
        if event.modifierFlags.intersection([.command, .control, .option]).isEmpty,
           event.charactersIgnoringModifiers == "j" || event.charactersIgnoringModifiers == "k" {
            let down = event.charactersIgnoringModifiers == "j"
            if let clip = enclosingScrollView?.contentView {
                var origin = clip.bounds.origin
                origin.y += (down ? 1 : -1) * clip.bounds.height * 0.4
                clip.scroll(to: origin)
                enclosingScrollView?.reflectScrolledClipView(clip)
            }
            return
        }
        super.keyDown(with: event)
    }

    /// Window event location -> (page number 1-based, normalized
    /// top-left x/y).
    func pagePoint(for event: NSEvent) -> (page: Int, x: Double, y: Double)? {
        let viewPoint = convert(event.locationInWindow, from: nil)
        guard let page = page(for: viewPoint, nearest: false) else { return nil }
        let point = convert(viewPoint, to: page)
        let bounds = page.bounds(for: .mediaBox)
        guard bounds.width > 0, bounds.height > 0,
              let document else { return nil }
        return (
            document.index(for: page) + 1,
            Double(point.x - bounds.minX) / Double(bounds.width),
            1 - Double(point.y - bounds.minY) / Double(bounds.height))
    }

    private func pageCoordinates(for event: NSEvent) -> (PDFPage, NSPoint)? {
        let viewPoint = convert(event.locationInWindow, from: nil)
        guard let page = page(for: viewPoint, nearest: false) else { return nil }
        return (page, convert(viewPoint, to: page))
    }

    private func runOcrDrag(with event: NSEvent) {
        guard let window, let (page, start) = pageCoordinates(for: event) else { return }
        dragPage = page
        dragStart = start
        let marker = PDFAnnotation(bounds: NSRect(x: start.x, y: start.y, width: 1, height: 1),
                                   forType: .square, withProperties: nil)
        marker.color = .clear
        marker.border = {
            let border = PDFBorder()
            border.lineWidth = 1.5
            return border
        }()
        marker.interiorColor = NSColor.controlAccentColor.withAlphaComponent(0.15)
        marker.userName = "cp-ocr-drag"
        page.addAnnotation(marker)
        dragAnnotation = marker
        var end = start
        while let next = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp],
                                          until: .distantFuture, inMode: .eventTracking, dequeue: true) {
            if let (_, point) = pageCoordinates(for: next) { end = point }
            marker.bounds = NSRect(x: min(start.x, end.x), y: min(start.y, end.y),
                                   width: abs(end.x - start.x), height: abs(end.y - start.y))
            if next.type == .leftMouseUp { break }
        }
        page.removeAnnotation(marker)
        dragAnnotation = nil
        dragPage = nil
        dragStart = nil
        let bounds = page.bounds(for: .mediaBox)
        guard bounds.width > 0, bounds.height > 0, let document else { return }
        let rect = PdfRect(
            x: Double(min(start.x, end.x) - bounds.minX) / Double(bounds.width),
            y: 1 - Double(max(start.y, end.y) - bounds.minY) / Double(bounds.height),
            w: Double(abs(end.x - start.x)) / Double(bounds.width),
            h: Double(abs(end.y - start.y)) / Double(bounds.height))
        if rect.w >= 0.02, rect.h >= 0.008 {
            onOcrRect?(document.index(for: page) + 1, rect)
        }
    }
}
#endif
