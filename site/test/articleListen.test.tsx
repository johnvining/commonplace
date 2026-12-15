import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { useRef } from 'react'

// Progressive player + sticky bar: while rendering with chunk 1
// ready, the player is already usable; once playing, the bar gets
// the sticky (fixed bottom) class so pause stays reachable as
// highlight auto-scroll moves down the article.

const getArticleTts = vi.fn()
const getArticleTtsAlignment = vi.fn()
const startArticleTts = vi.fn()
const putArticleTtsPosition = vi.fn((..._args: any[]) => Promise.resolve({}))

vi.mock('../Database', () => ({
  getArticleTts: (...args: any[]) => getArticleTts(...args),
  getArticleTtsAlignment: (...args: any[]) => getArticleTtsAlignment(...args),
  startArticleTts: (...args: any[]) => startArticleTts(...args),
  putArticleTtsPosition: (...args: any[]) => putArticleTtsPosition(...args),
  articleTtsAudioUrl: (id: string) => `/api/article/${id}/tts/audio`,
  articleTtsChunkAudioUrl: (id: string, index: number) =>
    `/api/article/${id}/tts/chunks/${index}/audio`,
}))

import ArticleListen from '../ArticleListen'

function Harness() {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  return (
    <div className="article">
      <ArticleListen articleId="a1" bodyRef={bodyRef} />
      <div ref={bodyRef} className="article-body">
        <p>Hello world this is the article body text.</p>
      </div>
    </div>
  )
}

const renderingWithFirstChunk = {
  articleId: 'a1',
  status: 'rendering',
  mode: 'mock',
  mock: true,
  chunks: 4,
  chunksTotal: 4,
  chunksReady: 1,
  chunkList: [
    {
      index: 0,
      chars: 1400,
      charStart: 0,
      startSeconds: 0,
      durationSeconds: 90,
      audioUrl: '/api/article/a1/tts/chunks/0/audio',
    },
  ],
  renderedSeconds: 90,
  estDurationSeconds: 1500,
  durationSeconds: null,
  positionSeconds: 0,
  audioUrl: null,
  alignmentUrl: '/api/article/a1/tts/alignment',
}

beforeEach(() => {
  vi.clearAllMocks()
  getArticleTtsAlignment.mockResolvedValue({
    duration: 90,
    mock: true,
    complete: false,
    chunksReady: 1,
    chunksTotal: 4,
    words: [
      { w: 'Hello', start: 0, end: 0.4, charStart: 0, charEnd: 5 },
      { w: 'world', start: 0.4, end: 0.8, charStart: 6, charEnd: 11 },
    ],
  })
  // jsdom media elements do not play.
  window.HTMLMediaElement.prototype.play = vi.fn(function (this: any) {
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  }) as any
  window.HTMLMediaElement.prototype.pause = vi.fn(function (this: any) {
    this.dispatchEvent(new Event('pause'))
  }) as any
  window.HTMLMediaElement.prototype.load = vi.fn() as any
})

afterEach(() => cleanup())

describe('ArticleListen progressive player', () => {
  it('is playable while still rendering, with preparing status', async () => {
    getArticleTts.mockResolvedValue(renderingWithFirstChunk)
    render(<Harness />)
    // Player appears from chunk 1, before the render is ready.
    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy()
    expect(screen.getByText(/Preparing audio… 1\/4/)).toBeTruthy()
    // Estimated total shown while rendering.
    expect(screen.getByText(/~25:00/)).toBeTruthy()
  })

  it('bar becomes sticky once playing, so pause stays reachable', async () => {
    getArticleTts.mockResolvedValue(renderingWithFirstChunk)
    const { container } = render(<Harness />)
    const play = await screen.findByRole('button', { name: 'Play' })
    const bar = container.querySelector('.article-tts-player')
    expect(bar).toBeTruthy()
    expect(bar?.className).not.toContain('article-tts-player-sticky')
    fireEvent.click(play)
    await waitFor(() => {
      expect(
        container.querySelector('.article-tts-player-sticky'),
      ).toBeTruthy()
    })
    // Pause is inside the sticky bar.
    const sticky = container.querySelector('.article-tts-player-sticky')
    expect(sticky?.textContent).toContain('Pause')
  })

  it('legacy ready render (no chunkList) still plays full audio', async () => {
    getArticleTts.mockResolvedValue({
      ...renderingWithFirstChunk,
      status: 'ready',
      chunksReady: 0,
      chunkList: [],
      renderedSeconds: 600,
      estDurationSeconds: 600,
      durationSeconds: 600,
      audioUrl: '/api/article/a1/tts/audio',
    })
    render(<Harness />)
    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy()
    expect(screen.getByText(/10:00/)).toBeTruthy()
  })
})
