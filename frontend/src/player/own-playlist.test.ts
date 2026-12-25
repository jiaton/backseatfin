import { expect, it, vi } from 'vitest'

import { HttpError, type TubeRemoval, type TubeVideo } from './api'
import { listEnd, removeErrorKey } from './own-playlist'

const page = (owned: boolean, auto: boolean): TubeVideo => ({
  video: { id: 'v1', title: 'Coastal Drive', is_live: false },
  description: '', chapters: [], captions: [], finished: true, following: false,
  list_owned: owned, list_remove_after_play: auto, stream_sizes: [],
})
const removal = (over: Partial<TubeRemoval> = {}): TubeRemoval => ({
  id: 7, playlist_id: 'PLroad', playlist_title: 'Road trip', video_id: 'v1', auto: true, state: 'done', last_error: null, created_at: '2026-12-01T10:00:00Z', ...over,
})
const fakeApi = (removals: TubeRemoval[] = []) => ({
  following: vi.fn(async () => ({ channels: [], playlists: [{ id: 'PLroad', title: 'Road trip', owned: true, remove_after_play: false }] })),
  removals: vi.fn(async () => removals),
  remove: vi.fn(async () => removal({ auto: false })),
  undo: vi.fn(async () => removal({ state: 'undone' })),
})

it('offers removing by hand only from an own playlist whose switch is off', async () => {
  const api = fakeApi()
  expect(listEnd(undefined, page(true, false), api)).toBeUndefined()
  expect(listEnd('playlist:PLroad', page(true, false), api)?.offerRemove).toBe(true)
  expect(listEnd('shelf:PLroad', page(true, false), api)?.offerRemove).toBe(true)
  expect(listEnd('playlist:PLroad', page(true, true), api)?.offerRemove).toBe(false) // the switch does it
  expect(listEnd('playlist:PLroad', page(false, false), api)?.offerRemove).toBe(false)
  // The name comes from what the profile follows, asked only when the button is offered.
  expect(api.following).toHaveBeenCalledTimes(2)
  const end = listEnd('playlist:PLroad', page(true, false), api)!
  await vi.waitFor(() => expect(end.title()).toBe('Road trip'))
  await end.remove()
  expect(api.remove).toHaveBeenCalledWith('PLroad', 'v1')
})

it('tells a private playlist without a name (null) from one that isn’t known', async () => {
  const api = fakeApi()
  api.following.mockResolvedValue({ channels: [], playlists: [{ id: 'PLroad', title: null as never, owned: true, remove_after_play: false }] })
  const end = listEnd('playlist:PLroad', page(true, false), api)!
  expect(end.title()).toBeUndefined()
  await vi.waitFor(() => expect(end.title()).toBeNull())
})

it('finds what the switch did: this list’s removal first, undone and failed ones left out', async () => {
  const other = removal({ id: 3, playlist_id: 'PLother', playlist_title: 'Other' })
  const mine = removal({ id: 4 })
  expect(await listEnd('playlist:PLroad', page(true, true), fakeApi([other, mine]))!.removed()).toEqual({ id: 4, listTitle: 'Road trip', auto: true })
  expect(await listEnd('shelf:PLroad', page(false, false), fakeApi([other]))!.removed()).toEqual({ id: 3, listTitle: 'Other', auto: true })
  expect(await listEnd('playlist:PLroad', page(true, true), fakeApi([removal({ state: 'undone' }), removal({ state: 'failed' })]))!.removed()).toBeNull()
  const failing = { ...fakeApi(), removals: vi.fn(() => Promise.reject(new Error('offline'))) }
  expect(await listEnd('playlist:PLroad', page(true, true), failing)!.removed()).toBeNull()
})

it('words Google’s refusals', () => {
  expect(removeErrorKey(new HttpError(409, 'x', 'reconnect'))).toBe('rmReconnect')
  expect(removeErrorKey(new HttpError(503, 'x', 'quota'))).toBe('rmQuota')
  expect(removeErrorKey(new HttpError(409, 'x', 'not_owned'))).toBe('rmNotOwned')
  expect(removeErrorKey(new HttpError(503, 'x', 'unavailable'))).toBe('rmFailed')
  expect(removeErrorKey(new Error('offline'))).toBe('rmFailed')
})
