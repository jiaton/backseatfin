import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { startAtLastSource } from '@/extensions/last-source'
import { showMessage } from '@/player/page'
import { markReturn } from '@/player/returning'
import { createWrapper } from '@/test/render'

import { SourceSwitch } from './source-switch'

vi.mock('virtual:bsf-extensions', () => import('@/extensions/example'))

let type: NavigationTimingType
let referrer: string
beforeEach(() => {
  type = 'navigate'
  referrer = ''
  vi.stubGlobal('scrollTo', () => {})
  vi.spyOn(performance, 'getEntriesByType').mockImplementation(() => [{ type } as PerformanceNavigationTiming])
  vi.spyOn(document, 'referrer', 'get').mockImplementation(() => referrer)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

const address = () => window.location.pathname + window.location.search + window.location.hash

function show(path: string) {
  window.history.replaceState(null, '', path)
  const Wrapper = createWrapper()
  render(<Wrapper><SourceSwitch /></Wrapper>)
  const links = within(screen.getByRole('navigation', { name: 'Video source' })).getAllByRole('link')
  return { links, current: () => links.filter((l) => l.getAttribute('aria-current') === 'page').map((l) => l.textContent) }
}

/** The app opened at this address: where it starts. */
function open(at: string) {
  window.history.replaceState(null, '', at)
  startAtLastSource()
  return address()
}

it('shows every source as a link, YouTube first, the current one marked', () => {
  const { links, current } = show('/')
  expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([['YouTube', '/'], ['Example Videos', '/example']])
  expect(current()).toEqual(['YouTube'])
})

it('one tap switches, as a step that Back undoes', () => {
  const { links, current } = show('/')
  const before = window.history.length
  fireEvent.click(links[1])
  expect(address()).toBe('/example')
  expect(window.history.length).toBe(before + 1)
  expect(current()).toEqual(['Example Videos'])
})

it('the app opens on the source picked last, in place of "/"', () => {
  expect(open('/')).toBe('/') // nothing picked yet
  const { links } = show('/')
  fireEvent.click(links[1])
  const before = window.history.length
  expect(open('/')).toBe('/example')
  expect(window.history.length).toBe(before)
  fireEvent.click(links[0])
  expect(open('/')).toBe('/')
})

it('any other address stays', () => {
  localStorage.setItem('backseatfin:source', 'example')
  for (const at of ['/v/aqz-KE-bpKQ', '/search?q=x', '/settings', '/send?text=x', '/join', '/?x=1', '/#x']) expect(open(at)).toBe(at)
})

it('so does "/" reloaded, gone back to, or reached from a page of ours', () => {
  localStorage.setItem('backseatfin:source', 'example')
  type = 'reload'
  expect(open('/')).toBe('/')
  type = 'back_forward'
  expect(open('/')).toBe('/')
  type = 'navigate'
  referrer = `${window.location.origin}/play?yt=aqz-KE-bpKQ&back=/`
  expect(open('/')).toBe('/')
  referrer = 'https://elsewhere.example.org/'
  expect(open('/')).toBe('/example')
})

it('so does "/" when the player says it goes back there, once, also without a referrer', () => {
  localStorage.setItem('backseatfin:source', 'example')
  const link = showMessage('noItem', 'YouTube', {}, '/').querySelector('a')!
  link.addEventListener('click', (e) => e.preventDefault()) // jsdom doesn't navigate
  link.click()
  link.closest('main')!.remove()
  expect(open('/')).toBe('/')
  expect(open('/')).toBe('/example')
  // A return to another page uses it up too.
  markReturn()
  expect(open('/v/aqz-KE-bpKQ')).toBe('/v/aqz-KE-bpKQ')
  expect(open('/')).toBe('/example')
})

it('marks none on a page that is no source\'s home', () => {
  expect(show('/example/more').current()).toEqual([])
})

it('a source this build does not have, or no storage at all, opens YouTube', () => {
  localStorage.setItem('backseatfin:source', '//evil.example.org')
  expect(open('/')).toBe('/')
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage is off') })
  expect(open('/')).toBe('/')
})
