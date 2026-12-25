import { onlineManager } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

import type { Batch, BatchProgress, PlaylistPage } from '@/features/tube/types'
import { createWrapper } from '@/test/render'

import { TubePlaylistScreen } from './tube-playlist-screen'

const ID = 'PLmine0000001'
const id = (n: number) => `vid${String(n).padStart(8, '0')}`
const video = (n: number) => ({ id: id(n), title: `Video ${n}`, is_live: false })

let page: PlaylistPage
let asked: string[][]
let pageReads: number
let progressReads: number
let progress: BatchProgress | null
/** Lets the server's answer to a removal or an undo go. */
let release: () => void
let hold: Promise<void> | null

type Result = Batch['results'][number]
const batch = (results: Result[], stopped: Batch['stopped'] = null) => ({ batch_id: 'b1', playlist_id: ID, results, stopped })
const all = (ids: string[], status: Result['status']): Result[] => ids.map((video_id) => ({ video_id, status, reason: null }))
let onRemove: (ids: string[]) => Response
let onUndo: () => Response

const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, profile_name: 'Alex', is_owner: true })),
  http.get('*/api/tube/playlists/:id', () => {
    pageReads++
    return HttpResponse.json(page)
  }),
  http.get('*/api/tube/playlists/:id/batch', () => {
    progressReads++
    return HttpResponse.json(progress)
  }),
  http.post('*/api/tube/playlists/:id/items/remove', async ({ request }) => {
    const { video_ids } = (await request.json()) as { video_ids: string[] }
    asked.push(video_ids)
    await hold
    return onRemove(video_ids)
  }),
  http.post('*/api/tube/removals/batches/b1/undo', async () => onUndo()),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  page = {
    playlist: { id: ID, title: 'For the car', video_count: 5 },
    videos: [1, 2, 3, 4, 5].map(video) as PlaylistPage['videos'],
    following: true,
    owned: true,
    finished: [id(4), id(2)],
  }
  asked = []
  pageReads = 0
  progressReads = 0
  progress = { action: 'removing', done: 1, total: 3 }
  hold = null
  onRemove = (ids) => HttpResponse.json(batch(all(ids, 'removed')))
  onUndo = () => HttpResponse.json(batch(all(asked[0], 'restored')))
})
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

async function show() {
  const Wrapper = createWrapper()
  const view = render(<TubePlaylistScreen id={ID} />, { wrapper: Wrapper })
  await screen.findByRole('heading', { level: 1 })
  return view
}
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const box = (n: number) => screen.getByRole('checkbox', { name: `Video ${n}` })
const confirm = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
const titles = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
const refusal = (reason: string, status: number) => HttpResponse.json({ detail: { reason, message: 'x' } }, { status })

it("someone else's playlist has no way to remove", async () => {
  page.owned = false
  await show()
  expect(screen.queryByRole('button', { name: 'Select' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Remove watched/ })).toBeNull()
})

it('"Remove watched" counts what was watched, and is not there when nothing was', async () => {
  const view = await show()
  expect(screen.getByRole('button', { name: 'Remove watched (2)' })).toBeTruthy()
  view.unmount()
  page.finished = []
  await show()
  expect(screen.getByRole('button', { name: 'Select' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Remove watched/ })).toBeNull()
})

