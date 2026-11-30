import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '@/lib/api/client'
import { SESSION_KEY } from '@/lib/query-client'

/** Redeem an invite: this browser is then signed in to its profile (one signed in
 * already switches; its old device is signed out). 404 = wrong/used/expired, 429 = too
 * many tries on the server. */
export function useRedeemInvite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { code: string; name: string }) => unwrap(api.POST('/api/auth/invites/redeem', { body })),
    onSuccess: (session) => {
      qc.setQueryData(SESSION_KEY, session)
      // Whatever was cached belonged to the profile this browser was in before.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] || q.queryKey[1] !== SESSION_KEY[1] })
    },
  })
}
