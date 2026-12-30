import registryJson from './shortcutRegistry.json'

// Help overlay: the one big keyboard shortcut list (#596),
// rendered from the canonical registry (#455):
// shortcutRegistry.json is a byte-identical copy of the
// repo-root shortcuts.json, kept in sync by
// scripts/gen-shortcuts-md.py because the site image build
// context is site/ only. Chords, scopes, and which bindings
// exist on the web surface come from the registry; this file
// only supplies the human label per concept. A binding not in
// the registry does not appear here, and every registered web
// binding appears exactly in its scope's section: Universal
// (global) first, then by page/view. Edition renders these
// same sections instead of a hand-kept table.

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
  'edition.next': 'Next story',
  'edition.prev': 'Previous story',
  'edition.read': 'Read in Read Later',
  'edition.email': 'Email',
  'edition.looseEnds': 'Send to Loose Ends',
  'edition.readLater': 'Read later',
  'edition.markRead': 'Mark read',
  'edition.showRead': 'Show / hide read',
  'edition.coverage': 'Other outlets covering this story',
  'edition.thumbUp': 'More like this',
  'edition.thumbDown': 'Less like this',
  'edit.bulletList': 'Bullet list on/off (selected lines)',
  'edition.section': 'Jump to section (plain digit, no Cmd/Ctrl)',
  'edition.back': 'Escape / close',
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
// and form submit is labeled on its buttons, not here. A range
// display (Edition's 1-8) covers its whole chord group.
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
  return [...byConcept.entries()].map(([concept, group]) => {
    const range = group.find((b) => b.display?.includes('–'))
    return {
      key: range?.display ?? group.map(displayChord).join(' or '),
      action: LABEL_OVERRIDES[`${scope}|${concept}`] ?? LABELS[concept] ?? concept,
    }
  })
}

export interface ShortcutSection {
  title: string
  shortcuts: ShortcutRow[]
}

// The one big list (#596): Universal first, then one section
// per page/view scope. Every web surface (Commonplace, Read
// Later, Timer, Edition, Writing) opens this same list with ?;
// Edition renders these sections in its own help dialog rather
// than keeping a separate hand-written table.
export function allShortcutSections(): ShortcutSection[] {
  return [
    { title: 'Universal', shortcuts: rowsForScope('global') },
    { title: 'Note List', shortcuts: rowsForScope('list') },
    { title: 'Selected Note', shortcuts: rowsForScope('selected') },
    { title: 'Note Editing', shortcuts: rowsForScope('edit') },
    { title: 'Entity Page', shortcuts: rowsForScope('entity_page') },
    { title: 'Flip', shortcuts: rowsForScope('review') },
    { title: 'Edition', shortcuts: rowsForScope('edition') },
    { title: 'Writing', shortcuts: rowsForScope('writing') },
  ]
}

function HelpOverlay({ isVisible, onClose }: any) {
  if (!isVisible) return null

  const sections = allShortcutSections()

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
