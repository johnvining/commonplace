import { createContext, useContext, useCallback, useRef, useEffect, useState } from 'react'
import * as constants from './constants'

type KeyHandler = (event: KeyboardEvent) => boolean | void

interface KeyboardContextShape {
  register: (scope: string, handler: KeyHandler) => number
  unregister: (id: number) => void
  activeScopes: Set<string>
}

const KeyboardContext = createContext<KeyboardContextShape | null>(null)

// iPad keyboards have no Esc key (#340). Ctrl+. and Ctrl+[
// (the terminal one) count as Escape everywhere. Web app
// shortcuts are Ctrl chords; Cmd is left to the system and
// browser, so Cmd+. is not bound.
export function isEscapeAlias(e: KeyboardEvent) {
  if (e.shiftKey || e.altKey || e.metaKey) return false
  if (!e.ctrlKey) return false
  return (
    e.key === '.' || e.code === 'Period' ||
    e.key === '[' || e.code === 'BracketLeft'
  )
}

// Swap an alias for a real Escape keypress at the same element before
// anything else sees it, so shortcut handlers and fields' own Esc
// handling (pickers, pill inputs) both treat it as Escape.
function redispatchEscapeAlias(e: KeyboardEvent) {
  if (!isEscapeAlias(e)) return
  e.preventDefault()
  e.stopImmediatePropagation()
  const escape = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true,
  })
  // keyCode can't be set through the constructor everywhere
  Object.defineProperty(escape, 'keyCode', { get: () => constants.keyCodes.esc })
  Object.defineProperty(escape, 'which', { get: () => constants.keyCodes.esc })
  const target = (e.target as Element | null) ?? document.activeElement ?? document.body
  target.dispatchEvent(escape)
}

// Ctrl+A accepts a dialog: inside a dialog it overrides
// select-all, including focus in a text field. Cmd+A is never
// intercepted; it stays native select-all.
// Destructive confirms are native confirm() and never wired here.
export function isAcceptChord(e: KeyboardEvent) {
  if (e.shiftKey || e.altKey) return false
  if (!e.ctrlKey || e.metaKey) return false
  return e.keyCode === constants.keyCodes.accept || e.key === 'a' || e.key === 'A'
}

const DIALOG_SELECTOR =
  '[role="dialog"], .help-overlay, .search-overlay, .lightbox-backdrop'

// Click the dialog's primary accept control. Search overlay has no
// button: accepting it is Enter in its field, so redispatch Enter.
function acceptDialog(dialog: Element): boolean {
  const primary = dialog.querySelector<HTMLElement>(
    '[data-dialog-accept]:not([disabled])'
  )
  if (primary) {
    primary.click()
    return true
  }
  const field = dialog.querySelector<HTMLElement>('input, textarea')
  if (field) {
    field.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,
      })
    )
    return true
  }
  return false
}

// Scope priority - lower number = higher priority (more specific)
const scopePriority = {
  [constants.keyboardScopes.AUTOCOMPLETE]: 0,
  [constants.keyboardScopes.SEARCH_BAR]: 1,
  [constants.keyboardScopes.NOTE_EDIT]: 1,
  [constants.keyboardScopes.NOTE_EDIT_IDEAS]: 1,
  [constants.keyboardScopes.NOTE_EDIT_PILES]: 1,
  [constants.keyboardScopes.NOTE_EDIT_LINKS]: 1,
  [constants.keyboardScopes.NOTE_SELECTED]: 2,
  [constants.keyboardScopes.NOTE_LIST]: 4,
  [constants.keyboardScopes.FLIP]: 5,
  [constants.keyboardScopes.ENTITY_EDIT]: 6,
  [constants.keyboardScopes.ENTITY_PAGE]: 7,
  [constants.keyboardScopes.GLOBAL]: 10,
}

