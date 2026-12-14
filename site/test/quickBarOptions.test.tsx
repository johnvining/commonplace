import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import Autocomplete from '../Autocomplete'

// Quick bar (SearchBar) options in the Not Busy list style: a group
// heading over full-width rows, years as the row's right-hand meta,
// and a create row that says what it creates. Other Autocomplete
// consumers (note work, multi-select) keep the plain behaviour.

const suggestions = () =>
  Promise.resolve({
    data: {
      data: [
        { _id: 'a1', name: 'Mark Twain', birth_year: 1835, death_year: 1910 },
        { _id: 'a2', name: 'Mark Fisher', birth_year: 1968, death_year: 2017 },
      ],
    },
  })

afterEach(cleanup)

describe('quick bar Autocomplete options', () => {
  it('shows a group heading, rows with years, and a named create row', async () => {
    const onSelect = vi.fn()
    render(
      <Autocomplete
        inputName="searchBar"
        className="search-bar"
        defaultValue=""
        onSelect={onSelect}
        getSuggestions={suggestions}
        handleNewSelect={() => {}}
        groupLabel="Authors"
        createLabel={(text: string) => `Create author '${text}'`}
        headerPrefix={<div className="search-bar current-modifier">auth</div>}
      />
    )

    const input = document.getElementById('searchBar') as HTMLInputElement
    // Chip and input share the header row; the list hangs below it.
    expect(input.closest('.header-row')?.textContent).toContain('auth')

    fireEvent.change(input, { target: { value: 'mark' } })

    expect(await screen.findByText('Authors')).toBeTruthy()
    const twain = await screen.findByText('Mark Twain')
    expect(twain.closest('button.option')?.textContent).toContain('1835–1910')
    expect(screen.getByText('Mark Fisher').closest('button.option')?.textContent)
      .toContain('1968–2017')
    expect(await screen.findByText("Create author 'mark'")).toBeTruthy()

    // Clicking the years (the row's right-hand meta) still picks the row.
    fireEvent.click(screen.getByText('1835–1910'))
    expect(onSelect).toHaveBeenCalledWith('a1', 'Mark Twain')
  })

  it('keeps the plain behaviour without the quick-bar props', async () => {
    render(
      <Autocomplete
        inputName="work"
        className="note-full edit-work"
        defaultValue=""
        onSelect={() => {}}
        getSuggestions={suggestions}
        handleNewSelect={() => {}}
      />
    )

    const input = document.getElementById('work') as HTMLInputElement
    expect(input.closest('.header-row')).toBeNull()
    fireEvent.change(input, { target: { value: 'mark' } })
    expect(await screen.findByText('Mark Twain')).toBeTruthy()
    expect(screen.queryByText('Authors')).toBeNull()
    expect(screen.queryByText("Create author 'mark'")).toBeNull()
  })
})
