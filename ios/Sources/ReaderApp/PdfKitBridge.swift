import CommonplaceKit
import PDFKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// One PDFKit bridge for both Read Later apps: the coordinator
/// (mark drawing, zoom, page moves, settled-selection
/// highlighting) is platform-neutral PDFKit; only the
/// representable conformance and the ReaderPdfView input twin
/// (ReaderPdfView.swift / ReaderPdfViewMac.swift) differ.
struct PdfKitView {
    var document: PDFDocument
    var highlights: [PdfHighlight]
    var marksVersion: Int
    var goToPage: Int
    var goToToken: Int
    var zoom: Double
    var fitPage: Bool
    var clearSelectionToken: Int
    var searchSelection: PDFSelection?
    var searchToken: Int
    /// A panel jump's mark, flashed briefly on its page (the
    /// web's .pdf-flash-rect pulse).
    var flashPage: Int
    var flashRects: [PdfRect]
    var flashToken: Int
    /// j/k: scroll by a fraction of the visible height.
    var scrollByFraction: Double
    var scrollByToken: Int
    var ocrMode: Bool
    var onPageChanged: (Int) -> Void
    var onSettledSelection: (Int, [PdfRect], String) -> Void
    var onClick: (Int, Double, Double) -> Void
    var onOcrRect: (Int, PdfRect) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    fileprivate func makePdfView(coordinator: Coordinator) -> ReaderPdfView {
        let pdfView = ReaderPdfView()
        pdfView.document = document
        pdfView.displayMode = .singlePageContinuous
        pdfView.displayDirection = .vertical
        pdfView.backgroundColor = .clear
        pdfView.autoScales = true
        pdfView.minScaleFactor = 0.1
        pdfView.maxScaleFactor = 10
        #if os(macOS)
        pdfView.pageShadowsEnabled = true
        #endif
        coordinator.attach(to: pdfView)
        return pdfView
    }

    fileprivate func updatePdfView(_ pdfView: ReaderPdfView, coordinator: Coordinator) {
        coordinator.parent = self
        if pdfView.document !== document {
            pdfView.document = document
            coordinator.appliedMarksVersion = -1
        }
        pdfView.ocrMode = ocrMode
        coordinator.applyMarks(pdfView)
        coordinator.applyZoom(pdfView)
        if coordinator.appliedGoToToken != goToToken {
            coordinator.appliedGoToToken = goToToken
            coordinator.goTo(pdfView, page: goToPage)
        }
        if coordinator.appliedClearToken != clearSelectionToken {
            coordinator.appliedClearToken = clearSelectionToken
            pdfView.clearSelection()
        }
        if coordinator.appliedSearchToken != searchToken {
            coordinator.appliedSearchToken = searchToken
            if let searchSelection {
                pdfView.highlightedSelections = [searchSelection]
                pdfView.setCurrentSelection(searchSelection, animate: true)
                pdfView.scrollSelectionToVisible(nil)
            }
        }
        if coordinator.appliedFlashToken != flashToken {
            coordinator.appliedFlashToken = flashToken
            coordinator.applyFlash(pdfView)
        }
        if coordinator.appliedScrollToken != scrollByToken {
            coordinator.appliedScrollToken = scrollByToken
            coordinator.scrollBy(pdfView, fraction: scrollByFraction)
        }
    }

    final class Coordinator: NSObject {
        var parent: PdfKitView
        var appliedMarksVersion = -1
        var appliedGoToToken = -1
        var appliedClearToken = 0
        var appliedSearchToken = -1
        var appliedFlashToken = 0
        var appliedScrollToken = 0
        private var observers: [NSObjectProtocol] = []
        private var settleTask: Task<Void, Never>?
        private var flashClearTask: Task<Void, Never>?
        private var fitScale: CGFloat?

        init(parent: PdfKitView) { self.parent = parent }

        func attach(to pdfView: ReaderPdfView) {
            pdfView.onPlainClick = { [weak self] page, x, y in
                self?.parent.onClick(page, x, y)
            }
            pdfView.onOcrRect = { [weak self] page, rect in
                self?.parent.onOcrRect(page, rect)
            }
            let center = NotificationCenter.default
            observers.append(center.addObserver(
                forName: .PDFViewPageChanged, object: pdfView, queue: .main) { [weak self] _ in
                guard let self, let current = pdfView.currentPage,
                      let document = pdfView.document else { return }
                parent.onPageChanged(document.index(for: current) + 1)
            })
            observers.append(center.addObserver(
                forName: .PDFViewSelectionChanged, object: pdfView, queue: .main) { [weak self] _ in
                self?.scheduleSettle(pdfView)
            })
        }

