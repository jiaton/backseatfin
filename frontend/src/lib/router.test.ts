import { afterEach, expect, it, vi } from 'vitest'

import { goBack, isAppPath, navigate } from './router'

afterEach(() => window.history.replaceState(null, '', '/'))

it('navigates in place and goes home when there is nothing of ours to go back to', () => {
  const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
  goBack()
  expect(back).not.toHaveBeenCalled()
  expect(window.location.pathname).toBe('/')
  navigate('/v/aqz-KE-bpKQ')
  expect(window.location.pathname).toBe('/v/aqz-KE-bpKQ')
  goBack()
  expect(back).toHaveBeenCalledOnce()
})

it('treats only same-app paths as app paths', () => {
  expect(isAppPath('/v/x')).toBe(true)
  expect(isAppPath('//evil.example.com')).toBe(false)
  expect(isAppPath('https://evil.example.com')).toBe(false)
})

it('an anchor on the page shown scrolls to it, also when tapped again', () => {
  const card = Object.assign(document.createElement('div'), { id: 'google', scrollIntoView: vi.fn() })
  document.body.append(card)
  navigate('/settings')
  const before = window.history.length
  navigate('/settings#google')
  navigate('/settings#google')
  expect(window.location.hash).toBe('#google')
  expect(card.scrollIntoView).toHaveBeenCalledTimes(2)
  expect(window.history.length).toBe(before + 1)
  card.remove()
})
