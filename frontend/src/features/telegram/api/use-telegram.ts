import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, ApiError, unwrap } from '@/lib/api/client'

const keys = {
  all: ['telegram'] as const,
  status: ['telegram', 'status'] as const,
  accounts: ['telegram', 'accounts'] as const,
}

/** A server without a bot answers 404: null, and none of the feature shows. */
async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null
    throw e
  }
}

/** This profile's chat. `waiting`: its link is on the screen, and Start is tapped in Telegram. */
export function useTelegramStatus(waiting = false) {
  return useQuery({
    queryKey: keys.status,
    queryFn: () => orNull(unwrap(api.GET('/api/telegram/status'))),
    staleTime: 60_000,
    refetchInterval: waiting ? 2000 : false,
  })
}

/** The profiles with a chat connected (the owner's Members). */
export function useTelegramAccounts() {
  const available = Boolean(useTelegramStatus().data)
  return useQuery({
    queryKey: keys.accounts,
    queryFn: () => unwrap(api.GET('/api/telegram/accounts')),
    enabled: available,
  })
}

/** A one-time t.me link that connects the chat it's opened in. */
export function useConnectTelegram() {
  return useMutation({ mutationFn: () => unwrap(api.POST('/api/telegram/connect')) })
}

export function useDisconnectTelegram() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/telegram/disconnect')),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.all }),
  })
}

/** The chat was connected: the Members' list is read again. */
export function useRefreshAccounts() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: keys.accounts })
}
