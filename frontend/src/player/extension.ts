// A video of an extension's source (docs/extensions.md): play?<its param>=<item>.
import { playerSources } from 'virtual:bsf-extensions'

import type { ExtensionPlayerSource, NextAfter } from '@/extensions/types'
import { isBlockedReason } from '@/lib/api/blocked'

import { HttpError } from './api'
import { pickEngine } from './engines/detect'
import { blockedMessage, currentT, mountPlayer, showMessage } from './page'
import { readAppParams } from './params'
import type { EndedVideo, ListEnd } from './list-end'
import type { PlaybackSource } from './source'
import { offerNext } from './up-next'

/** The play URL's parameters with a meaning of their own: no extension can take one. */
export const RESERVED_PARAMS = ['yt', 'item', 'immich', 't', 'back', 'audio', 'sub', 'list', 'server', 'embed', 'engine']

/** The extension source a play URL asks for, if any. */
export function extensionSource(params: URLSearchParams, from: ExtensionPlayerSource[] = playerSources) {
  return from.find((s) => !RESERVED_PARAMS.includes(s.param) && params.get(s.param))
}

/** A page of this app, its address in full, or null (a blob: address has its page's origin
 * too). In full, because the path of "https://<here>//other"
 * alone would lead to another host. */
export function addressHere(href: string): string | null {
  try {
    const url = new URL(href, window.location.origin)
    return /^https?:$/.test(url.protocol) && url.origin === window.location.origin ? url.href : null
  } catch {
    return null
  }
}

/** The source's next video, for the player page. */
export function upNextOf(source: Pick<PlaybackSource, 'upNext'>, go: (href: string) => void = (href) => window.location.replace(href)) {
  if (!source.upNext) return undefined
  return async () => {
    const next = await source.upNext!()
    const href = next && addressHere(next.href)
    return href ? { title: next.title, href, play: () => go(href), prepare: () => next.prepare?.() } : null
  }
}

/** The source's list, for the player page. Its reasons are its own: without words for one,
 * it's never YouTube's that are said. A function that throws is one that rejects, or that
 * doesn't know. */
export function listEndOf({ listEnd: list }: Pick<PlaybackSource, 'listEnd'>): ListEnd | undefined {
  const ifKnown = <T>(ask: () => T) => {
    try {
      return ask()
    } catch {
      return undefined
    }
  }
  return list && {
    videoTitle: list.videoTitle,
    offerRemove: list.offerRemove,
    title: () => ifKnown(() => list.title()),
    remove: async () => list.remove(),
    removed: async () => list.removed(),
    undo: async (id) => list.undo(id),
    words: list.words,
    refusal: (reason) => ifKnown(() => list.refusal?.(reason)),
  }
}

/** …and for the video that ended just before. */
export function listEndForOf(source: PlaybackSource) {
  if (!source.listEndFor) return undefined
  return (ended: EndedVideo) => {
    try {
      return listEndOf({ listEnd: source.listEndFor!(ended) })
    } catch {
      return undefined
    }
  }
}

export async function startExtension(source: ExtensionPlayerSource) {
  const params = new URLSearchParams(window.location.search)
  const at = readAppParams(params, params.get(source.param)!)
  let after: NextAfter | undefined
  try {
    const [{ default: create, upNext }, engine] = await Promise.all([source.load(), pickEngine()])
    after = upNext
    const playing = await create(at.item, engine, params)
    mountPlayer(playing, at, { blocked: source.blocked, upNext: upNextOf(playing), listEnd: listEndOf(playing), listEndFor: listEndForOf(playing) })
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) return showMessage('signedOut', source.server, {}, at.back)
    const page =
      e instanceof HttpError && isBlockedReason(e.reason)
        ? showMessage({ text: blockedMessage(e.reason!, source.server, source.blocked) }, source.server, {}, at.back, () => window.location.reload())
        : showMessage('loadFailed', source.server, { detail: e instanceof Error ? e.message : String(e) }, at.back)
    // E.g. an episode that has to be paid for: the rest still plays, on a tap.
    if (after) void offerNext(page, currentT(), upNextOf({ upNext: async () => after!(at.item, params) })!)
  }
}
