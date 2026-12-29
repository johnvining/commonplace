import React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import Autocomplete from '../Autocomplete'
import { sortPieces } from '../Writing'

afterEach(cleanup)

// First-paint order audit (2026-12-29): no list may paint one
// order and then replace it with another when fresher data lands.
describe('sortPieces', () => {
  const piece = (id: string, updatedAt: string) =>
    ({ id, title: id, draftVersion: 1, updatedAt, files: [] }) as any

  it('orders newest first with an id tiebreaker, whatever the input order', () => {
    const a = piece('b', '2026-12-29T10:00:00Z')
    const b = piece('a', '2026-12-29T10:00:00Z')
    const c = piece('c', '2026-12-28T10:00:00Z')
    expect(sortPieces([a, b, c]).map((p) => p.id)).toEqual(['a', 'b', 'c'])
    expect(sortPieces([c, b, a]).map((p) => p.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('Autocomplete suggestion race', () => {
  it('a slower earlier response does not replace newer suggestions', async () => {
    const pending: Array<(v: any) => void> = []
    const getSuggestions = () =>
      new Promise((resolve) => pending.push(resolve))
    render(
      <Autocomplete
        inputName="raceBar"
        className="search-bar"
        defaultValue=""
        onSelect={() => {}}
        getSuggestions={getSuggestions}
        handleNewSelect={() => {}}
      />
    )
    const input = document.getElementById('raceBar') as HTMLInputElement
    // First query goes out after the 300ms debounce.
    fireEvent.change(input, { target: { value: 'cat' } })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    expect(pending.length).toBe(1)
    // Second query goes out while the first is still in flight.
    fireEvent.change(input, { target: { value: 'cats' } })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    expect(pending.length).toBe(2)
    // Newer answer lands first, then the stale one.
    await act(async () => {
      pending[1]({ data: { data: [{ _id: 'i2', name: 'catsup' }] } })
    })
    expect(await screen.findByText('catsup')).toBeTruthy()
    await act(async () => {
      pending[0]({ data: { data: [{ _id: 'i1', name: 'cathedral' }] } })
    })
    expect(screen.queryByText('cathedral')).toBeNull()
    expect(screen.getByText('catsup')).toBeTruthy()
  })
})
