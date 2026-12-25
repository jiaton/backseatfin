import type { ComponentType } from 'react' // types only: the player loads the extensions' module too

import type { PrivacySection } from '@/legal/privacy-sections'
import type { components } from '@/lib/api/schema'
import type { EngineKind } from '@/player/engines/types'
import type { Lang } from '@/player/i18n'
import type { PlaybackSource } from '@/player/source'

/** What an extension adds to the app and the player, built in with BSF_EXTENSIONS
 * (docs/extensions.md). Its module exports the four lists of `ExtensionModule` by name.
 * The app and the player both load that module, so it stays small: everything with code
 * behind it is a `load` with a dynamic import, and the player never gets React. */
export interface ExtensionModule {
  sources: HomeSource[]
  routes: ExtensionRoute[]
  settingsCards: ExtensionCard[]
  playerSources: ExtensionPlayerSource[]
}

/** What it stores, sends or asks for, for /privacy: `privacySections` of the `privacy.ts` next
 * to that module, which doesn't import it (the text isn't for the app's JavaScript). */
export type { PrivacySection }

/** A segment of home's source switch, shown once there's more than YouTube. */
export interface HomeSource {
  id: string
  /** A name, or one per app language. */
  label: string | ((lang: Lang) => string)
  /** The source's home screen: a path one of its routes matches. */
  homePath: string
  /** Its videos sent from a phone (the server half's link resolver names this `id` as their
   * `source`). Without it they're only listed on the phone. */
  inbox?: InboxHooks
}

/** A video sent from a phone, as the server's link resolver described it. */
export type InboxVideo = components['schemas']['InboxVideoOut']

/** Where the car's banner and "From your phone" row lead. */
export interface InboxHooks {
  /** Its player URL: /play?<param>=<item>. The app adds the way back, and where to start
   * (`t`, from the video's `position_seconds`) unless the URL says it. */
  play: (video: InboxVideo) => string
  /** Its page in the app: a path one of the routes matches. */
  open: (video: InboxVideo) => string
  /** Its link resolver's own refusals (`LinkRefusedError`), by their code, for the phone:
   * one or two sentences. undefined: the server half's `words`, else "This can't be sent to the
   * car." */
  refusal?: (code: string, lang: Lang) => string | undefined
}

export interface ScreenProps {
  path: string
  params: URLSearchParams
}

/** A screen of the app. The app's own paths come first. */
export interface ExtensionRoute {
  match: (path: string) => boolean
  load: () => Promise<{ default: ComponentType<ScreenProps> }>
}

/** A card in Settings, after the app's own. */
export interface ExtensionCard {
  id: string
  load: () => Promise<{ default: ComponentType }>
}

/** A video source of the player: /play?<param>=<item>&t=<seconds>&back=<path in the app>. */
export interface ExtensionPlayerSource {
  /** The parameter of the play URL that picks it (not one the player has: RESERVED_PARAMS). */
  param: string
  /** The source's name in the player's messages. */
  server: string
  /** Its words for its own `*_blocked` reasons (the stream's, or an `HttpError`'s while it
   * loads): shown with Retry, never retried by itself. undefined: "<server> blocked the server
   * for a moment. Try again in a minute." */
  blocked?: (reason: string, lang: Lang) => string | undefined
  /** Its player module: `default` makes the source of a video, and `upNext` says what follows one
   * that couldn't be made. */
  load: () => Promise<{ default: CreateSource; upNext?: NextAfter }>
}

/** What plays after a video that failed to load (`default` threw, so there is no
 * `PlaybackSource` to ask), offered as a button. null: nothing. */
export type NextAfter = (item: string, params: URLSearchParams) => ReturnType<NonNullable<PlaybackSource['upNext']>>

/** `item` is the parameter's value as it stands in the address: check it. Throw the player's
 * `HttpError` for a failed request (401 is worded as signed out). */
export type CreateSource = (item: string, engine: EngineKind, params: URLSearchParams) => Promise<PlaybackSource>
