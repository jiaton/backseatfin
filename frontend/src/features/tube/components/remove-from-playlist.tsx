import { useQueryClient } from '@tanstack/react-query'
import { ListMinus } from 'lucide-react'
import { useCallback, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { Sheet } from '@/components/ui/sheet'
import { errorReason } from '@/lib/api/client'

import { usePlaylist } from '../api/use-browse'
import { tubeKeys } from '../api/keys'
import { useFollowing } from '../api/use-library'
import { useRemoveFromPlaylist, useUndoRemoval } from '../api/use-playlist-edits'
import { playlistTitle } from '../lib/format'
import { GOOGLE_SETTINGS, needsGoogleSettings, playlistErrorText } from '../lib/google-errors'
import { useTubeT } from '../lib/strings'
import type { Removal } from '../types'
import { UndoToast } from './undo-toast'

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
 * <playlist>" (asks once: it's gone on YouTube too), then Undo for a few seconds. */
export function RemoveFromPlaylist({ videoId, videoTitle, playlistId }: { videoId: string; videoTitle: string; playlistId: string }) {
  const { t } = useTubeT()
  const qc = useQueryClient()
  const name = usePlaylistTitle(playlistId)
  const [confirming, setConfirming] = useState(false)
  const [removal, setRemoval] = useState<Removal | null>(null)
  const [toast, setToast] = useState(false)
  const remove = useRemoveFromPlaylist()
  const undo = useUndoRemoval()
  const error = remove.error ?? undo.error
  const hideToast = useCallback(() => setToast(false), [])

  const confirm = () =>
    remove.mutate(
      { playlistId, videoId },
      {
        onSuccess: (r) => {
          setRemoval(r)
          setToast(true)
          undo.reset()
        },
        onError: (e) => {
          // Not the account's after all: the page reads again (and the button goes).
          if (errorReason(e) === 'not_owned') void qc.invalidateQueries({ queryKey: tubeKeys.video(videoId) })
        },
        onSettled: () => setConfirming(false),
      },
    )
  const putBack = () =>
    removal &&
    undo.mutate(removal.id, {
      onSuccess: () => {
        setRemoval(null)
        setToast(false)
      },
    })

  return (
    <>
      {!removal && (
        <Button size="car" variant="secondary" disabled={remove.isPending} onClick={() => setConfirming(true)}>
          <ListMinus aria-hidden />
          {t('removeFrom', { playlist: name })}
        </Button>
      )}
      {error && (
        <p role="alert" className="flex basis-full flex-wrap items-center gap-x-3 text-base text-destructive">
          {playlistErrorText(t, error)}
          {needsGoogleSettings(error) && (
            <Button asChild size="car" variant="ghost">
              <Link href={GOOGLE_SETTINGS}>{t('openSettings')}</Link>
            </Button>
          )}
        </p>
      )}
      {confirming && (
        <Sheet title={t('removeConfirmTitle', { playlist: name })} onClose={() => setConfirming(false)}>
          <p className="text-base text-muted-foreground">{t('removeConfirmBody', { title: videoTitle })}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button size="car" variant="secondary" onClick={() => setConfirming(false)}>
              {t('cancel')}
            </Button>
            <Button size="car" variant="destructive" disabled={remove.isPending} onClick={confirm}>
              <ListMinus aria-hidden />
              {t('removeAction')}
            </Button>
          </div>
        </Sheet>
      )}
      {removal && toast && (
        <UndoToast text={t('removedFrom', { playlist: removal.playlist_title ?? name })} busy={undo.isPending} onUndo={putBack} onDone={hideToast} />
      )}
    </>
  )
}
