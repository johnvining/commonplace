import React from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { KeyboardProvider, useKeyboardShortcuts, useKeyboardScopes, shortcuts, isEscapeAlias, isAcceptChord } from '../KeyboardContext'
import * as constants from '../constants'

function key(keyCode: number, mods: Partial<KeyboardEvent> = {}) {
  return new KeyboardEvent('keydown', { keyCode, ...mods } as KeyboardEventInit)
}

describe('shortcuts', () => {
  it('c creates a note', () => {
    expect(shortcuts.global.newNote(key(constants.keyCodes.create))).toBe(true)
  })

  it('Cmd+C is left to the browser for copying', () => {
    expect(shortcuts.global.newNote(key(constants.keyCodes.create, { metaKey: true }))).toBe(false)
  })

  it('Ctrl+A accepts a dialog; Cmd+A stays native select-all', () => {
    expect(isAcceptChord(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }))).toBe(true)
    expect(isAcceptChord(new KeyboardEvent('keydown', { key: 'a', metaKey: true }))).toBe(false)
    expect(isAcceptChord(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, metaKey: true }))).toBe(false)
  })

  it('Cmd+J does not move through the list', () => {
    expect(shortcuts.noteList.next(key(constants.keyCodes.listNext, { metaKey: true }))).toBe(false)
  })
})

afterEach(cleanup)

function Registers({ scope }: { scope: string | null }) {
  useKeyboardShortcuts(scope, () => false)
  return null
}

function Scopes() {
  return <div data-testid="scopes">{Array.from(useKeyboardScopes()).join(',')}</div>
}

describe('useKeyboardShortcuts', () => {
  it('registers no scope for a null scope (#352)', () => {
    render(
      <KeyboardProvider>
        <Registers scope={null} />
        <Registers scope={constants.keyboardScopes.FLIP} />
        <Scopes />
      </KeyboardProvider>
    )
    expect(screen.getByTestId('scopes').textContent).toBe(constants.keyboardScopes.FLIP)
  })
})

describe('Escape stand-ins (#340)', () => {
  it('Ctrl+. and Ctrl+[ count as Escape; Cmd+. and plain [ do not', () => {
    expect(isEscapeAlias(new KeyboardEvent('keydown', { key: '.', ctrlKey: true }))).toBe(true)
    expect(isEscapeAlias(new KeyboardEvent('keydown', { key: '[', ctrlKey: true }))).toBe(true)
    expect(isEscapeAlias(new KeyboardEvent('keydown', { key: '.' }))).toBe(false)
    expect(isEscapeAlias(new KeyboardEvent('keydown', { key: '[' }))).toBe(false)
    expect(isEscapeAlias(new KeyboardEvent('keydown', { key: '.', metaKey: true }))).toBe(false)
    expect(isEscapeAlias(new KeyboardEvent('keydown', { key: '.', ctrlKey: true, shiftKey: true }))).toBe(false)
  })

  it('reaches shortcut handlers and a field as an Escape keypress', () => {
    const seen: string[] = []
    function EscHandler() {
      useKeyboardShortcuts(constants.keyboardScopes.GLOBAL, (e) => {
        if (shortcuts.searchBar.close(e)) { seen.push('shortcut'); return true }
        return false
      })
      return null
    }
    render(
      <KeyboardProvider>
        <EscHandler />
        <input data-testid="field" onKeyDown={(e) => { if (e.key === 'Escape') seen.push('field') }} />
      </KeyboardProvider>
    )
    fireEvent.keyDown(screen.getByTestId('field'), { key: '[', code: 'BracketLeft', ctrlKey: true })
    expect(seen).toEqual(['field', 'shortcut'])
  })
})

import HelpOverlay from '../HelpOverlay'
import registryJson from '../../shortcuts.json'
import siteRegistryJson from '../shortcutRegistry.json'

// Registry conformance (#457): every binding registered for the
// web surface exists as a matcher doing the registered chord;
// help shows the registered chords. shortcuts.json is the source.
const registry: any = registryJson
const webBindings = registry.bindings.filter(
  (b: any) => b.apps.includes('commonplace') || b.apps.includes('commonplace-web')
)

const KEYCODES: Record<string, number> = {
  escape: 27, return: 13, left: 37, right: 39, '/': 191, '[': 219, ']': 221, '.': 190,
}
function chordEvent(chord: string): KeyboardEvent {
  const parts = chord.split('+')
  const k = parts[parts.length - 1]
  const keyCode = KEYCODES[k] ?? k.toUpperCase().charCodeAt(0)
  const ev = new KeyboardEvent('keydown', {
    key: k === 'return' ? 'Enter' : k === 'escape' ? 'Escape' : k,
    ctrlKey: parts.includes('ctrl'),
    metaKey: parts.includes('cmd'),
    shiftKey: parts.includes('shift'),
    altKey: parts.includes('alt'),
  } as KeyboardEventInit)
  Object.defineProperty(ev, 'keyCode', { get: () => keyCode })
  return ev
}

