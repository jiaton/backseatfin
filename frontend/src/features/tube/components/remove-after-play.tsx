import { useRemoveAfterPlay } from '../api/use-playlist-edits'
import { needsGoogleSettings, playlistErrorText } from '../lib/google-errors'
import { useTubeT } from '../lib/strings'
import { SwitchRow } from './switch-row'

/** The "Remove videos after watching" switch of one of the profile's own playlists. */
export function RemoveAfterPlay({ playlistId, enabled }: { playlistId: string; enabled: boolean }) {
  const { t } = useTubeT()
  const toggle = useRemoveAfterPlay(playlistId)
  // While the answer is on its way the switch shows what was asked.
  const on = toggle.isPending ? Boolean(toggle.variables) : enabled
  return (
    <div className="flex flex-col gap-1 sm:ml-15">
      <SwitchRow
        label={t('removeAfterPlay')}
        hint={on ? t('removeAfterPlayHint') : undefined}
        on={on}
        disabled={toggle.isPending}
        onChange={(next) => toggle.mutate(next)}
      />
      {toggle.error && (
        <p role="alert" className="text-sm text-destructive">
          {needsGoogleSettings(toggle.error) ? t('switchNeedsGoogle') : playlistErrorText(t, toggle.error)}
        </p>
      )}
    </div>
  )
}
