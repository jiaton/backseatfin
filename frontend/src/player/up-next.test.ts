import { afterEach, expect, it, vi } from 'vitest'

import { HttpError } from './api'
import { translator } from './i18n'
import type { ListEnd } from './own-playlist'
import { createUpNext, offerNext, UP_NEXT_S } from './up-next'

afterEach(() => vi.useRealTimers())

it('counts down and plays the next video, unless cancelled', () => {
  vi.useFakeTimers()
  const t = translator('en')
  const up = createUpNext()
  const play = vi.fn()
  up.show(t, 'Spring', play)
  expect(up.el.hidden).toBe(false)
  expect(up.el.textContent).toContain(`Up next in ${UP_NEXT_S} s`)
  vi.advanceTimersByTime(3000)
  expect(up.el.textContent).toContain(`Up next in ${UP_NEXT_S - 3} s`)
  vi.advanceTimersByTime(UP_NEXT_S * 1000)
  expect(play).toHaveBeenCalledOnce()
  expect(up.el.hidden).toBe(true)

  const never = vi.fn()
  up.show(t, 'Charge', never)
  ;(up.el.querySelectorAll('button')[1] as HTMLButtonElement).click() // Cancel
  vi.advanceTimersByTime(UP_NEXT_S * 2000)
  expect(never).not.toHaveBeenCalled()
})

it('offers the next video after one that will not play, on a tap only', async () => {
  const t = translator('en')
  const into = document.createElement('main')
  const play = vi.fn()
  const stop = vi.fn()
  await offerNext(into, t, async () => ({ title: 'Spring', play }), stop)
  const button = into.querySelector('button')
  expect(button?.textContent).toBe('Play the next one: Spring')
  expect(play).not.toHaveBeenCalled() // nothing skips by itself
  button?.click()
  expect(stop).toHaveBeenCalledOnce()
  expect(play).toHaveBeenCalledOnce()

  // Shown again (another error): one button, not two.
  await offerNext(into, t, async () => ({ title: 'Summer', play }))
  expect(into.querySelectorAll('button')).toHaveLength(1)
})

it('offers nothing at the end of the list or when asking fails', async () => {
  const t = translator('en')
  const into = document.createElement('main')
  await offerNext(into, t, async () => null)
  await offerNext(into, t, () => Promise.reject(new Error('offline')))
  expect(into.querySelector('button')).toBeNull()
})

// --- the profile's own playlist (Google) ---------------------------------------------

type Removal = { id: number; playlist_title: string | null; auto: boolean }
function fakeList(over: Partial<ListEnd> = {}, removed: Removal | null = null): ListEnd {
  return {
    videoTitle: 'Coastal Drive',
    offerRemove: true,
    title: () => 'Road trip',
    removed: vi.fn(async () => removed as never),
    remove: vi.fn(async () => ({ id: 9, playlist_title: 'Road trip', auto: false }) as never),
    undo: vi.fn(async () => ({}) as never),
    ...over,
  }
}
const flush = () => new Promise((r) => setTimeout(r, 0))
const buttons = (el: HTMLElement) => Array.from(el.querySelectorAll('button')).map((b) => b.textContent)

it('offers "Remove from <playlist> & play next" once the last report is in', async () => {
  const t = translator('en')
  const up = createUpNext()
  const play = vi.fn()
  let reported = () => {}
  const list = fakeList()
  up.show(t, 'Volcano', play, { list, reported: new Promise<void>((r) => (reported = r)) })
  await flush()
  expect(list.removed).not.toHaveBeenCalled() // waits for the progress report
  reported()
  await flush()
  expect(up.el.textContent).toContain('Done with “Coastal Drive”?')
  const remove = Array.from(up.el.querySelectorAll('button')).find((b) => b.textContent === 'Remove from Road trip & play next')!
  remove.click()
  await flush()
  expect(list.remove).toHaveBeenCalledOnce()
  expect(play).toHaveBeenCalledOnce()
  expect(up.el.hidden).toBe(true)
})

