import sharp from 'sharp'

// Browsers put an iPhone photo's HDR gain map far above the SDR
// page around it, which makes an ordinary reading photo look
// blown out beside Commonplace's quiet UI. Display endpoints
// therefore hand out the photo's SDR base rendition instead:
// Sharp decodes the base image and (unless keepGainMap is asked
// for) writes a plain 8-bit sRGB JPEG with no gain map. The file
// on disk is never changed, so extraction and crops still work
// from the photograph the reader uploaded.
export async function sdrDisplayJpeg(
  imagePath: string,
  { onlyIfHdr = false }: { onlyIfHdr?: boolean } = {}
): Promise<Buffer | null> {
  try {
    if (onlyIfHdr) {
      const meta = await sharp(imagePath).metadata()
      if (!meta.gainMap && meta.space !== 'scrgb') return null
    }
    return await sharp(imagePath)
      .rotate()
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
      .toBuffer()
  } catch {
    // A file Sharp cannot decode keeps the endpoint's old raw
    // behaviour; display conversion must never make a stored
    // image unreadable.
    return null
  }
}
