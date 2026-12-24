/** The most videos in one batch: each can cost the source a request or more, and the viewer
 * should be able to follow what goes. YouTube's server refuses more than its own `MAX_BATCH`
 * (backend/app/tube/google_batches.py): change them together. */
export const MAX_BATCH = 50

export interface BatchResult {
  video_id: string
  /** removed, restored: done. already_gone: it wasn't in the list any more (Undo doesn't bring
   * it back). failed: see `reason`. not_tried: the batch ended before it. */
  status: 'removed' | 'already_gone' | 'restored' | 'failed' | 'not_tried'
  reason?: string | null
}

/** What came of removing several videos, or of putting them back: one result per video asked
 * for. A source's own answer can hold more, such as an id for its Undo. */
export interface Batch {
  results: BatchResult[]
  /** What ended it early, if anything did. */
  stopped?: string | null
}

/** What removing changes of a page that shows a list. */
export interface VideoList<V extends { id: string }> {
  videos: V[]
  /** The ids of those watched to the end, the most recently watched first. */
  finished?: string[]
}

const DONE = new Set(['removed', 'already_gone', 'restored'])

/** How many videos an Undo of it puts back (one that was gone already isn't among them). */
export const removedCount = (batch: Batch) => batch.results.filter((r) => r.status !== 'already_gone' && DONE.has(r.status)).length

/** How many videos an Undo is about to put back: what a removal took out, or what an Undo
 * before it left out. */
export const toPutBack = (batch: Batch) =>
  batch.results.filter((r) => r.status === 'removed').length ||
  batch.results.filter((r) => r.status === 'failed' || r.status === 'not_tried').length

export interface BatchSummary {
  /** Gone from the list (removing), or back in it (putting back). */
  done: string[]
  /** Those that weren't, by why: the most first. A batch that ended early counts the
   * videos it didn't get to under what ended it. */
  failed: { reason: string; count: number }[]
}

export function summarize(batch: Batch): BatchSummary {
  const counts = new Map<string, number>()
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

/** The list without those videos. */
export function withoutVideos<V extends { id: string }>(list: VideoList<V>, gone: string[]): VideoList<V> {
  const out = new Set(gone)
  return { videos: list.videos.filter((v) => !out.has(v.id)), finished: list.finished?.filter((id) => !out.has(id)) }
}

/** The list with those videos back where they were in `before`. */
export function withVideosBack<V extends { id: string }>(list: VideoList<V>, before: VideoList<V>, back: string[]): VideoList<V> {
  const shown = new Set([...list.videos.map((v) => v.id), ...back])
  const known = new Set(before.videos.map((v) => v.id))
  const finished = new Set([...(list.finished ?? []), ...back])
  return {
    videos: [...before.videos.filter((v) => shown.has(v.id)), ...list.videos.filter((v) => !known.has(v.id))],
    finished: [...(before.finished ?? []).filter((id) => finished.has(id)), ...(list.finished ?? []).filter((id) => !known.has(id))],
  }
}
