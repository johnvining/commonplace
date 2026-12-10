// One owner for document.title. Pages set the title underneath;
// the running timer may override it with elapsed time. Page writes
// that arrive while the timer runs are remembered, not shown, so
// rerendering pages cannot flash their title over the timer. When
// the timer clears, the latest page title is restored.
let pageTitle = typeof document === 'undefined' ? '' : document.title
let timerTitle: string | null = null

function applyTitle() {
  if (typeof document !== 'undefined') document.title = timerTitle ?? pageTitle
}

export function setPageTitle(title: unknown) {
  pageTitle = String(title ?? '')
  applyTitle()
}

export function setTimerTitle(title: string | null) {
  timerTitle = title
  applyTitle()
}
