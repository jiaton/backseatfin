import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'

import { errorReason, isGatewayError } from '@/lib/api/client'

import { type Batch, MAX_BATCH, removedCount, summarize, type VideoList, withoutVideos, withVideosBack } from './batch'

const PROGRESS_MS = 1000

/** What a source does to remove several videos from one of its lists. */
export interface RemoveSeveralSource<V extends { id: string }, B extends Batch> {
  /** The list as the page shows it. */
  list: VideoList<V>
  /** Change the list on screen (not by reading it again: a source can still answer with the
   * old one). Called with what the results say, video by video. */
  change: (update: (list: VideoList<V>) => VideoList<V>) => void | Promise<void>
  /** At most MAX_BATCH ids. Throws when nothing was removed. */
  remove: (ids: string[]) => Promise<B>
  /** Puts back what that batch removed. Where the positions were noted as the videos went, the
   * last removed goes back first: only that order puts them all in place. */
  undo: (batch: B) => Promise<B>
  /** How far the running batch is, asked once a second; null: none is running. Leave it out
   * when the source removes them all in one go. */
  progress?: () => Promise<{ done: number; total: number } | null>
  /** Read the list again: a request got lost halfway, and what it did isn't known. */
  reread: () => void
  /** Anything else to do about a failed request. */
  onError?: (error: unknown) => void
}

/** What waits for a yes: these videos now, `left` of them another time. */
export interface Asking {
  ids: string[]
  left: number
  /** "Remove watched": the most recently watched go first. */
  watched: boolean
}

/** What the notice at the bottom says, until the next batch or leaving the page. */
export type Outcome<B extends Batch = Batch> =
  | { kind: 'removed'; batch: B }
  | { kind: 'restored'; batch: B }
  /** `undo`: it was putting this batch back. `followed`: the list is read again once the
   * server is done with it. */
  | { kind: 'error'; error: unknown; undo?: B; followed: boolean }

/** Removing several videos on a list's page: choosing them, the question, the work, what came
 * of it and its Undo (one batch at a time; gone with the page). For RemoveSeveralButtons,
 * SelectRow and RemoveSeveralPanel. */
export function useRemoveSeveral<V extends { id: string }, B extends Batch>(source: RemoveSeveralSource<V, B>) {
  const { list, change, progress: askProgress, reread } = source
  const [selected, setSelected] = useState<string[] | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [outcome, setOutcome] = useState<Outcome<B> | null>(null)
  /** The list as it was before the last batch: where Undo puts the videos back. */
  const before = useRef<VideoList<V> | undefined>(undefined)

  const onError = (error: unknown) => {
    source.onError?.(error)
    // It can have got halfway, and there's no asking whether it's over.
    if (!askProgress && !errorReason(error)) reread()
  }
  const remove = useMutation({
    mutationFn: (ids: string[]) => source.remove(ids),
    onSuccess: (batch) =>
      change((now) => {
        before.current = now
        return withoutVideos(now, summarize(batch).done)
      }),
    onError,
  })
  const undo = useMutation({
    mutationFn: (batch: B) => source.undo(batch),
    onSuccess: (batch) => {
      const old = before.current
      return change((now) => (old ? withVideosBack(now, old, summarize(batch).done) : now))
    },
    onError,
  })
  const running = remove.isPending ? 'removing' : undo.isPending ? 'restoring' : null

  // No answer came, but the server may still be at it: followed until it says it's over (null).
  const lost = !running && outcome?.kind === 'error' && outcome.followed
  const progress = useQuery({
    queryKey: ['removal-progress', useId()],
    queryFn: () => askProgress?.() ?? null,
    enabled: (query) => !!askProgress && (running !== null || (lost && query.state.data !== null)),
    refetchInterval: PROGRESS_MS,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  }).data
  const over = lost && progress === null
  const latestReread = useRef(reread)
  useEffect(() => {
    latestReread.current = reread
  })
  useEffect(() => {
    if (over) latestReread.current()
  }, [over])

  const watched = list.finished ?? []
  // Only what the page still shows: it can be read again meanwhile.
  const shown = new Set(list.videos.map((v) => v.id))
  const chosen = selected?.filter((id) => shown.has(id)) ?? []

  const ask = (ids: string[], onlyWatched: boolean) =>
    setAsking({ ids: ids.slice(0, MAX_BATCH), left: Math.max(0, ids.length - MAX_BATCH), watched: onlyWatched })

  const total = progress?.total ?? (running === 'removing' ? remove.variables?.length : undo.variables && removedCount(undo.variables)) ?? 0
  const failed = (error: unknown, batch?: B) =>
    setOutcome({ kind: 'error', error, undo: batch, followed: !!askProgress && isGatewayError(error) })

  return {
    selecting: selected !== null,
    chosen,
    watched,
    asking,
    outcome,
    /** `done`: null when the source can't say. */
    running: running && { action: running, done: askProgress ? (progress?.done ?? 0) : null, total },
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
          setOutcome({ kind: 'removed', batch })
        },
        onError: (error) => failed(error),
      })
    },
    undo: () => {
      const batch = outcome?.kind === 'error' ? outcome.undo : outcome?.batch
      if (running || !batch) return
      undo.mutate(batch, {
        onSuccess: (back) => setOutcome({ kind: 'restored', batch: back }),
        onError: (error) => failed(error, batch),
      })
    },
  }
}

export type RemoveSeveral = ReturnType<typeof useRemoveSeveral>