it('says what the switch removed, with Undo, instead of the button', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const t = translator('en')
  const up = createUpNext()
  const play = vi.fn()
  const list = fakeList({}, { id: 7, playlist_title: 'Road trip', auto: true })
  up.show(t, 'Volcano', play, { list, reported: Promise.resolve() })
  await vi.waitFor(() => expect(up.el.textContent).toContain('✓ Removed from Road trip (watched)'))
  expect(buttons(up.el)).toEqual(['Play now', 'Cancel', 'Undo'])
  ;(up.el.querySelectorAll('button')[2] as HTMLButtonElement).click()
  await vi.waitFor(() => expect(up.el.textContent).toContain('Put back in Road trip'))
  expect(list.undo).toHaveBeenCalledWith(7)
  // Acting on the playlist holds the countdown; Play now still plays.
  vi.advanceTimersByTime(UP_NEXT_S * 2000)
  expect(play).not.toHaveBeenCalled()
  expect(up.el.textContent).toContain('Up next')
})

it('says why removing failed, and plays nothing', async () => {
  const t = translator('en')
  const up = createUpNext()
  const play = vi.fn()
  const list = fakeList({ remove: vi.fn(() => Promise.reject(new HttpError(409, 'x', 'reconnect'))) })
  up.show(t, 'Volcano', play, { list, reported: Promise.resolve() })
  await vi.waitFor(() => expect(up.el.querySelector('.cm-wide')).toBeTruthy())
  ;(up.el.querySelector('.cm-wide') as HTMLButtonElement).click()
  await vi.waitFor(() => expect(up.el.querySelector('[role=alert]')?.textContent).toBe('Google needs reconnecting: open Settings on your phone.'))
  expect(play).not.toHaveBeenCalled()
})

it('shows nothing about the playlist when there is nothing to say', async () => {
  const t = translator('en')
  const up = createUpNext()
  up.show(t, 'Volcano', vi.fn(), { list: fakeList({ offerRemove: false }), reported: Promise.resolve() })
  await flush()
  await flush()
  expect(buttons(up.el)).toEqual(['Play now', 'Cancel'])
  expect(up.el.querySelector('.cm-upnext-sep')?.hasAttribute('hidden')).toBe(true)
})

it('the last video of a list: the removal note alone, with Undo and Close', async () => {
  const t = translator('en')
  const up = createUpNext()
  await up.showEnd(t, { list: fakeList({}, { id: 7, playlist_title: 'Road trip', auto: true }), reported: Promise.resolve() })
  expect(up.el.hidden).toBe(false)
  expect(up.el.textContent).toContain('End of the list')
  expect(up.el.textContent).toContain('✓ Removed from Road trip (watched)')
  expect(buttons(up.el)).toEqual(['Undo', 'Close'])

  // Nothing removed and the switch off: "Remove from Road trip" (no "& play next").
  const list = fakeList()
  await up.showEnd(t, { list, reported: Promise.resolve() })
  const remove = Array.from(up.el.querySelectorAll('button')).find((b) => b.textContent === 'Remove from Road trip')!
  remove.click()
  await vi.waitFor(() => expect(up.el.textContent).toContain('✓ Removed from Road trip'))
  expect(buttons(up.el)).toEqual(['Undo', 'Close'])

  // Nothing to say: nothing shown.
  await up.showEnd(t, { list: fakeList({ offerRemove: false }), reported: Promise.resolve() })
  expect(up.el.hidden).toBe(true)
})

it('names a private playlist whose name is gone "Private playlist"', async () => {
  const t = translator('en')
  const up = createUpNext()
  up.show(t, 'Volcano', vi.fn(), { list: fakeList({ title: () => null }), reported: Promise.resolve() })
  await vi.waitFor(() => expect(buttons(up.el)).toContain('Remove from Private playlist & play next'))
  // The switch removed it: the name isn't asked for then.
  const auto = fakeList({ offerRemove: false, title: () => undefined }, { id: 7, playlist_title: null, auto: true })
  up.show(t, 'Volcano', vi.fn(), { list: auto, reported: Promise.resolve() })
  await vi.waitFor(() => expect(up.el.textContent).toContain('✓ Removed from Private playlist (watched)'))
  // Not known (not followed): no guess.
  up.show(t, 'Volcano', vi.fn(), { list: fakeList({ title: () => undefined }), reported: Promise.resolve() })
  await vi.waitFor(() => expect(buttons(up.el)).toContain('Remove from the playlist & play next'))
  up.cancel()
})
