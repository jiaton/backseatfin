import type { ReactNode } from 'react'

import { TubeHeader } from './tube-header'

/** Every YouTube screen: the top bar, then the content at the car screen's width. */
export function TubePage({ children, query, showBack = true, compact = false, nav, autoFocus }: {
  children: ReactNode
  query?: string
  showBack?: boolean
  /** A small search button instead of the search box (see TubeHeader). */
  compact?: boolean
  nav?: ReactNode
  autoFocus?: boolean
}) {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[1800px] flex-col gap-4 px-4 pb-10 sm:px-6">
      <TubeHeader query={query} showBack={showBack} compact={compact} nav={nav} autoFocus={autoFocus} />
      {children}
    </div>
  )
}
