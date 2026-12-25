import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'

import { errorReason } from '@/lib/api/client'

import { type Batch, MAX_BATCH, removedCount, summarize, toPutBack, type VideoList, withoutVideos, withVideosBack } from './batch'
import { isLost } from './words'

const PROGRESS_MS = 1000

/** What a source does to remove several videos from one of its lists. */
export interface RemoveSeveralSource<V extends { id: string }, B extends Batch> {
  /** The list as the page shows it. */
  list: VideoList<V>
  /** Change the list on screen (not by reading it again: a source can still answer with the
   * old one). Called with what the results say, video by video. */
  change: (update: (list: VideoList<V>) => VideoList<V>) => void | Promise<void>
  /** At most MAX_BATCH ids. Throws when nothing was removed. The browser can send a request
   * twice: a video that went the first time is `already_gone`. */
  remove: (ids: string[]) => Promise<B>
  /** Puts back what that batch removed: gets `remove`'s answer, and when tried again after some
   * came back, its own last one. So both hold what the source knows the batch by, and it
   * answers for the whole batch each time (one that is back already is `restored`). Where the positions were noted as the videos went, the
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
  /** `undo`: it was putting this batch back. `lost`: no answer came, so what it did isn't
   * known. The list is read again: once the server is done with it (`followed`), or at once. */
  | { kind: 'error'; error: unknown; undo?: B; lost?: 'followed' | 'reread' }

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

  /** The server can still be at it: followed where the source can say when it's over. */
  const lostHow = (error: unknown) => (!isLost(error) ? undefined : askProgress ? 'followed' : 'reread')
  const onError = (error: unknown) => {
    source.onError?.(error)
    // It can have got halfway. Followed: read again when it's over.
    if (lostHow(error) !== 'followed' && !errorReason(error)) reread()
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
  const lost = !running && outcome?.kind === 'error' && outcome.lost === 'followed'
  const progress = useQuery({
    // Once lost, asked anew: "none is running" from before the batch began isn't its end.
    queryKey: ['removal-progress', useId(), lost],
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

  // Only what the page still shows: it can be read again meanwhile.
  const shown = new Set(list.videos.map((v) => v.id))
  const watched = (list.finished ?? []).filter((id) => shown.has(id))
  const chosen = selected?.filter((id) => shown.has(id)) ?? []

  const ask = (ids: string[], onlyWatched: boolean) =>
    setAsking({ ids: ids.slice(0, MAX_BATCH), left: Math.max(0, ids.length - MAX_BATCH), watched: onlyWatched })

  const restoring = undo.variables && (askProgress ? removedCount(undo.variables) : toPutBack(undo.variables))
  const total = progress?.total ?? (running === 'removing' ? remove.variables?.length : restoring) ?? 0
  const failed = (error: unknown, batch?: B) => setOutcome({ kind: 'error', error, undo: batch, lost: lostHow(error) })

  return {
    // For the screen, which draws the list:
    /** The viewer is choosing: a SelectRow per video. */
    selecting: selected !== null,
    /** The ids chosen so far. */
    chosen,
    /** The ids watched to the end, the most recently watched first. */
    watched,
    /** A batch is on its way: nothing can be chosen. `done`: null when the source can't say. */
    running: running && { action: running, done: askProgress ? (progress?.done ?? 0) : null, total },
    /** Choose this video, or not after all. */
    toggle: (id: string) => setSelected((s) => s && (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])),

    // For RemoveSeveralButtons and RemoveSeveralPanel only (these can change):
    asking,
    // Followed until it was over: from then on it's the list as it is now.
    outcome: over && outcome?.kind === 'error' ? { ...outcome, lost: 'reread' as const } : outcome,
    start: () => setSelected([]),
    cancel: () => setSelected(null),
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