type Matcher = (e: KeyboardEvent) => boolean
const MATCHERS: Record<string, Matcher> = {
  'quickbar.toggle': shortcuts.global.toggleSearchBar,
  'quickbar.open': shortcuts.global.search,
  'appnav.toggle': shortcuts.global.toggleAppNav,
  'help.toggle|shift+/': shortcuts.global.help,
  'help.toggle|ctrl+/': shortcuts.global.toggleHelp,
  'dialog.accept': isAcceptChord,
  'nav.home': shortcuts.global.home,
  'item.create': shortcuts.global.newNote,
  'view.full': shortcuts.global.viewFull,
  'view.slim': shortcuts.global.viewSlim,
  'view.grid': shortcuts.global.viewGrid,
  'view.tile': shortcuts.global.viewTile,
  escape: shortcuts.searchBar.close,
  'search.quick': shortcuts.global.quickSearch,
  'list.next': shortcuts.noteList.next,
  'list.prev': shortcuts.noteList.prev,
  'item.open': shortcuts.noteList.select,
  'item.edit|e': shortcuts.noteList.editKey,
  'item.edit|ctrl+e': shortcuts.noteList.edit,
  'item.openPage': shortcuts.noteList.open,
  'select.toggle': shortcuts.noteList.toggleSelect,
  'select.all': shortcuts.noteList.selectAll,
  'item.delete': shortcuts.noteList.deleteSelected,
  'item.copy': shortcuts.noteList.copySelected,
  'page.prev': shortcuts.noteList.prevPage,
  'page.next': shortcuts.noteList.nextPage,
  'assign.container': shortcuts.noteList.editPiles,
  'jump.container': shortcuts.noteList.jumpPile,
  'assign.tags': shortcuts.noteList.editIdeas,
  'item.link': shortcuts.note.editLinks,
  'item.starOrSuggest': shortcuts.note.star,
  'edit.save': shortcuts.note.save,
  'item.createInContext': shortcuts.entity.newNote,
  'form.submit': shortcuts.form.submit,
  'review.fast': shortcuts.flip.fast,
  'review.med': shortcuts.flip.med,
  'review.slow': shortcuts.flip.slow,
  'review.next': shortcuts.flip.next,
  'review.prev': shortcuts.flip.prev,
  'review.dealAgain': shortcuts.flip.dealAgain,
  'maintenance.dryRun': shortcuts.entity.maintenanceDryRun,
  'maintenance.run': shortcuts.entity.maintenanceRun,
  'entity.viewNotes': shortcuts.entity.viewNotes,
  'entity.narrow': shortcuts.entity.narrow,
  'entity.read': shortcuts.entity.read,
  'entity.import': shortcuts.entity.importNotes,
  'entity.back': shortcuts.entity.back,
  'image.upload|entity_page|ctrl+u': shortcuts.entity.uploadImages,
  'image.upload|edit|ctrl+u': shortcuts.note.upload,
  'assign.work': shortcuts.noteList.addWork,
  'assign.author': shortcuts.noteList.addAuthor,
  'item.ocr|list|ctrl+r': shortcuts.noteList.ocrSelected,
  'item.ocr|edit|ctrl+r': shortcuts.note.ocr,
  'edit.format': shortcuts.note.format,
  'image.besideText': shortcuts.note.toggleImage,
  'image.prev|edit|ctrl+j': shortcuts.note.prevImage,
  'image.next|edit|ctrl+k': shortcuts.note.nextImage,
  'image.prev|selected|left': shortcuts.note.prevImageKey,
  'image.next|selected|right': shortcuts.note.nextImageKey,
  'edit.toggleFields': shortcuts.note.toggleFields,
  'item.showMore': shortcuts.note.more,
  'image.zoom': shortcuts.note.zoom,
  'edit.bulletList': shortcuts.writing.bulletList,
}

