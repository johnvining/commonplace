import { useEffect } from 'react'

// One favicon mechanism everywhere (design system, Dark mode):
// a light/dark SVG pair selected by prefers-color-scheme media
// on the two icon link tags in index.html. A surface that
// shares the commonplace host swaps both hrefs while mounted
// and restores the commonplace pair on unmount.
export function useSurfaceFavicon(light: string, dark: string) {
  useEffect(() => {
    const links = Array.from(
      document.querySelectorAll<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]')
    )
    if (!links.length) return
    const previous = links.map((link) => link.href)
    for (const link of links) {
      link.href = link.media.includes('dark') ? dark : light
    }
    return () => {
      links.forEach((link, i) => {
        link.href = previous[i]
      })
    }
  }, [light, dark])
}
