// The made-up extension of docs/extensions.md ("Example Videos"). Never in a normal build:
// scripts/check-extensions.mjs builds with it, and the tests use it.
import type { ExtensionModule, InboxVideo } from '@/extensions/types'
import type { Lang } from '@/player/i18n'

/** The server half's ids are "example:<item>". */
const itemOf = (v: InboxVideo) => v.id.replace(/^example:/, '')

// Words for what the server half refuses. Here, not in strings.ts: that one is for the screens.
type Words = Record<string, { en: string } & Partial<Record<Lang, string>>>
const REFUSALS: Words = { members_only: { en: 'That video is for members of Example Videos.', zh: '这个视频仅限 Example Videos 会员观看。' } }
const BLOCKED: Words = { example_blocked: { en: 'Example Videos is resting. Try again in a minute.', zh: 'Example Videos 正在休息，请一分钟后再试。' } }
const words = (table: Words, code: string, lang: Lang) => table[code]?.[lang] ?? table[code]?.en

export const sources: ExtensionModule['sources'] = [
  {
    id: 'example', label: 'Example Videos', homePath: '/example',
    inbox: { play: (v) => `/play?example=${itemOf(v)}`, open: () => '/example', refusal: (code, lang) => words(REFUSALS, code, lang) },
  },
]
export const routes: ExtensionModule['routes'] = [
  { match: (path) => path === '/example', load: () => import('./home-screen') },
  { match: (path) => path === '/example/list', load: () => import('./list-screen') },
]
export const settingsCards: ExtensionModule['settingsCards'] = [{ id: 'example', load: () => import('./settings-card') }]
export const playerSources: ExtensionModule['playerSources'] = [
  { param: 'example', server: 'Example Videos', blocked: (reason, lang) => words(BLOCKED, reason, lang), load: () => import('./player-source') },
]
