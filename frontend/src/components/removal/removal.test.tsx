import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'

import { ApiError } from '@/lib/api/client'
import { createWrapper } from '@/test/render'

import { type Batch, type BatchResult, type ListWords, type Reasons, RemoveAfterPlaySwitch, RemoveOne, RemoveSeveralButtons, RemoveSeveralPanel, SelectRow, useRemoveSeveral } from '.'

// A made-up source with its own answers and its own reasons.
interface FakeBatch extends Batch {
  receipt: number
}
const reasons: Reasons = {
  locked: { text: 'The shelf is locked.', short: 'locked' },
  closed: { text: 'Closed for today.', short: 'closed', overForToday: true },
  card: { text: 'No card.', short: 'no card', settings: '/settings#example' },
}
const results = (ids: string[], status: BatchResult['status'], reason?: string): BatchResult[] => ids.map((video_id) => ({ video_id, status, reason }))

const remove = vi.fn<(ids: string[]) => Promise<FakeBatch>>()
const undo = vi.fn<(batch: FakeBatch) => Promise<FakeBatch>>()
const reread = vi.fn()
const onError = vi.fn()
let progress: (() => Promise<{ done: number; total: number } | null>) | undefined
let count: number
beforeEach(() => {
  vi.resetAllMocks()
  progress = undefined
  count = 5
  remove.mockImplementation(async (ids) => ({ receipt: 7, results: results(ids, 'removed') }))
  undo.mockImplementation(async (batch) => ({ receipt: 7, results: results(batch.results.map((r) => r.video_id), 'restored') }))
})

function Page({ words }: { words?: ListWords }) {
  const [list, setList] = useState(() => {
    const videos = Array.from({ length: count }, (_, i) => ({ id: `v${i + 1}`, title: `Video ${i + 1}` }))
    return { videos, finished: count > 5 ? videos.map((v) => v.id).reverse() : ['v4', 'v2'] }
  })
  const several = useRemoveSeveral({ list, change: (update) => setList((now) => ({ finished: [], ...update(now) })), remove, undo, progress, reread, onError })
  return (
    <>
      <RemoveSeveralButtons several={several} />
      {several.selecting
        ? list.videos.map((v) => (
            <SelectRow key={v.id} title={v.title} checked={several.chosen.includes(v.id)} watched={several.watched.includes(v.id)} disabled={several.running !== null} onToggle={() => several.toggle(v.id)} />
          ))
        : list.videos.map((v) => <h3 key={v.id}>{v.title}</h3>)}
      <RemoveSeveralPanel several={several} playlist="My shelf" note="Gone from the shelf too." reasons={reasons} words={words} />
    </>
  )
}
const show = (ui = <Page />) => render(ui, { wrapper: createWrapper() })
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const yes = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
const titles = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
const removeWatched = () => {
  tap(/^Remove watched/)
  yes()
}
const lost = () => new ApiError(504, 'Gateway Timeout')

it('a source that removes in one go: no count on the way, results change the page, Undo gets its own answer back', async () => {
  let done!: (batch: FakeBatch) => void
  remove.mockImplementation(() => new Promise((resolve) => (done = resolve)))
  show()
  tap('Remove watched (2)')
  expect(within(screen.getByRole('dialog', { name: 'Remove 2 videos from My shelf?' })).getByText('Gone from the shelf too.')).toBeTruthy()
  yes()
  expect((await screen.findByText('Removing 2…')).getAttribute('role')).toBe('status')
  const batch = { receipt: 42, results: [...results(['v4'], 'removed'), ...results(['v2'], 'already_gone')] }
  await act(async () => done(batch))
  await screen.findByText('Removed 2 videos')
  expect(remove.mock.calls[0][0]).toEqual(['v4', 'v2'])
  expect(titles()).toEqual(['Video 1', 'Video 3', 'Video 5'])
  undo.mockImplementation(async () => ({ receipt: 42, results: results(['v4'], 'restored') }))
  tap('Undo')
  await screen.findByText('Back in the playlist: 1')
  expect(undo.mock.calls[0][0]).toBe(batch)
  expect(titles()).toEqual(['Video 1', 'Video 3', 'Video 4', 'Video 5'])
  expect(reread).not.toHaveBeenCalled()
})

it('at most 50 at once', async () => {
  count = 53
  show()
  tap('Remove watched (53)')
  expect(screen.getByText('50 now, the most recently watched first. 3 left for another time.')).toBeTruthy()
  yes()
  await screen.findByText('Removed 50 videos')
  expect(remove.mock.calls[0][0]).toHaveLength(50)
  expect(remove.mock.calls[0][0][0]).toBe('v53')
})

