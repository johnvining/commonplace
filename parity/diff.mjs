#!/usr/bin/env node
// Pixel-diff for parity shot pairs (U15, plan §4 layer 4).
// Zero dependencies: PNGs decode with node:zlib so the harness
// runs before any extra install lands.
//
//   node parity/diff.mjs [--shots parity/shots] [--out parity]
//       [--threshold 0.02] [--delta 32] [--write-ppm]
//
// Compares every `<surface>-web-<theme>.png` against the same
// surface/theme on mac/ios/ipad-compact/ipad-regular. Writes
// parity/diff-results.json and exits 1 when any compared pair
// fails (missing partners are reported, not failures — a
// platform that has not shot yet is "not run", never "pass").
//
// STARTING THRESHOLDS (calibrate after the first real pairs —
// browser vs CoreText rasterization differs, plan §7):
// - a pixel "differs" when any channel is off by more than
//   --delta (default 32/255: ignores antialiasing fringe);
// - a pair passes when differing pixels are <= --threshold
//   (default 2%) of the image.
// Tighten toward 0.5% once fonts/metrics settle; never loosen
// past 5% to make a red pair green — fix the render or mask
// the volatile region in the spec instead.

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const shotsDir = path.resolve(opt('--shots', path.join(here, 'shots')))
const outDir = path.resolve(opt('--out', here))
const threshold = Number(opt('--threshold', '0.02'))
const delta = Number(opt('--delta', '32'))
const writePpm = args.includes('--write-ppm')
const platforms = ['mac', 'ios', 'ipad-compact', 'ipad-regular']

// --- minimal PNG decoder (8-bit, color types 0/2/4/6, no interlace) ---

function decodePNG(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let offset = 8
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0
  const idat = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4)
      bitDepth = data[8]; colorType = data[9]; interlace = data[12]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    offset += 12 + length
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`unsupported PNG (bitDepth=${bitDepth}, interlace=${interlace})`)
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType]
  if (!channels) throw new Error(`unsupported PNG colorType=${colorType}`)
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const rgba = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  let p = 0
  const paeth = (a, b, c) => {
    const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < height; y++) {
    const filter = raw[p++]
    const row = Buffer.from(raw.subarray(p, p + stride)); p += stride
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0
      const b = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      if (filter === 1) row[x] = (row[x] + a) & 0xff
      else if (filter === 2) row[x] = (row[x] + b) & 0xff
      else if (filter === 3) row[x] = (row[x] + ((a + b) >> 1)) & 0xff
      else if (filter === 4) row[x] = (row[x] + paeth(a, b, c)) & 0xff
    }
    for (let x = 0; x < width; x++) {
      const src = x * channels, dst = (y * width + x) * 4
      if (channels === 4) rgba.set(row.subarray(src, src + 4), dst)
      else if (channels === 3) { rgba.set(row.subarray(src, src + 3), dst); rgba[dst + 3] = 255 }
      else if (channels === 2) { rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = row[src]; rgba[dst + 3] = row[src + 1] }
      else { rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = row[src]; rgba[dst + 3] = 255 }
    }
    prev = row
  }
  return { width, height, rgba }
}

function diffPair(webFile, otherFile) {
  const a = decodePNG(fs.readFileSync(webFile))
  const b = decodePNG(fs.readFileSync(otherFile))
  if (a.width !== b.width || a.height !== b.height) {
    return { pass: false, reason: `size ${a.width}x${a.height} vs ${b.width}x${b.height}`, ratio: 1 }
  }
  let differing = 0
  const total = a.width * a.height
  const diffRgba = writePpm ? Buffer.alloc(total * 3) : null
  for (let i = 0; i < total; i++) {
    const o = i * 4
    const off = Math.max(
      Math.abs(a.rgba[o] - b.rgba[o]),
      Math.abs(a.rgba[o + 1] - b.rgba[o + 1]),
      Math.abs(a.rgba[o + 2] - b.rgba[o + 2]),
    )
    if (off > delta) differing++
    if (diffRgba) {
      const d = i * 3
      if (off > delta) { diffRgba[d] = 255; diffRgba[d + 1] = 0; diffRgba[d + 2] = 255 }
      else { const g = (a.rgba[o] + a.rgba[o + 1] + a.rgba[o + 2]) / 3; diffRgba[d] = diffRgba[d + 1] = diffRgba[d + 2] = g }
    }
  }
  const ratio = differing / total
  if (diffRgba) {
    const ppm = path.join(outDir, 'diffs', path.basename(otherFile, '.png') + '.diff.ppm')
    fs.mkdirSync(path.dirname(ppm), { recursive: true })
    fs.writeFileSync(ppm, Buffer.concat([Buffer.from(`P6\n${a.width} ${a.height}\n255\n`), diffRgba]))
  }
  return { pass: ratio <= threshold, ratio, differing, total }
}

// --- pair up and report ---

const files = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir).filter((f) => f.endsWith('.png')) : []
const webShots = files.filter((f) => /-web-(light|dark)\.png$/.test(f))
const pairs = []
let failures = 0
for (const web of webShots.sort()) {
  const m = web.match(/^(.+)-web-(light|dark)\.png$/)
  const [, surface, theme] = m
  for (const platform of platforms) {
    const other = `${surface}-${platform}-${theme}.png`
    if (!files.includes(other)) {
      pairs.push({ surface, platform, theme, pass: null, reason: 'not shot yet' })
      continue
    }
    try {
      const result = diffPair(path.join(shotsDir, web), path.join(shotsDir, other))
      pairs.push({ surface, platform, theme, ...result })
      if (!result.pass) failures++
    } catch (error) {
      pairs.push({ surface, platform, theme, pass: false, reason: String(error.message ?? error) })
      failures++
    }
  }
}
const report = { threshold, delta, generatedAt: new Date().toISOString(), pairs }
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'diff-results.json'), JSON.stringify(report, null, 2) + '\n')
const compared = pairs.filter((p) => p.pass !== null)
console.log(`parity diff: ${compared.length} pairs compared, ${failures} failing, ${pairs.length - compared.length} not shot`)
for (const p of compared.filter((p) => !p.pass)) {
  console.log(`  FAIL ${p.surface} ${p.platform} ${p.theme}: ${p.reason ?? `${(p.ratio * 100).toFixed(2)}% pixels differ`}`)
}
process.exit(failures > 0 ? 1 : 0)
