import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { useDevices } from './use-devices'
import { useProfiles, useRemoveProfile } from './use-profiles'

let reads = { profiles: 0, devices: 0 }
const server = setupServer(
  http.get('*/api/profiles', () => (reads.profiles++, HttpResponse.json([]))),
  http.get('*/api/auth/devices', () => (reads.devices++, HttpResponse.json([]))),
  http.delete('*/api/profiles/:id', () => HttpResponse.json({ detail: "couldn't delete this profile's data" }, { status: 503 })),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterAll(() => server.close())

it('reads profiles and devices again after a removal that failed: it has signed the devices out', async () => {
  const { result } = renderHook(() => ({ profiles: useProfiles(), devices: useDevices(), remove: useRemoveProfile() }), { wrapper: createWrapper() })
  await waitFor(() => expect(result.current.profiles.isSuccess && result.current.devices.isSuccess).toBe(true))
  reads = { profiles: 0, devices: 0 }
  await act(() => result.current.remove.mutateAsync(2).catch(() => {}))
  await waitFor(() => expect(reads).toEqual({ profiles: 1, devices: 1 }))
})
