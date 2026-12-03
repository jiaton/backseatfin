import { ChevronRight, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { GMark } from '@/components/google-mark'
import { Link } from '@/components/ui/link'

import { GOOGLE_SETTINGS } from '../lib/google-errors'
import { type TubeKey, useTubeT } from '../lib/strings'
import type { NeedsGoogle } from '../types'

const NEEDS: Record<NeedsGoogle, TubeKey> = {
  connect: 'needsConnect',
  reconnect: 'needsReconnect',
  not_in_account: 'needsOtherAccount',
}

/** Something only Settings' Google card can fix, as a line that leads there. */
export function GoogleLine({ children }: { children: ReactNode }) {
  return (
    <Link
      href={GOOGLE_SETTINGS}
      className="flex min-h-12 items-center gap-2 rounded-xl text-base text-status-warning outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <TriangleAlert aria-hidden className="size-5 shrink-0" />
      <span className="min-w-0">{children}</span>
      <ChevronRight aria-hidden className="size-5 shrink-0" />
    </Link>
  )
}

/** Why a followed private playlist doesn't update. */
export function NeedsGoogleLine({ needs }: { needs: NeedsGoogle }) {
  const { t } = useTubeT()
  return <GoogleLine>{t(NEEDS[needs])}</GoogleLine>
}

/** Google isn't connected: what connecting offers. */
export function ConnectGoogleLink() {
  const { t } = useTubeT()
  return (
    <Link
      href={GOOGLE_SETTINGS}
      className="flex min-h-14 items-center gap-3 rounded-xl bg-muted px-4 text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <GMark className="text-xl" />
      <span className="min-w-0 flex-1 py-2">{t('connectGoogleHint')}</span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
    </Link>
  )
}
