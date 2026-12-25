import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { overlay as example } from '@/extensions/example/overlay'

import { CarVideoElement } from './car-video'
import { type BandInput, bandOf, createOverlayLayer, type Overlay, overlayText, type OverlayStage, type OverlayVideo } from './overlay'
import { type MountOptions, mountPlayer } from './page'
import { readAppParams } from './params'
import { SERVER_LEVELS } from './quality'
import type { PlaybackSource } from './source'

const CAR = { box: { x: 0, y: 0, width: 804, height: 638 }, topBar: 80, buttons: 271 }
const HD = { videoWidth: 1280, videoHeight: 720 }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
})
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each<[string, BandInput, number[]]>([
  ['16:9 in the car', { ...CAR, ...HD }, [0, 93, 804, 178]],
  ['2.39:1', { ...CAR, videoWidth: 1920, videoHeight: 804 }, [0, 151, 804, 120]],
  ['16:9 in the wide window: the top bar is the edge', { box: { x: 0, y: 0, width: 1306, height: 816 }, topBar: 80, buttons: 360, ...HD }, [0, 80, 1306, 280]],
  ['4:3: not in the bars at the sides', { ...CAR, box: { x: 0, y: 0, width: 1306, height: 600 }, buttons: 252, videoWidth: 640, videoHeight: 480 }, [253, 80, 800, 172]],
  ['captions that reach up', { ...CAR, ...HD, captions: 200 }, [0, 93, 804, 107]],
  ['no room worth it', { ...CAR, ...HD, buttons: 120 }, [0, 93, 804, 0]],
])('the free band: %s', (_, input, [x, y, width, height]) => {
  expect(bandOf(input)).toEqual({ x, y, width, height })
})

/** A layer over a made-up player whose state the test sets. */
function setup({ over = {}, on = true, start = true }: { over?: Partial<Overlay>; on?: boolean; start?: boolean } = {}) {
  if (on) localStorage.setItem('example:x', '1')
  const video = Object.assign(new EventTarget(), { paused: true, ended: false, readyState: 1, currentTime: 0, buffering: false, videoWidth: 0, videoHeight: 0 })
  const controller = document.createElement('div')
  const where: Omit<BandInput, 'videoWidth' | 'videoHeight'> = { ...CAR }
  const run = { tick: vi.fn(), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), ended: vi.fn(), resize: vi.fn(), controls: vi.fn(), changed: vi.fn(), stop: vi.fn() }
  let stage!: OverlayStage
  const begin = vi.fn((s: OverlayStage) => ((stage = s), run))
  const options = [{ id: 'size', label: 'Size', initial: 'm', choices: ['s', 'm', 'l'].map((value) => ({ value, label: value })) }]
  const layer = createOverlayLayer({ key: 'example:x', label: 'X', options, start: begin, ...over }, { video: video as OverlayVideo, controller, lang: 'en', measure: () => where })
  if (start) layer.start()
  const send = (...types: string[]) => types.forEach((type) => video.dispatchEvent(new Event(type)))
  return {
    video, controller, where, run, layer, begin, send,
    stage: () => stage,
    frames: (ms = 100) => {
      run.tick.mockClear()
      vi.advanceTimersByTime(ms)
      return run.tick.mock.calls.length
    },
    /** The first picture is there and plays. */
    playing: () => {
      Object.assign(video, HD, { paused: false, readyState: 4 })
      send('play', 'timeupdate', 'playing')
    },
  }
}

it('switched off, it does nothing at all', () => {
  const s = setup({ on: false })
  const frame = vi.spyOn(window, 'requestAnimationFrame')
  s.playing()
  vi.advanceTimersByTime(1000)
  expect(s.begin).not.toHaveBeenCalled()
  expect(frame).not.toHaveBeenCalled()
  expect(s.layer.el.hidden).toBe(true)
})

