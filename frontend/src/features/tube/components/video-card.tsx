import { X } from 'lucide-react'
import type { ReactNode } from 'react'

import { Link } from '@/components/ui/link'
import { cn } from '@/lib/utils'

import { useSeedCard } from '../api/use-browse'
import { videoPath } from '../lib/format'
import { useTubeT } from '../lib/strings'
import type { VideoCard as Video } from '../types'
import { Thumbnail } from './thumbnail'
import { VideoMeta } from './video-meta'

/** A video in a grid or a shelf: picture, two lines of title, then channel and stats.
 * With `onHide`, an × on the picture (next to the link, not inside it). */
export function VideoCard({ video, showChannel = true, list, href, badge, onHide, className }: {
  video: Video
  showChannel?: boolean
  list?: string
  /** Where it leads, when that isn't YouTube's video page. */
  href?: string
  badge?: ReactNode
  onHide?: () => void
  className?: string
}) {
  const { t } = useTubeT()
  const seed = useSeedCard()
  return (
    <div className={cn('relative min-w-0', className)}>
      <Link href={href ?? videoPath(video.id, list)} onClick={href ? undefined : () => seed(video)} className="group flex min-w-0 flex-col gap-2 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <Thumbnail video={video} />
        {badge}
        <h3 className="line-clamp-2 text-base leading-snug font-medium group-active:text-muted-foreground">{video.title}</h3>
        <VideoMeta video={video} showChannel={showChannel} />
      </Link>
      {onHide && (
        <button
          type="button"
          aria-label={t('hideContinue', { title: video.title })}
          onClick={onHide}
          className="group/x absolute top-0 right-0 grid size-14 place-items-center rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="grid size-9 place-items-center rounded-full bg-scrim text-foreground group-active/x:scale-90">
            <X aria-hidden className="size-5" />
          </span>
        </button>
      )}
    </div>
  )
}
