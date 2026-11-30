import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { createWrapper } from '@/test/render'

import { SectionChips } from './section-chips'

const sections = [
  { id: 'shelf-continue', label: 'Continue' },
  { id: 'shelf-pl-PLx', label: 'car' },
  { id: 'shelf-later', label: 'Saved' },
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
  fireEvent.click(screen.getByRole('link', { name: 'Saved' }))
  expect(document.getElementById('shelf-later')!.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
})
