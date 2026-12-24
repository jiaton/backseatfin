import { Check, ChevronDown, ListVideo, Plus } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'

import { useFollowPlaylist } from '../api/use-library'
import { playlistPath, playlistTitle } from '../lib/format'
import { usePlaylistErrorText } from '../lib/google-errors'
import { useTubeT } from '../lib/strings'
import type { OwnPlaylist } from '../types'
import { FollowError } from './follow-error'
import { PrivacyBadge } from './privacy-badge'
import { RemoveAfterPlay } from './remove-after-play'

const SHOWN = 5

/** The Google account's own playlists, private ones too: follow one with a tap. They come
 * followed first, and stay where they are while this is on screen: a row that moved on
 * (un)following would put another one's button under the finger. */
export function OwnPlaylists({ playlists }: { playlists: OwnPlaylist[] }) {
  const { t } = useTubeT()
  const [all, setAll] = useState(false)
  const [first] = useState(() => playlists.map((p) => p.playlist_id))
  const place = (p: OwnPlaylist) => (first.includes(p.playlist_id) ? first.indexOf(p.playlist_id) : first.length)
  const ordered = [...playlists].sort((a, b) => place(a) - place(b))
  if (!playlists.length) return <p className="text-muted-foreground">{t('ownNone')}</p>
  return (
    <>
      <ul className="flex flex-col gap-1">
        {(all ? ordered : ordered.slice(0, SHOWN)).map((p) => <OwnPlaylistRow key={p.playlist_id} playlist={p} />)}
      </ul>
      {!all && ordered.length > SHOWN && (
        <Button size="car" variant="ghost" className="text-base text-muted-foreground" onClick={() => setAll(true)}>
          {t('showAll', { n: ordered.length })}
          <ChevronDown aria-hidden />
        </Button>
      )}
    </>
  )
}

function OwnPlaylistRow({ playlist: p }: { playlist: OwnPlaylist }) {
  const { t } = useTubeT()
  const errorText = usePlaylistErrorText()
  const follow = useFollowPlaylist(p.playlist_id)
  const title = playlistTitle(t, p)
  const details = (
    <>
      <span className="grid size-12 shrink-0 place-items-center rounded-full bg-muted max-sm:hidden">
        <ListVideo aria-hidden className="size-6" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-base">{title}</span>
        <span className="flex items-center gap-2 text-sm whitespace-nowrap text-muted-foreground">
          <PrivacyBadge privacy={p.privacy} />
          {p.item_count != null && (p.item_count ? t('videoCount', { n: p.item_count }) : t('noVideos'))}
        </span>
      </span>
    </>
  )
  const box = 'flex min-h-16 min-w-0 flex-1 items-center gap-3'
  return (
    <li>
      <div className="flex items-center gap-3">
        {/* A private one has no page here until it's followed. */}
        {p.following ? (
          <Link href={playlistPath(p.playlist_id)} className={`${box} rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50`}>
            {details}
          </Link>
        ) : (
          <div className={box}>{details}</div>
        )}
        <Button
          size="car"
          variant={p.following ? 'secondary' : 'brand'}
          aria-pressed={p.following}
          disabled={follow.isPending}
          onClick={() => follow.mutate(!p.following)}
        >
          {p.following ? <Check aria-hidden className="max-sm:hidden" /> : <Plus aria-hidden className="max-sm:hidden" />}
          {p.following ? t('unfollow') : t('follow')}
        </Button>
      </div>
      {follow.error && <FollowError error={follow.error}>{errorText(follow.error)}</FollowError>}
      {p.following && <RemoveAfterPlay playlistId={p.playlist_id} enabled={p.remove_after_play} />}
    </li>
  )
}
