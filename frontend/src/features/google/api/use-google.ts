import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '@/lib/api/client'

import { goTo } from '../lib/go'
import { googleKeys } from './keys'

/** This profile's Google account. `available: false` = the server has no Google
 * settings: none of the feature shows. */
export function useGoogleStatus() {
  return useQuery({
    queryKey: googleKeys.status,
    queryFn: () => unwrap(api.GET('/api/google/status')),
    staleTime: 60_000,
  })
}

/** Every profile's account (owner only; the route is 404 without the Google settings,
 * so it's asked only once `status` says it's available). */
export function useGoogleAccounts(enabled: boolean) {
  return useQuery({
    queryKey: googleKeys.accounts,
    queryFn: () => unwrap(api.GET('/api/google/accounts')),
    enabled,
  })
}

/** Connect (or reconnect): the server hands out Google's consent page, which is opened
 * top-level; Google comes back to /settings?google=… */
export function useConnectGoogle() {
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/google/connect')),
    onSuccess: ({ url }) => goTo(url),
  })
}

/** Disconnect changes which playlists are "yours" and their switches: everything is
 * read again. */
function useInvalidateAll() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries()
}

export function useDisconnectGoogle() {
  const invalidate = useInvalidateAll()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/google/disconnect')),
    onSuccess: invalidate,
  })
}

/** The owner disconnects a profile's account (Members). */
export function useDisconnectProfileGoogle() {
  const invalidate = useInvalidateAll()
  return useMutation({
    mutationFn: (profileId: number) =>
      unwrap(api.DELETE('/api/profiles/{profile_id}/google', { params: { path: { profile_id: profileId } } })),
    onSuccess: invalidate,
  })
}