it('starts with the first picture, in the band, and ticks with the clock', () => {
  const s = setup()
  s.send('timeupdate')
  expect(s.begin).not.toHaveBeenCalled() // the size isn't known yet
  s.playing()
  expect(s.begin).toHaveBeenCalledOnce()
  expect(s.stage().band()).toEqual({ width: 804, height: 178 })
  expect(s.layer.el.style.top).toBe('93px')
  expect(s.layer.el.hidden).toBe(false)
  expect(s.run.play).toHaveBeenCalledOnce()
  s.video.currentTime = 12.5
  expect(s.frames()).toBeGreaterThan(3)
  expect(s.run.tick).toHaveBeenLastCalledWith(12.5)
})

it('stands while paused and while waiting for data', () => {
  const s = setup()
  s.playing()
  s.video.paused = true
  s.send('timeupdate', 'pause')
  expect(s.run.pause).toHaveBeenCalledOnce()
  expect(s.stage().playing()).toBe(false)
  expect(s.frames()).toBe(0)
  s.video.paused = false
  s.send('play', 'playing')
  expect(s.run.play).toHaveBeenCalledTimes(2)
  expect(s.frames()).toBeGreaterThan(3)
  s.video.buffering = true
  s.send('waiting')
  expect(s.run.pause).toHaveBeenCalledTimes(2)
  expect(s.frames()).toBe(0)
})

it('a seek gives the new time, once, also while paused', () => {
  const s = setup()
  s.playing()
  s.send('timeupdate')
  expect(s.run.seek).not.toHaveBeenCalled()
  s.send('seeking')
  s.video.currentTime = 300
  s.send('timeupdate', 'seeked', 'timeupdate')
  expect(s.run.seek.mock.calls).toEqual([[300]])
  s.video.paused = true
  s.send('pause', 'seeking')
  s.video.currentTime = 10
  s.send('timeupdate', 'seeked')
  expect(s.run.seek).toHaveBeenLastCalledWith(10)
  expect(s.frames()).toBe(0)
})

it('the end stops the clock; played again, it starts from 0', () => {
  const s = setup()
  s.playing()
  s.video.paused = true
  s.send('timeupdate', 'pause', 'ended')
  expect(s.run.pause).toHaveBeenCalledOnce()
  expect(s.run.ended).toHaveBeenCalledOnce()
  expect(s.frames()).toBe(0)
  s.video.currentTime = 0
  s.playing()
  expect(s.run.seek.mock.calls).toEqual([[0]])
  expect(s.frames()).toBeGreaterThan(3)
})

it('the controls come and go: it is told, and its band stays', async () => {
  const s = setup()
  s.playing()
  expect(s.stage().controls()).toBe(true)
  s.controller.setAttribute('userinactive', '')
  await vi.advanceTimersByTimeAsync(0)
  expect(s.run.controls.mock.calls).toEqual([[false]])
  s.video.paused = true // a paused player shows them
  s.send('pause')
  expect(s.run.controls.mock.calls).toEqual([[false], [true]])
  expect(s.run.resize).not.toHaveBeenCalled()
  expect(s.stage().band()).toEqual({ width: 804, height: 178 })
})

it('a resized window, another picture size and tall captions change the band; a lost stream does not', () => {
  const s = setup()
  s.playing()
  Object.assign(s.where, { box: { x: 0, y: 0, width: 1306, height: 816 }, buttons: 360 })
  window.dispatchEvent(new Event('resize'))
  expect(s.run.resize).toHaveBeenLastCalledWith({ width: 1306, height: 280 })
  Object.assign(s.video, { videoWidth: 0, videoHeight: 0 }) // between two streams
  s.send('timeupdate')
  expect(s.run.resize).toHaveBeenCalledOnce()
  Object.assign(s.video, { videoWidth: 1920, videoHeight: 804 })
  s.send('timeupdate')
  expect(s.run.resize).toHaveBeenLastCalledWith({ width: 1306, height: 225 })
  s.where.captions = 300
  s.send('timeupdate')
  expect(s.run.resize).toHaveBeenLastCalledWith({ width: 1306, height: 165 })
  s.where.captions = undefined // it stays small: no jumping with every line
  s.send('timeupdate')
  expect(s.run.resize).toHaveBeenCalledTimes(3)
  s.layer.captionsChanged() // turned off, or others picked
  expect(s.run.resize).toHaveBeenLastCalledWith({ width: 1306, height: 225 })
  s.layer.stop()
  s.layer.captionsChanged()
  expect(s.run.resize).toHaveBeenCalledTimes(4)
})

