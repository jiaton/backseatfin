import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { createSeekFlash, FLASH_MS } from './seek-flash'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function flash() {
  const f = createSeekFlash()
  const badge = () => {
    expect(f.el.children.length).toBeLessThanOrEqual(1) // never stacked
    return f.el.firstElementChild
  }
  const side = () => ['back', 'forward'].filter((s) => badge()?.classList.contains(`cm-flash-${s}`)).join()
  return { ...f, badge, side, text: () => badge()?.textContent }
}

test('presses the same way add up on one badge and restart its time; then it starts over', () => {
  const f = flash()
  const back = () => f.show({ kind: 'skip', seconds: -10 })
  back()
  expect([f.side(), f.text()]).toEqual(['back', '−10 s'])
  expect(f.badge()!.classList.contains('cm-flash-again')).toBe(false)
  vi.advanceTimersByTime(FLASH_MS - 50)
  back()
  expect(f.text()).toBe('−20 s')
  expect(f.badge()!.classList.contains('cm-flash-again')).toBe(true)
  vi.advanceTimersByTime(FLASH_MS - 50)
  back()
  expect(f.text()).toBe('−30 s')
  vi.advanceTimersByTime(FLASH_MS)
  expect(f.badge()).toBeNull()
  back()
  expect(f.text()).toBe('−10 s')
})

test('the other way replaces the badge and its count', () => {
  const f = flash()
  f.show({ kind: 'skip', seconds: -10 })
  f.show({ kind: 'skip', seconds: -10 })
  f.show({ kind: 'skip', seconds: 10 })
  expect([f.side(), f.text()]).toEqual(['forward', '+10 s'])
  f.show({ kind: 'skip', seconds: -10 })
  expect([f.side(), f.text()]).toEqual(['back', '−10 s'])
})

test('a seek on the bar shows where it goes, on the side of its direction', () => {
  const f = flash()
  f.show({ kind: 'seek', to: 754.2, back: false })
  expect([f.side(), f.text()]).toEqual(['forward', '12:34'])
  f.show({ kind: 'seek', to: 60, back: true })
  expect([f.side(), f.text()]).toEqual(['back', '1:00'])
  f.show({ kind: 'skip', seconds: -10 })
  expect(f.text()).toBe('−10 s') // not added to a time
})

test('the styles: same length as the timer, never in the way of a tap, no scaling with reduced motion', () => {
  const css = readFileSync(join(__dirname, 'page.css'), 'utf8')
  expect(css).toContain(`animation: cm-flash ${FLASH_MS}ms`)
  expect(css.match(/\.cm-flash \{[^}]*\}/)![0]).toContain('pointer-events: none')
  // While our controls show (Media Chrome's state, on the element before it): above the skip row.
  expect(css).toMatch(/\.cm-controller\[mediapaused\] ~ \.cm-flash \.cm-flash-badge \{\s*top: calc\(50% - 146px\)/)
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  expect(reduced).toMatch(/\.cm-flash-badge,\s*\.cm-flash-badge\.cm-flash-again \{\s*animation-name: cm-flash-fade;/)
  expect(css.match(/@keyframes cm-flash-fade \{[\s\S]*?\n\}/)![0]).not.toContain('transform')
})
