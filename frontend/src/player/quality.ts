/** Stream quality: four levels the viewer picks from. What each one sends depends on
 * who transcodes (each source says, see `PlaybackSource.levels`). */
export const QUALITY_VALUES = ['low', 'medium', 'high', 'max'] as const
export type Quality = (typeof QUALITY_VALUES)[number]

/** A level: the largest picture it sends (fitted into this box at the film's aspect
 * ratio, and never larger than the screen) and its video bitrate. */
export interface Level {
  width: number
  height: number
  kbps: number
  /** Sent at exactly this size (YouTube's own H.264, passed through), not fitted into the box. */
  exact?: boolean
}

const level = (width: number, height: number, kbps: number): Level => ({ width, height, kbps })

/** Our server: it scales to the box and encodes at the bitrate it's given (mirrors the
 * backend's `stream.ports.QUALITY_PRESETS` / `H264_QUALITY_PRESETS` heights and rates;
 * the WS query param is not part of the OpenAPI schema, so this is a hand-kept mirror).
 * JS-decoded MPEG-1 can't do what hardware H.264 does. */
export const SERVER_LEVELS: Record<'webcodecs' | 'jsmpeg', Record<Quality, Level>> = {
  webcodecs: { low: level(854, 480, 800), medium: level(1280, 720, 1500), high: level(1920, 1080, 3000), max: level(1920, 1080, 6000) },
  jsmpeg: { low: level(854, 480, 1000), medium: level(1280, 720, 2000), high: level(1280, 720, 3500), max: level(1920, 1080, 5000) },
}

/**
 * Emby and Jellyfin choose the picture *width* from the bitrate they're asked for, and
 * MaxWidth/MaxHeight only lower it further (an explicit Width is ignored). So each level
 * asks for at least the bitrate that buys its width. Measured from the master playlists
 * (2026-10-10):
 * - Emby 4.8: under 0.6 Mbps 426 wide, under 1 Mbps 640, under 3 Mbps 720, under
 *   4 Mbps 1280, from 4 Mbps 1920 (the same for 16:9 and 2.39:1 films).
 * - Jellyfin 12: under 1.5 Mbps 960, under 2.5 Mbps 1280, from 2.5 Mbps 1920.
 */
export const MEDIA_SERVER_LEVELS: Record<'Emby' | 'Jellyfin', Record<Quality, Level>> = {
  Emby: { low: level(720, 480, 1000), medium: level(1280, 720, 3000), high: level(1920, 1080, 4000), max: level(1920, 1080, 6000) },
  Jellyfin: { low: level(854, 480, 800), medium: level(1280, 720, 1500), high: level(1920, 1080, 3000), max: level(1920, 1080, 6000) },
}

/** YouTube's own H.264, passed through untouched: the level caps YouTube's sizes (at most
 * 1080p, its largest H.264) and the bitrate is YouTube's. Used as they are only when the
 * video's sizes aren't known (`youtubeLevels`); these rates are typical ones, shown so the
 * viewer can judge data use. "Max" equals "High" because YouTube has no bigger H.264. */
export const YOUTUBE_LEVELS: Record<Quality, Level> = {
  low: level(854, 480, 700), medium: level(1280, 720, 1500), high: level(1920, 1080, 3000), max: level(1920, 1080, 3000),
}

/** One of a video's H.264 sizes (the API's `stream_sizes`). */
export interface StreamSize {
  width: number
  height: number
  kbps?: number | null
}

/** Which of YouTube's H.264 sizes a level gets in a box. Mirrors the server's
 * `stream/choice.py: pick_picture`: of the sizes whose short side is within the level's
 * height, the smallest that covers the box (width ≥ the box's or height ≥ the box's, so
 * the canvas never enlarges it), else the largest; none within the level: the smallest.
 * A zero box side never counts. */
export function pickStreamSize(sizes: readonly StreamSize[], levelHeight: number, box: { w: number; h: number }): StreamSize | null {
  const short = (s: StreamSize) => Math.min(s.width, s.height)
  const bySize = (a: StreamSize, b: StreamSize) => short(a) - short(b) || Math.max(a.width, a.height) - Math.max(b.width, b.height) || (a.kbps ?? 0) - (b.kbps ?? 0)
  const sorted = [...sizes].sort(bySize)
  const capped = sorted.filter((s) => short(s) <= levelHeight)
  if (!capped.length) return sorted[0] ?? null
  const covers = capped.filter((s) => (box.w > 0 && s.width >= box.w) || (box.h > 0 && s.height >= box.h))
  if (!covers.length) return capped[capped.length - 1]
  // The smallest size, and of that size the highest bitrate (sorted last).
  const same = covers.filter((s) => s.width === covers[0].width && s.height === covers[0].height)
  return same[same.length - 1]
}

/** YouTube's levels for a video in a box: each one the size the server will send, at
 * YouTube's stated bitrate (typical when unknown). No sizes known: `YOUTUBE_LEVELS`. */
export function youtubeLevels(sizes: readonly StreamSize[], box: { w: number; h: number }): Record<Quality, Level> {
  if (!sizes.length) return YOUTUBE_LEVELS
  const pick = (q: Quality): Level => {
    const s = pickStreamSize(sizes, YOUTUBE_LEVELS[q].height, box)!
    return { width: s.width, height: s.height, kbps: s.kbps ? Math.round(s.kbps) : YOUTUBE_LEVELS[q].kbps, exact: true }
  }
  return { low: pick('low'), medium: pick('medium'), high: pick('high'), max: pick('max') }
}

/** The picture a level sends into a display box (0 = unknown) at an aspect ratio. */
export function fitLevel(l: Level, box: { w: number; h: number }, aspect: number): { w: number; h: number } {
  const maxW = Math.min(l.width, box.w || l.width)
  const maxH = Math.min(l.height, box.h || l.height)
  let h = maxH
  let w = h * aspect
  if (w > maxW) {
    w = maxW
    h = w / aspect
  }
  const even = (n: number) => Math.round(n / 2) * 2
  return { w: even(w), h: even(h) }
}

/** Data a level uses per hour, in GB (video + 128 kbit/s audio). */
export const gbPerHour = (l: Level) => ((l.kbps + 128) * 3600) / 8 / 1e6

/** How the player words a level: the size it really sends into the box, its bitrate,
 * and (perHour) its data use; the settings sheet takes two short lines instead. */
export function levelText(l: Level, box: { w: number; h: number }, aspect: number, perHour = true): string {
  const { w, h } = l.exact ? { w: l.width, h: l.height } : fitLevel(l, box, aspect)
  const mbps = `${(l.kbps / 1000).toFixed(1)} Mbps`
  return perHour ? `${w}×${h} · ${mbps} · ${gbPerHour(l).toFixed(1)} GB/h` : `${w}×${h}\n${mbps}`
}

const KEY = 'backseatfin:quality'
// 720p by default: in the car responsiveness beats picture quality, and half the
// bitrate of 1080p means fewer stalls on 4G. 1080p is one tap away and remembered.
const DEFAULT: Quality = 'medium'

const isQuality = (v: unknown): v is Quality => QUALITY_VALUES.some((q) => q === v)

/** Per-browser convenience (the car's choice shouldn't follow the phone), so browser
 * storage rather than the server; falls back to the default if storage is unavailable. */
export function loadQuality(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Quality {
  try {
    const v = storage?.getItem(KEY)
    return isQuality(v) ? v : DEFAULT
  } catch {
    return DEFAULT
  }
}

export function saveQuality(q: Quality, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, q)
  } catch {
    // Unavailable storage: the choice just lasts for this page.
  }
}