describe('registry conformance (#457)', () => {
  it('site registry copy matches the canonical registry (#455)', () => {
    expect(siteRegistryJson).toEqual(registryJson)
  })

  it('every web-registered binding has a matcher for its chord', () => {
    expect(webBindings.length).toBeGreaterThanOrEqual(60)
    for (const b of webBindings) {
      // Edition bindings are handled in Edition.tsx, not KeyboardContext.
      if (b.scope === 'edition') continue
      if (b.concept === 'escape' && (b.chord === 'ctrl+.' || b.chord === 'ctrl+[')) {
        expect(isEscapeAlias(chordEvent(b.chord)), b.chord).toBe(true)
        continue
      }
      const matcher =
        MATCHERS[`${b.concept}|${b.scope}|${b.chord}`] ??
        MATCHERS[`${b.concept}|${b.chord}`] ??
        MATCHERS[b.concept]
      expect(matcher, `no web matcher for ${b.scope} ${b.chord} (${b.concept})`).toBeTypeOf('function')
      expect(matcher(chordEvent(b.chord)), `${b.scope} ${b.chord} (${b.concept})`).toBe(true)
    }
  })

  it('Ctrl+O is the app quick bar, Ctrl+Shift+O is app navigation', () => {
    expect(shortcuts.global.toggleSearchBar(chordEvent('ctrl+o'))).toBe(true)
    expect(shortcuts.global.toggleSearchBar(chordEvent('ctrl+shift+o'))).toBe(false)
    expect(shortcuts.global.toggleAppNav(chordEvent('ctrl+shift+o'))).toBe(true)
    expect(shortcuts.global.toggleAppNav(chordEvent('ctrl+o'))).toBe(false)
    expect(shortcuts.global.toggleAppNav(chordEvent('cmd+shift+o'))).toBe(false)
    expect(shortcuts.global.toggleSearchBar(chordEvent('cmd+o'))).toBe(false)
  })

  it('Ctrl+K is quick search; Cmd+K, plain k and Shift+K are not', () => {
    expect(shortcuts.global.quickSearch(chordEvent('ctrl+k'))).toBe(true)
    expect(shortcuts.global.quickSearch(chordEvent('cmd+k'))).toBe(false)
    expect(shortcuts.global.quickSearch(chordEvent('k'))).toBe(false)
    expect(shortcuts.global.quickSearch(chordEvent('ctrl+shift+k'))).toBe(false)
  })

  it('plain p edits piles, Ctrl+P jumps (entity and list)', () => {
    expect(shortcuts.entity.editPiles(chordEvent('p'))).toBe(true)
    expect(shortcuts.entity.jumpPile(chordEvent('ctrl+p'))).toBe(true)
    expect(shortcuts.entity.editPiles(chordEvent('ctrl+p'))).toBe(false)
    expect(shortcuts.noteList.editPiles(chordEvent('p'))).toBe(true)
    expect(shortcuts.noteList.jumpPile(chordEvent('ctrl+p'))).toBe(true)
    expect(shortcuts.noteList.addPile(chordEvent('p'))).toBe(true)
  })

  it('help shows every web-registered chord (maintenance + form submit aside)', () => {
    const scopes = constants.keyboardScopes
    const contexts: any[] = [
      { activeScopes: new Set([scopes.GLOBAL]) },
      { activeScopes: new Set([scopes.ENTITY_PAGE]), entityPage: 'Entity' },
      { activeScopes: new Set([scopes.NOTE_LIST]), viewMode: constants.view_modes.FULL },
      { activeScopes: new Set([scopes.NOTE_LIST]), viewMode: constants.view_modes.SLIM },
      { activeScopes: new Set([scopes.FLIP]) },
      { activeScopes: new Set(), noteMode: constants.note_modes.SELECTED },
      { activeScopes: new Set(), noteMode: constants.note_modes.EDIT },
    ]
    const tokens = new Set<string>()
    for (const ctx of contexts) {
      const { container, unmount } = render(
        <HelpOverlay isVisible={true} onClose={() => {}} currentContext={ctx} />
      )
      container.querySelectorAll('kbd').forEach((el) => {
        for (const t of (el.textContent ?? '').split(/\s+\/\s+|\s+or\s+/)) {
          if (t.trim()) tokens.add(t.trim())
        }
      })
      unmount()
    }
    const displayOf = (b: any): string => {
      if (b.display) return b.display
      const special: Record<string, string> = {
        'shift+8': '*', 'shift+3': '#', escape: 'Escape', return: 'Enter',
        'ctrl+k': 'Ctrl+K',
      }
      if (special[b.chord]) return special[b.chord]
      return b.chord
        .split('+')
        .map((p: string) =>
          p === 'ctrl' ? 'Ctrl' : p === 'shift' ? 'Shift' : p === 'cmd' ? 'Cmd'
            : p.length === 1 ? p.toUpperCase() : p)
        .join('+')
        .replace(/^([A-Z])$/, (s: string) => s.toLowerCase())
    }
    for (const b of webBindings) {
      // Maintenance keys are deliberately unlisted; form submit
      // is labeled on its buttons, not in the overlay.
      if (b.concept.startsWith('maintenance.') || b.concept === 'form.submit') continue
      // Edition has its own help table in Edition.tsx.
      if (b.scope === 'edition') continue
      const d = displayOf(b)
      expect(tokens.has(d), `help missing ${d} (${b.scope} ${b.chord} ${b.concept})`).toBe(true)
    }
  })

  it('one ? list shows every web shortcut, Universal first, Edition included (#596)', () => {
    const { container } = render(
      <HelpOverlay
        isVisible={true}
        onClose={() => {}}
        currentContext={{ activeScopes: new Set([constants.keyboardScopes.GLOBAL]) }}
      />
    )
    const titles = [...container.querySelectorAll('.help-section h3')].map((el) => el.textContent)
    expect(titles[0]).toBe('Universal')
    expect(titles).toContain('Edition')
    const tokens = new Set<string>()
    container.querySelectorAll('kbd').forEach((el) => {
      for (const t of (el.textContent ?? '').split(/\s+\/\s+|\s+or\s+/)) {
        if (!t.trim()) continue
        tokens.add(t.trim())
        // A range display (Edition's 1-8) covers each digit in it.
        const range = t.trim().match(/^(\d)–(\d)$/)
        if (range) for (let d = +range[1]; d <= +range[2]; d++) tokens.add(String(d))
      }
    })
    const displayOf = (b: any): string => {
      if (b.display) return b.display
      const special: Record<string, string> = {
        'shift+8': '*', 'shift+3': '#', escape: 'Escape', return: 'Enter', 'ctrl+k': 'Ctrl+K',
      }
      if (special[b.chord]) return special[b.chord]
      return b.chord
        .split('+')
        .map((p: string) =>
          p === 'ctrl' ? 'Ctrl' : p === 'shift' ? 'Shift' : p === 'cmd' ? 'Cmd'
            : p.length === 1 ? p.toUpperCase() : p)
        .join('+')
        .replace(/^([A-Z])$/, (s: string) => s.toLowerCase())
    }
    for (const b of webBindings) {
      if (b.concept.startsWith('maintenance.') || b.concept === 'form.submit') continue
      const d = displayOf(b)
      expect(tokens.has(d), `one-list missing ${d} (${b.scope} ${b.chord} ${b.concept})`).toBe(true)
    }
  })
})

