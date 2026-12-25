import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '@/lib/api/client'

const keys = {
  all: ['telegram'] as const,
  status: ['telegram', 'status'] as const,
  accounts: ['telegram', 'accounts'] as const,
}

/** This profile's chat. `available: false` = the server has no bot: none of the feature
 * shows. `waiting`: its link is on the screen, and Start is tapped in Telegram. */
export function useTelegramStatus(waiting = false) {
  return useQuery({
    queryKey: keys.status,
    queryFn: () => unwrap(api.GET('/api/telegram/status')),
    staleTime: 60_000,
    refetchInterval: waiting ? 2000 : false,
  })
}

/** The profiles with a chat connected (the owner's Members). */
export function useTelegramAccounts() {
  const available = Boolean(useTelegramStatus().data?.available)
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

/** The owner disconnects a profile's chat (Members). */
export function useDisconnectProfileTelegram() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (profileId: number) =>
      unwrap(api.DELETE('/api/profiles/{profile_id}/telegram', { params: { path: { profile_id: profileId } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.all }),
  })
}

/** The chat was connected: the Members' list is read again. */
export function useRefreshAccounts() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: keys.accounts })
}
