// Where the reader returns after Back or Archive: wherever it was
// opened from. Edition passes its own path in navigate state;
// the Read Later list passes /articles. Anything else (direct
// link, reload, unknown state) falls back to the list. Only
// internal edition/list paths are honored, never arbitrary URLs.
export function articleReturnTo(state: unknown): string {
  const returnTo = (state as { returnTo?: unknown } | null)?.returnTo
  if (typeof returnTo !== 'string') return '/articles'
  if (
    returnTo === '/edition' ||
    returnTo.startsWith('/edition/') ||
    returnTo.startsWith('/edition?') ||
    returnTo === '/articles' ||
    returnTo.startsWith('/articles?')
  ) {
    return returnTo
  }
  return '/articles'
}

export function articleReturnLabel(returnTo: string): string {
  return returnTo.startsWith('/edition') ? 'Back to edition' : 'Read later'
}