it('choosing: a tap toggles instead of opening, "Select watched" adds, Cancel leaves', async () => {
  await show()
  tap('Select')
  expect(screen.queryByRole('link', { name: /Video 1/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Remove from playlist (0)' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(box(1))
  fireEvent.click(box(3))
  fireEvent.click(box(3))
  expect(box(1).getAttribute('aria-checked')).toBe('true')
  expect(box(3).getAttribute('aria-checked')).toBe('false')
  tap('Select watched')
  expect(screen.getByRole('button', { name: 'Remove from playlist (3)' })).toBeTruthy()
  tap('Cancel')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(asked).toEqual([])
})

it('nothing is removed before the question is answered', async () => {
  await show()
  tap(/Remove watched/)
  const sheet = screen.getByRole('dialog', { name: 'Remove 2 videos from For the car?' })
  expect(within(sheet).getByText("They're removed on YouTube too.")).toBeTruthy()
  expect(within(sheet).queryByText(/left for another time/)).toBeNull()
  fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(asked).toEqual([])
})

it('more than 50 watched: the 50 most recent now, and it says how many are left', async () => {
  const many = Array.from({ length: 62 }, (_, i) => i + 1)
  page.videos = many.map(video) as PlaylistPage['videos']
  page.finished = many.map(id).reverse()
  await show()
  tap('Remove watched (62)')
  const sheet = screen.getByRole('dialog', { name: 'Remove 50 videos from For the car?' })
  expect(within(sheet).getByText('50 now, the most recently watched first. 12 left for another time.')).toBeTruthy()
  confirm()
  await screen.findByText('Removed 50 videos')
  expect(asked).toEqual([many.map(id).reverse().slice(0, 50)])
  expect(screen.getByRole('button', { name: 'Remove watched (12)' })).toBeTruthy()
})

it('while removing: how far it is, and no second batch', async () => {
  hold = new Promise((r) => (release = r))
  await show()
  tap('Select')
  fireEvent.click(box(1))
  fireEvent.click(box(2))
  fireEvent.click(box(5))
  tap('Remove from playlist (3)')
  confirm()
  expect((await screen.findByText('Removing 1/3…')).getAttribute('role')).toBe('status')
  expect(screen.queryByRole('button', { name: /Remove from playlist/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true)
  expect(box(3).hasAttribute('disabled')).toBe(true)
  release()
  await screen.findByText('Removed 3 videos')
  expect(asked).toEqual([[id(1), id(2), id(5)]])
  expect(titles()).toEqual(['Video 3', 'Video 4'])
  expect(screen.getByText('2 videos')).toBeTruthy()
  expect(pageReads).toBe(1) // changed by the answer, not by asking YouTube again
})

it('says what failed and why next to Undo, and Undo puts the rest back in place', async () => {
  onRemove = (ids) =>
    HttpResponse.json(
      batch(
        [
          { video_id: ids[0], status: 'removed', reason: null },
          { video_id: ids[1], status: 'failed', reason: 'quota' },
          { video_id: ids[2], status: 'not_tried', reason: null },
        ],
        'quota',
      ),
    )
  onUndo = () => HttpResponse.json(batch(all([asked[0][0]], 'restored')))
  await show()
  tap('Select')
  for (const n of [2, 3, 4]) fireEvent.click(box(n))
  tap(/Remove from playlist/)
  confirm()
  await screen.findByText('Removed from For the car')
  expect(screen.getByText("2 couldn't be removed (Google's daily limit is used up)")).toBeTruthy()
  expect(titles()).toEqual(['Video 1', 'Video 3', 'Video 4', 'Video 5'])
  expect(screen.getByRole('button', { name: 'Remove watched (1)' })).toBeTruthy()
  tap('Undo')
  await screen.findByText('Back in the playlist: 1')
  expect(titles()).toEqual([1, 2, 3, 4, 5].map((n) => `Video ${n}`))
  expect(screen.getByRole('button', { name: 'Remove watched (2)' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('Undo stopped by the quota says how many came back and that the rest cannot today', async () => {
  onUndo = () =>
    HttpResponse.json(
      batch(
        [
          { video_id: id(2), status: 'restored', reason: null },
          { video_id: id(4), status: 'failed', reason: 'quota' },
        ],
        'quota',
      ),
    )
  await show()
  tap(/Remove watched/)
  confirm()
  await screen.findByText('Removed 2 videos')
  tap('Undo')
  await screen.findByText("Put back 1. The other 1 can't be put back today (Google's daily limit is used up)")
  expect(titles()).toEqual(['Video 1', 'Video 2', 'Video 3', 'Video 5'])
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('Undo refused by the quota from the start says the same; refused for now, it can be tried again', async () => {
  onUndo = () => refusal('unavailable', 503)
  await show()
  tap(/Remove watched/)
  confirm()
  await screen.findByText('Removed 2 videos')
  tap('Undo')
  await screen.findByText("Couldn't reach Google. Try again in a moment.")
  onUndo = () => refusal('quota', 503)
  tap('Undo')
  await screen.findByText("Put back 0. The other 2 can't be put back today (Google's daily limit is used up)")
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('nothing removed: says why, and the choice stays', async () => {
  onRemove = () => refusal('quota', 503)
  await show()
  tap('Select')
  fireEvent.click(box(1))
  tap(/Remove from playlist/)
  expect(screen.getByRole('dialog', { name: 'Remove from For the car?' })).toBeTruthy()
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain("Google's daily limit for changes is used up")
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  expect(box(1).getAttribute('aria-checked')).toBe('true')
})

it('Google needs connecting: a way to Settings; not the account\'s any more: the buttons go', async () => {
  onRemove = () => refusal('reconnect', 409)
  await show()
  tap(/Remove watched/)
  confirm()
  expect((await screen.findByRole('link', { name: 'Open Settings' })).getAttribute('href')).toBe('/settings#google')
  onRemove = () => refusal('not_owned', 409)
  page.owned = false
  tap(/Remove watched/)
  confirm()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Select' })).toBeNull())
  expect(screen.getByRole('alert').textContent).toContain("isn't your Google account's")
})

it('a proxy that gave up: says the server may still be at it, and reads the page again once it is done', async () => {
  onRemove = () => new HttpResponse('<html>504 Gateway Time-out</html>', { status: 504 })
  await show()
  tap(/Remove watched/)
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('may still be working on it')
  await waitFor(() => expect(pageReads).toBe(2)) // at once; the batch is still running
  expect(titles()).toHaveLength(5)
  page.videos = page.videos.filter((v) => ![id(2), id(4)].includes(v.id))
  progress = null
  await waitFor(() => expect(titles()).toEqual(['Video 1', 'Video 3', 'Video 5']), { timeout: 3000 })
  expect(pageReads).toBe(3)
  const asked = progressReads
  await new Promise((r) => setTimeout(r, 1500)) // regression: it went on asking every second
  expect(progressReads).toBe(asked)
})

it.each([
  ['the connection drops', () => HttpResponse.error()],
  ['a bare 500', () => new HttpResponse('Internal Server Error', { status: 500 })],
])('%s while removing or putting back: followed until the batch is over, then read again, with no Undo', async (_, noAnswer) => {
  const answer = onRemove
  onRemove = noAnswer
  const said = async () => (await screen.findByRole('alert')).textContent
  /** Nothing is read again while the batch runs (but for the read at once), then once more. */
  const followed = async (videos: number[]) => {
    const running = progressReads
    await waitFor(() => expect(progressReads).toBeGreaterThan(running + 1), { timeout: 4000 })
    const reads = pageReads
    page.videos = videos.map(video) as PlaylistPage['videos']
    progress = null
    await waitFor(() => expect(titles()).toEqual(videos.map((n) => `Video ${n}`)), { timeout: 3000 })
    expect(pageReads).toBe(reads + 1)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  }
  await show()
  tap(/Remove watched/)
  confirm()
  expect(await said()).toContain('may still be working on it')
  await followed([1, 2, 3, 5]) // it got to one of the two

  onRemove = answer
  tap('Remove watched (1)')
  confirm()
  await screen.findByText('Removed from For the car')
  onUndo = noAnswer
  progress = { action: 'restoring', done: 0, total: 1 }
  tap('Undo')
  expect(await said()).toContain('may still be working on it')
  await followed([1, 2, 3, 4, 5])
}, 15_000)

it.each(['nothing answers', 'the browser says it is offline'])('an outage takes the progress with it (%s): asked on once it is back, then the page is read again', async (how) => {
  let out = false
  const offline = how !== 'nothing answers'
  server.use(
    http.get('*/api/tube/playlists/:id/batch', () => {
      if (out) return HttpResponse.error()
      progressReads++
      return HttpResponse.json(progress)
    }),
  )
  onRemove = () => {
    out = true
    if (offline) onlineManager.setOnline(false)
    return HttpResponse.error()
  }
  try {
    await show()
    tap(/Remove watched/)
    confirm()
    expect((await screen.findByRole('alert')).textContent).toContain('may still be working on it')
    await new Promise((r) => setTimeout(r, 1200)) // asked in vain meanwhile
    expect(titles()).toHaveLength(5)
    out = false // back, and the batch still runs
    if (offline) onlineManager.setOnline(true)
    const before = progressReads
    await waitFor(() => expect(progressReads).toBeGreaterThan(before), { timeout: 3000 })
    expect(screen.getByRole('alert').textContent).toContain('may still be working on it')
    page.videos = [1, 3, 5].map(video) as PlaylistPage['videos']
    progress = null
    await waitFor(() => expect(titles()).toEqual(['Video 1', 'Video 3', 'Video 5']), { timeout: 3000 })
    expect(screen.getByRole('alert').textContent).toContain('This is the list as it is now.')
  } finally {
    onlineManager.setOnline(true)
  }
}, 15_000)

it('the Undo is gone with the page', async () => {
  const view = await show()
  tap(/Remove watched/)
  confirm()
  await screen.findByRole('button', { name: 'Undo' })
  view.unmount()
  await show()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})
