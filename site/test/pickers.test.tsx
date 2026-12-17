import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import PillInput from '../PillInput'
import Autocomplete, {
  rankAutocompleteMatches,
  MAX_VISIBLE_MATCHES,
} from '../Autocomplete'

const getSuggestions = vi.fn()
vi.mock('../Database', () => ({
  getSuggestions: (...args: any[]) => getSuggestions(...args),
}))

afterEach(() => {
  cleanup()
  getSuggestions.mockReset()
})

describe('PillInput create row (#445)', () => {
  it('offers creating the exact typed name when it is a substring of an existing one', async () => {
    getSuggestions.mockResolvedValue({
      data: { data: [{ _id: 'i1', name: 'cats' }] },
    })
    const onCreate = vi.fn()
    render(
      <PillInput
        type="idea"
        value={[]}
        onAdd={() => {}}
        onCreate={onCreate}
        onRemove={() => {}}
        inputId="idea-input"
      />
    )
    const input = document.getElementById('idea-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'cat' } })

    expect(await screen.findByText('cats')).toBeTruthy()
    const createRow = await screen.findByText('Create “cat”')
    fireEvent.mouseDown(createRow)
    expect(onCreate).toHaveBeenCalledWith('cat')
  })

  it('hides the create row on an exact (case-insensitive) match', async () => {
    getSuggestions.mockResolvedValue({
      data: { data: [{ _id: 'i1', name: 'Cats' }] },
    })
    render(
      <PillInput
        type="idea"
        value={[]}
        onAdd={() => {}}
        onCreate={() => {}}
        onRemove={() => {}}
        inputId="idea-input-2"
      />
    )
    const input = document.getElementById('idea-input-2') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'cats' } })

    expect(await screen.findByText('Cats')).toBeTruthy()
    expect(screen.queryByText(/Create “/)).toBeNull()
  })

  it('hides the create row on an exact author synonym and shows it beside the name', async () => {
    getSuggestions.mockResolvedValue({
      data: {
        data: [{ _id: 'a1', name: 'C. S. Peirce', synonyms: ['Charles Sanders Peirce'] }],
      },
    })
    render(
      <PillInput
        type="auth"
        value={[]}
        onAdd={() => {}}
        onCreate={() => {}}
        onRemove={() => {}}
        inputId="author-input"
      />
    )
    const input = document.getElementById('author-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Charles Sanders Peirce' } })

    expect(await screen.findByText('C. S. Peirce')).toBeTruthy()
    expect(await screen.findByText('also: Charles Sanders Peirce')).toBeTruthy()
    expect(screen.queryByText(/Create “/)).toBeNull()
  })
})

describe('rankAutocompleteMatches (#461)', () => {
  it('orders exact, prefix, surname-prefix, then the rest, stably', () => {
    const input = [
      { name: 'Bob Johnson' },
      { name: 'Alice Jones' },
      { name: 'Jon' },
      { name: 'Jonas Reed' },
      { name: 'Mary Banjo' },
    ]
    const ranked = rankAutocompleteMatches(input, 'jon').map((i) => i.name)
    // "Jones" is a surname prefix match; "Johnson" (joh-) and
    // "Banjo" are not prefix matches for "jon" and keep input order.
    expect(ranked).toEqual([
      'Jon',
      'Jonas Reed',
      'Alice Jones',
      'Bob Johnson',
      'Mary Banjo',
    ])
  })

  it('ranks an exact author synonym just behind an exact name', () => {
    const input = [
      { name: 'Charlesworth, Ann' },
      { name: 'C. S. Peirce', synonyms: ['Charles Sanders Peirce'] },
      { name: 'Charles Sanders Peirce' },
    ]
    const ranked = rankAutocompleteMatches(input, 'Charles Sanders Peirce').map((i) => i.name)
    expect(ranked).toEqual(['Charles Sanders Peirce', 'C. S. Peirce', 'Charlesworth, Ann'])
  })
})

describe('Autocomplete match cap (#461)', () => {
  it('renders at most the cap, a remainder count, and a reachable create row', async () => {
    const many = Array.from({ length: MAX_VISIBLE_MATCHES + 7 }, (_, i) => ({
      _id: `a${i}`,
      name: `Jon Author ${i}`,
    }))
    render(
      <Autocomplete
        inputName="capBar"
        className="search-bar"
        defaultValue=""
        onSelect={() => {}}
        getSuggestions={() => Promise.resolve({ data: { data: many } })}
        handleNewSelect={() => {}}
        groupLabel="Authors"
        createLabel={(text: string) => `Create author '${text}'`}
      />
    )
    const input = document.getElementById('capBar') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'jon' } })

    expect(await screen.findByText('Jon Author 0')).toBeTruthy()
    const options = document.querySelectorAll('button.option')
    // Capped matches plus the create row.
    expect(options.length).toBe(MAX_VISIBLE_MATCHES + 1)
    expect(screen.getByText(/7 more — keep typing to narrow/)).toBeTruthy()
    expect(screen.getByText("Create author 'jon'")).toBeTruthy()
    expect(screen.queryByText(`Jon Author ${MAX_VISIBLE_MATCHES + 6}`)).toBeNull()
  })

  it('offers create for a substring of an existing name (#445)', async () => {
    render(
      <Autocomplete
        inputName="subBar"
        className="search-bar"
        defaultValue=""
        onSelect={() => {}}
        getSuggestions={() =>
          Promise.resolve({ data: { data: [{ _id: 'i1', name: 'cats' }] } })
        }
        handleNewSelect={() => {}}
        createLabel={(text: string) => `Create idea '${text}'`}
      />
    )
    const input = document.getElementById('subBar') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'cat' } })
    expect(await screen.findByText('cats')).toBeTruthy()
    expect(await screen.findByText("Create idea 'cat'")).toBeTruthy()
  })
})
