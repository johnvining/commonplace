// Copy the PDF.js worker into dist byte-identical to the pinned
// pdfjs-dist package. Parcel must not bundle/minify it: its optimizer
// mangles the worker's private class fields ("Private field '#T' must
// be declared in an enclosing class"), the worker dies, and PDF.js's
// fake-worker fallback dies the same way. The .js extension (content
// unchanged) gets a JavaScript MIME type from nginx, which has no
// .mjs mapping; PDF.js always loads the worker with type: "module".
// The version in the filename busts caches on pdfjs-dist upgrades;
// Pdf.tsx builds the same name from the package version.
const fs = require('fs')
const path = require('path')

const pkgDir = path.dirname(require.resolve('pdfjs-dist/package.json'))
const { version } = require(path.join(pkgDir, 'package.json'))
const src = path.join(pkgDir, 'build', 'pdf.worker.min.mjs')
const dist = path.join(__dirname, '..', 'dist')
const dest = path.join(dist, `pdf.worker.min.${version}.js`)

fs.mkdirSync(dist, { recursive: true })
fs.copyFileSync(src, dest)
console.log(`copied pdf.js worker -> ${path.relative(process.cwd(), dest)}`)

// Same treatment for the runtime asset dirs PDF.js fetches by URL:
// wasm image decoders (JBIG2/JPEG2000 scanned pages render blank
// without them), standard fonts (non-embedded Times/Helvetica),
// cMaps (CID fonts), ICC profiles. Byte-identical copies, versioned
// path; Pdf.tsx builds the same URLs from the package version.
for (const dir of ['wasm', 'standard_fonts', 'cmaps', 'iccs']) {
  const from = path.join(pkgDir, dir)
  const to = path.join(dist, `pdfjs-${version}`, dir)
  fs.mkdirSync(to, { recursive: true })
  for (const name of fs.readdirSync(from)) {
    fs.copyFileSync(path.join(from, name), path.join(to, name))
  }
  console.log(`copied pdf.js ${dir} -> ${path.relative(process.cwd(), to)}`)
}
