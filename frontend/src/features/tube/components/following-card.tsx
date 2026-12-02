import { ListVideo, Lock, Plus } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Link } from '@/components/ui/link'
import { QueryState } from '@/components/ui/query-state'

import { NotFollowableLinkError, useFollow, useFollowing, useFollowLink, useFollowPlaylist } from '../api/use-library'
import { useRemoveAfterPlay } from '../api/use-playlist-edits'
import { channelPath, playlistPath } from '../lib/format'
import { needsGoogleSettings, playlistErrorText } from '../lib/google-errors'
import { useTubeT } from '../lib/strings'
import type { ChannelCard, FollowedPlaylist, GoogleStatus } from '../types'
import { Avatar } from './avatar'
import { SwitchRow } from './switch-row'

/** Settings: every followed channel and playlist, each with Unfollow. With Google set
 * up on the server (`google`, Settings passes it): under each playlist the profile's
 * account owns, the "Remove videos after watching" switch; others' say they can't be
 * changed; not connected, one line says what connecting would offer. */
export function FollowingCard({ google }: { google?: GoogleStatus }) {
  const { t } = useTubeT()
  const following = useFollowing()
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('followingTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <AddByLinkForm />
        <QueryState query={following}>
          {({ channels, playlists }) =>
            channels.length + playlists.length === 0 ? (
              <p className="text-muted-foreground">{t('followingEmpty')}</p>
            ) : (
              <>
                {google?.available && !google.connected && playlists.length > 0 && (
                  <p className="text-sm text-muted-foreground">{t('connectGoogleHint')}</p>
                )}
                <ul className="flex flex-col gap-1">
                  {channels.map((c) => <ChannelRow key={c.id} channel={c} />)}
                  {playlists.map((p) => (
                    <PlaylistRow key={p.id} playlist={p} google={Boolean(google?.available && google.connected)} />
                  ))}
                </ul>
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  )
}

function ChannelRow({ channel }: { channel: ChannelCard }) {
  const { t } = useTubeT()
  const follow = useFollow(channel.id)
  return (
    <li className="flex items-center gap-3">
      <Link href={channelPath(channel.id)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <Avatar url={channel.avatar_url} name={channel.name} />
        <span className="truncate text-base">{channel.name}</span>
      </Link>
      <Button variant="secondary" size="car" disabled={follow.isPending} onClick={() => follow.mutate(false)}>
        {t('unfollowAction')}
      </Button>
    </li>
  )
}

function PlaylistRow({ playlist, google }: { playlist: FollowedPlaylist; google: boolean }) {
  const { t } = useTubeT()
  const follow = useFollowPlaylist(playlist.id)
  return (
    <li className="flex flex-col gap-1 py-1">
      <div className="flex items-center gap-3">
        <Link href={playlistPath(playlist.id)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <span className="grid size-12 shrink-0 place-items-center rounded-full bg-muted">
            <ListVideo aria-hidden className="size-6" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-base">{playlist.title}</span>
            {playlist.channel_name && <span className="block truncate text-sm text-muted-foreground">{playlist.channel_name}</span>}
          </span>
        </Link>
        <Button variant="secondary" size="car" disabled={follow.isPending} onClick={() => follow.mutate(false)}>
          {t('unfollowAction')}
        </Button>
      </div>
      {google && <RemoveAfterPlay playlist={playlist} />}
    </li>
  )
}

/** Under a followed playlist (Google connected): the switch when it's the account's
 * own, else why there's none. */
function RemoveAfterPlay({ playlist }: { playlist: FollowedPlaylist }) {
  const { t } = useTubeT()
  const toggle = useRemoveAfterPlay(playlist.id)
  if (!playlist.owned) {
    return (
      <p className="ml-15 flex min-h-10 items-center gap-2 text-sm text-muted-foreground">
        <Lock aria-hidden className="size-4 shrink-0" /> {t('notYourPlaylist')}
      </p>
    )
  }
  // While the answer is on its way the switch shows what was asked.
  const on = toggle.isPending ? Boolean(toggle.variables) : playlist.remove_after_play
  return (
    <div className="ml-15 flex flex-col gap-1">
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

/** Paste a playlist link (the phone → car path) or a channel link, and follow it. */
function AddByLinkForm() {
  const { t } = useTubeT()
  const [url, setUrl] = useState('')
  const add = useFollowLink()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (url.trim()) add.mutate(url.trim(), { onSuccess: () => setUrl('') })
  }
  const error = add.error
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <label htmlFor="follow-link" className="text-sm font-medium">
        {t('addByLink')}
      </label>
      <div className="flex gap-2">
        <input
          id="follow-link"
          type="url"
          inputMode="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={t('addByLinkPlaceholder')}
          className="h-14 min-w-0 flex-1 rounded-xl border border-input bg-transparent px-4 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <Button type="submit" size="car" variant="brand" disabled={add.isPending || !url.trim()}>
          <Plus aria-hidden />
          {t('addAction')}
        </Button>
      </div>
      {add.isSuccess && (
        <p role="status" className="text-sm text-muted-foreground">
          {add.data.kind === 'playlist' ? t('addedPlaylist', { title: add.data.title }) : t('addedChannel', { title: add.data.title })}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error instanceof NotFollowableLinkError ? t('notFollowLink') : `${t('privatePlaylist')} (${error.message})`}
        </p>
      )}
    </form>
  )
}
