import { useState } from 'react'
import { useNavigate } from 'react-router'
import Autocomplete from './Autocomplete'
import * as db from './Database'
import * as constants from './constants'
import { useKeyboardShortcuts, shortcuts } from './KeyboardContext'
import { NO_AUTOFILL, retiredNickMessage } from './utils'
import { normalizeAuthorName } from './authorSynonyms'
import {
  currentQuickBarProperty,
  filterQuickBarProperties,
  quickBarPropertyUrl,
} from './quickBarProperties'

// A nick is a type letter (note, work, idea, pile) and six digits.
const NICK_PATTERN = /^[nwipa]\d{6}$/

// Where an entity pick or exact match lands. `scan` is a work
// action, not a page of its own: the work page opens its scan
// flow (in-progress review, else the page picker).
export function entityDestinationForModifier(modifier: string, id: string): string {
  return modifier === constants.modifiers.scan ? `/work/${id}?scan=1` : `/${modifier}/${id}`
}

const normalizedTitlePart = (value: string) =>
  value.trim().toLowerCase().replace(/[?.!"']+$/, '')

// Full-title exact match first; then an exact author synonym (the
// author's other name opens the same record); then a unique exact
// subtitle after a colon ("what went wrong" → "Israel: What Went
// Wrong?"), which is how the work is naturally named. An
// ambiguous subtitle never guesses.
export function quickBarExactMatch(options: any[], text: string) {
  const wanted = normalizedTitlePart(text || '')
  if (!wanted) return undefined
  const fullMatch = options.find(
    (item: any) => normalizedTitlePart(item?.name ?? '') === wanted
  )
  if (fullMatch) return fullMatch._id || fullMatch.id

  const synonymMatch = options.find((item: any) =>
    (item?.synonyms ?? []).some(
      (s: string) => normalizeAuthorName(s) === normalizeAuthorName(text || '')
    )
  )
  if (synonymMatch) return synonymMatch._id || synonymMatch.id

  const subtitleMatches = options.filter((item: any) => {
    const name = item?.name ?? ''
    const colon = name.indexOf(':')
    return colon >= 0 && normalizedTitlePart(name.slice(colon + 1)) === wanted
  })
  if (subtitleMatches.length !== 1) return undefined
  return subtitleMatches[0]._id || subtitleMatches[0].id
}

// Which entity modifier typed text switches into, if any, and
// what text carries over. Exact modifier words switch at once,
// except "read": it is also the first word of the "read later"
// property, so switching on "read" (or "read ") would swallow
// that property before its name can be typed or matched. "read"
// stays in the property filter while the text could still become
// "read later"; once it diverges ("read Dune", "read Lapham"),
// it is the read-a-work modifier with the rest carried over.
export function quickBarModifierForText(
  rawText: string
): { modifier: string; typedText: string } | null {
  const text = (rawText || '').toLowerCase()
  if (text.startsWith(constants.modifiers.read + ' ')) {
    const rest = rawText.slice(constants.modifiers.read.length + 1)
    if (!rest || 'later'.startsWith(rest.toLowerCase())) return null
    return { modifier: constants.modifiers.read, typedText: rest }
  }
  switch (text) {
    case constants.modifiers.auth:
    case constants.modifiers.find:
    case constants.modifiers.idea:
    case constants.modifiers.list:
    case constants.modifiers.note:
    case constants.modifiers.pile:
    case constants.modifiers.work:
    case constants.modifiers.scan:
      return { modifier: text, typedText: '' }
  }
  return null
}

// Two modes, one overlay: 'app' is this app's quick bar
// (Ctrl+O: search, modifiers, nicks, commands); 'apps' is
// quick app navigation (Ctrl+Shift+O: the twelve surfaces only,
// no search or commands).
function SearchBar(props: any) {
  const appNav = props.mode === 'apps'
  const [modifier, setModifier] = useState('')
  const [typedText, setTypedText] = useState('')
  const [searchError, setSearchError] = useState('')
  // Arrow-key selection into the property list; -1 = none, so
  // plain Enter keeps its search/command meaning until the user
  // arrows onto a property (or types its exact name).
  const [propertyIndex, setPropertyIndex] = useState(-1)
  const navigate = useNavigate()

  const properties = appNav ? filterQuickBarProperties(typedText) : []
  const currentProperty = currentQuickBarProperty(window.location.pathname)
  const chosenProperty = () =>
    properties[propertyIndex] ||
    properties.find(
      (property) => property.name === typedText.trim().toLowerCase()
    ) ||
    // Typed text with no exact match still navigates: Enter
    // takes the first surface the filter leaves. Empty text
    // never guesses.
    (typedText.trim() ? properties[0] : undefined)
  const goToProperty = (background: boolean) => {
    const property = chosenProperty()
    if (!property) return false
    const url = quickBarPropertyUrl(property, window.location)
    if (background) window.open(url, '_blank')
    else window.location.assign(url)
    return true
  }
  const movePropertySelection = (delta: number) => {
    if (!properties.length) return
    setPropertyIndex((index) =>
      index < 0
        ? delta > 0
          ? 0
          : properties.length - 1
        : (index + delta + properties.length) % properties.length
    )
  }
  // Arrows and Ctrl+Enter are handled on the input itself:
  // the global keyboard shield does not pass plain arrows out of
  // a text field.
  const handlePropertyKeys = (event: any) => {
    if (!appNav) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      movePropertySelection(event.key === 'ArrowDown' ? 1 : -1)
    } else if (
      event.key === 'Enter' &&
      event.ctrlKey &&
      !event.metaKey &&
      goToProperty(true)
    ) {
      event.preventDefault()
    }
  }

  // With an entity modifier ("idea Stoic"), Enter opens the record whose
  // name matches exactly; otherwise it searches that category. Tab still
  // moves into the suggestions to pick one.
  const openOrSearchEntity = async (currentModifier: string, rawText: string) => {
    const text = (rawText || '').trim()
    const dbType = modifierToDbTypes(currentModifier)
    if (!text || !dbType) return
    try {
      const response = await db.getSuggestions(dbType, text)
      const options = response?.data?.data || []
      const id = quickBarExactMatch(options, text)
      props.beforeNavigate()
      if (id) {
        navigate(entityDestinationForModifier(currentModifier, id))
      } else {
        navigate('/find/' + encodeURIComponent(text) + '/' + findCategory(dbType))
      }
    } catch (error: any) {
      console.error('Error fetching suggestions', error)
    }
  }

  const handleExecute = async () => {
    const currentModifier = modifier
    const currentText = typedText
    const normalizedText = (currentText || '').trim().toLowerCase()

    // Create new note
    if (currentModifier === constants.modifiers.note) {
      setModifier('')
      try {
        const response = await db.createNewNoteFromTitle(currentText)
        const noteId = response?.data?._id
        if (!noteId) {
          console.error('Create note response missing id', response)
          return
        }
        props.beforeNavigate()
        navigate('/note/' + noteId + '/edit')
      } catch (error: any) {
        console.error('Error creating note', error)
      }
      return
    }

    // Find/search
    if (currentModifier === constants.modifiers.find) {
      const search = (currentText || '').trim()
      if (!search) return
      setTypedText('')
      props.beforeNavigate()
      navigate('/find/' + encodeURIComponent(search))
      return
    }

    // Logout command
    if (!currentModifier && normalizedText === 'logout') {
      setTypedText('')
      props.beforeNavigate()
      if (props.onLogout) await props.onLogout()
      return
    }

    // Time-log phrases go straight to the log (#420)
    if (!currentModifier && [constants.modifiers.time, 'writing time', 'reading time', 'time log'].includes(currentText)) {
      setTypedText('')
      props.beforeNavigate()
      navigate('/time')
      return
    }

    // Direct navigation commands
    if (
      !currentModifier &&
      [constants.modifiers.flip, constants.modifiers.file, constants.modifiers.home, constants.modifiers.load, constants.modifiers.maintenance].includes(currentText)
    ) {
      let destination = currentText
      if (currentText === constants.modifiers.home) {
        destination = ''
      }
      setTypedText('')
      props.beforeNavigate()
      navigate('/' + destination)
      return
    }

    // List piles
    if (currentModifier === constants.modifiers.list && (normalizedText === constants.modifiers.pile || normalizedText === 'piles')) {
      setTypedText('')
      props.beforeNavigate()
      navigate('/piles')
      return
    }

    // View mode commands
    if ([constants.modifiers.slim, constants.modifiers.full, constants.modifiers.grid, constants.modifiers.tile].includes(currentText)) {
      const command = currentText
      setTypedText('')
      props.beforeNavigate()
      switch (command) {
        case constants.modifiers.slim:
          props.setView(constants.view_modes.SLIM)
          break
        case constants.modifiers.full:
          props.setView(constants.view_modes.FULL)
          break
        case constants.modifiers.grid:
          props.setView(constants.view_modes.GRID)
          break
        case constants.modifiers.tile:
          props.setView(constants.view_modes.TILE)
          break
      }
      return
    }

    // Entity navigation by name
    if (modifierToDbTypes(currentModifier)) {
      await openOrSearchEntity(currentModifier, currentText)
      return
    }

    const text = (currentText || '').trim()
    if (!text) {
      return
    }

    // Anything that isn't a nick runs a search (#307).
    if (!NICK_PATTERN.test(text)) {
      setTypedText('')
      props.beforeNavigate()
      navigate('/find/' + encodeURIComponent(text))
      return
    }

    // Nick lookup
    try {
      const nickResponse = await db.getNick(text)
      const nickData = nickResponse?.data?.data
      if (!nickData) {
        setSearchError('Nick not found')
        return
      }
      if (nickData.retired) {
        setSearchError(retiredNickMessage(text, nickData))
        return
      }
      props.beforeNavigate()
      switch (nickData.key?.charAt(0)) {
        case 'n':
          navigate('/note/' + nickData.note)
          return
        case 'w':
          navigate('/work/' + nickData.work)
          return
        case 'i':
          navigate('/idea/' + nickData.idea)
          return
        case 'p':
          navigate('/pile/' + nickData.pile)
          return
        case 'a':
          navigate('/auth/' + nickData.auth)
          return
        default:
          setSearchError('Nick not found')
      }
    } catch (error: any) {
      console.error('Error fetching nick', error)
      setSearchError('Nick not found')
    }
  }

  // Section 2: Search Bar keyboard shortcuts
  useKeyboardShortcuts(
    constants.keyboardScopes.SEARCH_BAR,
    (event: any) => {
      const target = event.target as HTMLElement | null
      const isAutocompleteOption = target?.tagName === 'BUTTON' &&
        target?.classList?.contains('option')

      // Section 2.1: Navigation - Backspace to go back
      if (
        shortcuts.searchBar.back(event) &&
        modifier &&
        typedText === '' &&
        !shouldShowAutocomplete()
      ) {
        setTypedText(modifier)
        setModifier('')
        return true
      }

      // Close search bar with Escape
      if (shortcuts.searchBar.close(event)) {
        if (props.onClose) props.onClose()
        return true
      }

      // Section 2.2: Execution - Enter to execute. An
      // arrow-chosen property (or its exact name) navigates;
      // anything else keeps the search/command behaviour.
      if (shortcuts.searchBar.execute(event) && !isAutocompleteOption) {
        if (appNav) {
          goToProperty(false)
          return true
        }
        void handleExecute()
        return true
      }

      return false
    },
    [modifier, typedText, propertyIndex]
  )

  const handleTextChange = (input: any) => {
    setSearchError('')
    setPropertyIndex(-1)
    setTypedText(input.target.value)
    if (!appNav && !modifier) {
      const switched = quickBarModifierForText(input.target.value)
      if (switched) {
        setModifier(switched.modifier)
        setTypedText(switched.typedText)
      }
    }
  }

  const handleUpdate = (id: any) => {
    switch (modifier) {
      case constants.modifiers.auth:
      case constants.modifiers.idea:
      case constants.modifiers.work:
      case constants.modifiers.pile:
      case constants.modifiers.read:
      case constants.modifiers.scan:
        props.beforeNavigate()
        navigate(entityDestinationForModifier(modifier, id))
        return
    }

    return
  }

  const getSuggestions = (type: any, val: any) => {
    var dbType = modifierToDbTypes(modifier)
    if (dbType) {
      return db.getSuggestions(dbType, val)
    }

    return null
  }

  const handleCreate = async (typedValue: any) => {
    const dbType = modifierToDbTypes(modifier)
    if (!dbType) return
    try {
      const newRecord = await db.createRecord(dbType, typedValue)
      const newId = newRecord?.data?.data?._id
      if (!newId) {
        console.error('Create record response missing id', newRecord)
        return
      }
      props.beforeNavigate()
      navigate(
        modifier === constants.modifiers.scan
          ? entityDestinationForModifier(modifier, newId)
          : '/' + dbType + '/' + newId
      )
    } catch (error: any) {
      console.error('Error creating record', error)
    }
  }

  const modifierToDbTypes = (modifier: any) => {
    switch (modifier) {
      case constants.modifiers.auth:
        return db.types.auth
      case constants.modifiers.idea:
        return db.types.idea
      case constants.modifiers.work:
      case constants.modifiers.read:
      case constants.modifiers.scan:
        return db.types.work
      case constants.modifiers.pile:
        return db.types.pile
    }

    return null
  }

  // Category names used by /find/:search/:category.
  const findCategory = (dbType: string) =>
    dbType === db.types.note ? 'notes' : dbType

  const handleEscape = () => {
    setTypedText(modifier)
    setModifier('')
  }

  const shouldShowAutocomplete = () => {
    switch (modifier) {
      case constants.modifiers.auth:
      case constants.modifiers.idea:
      case constants.modifiers.work:
      case constants.modifiers.read:
      case constants.modifiers.scan:
      case constants.modifiers.pile:
        return true
    }

    return false
  }

  // Option-list heading and create-row wording per entity
  // modifier, e.g. AUTHORS / "Create author 'mark'".
  const groupForModifier = (value: string) => {
    switch (value) {
      case constants.modifiers.auth:
        return { group: 'Authors', singular: 'author' }
      case constants.modifiers.idea:
        return { group: 'Ideas', singular: 'idea' }
      case constants.modifiers.work:
      case constants.modifiers.read:
      case constants.modifiers.scan:
        return { group: 'Works', singular: 'work' }
      case constants.modifiers.pile:
        return { group: 'Piles', singular: 'pile' }
    }
    return null
  }

  var showAutocomplete = shouldShowAutocomplete()
  const group = groupForModifier(modifier)
  const modifierChip = modifier.length ? (
    <div className="search-bar current-modifier">{modifier}</div>
  ) : null
  const closeButton = props.onClose ? (
    <button
      type="button"
      className="search-bar-close"
      title={appNav ? 'Close app navigation (Esc)' : 'Close search (Esc)'}
      aria-label={appNav ? 'Close app navigation' : 'Close search'}
      onClick={props.onClose}
    >×</button>
  ) : null
  return (
    <div className="search-bar container">
      {showAutocomplete ? (
        <Autocomplete
          inputName="searchBar"
          className="search-bar"
          defaultValue={typedText || ''}
          onSelect={handleUpdate}
          optionHref={(item: any) =>
            entityDestinationForModifier(modifier, item._id || item.id)
          }
          getSuggestions={getSuggestions}
          handleNewSelect={handleCreate}
          onEnter={(text: string) => void openOrSearchEntity(modifier, text)}
          escape={handleEscape}
          onClose={props.onClose}
          groupLabel={group?.group}
          createLabel={
            group
              ? (text: string) => `Create ${group.singular} '${text}'`
              : undefined
          }
          headerPrefix={modifierChip}
          headerSuffix={closeButton}
        />
      ) : (
        <div className="search-bar header-row">
          {modifierChip}
          <input
            className="search-bar search-box"
            data-allow-shortcuts="true"
            aria-label={appNav ? 'Go to app' : 'Go to'}
            placeholder={appNav ? 'Go to app…' : 'Go to…'}
            autoFocus
            onKeyDown={handlePropertyKeys}
            value={typedText}
            onChange={(event: any) => handleTextChange(event)}
            {...NO_AUTOFILL}
          ></input>
          {closeButton}
        </div>
      )}
      {properties.length ? (
        <nav
          className="quickbar-properties"
          aria-label="Go to app"
          onKeyDown={handlePropertyKeys}
        >
          {properties.map((property, index) => (
            <a
              key={property.name}
              className={
                'quickbar-property' +
                (index === propertyIndex ? ' selected' : '') +
                (property.name === currentProperty ? ' current' : '')
              }
              href={quickBarPropertyUrl(property, window.location)}
              aria-current={
                property.name === currentProperty ? 'page' : undefined
              }
              onMouseEnter={() => setPropertyIndex(index)}
            >
              {property.name}
            </a>
          ))}
        </nav>
      ) : null}
      {searchError && <div className="search-bar-error">{searchError}</div>}
    </div>
  )
}

export default SearchBar
