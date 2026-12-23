import * as constants from './constants'
import registryJson from './shortcutRegistry.json'

// Help overlay: context-sensitive keyboard shortcuts, rendered
// from the canonical registry (#455): shortcutRegistry.json is
// a byte-identical copy of the repo-root shortcuts.json, kept
// in sync by scripts/gen-shortcuts-md.py because the site
// image build context is site/ only. Chords, scopes, and which bindings exist on the web
// surface come from the registry; this file only supplies the
// human label per concept and which registry scopes each
// context shows. A binding not in the registry does not appear
// here. The one exception is the Search Bar section: Enter /
// Backspace / Escape inside that field are field keys, not
// registered bindings.

interface Binding {
  apps: string[]
  chord: string
  concept: string
  display?: string
  scope: string
}

const registry = registryJson as unknown as { bindings: Binding[] }
const webBindings = registry.bindings.filter(
  (b) => b.apps.includes('commonplace') || b.apps.includes('commonplace-web')
)

// Human label per concept. Scope-specific overrides live in
// LABEL_OVERRIDES keyed by `${scope}|${concept}`.
const LABELS: Record<string, string> = {
  'quickbar.toggle': 'Search',
  'quickbar.open': 'Search',
  'appnav.toggle': 'Go to app',
  'help.toggle': 'Toggle this help',
  'dialog.accept': 'Accept dialog',
  'nav.home': 'Home',
  'item.create': 'Create a note',
  'theme.cycle': 'Day / night / system',
  'view.full': 'Full view',
  'view.slim': 'Slim view',
  'view.grid': 'Grid view',
  'view.tile': 'Tile view',
  escape: 'Escape / close',
  'search.quick': 'Quick search',
  'list.next': 'Next note',
  'list.prev': 'Previous note',
  'item.open': 'Select note (again: open it)',
  'item.edit': 'Edit note',
  'item.openPage': 'Open selected note',
  'select.toggle': 'Select focused note',
  'select.all': 'Select all / none',
  'item.delete': 'Delete (asks first)',
  'item.copy': 'Copy as list',
  'page.prev': 'Previous page',
  'page.next': 'Next page',
  'assign.container': 'Edit piles',
  'assign.tags': 'Edit ideas',
  'assign.work': 'Add work',
  'assign.author': 'Add author',
  'item.link': 'Add link',
  'item.starOrSuggest': 'Star / unstar',
  'edit.save': 'Save changes',
  'item.createInContext': 'Create new note',
  'jump.container': 'Jump to first pile',
  'review.fast': 'See again fast',
  'review.med': 'See again medium',
  'review.slow': 'See again slow',
  'review.next': 'Next card (no rating)',
  'review.prev': 'Previous card',
  'review.dealAgain': 'Deal again (deck done)',
  'entity.viewNotes': 'View notes / all',
  'entity.narrow': 'Narrow (filter)',
  'entity.read': 'Read (work)',
  'entity.import': 'Import (work)',
  'entity.back': 'Back to author',
  'image.upload': 'Upload images',
  'item.ocr': 'Run OCR',
  'edit.format': 'Format text',
  'image.besideText': 'Image beside text (Esc closes)',
  'image.prev': 'Previous image',
  'image.next': 'Next image',
  'edit.toggleFields': 'Fewer / all fields',
  'item.showMore': 'Show more',
  'image.zoom': 'Zoom open image',
}

const LABEL_OVERRIDES: Record<string, string> = {
  'entity_page|item.edit': 'Edit details',
  'entity_page|assign.tags': 'Edit ideas (work)',
  'entity_page|image.upload': 'Upload images (work)',
  'list|item.ocr': 'OCR selected',
  'edit|item.starOrSuggest': 'Suggest title (AI)',
  'selected|item.copy': 'Copy nick',
  'selected|item.delete': 'Delete note',
}

function displayChord(b: Binding): string {
  if (b.display) return b.display
  const special: Record<string, string> = { escape: 'Escape', return: 'Enter' }
  if (special[b.chord]) return special[b.chord]
  return b.chord
    .split('+')
    .map((p) =>
      p === 'ctrl' ? 'Ctrl'
        : p === 'cmd' ? 'Cmd'
          : p === 'shift' ? 'Shift'
            : p === 'alt' ? 'Alt'
              : p.length === 1 ? p.toUpperCase()
                : p
    )
    .join('+')
    .replace(/^([A-Z])$/, (s) => s.toLowerCase())
}

interface ShortcutRow {
  key: string
  action: string
}

// Rows for one registry scope, grouped by concept (aliases of
// one concept share a row). Maintenance bindings stay unlisted
// and form submit is labeled on its buttons, not here.
function rowsForScope(scope: string, onlyConcepts?: string[]): ShortcutRow[] {
  const byConcept = new Map<string, Binding[]>()
  for (const b of webBindings) {
    if (b.scope !== scope) continue
    if (b.concept.startsWith('maintenance.') || b.concept === 'form.submit') continue
    if (onlyConcepts && !onlyConcepts.includes(b.concept)) continue
    const group = byConcept.get(b.concept) ?? []
    group.push(b)
    byConcept.set(b.concept, group)
  }
  return [...byConcept.entries()].map(([concept, group]) => ({
    key: group.map(displayChord).join(' or '),
    action: LABEL_OVERRIDES[`${scope}|${concept}`] ?? LABELS[concept] ?? concept,
  }))
}