it('left: told once, its timers and frames stop, and nothing reaches it any more', () => {
  const s = setup()
  s.playing()
  const every = vi.fn()
  s.stage().timers.every(100, every)
  s.stage().el.append(document.createElement('span'))
  vi.advanceTimersByTime(250)
  expect(every).toHaveBeenCalledTimes(2)
  s.layer.stop()
  s.layer.stop()
  expect(s.run.stop).toHaveBeenCalledOnce()
  expect(s.layer.el.childNodes).toHaveLength(0)
  s.stage().timers.after(10, every) // a late answer of its own
  s.send('seeking', 'timeupdate', 'pause', 'ended')
  window.dispatchEvent(new Event('resize'))
  expect(s.frames(1000)).toBe(0)
  expect(every).toHaveBeenCalledTimes(2)
  for (const call of [s.run.seek, s.run.pause, s.run.ended, s.run.resize]) expect(call).not.toHaveBeenCalled()
  s.layer.start() // the browser shows the page again
  expect(s.begin).toHaveBeenCalledTimes(2)
})

it.each(['start', 'tick', 'seek', 'stop'] as const)('one that fails in %s goes, and nothing else does', (where) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fail = () => { throw new Error('x') }
  const s = setup(where === 'start' ? { over: { start: fail } } : {})
  if (where !== 'start') s.run[where].mockImplementation(fail)
  s.playing()
  s.send('seeking', 'timeupdate')
  vi.advanceTimersByTime(100)
  if (where === 'stop') s.layer.stop()
  expect(log).toHaveBeenCalledOnce()
  expect(s.layer.el.hidden).toBe(true)
  expect(s.frames(1000)).toBe(0)
})

it.each<[string, (s: ReturnType<typeof setup>) => void]>([
  ['another picture size', (s) => Object.assign(s.video, { videoWidth: 1920, videoHeight: 804 })],
  ['captions that reach up', (s) => (s.where.captions = 200)],
])('one that fails in resize (%s) is not started again', (_, change) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = setup()
  s.run.resize.mockImplementation(() => { throw new Error('x') })
  s.playing()
  change(s)
  s.send('timeupdate', 'timeupdate')
  expect(log).toHaveBeenCalledOnce()
  expect(s.begin).toHaveBeenCalledOnce()
  expect(s.run.stop).toHaveBeenCalledOnce()
  expect(s.layer.el.hidden).toBe(true)
  expect(s.frames(1000)).toBe(0)
  s.layer.switch(false)
  s.layer.switch(true) // a new try
  expect(s.begin).toHaveBeenCalledTimes(2)
})

it.each(['every', 'after'] as const)('one whose own timer fails (%s) goes too', (kind) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = setup()
  s.playing()
  s.stage().timers[kind](100, () => { throw new Error('x') })
  vi.advanceTimersByTime(1000)
  expect(log).toHaveBeenCalledOnce()
  expect(s.run.stop).toHaveBeenCalledOnce()
  expect(s.frames(1000)).toBe(0)
})

it('switched on after the end, it hears of the new start', () => {
  const s = setup({ on: false })
  s.playing()
  Object.assign(s.video, { paused: true, ended: true, currentTime: 600 })
  s.send('pause', 'ended')
  s.layer.switch(true)
  expect(s.begin).toHaveBeenCalledOnce()
  Object.assign(s.video, { ended: false, currentTime: 0 })
  s.playing()
  expect(s.run.seek.mock.calls).toEqual([[0]])
})

