import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import ResultWork from '../ResultWork'

vi.mock('../PinButton', () => ({
  default: () => null,
}))

const work = {
  _id: 'work-1',
  name: 'Principles of Economics',
  year: 1890,
  authors: [{ _id: 'author-1', name: 'Alfred Marshall' }],
  piles: [],
  ideas: [],
}

function renderWork(props: any = {}) {
  return render(
    <MemoryRouter>
      <ResultWork work={work} {...props} />
    </MemoryRouter>,
  )
}

afterEach(cleanup)

describe('ResultWork author age (#444)', () => {
  it("shows the page author's age in the work year when a birth year is given", () => {
    renderWork({ authorBirthYear: 1842 })

    expect(screen.getByText(/age 48/)).toBeTruthy()
  })

  it('shows no age outside an author context or without a birth year', () => {
    renderWork()

    expect(screen.queryByText(/age \d+/)).toBeNull()
  })
})
