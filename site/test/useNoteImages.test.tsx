import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, renderHook, waitFor, cleanup } from '@testing-library/react'

const getImagesForNote = vi.fn(async (_id: string, i: number) => ({
  data: new Blob([`image-${i}`], { type: 'image/jpeg' }),
}))
vi.mock('../Database', () => ({
  getImagesForNote: (...a: any[]) => (getImagesForNote as any)(...a),
}))
import { useNoteImages } from '../useNoteImages'

let n = 0
URL.createObjectURL = vi.fn(() => `blob:mock-${++n}`) as any
URL.revokeObjectURL = vi.fn() as any
afterEach(() => { cleanup(); vi.clearAllMocks(); n = 0 })

describe('useNoteImages', () => {
  it('loads blobs in order, aligned by index', async () => {
    const { result } = renderHook(() => useNoteImages('n1', ['a.jpg', 'b.jpg'], true, 0))
    await waitFor(() => expect(result.current).toEqual(['blob:mock-1', 'blob:mock-2']))
    expect(getImagesForNote).toHaveBeenCalledWith('n1', 1)
    expect(getImagesForNote).toHaveBeenCalledWith('n1', 2)
  })

  it('does not fetch while disabled, fetches when enabled (lazy)', async () => {
    const { result, rerender } = renderHook(
      ({ enabled }: any) => useNoteImages('n1', ['a.jpg'], enabled, 0),
      { initialProps: { enabled: false } }
    )
    expect(result.current).toEqual([undefined])
    expect(getImagesForNote).not.toHaveBeenCalled()
    rerender({ enabled: true })
    await waitFor(() => expect(result.current).toEqual(['blob:mock-1']))
  })

  it('reload trigger refetches and revokes previous URLs', async () => {
    const { result, rerender } = renderHook(
      ({ reload }: any) => useNoteImages('n1', ['a.jpg'], true, reload),
      { initialProps: { reload: 0 } }
    )
    await waitFor(() => expect(result.current).toEqual(['blob:mock-1']))
    rerender({ reload: 1 })
    await waitFor(() => expect(result.current).toEqual(['blob:mock-2']))
    expect(getImagesForNote).toHaveBeenCalledTimes(2)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-1')
  })

  it('revokes on unmount', async () => {
    const { result, unmount } = renderHook(() => useNoteImages('n1', ['a.jpg'], true, 0))
    await waitFor(() => expect(result.current).toEqual(['blob:mock-1']))
    unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-1')
  })

  it('middle-image 404 leaves frame 2 empty and frame 3 correct', async () => {
    getImagesForNote.mockImplementation(async (_id: string, i: number) => {
      if (i === 2) throw { response: { status: 404 } }
      return { data: new Blob([`image-${i}`], { type: 'image/jpeg' }) }
    })
    function Probe() {
      const urls = useNoteImages('n1', ['a.jpg', 'b.jpg', 'c.jpg'], true, 0)
      return (
        <div>
          {['a.jpg', 'b.jpg', 'c.jpg'].map((_: any, index: number) => (
            <div className="image-frame" key={index}>
              {urls[index] ? <img src={urls[index]} /> : null}
            </div>
          ))}
        </div>
      )
    }
    const { container } = render(<Probe />)
    await waitFor(() => {
      const frames = container.querySelectorAll('.image-frame')
      expect(frames).toHaveLength(3)
      expect(frames[0].querySelector('img')?.getAttribute('src')).toBe('blob:mock-1')
      expect(frames[1].querySelector('img')).toBeNull()
      expect(frames[2].querySelector('img')?.getAttribute('src')).toBe('blob:mock-2')
    })
  })
})