it('the switch and the choices are remembered; an unknown value is the initial one', () => {
  const s = setup({ on: false })
  s.playing()
  expect(s.layer.on).toBe(false)
  s.layer.switch(true)
  expect(localStorage.getItem('example:x')).toBe('1')
  expect(s.stage().values()).toEqual({ size: 'm' })
  s.layer.pick('size', 'l')
  expect(s.run.changed).toHaveBeenCalledWith({ size: 'l' })
  expect(s.stage().values()).toEqual({ size: 'l' })
  expect(setup({ on: false, start: false }).layer.values).toEqual({ size: 'l' })
  localStorage.setItem('example:x:size', 'huge')
  expect(setup({ on: false, start: false }).layer.values).toEqual({ size: 'm' })
  s.layer.switch(false)
  expect(localStorage.getItem('example:x')).toBeNull()
  expect(s.run.stop).toHaveBeenCalledOnce()
  s.layer.pick('size', 's')
  expect(s.run.changed).toHaveBeenCalledOnce()
})

it('texts fall back to English', () => {
  expect(overlayText('x', 'zh')).toBe('x')
  expect(overlayText({ en: 'a', zh: 'b' }, 'zh')).toBe('b')
  expect(overlayText({ en: 'a', zh: 'b' }, 'de')).toBe('a')
})

// --- on the player page ----------------------------------------------------------------

function mount(overlay: Overlay | undefined, opts: MountOptions = {}, over: Partial<PlaybackSource> = {}) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(CarVideoElement, 'engineFactory').mockReturnValue(new Promise(() => {}))
  const source = {
    server: 'Example Videos', item: { id: 'a', title: 'A', duration: 600, audioTracks: [], subtitleTracks: [] },
    engines: ['webcodecs'], levels: () => SERVER_LEVELS.webcodecs, streamUrl: () => 'ws://x/', report: () => {}, overlay, ...over,
  } as unknown as PlaybackSource
  mountPlayer(source, readAppParams(new URLSearchParams(), 'a'), opts)
  const video = document.querySelector('car-video')!
  for (const [key, value] of Object.entries({ videoWidth: 1280, videoHeight: 720, readyState: 4, paused: false })) Object.defineProperty(video, key, { get: () => value })
  document.querySelector<HTMLElement>('[aria-haspopup=dialog]')!.click()
  const buttons = () => Array.from(document.querySelectorAll<HTMLElement>('.cm-sheet button'))
  return { video, names: () => buttons().map((b) => b.textContent), button: (start: string) => buttons().find((b) => b.textContent?.startsWith(start))! }
}

it('without an overlay: no box, nothing in the sheet, no ticks', () => {
  const frame = vi.spyOn(window, 'requestAnimationFrame')
  const page = mount(undefined)
  page.video.dispatchEvent(new Event('timeupdate'))
  page.video.dispatchEvent(new Event('playing'))
  vi.advanceTimersByTime(1000)
  expect(document.querySelector('.cm-overlay')).toBeNull()
  expect(document.querySelectorAll('.cm-sheet [role=switch]')).toHaveLength(1) // the car's buttons
  expect(frame).not.toHaveBeenCalled()
})

