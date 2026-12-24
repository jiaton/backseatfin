import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { createWrapper } from '@/test/render'

import { SectionChips } from './section-chips'

const sections = [
  { id: 'shelf-continue', label: 'Continue' },
  { id: 'shelf-pl-PLx', label: 'car' },
  { id: 'shelf-foryou', label: 'For you' },
]

/** Places the shelves: `tops` is each one's distance from the window's top. */
function layout(tops: number[]) {
  for (const [i, s] of sections.entries()) {
    let el = document.getElementById(s.id)
    if (!el) {
      el = document.createElement('section')
      el.id = s.id
      el.scrollIntoView = vi.fn()
      document.body.append(el)
    }
    el.getBoundingClientRect = () => ({ top: tops[i] }) as DOMRect
  }
}

afterEach(() => {
  for (const s of sections) document.getElementById(s.id)?.remove()
})

it('highlights the shelf in view and follows the scrolling', () => {
  layout([80, 700, 1400])
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <SectionChips sections={sections} />
    </Wrapper>,
  )
  expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('aria-current')).toBe('true')
  layout([-600, 60, 700])
  act(() => {
    window.dispatchEvent(new Event('scroll'))
  })
  expect(screen.getByRole('link', { name: 'car' }).getAttribute('aria-current')).toBe('true')
  expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('aria-current')).toBe('false')
})

it('jumps to the shelf on a tap', () => {
  layout([80, 700, 1400])
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <SectionChips sections={sections} />
    </Wrapper>,
  )
  fireEvent.click(screen.getByRole('link', { name: 'For you' }))
  expect(document.getElementById('shelf-foryou')!.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
})

it('sections stop below the bar they are in, however tall', () => {
  layout([80, 170, 1400])
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <header ref={(el) => { if (el) el.getBoundingClientRect = () => ({ bottom: 120 }) as DOMRect }}>
        <SectionChips sections={sections} />
      </header>
    </Wrapper>,
  )
  act(() => {
    window.dispatchEvent(new Event('scroll'))
  })
  expect(screen.getByRole('link', { name: 'car' }).getAttribute('aria-current')).toBe('true')
  fireEvent.click(screen.getByRole('link', { name: 'For you' }))
  expect(document.getElementById('shelf-foryou')!.style.scrollMarginTop).toBe('144px')
})