export function KeyboardProvider({ children }: any) {
  interface HandlerEntry {
    scope: string
    handler: KeyHandler
    priority: number
  }

  const handlers = useRef<Map<number, HandlerEntry>>(new Map())
  const handlerId = useRef(0)
  const scopeCounts = useRef<Map<string, number>>(new Map())
  const [activeScopes, setActiveScopes] = useState<Set<string>>(new Set())

  const updateScopeCount = useCallback((scope: string, delta: number) => {
    const current = scopeCounts.current.get(scope) || 0
    const next = current + delta
    if (next <= 0) {
      scopeCounts.current.delete(scope)
    } else {
      scopeCounts.current.set(scope, next)
    }
    setActiveScopes(new Set(scopeCounts.current.keys()))
  }, [])

  const register = useCallback((scope: string, handler: KeyHandler) => {
    const id = ++handlerId.current
    handlers.current.set(id, {
      scope,
      handler,
      priority: scopePriority[scope] ?? 10,
    })
    updateScopeCount(scope, 1)
    return id
  }, [updateScopeCount])

  const unregister = useCallback((id: number) => {
    const entry = handlers.current.get(id)
    if (!entry) return
    handlers.current.delete(id)
    updateScopeCount(entry.scope, -1)
  }, [updateScopeCount])

  const handleKeyDown = useCallback((event: KeyboardEvent) => {
    // Skip if user is typing in a non-shortcut input
    const target = event.target as HTMLElement | null
    if (!target) return
    const isInput =
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable ||
      // Engines (and jsdom) where isContentEditable reads false
      // for a plain contenteditable host: the attribute counts.
      (target.getAttribute?.('contenteditable') != null &&
        target.getAttribute('contenteditable') !== 'false')
    const allowInputShortcuts = target.dataset?.allowShortcuts === 'true'

    // For inputs, only process Escape, Enter, and Ctrl+key
    // combinations (input shield, SHORTCUT_SYSTEM §4). Cmd
    // chords never reach handlers: Cmd stays the system and
    // browser's (Cmd+A/C/V/X/Z text editing included).
    if (
      isInput &&
      !event.ctrlKey &&
      event.keyCode !== constants.keyCodes.esc &&
      event.keyCode !== constants.keyCodes.enter &&
      !(event.keyCode === constants.keyCodes.delete && allowInputShortcuts)
    ) {
      return
    }

    // Accept chord inside a dialog wins over select-all and over
    // page handlers underneath the dialog.
    if (isAcceptChord(event)) {
      const dialog = target.closest?.(DIALOG_SELECTOR)
      if (dialog && acceptDialog(dialog)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
    }

    // Sort handlers by priority (most specific first)
    const sortedHandlers = Array.from(handlers.current.values())
      .sort((a: any, b: any) => a.priority - b.priority)

    // Try each handler until one handles the event
    for (const { handler } of sortedHandlers) {
      const handled = handler(event)
      if (handled) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
    }

    // Accept chord with a dialog open but focus outside it still
    // accepts that dialog (note/entity save handlers ran first).
    if (isAcceptChord(event)) {
      const dialog = document.querySelector(DIALOG_SELECTOR)
      if (dialog && acceptDialog(dialog)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
  }, [])

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  // Holding Ctrl reveals shortcut badges (html.modifier-hints).
  // Cmd-hold does not: Cmd is the system/browser modifier on web.
  useEffect(() => {
    let timer: number | undefined
    const show = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(
        () => document.documentElement.classList.add('modifier-hints'), 450)
    }
    const hide = () => {
      window.clearTimeout(timer)
      document.documentElement.classList.remove('modifier-hints')
    }
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Control') show()
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Control') hide()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', hide)
    return () => {
      hide()
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', hide)
    }
  }, [])

  useEffect(() => {
    window.addEventListener('keydown', redispatchEscapeAlias, true)
    return () => window.removeEventListener('keydown', redispatchEscapeAlias, true)
  }, [])

  return (
    <KeyboardContext.Provider value={{ register, unregister, activeScopes }}>
      {children}
    </KeyboardContext.Provider>
  )
}

// Hook for components to register keyboard handlers. A null scope
// registers nothing, so it doesn't show up in useKeyboardScopes.
export function useKeyboardShortcuts(scope: string | null, handler: KeyHandler, deps: unknown[] = []) {
  const context = useContext(KeyboardContext)
  const register = context?.register
  const unregister = context?.unregister
  const handlerRef = useRef(handler)

  // Always keep the ref updated with the latest handler
  useEffect(() => {
    handlerRef.current = handler
  })

  useEffect(() => {
    if (!register || !unregister || !scope) return

    // Use a wrapper that calls the ref so we always get the latest handler
    const wrappedHandler: KeyHandler = (event: any) => handlerRef.current(event)
    const id = register(scope, wrappedHandler)
    return () => unregister(id)
  }, [register, unregister, scope])
}

export function useKeyboardScopes() {
  const context = useContext(KeyboardContext)
  return context?.activeScopes || new Set<string>()
}

// Helper to check key combinations. Web app shortcuts are
// Ctrl chords; Cmd+key is always left to the system/browser
// (Cmd+C was creating a note as plain c).
function isKey(event: KeyboardEvent, keyCode: number, { ctrl = false, shift = false, alt = false }: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) {
  return (
    event.keyCode === keyCode &&
    event.ctrlKey === ctrl &&
    event.shiftKey === shift &&
    event.altKey === alt &&
    !event.metaKey
  )
}

function isHelpToggle(event: KeyboardEvent) {
  if (!event.ctrlKey) return false
  if (event.key === '/' || event.key === '?') return true
  if (event.code === 'Slash') return true
  return event.keyCode === constants.keyCodes.help
}

// Shortcut definitions matching the documentation hierarchy
export const shortcuts = {
  // 1. Global
  global: {
    // Ctrl+O: this app's quick bar. Ctrl+Shift+O: quick app
    // navigation (the twelve surfaces). Never Cmd+O.
    toggleSearchBar: (e: KeyboardEvent) => isKey(e, constants.keyCodes.open, { ctrl: true }),
    toggleAppNav: (e: KeyboardEvent) =>
      isKey(e, constants.keyCodes.open, { ctrl: true, shift: true }),
    // Ctrl+K quick search (registry search.quick, #457):
    // Ctrl only, never Cmd+K, never with Shift/Alt.
    quickSearch: (e: KeyboardEvent) =>
      e.keyCode === constants.keyCodes.quickSearch &&
      e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !e.altKey,
    toggleHelp: (e: KeyboardEvent) => isHelpToggle(e),
    viewFull: (e: KeyboardEvent) => isKey(e, constants.keyCodes.full, { ctrl: true, shift: true }),
    viewSlim: (e: KeyboardEvent) => isKey(e, constants.keyCodes.slim, { ctrl: true, shift: true }),
    viewGrid: (e: KeyboardEvent) => isKey(e, constants.keyCodes.grid, { ctrl: true, shift: true }),
    viewTile: (e: KeyboardEvent) => isKey(e, constants.keyCodes.tile, { ctrl: true, shift: true }),
    // Plain-key aliases; inputs never see these (see handleKeyDown).
    search: (e: KeyboardEvent) => isKey(e, constants.keyCodes.help),
    help: (e: KeyboardEvent) => isKey(e, constants.keyCodes.help, { shift: true }),
    home: (e: KeyboardEvent) => isKey(e, constants.keyCodes.home),
    newNote: (e: KeyboardEvent) => isKey(e, constants.keyCodes.create),
  },

  // 2. Search Bar
  searchBar: {
    close: (e: KeyboardEvent) => isKey(e, constants.keyCodes.esc),
    execute: (e: KeyboardEvent) => isKey(e, constants.keyCodes.enter),
    back: (e: KeyboardEvent) => isKey(e, constants.keyCodes.delete),
  },

  // 3. Entity Pages
  entity: {
    edit: (e: KeyboardEvent) => isKey(e, constants.keyCodes.edit, { ctrl: true }),
    save: isAcceptChord,
    exitEdit: (e: KeyboardEvent) => isKey(e, constants.keyCodes.esc),
    newNote: (e: KeyboardEvent) => isKey(e, constants.keyCodes.new, { ctrl: true }),
    // Plain key edits the assignment, Ctrl+key jumps to it
    // (SHORTCUT_SYSTEM §6 ruling, #457 — native already does this).
    editPiles: (e: KeyboardEvent) => isKey(e, constants.keyCodes.piles),
    jumpPile: (e: KeyboardEvent) => isKey(e, constants.keyCodes.piles, { ctrl: true }),
    star: (e: KeyboardEvent) => isKey(e, constants.keyCodes.suggest, { ctrl: true }),
    editIdeas: (e: KeyboardEvent) => isKey(e, constants.keyCodes.ideas, { ctrl: true }),
    delete: (e: KeyboardEvent) => isKey(e, constants.keyCodes.deleteKey, { shift: true }),
    viewNotes: (e: KeyboardEvent) => isKey(e, constants.keyCodes.viewNotes),
    narrow: (e: KeyboardEvent) => isKey(e, constants.keyCodes.narrow),
    read: (e: KeyboardEvent) => isKey(e, constants.keyCodes.read),
    importNotes: (e: KeyboardEvent) => isKey(e, constants.keyCodes.importNotes),
    uploadImages: (e: KeyboardEvent) => isKey(e, constants.keyCodes.upload, { ctrl: true }),
    back: (e: KeyboardEvent) => isKey(e, constants.keyCodes.back),
    // Maintenance page (registered, deliberately not in help)
    maintenanceDryRun: (e: KeyboardEvent) => isKey(e, constants.keyCodes.dryRun, { shift: true }),
    maintenanceRun: (e: KeyboardEvent) => isKey(e, constants.keyCodes.read, { shift: true }),
  },

  dialog: {
    accept: isAcceptChord,
  },

  // Forms: Ctrl+Enter submits multi-line/import forms (registry form.submit)
  form: {
    submit: (e: KeyboardEvent) => isKey(e, constants.keyCodes.enter, { ctrl: true }),
  },

  // 4. Note List
  noteList: {
    select: (e: KeyboardEvent) => isKey(e, constants.keyCodes.enter),
    deselect: (e: KeyboardEvent) => isKey(e, constants.keyCodes.esc),
    edit: (e: KeyboardEvent) => isKey(e, constants.keyCodes.edit, { ctrl: true }),
    editIdeas: (e: KeyboardEvent) => isKey(e, constants.keyCodes.ideas, { ctrl: true }),
    editPiles: (e: KeyboardEvent) => isKey(e, constants.keyCodes.piles),
    jumpPile: (e: KeyboardEvent) => isKey(e, constants.keyCodes.piles, { ctrl: true }),
    next: (e: KeyboardEvent) => isKey(e, constants.keyCodes.listNext),
    prev: (e: KeyboardEvent) => isKey(e, constants.keyCodes.listPrev),
    open: (e: KeyboardEvent) => isKey(e, constants.keyCodes.listOpen),
    editKey: (e: KeyboardEvent) => isKey(e, constants.keyCodes.edit),
    // Selecting notes (slim/grid/tile) and acting on the selection
    toggleSelect: (e: KeyboardEvent) => isKey(e, constants.keyCodes.toggleSelect),
    selectAll: (e: KeyboardEvent) => isKey(e, constants.keyCodes.selectAll, { shift: true }),
    deleteSelected: (e: KeyboardEvent) => isKey(e, constants.keyCodes.deleteKey, { shift: true }),
    addIdea: (e: KeyboardEvent) => isKey(e, constants.keyCodes.ideas, { ctrl: true }),
    addWork: (e: KeyboardEvent) => isKey(e, constants.keyCodes.addWork),
    addAuthor: (e: KeyboardEvent) => isKey(e, constants.keyCodes.addAuthor, { shift: true }),
    addPile: (e: KeyboardEvent) => isKey(e, constants.keyCodes.piles),
    ocrSelected: (e: KeyboardEvent) => isKey(e, constants.keyCodes.ocr, { ctrl: true }),
    suggestSelected: (e: KeyboardEvent) => isKey(e, constants.keyCodes.suggest, { ctrl: true }),
    copySelected: (e: KeyboardEvent) => isKey(e, constants.keyCodes.copyNick),
    prevPage: (e: KeyboardEvent) => isKey(e, constants.keyCodes.prevPage),
    nextPage: (e: KeyboardEvent) => isKey(e, constants.keyCodes.nextPage),
  },

  // 5. Note Editing
  note: {
    save: isAcceptChord,
    exitEdit: (e: KeyboardEvent) => isKey(e, constants.keyCodes.esc),
    format: (e: KeyboardEvent) => isKey(e, constants.keyCodes.format, { ctrl: true }),
    suggestTitle: (e: KeyboardEvent) => isKey(e, constants.keyCodes.suggest, { ctrl: true }),
    ocr: (e: KeyboardEvent) => isKey(e, constants.keyCodes.ocr, { ctrl: true }),
    toggleImage: (e: KeyboardEvent) => isKey(e, constants.keyCodes.image, { ctrl: true }),
    prevImage: (e: KeyboardEvent) => isKey(e, constants.keyCodes.prevImage, { ctrl: true }),
    nextImage: (e: KeyboardEvent) => isKey(e, constants.keyCodes.nextImage, { ctrl: true }),
    copyNick: (e: KeyboardEvent) => isKey(e, constants.keyCodes.copyNick),
    more: (e: KeyboardEvent) => isKey(e, constants.keyCodes.more),
    zoom: (e: KeyboardEvent) => isKey(e, constants.keyCodes.zoom),
    delete: (e: KeyboardEvent) => isKey(e, constants.keyCodes.deleteKey, { shift: true }),
    upload: (e: KeyboardEvent) => isKey(e, constants.keyCodes.upload, { ctrl: true }),
    toggleFields: (e: KeyboardEvent) => isKey(e, constants.keyCodes.more, { ctrl: true }),
    prevImageKey: (e: KeyboardEvent) => isKey(e, constants.keyCodes.arrowLeft),
    nextImageKey: (e: KeyboardEvent) => isKey(e, constants.keyCodes.arrowRight),
    editLinks: (e: KeyboardEvent) => isKey(e, constants.keyCodes.link, { ctrl: true, shift: true }), // Ctrl+L is Loose Ends capture
    addLink: (e: KeyboardEvent) => isKey(e, constants.keyCodes.enter),
    star: (e: KeyboardEvent) => isKey(e, constants.keyCodes.suggest, { ctrl: true }),
  },

  // 6. Autocomplete
  autocomplete: {
    close: (e: KeyboardEvent) => isKey(e, constants.keyCodes.esc),
    back: (e: KeyboardEvent) => isKey(e, constants.keyCodes.delete),
    suggestIdeas: (e: KeyboardEvent) => isKey(e, constants.keyCodes.suggest, { ctrl: true }),
  },

  // 7. Flip
  flip: {
    fast: (e: KeyboardEvent) => isKey(e, constants.keyCodes.reviewFast),
    med: (e: KeyboardEvent) => isKey(e, constants.keyCodes.reviewMed),
    slow: (e: KeyboardEvent) => isKey(e, constants.keyCodes.reviewSlow),
    next: (e: KeyboardEvent) => isKey(e, constants.keyCodes.flipNext),
    prev: (e: KeyboardEvent) => isKey(e, constants.keyCodes.flipPrev),
    dealAgain: (e: KeyboardEvent) => isKey(e, constants.keyCodes.enter),
  },

  // 8. Writing editor (CodeMirror keymap in writingLiveEditor)
  writing: {
    bulletList: (e: KeyboardEvent) => isKey(e, 66, { ctrl: true, shift: true }), // Ctrl+Shift+B
  },
}

export default KeyboardContext
