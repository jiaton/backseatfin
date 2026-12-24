import type { ReactNode } from 'react'

import { AppPage } from '@/components/app-page'

import { TubeHeader } from './tube-header'

/** Every YouTube screen but home: the top bar, then the content. */
export function TubePage({ children, query, compact = false, autoFocus }: {
  children: ReactNode
  query?: string
  /** A small search button instead of the search box (see TubeHeader). */
  compact?: boolean
  autoFocus?: boolean
}) {
  return <AppPage bar={<TubeHeader query={query} compact={compact} autoFocus={autoFocus} />}>{children}</AppPage>
}
