import { RemoveAfterPlaySwitch } from '@/components/removal'

import { useSetRemoveAfterPlay } from '../api/use-playlist-edits'
import { googleReasons } from '../lib/google-errors'
import { useTubeT } from '../lib/strings'

/** The "Remove videos after watching" switch of one of the profile's own playlists. */
export function RemoveAfterPlay({ playlistId, enabled }: { playlistId: string; enabled: boolean }) {
  const { t } = useTubeT()
  const reasons = googleReasons(t)
  const text = t('switchNeedsGoogle')
  return (
    <RemoveAfterPlaySwitch
      className="sm:ml-15"
      enabled={enabled}
      hint={t('removeAfterPlayHint')}
      // It's in Settings, right under the Google card.
      reasons={{ ...reasons, reconnect: { ...reasons.reconnect, text }, not_connected: { ...reasons.not_connected, text } }}
      set={useSetRemoveAfterPlay(playlistId)}
    />
  )
}
