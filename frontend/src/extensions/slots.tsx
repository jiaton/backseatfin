import { type ComponentType, lazy } from 'react'
import { routes, settingsCards } from 'virtual:bsf-extensions'

import type { ScreenProps } from './types'

const SCREENS = routes.map(({ match, load }) => ({ match, Screen: lazy(load) }))
const CARDS = settingsCards.map(({ id, load }) => ({ id, Card: lazy(load) }))

/** The extension screen for a path, if one matches. */
export function extensionScreen(path: string): ComponentType<ScreenProps> | undefined {
  return SCREENS.find((r) => r.match(path))?.Screen
}

/** The extensions' cards in Settings (inside the app's Suspense). */
export function ExtensionCards() {
  return CARDS.map(({ id, Card }) => <Card key={id} />)
}
