import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { Batch, BatchResult, RemoveSeveralSource, VideoList } from '@/components/removal'
import { ApiError } from '@/lib/api/client'

export interface ExampleVideo {
  id: string
  title: string
}

const KEY = ['example', 'list']
/** Made up. The third can't be removed. */
export const LOCKED = 'ex3'
/** Comes back only at the second Undo. */
const SLOW = 'ex5'
const LIST: VideoList<ExampleVideo> = {
  videos: Array.from({ length: 6 }, (_, i) => ({ id: `ex${i + 1}`, title: `Example ${i + 1}` })),
  finished: ['ex4', 'ex2'],
}

/** What a real source would ask its server for (`unwrap(api…)` or its own client). */
const answer = <T>(value: T) => new Promise<T>((resolve) => setTimeout(resolve, 300, value))

export function useExampleList() {
  return useQuery({ queryKey: KEY, queryFn: () => answer(LIST), staleTime: Infinity, gcTime: Infinity })
}

interface ExampleBatch extends Batch {
  /** What Undo knows the batch by: in `remove`'s answer, and in `undo`'s for another try. */
  batch_id: number
}
/** What a server would note: the videos each batch took out, and how often Undo was asked. */
const batches: { removed: string[]; undos: number }[] = []

/** Removing several in one call: no `progress`, the page says "Removing 3…". */
export function useExampleBatch(list: VideoList<ExampleVideo>): RemoveSeveralSource<ExampleVideo, ExampleBatch> {
  const qc = useQueryClient()
  return {
    list,
    change: (update) => void qc.setQueryData<VideoList<ExampleVideo>>(KEY, (now) => now && update(now)),
    remove: (ids) => {
      if (ids.every((id) => id === LOCKED)) return answer(null).then(() => refuse('locked')) // nothing removed: an error
      const there = new Set(qc.getQueryData<VideoList<ExampleVideo>>(KEY)?.videos.map((v) => v.id))
      const results = ids.map((id): BatchResult => {
        if (!there.has(id)) return { video_id: id, status: 'already_gone' } // asked twice, or gone elsewhere
        return id === LOCKED ? { video_id: id, status: 'failed', reason: 'locked' } : { video_id: id, status: 'removed' }
      })
      const batch_id = batches.push({ removed: results.filter((r) => r.status === 'removed').map((r) => r.video_id), undos: 0 }) - 1
      return answer({ batch_id, results })
    },
    // By the batch's id, not by the results it's given: those are the last Undo's at a second try.
    undo: ({ batch_id }) => {
      const { removed, undos } = batches[batch_id]
      batches[batch_id].undos += 1
      const results = removed.map((id): BatchResult => (id === SLOW && !undos ? { video_id: id, status: 'failed', reason: 'busy' } : { video_id: id, status: 'restored' }))
      if (results.every((r) => r.status === 'failed')) return answer(null).then(() => refuse('busy')) // nothing came back
      return answer({ batch_id, results })
    },
    reread: () => void qc.invalidateQueries({ queryKey: KEY }),
  }
}

/** A refusal with a reason, as the server half's API answers it. */
function refuse(reason: 'locked' | 'busy'): never {
  throw new ApiError(reason === 'busy' ? 503 : 409, reason, reason)
}

/** What a server would note: the list as each video removed by hand was in it. */
const takenFrom = new Map<string, VideoList<ExampleVideo>>()

/** Removing one: what `remove` answers is what `undo` needs. */
export function useExampleRemoval(id: string) {
  const qc = useQueryClient()
  const set = (list: VideoList<ExampleVideo>) => void qc.setQueryData(KEY, list)
  return {
    remove: async () => {
      if (id === LOCKED) return answer(null).then(() => refuse('locked'))
      const now = qc.getQueryData<VideoList<ExampleVideo>>(KEY) ?? LIST
      // Gone already (the first answer was lost): Undo still needs the place it had.
      const before = now.videos.some((v) => v.id === id) ? now : (takenFrom.get(id) ?? now)
      takenFrom.set(id, before)
      await answer(null)
      set({ videos: before.videos.filter((v) => v.id !== id), finished: before.finished?.filter((x) => x !== id) })
      return before
    },
    undo: async (before: VideoList<ExampleVideo>) => {
      await answer(null)
      set(before)
    },
    reread: () => void qc.invalidateQueries({ queryKey: KEY }),
  }
}

export const titleOf = (id: string) => LIST.videos.find((v) => v.id === id)?.title
