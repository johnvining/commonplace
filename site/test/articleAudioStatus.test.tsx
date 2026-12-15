import { describe, it, expect } from 'vitest'
import {
  articleAudioView,
  audioDurationLabel,
  audioIsPreparing,
} from '../articleAudioStatus'

describe('articleAudioView', () => {
  it('offers Prepare audio when there is no render', () => {
    expect(articleAudioView(null)).toEqual({ kind: 'prepare', label: 'Prepare audio' })
    expect(articleAudioView({ status: 'none' }).kind).toBe('prepare')
    expect(articleAudioView(undefined).kind).toBe('prepare')
  })

  it('shows preparing while queued or rendering', () => {
    expect(articleAudioView({ status: 'queued' })).toEqual({
      kind: 'preparing',
      label: 'Preparing audio…',
    })
    expect(articleAudioView({ status: 'rendering', mock: true }).label).toBe(
      'Preparing mock audio…',
    )
    expect(audioIsPreparing({ status: 'rendering' })).toBe(true)
    expect(audioIsPreparing({ status: 'ready' })).toBe(false)
  })

  it('shows ready with duration, mock labelled', () => {
    expect(articleAudioView({ status: 'ready', durationSeconds: 1980 })).toEqual({
      kind: 'ready',
      label: 'Audio ready · 33 min',
    })
    expect(
      articleAudioView({ status: 'ready', mock: true, durationSeconds: 53 }).label,
    ).toBe('Mock audio ready · 1 min')
    expect(articleAudioView({ status: 'ready' }).label).toBe('Audio ready')
  })

  it('preparing shows chunk progress, never ready until fully ready', () => {
    expect(
      articleAudioView({
        status: 'rendering',
        chunksReady: 1,
        chunksTotal: 4,
      }),
    ).toEqual({ kind: 'preparing', label: 'Preparing audio… 1/4' })
    expect(
      articleAudioView({ status: 'rendering', chunksReady: 0, chunksTotal: 1 })
        .label,
    ).toBe('Preparing audio…')
  })

  it('offers retry after failure, keeping the error', () => {
    expect(articleAudioView({ status: 'failed', error: 'boom' })).toEqual({
      kind: 'failed',
      label: 'Retry audio',
      error: 'boom',
    })
  })
})

describe('audioDurationLabel', () => {
  it('formats minutes and hours', () => {
    expect(audioDurationLabel(30)).toBe('1 min')
    expect(audioDurationLabel(3600)).toBe('1 hr')
    expect(audioDurationLabel(5400)).toBe('1 hr 30 min')
    expect(audioDurationLabel(null)).toBeNull()
    expect(audioDurationLabel(0)).toBeNull()
  })
})
