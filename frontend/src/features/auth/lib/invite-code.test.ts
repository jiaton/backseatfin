import { expect, it, vi } from 'vitest'

import { formatCode, inviteFromLink, normalizeCode, takeInviteFromUrl } from './invite-code'

it('reads however the code was typed, without look-alike or foreign characters', () => {
  expect(normalizeCode('k7qm-4rxt')).toBe('K7QM4RXT')
  expect(normalizeCode(' K7QM 4RXT 99 ')).toBe('K7QM4RXT')
  expect(normalizeCode('O0I1L-ab')).toBe('AB')
  expect(formatCode('K7QM4RXT')).toBe('K7QM-4RXT')
  expect(formatCode('K7Q')).toBe('K7Q')
})

it('takes the code from the /join fragment and clears it from the address bar', () => {
  const replaceState = vi.fn()
  takeInviteFromUrl({ pathname: '/join', search: '', hash: '#K7QM-4RXT' } as Location, { state: null, replaceState } as unknown as History)
  expect(inviteFromLink()).toBe('K7QM4RXT')
  expect(replaceState).toHaveBeenCalledWith(null, '', '/join')
})

it('leaves other pages and fragments alone', () => {
  const replaceState = vi.fn()
  takeInviteFromUrl({ pathname: '/v/abc', search: '', hash: '#t=10' } as Location, { state: null, replaceState } as unknown as History)
  expect(replaceState).not.toHaveBeenCalled()
})
