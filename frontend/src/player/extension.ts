// A video of an extension's source (docs/extensions.md): play?<its param>=<item>.
import { playerSources } from 'virtual:bsf-extensions'

import type { ExtensionPlayerSource } from '@/extensions/types'

import { isBlockedReason } from '@/lib/api/blocked'

import { HttpError } from './api'
import { pickEngine } from './engines/detect'
import { blockedMessage, mountPlayer, showMessage } from './page'
import { readAppParams } from './params'

/** The play URL's parameters with a meaning of their own: no extension can take one. */
export const RESERVED_PARAMS = ['yt', 'item', 'immich', 't', 'back', 'audio', 'sub', 'list', 'server', 'embed', 'engine']

/** The extension source a play URL asks for, if any. */
export function extensionSource(params: URLSearchParams, from: ExtensionPlayerSource[] = playerSources) {
  return from.find((s) => !RESERVED_PARAMS.includes(s.param) && params.get(s.param))
}

export async function startExtension(source: ExtensionPlayerSource) {
  const params = new URLSearchParams(window.location.search)
  const at = readAppParams(params, params.get(source.param)!)
  try {
    const [{ default: create }, engine] = await Promise.all([source.load(), pickEngine()])
    mountPlayer(await create(at.item, engine, params), at, { blocked: source.blocked })
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) showMessage('signedOut', source.server, {}, at.back)
    else if (e instanceof HttpError && isBlockedReason(e.reason))
      showMessage({ text: blockedMessage(e.reason!, source.server, source.blocked) }, source.server, {}, at.back, () => window.location.reload())
    else showMessage('loadFailed', source.server, { detail: e instanceof Error ? e.message : String(e) }, at.back)
  }
}
