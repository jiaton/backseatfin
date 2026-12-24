import type { CreateSource } from '@/extensions/types'
import { ENGINE_FORMAT } from '@/player/engines/types'
import { wsUrl } from '@/player/net'
import { SERVER_LEVELS } from '@/player/quality'

/** Played through the server's `example:<id>` resolver. No React in here. */
const createSource: CreateSource = async (item, engine, params) => {
  if (!/^[a-z0-9]+$/.test(item)) throw new Error('not a video of Example Videos')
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
      return { title: 'The Second Example', href: `/play?${q}` }
    },
  }
}

export default createSource
