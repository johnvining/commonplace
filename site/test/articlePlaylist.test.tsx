import { describe, expect, it } from 'vitest'
import {
  audioDurationLabel,
  canGoNext,
  canGoPrevious,
  listeningFraction,
  mergePlaylistQueue,
  nextPlaylistIndex,
  playlistItems,
  playlistStartSeconds,
  playlistTotalSeconds,
  previousAction,
  shouldAdoptUnifiedPosition,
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

  it('previous restarts after 3s, else goes back, ends disabled', () => {
    const items = [item('a'), item('b'), item('c')]
    expect(previousAction(items, 'b', 10)).toBe('restart')
    expect(previousAction(items, 'b', 3)).toBe(0)
    expect(previousAction(items, 'a', 0)).toBe(-1)
    expect(canGoPrevious(0, 0)).toBe(false)
    expect(canGoPrevious(0, 4)).toBe(true)
    expect(canGoPrevious(1, 0)).toBe(true)
    expect(canGoNext(items, 1)).toBe(true)
    expect(canGoNext(items, 2)).toBe(false)
  })

  it('listening fraction prefers live position, clamps', () => {
    expect(listeningFraction(item('a', 'ready', 600, 150))).toBe(0.25)
    expect(
      listeningFraction(item('a', 'ready', 600, 150), {
        id: 'a', currentTime: 300, duration: 600,
      }),
    ).toBe(0.5)
    expect(listeningFraction(item('a', 'ready', 0, 10))).toBeNull()
  })

  it('duration label matches iOS', () => {
    expect(audioDurationLabel(0)).toBeNull()
    expect(audioDurationLabel(90)).toBe('2 min')
    expect(audioDurationLabel(3600)).toBe('1 hr')
    expect(audioDurationLabel(3900)).toBe('1 hr 5 min')
  })

  it('queue merge keeps the playing article', () => {
    const items = [item('a'), item('b'), item('c')]
    const eligible = [item('a'), item('c')]
    expect(mergePlaylistQueue(eligible, items[1], 1).map((a) => a._id))
      .toEqual(['a', 'b', 'c'])
    expect(mergePlaylistQueue(items, items[1], 1)).toBe(items)
    expect(mergePlaylistQueue(eligible, null, -1)).toBe(eligible)
  })
})

describe('unified position (#609)', () => {
  it('fresh unified seconds win over the derived tts snapshot', () => {
    // Read ahead on another surface after the list loaded.
    expect(playlistStartSeconds(item('a', 'ready', 600, 42), 300)).toBe(300)
    // Unified position on the item itself also wins.
    expect(
      playlistStartSeconds({
        ...item('a', 'ready', 600, 42),
        position: { positionSeconds: 180 },
      }),
    ).toBe(180)
  })

  it('falls back to tts seconds when unified is unknown', () => {
    expect(playlistStartSeconds(item('a', 'ready', 600, 42), null)).toBe(42)
    expect(
      playlistStartSeconds({
        ...item('a', 'ready', 600, 42),
        position: { positionSeconds: null },
      }),
    ).toBe(42)
  })

  it('finished / near-finished unified position starts over', () => {
    expect(playlistStartSeconds(item('a', 'ready', 600, 42), 600)).toBe(0)
    expect(playlistStartSeconds(item('a', 'ready', 600, 42), 596)).toBe(0)
    expect(playlistStartSeconds(item('a', 'ready', 600, 42), 594)).toBe(594)
    expect(playlistStartSeconds(item('a', 'ready', 600, 42), 0)).toBe(0)
  })

  it('adopts a differing fresh position only before playback moves on', () => {
    expect(shouldAdoptUnifiedPosition(42, 300, 44)).toBe(true)
    expect(shouldAdoptUnifiedPosition(42, 45, 44)).toBe(false)
    // User already seeked / listened past the snapshot: no yank.
    expect(shouldAdoptUnifiedPosition(42, 300, 200)).toBe(false)
    // Finished elsewhere: fresh start-over still adopts at the end.
    expect(shouldAdoptUnifiedPosition(596, 0, 598)).toBe(true)
  })

  it('listening fraction prefers the unified position', () => {
    expect(
      listeningFraction({
        ...item('a', 'ready', 600, 150),
        position: { positionSeconds: 300 },
      }),
    ).toBe(0.5)
  })
})
