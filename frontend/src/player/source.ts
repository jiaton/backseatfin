import type { EngineKind } from './engines/types'
import type { EngineFactory } from './car-video'
import type { Cue } from './captions'
import type { EndedVideo, ListEnd } from './list-end'
import type { Overlay } from './overlay'
import type { Level, Quality } from './quality'

/** Everything the player page needs from a media server, whichever one it is: Emby or
 * Jellyfin transcoding themselves, straight from the browser (`sources/mediaserver.ts`),
 * or the optional BackseatFin server transcoding Emby (`sources/backseatfin.ts`). */

export interface Track {
  /** The server's stream index (what it's asked for by). */
  index: number
  title: string
  /** Subtitles: 'text' (may need preparing first) or 'image'. */
  kind?: string
  isDefault: boolean
  /** Caption tracks the page draws itself (PlaybackSource.captions): their language,
   * and whether they're automatic (speech recognition). */
  lang?: string
  auto?: boolean
}

export interface PlayerItem {
  id: string
  /** As shown in the top bar ("Series S1E2 · Episode" for episodes). */
  title: string
  /** Seconds; NaN if unknown. */
  duration: number
  audioTracks: Track[]
  subtitleTracks: Track[]
  /**
   * Dolby Vision with no base layer a plain HDR10/HLG/SDR player can show (profile 5).
   * Media servers turn it purple/green; the BackseatFin server reshapes it properly.
   * Other HDR (HDR10, HLG, DV 7/8 with their HDR10 base) the media server shows fine.
   */
  dolbyVisionOnly?: boolean
}

/** What the viewer picked; every change reconnects the stream. */
export interface StreamChoice {
  quality: Quality
  audio?: number
  sub?: number
  /** The player's display box in device pixels (the stream is never sent larger). */
  box: { w: number; h: number }
}

export type PlaybackEvent = 'start' | 'progress' | 'stopped'

export type SubtitleState = 'pending' | 'ready' | 'failed'

export interface PlaybackSource {
  /** The media server's name, for messages ("Back to Jellyfin"). */
  readonly server: string
  readonly item: PlayerItem
  /** Engines this source can stream to, preferred first. */
  readonly engines: readonly EngineKind[]
  engineFactory?: EngineFactory
  /** What each quality level sends with this engine (size cap and bitrate) into this
   * display box (device pixels, 0 = unknown). */
  levels(engine: EngineKind, box?: { w: number; h: number }): Record<Quality, Level>
  /** File playback uses the source's existing encode. */
  readonly fixedQuality?: boolean
  streamUrl(startSeconds: number, engine: EngineKind, choice: StreamChoice): string
  headers?(): Record<string, string>
  /** The stream may have B-frames (see CarVideoSource.reorder). */
  readonly reorder?: boolean
  /** Best effort: resume points and "watched" stay in sync with the server's other
   * clients. `leaving`: the page is going away (the request must survive that). May
   * return a promise settling once the server has it (the end of a video waits for it). */
  report(event: PlaybackEvent, positionSeconds: number, choice: StreamChoice, opts?: { paused?: boolean; leaving?: boolean }): void | Promise<void>
  /** Captions the page draws over the picture itself, by track index: every track of
   * YouTube's, a media server's text tracks (kind 'text'; image ones stay burned in).
   * Choosing one needs no new stream. */
  captions?(index: number): Promise<Cue[]>
  /** Something of the source's own, drawn over the free part of the picture while its switch in
   * the settings sheet is on (overlay.ts). */
  readonly overlay?: Overlay
  /** Text subtitles come inside the stream (the engine hands their cues to the page,
   * which draws them): choosing one starts a new stream (Emby). */
  readonly subtitlesInStream?: boolean
  /** A picture of the item (the car's media card shows it). */
  artwork?(): Promise<Blob | null>
  /** What plays after this one (an extension's source; asked at the end, and when the stream
   * fails): its title and its player address in this app, /play?…, `back` included. null:
   * nothing. An address elsewhere counts as nothing.
   * `prepare`: whatever makes that one start faster (its details, its stream's address).
   * Called at most once, some 20 s before the end, and only with "Play next at once" on;
   * nothing waits for it, and it may fail. */
  upNext?(): Promise<{ title: string; href: string; prepare?(): unknown } | null>
  /** Played from a list of the viewer's (an extension's source): what the end offers to do
   * with that list. */
  readonly listEnd?: ListEnd
  /** The same for the video of this list that ended just before this one, shown for a few
   * seconds with "Play next at once". Without it, the card stays wherever listEnd has
   * something to say. */
  listEndFor?(ended: EndedVideo): ListEnd | undefined
  /** Text subtitles the server has to prepare before it can burn them in (Emby). */
  prepareSubtitle?(index: number): Promise<SubtitleState>
}

export function episodeTitle(name: string, series?: string | null, season?: number | null, episode?: number | null) {
  if (!series) return name
  const se = season != null && episode != null ? ` S${season}E${episode}` : ''
  return `${series}${se} · ${name}`
}
