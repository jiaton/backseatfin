import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { refusalText } from '@/extensions/inbox'
import { api, ApiError, errorReason, unwrap } from '@/lib/api/client'
import type { Lang } from '@/player/i18n'

import { sendable } from '../lib/share'
import type { TubeTranslate } from '../lib/strings'
import type { Inbox, InboxItem } from '../types'
import { tubeKeys } from './keys'

/** The videos sent from a phone, newest first, and the cursor to wait from. */
export function useInbox() {
  return useQuery({
    queryKey: tubeKeys.inbox,
    queryFn: () => unwrap(api.GET('/api/inbox')),
  })
}

/** The video that shared text or a link points at, whichever source it's from: the send
 * page's preview. */
export function useSendPreview(text: string | undefined) {
  return useQuery({
    queryKey: tubeKeys.preview(text ?? ''),
    queryFn: () => unwrap(api.POST('/api/inbox/resolve', { body: { url: sendable(text!) } })),
    enabled: !!text,
    staleTime: Infinity,
  })
}

/** Send a video (a link, or shared text with one) to this profile's cars. */
export function useSendToCar() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (text: string) => unwrap(api.POST('/api/inbox/send', { body: { url: sendable(text) } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: tubeKeys.inbox }),
  })
}

/** The server half's words for its refusal: in the viewer's language, else, when it has any at
 * all, in English. */
function serverWords(error: ApiError, lang: Lang): string | undefined {
  const words = error.detail?.words
  if (!words || typeof words !== 'object') return undefined
  const own: unknown = Object.hasOwn(words, lang) && (words as Record<string, unknown>)[lang]
  return typeof own === 'string' && own ? own : error.message
}

/** Why there is nothing to send, in the viewer's words (for an extension's own refusals: its
 * app half's, else its server half's). null: something else went wrong
 * (the link couldn't be looked up, the network…), and trying again may work. */
export function sendRefusal(error: unknown, t: TubeTranslate, lang: Lang): string | null {
  switch (errorReason(error)) {
    case 'not_video':
      return t('sendOnlyVideo')
    case 'no_link':
      return t('sendNoLink')
    case 'refused': {
      const { source, code } = (error as ApiError).detail ?? {}
      return refusalText(source, code, lang) || serverWords(error as ApiError, lang) || t('sendRefused')
    }
    default:
      return null
  }
}

/** The car closed a sent video's banner (×, Play or Open). The row keeps the video.
 * `keepalive`: Play leaves the page right away. */
export function useDismissInbox() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (videoId: string) =>
      unwrap(api.POST('/api/inbox/{video_id}/dismiss', { params: { path: { video_id: videoId } }, keepalive: true })),
    onMutate: (videoId) => {
      qc.setQueryData<Inbox>(tubeKeys.inbox, (box) => box && { ...box, items: box.items.map((i) => (i.video.id === videoId ? { ...i, dismissed: true } : i)) })
    },
  })
}

/** One long poll: what's newer than `after` (empty after up to 25 s of nothing). */
export function waitInbox(after: number, signal: AbortSignal): Promise<Inbox> {
  return unwrap(api.GET('/api/inbox/wait', { params: { query: { after } }, signal }))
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
