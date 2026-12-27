// Ctrl+Shift+O quick app navigation, shared shape across the
// web properties: same list, same order, URLs built from the
// current location at runtime (no hardcoded host). Path
// properties live on this origin; port properties keep the
// protocol and hostname and swap the port.
export interface QuickBarProperty {
  name: string
  path?: string
  port?: number
}

export const QUICK_BAR_PROPERTIES: QuickBarProperty[] = [
  { name: 'home', port: 8449, path: '/home' },
  { name: 'handoff', port: 8449, path: '/handoff' },
  { name: 'commonplace', path: '/' },
  { name: 'read later', path: '/articles' },
  { name: 'timer', path: '/timer' },
  { name: 'edition', path: '/edition' },
  { name: 'writing', path: '/writing' },
  { name: 'intention', port: 8443 },
  { name: 'daily', port: 8444 },
  { name: 'nutrition', port: 8445 },
  { name: 'loose ends', port: 8447 },
  { name: 'dashboard', port: 8449 },
]

export function quickBarPropertyUrl(
  property: QuickBarProperty,
  loc: { protocol: string; hostname: string }
): string {
  const origin = `${loc.protocol}//${loc.hostname}`
  return property.port
    ? `${origin}:${property.port}${property.path || '/'}`
    : `${origin}${property.path}`
}

// Which of this repo's surfaces the current path is, for the
// aria-current mark. /time is the timer page in-app; /timer is
// its property URL. Article reading counts as read later.
export function currentQuickBarProperty(pathname: string): string {
  if (/^\/(articles|article)(\/|$)/.test(pathname)) return 'read later'
  if (/^\/(timer|time)(\/|$)/.test(pathname)) return 'timer'
  if (/^\/edition(\/|$)/.test(pathname)) return 'edition'
  if (/^\/writing(\/|$)/.test(pathname)) return 'writing'
  return 'commonplace'
}

export function filterQuickBarProperties(query: string): QuickBarProperty[] {
  const wanted = (query || '').trim().toLowerCase()
  if (!wanted) return QUICK_BAR_PROPERTIES
  return QUICK_BAR_PROPERTIES.filter((property) =>
    property.name.includes(wanted)
  )
}
