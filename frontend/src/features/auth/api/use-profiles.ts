import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '@/lib/api/client'
import { SESSION_KEY } from '@/lib/query-client'

/** Owner only: the household's profiles, and inviting into them. */
const PROFILES = ['auth', 'profiles'] as const
const DEVICES = ['auth', 'devices'] as const

export function useProfiles() {
  return useQuery({ queryKey: PROFILES, queryFn: () => unwrap(api.GET('/api/profiles')) })
}

function useProfileMutation<V, R>(fn: (v: V) => Promise<R>, alsoDevices = false) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    // Also after a failure: a removal that failed halfway has signed the devices out.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: PROFILES })
      if (alsoDevices) void qc.invalidateQueries({ queryKey: DEVICES })
    },
  })
}

const path = (id: number) => ({ params: { path: { profile_id: id } } })

export const useCreateProfile = () =>
  useProfileMutation((name: string) => unwrap(api.POST('/api/profiles', { body: { name } })))

export function useRenameProfile() {
  const qc = useQueryClient()
  return useProfileMutation(async ({ id, name }: { id: number; name: string }) => {
    const out = await unwrap(api.PATCH('/api/profiles/{profile_id}', { ...path(id), body: { name } }))
    void qc.invalidateQueries({ queryKey: SESSION_KEY }) // it may be this browser's own
    return out
  })
}

export const useRemoveProfile = () =>
  useProfileMutation((id: number) => unwrap(api.DELETE('/api/profiles/{profile_id}', path(id))), true)

/** A new one-use code (the profile's earlier open one stops working). Shown once. */
export const useCreateInvite = () =>
  useProfileMutation((id: number) => unwrap(api.POST('/api/profiles/{profile_id}/invites', path(id))))

export const useCancelInvite = () =>
  useProfileMutation((id: number) => unwrap(api.DELETE('/api/profiles/{profile_id}/invites', path(id))))
