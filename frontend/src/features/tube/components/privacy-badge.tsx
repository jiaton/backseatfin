import { Globe, Link2, Lock } from 'lucide-react'

import { cn } from '@/lib/utils'

import { useTubeT } from '../lib/strings'
import type { PlaylistPrivacy } from '../types'

const ICON = { private: Lock, unlisted: Link2, public: Globe }
const LABEL = { private: 'privacyPrivate', unlisted: 'privacyUnlisted', public: 'privacyPublic' } as const

/** Who can see a playlist on YouTube. Private stands out (a filled pill). */
export function PrivacyBadge({ privacy }: { privacy: PlaylistPrivacy }) {
  const { t } = useTubeT()
  const Icon = ICON[privacy]
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 text-sm whitespace-nowrap',
        privacy === 'private' ? 'rounded-full bg-foreground/15 px-2.5 py-0.5 font-medium text-foreground' : 'text-muted-foreground',
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {t(LABEL[privacy])}
    </span>
  )
}
