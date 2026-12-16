#if os(iOS)
import CommonplaceKit
import PDFKit
import UIKit

/// The iOS PDFView, twin of ReaderPdfViewMac.swift: a tap with
/// no selection hit-tests saved marks, and in OCR mode a finger
/// drag draws the region rectangle (page scrolling pauses while
/// OCR mode is on, so the drag draws instead of scrolling).
final class ReaderPdfView: PDFView {
    var ocrMode = false {
        didSet {
            panRecognizer.isEnabled = ocrMode
            // PDFView scrolls through an internal scroll view;
            // hold it still while the drag means "draw a rect".
            internalScrollView?.isScrollEnabled = !ocrMode
        }
    }
    var onPlainClick: ((Int, Double, Double) -> Void)?
    var onOcrRect: ((Int, PdfRect) -> Void)?

    private let panRecognizer = UIPanGestureRecognizer()
    private let gestureDelegate = ReaderPdfGestureDelegate()
    private var dragPage: PDFPage?
    private var dragStart: CGPoint?
    private var dragAnnotation: PDFAnnotation?

    override init(frame: CGRect) {
        super.init(frame: frame)
        // PDFView is its own recognizers' delegate, so ours get
        // a sidecar delegate rather than an override that would
        // re-arbitrate PDFView's internal gestures too.
        gestureDelegate.exclusive = panRecognizer
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
        tap.cancelsTouchesInView = false
        tap.delegate = gestureDelegate
        addGestureRecognizer(tap)
        panRecognizer.addTarget(self, action: #selector(handlePan(_:)))
        panRecognizer.isEnabled = false
        panRecognizer.delegate = gestureDelegate
        addGestureRecognizer(panRecognizer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    private var internalScrollView: UIScrollView? {
        subviews.first(where: { $0 is UIScrollView }) as? UIScrollView
    }

    @objc private func handleTap(_ recognizer: UITapGestureRecognizer) {
        guard !ocrMode, (currentSelection?.string ?? "").isEmpty,
              let point = pagePoint(at: recognizer.location(in: self)) else { return }
        onPlainClick?(point.page, point.x, point.y)
    }

    /// View location -> (page number 1-based, normalized
    /// top-left x/y), the Mac pagePoint over touch coordinates.
    private func pagePoint(at location: CGPoint) -> (page: Int, x: Double, y: Double)? {
        guard let page = page(for: location, nearest: false) else { return nil }
        let point = convert(location, to: page)
        let bounds = page.bounds(for: .mediaBox)
        guard bounds.width > 0, bounds.height > 0,
              let document else { return nil }
        return (
            document.index(for: page) + 1,
            Double(point.x - bounds.minX) / Double(bounds.width),
            1 - Double(point.y - bounds.minY) / Double(bounds.height))
    }

    private func pageCoordinates(at location: CGPoint) -> (PDFPage, CGPoint)? {
        guard let page = page(for: location, nearest: false) else { return nil }
        return (page, convert(location, to: page))
    }

    @objc private func handlePan(_ recognizer: UIPanGestureRecognizer) {
        let location = recognizer.location(in: self)
        switch recognizer.state {
        case .began:
            guard let (page, start) = pageCoordinates(at: location) else { return }
            dragPage = page
            dragStart = start
            let marker = PDFAnnotation(
                bounds: CGRect(x: start.x, y: start.y, width: 1, height: 1),
                forType: .square, withProperties: nil)
            marker.color = .clear
            marker.border = {
                let border = PDFBorder()
                border.lineWidth = 1.5
                return border
            }()
            marker.interiorColor = UIColor.systemBlue.withAlphaComponent(0.15)
            marker.userName = "cp-ocr-drag"
            page.addAnnotation(marker)
            dragAnnotation = marker
        case .changed:
            guard let start = dragStart, let marker = dragAnnotation,
                  let (_, point) = pageCoordinates(at: location) else { return }
            marker.bounds = CGRect(x: min(start.x, point.x), y: min(start.y, point.y),
                                   width: abs(point.x - start.x), height: abs(point.y - start.y))
        case .ended:
            guard let page = dragPage, let start = dragStart,
                  let (_, end) = pageCoordinates(at: location) else {
                endDrag()
                return
            }
            endDrag()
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
        default:
            endDrag()
        }
    }

    private func endDrag() {
        if let page = dragPage, let marker = dragAnnotation {
            page.removeAnnotation(marker)
        }
        dragAnnotation = nil
        dragPage = nil
        dragStart = nil
    }
}

/// The tap observes alongside PDFView's own recognizers; the
/// OCR pan is exclusive while it is enabled.
private final class ReaderPdfGestureDelegate: NSObject, UIGestureRecognizerDelegate {
    weak var exclusive: UIGestureRecognizer?

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
        gestureRecognizer !== exclusive
    }
}
#endif