// One concept's row from whichever scope registers it, for
// contexts that surface a binding outside its home scope.
function rowForConcept(concept: string, labelScope: string): ShortcutRow[] {
  const group = webBindings.filter((b) => b.concept === concept)
  if (!group.length) return []
  // Prefer the chords registered for the label scope's context:
  // entity rows show the selected-scope chord, not the plain
  // list key, when both exist.
  const preferred = group.filter((b) => b.scope === 'selected')
  const shown = labelScope === 'entity_page' && preferred.length ? preferred : group
  return [{
    key: shown.map(displayChord).join(' or '),
    action: LABEL_OVERRIDES[`${labelScope}|${concept}`] ?? LABELS[concept] ?? concept,
  }]
}

function HelpOverlay({ isVisible, onClose, currentContext }: any) {
  if (!isVisible) return null

  interface ShortcutSection {
    title: string
    shortcuts: ShortcutRow[]
  }

  const getContextualShortcuts = (): ShortcutSection[] => {
    const activeScopes: Set<string> = currentContext.activeScopes instanceof Set
      ? currentContext.activeScopes
      : new Set(currentContext.activeScopes || [])
    const hasScope = (scope: string) => activeScopes.has(scope)
    const sections: ShortcutSection[] = []

    sections.push({ title: 'Global', shortcuts: rowsForScope('global') })

    // Search bar context: field keys, not registered bindings.
    if (currentContext.searchBarOpen || hasScope(constants.keyboardScopes.SEARCH_BAR)) {
      sections.push({
        title: 'Search Bar',
        shortcuts: [
          { key: 'Enter', action: 'Execute command' },
          { key: 'Backspace', action: 'Go back (when empty)' },
          { key: 'Escape', action: 'Close search bar' },
        ],
      })
    }

    // Entity page context: entity_page scope plus the selected /
    // edit bindings that act on the entity from its page.
    if (currentContext.entityPage || hasScope(constants.keyboardScopes.ENTITY_PAGE) || hasScope(constants.keyboardScopes.ENTITY_EDIT)) {
      sections.push({
        title: `${currentContext.entityPage || 'Entity'} Page`,
        shortcuts: [
          ...rowForConcept('item.edit', 'entity_page'),
          ...rowForConcept('edit.save', 'entity_page'),
          ...rowForConcept('item.starOrSuggest', 'entity_page'),
          ...rowsForScope('entity_page'),
          ...rowForConcept('assign.container', 'entity_page'),
          ...rowForConcept('jump.container', 'entity_page'),
          ...rowForConcept('assign.tags', 'entity_page'),
          ...rowForConcept('item.delete', 'entity_page'),
        ],
      })
    }

    // Selecting notes (slim, grid, tile)
    if (
      currentContext.viewMode !== constants.view_modes.FULL &&
      !currentContext.searchBarOpen &&
      hasScope(constants.keyboardScopes.NOTE_LIST)
    ) {
      sections.push({
        title: 'Selecting Notes',
        shortcuts: [
          ...rowsForScope('list', [
            'select.toggle', 'select.all', 'item.delete',
            'assign.work', 'assign.author', 'item.ocr', 'item.copy',
            'page.prev', 'page.next',
          ]),
          ...rowForConcept('assign.tags', 'list'),
          ...rowForConcept('assign.container', 'list'),
        ],
      })
    }

    // Note list context (Full view only)
    if (
      currentContext.viewMode === constants.view_modes.FULL &&
      !currentContext.searchBarOpen &&
      hasScope(constants.keyboardScopes.NOTE_LIST)
    ) {
      sections.push({
        title: 'Note List (Full View)',
        shortcuts: [
          ...rowsForScope('list'),
          ...rowForConcept('assign.container', 'list'),
          ...rowForConcept('jump.container', 'list'),
        ],
      })
    }

    if (hasScope(constants.keyboardScopes.FLIP)) {
      sections.push({ title: 'Flip', shortcuts: rowsForScope('review') })
    }

    // Note editing / selected context
    if (currentContext.noteMode) {
      const shortcuts: ShortcutRow[] = []
      if (currentContext.noteMode === constants.note_modes.EDIT) {
        shortcuts.push(...rowsForScope('edit'))
        shortcuts.push(...rowForConcept('item.starOrSuggest', 'edit'))
      }
      if (currentContext.noteMode === constants.note_modes.EDIT_LINKS) {
        shortcuts.push({ key: 'Enter', action: 'Add link' })
      }
      if (currentContext.noteMode === constants.note_modes.SELECTED) {
        shortcuts.push(...rowsForScope('selected'))
        shortcuts.push(...rowForConcept('item.copy', 'selected'))
      }
      shortcuts.push(...rowForConcept('escape', 'edit'))
      sections.push({ title: 'Note Editing', shortcuts })
    }

    return sections
  }

  const sections = getContextualShortcuts()

  return (
    <div className="help-overlay" onClick={onClose}>
      <div className="help-overlay-content" onClick={(e: any) => e.stopPropagation()}>
        <div className="help-overlay-header">
          <h2>Keyboard Shortcuts</h2>
          <span className="help-overlay-hint">? or Esc to close</span>
          <button type="button" className="button" data-dialog-accept onClick={onClose} aria-label="Close (Ctrl+A)">×</button>
        </div>
        <div className="help-overlay-sections">
          {sections.map((section: any) => (
            <div key={section.title} className="help-section">
              <h3>{section.title}</h3>
              <table>
                <tbody>
                  {section.shortcuts.map((shortcut: any) => (
                    <tr key={shortcut.key + shortcut.action}>
                      <td className="help-key">
                        <kbd>{shortcut.key}</kbd>
                      </td>
                      <td className="help-action">{shortcut.action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default HelpOverlay
