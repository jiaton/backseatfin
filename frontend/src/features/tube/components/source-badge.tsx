import { otherSource } from '@/extensions/inbox'

import { useTubeT } from '../lib/strings'
import type { InboxItem } from '../types'

/** Where a sent video is from and which part of it, when it isn't simply YouTube's. */
export function SourceBadge({ video }: { video: InboxItem['video'] }) {
  const { t, lang } = useTubeT()
  const says = [otherSource(video, lang), video.part != null && t('part', { n: video.part })].filter(Boolean)
  if (!says.length) return null
  return (
    <span className="w-fit max-w-full truncate rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">{says.join(' · ')}</span>
  )
}
