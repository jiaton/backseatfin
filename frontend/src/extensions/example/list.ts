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
const LIST: VideoList<ExampleVideo> = {
  videos: Array.from({ length: 6 }, (_, i) => ({ id: `ex${i + 1}`, title: `Example ${i + 1}` })),
  finished: ['ex4', 'ex2'],
}

/** What a real source would ask its server for (`unwrap(api…)` or its own client). */
const answer = <T>(value: T) => new Promise<T>((resolve) => setTimeout(resolve, 300, value))

export function useExampleList() {
  return useQuery({ queryKey: KEY, queryFn: () => answer(LIST), staleTime: Infinity, gcTime: Infinity })
}

/** Removing several in one call: no `progress`, the page says "Removing 3…". */
export function useExampleBatch(list: VideoList<ExampleVideo>): RemoveSeveralSource<ExampleVideo, Batch> {
  const qc = useQueryClient()
  return {
    list,
    change: (update) => void qc.setQueryData<VideoList<ExampleVideo>>(KEY, (now) => now && update(now)),
    remove: (ids) => {
      if (ids.every((id) => id === LOCKED)) return answer(null).then(refuse) // nothing removed: an error
      const results = ids.map((id): BatchResult => (id === LOCKED ? { video_id: id, status: 'failed', reason: 'locked' } : { video_id: id, status: 'removed' }))
      return answer({ results })
    },
    undo: ({ results }) => answer({ results: results.filter((r) => r.status === 'removed').map((r): BatchResult => ({ ...r, status: 'restored' })) }),
    reread: () => void qc.invalidateQueries({ queryKey: KEY }),
  }
}

/** A refusal with a reason, as the server half's API answers it. */
function refuse(): never {
  throw new ApiError(409, 'locked', 'locked')
}

/** Removing one: what `remove` answers is what `undo` needs. */
export function useExampleRemoval(id: string) {
  const qc = useQueryClient()
  const set = (list: VideoList<ExampleVideo>) => void qc.setQueryData(KEY, list)
  return {
    remove: async () => {
      if (id === LOCKED) return answer(null).then(refuse)
      const before = qc.getQueryData<VideoList<ExampleVideo>>(KEY) ?? LIST
      await answer(null)
      set({ videos: before.videos.filter((v) => v.id !== id), finished: before.finished?.filter((x) => x !== id) })
      return before
    },
    undo: async (before: VideoList<ExampleVideo>) => {
      await answer(null)
      set(before)
    },
  }
}

export const titleOf = (id: string) => LIST.videos.find((v) => v.id === id)?.title
