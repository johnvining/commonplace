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
