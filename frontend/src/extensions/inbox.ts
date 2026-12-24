// Videos sent from a phone, each through its own source: YouTube's as the app does it, an
// extension's through the `inbox` of its entry in `sources`.
import { sources } from 'virtual:bsf-extensions'

import { playerHref, videoPath } from '@/features/tube/lib/format'
import type { Lang } from '@/player/i18n'

import type { HomeSource, InboxVideo } from './types'

export const YOUTUBE = 'youtube'

export const sourceLabel = (s: Pick<HomeSource, 'label'>, lang: Lang) => (typeof s.label === 'string' ? s.label : s.label(lang))

const sourceOf = (v: InboxVideo) => sources.find((s) => s.id === v.source)

/** Whether this build knows the video's source: an extension can be on the server only. */
export const canOpen = (v: InboxVideo) => v.source === YOUTUBE || !!sourceOf(v)?.inbox

/** The source's name, except for YouTube's. */
export function otherSource(v: InboxVideo, lang: Lang): string | null {
  if (v.source === YOUTUBE) return null
  const source = sourceOf(v)
  return source ? sourceLabel(source, lang) : v.source
}

/** The player for a video that `canOpen`, its back arrow returning to `back`. */
export function inboxPlayHref(v: InboxVideo, back: string): string {
  const inbox = sourceOf(v)?.inbox
  if (v.source === YOUTUBE || !inbox) return playerHref(v.id, v.position_seconds ?? 0, back)
  const url = new URL(inbox.play(v), window.location.origin)
  if (v.position_seconds && !url.searchParams.has('t')) url.searchParams.set('t', String(Math.floor(v.position_seconds)))
  url.searchParams.set('back', back)
  return url.pathname + url.search
}

/** The sources whose videos can be sent from a phone, by name. */
export const sendableSources = (lang: Lang) => ['YouTube', ...sources.filter((s) => s.inbox).map((s) => sourceLabel(s, lang))]

/** An extension's words for its own refusal of a link, if this build has any. */
export const refusalText = (source: unknown, code: unknown, lang: Lang) =>
  sources.find((s) => s.id === source)?.inbox?.refusal?.(String(code), lang)

/** The page of a video that `canOpen`. */
export const inboxOpenPath = (v: InboxVideo) => sourceOf(v)?.inbox?.open(v) ?? videoPath(v.id)
