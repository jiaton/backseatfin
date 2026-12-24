import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { SignInScreen } from '@/features/auth/components/sign-in-screen'
import { AdminScreen } from '@/screens/admin-screen'
import { createWrapper } from '@/test/render'

const server = setupServer(http.all('*/api/*', () => new HttpResponse(null, { status: 404 })))
beforeAll(() => server.listen())
afterAll(() => server.close())

it.each([
  ['sign-in', SignInScreen],
  ['settings', AdminScreen],
])('the %s screen links to the privacy policy and the terms', async (_name, Screen) => {
  render(<Screen />, { wrapper: createWrapper() })
  // Waits: an installed extension's cards load on demand.
  expect((await screen.findByRole('link', { name: 'Privacy' })).getAttribute('href')).toBe('/privacy')
  expect(screen.getByRole('link', { name: 'Terms' }).getAttribute('href')).toBe('/terms')
})
