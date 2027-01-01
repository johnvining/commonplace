import React from 'react'
import lightbulb from 'url:./icons/lightbulb.svg'
import loader from 'url:./icons/loader.svg'
import * as constants from './constants'
import { isPlainLeftClick, yearsLabel, NO_AUTOFILL } from './utils'
import { isExactAuthorLabel, matchedSynonym, normalizeAuthorName } from './authorSynonyms'
import { useKeyboardShortcuts, shortcuts } from './KeyboardContext'

// Bound the rendered matches so a short common prefix cannot fill
// the screen and bury the create row (#461).
export const MAX_VISIBLE_MATCHES = 25

// Rank matches for display: exact name first, then names starting
// with the query, then names whose last word (surname) starts with
// it, then the rest — stable within each rank (#461). Author
// synonyms slot in just behind the name they stand for: exact
// synonym after exact name, synonym prefix after name prefix, and
// so on, so a known other name still ranks near the top.
export function rankAutocompleteMatches(options: any[], query: string) {
  const q = normalizeAuthorName(query)
  if (!q) return options
  const rank = (item: any) => {
    const name = normalizeAuthorName(item?.name)
    const synonyms = (item?.synonyms ?? []).map(normalizeAuthorName)
    if (name === q) return 0
    if (synonyms.includes(q)) return 1
    if (name.startsWith(q)) return 2
    if (synonyms.some((s: string) => s.startsWith(q))) return 3
    const surnameRank = (label: string, rank: number) => {
      const words = label.split(/\s+/).filter(Boolean)
      return words.length && words[words.length - 1].startsWith(q) ? rank : null
    }
    const wordRank = (label: string, rank: number) =>
      label.split(/\s+/).filter(Boolean).some((w: string) => w.startsWith(q)) ? rank : null
    return (
      surnameRank(name, 4) ??
      synonyms.map((s: string) => surnameRank(s, 5)).find((r: number | null) => r !== null) ??
      wordRank(name, 6) ??
      synonyms.map((s: string) => wordRank(s, 7)).find((r: number | null) => r !== null) ??
      8
    )
  }
  return options
    .map((item, i) => ({ item, i, r: rank(item) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ item }) => item)
}

class Autocomplete extends React.Component<any, any> {
  state: any = {
    loading: true,
    currentTypedText: '',
    hideResults: false,
    responseIncludesExactMatch: false,
    fetchingIdeaSuggestions: false,
    suggested_ideas: [],
  }
  containerRef = React.createRef<HTMLDivElement>()
  className = this.props.className
  style = {
    searchBox: this.className + ' search-box',
    li: this.className + ' li',
    ul: this.className + ' ul',
    option: this.className + ' option',
    newOption: this.className + ' option new',
  }

  componentDidMount() {
    this.setState({
      currentTypedText: this.props.defaultValue,
      hideResults: true,
    })
  }

  componentWillUnmount() {
    if (this._debounceTimer) clearTimeout(this._debounceTimer)
  }

  // Section 6: Autocomplete keyboard shortcuts - called from wrapper
  handleKeyboardShortcut(event: any) {
    // Section 6.1: Navigation
    if (shortcuts.autocomplete.close(event)) {
      if (this.props.onClose) {
        this.props.onClose()
        return true
      }
      if (this.props.escape) this.props.escape()
      this.setState({ currentTypedText: '' })
      return true
    }

    if (shortcuts.autocomplete.back(event) && !this.state.currentTypedText) {
      if (this.props.escape) {
        this.props.escape()
        return true
      }
      return false
    }

    if (event.keyCode === constants.keyCodes.enter) {
      const activeElement = document.activeElement
      const isOption =
        (activeElement?.tagName === 'BUTTON' ||
          activeElement?.tagName === 'A') &&
        activeElement?.classList?.contains('option')
      if (isOption) {
        ;(activeElement as HTMLElement).click()
        return true
      }

      const isInputForThis =
        activeElement?.tagName === 'INPUT' &&
        activeElement?.id === this.props.inputName
      if (isInputForThis) {
        return true
      }
    }

    // Section 6.2: AI Suggestions
    if (shortcuts.autocomplete.suggestIdeas(event) && this.props.showSuggestedIdeas) {
      this.handleFetchIdeaSuggestions()
      return true
    }

    return false
  }

  _debounceTimer: ReturnType<typeof setTimeout> | null = null
  _suggestSeq = 0

  handleTypingChange = (val: any) => {
    this.setState(
      { hideResults: false, currentTypedText: val.target.value },
      () => {
        if (this._debounceTimer) clearTimeout(this._debounceTimer)
        this._debounceTimer = setTimeout(() => this.handleTextUpdate(), 300)
      }
    )
  }

  handleInputKeyDown = (event: any) => {
    if (event.keyCode === 9) {
      const container = this.containerRef.current
      const firstOption = container?.querySelector('button.option, a.option') as HTMLElement | null
      if (firstOption) {
        event.preventDefault()
        event.stopPropagation()
        firstOption.focus()
      }
      return
    }

    if (event.keyCode === constants.keyCodes.enter) {
      event.preventDefault()
      event.stopPropagation()
      // Let the parent act on Enter in the input (the search bar runs a
      // search); otherwise it does nothing.
      if (this.props.onEnter) this.props.onEnter(this.state.currentTypedText ?? '')
    }
  }

