// The made-up extension of docs/extensions.md ("Example Videos"). Never in a normal build:
// scripts/check-extensions.mjs builds with it, and the tests use it.
import type { ExtensionModule } from '@/extensions/types'

export const sources: ExtensionModule['sources'] = [{ id: 'example', label: 'Example Videos', homePath: '/example' }]
export const routes: ExtensionModule['routes'] = [{ match: (path) => path === '/example', load: () => import('./home-screen') }]
export const settingsCards: ExtensionModule['settingsCards'] = [{ id: 'example', load: () => import('./settings-card') }]
export const playerSources: ExtensionModule['playerSources'] = [
  { param: 'example', server: 'Example Videos', load: () => import('./player-source') },
]
