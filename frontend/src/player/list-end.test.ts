import { expect, it, vi } from 'vitest'

import { HttpError } from './api'
import { listEndForOf, listEndOf } from './extension'
import { translator } from './i18n'
import type { ListEnd } from './list-end'
import type { PlaybackSource } from './source'
import { createUpNext } from './up-next'

const t = translator('en')
const fake = (over: Partial<ListEnd> = {}): ListEnd => ({
  videoTitle: 'Coastal Drive',
  offerRemove: true,
  title: () => 'My shelf',
  removed: async () => null,
  remove: vi.fn(async () => ({ id: 'slot-3', auto: false })),
  undo: vi.fn(async () => {}),
  ...over,
})
/** The panel at the end of a video of a source with this list. */
function atEnd(list: ListEnd) {
  const up = createUpNext()
  const play = vi.fn()
  up.show(t, 'Volcano', play, { list: listEndOf({ listEnd: list } as PlaybackSource)!, reported: Promise.resolve() })
  const button = (text: string) => Array.from(up.el.querySelectorAll('button')).find((b) => b.textContent === text)
  return {
    play,
    tap: async (text: string) => {
      await vi.waitFor(() => expect(button(text)).toBeTruthy())
      button(text)!.click()
    },
    button,
    alert: () => up.el.querySelector<HTMLElement>('[role=alert]:not([hidden])')?.textContent,
    text: () => up.el.textContent,
    up,
  }
}
const REMOVE = 'Remove from My shelf & play next'
const lostWays: [string, () => Error][] = [
  ['the connection drops', () => new TypeError('Failed to fetch')],
  ...[408, 500, 502, 504, 524].map((status) => [`a bare ${status}`, () => new HttpError(status, 'x')] as [string, () => Error]),
]

it.each(lostWays)('%s while removing: not known, nothing plays, and removing again does', async (_, error) => {
  const remove = vi.fn<ListEnd['remove']>(async () => ({ id: 1, auto: false })).mockRejectedValueOnce(error())
  const end = atEnd(fake({ remove }))
  await end.tap(REMOVE)
  await vi.waitFor(() => expect(end.alert()).toBe('No answer came from the server: the video may have been removed.'))
  expect(end.button('Undo')).toBeUndefined()
  expect(end.play).not.toHaveBeenCalled()
  await end.tap(REMOVE)
  await vi.waitFor(() => expect(end.play).toHaveBeenCalledOnce())
})

it.each(lostWays)('%s while putting back: it may be back, and Undo can be asked again', async (_, error) => {
  for (const offerRemove of [false, true]) {
    const undo = vi.fn<ListEnd['undo']>(async () => {}).mockRejectedValueOnce(error())
    const end = atEnd(fake({ offerRemove, undo, removed: async () => ({ id: 'slot-3', auto: true }) }))
    await end.tap('Undo')
    await vi.waitFor(() => expect(end.alert()).toBe('No answer came from the server: the video may be back in the playlist.'))
    expect(end.text()).toContain('✓ Removed from My shelf (watched)')
    expect(end.button('Undo')!.disabled).toBe(false)
    await end.tap('Undo')
    await vi.waitFor(() => expect(end.text()).toContain('Put back in My shelf'))
    expect(end.alert()).toBeUndefined()
    expect(undo.mock.calls).toEqual([['slot-3'], ['slot-3']])
    end.up.cancel()
  }
})

it('a refusal is worded by the source, never as YouTube’s, and Undo can be tried again', async () => {
  const words = { refusal: (reason: string) => (reason === 'locked' ? 'That shelf is locked.' : undefined) }
  const refused = async (reason: string, over: Partial<ListEnd>) => {
    const end = atEnd(fake({ remove: () => Promise.reject(new HttpError(409, 'x', reason)), ...over }))
    await end.tap(REMOVE)
    await vi.waitFor(() => expect(end.alert()).toBeTruthy())
    const said = end.alert()
    end.up.cancel()
    return said
  }
  expect(await refused('locked', words)).toBe('That shelf is locked.')
  expect(await refused('quota', words)).toBe("Couldn't change the playlist. Try again later.")
  expect(await refused('reconnect', {})).toBe("Couldn't change the playlist. Try again later.")

  const undo = vi.fn(async () => {}).mockRejectedValueOnce(new HttpError(409, 'x', 'locked'))
  const end = atEnd(fake({ ...words, undo, removed: async () => ({ id: 1, auto: true }) }))
  await end.tap('Undo')
  await vi.waitFor(() => expect(end.alert()).toBe('That shelf is locked.'))
  await end.tap('Undo')
  await vi.waitFor(() => expect(end.text()).toContain('Put back in My shelf'))
  expect(end.alert()).toBeUndefined()
})

