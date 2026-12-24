// `virtual:bsf-extensions` of a normal build: no extensions. BSF_EXTENSIONS=<module> at
// build time puts another module in its place (vite.config.ts, docs/extensions.md).
import type { ExtensionModule } from './types'

export const sources: ExtensionModule['sources'] = []
export const routes: ExtensionModule['routes'] = []
export const settingsCards: ExtensionModule['settingsCards'] = []
export const playerSources: ExtensionModule['playerSources'] = []
export const privacySections: ExtensionModule['privacySections'] = []
