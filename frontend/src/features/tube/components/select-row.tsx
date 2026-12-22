import { Check } from 'lucide-react'

import { cn } from '@/lib/utils'

import { useTubeT } from '../lib/strings'
import type { VideoCard } from '../types'
import { Thumbnail } from './thumbnail'
import { VideoMeta } from './video-meta'

/** A playlist's video while choosing some: a big check circle, and a tap anywhere on it
 * toggles. Lower than VideoRow, so more of them fit. */
export function SelectRow({ video, checked, watched, disabled, onToggle }: {
  video: VideoCard
  checked: boolean
  watched: boolean
  disabled: boolean
  onToggle: () => void
}) {
  const { t } = useTubeT()
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={video.title}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'grid grid-cols-[3.5rem_10rem_1fr] items-center gap-4 rounded-2xl p-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
        checked && 'bg-muted',
      )}
    >
      <span
        className={cn(
          'grid size-12 place-items-center justify-self-center rounded-full border-2',
          checked ? 'border-brand bg-brand text-brand-foreground' : 'border-muted-foreground',
        )}
      >
        {checked && <Check aria-hidden className="size-7" strokeWidth={3} />}
      </span>
      <Thumbnail video={video} />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="line-clamp-2 text-lg leading-snug font-medium">{video.title}</span>
        <span className="flex min-w-0 items-center gap-2">
          {watched && <span className="shrink-0 rounded-md border border-muted-foreground/60 px-2 py-0.5 text-sm">{t('watched')}</span>}
          <VideoMeta video={video} />
        </span>
      </span>
    </button>
  )
}
