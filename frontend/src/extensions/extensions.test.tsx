import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import App from '@/App'
import { sources } from '@/extensions/example'
import { useExampleList, useExampleRemoval } from '@/extensions/example/list'
import { inboxPlayHref } from '@/extensions/inbox'
import { sendRefusal } from '@/features/tube/api/use-inbox'
import { tubeTranslator } from '@/features/tube/lib/strings'
import { ApiError } from '@/lib/api/client'
import { HttpError } from '@/player/api'
import { CarVideoElement } from '@/player/car-video'
import type { EngineCallbacks, StreamEngine } from '@/player/engines/types'
import type { NextAfter } from '@/extensions/types'
import type { PlaybackSource } from '@/player/source'
import { addressHere, extensionSource, RESERVED_PARAMS, startExtension, upNextOf } from '@/player/extension'
import { takeReturn } from '@/player/returning'
import { createWrapper } from '@/test/render'

// The app and the player built with the example extension (src/extensions/example).
vi.mock('virtual:bsf-extensions', () => import('./example'))

let sent: unknown[] = []
const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, via: 'device', profile_id: 1, profile_name: 'Me', is_owner: true })),
  http.get('*/api/tube/home', () => HttpResponse.json({ continue_watching: [], playlists: [], feed: [], recommended: [] })),
  http.get('*/api/inbox', () => HttpResponse.json({ items: sent, cursor: sent.length })),
  http.post('*/api/inbox/:id/dismiss', () => new HttpResponse(null, { status: 204 })),
  http.get('*/api/inbox/wait', () => new Promise<never>(() => {})),
  http.get('*/api/*', () => HttpResponse.json({ detail: 'not in this test' }, { status: 404 })),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  // jsdom has neither.
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => {
  window.dispatchEvent(new Event('pagehide')) // ends the players' timers
  sent = []
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
afterAll(() => server.close())

function open(path: string) {
  window.history.replaceState(null, '', path)
  const Wrapper = createWrapper()
  render(<Wrapper><App /></Wrapper>)
}

const HELLO = 'Videos from example.com'

it('home has a source switch, YouTube first, that leads to the extension and back', async () => {
  open('/')
  const pick = within(await screen.findByRole('navigation', { name: 'Video source' }))
  expect(pick.getAllByRole('link').map((l) => l.textContent)).toEqual(['YouTube', 'Example Videos'])
  expect(pick.getByRole('link', { current: 'page' }).textContent).toBe('YouTube')
  fireEvent.click(pick.getByRole('link', { name: 'Example Videos' }))
  expect(await screen.findByRole('heading', { name: HELLO })).toBeTruthy()
  expect(window.location.pathname).toBe('/example')
  const there = within(screen.getByRole('navigation', { name: 'Video source' }))
  expect(there.getByRole('link', { current: 'page' }).textContent).toBe('Example Videos')
  // The app's own chips, for its sections.
  const chips = within(screen.getByRole('navigation', { name: 'Sections' }))
  expect(chips.getAllByRole('link').map((l) => l.textContent)).toEqual(['New', 'Popular'])
  fireEvent.click(there.getByRole('link', { name: 'YouTube' }))
  expect(await screen.findByRole('link', { name: 'BackseatFin' })).toBeTruthy()
})

it('an extension screen speaks the app\'s language', async () => {
  localStorage.setItem('backseatfin:lang', 'zh')
  open('/example')
  expect(await screen.findByRole('heading', { name: '来自 example.com 的视频' })).toBeTruthy()
})

it('Settings has the extension\'s card', async () => {
  open('/settings')
  expect(await screen.findByText('Example Videos: no account needed')).toBeTruthy()
})

it('the player takes an extension\'s source by its parameter, never one of its own', () => {
  const pick = (search: string) => extensionSource(new URLSearchParams(search))?.server
  expect(pick('example=first&t=5')).toBe('Example Videos')
  expect(pick('item=5')).toBeUndefined()
  expect(pick('example=')).toBeUndefined()
  for (const param of RESERVED_PARAMS)
    expect(extensionSource(new URLSearchParams({ [param]: 'x' }), [{ param, server: 'X', load: vi.fn() }])).toBeUndefined()
})

it('plays it, with the way back in this app only', async () => {
  window.history.replaceState(null, '', '/play?example=first&back=/example')
  await startExtension(extensionSource(new URLSearchParams(window.location.search))!)
  expect(document.querySelector('car-video')).toBeTruthy()
  // Back is a page load here: the player tells the app that it's a return.
  document.querySelector<HTMLElement>('.cm-top button')!.click()
  expect(takeReturn()).toBe(true)
  document.body.replaceChildren()
  // What the source refuses is said, and Back never leaves the app.
  window.history.replaceState(null, '', '/play?example=NOT-ONE&back=//evil.example.org')
  await startExtension(extensionSource(new URLSearchParams(window.location.search))!)
  expect(document.querySelector('.cm-message p')?.textContent).toBe("Couldn't load: not a video of Example Videos")
  expect(document.querySelector('.cm-message a')?.getAttribute('href')).toBe('/')
})

it('a player that is left runs no timer on, and one that comes back does', async () => {
  vi.useFakeTimers()
  try {
    window.history.replaceState(null, '', '/play?example=first&back=/example')
    await startExtension(extensionSource(new URLSearchParams(window.location.search))!)
    document.querySelector('car-video')!.dispatchEvent(new Event('ended')) // "Up next" counts down
    await vi.advanceTimersByTimeAsync(0)
    const upNext = () => document.querySelector('.cm-upnext-label')!.textContent
    const before = upNext()
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(upNext()).toBe(before)
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(upNext()).not.toBe(before)

    window.dispatchEvent(new Event('pagehide'))
    document.body.replaceChildren()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

const now = () => new Date().toISOString()
const card = (source: string, id: string, title: string, more: object = {}) => ({ video: { source, id, title, is_live: false, ...more }, sent_at: now(), dismissed: false })

it("a sent video of the extension plays and opens through it, YouTube's as before", async () => {
  sent = [card('example', 'example:a1', 'An Example', { part: 3 }), card('youtube', 'vid00000001', 'A YouTube One')]
  open('/')
  const banner = await screen.findByRole('status', { name: 'Sent from your phone' })
  expect(within(banner).getByText('Example Videos · Part 3')).toBeTruthy()
  expect(within(banner).getByRole('link', { name: 'Play' }).getAttribute('href')).toBe('/play?example=a1&back=%2F')
  expect(within(banner).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/example')
  const inRow = (name: RegExp) => screen.getAllByRole('link', { name }).find((l) => l.querySelector('h3'))!
  await waitFor(() => expect(inRow(/An Example/).getAttribute('href')).toBe('/example'))
  expect(inRow(/A YouTube One/).getAttribute('href')).toBe('/v/vid00000001')
})

it("Play goes on where the source's own resume point is, YouTube's as before", async () => {
  sent = [card('example', 'example:a1', 'An Example', { part: 7, part_count: 12, position_seconds: 125.7 })]
  open('/')
  const banner = await screen.findByRole('status', { name: 'Sent from your phone' })
  expect(within(banner).getByText('Example Videos · Part 7 / 12')).toBeTruthy()
  expect(within(banner).getByRole('link', { name: 'Play' }).getAttribute('href')).toBe('/play?example=a1&t=125&back=%2F')
  const youtube = { source: 'youtube', id: 'vid00000001', title: 'x', is_live: false, position_seconds: 9.9 }
  expect(inboxPlayHref(youtube, '/')).toBe('/play?yt=vid00000001&t=9&back=%2F')
})

it("a play address that says where to start keeps it", () => {
  const inbox = sources[0].inbox!
  const play = vi.spyOn(inbox, 'play').mockReturnValue('/play?example=a1&t=5')
  expect(inboxPlayHref({ source: 'example', id: 'example:a1', title: 'x', is_live: false, position_seconds: 80 }, '/')).toBe('/play?example=a1&t=5&back=%2F')
  play.mockRestore()
})

const refusedBy = (detail: object) =>
  http.post('*/api/inbox/resolve', () => HttpResponse.json({ detail: { reason: 'refused', message: 'in English', ...detail } }, { status: 422 }))

it("the phone says why an extension can't send a video, in the extension's words", async () => {
  server.use(refusedBy({ source: 'example', code: 'members_only' }))
  open('/send?text=https%3A%2F%2Fvideos.example.com%2Fmembers%2Fa1')
  expect((await screen.findByRole('alert')).textContent).toBe('That video is for members of Example Videos.')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send to car' }).disabled).toBe(true)
  expect(screen.getByText(/^Send straight from YouTube or Example Videos: /)).toBeTruthy()
})

it.each([{ source: 'example', code: 'another' }, { source: 'unknown', code: 'members_only' }, {}])('a refusal this build has no words for: %j', async (detail) => {
  server.use(refusedBy(detail))
  open('/send?text=https%3A%2F%2Fvideos.example.com%2Fmembers%2Fa1')
  expect((await screen.findByRole('alert')).textContent).toBe("This can't be sent to the car.")
})

it.each([
  ['en', { zh: '这个视频仅限会员。' }, 'in English'],
  ['zh', { zh: '这个视频仅限会员。' }, '这个视频仅限会员。'],
  ['de', { zh: '这个视频仅限会员。' }, 'in English'],
  ['zh', null, '这个不能发送到车上。'],
] as const)("without the app half's words, the server half's: %s %j", (lang, words, says) => {
  const error = new ApiError(422, 'in English', 'refused', { source: 'example', code: 'another', ...(words && { words }) })
  expect(sendRefusal(error, tubeTranslator(lang), lang)).toBe(says)
  // The app half's come first.
  const known = new ApiError(422, 'in English', 'refused', { source: 'example', code: 'members_only', words: { zh: 'x' } })
  expect(sendRefusal(known, tubeTranslator('zh'), 'zh')).toBe('这个视频仅限 Example Videos 会员观看。')
})

/** The player on the example's video, its stream closed by the server with this reason. */
async function closedWith(reason: string) {
  const callbacks: EngineCallbacks[] = []
  const connect = vi.spyOn(CarVideoElement, 'engineFactory').mockImplementation(async (_kind, _canvas, _url, cb) => {
    callbacks.push(cb)
    return { elapsed: () => 0, lastFrameAt: () => 0, unlockAudio() {}, setVolume() {}, stats: () => ({}), destroy() {} } as unknown as StreamEngine
  })
  window.history.replaceState(null, '', '/play?example=first&back=/example')
  await startExtension(extensionSource(new URLSearchParams(window.location.search))!)
  await vi.waitFor(() => expect(callbacks).toHaveLength(1))
  callbacks[0].onError(reason, 'connection', 1013)
  const panel = document.querySelector<HTMLElement>('.cm-error')!
  expect(panel.hidden).toBe(false)
  return { text: panel.querySelector('p')!.textContent, retry: panel.querySelector('button')!, connect }
}

it.each([
  ['example_blocked', 'Example Videos is resting. Try again in a minute.'],
  ['other_blocked', 'Example Videos blocked the server for a moment. Try again in a minute.'],
  ['the server is busy, try again in a minute', 'All streams are busy. Try again in a moment.'],
])('the player words the close reason %s, with Retry', async (reason, text) => {
  const said = await closedWith(reason)
  expect(said.text).toBe(text)
  expect(said.connect).toHaveBeenCalledTimes(1)
  said.retry.click()
  await vi.waitFor(() => expect(said.connect).toHaveBeenCalledTimes(2))
  said.connect.mockRestore()
})

/** The example's player at the end of this video. */
async function ended(item: string, more = '') {
  window.history.replaceState(null, '', `/play?example=${item}&back=/example${more}`)
  await startExtension(extensionSource(new URLSearchParams(window.location.search))!)
  document.querySelector('car-video')!.dispatchEvent(new Event('ended'))
  await new Promise((r) => setTimeout(r))
  return document.querySelector<HTMLElement>('.cm-upnext')!
}

it('at the end the player offers the next video of the source, when there is one', async () => {
  const next = await ended('first')
  expect(next.hidden).toBe(false)
  expect(next.textContent).toContain('The Second Example')
  document.body.replaceChildren()
  expect((await ended('second')).hidden).toBe(true)
})

it('from its list, the end offers what the source can do with it', async () => {
  const part = async (item: string) => {
    document.body.replaceChildren()
    const panel = await ended(item, '&from=list')
    await vi.waitFor(() => expect(panel.querySelector('.cm-upnext-part')?.childElementCount).toBeTruthy())
    return panel
  }
  const tap = (panel: HTMLElement, text: string) => Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === text)!.click()
  expect((await part('first')).textContent).toContain('Remove from Example folder & play next')

  const second = await part('second') // the last one, gone by itself
  expect(second.textContent).toContain('✓ Removed from Example folder (watched)')
  tap(second, 'Undo')
  await vi.waitFor(() => expect(second.textContent).toContain('Put back in Example folder'))

  const locked = await part('locked')
  tap(locked, 'Remove from Example folder')
  await vi.waitFor(() => expect(locked.querySelector('[role=alert]')?.textContent).toBe('That video is locked.'))
})

it('the next video is played in this app only', async () => {
  const here = window.location.origin
  for (const elsewhere of ['https://evil.example.org/play', '//evil.example.org/play', '/\\evil.example.org', 'javascript:alert(1)', 'data:text/html,x', 'http://', `blob:${here}/0b7c`])
    expect(addressHere(elsewhere), elsewhere).toBeNull()
  expect(addressHere('/play?example=second&back=%2Fexample')).toBe(`${here}/play?example=second&back=%2Fexample`)
  // In full: its path alone would be "//evil.example.org", another host.
  expect(addressHere(`${here}//evil.example.org`)).toBe(`${here}//evil.example.org`)

  const go = vi.fn()
  const offering = (answer: { title: string; href: string } | null) => upNextOf({ upNext: async () => answer } as PlaybackSource, go)!
  expect(await offering({ title: 'x', href: 'https://evil.example.org/play' })()).toBeNull()
  expect(await offering(null)()).toBeNull()
  const next = await offering({ title: 'Second', href: '/play?example=second' })()
  expect(next!.title).toBe('Second')
  next!.play()
  expect(go.mock.calls).toEqual([[`${here}/play?example=second`]])
  expect(upNextOf({} as PlaybackSource)).toBeUndefined()
})

it('a source that is blocked while its video loads says so too, with Retry', async () => {
  const load = async () => ({ default: async () => { throw new HttpError(503, 'in English', 'example_blocked') } })
  window.history.replaceState(null, '', '/play?example=first&back=/example')
  await startExtension({ ...extensionSource(new URLSearchParams('example=first'))!, load })
  expect(document.querySelector('.cm-message p')?.textContent).toBe('Example Videos is resting. Try again in a minute.')
  expect(document.querySelector('.cm-message button')?.textContent).toBe('Retry')
  expect(document.querySelector('.cm-message a')?.getAttribute('href')).toBe('/example')
})

it('a source this build does not know is left out of the car', async () => {
  sent = [card('unknown', 'x:1', 'From Elsewhere'), card('youtube', 'vid00000001', 'A YouTube One')]
  open('/')
  const banner = await screen.findByRole('status', { name: 'Sent from your phone' })
  expect(within(banner).getByRole('heading', { name: 'A YouTube One' })).toBeTruthy()
  expect(screen.queryByText('From Elsewhere')).toBeNull()
})

it("the example's list: several removed in one call, one that stays, and Undo", async () => {
  open('/example/list')
  fireEvent.click(await screen.findByRole('button', { name: 'Select' }))
  for (const n of [1, 3]) fireEvent.click(screen.getByRole('checkbox', { name: `Example ${n}` }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove from folder (2)' }))
  const sheet = within(screen.getByRole('dialog', { name: 'Remove 2 videos from My example folder?' }))
  expect(sheet.getByText('Made up: nothing is removed anywhere.')).toBeTruthy()
  fireEvent.click(sheet.getByRole('button', { name: 'Remove' }))
  await screen.findByText('Removing 2…')
  await screen.findByText("1 couldn't be removed (locked)")
  expect(screen.queryByRole('link', { name: 'Example 1' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Example 3' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(await screen.findByRole('link', { name: 'Example 1' })).toBeTruthy()
})

it("the example's list: what the first Undo left out comes back with the second", async () => {
  open('/example/list')
  fireEvent.click(await screen.findByRole('button', { name: 'Select' }))
  for (const n of [1, 5]) fireEvent.click(screen.getByRole('checkbox', { name: `Example ${n}` }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove from folder (2)' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
  await screen.findByText('Removed 2 videos')
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText("1 couldn't be put back (busy)")
  expect(screen.getByRole('link', { name: 'Example 1' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Example 5' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(await screen.findByRole('link', { name: 'Example 5' })).toBeTruthy()
  expect(screen.getAllByRole('link', { name: /^Example \d/ }).map((a) => a.textContent)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `Example ${n}`))
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it("the example's video: removed from the list by hand, and back", async () => {
  open('/example/list?video=ex2')
  fireEvent.click(await screen.findByRole('button', { name: 'Remove from My example folder' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
  await screen.findByText('Removed from My example folder')
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(await screen.findByRole('button', { name: 'Remove from My example folder' })).toBeTruthy()
})

it("the example's video removed twice (the first answer was lost): Undo puts it back in its place", async () => {
  const { result } = renderHook(() => ({ list: useExampleList().data, one: useExampleRemoval('ex2') }), { wrapper: createWrapper() })
  const ids = () => result.current.list?.videos.map((v) => v.id)
  await waitFor(() => expect(ids()).toHaveLength(6))
  await act(() => result.current.one.remove())
  await waitFor(() => expect(ids()).not.toContain('ex2'))
  const again = await act(() => result.current.one.remove())
  await act(() => result.current.one.undo(again))
  await waitFor(() => expect(ids()).toEqual(['ex1', 'ex2', 'ex3', 'ex4', 'ex5', 'ex6']))
})

it.each<[string, Error, string | null]>([
  ['paid', new HttpError(402, 'This episode has to be paid for', 'paid'), 'Couldn\'t load: This episode has to be paid for'],
  ['blocked for now', new HttpError(503, 'in English', 'example_blocked'), 'Example Videos is resting. Try again in a minute.'],
  ['signed out', new HttpError(401, 'x'), null],
])('a video that fails to load offers the next one, on a tap only: %s', async (_, error, says) => {
  const upNext = vi.fn(async () => ({ title: 'The Second Example', href: '/play?example=second' }))
  const load = async () => ({ default: async () => { throw error }, upNext })
  window.history.replaceState(null, '', '/play?example=first&back=/example&from=list')
  const source = extensionSource(new URLSearchParams('example=first'))!
  await startExtension({ ...source, load })
  const next = () => document.querySelector('.cm-message .cm-next')
  if (says === null) {
    await new Promise((r) => setTimeout(r, 20))
    expect(next()).toBeNull()
    return
  }
  expect(document.querySelector('.cm-message p')?.textContent).toBe(says)
  await vi.waitFor(() => expect(next()?.textContent).toBe('Play the next one: The Second Example'))
  expect(upNext).toHaveBeenCalledWith('first', expect.any(URLSearchParams))
  expect(window.location.search).toContain('example=first') // nothing skips by itself
})

it('a video that fails to load, with nothing after it that can play, only says so', async () => {
  const nothing: NextAfter[] = [async () => null, async () => ({ title: 'x', href: 'https://evil.example.org/play' }), () => { throw new Error('x') }]
  for (const upNext of [undefined, ...nothing]) {
    await startExtension({ ...extensionSource(new URLSearchParams('example=first'))!, load: async () => ({ default: async () => { throw new Error('gone') }, upNext }) })
    await new Promise((r) => setTimeout(r, 20))
    expect(document.querySelector('.cm-message p')?.textContent).toBe("Couldn't load: gone")
    expect(document.querySelector('.cm-next')).toBeNull()
  }
})
