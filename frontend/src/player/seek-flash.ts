import { formatClock } from './params'

/** A press on the car's media card or steering wheel, flashed over the picture for a
 * moment, so the driver sees it registered and doesn't take the jump for a stutter. Only
 * car-buttons.ts reports these: a tap on the screen has its button as the feedback.
 *
 * One badge at a time: seconds back on the left, forward on the right, play/pause in the
 * middle. Presses the same way while it shows add up (−10, −20, −30) and start its time
 * again; anything else replaces it. The movement is CSS (page.css: `.cm-flash`, a plain
 * fade with prefers-reduced-motion); each press gets a fresh element, which restarts the
 * animation without forcing a layout.
 *
 * The text needs no translation: a signed number with "s", the SI symbol in all six
 * languages, or a clock time. */

export type CarPress =
  | { kind: 'play' | 'pause' }
  /** So many seconds back (< 0) or forward. */
  | { kind: 'skip'; seconds: number }
  /** To a position (the card's bar), and which way that is. */
  | { kind: 'seek'; to: number; back: boolean }

/** How long the badge shows (page.css animates over the same time). */
export const FLASH_MS = 750

// lucide paths, like page.ts's icons
const ICONS = {
  back: '<path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/>',
  forward: '<path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/>',
  play: '<path fill="currentColor" d="M7 4v16l13-8z"/>',
  pause: '<path fill="currentColor" d="M6 4h4v16H6zM14 4h4v16h-4z"/>',
}

const signed = (s: number) => `${s < 0 ? '−' : '+'}${Math.round(Math.abs(s))} s`

export function createSeekFlash() {
  const el = document.createElement('div')
  el.className = 'cm-flash'
  el.setAttribute('aria-hidden', 'true')
  let icon: keyof typeof ICONS | null = null // what's showing
  let skipped = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function clear() {
    el.replaceChildren()
    icon = null
    skipped = 0
  }

  return {
    el,
    show(press: CarPress) {
      const next = press.kind === 'skip' ? (press.seconds < 0 ? 'back' : 'forward') : press.kind === 'seek' ? (press.back ? 'back' : 'forward') : press.kind
      const again = next === icon
      if (!again) skipped = 0
      let text = ''
      if (press.kind === 'skip') text = signed((skipped += press.seconds))
      else if (press.kind === 'seek') {
        skipped = 0
        text = formatClock(press.to)
      }
      icon = next
      const badge = document.createElement('div')
      badge.className = `cm-flash-badge cm-flash-${next}${again ? ' cm-flash-again' : ''}`
      badge.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[next]}</svg>`
      if (text) {
        const label = document.createElement('span')
        label.textContent = text
        badge.append(label)
      }
      el.replaceChildren(badge)
      clearTimeout(timer)
      timer = setTimeout(clear, FLASH_MS)
    },
  }
}
