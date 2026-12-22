import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CLOSE_MESSAGE } from '@/player/params'

const ID = '11111111-2222-3333-4444-555555555555'
const KEY = 'backseatfin:immich-car'

const setAttribute = Element.prototype.setAttribute
const srcProperty = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!

/** The script watches the document for good: each test's listeners are taken off after it. */
let listeners: [EventTarget, Parameters<EventTarget['addEventListener']>][] = []

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
  listeners = []
  for (const target of [document, window]) {
    const add = target.addEventListener.bind(target) as EventTarget['addEventListener']
    vi.spyOn(target, 'addEventListener').mockImplementation(((...args: Parameters<EventTarget['addEventListener']>) => {
      listeners.push([target, args])
      add(...args)
    }) as never)
  }
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
})
afterEach(() => {
  for (const [target, args] of listeners) target.removeEventListener(...args)
  vi.restoreAllMocks()
  Element.prototype.setAttribute = setAttribute
  Object.defineProperty(HTMLMediaElement.prototype, 'src', srcProperty)
  document.head.replaceChildren()
  document.body.replaceChildren()
})

/** Immich's page at `path`, with its viewer showing `src`; `proxy`: the car host's data-car. */
async function open(path: string, src = `/api/assets/${ID}/video/playback`, proxy?: string) {
  history.replaceState(null, '', path)
  if (proxy != null) {
    const script = document.createElement('script')
    script.setAttribute('src', '/_backseatfin/immich-inject.js')
    script.type = 'text/plain' // jsdom: nothing to load
    script.dataset.car = proxy
    document.head.append(script)
  }
  document.body.innerHTML = `<media-controller><video slot="media" src="${src}"></video><media-play-button tabindex="0"></media-play-button></media-controller>`
  await import('./inject')
}
/** Taps Play; true when Immich's own player gets the tap. */
const play = () => document.querySelector('media-play-button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
const layer = () => document.querySelector('iframe')

it('does nothing in a browser nobody chose', async () => {
  await open('/photos')
  expect(play()).toBe(true)
  expect(layer()).toBeNull()
})

it('?backseatfin=on switches this browser on and leaves the address clean; off switches it off', async () => {
  await open('/photos?backseatfin=on&x=1')
  expect(localStorage.getItem(KEY)).toBe('1')
  expect(location.search).toBe('?x=1')
  expect(play()).toBe(false)
  expect(layer()).not.toBeNull()

  vi.resetModules()
  await open('/photos?backseatfin=off')
  expect(localStorage.getItem(KEY)).toBeNull()
})

it("the car host's own choice wins over the browser's", async () => {
  await open('/photos', undefined, 'on')
  expect(play()).toBe(false)
  expect(layer()).not.toBeNull()
})

it('opens the player over the page at the position, once, and closes on its message', async () => {
  localStorage.setItem(KEY, '1')
  // Immich's HLS viewer: handed over as the same item.
  await open('/photos', `/api/assets/${ID}/video/stream/main.m3u8`)
  document.querySelector('video')!.currentTime = 12
  play()
  play()
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  const url = new URL(layer()!.src)
  expect(url.pathname).toBe('/_backseatfin/play.html')
  expect(Object.fromEntries(url.searchParams)).toEqual({ immich: ID, t: '12' })

  const close = (init: MessageEventInit) => window.dispatchEvent(new MessageEvent('message', { data: { type: CLOSE_MESSAGE }, ...init }))
  close({ origin: 'https://evil.example.com', source: layer()!.contentWindow })
  close({ origin: location.origin, source: window })
  expect(layer()).not.toBeNull()
  close({ origin: location.origin, source: layer()!.contentWindow })
  expect(layer()).toBeNull()
})

it('leaves share links and other videos to Immich', async () => {
  localStorage.setItem(KEY, '1')
  await open('/share/abc')
  expect(play()).toBe(true)
  history.replaceState(null, '', '/photos')
  document.querySelector('video')!.setAttribute('src', `https://other.example.com/api/assets/${ID}/video/playback`)
  expect(play()).toBe(true)
  expect(layer()).toBeNull()
})

const OTHER = '99999999-8888-7777-6666-555555555555'
const playback = (id = ID) => `/api/assets/${id}/video/playback?c=abc`
const poster = (id = ID) => `/api/assets/${id}/thumbnail?size=preview&c=abc&edited=true`
const closeLayer = () => window.dispatchEvent(new MessageEvent('message', { data: { type: CLOSE_MESSAGE }, origin: location.origin, source: layer()!.contentWindow }))
const settle = () => new Promise((resolve) => setTimeout(resolve))
const openedFor = () => layer() && new URL(layer()!.src).searchParams.get('immich')

/** A page with no viewer yet, in a browser switched on (or not). */
async function browse(on = true) {
  if (on) localStorage.setItem(KEY, '1')
  history.replaceState(null, '', '/photos')
  await import('./inject')
}

/** Opens a video in Immich's viewer the way its web app (Svelte) does: a bare element gets
 * its slot, its source, then the rest, and only then goes into the controller. */
async function openViewer({ src = playback(), posterId = ID, autoplay = true, tag = 'video' } = {}) {
  document.querySelector('media-controller')?.remove()
  const media = document.createElement(tag) as HTMLVideoElement
  if (tag !== 'video') Object.assign(media, { pause: vi.fn(), load: vi.fn() }) // Immich registers the element
  media.setAttribute('slot', 'media')
  if (tag === 'video') media.setAttribute('src', src)
  media.autoplay = autoplay
  media.setAttribute('poster', poster(posterId))
  const controller = document.createElement('media-controller')
  controller.append(media, document.createElement('media-play-button'))
  document.body.append(controller)
  if (tag !== 'video') media.setAttribute('src', src)
  await settle()
  return media
}

it('a video Immich starts by itself opens our player at once, with no tap; Immich gets no source', async () => {
  await browse()
  const media = await openViewer()
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(Object.fromEntries(new URL(layer()!.src).searchParams)).toEqual({ immich: ID, t: '0' })
  expect(media.hasAttribute('src')).toBe(false)
  expect(media.muted).toBe(true)
  expect(media.pause).toHaveBeenCalled()
})

it('the src property, the original file and the HLS viewer are held the same way', async () => {
  await browse()
  const media = await openViewer({ src: '' })
  media.src = playback()
  expect(openedFor()).toBe(ID)
  expect(media.hasAttribute('src')).toBe(false)
  closeLayer()
  const original = await openViewer({ src: `/api/assets/${ID}/original?c=abc` })
  expect(openedFor()).toBe(ID)
  expect(original.hasAttribute('src')).toBe(false)
  closeLayer()
  const hls = await openViewer({ tag: 'hls-video', src: `/api/assets/${ID}/video/stream/main.m3u8` })
  expect(openedFor()).toBe(ID)
  expect(hls.hasAttribute('src')).toBe(false)
})

it('a <source> child is taken away as soon as it starts loading', async () => {
  await browse()
  const media = await openViewer({ src: '' })
  const source = document.createElement('source')
  source.src = playback()
  media.append(source)
  media.dispatchEvent(new Event('loadstart'))
  expect(openedFor()).toBe(ID)
  expect(media.querySelector('source')).toBeNull()
  expect(media.load).toHaveBeenCalled()
})

it('a video already playing when the script starts, or starting unseen, is taken over where it is', async () => {
  await browse(false)
  const media = await openViewer({ autoplay: false })
  vi.resetModules()
  localStorage.setItem(KEY, '1')
  await import('./inject')
  expect(media.hasAttribute('src')).toBe(false)
  expect(layer()).toBeNull()

  setAttribute.call(media, 'src', playback(OTHER))
  setAttribute.call(media, 'poster', poster(OTHER))
  media.currentTime = 3
  media.dispatchEvent(new Event('play'))
  media.dispatchEvent(new Event('playing'))
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(Object.fromEntries(new URL(layer()!.src).searchParams)).toEqual({ immich: OTHER, t: '3' })
  expect(media.hasAttribute('src')).toBe(false)
})

it('autoplay off in Immich: nothing opens by itself, the first tap on Play does, once', async () => {
  await browse()
  const media = await openViewer({ autoplay: false })
  expect(layer()).toBeNull()
  expect(media.hasAttribute('src')).toBe(false)
  expect(play()).toBe(false)
  media.dispatchEvent(new Event('play'))
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
})

it('Back leaves Immich silent; Play, reopening the video or going to another one opens the player again', async () => {
  await browse()
  const media = await openViewer()
  closeLayer()
  await settle()
  expect(layer()).toBeNull()
  expect(media.hasAttribute('src')).toBe(false)
  // Immich refreshing the same viewer (a new thumbnail) isn't a new playback.
  media.setAttribute('src', playback() + 'd')
  await settle()
  expect(layer()).toBeNull()
  expect(media.hasAttribute('src')).toBe(false)

  play()
  expect(openedFor()).toBe(ID)
  closeLayer()
  await openViewer()
  expect(openedFor()).toBe(ID)
  closeLayer()
  // The next video, in the same element.
  const same = document.querySelector('video')!
  same.setAttribute('src', playback(OTHER))
  same.setAttribute('poster', poster(OTHER))
  await settle()
  expect(openedFor()).toBe(OTHER)
  expect(same.hasAttribute('src')).toBe(false)
})

it("a motion photo's clip, a memory, a thumbnail's preview and a share link stay Immich's", async () => {
  await browse()
  const motion = await openViewer({ src: playback(OTHER), posterId: ID })
  expect(motion.getAttribute('src')).toBe(playback(OTHER))
  motion.dispatchEvent(new Event('play'))
  expect(play()).toBe(true)
  const hlsMotion = await openViewer({ tag: 'hls-video', src: `/api/assets/${OTHER}/video/stream/main.m3u8` })
  expect(hlsMotion.hasAttribute('src')).toBe(true)

  document.body.innerHTML = '<media-controller id="memory-video"><video slot="media"></video></media-controller><video id="hover" autoplay></video>'
  for (const media of Array.from(document.querySelectorAll('video'))) {
    media.autoplay = true
    media.setAttribute('src', playback())
    expect(media.getAttribute('src')).toBe(playback()) // at once: Immich may play it right away
    media.dispatchEvent(new Event('loadstart'))
    media.dispatchEvent(new Event('play'))
  }
  for (const path of ['/share/abc/photos/1', '/s/holiday']) {
    history.replaceState(null, '', path)
    expect((await openViewer()).hasAttribute('src')).toBe(true)
  }
  history.replaceState(null, '', '/photos')
  expect((await openViewer({ src: `${playback()}&key=abc` })).hasAttribute('src')).toBe(true)
  expect(layer()).toBeNull()
  expect(motion.pause).not.toHaveBeenCalled()
})

it('switched off: nothing is patched and nothing is held', async () => {
  await browse(false)
  expect(Element.prototype.setAttribute).toBe(setAttribute)
  expect(Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')).toEqual(srcProperty)
  const media = await openViewer()
  media.dispatchEvent(new Event('play'))
  expect(media.getAttribute('src')).toBe(playback())
  expect(layer()).toBeNull()
  expect(listeners).toEqual([])
})
