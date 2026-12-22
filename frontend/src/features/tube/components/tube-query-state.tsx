import type { UseQueryResult } from '@tanstack/react-query'
import { RotateCw } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { QueryState } from '@/components/ui/query-state'
import { isYoutubeBlocked } from '@/lib/api/client'

import { useTubeT } from '../lib/strings'

/** QueryState for what comes from YouTube: its bot check is worded, with a Retry button. */
export function TubeQueryState<T>({ query, children }: { query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  const { t } = useTubeT()
  if (query.isError && isYoutubeBlocked(query.error)) {
    return (
      <div role="alert" className="flex flex-col items-start gap-4 p-4 text-lg">
        <p>{t('youtubeBlocked')}</p>
        <Button size="car" variant="brand" onClick={() => void query.refetch()}>
          <RotateCw aria-hidden />
          {t('retry')}
        </Button>
      </div>
    )
  }
  return <QueryState query={query}>{children}</QueryState>
}
