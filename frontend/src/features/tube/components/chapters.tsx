import { cn } from '@/lib/utils'

import { formatDuration, playerHref, videoPath } from '../lib/format'
import type { Chapter } from '../types'

/** The chapters as a list of big buttons, each playing the video from there. The one
 * holding the resume point is marked. */
export function Chapters({ videoId, chapters, position, list }: {
  videoId: string
  chapters: Chapter[]
  /** Where the viewer stopped, if anywhere. */
  position?: number | null
  list?: string
}) {
  if (!chapters.length) return null
  const current = position ? chapters.findLastIndex((c) => c.start_seconds <= position) : -1
  return (
    <ol className="grid gap-2 sm:grid-cols-2 sm:gap-x-3">
      {chapters.map((c, i) => (
        <li key={c.start_seconds}>
          <a
            href={playerHref(videoId, c.start_seconds, videoPath(videoId, list), list)}
            aria-current={i === current || undefined}
            className={cn(
              'flex min-h-14 items-center gap-4 rounded-xl px-4 text-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-accent',
              i === current ? 'bg-brand/20' : 'bg-card',
            )}
          >
            <span className="w-16 shrink-0 text-base text-muted-foreground tabular-nums">{formatDuration(c.start_seconds)}</span>
            <span className="min-w-0 truncate">{c.title}</span>
          </a>
        </li>
      ))}
    </ol>
  )
}