  handleOptionKeyDown = (event: any) => {
    if (event.keyCode === constants.keyCodes.enter) {
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.click()
      return
    }

    if (event.keyCode !== 9) {
      return
    }
    const container = this.containerRef.current
    const options = Array.from(
      container?.querySelectorAll('button.option, a.option') || []
    ) as HTMLElement[]
    if (!options.length) {
      return
    }
    const currentIndex = options.indexOf(event.currentTarget)
    if (currentIndex === -1) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const direction = event.shiftKey ? -1 : 1
    const nextIndex =
      (currentIndex + direction + options.length) % options.length
    options[nextIndex].focus()
  }

  handleTextUpdate = () => {
    // Ignore surrounding spaces: in the search bar, "auth john" leaves
    // " john" in this input, which matched nothing.
    const query = (this.state.currentTypedText ?? '').trim()
    if (!this.state.currentTypedText) {
      if (this.props.onClearText) this.props.onClearText()
      return
    } else if (query.length < 3) {
      this.setState({ responses: [] })
      return
    }
    // Only the latest query may publish: a slower earlier
    // response must not replace the current suggestions.
    const seq = ++this._suggestSeq
    this.props
      .getSuggestions(this.props.apiType, query)
      .then((response: any) => {
        if (seq !== this._suggestSeq) return
        let options = response.data.data
        // Exact means the same name, ignoring case and surrounding
        // space; a substring of an existing name is not exact, so
        // the create row still offers the typed name (#445). An exact
        // author synonym is exact too: no creating a duplicate under
        // the author's other name.
        let hasExact = options.some((o: any) => isExactAuthorLabel(o, query))
        if (this.props.excludeIds) {
          options = options.filter(
            (item: any) => !this.props.excludeIds.includes(item._id)
          )
        }

        if (this.props.excludeNames) {
          options = options.filter(
            (item: any) => !this.props.excludeNames.includes(item.name)
          )
        }
        this.setState({
          responses: rankAutocompleteMatches(options, query),
          responseIncludesExactMatch: hasExact,
        })
      })
      .catch((error: any) => {
        console.error(error)
      })
  }

  handleFetchIdeaSuggestions = () => {
    this.setState({ fetchingIdeaSuggestions: true, hideResults: true })
    this.props.getIdeaSuggestions().then((response: any) => {
      let suggested_ideas = response.data.suggested_ideas
      if (this.props.excludeNames) {
        suggested_ideas = suggested_ideas.filter(
          (item: any) => !this.props.excludeNames.includes(item)
        )
      }
      this.setState({
        fetchingIdeaSuggestions: false,
        suggested_ideas: suggested_ideas,
      })
    })
  }

  handleOptionSelect = (val: any) => {
    if (val?.preventDefault) {
      val.preventDefault()
    }
    if (val?.stopPropagation) {
      val.stopPropagation()
    }
    // Rows carry inner spans (name, years); the button, not the
    // span the click landed on, holds the id and name.
    const button = val.currentTarget || val.target
    const selectedId = button.id || button.getAttribute('data-id')
    const selectedName = button.name || button.getAttribute('data-name')
    this.setState(
      {
        currentTypedText: selectedName,
        selectedId: selectedId,
        hideResults: true,
      },
      () => {
        this.props.onSelect(this.state.selectedId, this.state.currentTypedText)
        const input = document.getElementById(this.props.inputName) as HTMLInputElement | null
        if (input) {
          input.value = this.state.currentTypedText
        }
      }
    )

    if (this.props.clearOnSelect) {
      ;(document.getElementById(this.props.inputName) as HTMLInputElement).value = ''
      ;(document.getElementById(this.props.inputName) as HTMLInputElement).focus()
      this.setState({ currentTypedText: '' })
    }
  }

  handleSuggestionSelect = (val: any) => {
    this.setState(
      {
        currentTypedText: val.target.name,
        hideResults: false,
      },
      () => {
        this.handleTextUpdate()
      }
    )
  }

  handleNewSelect = () => {
    this.props.handleNewSelect((this.state.currentTypedText ?? '').trim())
    this.setState({ hideResults: true })
    if (this.props.clearOnSelect) {
      ;(document.getElementById(this.props.inputName) as HTMLInputElement).value = ''
      ;(document.getElementById(this.props.inputName) as HTMLInputElement).focus()
      this.setState({ currentTypedText: '' })
    } else {
      ;(document.getElementById(this.props.inputName) as HTMLInputElement).value =
        this.state.currentTypedText
    }
  }

