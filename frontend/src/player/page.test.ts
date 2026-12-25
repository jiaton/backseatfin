import { afterEach, expect, it, vi } from 'vitest'

import { CarVideoElement } from './car-video'
import { mountPlayer, showMessage } from './page'
import { readAppParams } from './params'
import { SERVER_LEVELS } from './quality'
import type { PlaybackEvent, PlaybackSource } from './source'

afterEach(() => document.body.replaceChildren())

const click = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

it('a message page can offer Retry and its own way back, each doing its own thing', () => {
  const retry = vi.fn()
  const back = vi.fn()
  const main = showMessage('noItem', 'Immich', {}, '/', retry, back)
  click(main.querySelector('button')!)
  expect([retry.mock.calls.length, back.mock.calls.length]).toEqual([1, 0])
  expect(click(main.querySelector('a')!)).toBe(false) // doesn't also go to `home`
  expect([retry.mock.calls.length, back.mock.calls.length]).toEqual([1, 1])
})

it('without them it is a plain link home', () => {
  const main = showMessage('noItem', 'Emby')
  expect(main.querySelector('button')).toBeNull()
  expect(main.querySelector('a')!.getAttribute('href')).toBe('/web/')
})

it('a video played again on the same page has its second end reported too, each end once', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const engine = vi.spyOn(CarVideoElement, 'engineFactory').mockReturnValue(new Promise(() => {}))
  const report = vi.fn<(event: PlaybackEvent) => void>()
  const source = {
    server: 'Example Videos',
    item: { id: 'a', title: 'A', duration: 15, audioTracks: [], subtitleTracks: [] },
    engines: ['webcodecs'],
    levels: () => SERVER_LEVELS.webcodecs,
    streamUrl: () => 'ws://x/',
    report,
  } as unknown as PlaybackSource
  mountPlayer(source, readAppParams(new URLSearchParams(), 'a'))
  const video = document.querySelector('car-video')!
  const ends = () => report.mock.calls.filter(([event]) => event === 'stopped').length
  try {
    video.dispatchEvent(new Event('playing'))
    video.dispatchEvent(new Event('ended'))
    expect(ends()).toBe(1)
    video.dispatchEvent(new Event('playing'))
    video.dispatchEvent(new Event('ended'))
    expect(ends()).toBe(2)
  } finally {
    window.dispatchEvent(new Event('pagehide')) // left after the end: nothing more to say
    vi.unstubAllGlobals()
    engine.mockRestore()
  }
  expect(ends()).toBe(2)
})