it("says why in the source's words, and without them that the reason isn't known", async () => {
  remove.mockImplementation(async () => ({
    receipt: 1,
    results: [...results(['v1'], 'removed'), ...results(['v2', 'v3'], 'failed', 'locked'), ...results(['v4'], 'failed', 'constructor'), ...results(['v5'], 'not_tried')],
    stopped: 'mystery',
  }))
  show()
  tap('Select')
  for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box)
  tap('Remove from playlist (5)')
  yes()
  await screen.findByText("4 couldn't be removed (locked · reason unknown)")
  expect(screen.getByText('Removed from My shelf')).toBeTruthy()
})

it('nothing removed: the sentence, and the way to Settings when the source has one', async () => {
  remove.mockRejectedValue(new ApiError(409, 'x', 'locked'))
  show()
  removeWatched()
  expect((await screen.findByRole('alert')).textContent).toBe('The shelf is locked.')
  remove.mockRejectedValue(new ApiError(409, 'x', 'card'))
  removeWatched()
  expect((await screen.findByRole('link', { name: 'Open Settings' })).getAttribute('href')).toBe('/settings#example')
  expect(reread).not.toHaveBeenCalled()
  expect(onError).toHaveBeenCalledTimes(2)
})

it('Undo can be tried again, unless the source is done for today', async () => {
  undo.mockRejectedValueOnce(new ApiError(503, 'x', 'locked'))
  show()
  removeWatched()
  await screen.findByText('Removed 2 videos')
  tap('Undo')
  await screen.findByText('The shelf is locked.')
  undo.mockResolvedValueOnce({ receipt: 7, results: [...results(['v2'], 'restored'), ...results(['v4'], 'failed', 'closed')], stopped: 'closed' })
  tap('Undo')
  await screen.findByText("Put back 1. The other 1 can't be put back today (closed)")
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('no answer and no progress to follow: the list is read again at once, and nothing is promised', async () => {
  remove.mockRejectedValue(lost())
  show()
  removeWatched()
  expect((await screen.findByRole('alert')).textContent).toContain('some of the videos may have been changed')
  expect(reread).toHaveBeenCalledTimes(1)
})

it.each([
  ['the connection drops', () => new TypeError('Failed to fetch')],
  ['a bare 500', () => new ApiError(500, 'Internal Server Error')],
])('no progress and %s: removing or putting back, what it did is unknown', async (_, error) => {
  remove.mockRejectedValueOnce(error())
  show()
  removeWatched()
  expect((await screen.findByRole('alert')).textContent).toBe('No answer came from the server: some of the videos may have been changed. This is the list as it is now.')
  expect(reread).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

  removeWatched()
  await screen.findByText('Removed 2 videos')
  undo.mockRejectedValueOnce(error())
  tap('Undo')
  expect((await screen.findByRole('alert')).textContent).toContain('some of the videos may have been changed')
  expect(reread).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it.each<[string, () => Error]>([
  ['the connection drops', () => new TypeError('Failed to fetch')],
  ...[408, 500, 502, 504, 524].map((status) => [`a bare ${status}`, () => new ApiError(status, 'x')] as [string, () => Error]),
])('%s: followed when there is progress, else read again at once', async (_, error) => {
  progress = async () => ({ done: 1, total: 2 })
  remove.mockRejectedValue(error())
  const view = show()
  removeWatched()
  expect((await screen.findByRole('alert')).textContent).toContain('may still be working on it')
  expect(reread).not.toHaveBeenCalled()
  view.unmount()
  progress = undefined
  show()
  removeWatched()
  expect((await screen.findByRole('alert')).textContent).toContain('some of the videos may have been changed')
  expect(reread).toHaveBeenCalledTimes(1)
})

it('"none is running" from before the answer was lost is not the end of the batch', async () => {
  const ask = vi.fn(async () => null as { done: number; total: number } | null)
  progress = ask
  let drop!: (e: unknown) => void
  remove.mockImplementation(() => new Promise((_, reject) => (drop = reject)))
  show()
  removeWatched()
  await waitFor(() => expect(ask).toHaveBeenCalled()) // asked before the server began
  ask.mockResolvedValue({ done: 1, total: 2 })
  await act(async () => drop(new TypeError('Failed to fetch')))
  await screen.findByRole('alert')
  const asked = ask.mock.calls.length
  await waitFor(() => expect(ask.mock.calls.length).toBeGreaterThan(asked), { timeout: 3000 })
  expect(reread).not.toHaveBeenCalled()
  ask.mockResolvedValue(null)
  await waitFor(() => expect(reread).toHaveBeenCalledTimes(1), { timeout: 3000 })
})

it('a second Undo gets the first one’s answer, and says how many it is putting back', async () => {
  count = 4
  remove.mockImplementation(async (ids) => ({ receipt: 9, results: results(ids, 'removed') }))
  show()
  tap('Select')
  for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box)
  tap('Remove from playlist (4)')
  yes()
  await screen.findByText('Removed 4 videos')
  const first = { receipt: 9, results: [...results(['v4', 'v3', 'v2'], 'restored'), ...results(['v1'], 'failed', 'locked')] }
  undo.mockResolvedValueOnce(first)
  tap('Undo')
  await screen.findByText("1 couldn't be put back (locked)")
  let done!: (batch: FakeBatch) => void
  undo.mockImplementationOnce(() => new Promise((resolve) => (done = resolve)))
  tap('Undo')
  await screen.findByText('Putting back 1…')
  expect(undo.mock.calls[1][0]).toBe(first)
  await act(async () => done({ receipt: 9, results: results(['v4', 'v3', 'v2', 'v1'], 'restored') }))
  await screen.findByText('Back in the playlist: 4')
  expect(titles()).toEqual(['Video 1', 'Video 2', 'Video 3', 'Video 4'])
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('watched counts only the videos the list shows', async () => {
  count = 3 // v4 is watched too, but isn't there
  show()
  tap('Remove watched (1)')
  yes()
  await screen.findByText('Removed from My shelf')
  expect(remove.mock.calls[0][0]).toEqual(['v2'])
})

it('no answer, with progress: followed until it is over, then read again', async () => {
  const ask = vi.fn(async () => ({ done: 1, total: 2 }) as { done: number; total: number } | null)
  progress = ask
  remove.mockRejectedValue(lost())
  show()
  removeWatched()
  expect((await screen.findByRole('alert')).textContent).toContain('may still be working on it')
  expect(reread).not.toHaveBeenCalled()
  ask.mockResolvedValue(null)
  await waitFor(() => expect(reread).toHaveBeenCalledTimes(1), { timeout: 3000 })
  expect(screen.getByRole('alert').textContent).toContain('This is the list as it is now.')
  expect(screen.getByRole('alert').textContent).not.toContain('still be working')
})

it('one video: asks, removes, and Undo gets the answer back', async () => {
  const one = vi.fn(async () => ({ slot: 3, name: 'The Shelf' }))
  const back = vi.fn(async () => {})
  show(<RemoveOne playlist="My shelf" note="“A” goes." reasons={reasons} remove={one} undo={back} reread={reread} playlistOf={(r) => r.name} />)
  tap('Remove from My shelf')
  expect(within(screen.getByRole('dialog', { name: 'Remove from My shelf?' })).getByText('“A” goes.')).toBeTruthy()
  expect(one).not.toHaveBeenCalled()
  yes()
  await screen.findByText('Removed from The Shelf')
  tap('Undo')
  await screen.findByRole('button', { name: 'Remove from My shelf' })
  expect(back.mock.calls).toEqual([[{ slot: 3, name: 'The Shelf' }]])
})

it('one video that stays: why, and the button is still there', async () => {
  show(<RemoveOne playlist="My shelf" reasons={reasons} remove={() => Promise.reject(new ApiError(409, 'x', 'locked'))} undo={async () => {}} reread={reread} onError={onError} />)
  tap('Remove from My shelf')
  yes()
  expect((await screen.findByRole('alert')).textContent).toBe('The shelf is locked.')
  expect(screen.getByRole('button', { name: 'Remove from My shelf' })).toBeTruthy()
  expect(onError).toHaveBeenCalledTimes(1)
  expect(reread).not.toHaveBeenCalled()
})

it.each([
  ['the connection drops', () => new TypeError('Failed to fetch')],
  ['a bare 500', () => new ApiError(500, 'Internal Server Error')],
])('one video and %s: says it may be gone, or back, reads again, and that Undo is over', async (_, error) => {
  const one = vi.fn(async () => 'slot 3')
  const back = vi.fn(async () => {})
  one.mockRejectedValueOnce(error())
  back.mockRejectedValueOnce(error())
  show(<RemoveOne playlist="My shelf" reasons={reasons} remove={one} undo={back} reread={reread} />)
  tap('Remove from My shelf')
  yes()
  expect((await screen.findByRole('alert')).textContent).toBe('No answer came from the server: the video may have been removed.')
  expect(reread).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

  tap('Remove from My shelf')
  yes()
  await screen.findByText('Removed from My shelf')
  expect(screen.queryByRole('alert')).toBeNull()
  tap('Undo')
  expect((await screen.findByRole('alert')).textContent).toBe('No answer came from the server: the video may be back in the playlist.')
  expect(reread).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

  tap('Remove from My shelf')
  yes()
  await screen.findByText('Removed from My shelf')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('one video, and Undo is refused: why, and it can be tried again', async () => {
  const back = vi.fn(async () => {})
  back.mockRejectedValueOnce(new ApiError(503, 'x', 'locked'))
  show(<RemoveOne playlist="My shelf" reasons={reasons} remove={async () => 1} undo={back} reread={reread} />)
  tap('Remove from My shelf')
  yes()
  await screen.findByText('Removed from My shelf')
  tap('Undo')
  expect((await screen.findByRole('alert')).textContent).toBe('The shelf is locked.')
  expect(reread).not.toHaveBeenCalled()
  tap('Undo')
  await screen.findByRole('button', { name: 'Remove from My shelf' })
})

it('the switch shows what was asked, and goes back when the source says no', async () => {
  let refuse!: (e: unknown) => void
  show(<RemoveAfterPlaySwitch enabled={false} hint="Then it goes." reasons={reasons} set={() => new Promise((_, reject) => (refuse = reject))} />)
  const sw = screen.getByRole('switch')
  fireEvent.click(sw)
  await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
  expect(screen.getByText('Then it goes.')).toBeTruthy()
  await act(async () => refuse(new ApiError(409, 'x', 'locked')))
  expect((await screen.findByRole('alert')).textContent).toBe('The shelf is locked.')
  expect(sw.getAttribute('aria-checked')).toBe('false')
})

const folder: ListWords = {
  removeSelected: 'Remove from folder ({n})',
  restored: 'Back in the folder: {n}',
  changeFailed: "Couldn't change the folder: {message}",
  undoLost: 'No answer: it may be back in the folder.',
}

it('a list that is no playlist: the source’s own words, several at once', async () => {
  show(<Page words={folder} />)
  tap('Select')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Video 1' }))
  remove.mockRejectedValueOnce(new ApiError(409, 'no luck', 'unheard_of'))
  tap('Remove from folder (1)')
  yes()
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't change the folder: no luck")
  tap('Remove from folder (1)')
  yes()
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  await screen.findByText('Back in the folder: 1')
  expect(document.body.textContent).not.toMatch(/playlist/i)
})

it('…one, and the switch; a word left out is the app’s', async () => {
  const no = () => Promise.reject(new ApiError(409, 'no luck'))
  const one = (words: ListWords, undo: () => Promise<void>) =>
    show(<RemoveOne playlist="My shelf" reasons={reasons} words={words} remove={async () => ({})} undo={undo} reread={reread} />)
  const undone = async () => {
    tap('Remove from My shelf')
    yes()
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    return (await screen.findByRole('alert')).textContent
  }
  let view = one(folder, () => Promise.reject(new TypeError('Failed to fetch')))
  expect(await undone()).toBe('No answer: it may be back in the folder.')
  view.unmount()
  view = one(folder, no)
  expect(await undone()).toBe("Couldn't change the folder: no luck")
  view.unmount()
  view = one({ restored: 'x' }, no)
  expect(await undone()).toBe("Couldn't change the playlist: no luck")
  view.unmount()
  show(<RemoveAfterPlaySwitch enabled={false} reasons={reasons} words={folder} set={no} />)
  fireEvent.click(screen.getByRole('switch'))
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't change the folder: no luck")
})

it('the choosing bar takes a second row where its buttons do not fit', () => {
  show()
  tap('Select')
  const cancel = screen.getByRole('button', { name: 'Cancel' })
  expect(cancel.parentElement!.className).toContain('flex-wrap')
  for (const b of within(cancel.parentElement!).getAllByRole('button')) expect(b.className).toContain('max-w-full')
})

it('the panel leaves as much room at the end of the page as it covers', () => {
  let resized = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { resized = run } observe() {} disconnect() {} })
  const covers = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(209)
  try {
    const { container } = show()
    act(() => resized())
    const room = container.querySelector<HTMLElement>('[data-slot=removal-room]')!
    expect(room.style.height).toBe('209px')
    covers.mockReturnValue(81)
    act(() => resized())
    expect(room.style.height).toBe('81px')
  } finally {
    covers.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('one video: a long list name wraps in the button', () => {
  const name = 'A very long name for a list that is wider than any phone'
  show(<RemoveOne playlist={name} reasons={reasons} remove={async () => ({})} undo={async () => {}} reread={reread} />)
  const { className } = screen.getByRole('button', { name: `Remove from ${name}` })
  expect(className).toContain('max-w-full')
  expect(className).toContain('whitespace-normal')
  expect(className).not.toContain('whitespace-nowrap')
})
