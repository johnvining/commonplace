import React from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { KeyboardProvider } from '../KeyboardContext'
import SearchBar, {
  entityDestinationForModifier,
  quickBarExactMatch,
  quickBarModifierForText,
} from '../SearchBar'
import { QUICK_BAR_PROPERTIES } from '../quickBarProperties'

describe('entityDestinationForModifier', () => {
  it('routes entity modifiers to their pages', () => {
    expect(entityDestinationForModifier('auth', 'a1')).toBe('/auth/a1')
    expect(entityDestinationForModifier('work', 'w1')).toBe('/work/w1')
    expect(entityDestinationForModifier('read', 'w1')).toBe('/read/w1')
    expect(entityDestinationForModifier('idea', 'i1')).toBe('/idea/i1')
    expect(entityDestinationForModifier('pile', 'p1')).toBe('/pile/p1')
  })

  it('routes scan into the work scan flow', () => {
    expect(entityDestinationForModifier('scan', 'w1')).toBe('/work/w1?scan=1')
  })
})

describe('quickBarExactMatch', () => {
  const options = [
    { _id: 'w1', name: 'Israel: What Went Wrong?' },
    { _id: 'w2', name: 'What Went Wrong with Economics' },
  ]

  it('treats a unique exact subtitle as an exact title match', () => {
    expect(quickBarExactMatch(options, 'what went wrong')).toBe('w1')
    expect(quickBarExactMatch(options, 'What Went Wrong?')).toBe('w1')
  })

  it('does not guess when a subtitle is ambiguous', () => {
    expect(quickBarExactMatch([
      { _id: 'a', name: 'One: Same Subtitle' },
      { _id: 'b', name: 'Two: Same Subtitle' },
    ], 'same subtitle')).toBeFalsy()
  })
})

describe('quickBarModifierForText', () => {
  it('never swallows a property name typed keystroke by keystroke', () => {
    for (const property of QUICK_BAR_PROPERTIES) {
      for (let i = 1; i <= property.name.length; i++) {
        expect(
          quickBarModifierForText(property.name.slice(0, i)),
          `${property.name} prefix ${i}`
        ).toBeNull()
      }
    }
  })

  it('keeps "read later" in the property filter, not the read view', () => {
    expect(quickBarModifierForText('read')).toBeNull()
    expect(quickBarModifierForText('read ')).toBeNull()
    expect(quickBarModifierForText('read l')).toBeNull()
    expect(quickBarModifierForText('read later')).toBeNull()
  })

  it('still switches to read-a-work once the text diverges', () => {
    expect(quickBarModifierForText('read Dune')).toEqual({
      modifier: 'read',
      typedText: 'Dune',
    })
    expect(quickBarModifierForText('read Lapham')).toEqual({
      modifier: 'read',
      typedText: 'Lapham',
    })
  })

  it('switches the other exact modifier words at once', () => {
    for (const word of ['auth', 'find', 'idea', 'list', 'note', 'pile', 'work', 'scan']) {
      expect(quickBarModifierForText(word)).toEqual({
        modifier: word,
        typedText: '',
      })
    }
  })
})

afterEach(cleanup)

function renderBar(mode: string) {
  return render(
    <MemoryRouter>
      <KeyboardProvider>
        <SearchBar mode={mode} beforeNavigate={() => {}} setView={() => {}} onClose={() => {}} />
      </KeyboardProvider>
    </MemoryRouter>
  )
}

describe('SearchBar modes (Ctrl+O app bar, Ctrl+Shift+O app navigation)', () => {
  it('app mode shows no surface list, even for a surface name', () => {
    renderBar('app')
    const input = screen.getByPlaceholderText('Go to…')
    fireEvent.change(input, { target: { value: 'nutrition' } })
    expect(screen.queryByRole('link', { name: 'nutrition' })).toBeNull()
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('apps mode lists the twelve surfaces and filters by typing', () => {
    renderBar('apps')
    expect(screen.getAllByRole('link')).toHaveLength(12)
    expect(screen.getByRole('link', { name: 'edition' })).toBeTruthy()
    const input = screen.getByPlaceholderText('Go to app…')
    fireEvent.change(input, { target: { value: 'nut' } })
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual([
      'nutrition',
    ])
  })

  it('apps mode never switches into an entity modifier', () => {
    renderBar('apps')
    const input = screen.getByPlaceholderText('Go to app…') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'note' } })
    expect(input.value).toBe('note')
    expect(screen.queryByText('note', { selector: '.current-modifier' })).toBeNull()
  })
})