        func detach() {
            observers.forEach { NotificationCenter.default.removeObserver($0) }
            observers = []
            settleTask?.cancel()
            flashClearTask?.cancel()
        }

        /// Flash the jumped-to mark: accent squares over its
        /// rects for a beat, then gone (never saved, like marks).
        func applyFlash(_ pdfView: PDFView) {
            guard parent.flashToken > 0, !parent.flashRects.isEmpty,
                  let document = pdfView.document,
                  let page = document.page(at: parent.flashPage - 1) else { return }
            clearFlash(in: document)
            let bounds = page.bounds(for: .mediaBox)
            for rect in parent.flashRects {
                let flashRect = CGRect(
                    x: bounds.minX + CGFloat(rect.x) * bounds.width,
                    y: bounds.maxY - CGFloat(rect.y + rect.h) * bounds.height,
                    width: CGFloat(rect.w) * bounds.width,
                    height: CGFloat(rect.h) * bounds.height)
                let annotation = PDFAnnotation(
                    bounds: flashRect, forType: .square, withProperties: nil)
                #if os(macOS)
                annotation.color = NSColor.controlAccentColor
                annotation.interiorColor = NSColor.controlAccentColor.withAlphaComponent(0.35)
                #else
                annotation.color = UIColor.systemBlue
                annotation.interiorColor = UIColor.systemBlue.withAlphaComponent(0.35)
                #endif
                annotation.userName = "cp-flash"
                page.addAnnotation(annotation)
            }
            flashClearTask?.cancel()
            flashClearTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 1_600_000_000)
                if !Task.isCancelled { clearFlash(in: document) }
            }
        }

        private func clearFlash(in document: PDFDocument) {
            for index in 0..<document.pageCount {
                guard let page = document.page(at: index) else { continue }
                for annotation in page.annotations where annotation.userName == "cp-flash" {
                    page.removeAnnotation(annotation)
                }
            }
        }

        /// j/k scrolling: move the visible area by a fraction
        /// of its height through PDFView's scroll view.
        func scrollBy(_ pdfView: PDFView, fraction: Double) {
            guard fraction != 0 else { return }
            #if os(macOS)
            if let clip = pdfView.enclosingScrollView?.contentView {
                var origin = clip.bounds.origin
                origin.y += CGFloat(fraction) * clip.bounds.height
                clip.scroll(to: origin)
                pdfView.enclosingScrollView?.reflectScrolledClipView(clip)
            }
            #else
            if let scrollView = pdfView.subviews.first(where: { $0 is UIScrollView }) as? UIScrollView {
                var offset = scrollView.contentOffset
                offset.y += CGFloat(fraction) * scrollView.bounds.height
                let maxY = max(0, scrollView.contentSize.height - scrollView.bounds.height)
                offset.y = min(max(0, offset.y), maxY)
                scrollView.setContentOffset(offset, animated: false)
            }
            #endif
        }

        func goTo(_ pdfView: PDFView, page number: Int) {
            guard let document = pdfView.document, document.pageCount > 0 else { return }
            let target = clampPdfPage(Double(number), pageCount: document.pageCount)
            guard let page = document.page(at: target - 1) else { return }
            let bounds = page.bounds(for: .mediaBox)
            pdfView.go(to: PDFDestination(page: page, at: CGPoint(x: bounds.minX, y: bounds.maxY)))
        }

        func applyZoom(_ pdfView: PDFView) {
            if parent.fitPage {
                pdfView.autoScales = false
                pdfView.scaleFactor = pdfView.scaleFactorForSizeToFit
                return
            }
            if parent.zoom == 1 {
                pdfView.autoScales = true
                fitScale = nil
                return
            }
            if pdfView.autoScales || fitScale == nil {
                fitScale = pdfView.scaleFactor
            }
            pdfView.autoScales = false
            let target = (fitScale ?? pdfView.scaleFactor) * CGFloat(parent.zoom)
            if abs(pdfView.scaleFactor - target) > 0.001 {
                pdfView.scaleFactor = target
            }
        }

        func applyMarks(_ pdfView: PDFView) {
            guard appliedMarksVersion != parent.marksVersion,
                  let document = pdfView.document else { return }
            appliedMarksVersion = parent.marksVersion
            for index in 0..<document.pageCount {
                guard let page = document.page(at: index) else { continue }
                for annotation in page.annotations where (annotation.userName ?? "").hasPrefix("cp:") {
                    page.removeAnnotation(annotation)
                }
            }
            for highlight in parent.highlights {
                guard let page = document.page(at: highlight.page - 1) else { continue }
                let bounds = page.bounds(for: .mediaBox)
                for rect in highlight.rects {
                    let markRect = pdfHighlightAnnotationBounds(
                        for: rect, pageBounds: bounds)
                    let annotation = PDFAnnotation(
                        bounds: markRect,
                        forType: .highlight, withProperties: nil)
                    annotation.quadrilateralPoints = Self.quadValues(markRect)
                    annotation.color = Self.markColor(for: highlight)
                    annotation.userName = "cp:\(highlight.id)"
                    page.addAnnotation(annotation)
                }
            }
        }

        private static func quadValues(_ rect: CGRect) -> [NSValue] {
            let points = pdfHighlightQuadrilateralPoints(for: rect)
            #if os(macOS)
            return points.map { NSValue(point: $0) }
            #else
            return points.map { NSValue(cgPoint: $0) }
            #endif
        }

        private static func markColor(for highlight: PdfHighlight) -> ReaderColor {
            if highlight.isOcr {
                return ReaderColor(red: 120 / 255, green: 200 / 255, blue: 140 / 255,
                                   alpha: 0.4)
            }
            return ReaderColor(red: 246 / 255, green: 226 / 255, blue: 122 / 255,
                               alpha: highlight.isPending ? 0.85 : 0.55)
        }

        private func scheduleSettle(_ pdfView: PDFView) {
            settleTask?.cancel()
            if parent.ocrMode { return }
            guard let selection = pdfView.currentSelection,
                  let raw = selection.string, !raw.isEmpty else { return }
            // A mouse selection settles quickly (the web's
            // mouseup+50ms, plus a beat for PDFView to finish
            // its own mouse-up handling); a finger selection
            // gets longer, for the lift and handle tweaks.
            #if os(macOS)
            let settleDelay: UInt64 = 300_000_000
            #else
            let settleDelay: UInt64 = 600_000_000
            #endif
            settleTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: settleDelay)
                if Task.isCancelled { return }
                guard let current = pdfView.currentSelection, current === selection,
                      let quote = current.string,
                      !cleanPdfQuote(quote).isEmpty,
                      let firstPage = current.pages.first,
                      let document = pdfView.document else { return }
                let pageNumber = document.index(for: firstPage) + 1
                let lineBounds = current.selectionsByLine()
                    .filter { $0.pages.contains(firstPage) }
                    .map { $0.bounds(for: firstPage) }
                let rects = pdfRectsFromLineBounds(lineBounds, pageBounds: firstPage.bounds(for: .mediaBox))
                if !rects.isEmpty {
                    parent.onSettledSelection(pageNumber, rects, quote)
                }
            }
        }
    }
}

#if os(macOS)
extension PdfKitView: NSViewRepresentable {
    func makeNSView(context: Context) -> ReaderPdfView {
        makePdfView(coordinator: context.coordinator)
    }

    func updateNSView(_ pdfView: ReaderPdfView, context: Context) {
        updatePdfView(pdfView, coordinator: context.coordinator)
    }

    static func dismantleNSView(_ pdfView: ReaderPdfView, coordinator: Coordinator) {
        coordinator.detach()
    }
}
#else
extension PdfKitView: UIViewRepresentable {
    func makeUIView(context: Context) -> ReaderPdfView {
        makePdfView(coordinator: context.coordinator)
    }

    func updateUIView(_ pdfView: ReaderPdfView, context: Context) {
        updatePdfView(pdfView, coordinator: context.coordinator)
    }

    static func dismantleUIView(_ pdfView: ReaderPdfView, coordinator: Coordinator) {
        coordinator.detach()
    }
}
#endif