it('a source’s function that throws is one that fails', async () => {
  const oops = () => {
    throw new Error('oops')
  }
  const lost = atEnd(fake({ remove: oops }))
  await lost.tap(REMOVE)
  await vi.waitFor(() => expect(lost.alert()).toBe('No answer came from the server: the video may have been removed.'))
  expect(lost.button(REMOVE)!.disabled).toBe(false)
  lost.up.cancel()

  const back = atEnd(fake({ undo: oops, removed: async () => ({ id: 1, auto: true }) }))
  await back.tap('Undo')
  await vi.waitFor(() => expect(back.alert()).toContain('may be back'))
  back.up.cancel()

  const wordless = atEnd(fake({ remove: () => Promise.reject(new HttpError(409, 'x', 'locked')), refusal: oops }))
  await wordless.tap(REMOVE)
  await vi.waitFor(() => expect(wordless.alert()).toBe("Couldn't change the playlist. Try again later."))
  wordless.up.cancel()

  const nameless = atEnd(fake({ title: oops, removed: oops }))
  await vi.waitFor(() => expect(nameless.button('Remove from the playlist & play next')).toBeTruthy())
  nameless.up.cancel()
})

it('a video that went from another list than the one it was played from: that one’s name', async () => {
  const end = atEnd(fake({ removed: async () => ({ id: 1, listTitle: 'Other shelf', auto: true }) }))
  await vi.waitFor(() => expect(end.text()).toContain('✓ Removed from Other shelf (watched)'))
  end.up.cancel()
})

it('asking what was removed fails: removing by hand is still offered', async () => {
  const end = atEnd(fake({ removed: () => Promise.reject(new Error('offline')) }))
  await vi.waitFor(() => expect(end.button(REMOVE)).toBeTruthy())
})

it('a list that is no playlist: the source’s own words, and the player’s for one left out', async () => {
  const words = { theList: 'the folder', privateList: 'Private folder', changeFailed: "Couldn't change the folder.", undoLost: 'It may be back in the folder.' }
  const nameless = atEnd(fake({ words, title: () => undefined, remove: () => Promise.reject(new HttpError(409, 'x', 'quota')) }))
  await nameless.tap('Remove from the folder & play next')
  await vi.waitFor(() => expect(nameless.alert()).toBe("Couldn't change the folder."))
  nameless.up.cancel()

  const undo = () => Promise.reject(new TypeError('Failed to fetch'))
  const gone = (over: Partial<ListEnd>) => atEnd(fake({ title: () => null, undo, removed: async () => ({ id: 1, listTitle: null, auto: true }), ...over }))
  const own = gone({ words })
  await own.tap('Undo')
  await vi.waitFor(() => expect(own.alert()).toBe('It may be back in the folder.'))
  expect(own.text()).toContain('✓ Removed from Private folder (watched)')
  own.up.cancel()
  const some = gone({ words: { theList: 'the folder' } })
  await some.tap('Undo')
  await vi.waitFor(() => expect(some.alert()).toContain('back in the playlist'))
  expect(some.text()).toContain('Private playlist')
  some.up.cancel()
})

it('a source without a list has no such part', () => {
  expect(listEndOf({} as PlaybackSource)).toBeUndefined()
})

it("a source's list for the video before: one that throws, or has none, says nothing", async () => {
  const ended = { id: 'a', videoTitle: 'Coastal Drive', offerRemove: true, title: 'My shelf' }
  const of = (listEndFor?: PlaybackSource['listEndFor']) => listEndForOf({ listEndFor } as PlaybackSource)
  expect(of()).toBeUndefined()
  expect(of(() => undefined)!(ended)).toBeUndefined()
  expect(of(() => { throw new Error('x') })!(ended)).toBeUndefined()
  const listEndFor = vi.fn(() => fake())
  expect(of(listEndFor)!(ended)!.videoTitle).toBe('Coastal Drive')
  expect(listEndFor).toHaveBeenCalledWith(ended)
})
