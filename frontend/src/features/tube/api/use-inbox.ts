import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError, api, unwrap } from '@/lib/api/client'

import type { TubeKey } from '../lib/strings'
import type { Inbox, InboxItem } from '../types'
import { tubeKeys } from './keys'

/** The videos sent from a phone, newest first, and the cursor to wait from. */
export function useInbox() {
  return useQuery({
    queryKey: tubeKeys.inbox,
    queryFn: () => unwrap(api.GET('/api/tube/inbox')),
  })
}

/** What a link points at (a video, channel or playlist), for the send page's preview. */
export function useLinkTarget(url: string | undefined) {
  return useQuery({
    queryKey: tubeKeys.link(url ?? ''),
    queryFn: () => unwrap(api.GET('/api/tube/link', { params: { query: { url: url! } } })),
    enabled: !!url,
    staleTime: Infinity,
  })
}

/** Send a video (a link, or YouTube's shared "title link" text) to this profile's cars. */
export function useSendToCar() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (url: string) => unwrap(api.POST('/api/tube/send', { body: { url } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: tubeKeys.inbox }),
  })
}

/** Why a send was refused, in the viewer's words: the server answers 422 with an
 * English reason, either "only a video can be sent…" or "no YouTube link…". */
export function sendErrorKey(error: unknown): TubeKey | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null
  return /only a video/i.test(error.message) ? 'sendOnlyVideo' : 'sendNoLink'
}

/** The car closed a sent video's banner (×, Play or Open). The row keeps the video.
 * `keepalive`: Play leaves the page right away. */
export function useDismissInbox() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (videoId: string) =>
      unwrap(api.POST('/api/tube/inbox/{video_id}/dismiss', { params: { path: { video_id: videoId } }, keepalive: true })),
    onMutate: (videoId) => {
      qc.setQueryData<Inbox>(tubeKeys.inbox, (box) => box && { ...box, items: box.items.map((i) => (i.video.id === videoId ? { ...i, dismissed: true } : i)) })
    },
  })
}

/** One long poll: what's newer than `after` (empty after up to 25 s of nothing). */
export function waitInbox(after: number, signal: AbortSignal): Promise<Inbox> {
  return unwrap(api.GET('/api/tube/inbox/wait', { params: { query: { after } }, signal }))
}

/** How many sent videos the server keeps (and the row shows). */
const INBOX_SIZE = 10

/** Put newly sent videos on top of the cached inbox (a video sent again moves up). */
export function addToInbox(qc: QueryClient, items: InboxItem[], cursor: number) {
  qc.setQueryData<Inbox>(tubeKeys.inbox, (box) => {
    const ids = new Set(items.map((i) => i.video.id))
    const rest = (box?.items ?? []).filter((i) => !ids.has(i.video.id))
    return { items: [...items, ...rest].slice(0, INBOX_SIZE), cursor: Math.max(cursor, box?.cursor ?? 0) }
  })
}
