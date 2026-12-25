import type { CreateSource } from '@/extensions/types'
import { HttpError } from '@/player/api'
import { ENGINE_FORMAT } from '@/player/engines/types'
import { detectLang } from '@/player/i18n'
import { wsUrl } from '@/player/net'
import { SERVER_LEVELS } from '@/player/quality'

/** Played through the server's `example:<id>` resolver. No React in here. */
const createSource: CreateSource = async (item, engine, params) => {
  if (!/^[a-z0-9]+$/.test(item)) throw new Error('not a video of Example Videos')
  const fromList = params.get('from') === 'list'
  const kind = engine === 'jsmpeg' ? 'jsmpeg' : 'webcodecs'
  return {
    server: 'Example Videos',
    item: { id: item, title: item, duration: Number.NaN, audioTracks: [], subtitleTracks: [] },
    engines: [engine],
    levels: () => SERVER_LEVELS[kind],
    streamUrl: (start, _engine, choice) => {
      const q = new URLSearchParams({ source: `example:${item}`, t: String(Math.floor(start)), quality: choice.quality, format: ENGINE_FORMAT[kind] })
      if (kind === 'webcodecs') q.set('flow', '1')
      return wsUrl(`/api/stream/ws?${q}`)
    },
    report: () => {},
    // Made up: "first" is followed by "second", then it's over.
    upNext: async () => {
      if (item !== 'first') return null
      const q = new URLSearchParams({ example: 'second', back: params.get('back') ?? '/example' })
      if (fromList) q.set('from', 'list')
      return { title: 'The Second Example', href: `/play?${q}` }
    },
    // Made up: "second" goes by itself once it's watched, "locked" can't be removed.
    listEnd: fromList
      ? {
          videoTitle: item,
          offerRemove: item !== 'second',
          title: () => 'Example list',
          remove: async () => {
            if (item === 'locked') throw new HttpError(409, 'locked', 'locked')
            return { id: item, auto: false }
          },
          removed: async () => (item === 'second' ? { id: item, auto: true } : null),
          undo: async () => {},
          refusal: (reason) => (reason === 'locked' ? (detectLang() === 'zh' ? '这个视频已锁定。' : 'That video is locked.') : undefined),
        }
      : undefined,
  }
}

export default createSource
