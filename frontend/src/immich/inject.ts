const KEY = 'backseatfin:immich-car'
const CLOSE_MESSAGE = 'backseatfin:close'
const ASSET_URL = /^\/api\/assets\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(?:video\/playback|video\/stream\/main\.m3u8|original)$/i
const POSTER_URL = /\/api\/assets\/([0-9a-f-]{36})\/thumbnail/i
const VIEWER_MEDIA = 'video[slot="media"], hls-video[slot="media"]'

function optedIn() {
  try {
    const url = new URL(location.href)
    const choice = url.searchParams.get('backseatfin')
    const proxy = document.querySelector<HTMLScriptElement>('script[src="/_backseatfin/immich-inject.js"]')?.dataset.car
    if (choice === 'on' || choice === 'off') {
      if (choice === 'on') localStorage.setItem(KEY, '1')
      else localStorage.removeItem(KEY)
      url.searchParams.delete('backseatfin')
      history.replaceState(history.state, '', url)
    }
    if (proxy === 'on' || proxy === 'off') return proxy === 'on'
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

/** The asset a source plays. Not for a share link's (it needs its key, which our player
 * doesn't have). */
function videoAsset(source: string) {
  if (!source || !URL.canParse(source, location.href)) return
  const url = new URL(source, location.href)
  if (url.origin !== location.origin || url.searchParams.has('key') || url.searchParams.has('slug')) return
  return ASSET_URL.exec(url.pathname)?.[1]
}

/** Is this the asset viewer's own video? Its controls have a play button; a memory's
 * don't. A motion photo's clip plays in the same viewer, but with the *photo's* poster,
 * and stays Immich's. undefined: can't tell while Immich is still building the element
 * (it sets the source first, then the poster, then adds it to the page). */
function isViewerVideo(media: HTMLElement, item: string): boolean | undefined {
  const controller = media.closest('media-controller')
  if (controller && !controller.querySelector('media-play-button')) return false
  const poster = POSTER_URL.exec(media.getAttribute('poster') ?? '')?.[1]
  if (poster && poster.toLowerCase() !== item.toLowerCase()) return false
  return controller && poster ? true : undefined
}

/** Immich's viewer starts a video by itself as soon as it opens. So its source is held
 * back before the element gets it (nothing is loaded or heard), and our player opens
 * over the page instead. A source we didn't see coming is taken away again when it
 * starts loading or playing. */
function watchViewer() {
  let layer: HTMLIFrameElement | null = null
  let playButton: HTMLElement | null = null
  /** The videos we hold: Immich's element has no source, so it can't play by itself. */
  const held = new WeakMap<HTMLElement, { item: string; t: number; opened: boolean }>()
  /** Sources held back until Immich has built the element. */
  const pending = new WeakMap<HTMLElement, string>()

  const setAttribute = Element.prototype.setAttribute
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!

  const isShare = () => /^\/(?:share|s)\//.test(location.pathname)
  const isMedia = (target: unknown): target is HTMLVideoElement => target instanceof HTMLElement && target.matches(VIEWER_MEDIA)

  function openLayer(media: HTMLVideoElement) {
    const video = held.get(media)
    if (layer || !video) return
    video.opened = true
    playButton = media.closest('media-controller')?.querySelector<HTMLElement>('media-play-button') ?? null
    const params = new URLSearchParams({ immich: video.item, t: String(Math.max(0, media.currentTime || video.t)) })
    layer = document.createElement('iframe')
    layer.src = `/_backseatfin/play.html?${params}`
    layer.title = 'BackseatFin'
    layer.allow = 'autoplay; fullscreen; screen-wake-lock'
    layer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:black'
    document.body.append(layer)
    layer.focus()
  }

  /** Keeps `media` silent and without a source from now on. */
  function hold(media: HTMLVideoElement, item: string) {
    const before = held.get(media)
    // Immich setting the same video again on the same element isn't a new playback.
    if (before?.item !== item) held.set(media, { item, t: media.currentTime || 0, opened: false })
    media.pause()
    media.muted = true
    if (media.hasAttribute('src') || media.querySelector('source')) {
      media.removeAttribute('src')
      media.querySelectorAll('source').forEach((source) => source.remove())
      if (media instanceof HTMLMediaElement) media.load() // lets go of what it was loading
    }
    // Ends the viewer's loading spinner: this element will never get there by itself.
    media.dispatchEvent(new Event('canplay'))
    // With autoplay switched off in Immich, the first tap on Play opens the player.
    if ((media.autoplay || media.hasAttribute('autoplay')) && !held.get(media)!.opened) openLayer(media)
  }

  /** Immich gives `media` a source. True: it's ours, or may be; the element doesn't get it. */
  function intercept(media: HTMLVideoElement, value: string) {
    pending.delete(media)
    const item = isShare() ? undefined : videoAsset(value)
    let viewer = item && isViewerVideo(media, item)
    // A <video> going to the next asset gets the source first: the poster is still the last one's.
    if (viewer === false && media.localName === 'video' && media.closest('media-controller')?.querySelector('media-play-button')) viewer = undefined
    if (!item || viewer === false) {
      held.delete(media)
      return false
    }
    if (viewer) hold(media, item)
    else {
      // Immich builds the whole viewer in one go: look again once it's done.
      pending.set(media, value)
      queueMicrotask(() => {
        if (pending.get(media) !== value) return
        pending.delete(media)
        if (media.closest('media-controller') && isViewerVideo(media, item) !== false) hold(media, item)
        else {
          held.delete(media)
          setAttribute.call(media, 'src', value)
        }
      })
    }
    return true
  }

  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    if (name === 'src' && isMedia(this) && intercept(this, String(value))) return
    setAttribute.call(this, name, value)
  }
  Object.defineProperty(HTMLMediaElement.prototype, 'src', {
    ...src,
    set(this: HTMLMediaElement, value: string) {
      if (isMedia(this) && intercept(this, String(value))) return
      src.set!.call(this, value)
    },
  })

  /** Holds a viewer video that has its source already. True when it's held. */
  function takeAway(media: HTMLVideoElement) {
    if (isShare()) return false
    const source = media.getAttribute('src') || media.querySelector('source')?.src
    if (!source && held.has(media)) return true
    const item = videoAsset(source || media.currentSrc || '')
    if (!item || !media.closest('media-controller') || isViewerVideo(media, item) === false) return false
    hold(media, item)
    return true
  }

  // Media events don't bubble, but the capture phase sees them.
  for (const type of ['loadstart', 'play', 'playing']) {
    document.addEventListener(type, ({ target }) => {
      if (!isMedia(target) || !takeAway(target) || type === 'loadstart') return
      target.pause()
      openLayer(target)
    }, true)
  }
  document.querySelectorAll<HTMLVideoElement>(VIEWER_MEDIA).forEach(takeAway)

  document.addEventListener('click', (event) => {
    if (layer) return
    const button = event.composedPath().find(
      (target): target is HTMLElement => target instanceof HTMLElement && target.localName === 'media-play-button',
    )
    const media = button?.closest('media-controller')?.querySelector<HTMLVideoElement>(VIEWER_MEDIA)
    if (!media || !takeAway(media)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    openLayer(media)
  }, true)

  window.addEventListener('message', (event) => {
    if (!layer || event.origin !== location.origin || event.source !== layer.contentWindow || event.data?.type !== CLOSE_MESSAGE) return
    layer.remove()
    layer = null
    playButton?.focus()
    playButton = null
  })
}

if (window.top === window && optedIn()) watchViewer()