describe('input shield (#457, SHORTCUT_SYSTEM §4)', () => {
  it('plain keys type in fields; Ctrl+O, Ctrl+Shift+O and Ctrl+K reach handlers, Cmd+K does not', () => {
    const seen: string[] = []
    function Global() {
      useKeyboardShortcuts(constants.keyboardScopes.GLOBAL, (e) => {
        if (shortcuts.global.toggleSearchBar(e)) { seen.push('ctrl+o'); return true }
        if (shortcuts.global.toggleAppNav(e)) { seen.push('ctrl+shift+o'); return true }
        if (shortcuts.global.quickSearch(e)) { seen.push('quick'); return true }
        if (shortcuts.global.newNote(e)) { seen.push('c'); return true }
        if (shortcuts.global.home(e)) { seen.push('h'); return true }
        if (shortcuts.global.search(e)) { seen.push('/'); return true }
        if (shortcuts.global.help(e)) { seen.push('?'); return true }
        return false
      })
      return null
    }
    render(
      <KeyboardProvider>
        <Global />
        <input data-testid="input" />
        <textarea data-testid="textarea" />
        <div data-testid="editable" contentEditable suppressContentEditableWarning />
      </KeyboardProvider>
    )
    for (const id of ['input', 'textarea', 'editable']) {
      const el = screen.getByTestId(id)
      for (const [k, code] of [['c', 67], ['h', 72], ['/', 191]] as const) {
        fireEvent.keyDown(el, { key: k, keyCode: code })
      }
      fireEvent.keyDown(el, { key: '?', keyCode: 191, shiftKey: true })
    }
    expect(seen).toEqual([])

    const input = screen.getByTestId('input')
    fireEvent.keyDown(input, { key: 'o', keyCode: 79, ctrlKey: true })
    fireEvent.keyDown(input, { key: 'O', keyCode: 79, ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(input, { key: 'k', keyCode: 75, metaKey: true })
    fireEvent.keyDown(input, { key: 'k', keyCode: 75, ctrlKey: true })
    expect(seen).toEqual(['ctrl+o', 'ctrl+shift+o', 'quick'])
  })
})
