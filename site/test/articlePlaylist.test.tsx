import { describe, expect, it } from 'vitest'
import {
  nextPlaylistIndex,
  playlistItems,
  playlistStartSeconds,
  playlistTotalSeconds,
} from '../articlePlaylist'

const item = (id: string, status = 'ready', duration = 600, position = 0) => ({
  _id: id,
  tts: { status, durationSeconds: duration, positionSeconds: position },
})

describe('listen playlist', () => {
  it('keeps only ready audio', () => {
    expect(
      playlistItems([item('a'), item('b', 'rendering'), item('c', 'none')]).map(
        (a) => a._id,
      ),
    ).toEqual(['a'])
  })

  it('advances to the next article and stops at the end', () => {
    const items = [item('a'), item('b'), item('c')]
    expect(nextPlaylistIndex(items, null)).toBe(0)
    expect(nextPlaylistIndex(items, 'a')).toBe(1)
    expect(nextPlaylistIndex(items, 'b')).toBe(2)
    expect(nextPlaylistIndex(items, 'c')).toBe(-1)
    expect(nextPlaylistIndex([], 'a')).toBe(-1)
  })

  it('totals durations and resumes mid-article', () => {
    expect(playlistTotalSeconds([item('a', 'ready', 90), item('b', 'ready', 30)])).toBe(120)
    expect(playlistStartSeconds(item('a', 'ready', 600, 42))).toBe(42)
    expect(playlistStartSeconds(item('a', 'ready', 600, 599))).toBe(0)
    expect(playlistStartSeconds(item('a', 'ready', 600, 0))).toBe(0)
  })
})