  render() {
    const { responses } = this.state
    const hasHeaderRow = Boolean(this.props.headerPrefix || this.props.headerSuffix)
    const showCreateRow =
      this.state.currentTypedText?.length > 0 &&
      !this.state.responseIncludesExactMatch
    const suggestButton = this.props.showSuggestedIdeas ? (
      <button
        className={'button action-button'}
        tabIndex={-1}
        onClick={() => {
          this.handleFetchIdeaSuggestions()
        }}
      >
        {this.state.fetchingIdeaSuggestions ? (
          <img src={loader}></img>
        ) : (
          <img src={lightbulb}></img>
        )}
      </button>
    ) : (
      ''
    )
    const input = (
      <input
        id={this.props.inputName}
        autoFocus={this.props.dontAutofocus ? false : true}
        className={this.style.searchBox}
        data-allow-shortcuts="true"
        value={this.state.currentTypedText || ''}
        onChange={this.handleTypingChange.bind(this)}
        onKeyDown={this.handleInputKeyDown}
        {...NO_AUTOFILL}
      ></input>
    )
    return (
      <div
        className={this.props.className + ' autocomplete-div'}
        ref={this.containerRef}
      >
        {/* Quick bar: chip, input and close share one header row, so
            the option list can hang full-width below it. Other
            consumers pass no prefix/suffix and get the plain input. */}
        {hasHeaderRow ? (
          <div className={this.props.className + ' header-row'}>
            {this.props.headerPrefix}
            {suggestButton}
            {input}
            {this.props.headerSuffix}
          </div>
        ) : (
          <>
            {suggestButton}
            {input}
          </>
        )}
        {this.state.hideResults ? (
          <>
            {/* Generated Options */}
            {this.state.suggested_ideas != null ? (
              <ul className={this.style.ul}>
                {this.state.suggested_ideas?.map((val: any) => {
                  return (
                    <li key={val} className={this.style.li}>
                      <button
                        id={val}
                        name={val}
                        className={this.style.option}
                        onClick={this.handleSuggestionSelect.bind(this)}
                      >
                        {val}
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              ''
            )}
          </>
        ) : (
          <>
            {/* Options */}
            {this.props.groupLabel && (responses?.length || showCreateRow) ? (
              <div className={this.props.className + ' group-label'}>
                {this.props.groupLabel}
              </div>
            ) : null}
            <ul className={this.style.ul}>
              {responses?.slice(0, MAX_VISIBLE_MATCHES).map((res: any) => {
                const optionId = res?._id || res?.id
                const label = (
                  <>
                    <span className="option-label">{res.name}</span>
                    {matchedSynonym(res, this.state.currentTypedText ?? '') && (
                      <span className="pill-input-years">
                        also: {matchedSynonym(res, this.state.currentTypedText ?? '')}
                      </span>
                    )}
                    {yearsLabel(res) && <span className="pill-input-years">{yearsLabel(res)}</span>}
                  </>
                )
                // When picking an option navigates (the quick bar),
                // the option is a plain anchor with a real href:
                // Cmd/Ctrl/middle-click opens the record in a
                // background tab, a plain click picks it here.
                // Pickers that set a value keep the button.
                const href = this.props.optionHref?.(res)
                return (
                  <li key={optionId} className={this.style.li}>
                    {href ? (
                      <a
                        id={optionId}
                        data-id={optionId}
                        data-name={res.name}
                        className={this.style.option}
                        href={href}
                        onClick={(event: any) => {
                          if (!isPlainLeftClick(event)) return
                          this.handleOptionSelect(event)
                        }}
                        onKeyDown={this.handleOptionKeyDown}
                      >
                        {label}
                      </a>
                    ) : (
                      <button
                        id={optionId}
                        data-id={optionId}
                        name={res.name}
                        data-name={res.name}
                        className={this.style.option}
                        onClick={this.handleOptionSelect.bind(this)}
                        onKeyDown={this.handleOptionKeyDown}
                      >
                        {label}
                      </button>
                    )}
                  </li>
                )
              })}
              {(responses?.length ?? 0) > MAX_VISIBLE_MATCHES ? (
                <li key="_more-li" className={this.style.li}>
                  <div className={this.props.className + ' more-count'}>
                    {responses.length - MAX_VISIBLE_MATCHES} more — keep
                    typing to narrow
                  </div>
                </li>
              ) : null}
              {showCreateRow ? (
                <li key="_new-li" className={this.style.li}>
                  <button
                    id="_new"
                    name="New"
                    className={this.style.newOption}
                    onClick={this.handleNewSelect.bind(this)}
                    onKeyDown={this.handleOptionKeyDown}
                  >
                    {this.props.createLabel
                      ? this.props.createLabel(
                          (this.state.currentTypedText ?? '').trim()
                        )
                      : this.state.currentTypedText}
                  </button>
                </li>
              ) : null}
            </ul>
          </>
        )}
      </div>
    )
  }
}

// Wrapper component that provides keyboard shortcuts
function AutocompleteWithKeyboard(props: any) {
  const autocompleteRef = React.useRef<Autocomplete | null>(null)

  // Section 6: Autocomplete keyboard shortcuts
  useKeyboardShortcuts(
    constants.keyboardScopes.AUTOCOMPLETE,
    (event: any) => {
      if (!autocompleteRef.current) return false
      return autocompleteRef.current.handleKeyboardShortcut(event)
    },
    []
  )

  return <Autocomplete ref={autocompleteRef} {...props} />
}

export default AutocompleteWithKeyboard
