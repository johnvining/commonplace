import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { isPlainLeftClick } from '../utils'
import {
  NoteButton,
  TopLevelStandardButton,
} from '../TopLevelStandardButton'
import PileListForItem from '../PileListForItem'
import ResultWork from '../ResultWork'
import Autocomplete from '../Autocomplete'
import LiveEditor from '../writingLiveEditor'
import { editionSectionSlug } from '../Edition'

vi.mock('../PinButton', () => ({
  default: () => <button type="button">pin</button>,
}))
vi.mock('../Toast', () => ({ showToast: vi.fn() }))
vi.mock('../SendToLooseEnds', () => ({
  SendToLooseEndsButton: () => null,
}))
vi.mock('../HelpOverlay', () => ({ allShortcutSections: () => [] }))

afterEach(cleanup)

const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

// Every link is a plain anchor with a real href, so Cmd/Ctrl/
// middle-click opens a background tab; no handler intercepts a
// modified click, and row handlers pass modified clicks through.
describe('isPlainLeftClick', () => {
  it('accepts only an unmodified left click', () => {
    expect(isPlainLeftClick(plain)).toBe(true)
    expect(isPlainLeftClick({ ...plain, metaKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...plain, ctrlKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...plain, shiftKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...plain, altKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...plain, button: 1 })).toBe(false)
    expect(isPlainLeftClick({ ...plain, button: 2 })).toBe(false)
  })
})

describe('navigating standard buttons are anchors', () => {
  it('plain click runs the in-app route; modified clicks pass through', () => {
    const onClick = vi.fn()
    render(
      <TopLevelStandardButton name="Show Notes" href="/auth/a1/notes" onClick={onClick} />
    )
    const link = screen.getByText('Show Notes').closest('a')!
    expect(link.getAttribute('href')).toBe('/auth/a1/notes')

    // Modified clicks: the handler must not run and must not
    // preventDefault — the browser opens a background tab.
    for (const init of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init })
      link.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(onClick).not.toHaveBeenCalled()

    fireEvent.click(link)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('a button without href stays a button', () => {
    render(<TopLevelStandardButton name="Delete" onClick={() => {}} />)
    expect(screen.getByText('Delete').closest('button')).toBeTruthy()
    expect(screen.getByText('Delete').closest('a')).toBeNull()
  })

  it('NoteButton with href is an anchor, not a button in a link', () => {
    const onClick = vi.fn()
    render(
      <NoteButton icon="doc.svg" label="Open note" href="/note/n1" onClick={onClick} />
    )
    const link = screen.getByLabelText('Open note')
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe('/note/n1')
    fireEvent.click(link, { metaKey: true })
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(link)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('pile tags are anchors', () => {
  it('pile and reading-status tags carry real hrefs', () => {
    render(
      <MemoryRouter>
        <PileListForItem
          allowTabbing
          piles={[
            { _id: 'p1', name: 'Piece: Draft' },
            { _id: 'p2', name: 'Read Later' },
          ]}
        />
      </MemoryRouter>
    )
    const pile = screen.getByText(/Draft/).closest('a')!
    expect(pile.getAttribute('href')).toBe('/pile/p1')
    const status = screen.getByText('Unread').closest('a')!
    expect(status.getAttribute('href')).toBe('/articles')
  })
})

describe('result rows keep controls beside the row link', () => {
  it('pin and pile tags are not nested inside the work anchor', () => {
    const work = {
      _id: 'w1',
      name: 'A Work',
      authors: [],
      piles: [{ _id: 'p1', name: 'Location: Shelf' }],
      ideas: [{ _id: 'i1', name: 'Stoicism' }],
      note_count: 3,
    }
    const { container } = render(
      <MemoryRouter>
        <ResultWork work={work} />
      </MemoryRouter>
    )
    const workLink = container.querySelector('a.result-row-main')!
    expect(workLink.getAttribute('href')).toBe('/work/w1')
    // No interactive element nested in any anchor in the row.
    for (const a of container.querySelectorAll('a')) {
      expect(a.querySelector('a, button')).toBeNull()
    }
    const pile = screen.getByText(/Shelf/).closest('a')!
    expect(pile.getAttribute('href')).toBe('/pile/p1')
    const idea = screen.getByText('Stoicism').closest('a')!
    expect(idea.getAttribute('href')).toBe('/idea/i1')
  })
})

describe('quick-bar autocomplete options are anchors', () => {
  it('modified click does not pick; plain click does', async () => {
    const onSelect = vi.fn()
    render(
      <Autocomplete
        inputName="quickbar-test"
        className="search-bar"
        onSelect={onSelect}
        optionHref={(item: any) => `/work/${item._id}`}
        getSuggestions={() =>
          Promise.resolve({ data: { data: [{ _id: 'w9', name: 'Dune' }] } })
        }
        handleNewSelect={() => {}}
      />
    )
    const input = document.getElementById('quickbar-test') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Dun' } })
    const option = (await screen.findByText('Dune')).closest('a')!
    expect(option.getAttribute('href')).toBe('/work/w9')

    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      metaKey: true,
    })
    option.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(onSelect).not.toHaveBeenCalled()

    fireEvent.click(option)
    expect(onSelect).toHaveBeenCalledWith('w9', 'Dune')
  })
})

describe('writing editor links are anchors', () => {
  const emptyRect = {
    x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0,
    width: 0, height: 0, toJSON: () => ({}),
  }
  Range.prototype.getClientRects = () =>
    Object.assign([], { item: () => null }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => emptyRect as DOMRect

  function mount(text: string) {
    return render(
      <LiveEditor
        value={text}
        readOnly={false}
        ariaLabel="Draft"
        onChange={() => {}}
        onCursor={() => {}}
        onNickClick={() => {}}
        onFootnoteClick={() => {}}
        registerView={() => {}}
      />
    )
  }

  it('a nick pill is an anchor to the nick page', () => {
    const { container } = mount('See `n123456` for that.\n')
    const pill = container.querySelector('a.md-nick-pill')!
    expect(pill).toBeTruthy()
    expect(pill.getAttribute('href')).toBe('/n123456')
  })

  it('markdown link text is an anchor to its destination', () => {
    const { container } = mount('See [the piece](https://example.com/page).\n')
    const link = container.querySelector('a.md-link')!
    expect(link).toBeTruthy()
    expect(link.getAttribute('href')).toBe('https://example.com/page')
    expect(link.textContent).toBe('the piece')
  })

  it('an unsafe destination stays plain styled text', () => {
    const { container } = mount('See [x](javascript:alert(1)).\n')
    expect(container.querySelector('a.md-link')).toBeNull()
    expect(container.querySelector('.md-link')?.textContent).toBe('x')
  })
})

describe('edition section anchors', () => {
  it('slugs are stable hash targets', () => {
    expect(editionSectionSlug('Arts and Culture')).toBe('section-arts-and-culture')
    expect(editionSectionSlug('U.S. News')).toBe('section-u-s-news')
  })
})
