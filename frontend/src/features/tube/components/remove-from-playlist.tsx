import { useQueryClient } from '@tanstack/react-query'

import { RemoveOne } from '@/components/removal'
import { errorReason } from '@/lib/api/client'

import { tubeKeys } from '../api/keys'
import { usePlaylist } from '../api/use-browse'
import { useFollowing } from '../api/use-library'
import { usePlaylistRemoval } from '../api/use-playlist-edits'
import { playlistTitle } from '../lib/format'
import { googleReasons } from '../lib/google-errors'
import { useTubeT } from '../lib/strings'

/** The playlist's name: from what the profile follows (no YouTube request), else its page. */
function usePlaylistTitle(playlistId: string): string {
  const { t } = useTubeT()
  const following = useFollowing()
  const followed = following.data?.playlists.find((p) => p.id === playlistId)
  const page = usePlaylist(playlistId, following.isSuccess && !followed)
  const playlist = followed ?? page.data?.playlist
  return playlist ? playlistTitle(t, playlist) : t('thePlaylist')
}

/** On a video's page opened from one of the profile's own playlists: "Remove from
 * <playlist>" (it's gone on YouTube too), with Undo. */
export function RemoveFromPlaylist({ videoId, videoTitle, playlistId }: { videoId: string; videoTitle: string; playlistId: string }) {
  const { t } = useTubeT()
  const qc = useQueryClient()
  const playlist = usePlaylistTitle(playlistId)
  const { remove, undo } = usePlaylistRemoval()
  return (
    <RemoveOne
      playlist={playlist}
      note={t('removeConfirmBody', { title: videoTitle })}
      reasons={googleReasons(t)}
      remove={() => remove(playlistId, videoId)}
      undo={undo}
      reread={() => {
        for (const queryKey of [tubeKeys.video(videoId), tubeKeys.playlist(playlistId), tubeKeys.home]) void qc.invalidateQueries({ queryKey })
      }}
      playlistOf={(removal) => removal.playlist_title}
      onError={(e) => {
        // Not the account's after all: the page reads again (and the button goes).
        if (errorReason(e) === 'not_owned') void qc.invalidateQueries({ queryKey: tubeKeys.video(videoId) })
      }}
    />
  )
}
