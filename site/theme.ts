// Dark/light follows the OS only (prefers-color-scheme in
// tokens.css / style.css); there is no in-app theme choice.
// Older builds stored a forced 'theme' in localStorage and set
// data-theme on <html>, which could stick a browser in dark (or
// light) against the OS. Clear both on load so those browsers
// recover; the stored value is never read.
export function clearStoredTheme() {
  try {
    localStorage.removeItem('theme')
  } catch {
    // Private mode etc.: nothing stored to clear.
  }
  delete document.documentElement.dataset.theme
}
