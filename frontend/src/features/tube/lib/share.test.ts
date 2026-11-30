import { expect, it } from 'vitest'

import { firstLink, sharedText } from './share'

it("finds the link in YouTube's shared text", () => {
  expect(firstLink('A Made-up Film https://youtu.be/vid00000001?si=abc')).toBe('https://youtu.be/vid00000001?si=abc')
  expect(firstLink('no link here')).toBeUndefined()
})

it('takes url, else text, from a share target opening', () => {
  expect(sharedText(new URLSearchParams('title=T&text=Film%20https%3A%2F%2Fyoutu.be%2Fx'))).toBe('Film https://youtu.be/x')
  expect(sharedText(new URLSearchParams('url=https%3A%2F%2Fyoutu.be%2Fy&text=Film'))).toBe('https://youtu.be/y')
  expect(sharedText(new URLSearchParams(''))).toBe('')
})
