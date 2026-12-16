import SwiftUI

// The one seam between the iOS Reader and its native Mac
// sibling: image/pasteboard types and the iOS-only SwiftUI
// modifiers the shared views use. Everything else in
// ReaderApp is platform-neutral SwiftUI over CommonplaceKit.

#if os(macOS)
import AppKit

typealias ReaderImage = NSImage
typealias ReaderColor = NSColor
typealias ReaderFont = NSFont

enum ReaderPlatform {
    static func pasteboardString() -> String? {
        NSPasteboard.general.string(forType: .string)
    }

    static func setPasteboardString(_ string: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(string, forType: .string)
    }

    /// Is some app installed that opens this URL scheme?
    /// (UIApplication.canOpenURL's Mac counterpart.)
    static func canOpen(_ url: URL) -> Bool {
        NSWorkspace.shared.urlForApplication(toOpen: url) != nil
    }
}
#else
import UIKit

typealias ReaderImage = UIImage
typealias ReaderColor = UIColor
typealias ReaderFont = UIFont

enum ReaderPlatform {
    static func pasteboardString() -> String? {
        UIPasteboard.general.string
    }

    static func setPasteboardString(_ string: String) {
        UIPasteboard.general.string = string
    }

    static func canOpen(_ url: URL) -> Bool {
        UIApplication.shared.canOpenURL(url)
    }
}
#endif

extension View {
    /// Inline navigation title where that exists (iOS); a
    /// no-op on the Mac, whose title bar is its own.
    @ViewBuilder
    func readerInlineTitle() -> some View {
        #if os(iOS)
        self.navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }

    @ViewBuilder
    func readerNoAutocapitalization() -> some View {
        #if os(iOS)
        self.textInputAutocapitalization(.never)
        #else
        self
        #endif
    }

    @ViewBuilder
    func readerURLKeyboard() -> some View {
        #if os(iOS)
        self.keyboardType(.URL)
        #else
        self
        #endif
    }

    /// Medium sheet on iOS; a content-sized sheet on the Mac.
    @ViewBuilder
    func readerSheetDetents() -> some View {
        #if os(iOS)
        self.presentationDetents([.medium])
        #else
        self.frame(minWidth: 440, minHeight: 280)
        #endif
    }
}
