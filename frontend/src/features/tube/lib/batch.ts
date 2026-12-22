import type { Batch, GoogleReason, PlaylistPage } from '../types'

/** The server removes at most this many videos at once (`MAX_BATCH`). */
export const MAX_BATCH = 50

const DONE = new Set(['removed', 'already_gone', 'restored'])

/** How many videos an Undo of it puts back (one that was gone already isn't among them). */
export const removedCount = (batch: Batch) => batch.results.filter((r) => r.status !== 'already_gone' && DONE.has(r.status)).length

export interface BatchSummary {
  /** Gone from the playlist (removing), or back in it (putting back). */
  done: string[]
  /** Those that weren't, by why: the most first. A batch that ended early counts the
   * videos it didn't get to under what ended it. */
  failed: { reason: GoogleReason; count: number }[]
}

export function summarize(batch: Batch): BatchSummary {
  const counts = new Map<GoogleReason, number>()
  const done: string[] = []
  for (const r of batch.results) {
    if (DONE.has(r.status)) done.push(r.video_id)
    else {
      const reason = r.reason ?? batch.stopped ?? 'unavailable'
      counts.set(reason, (counts.get(reason) ?? 0) + 1)
    }
  }
  return { done, failed: [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) }
}

/** The page without those videos. */
export function withoutVideos(page: PlaylistPage, gone: string[]): PlaylistPage {
  const out = new Set(gone)
  const videos = page.videos.filter((v) => !out.has(v.id))
  return resized(page, videos, page.finished?.filter((id) => !out.has(id)))
}

/** The page with those videos back where they were in `before`. */
export function withVideosBack(page: PlaylistPage, before: PlaylistPage, back: string[]): PlaylistPage {
  const shown = new Set([...page.videos.map((v) => v.id), ...back])
  const known = new Set(before.videos.map((v) => v.id))
  const finished = new Set([...(page.finished ?? []), ...back])
  return resized(
    page,
    [...before.videos.filter((v) => shown.has(v.id)), ...page.videos.filter((v) => !known.has(v.id))],
    [...(before.finished ?? []).filter((id) => finished.has(id)), ...(page.finished ?? []).filter((id) => !known.has(id))],
  )
}

function resized(page: PlaylistPage, videos: PlaylistPage['videos'], finished: string[] | undefined): PlaylistPage {
  const count = page.playlist.video_count
  return {
    ...page,
    videos,
    finished,
    playlist: { ...page.playlist, video_count: count == null ? count : count + videos.length - page.videos.length },
  }
}
