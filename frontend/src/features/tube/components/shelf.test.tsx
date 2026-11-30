import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { Shelf } from './shelf'

it('shows its title, hint and a "See all" link when it has a page', () => {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <Shelf id="shelf-a" title="car" hint="Your playlist" href="/p/PLexample">
        {[<div key="1">one</div>, <div key="2">two</div>]}
      </Shelf>
    </Wrapper>,
  )
  expect(screen.getByRole('region', { name: 'car' }).id).toBe('shelf-a')
  expect(screen.getByText('Your playlist')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'See all' }).getAttribute('href')).toBe('/p/PLexample')
  expect(screen.getByText('two')).toBeTruthy()
})

it('says how to fill it when empty', () => {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <Shelf id="shelf-later" title="Saved" empty="Tap 'Watch later' on a video to keep it here">
        {[]}
      </Shelf>
    </Wrapper>,
  )
  expect(screen.getByText("Tap 'Watch later' on a video to keep it here")).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
})
