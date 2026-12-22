import { useEffect, useState } from 'react'

import { isGatewayError } from '@/lib/api/client'

import { useBatchProgress, usePlaylistBatch } from '../api/use-playlist-batch'
import { MAX_BATCH, removedCount, summarize } from '../lib/batch'
import type { Batch, PlaylistPage } from '../types'

/** What waits for a yes: these videos now, `left` of them another time. */
export interface Asking {
  ids: string[]
  left: number
  /** "Remove watched": the most recently watched go first. */
  watched: boolean
}

/** What the notice at the bottom says, until the next batch or leaving the page. */
export type Outcome =
  | { kind: 'removed'; batch: Batch; undoable: boolean }
  /** `retry`: something is left that can be tried again now. */
  | { kind: 'restored'; batch: Batch; retry: boolean }
  | { kind: 'error'; error: unknown; undo?: Batch }

/** Removing several videos on a playlist's page: choosing them, the question, the work,
 * what came of it and its Undo (one batch at a time; gone with the page). */
export function useRemoveSeveral(page: PlaylistPage) {
  const [selected, setSelected] = useState<string[] | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const { remove, undo, reread } = usePlaylistBatch(page.playlist.id)
  const running = remove.isPending ? 'removing' : undo.isPending ? 'restoring' : null
  // No answer came, but the server may still be at it: followed until it's over.
  const lost = !running && outcome?.kind === 'error' && isGatewayError(outcome.error)
  const progress = useBatchProgress(page.playlist.id, running !== null || lost)
  const over = lost && progress === null
  useEffect(() => {
    if (over) reread()
  }, [over, reread])
  const watched = page.finished ?? []

  // Only what the page still shows: it can be read again meanwhile.
  const shown = new Set(page.videos.map((v) => v.id))
  const chosen = selected?.filter((id) => shown.has(id)) ?? []

  const ask = (ids: string[], onlyWatched: boolean) =>
    setAsking({ ids: ids.slice(0, MAX_BATCH), left: Math.max(0, ids.length - MAX_BATCH), watched: onlyWatched })

  const total = progress?.total ?? (running === 'removing' ? remove.variables?.length : undo.variables && removedCount(undo.variables)) ?? 0

  return {
    selecting: selected !== null,
    chosen,
    watched,
    asking,
    outcome,
    running: running && { action: running, done: progress?.done ?? 0, total },
    start: () => setSelected([]),
    cancel: () => setSelected(null),
    toggle: (id: string) => setSelected((s) => s && (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])),
    // Most recently watched first, so those go first when there are more than one batch.
    selectWatched: () => setSelected((s) => [...new Set([...watched, ...(s ?? [])])]),
    askSelected: () => ask(chosen, false),
    askWatched: () => ask(watched, true),
    dismiss: () => setAsking(null),
    confirm: () => {
      if (!asking || running) return
      setAsking(null)
      setOutcome(null)
      remove.mutate(asking.ids, {
        onSuccess: (batch) => {
          setSelected(null)
          setOutcome({ kind: 'removed', batch, undoable: removedCount(batch) > 0 })
        },
        onError: (error) => setOutcome({ kind: 'error', error }),
      })
    },
    undo: (batch: Batch) => {
      if (running) return
      undo.mutate(batch, {
        onSuccess: (back) => setOutcome({ kind: 'restored', batch: back, retry: summarize(back).failed.length > 0 && back.stopped !== 'quota' }),
        onError: (error) => setOutcome({ kind: 'error', error, undo: batch }),
      })
    },
  }
}

export type RemoveSeveral = ReturnType<typeof useRemoveSeveral>
