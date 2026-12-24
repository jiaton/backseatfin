import { expect, it } from 'vitest'

import { firstLink, MAX_SENT, sendable, sharedText } from './share'

it("finds the link in YouTube's shared text", () => {
  expect(firstLink('A Made-up Film https://youtu.be/vid00000001?si=abc')).toBe('https://youtu.be/vid00000001?si=abc')
  expect(firstLink('no link here')).toBeUndefined()
})

it('takes url, else text, from a share target opening', () => {
  expect(sharedText(new URLSearchParams('title=T&text=Film%20https%3A%2F%2Fyoutu.be%2Fx'))).toBe('Film https://youtu.be/x')
  expect(sharedText(new URLSearchParams('url=https%3A%2F%2Fyoutu.be%2Fy&text=Film'))).toBe('https://youtu.be/y')
  expect(sharedText(new URLSearchParams(''))).toBe('')
  expect(sharedText(new URLSearchParams({ title: 'Just a title' }))).toBe('Just a title')
  // Links in several fields are all kept, one that's repeated once.
  expect(sharedText(new URLSearchParams({ url: 'https://a.example.com/x', text: 'Film https://b.example.com/y' }))).toBe('https://a.example.com/x Film https://b.example.com/y')
  expect(sharedText(new URLSearchParams({ url: 'https://a.example.com/x', text: 'Film https://a.example.com/x' }))).toBe('Film https://a.example.com/x')
})

it('sends short text as it is, and of long text the links that fit', () => {
  expect(sendable('Film https://youtu.be/x')).toBe('Film https://youtu.be/x')
  const long = 'x'.repeat(MAX_SENT)
  expect(sendable(`${long} https://a.example.com/1 and https://b.example.com/2`)).toBe('https://a.example.com/1 https://b.example.com/2')
  expect(sendable(`https://a.example.com/${long} https://b.example.com/2`)).toBe('https://b.example.com/2')
  // Regression: the text right after the link counted as part of it, so it didn't fit.
  expect(sendable(`看看 https://a.example.com/1，${'很好看'.repeat(700)}`)).toBe('https://a.example.com/1')
})