it("the sheet has its switch under the quality, off, and its choices while it's on", () => {
  const page = mount(example)
  const off = page.names()
  expect(off.findIndex((n) => n?.startsWith('Drifting words'))).toBe(4) // after the four levels
  expect(off).not.toContain('Large')
  expect(page.button('Drifting words').getAttribute('aria-checked')).toBe('false')
  page.button('Drifting words').click()
  expect(page.button('Drifting words').getAttribute('aria-checked')).toBe('true')
  expect(Array.from(document.querySelectorAll('.cm-rows h2')).map((n) => n.textContent)).toEqual(['Size', 'Speed'])
  expect(page.names().slice(5, 11)).toEqual(['Small', 'Medium', 'Large', 'Slow', 'Normal', 'Fast'])
  expect(page.button('Medium').getAttribute('aria-pressed')).toBe('true')
  page.button('Large').click()
  expect(page.button('Large').getAttribute('aria-pressed')).toBe('true')
  expect(localStorage.getItem('example:words:size')).toBe('large')
  expect(document.querySelector<HTMLElement>('.cm-sheet')!.hidden).toBe(false) // it stays open
})

it('captions turned off in the sheet give the band back', async () => {
  localStorage.setItem('example:x', '1')
  const resize = vi.fn()
  let stage!: OverlayStage
  const page = mount({ key: 'example:x', label: 'X', start: (s) => ((stage = s), { resize, stop() {} }) }, {}, {
    item: { id: 'a', title: 'A', duration: 600, audioTracks: [], subtitleTracks: [{ index: 1, title: 'English', kind: 'text', lang: 'en', isDefault: false }] },
    captions: async () => [{ start: 0, end: 600, text: 'x' }],
  })
  const at = (el: Element, box: object) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(box as DOMRect)
  at(page.video, { x: 0, y: 0, width: 804, height: 638 })
  at(document.querySelector('.cm-top')!, { bottom: 80 })
  at(document.querySelector('.cm-center')!, { top: 271 })
  at(document.querySelector('.cm-captions')!, { top: 200 })
  page.button('English').click()
  await vi.advanceTimersByTimeAsync(0)
  page.video.dispatchEvent(new Event('timeupdate'))
  expect(stage.band()).toEqual({ width: 804, height: 107 })
  document.querySelector<HTMLElement>('[aria-haspopup=dialog]')!.click()
  page.button('Off').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(resize).toHaveBeenLastCalledWith({ width: 804, height: 178 })
})

it.each([['play next at once', true], ['the card', false]])('the next video (%s), and the page going away: it stops first', async (_, atOnce) => {
  localStorage.setItem('example:x', '1')
  if (atOnce) localStorage.setItem('backseatfin:next-now', '1')
  const stop = vi.fn()
  const start = vi.fn(() => ({ stop }))
  const play = vi.fn(() => expect(stop).toHaveBeenCalledOnce())
  const page = mount({ key: 'example:x', label: 'X', start }, { upNext: async () => ({ title: 'B', href: '/play?example=b', play }) })
  page.video.dispatchEvent(new Event('timeupdate'))
  expect(start).toHaveBeenCalledOnce()
  page.video.dispatchEvent(new Event('ended'))
  await vi.advanceTimersByTimeAsync(atOnce ? 0 : 8000)
  expect(play).toHaveBeenCalledOnce()
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  expect(start).toHaveBeenCalledTimes(2)
  window.dispatchEvent(new Event('pagehide'))
  expect(stop).toHaveBeenCalledTimes(2)
})

it("the example's words follow the clock alone", () => {
  let time = 7
  const el = document.createElement('div')
  const stage: OverlayStage = {
    el, lang: 'en', band: () => ({ width: 800, height: 180 }), values: () => ({ size: 'medium', speed: 'normal' }), time: () => time,
    playing: () => true, controls: () => false, timers: { every: () => () => {}, after: () => () => {} },
  }
  const run = example.start(stage)
  const drawn = () => Array.from(el.querySelectorAll('span')).map((w) => `${w.textContent} ${w.style.transform}`).sort()
  const at7 = drawn()
  expect(at7).toHaveLength(5)
  run.seek!(time = 200)
  expect(drawn()).not.toEqual(at7)
  run.seek!(time = 7)
  expect(drawn()).toEqual(at7)
  run.stop()
  expect(el.childNodes).toHaveLength(0)
})
