import { formatClock } from './params'

/** A seek from the car's media card or steering wheel, flashed over the picture for a
 * moment, so the driver sees it registered and doesn't take the jump for a stutter. Only
 * car-buttons.ts reports these: a tap on the screen has its button as the feedback.
 *
 * Not for play and pause: a paused player always shows its controls, so the big play button
 * is there and changes at either press; a badge would lie on top of it.
 *
 * One badge at a time: back on the left, forward on the right, above the skip buttons while
 * the player's controls show (page.css). Presses the same way while it shows add up (−10, −20, −30) and start its time
 * again; anything else replaces it. The movement is CSS (page.css: `.cm-flash`, a plain
 * fade with prefers-reduced-motion); each press gets a fresh element, which restarts the
 * animation without forcing a layout.
 *
 * The text needs no translation: a signed number with "s", the SI symbol in all six
 * languages, or a clock time. */

export type CarSeek =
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
    show(press: CarSeek) {
      const next = (press.kind === 'skip' ? press.seconds < 0 : press.back) ? 'back' : 'forward'
      const again = next === icon
      if (!again) skipped = 0
      skipped = press.kind === 'skip' ? skipped + press.seconds : 0
      icon = next
      const badge = document.createElement('div')
      badge.className = `cm-flash-badge cm-flash-${next}${again ? ' cm-flash-again' : ''}`
      badge.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[next]}</svg>`
      const label = document.createElement('span')
      label.textContent = press.kind === 'skip' ? signed(skipped) : formatClock(press.to)
      badge.append(label)
      el.replaceChildren(badge)
      clearTimeout(timer)
      timer = setTimeout(clear, FLASH_MS)
    },
  }
}
