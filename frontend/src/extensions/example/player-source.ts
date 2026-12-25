import type { CreateSource, NextAfter } from '@/extensions/types'
import { HttpError } from '@/player/api'
import { ENGINE_FORMAT } from '@/player/engines/types'
import { detectLang, type Lang } from '@/player/i18n'
import type { ListEnd, ListEndWords } from '@/player/list-end'
import { wsUrl } from '@/player/net'
import { SERVER_LEVELS } from '@/player/quality'

import { overlay } from './overlay'

/** Its list is a folder, not a playlist. */
const FOLDER: Partial<Record<Lang, ListEndWords>> & { en: ListEndWords } = {
  en: { theList: 'the folder', privateList: 'Private folder', changeFailed: "Couldn't change the folder. Try again later.", undoLost: 'No answer came from the server: the video may be back in the folder.' },
  zh: { theList: '文件夹', privateList: '私密文件夹', changeFailed: '无法修改文件夹，请稍后再试。', undoLost: '没有收到服务器的回应，视频可能已经放回文件夹。' },
}

/** Made up: "second" goes by itself once it's watched, "locked" can't be removed. */
const listEnd = (item: string, videoTitle: string): ListEnd => ({
  videoTitle,
  offerRemove: item !== 'second',
  title: () => 'Example folder',
  words: FOLDER[detectLang()] ?? FOLDER.en,
  remove: async () => {
    if (item === 'locked') throw new HttpError(409, 'locked', 'locked')
    return { id: item, auto: false }
  },
  removed: async () => (item === 'second' ? { id: item, auto: true } : null),
  undo: async () => {},
  refusal: (reason) => (reason === 'locked' ? (detectLang() === 'zh' ? '这个视频已锁定。' : 'That video is locked.') : undefined),
})

/** Made up: "first" is followed by "second", then it's over. Exported too: it's asked when a
 * video couldn't be loaded. */
export const upNext: NextAfter = async (item, params) => {
  if (item !== 'first') return null
  const q = new URLSearchParams({ example: 'second', back: params.get('back') ?? '/example' })
  if (params.get('from') === 'list') q.set('from', 'list')
  // A real source would have its server get the video ready in `prepare`.
  return { title: 'The Second Example', href: `/play?${q}`, prepare: () => {} }
}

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
    overlay,
    upNext: () => upNext(item, params),
    listEnd: fromList ? listEnd(item, item) : undefined,
    // With "Play next at once", what the video before has to say is shown on this one's page.
    listEndFor: fromList ? ({ id, videoTitle }) => listEnd(id, videoTitle) : undefined,
  }
}

export default createSource
