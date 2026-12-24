import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'

import { ApiError, isSourceBlocked, isUnauthorized } from '@/lib/api/client'

export const SESSION_KEY = ['auth', 'session'] as const

export function createQueryClient() {
  // A 401 anywhere means the device cookie was revoked or expired: re-check the session
  // so the auth gate shows sign-in, instead of every screen showing its own error.
  const onError = (error: unknown) => {
    if (isUnauthorized(error)) client.invalidateQueries({ queryKey: SESSION_KEY })
  }
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        // Don't retry 4xx: retrying a 401 only piles up entries in the fail2ban log.
        // Nor a source that blocks the server (YouTube's bot check: it has just tried three
        // times): more requests only prolong it. Trying again is the viewer's button.
        retry: (count, error) => !(error instanceof ApiError && error.status < 500) && !isSourceBlocked(error) && count < 2,
        refetchOnWindowFocus: (query) => !isSourceBlocked(query.state.error),
        refetchOnReconnect: (query) => !isSourceBlocked(query.state.error),
      },
    },
  })
  return client
}
