import { useEffect, useState } from 'react'
import * as db from './Database'

// Loads ordered blob URLs for a note's images (1-based on the server).
// The returned array is aligned by index with `images`: a failed/404
// fetch keeps its slot as undefined instead of compacting, so later
// images never shift frames. Object URLs are revoked on change/unmount
// and in-flight loads are cancellation-safe. When `enabled` is false
// (e.g. a lazy list tile not yet intersecting) nothing is fetched.
export function useNoteImages(
  noteId: string | undefined,
  images: any[] | undefined,
  enabled = true,
  reloadTrigger: any = 0
): (string | undefined)[] {
  const list: any[] = Array.isArray(images) ? images : []
  const signature = list.join('\0')
  const count = list.length
  const [imageUrls, setImageUrls] = useState<(string | undefined)[]>(() =>
    list.map(() => undefined)
  )

  useEffect(() => {
    if (!enabled || !noteId || count === 0) {
      setImageUrls(Array.from({ length: count }, () => undefined))
      return
    }
    let cancelled = false
    let created: (string | undefined)[] = []
    setImageUrls(Array.from({ length: count }, () => undefined))
    ;(async () => {
      const responses = await Promise.all(
        Array.from({ length: count }, (_: any, i: number) =>
          db.getImagesForNote(noteId, i + 1).catch((error: any) => {
            if (error?.response?.status !== 404) {
              console.error('Error fetching image', error)
            }
            return null
          })
        )
      )
      created = (responses as any[]).map((response: any) =>
        response?.data ? URL.createObjectURL(response.data) : undefined
      )
      if (cancelled) {
        for (const url of created) if (url) URL.revokeObjectURL(url)
        return
      }
      setImageUrls(created)
    })()
    return () => {
      cancelled = true
      for (const url of created) if (url) URL.revokeObjectURL(url)
    }
    // signature captures the image list; `list` is a new identity per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, signature, enabled, reloadTrigger])

  if (imageUrls.length !== count) {
    return Array.from({ length: count }, (_: any, i: number) => imageUrls[i])
  }
  return imageUrls
}

export default useNoteImages
