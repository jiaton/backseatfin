import type { ReactNode } from 'react'

import { errorReason, isYoutubeBlocked } from '@/lib/api/client'

import { isGoogleBusy, needsGoogleSettings } from '../lib/google-errors'
import { useTubeT } from '../lib/strings'
import { GoogleLine } from './google-line'

/** Why the own playlists can't be listed, or a playlist can't be followed: Google's
 * reason or YouTube's bot check when it's one of those, else `children`. */
export function FollowError({ error, children }: { error: unknown; children: ReactNode }) {
  const { t } = useTubeT()
  return (
    <div role="alert" className="text-sm text-destructive">
      {needsGoogleSettings(error) ? (
        <GoogleLine>{t(errorReason(error) === 'reconnect' ? 'ownReconnect' : 'rmNotConnected')}</GoogleLine>
      ) : isGoogleBusy(error) ? (
        t('googleBusy')
      ) : isYoutubeBlocked(error) ? (
        t('youtubeBlocked')
      ) : (
        children
      )}
    </div>
  )
}
