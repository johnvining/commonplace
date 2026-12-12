// What an image file actually is, from its magic bytes — never its
// name. A Dropbox preview page saved as ".png" once stored HTML
// under image names (#405); every path that downloads or sends an
// image to a vision model sniffs first, so HTML is refused locally
// with a clear reason instead of a 400 from the provider.
import fs from 'fs'
import sharp from 'sharp'

export type SniffedImageType = 'png' | 'jpeg' | 'gif' | 'webp'

export class UnsupportedImageError extends Error {
  constructor(where: string) {
    super(`Unsupported image in ${where}: bytes are not png, jpeg, gif, or webp`)
    this.name = 'UnsupportedImageError'
  }
}

export function sniffImageType(bytes: Buffer): SniffedImageType | null {
  if (bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg'
  }
  if (bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'gif'
  }
  if (bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'webp'
  }
  return null
}

// Read a stored image into a data URI with its true media type, or
// throw UnsupportedImageError before any provider is called. EXIF
// orientation is baked into the pixels first: phone photos are
// usually stored landscape with a rotate flag, and every
// coordinate a vision model reports (and every crop we make) must
// refer to the displayed portrait grid, not the stored one.
export function fitWithinMaxDimension(
  width: number,
  height: number,
  maxDimension: number
): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (!longest || longest <= maxDimension) return { width, height }
  const scale = maxDimension / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

// A downscaled copy for full-page vision calls. The stored photo
// is never touched: strips, crops, review, and note images keep
// reading the original. Returns the oriented original when it is
// already within the cap.
export async function downscaledImageFileAsDataUri(
  imagePath: string,
  maxDimension: number
): Promise<string> {
  const bytes = await fs.promises.readFile(imagePath)
  const type = sniffImageType(bytes)
  if (!type) throw new UnsupportedImageError(imagePath.split('/').pop() ?? imagePath)
  const oriented = await sharp(bytes).rotate().toBuffer()
  const meta = await sharp(oriented).metadata()
  if (!meta.width || !meta.height) {
    return `data:image/${type};base64,${oriented.toString('base64')}`
  }
  const target = fitWithinMaxDimension(meta.width, meta.height, maxDimension)
  if (target.width === meta.width && target.height === meta.height) {
    const orientedType = sniffImageType(oriented) ?? type
    return `data:image/${orientedType};base64,${oriented.toString('base64')}`
  }
  const resized = await sharp(oriented)
    .resize({ width: target.width, height: target.height, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer()
  return `data:image/jpeg;base64,${resized.toString('base64')}`
}

export async function imageFileAsDataUri(imagePath: string): Promise<string> {
  const bytes = await fs.promises.readFile(imagePath)
  const type = sniffImageType(bytes)
  if (!type) throw new UnsupportedImageError(imagePath.split('/').pop() ?? imagePath)
  try {
    const oriented = await sharp(bytes).rotate().toBuffer()
    const orientedType = sniffImageType(oriented) ?? type
    return `data:image/${orientedType};base64,${oriented.toString('base64')}`
  } catch {
    return `data:image/${type};base64,${bytes.toString('base64')}`
  }
}
