# Mac reading app (ReaderMac)

A separate native macOS app in the Reader family — not
Commonplace, not Catalyst. Two surfaces: the Read Later queue
and PDF reading, both over the same Commonplace server APIs
the web uses.

## Build

`ios/build.sh readermac` (compile check, signing off) or the
`ReaderMac` scheme in `ios/Commonplace.xcodeproj`. Bundle id
`com.commonplacejv.reader.mac`, display name "Read Later".
The server needs `GET /api/pdf` (PDF library list), which
ships with this change.

## How it is put together

- One shared Reader codebase: `ReaderMac` compiles the same
  `ios/Sources/ReaderApp` files as the iOS `Reader`, so the
  queue, article reader, highlight-on-select and Listen keep
  one behavior. Platform differences live behind
  `ReaderPlatform.swift` and `#if os(...)`.
- The article body is the one AppKit twin:
  `ArticleBodyViewMac.swift` (NSTextView in the page scroll,
  same attributed builder, same TextKit current-word
  painting). It keeps the iOS body fixes: image paragraphs
  drop the fixed maximum line height, and the reader above
  it keeps restore-after-images-settle, confirmed progress
  saves and the audio-ahead catch-up.
- PDFs are net-new natively: models + pure logic in
  `CommonplaceKit/Pdf.swift` (ports of `site/pdfReader.ts`
  and `site/pdfSelection.ts`, tested), API in
  `APIClient.swift` (streaming multipart upload, ETag-cached
  download into Caches), UI in `PdfLibraryView.swift` and
  `PdfReaderView.swift` (PDFKit continuous column, highlights
  as `/Highlight` annotations drawn but never saved into the
  document, OCR via the same note-image auto-OCR the web
  uses, pin-to-append, find, outline/highlights panels,
  local reading position under the web's key scheme). The
  library and reader are shared verbatim with the iOS app:
  `PdfKitBridge.swift` holds the one coordinator, with input
  twins `ReaderPdfView.swift` (touch: tap hit-test, finger
  OCR drag) and `ReaderPdfViewMac.swift` (mouse). On iOS the
  two surfaces are tabs (`ReaderRootView.swift`) where the
  Mac uses the split-view sidebar.
- The TTS player is the shared `ArticleListenPlayer.swift`,
  with Now Playing / media keys enabled on macOS.
- Mac niceties: split-view shell, Settings scene, File menu
  Save URL (⇧⌘D) / Add PDF… (⌘O), drag a PDF onto the
  window (or Finder Open With) to attach it to a work, and
  `commonplacereader://save?url=…`.

## Known shape

- Sign-in is separate from Commonplace (own defaults and
  cookie store), like the iOS Reader. The Mac app has no
  share extension or widgets — the bookmarklet still saves
  from the browser, and its token is now managed in the
  queue's bookmarklet section in both apps (create/rotate/
  revoke, copyable bookmarklet shown once), at web parity.
- The iOS Reader is the same app, not a subset: queue +
  article reader + TTS, PDF library + reader (highlight,
  OCR, pin, find, panels), Open-In for PDF files, and a
  share extension that saves pages *and* PDF files (the
  picker attaches the file to a Work; upload needs the app
  session, as the save token can only save articles).
- ReaderMac is the only Mac Read Later: the iOS targets no
  longer support Mac Catalyst or Designed-for-iPad, so
  nothing else claims `commonplacereader://` on the Mac.
- PDF bytes download whole on first open (ETag/sha cache);
  the web streams byte ranges.
- The article reader keeps the iOS single-column Distraction
  Free layout inside the split detail pane.
