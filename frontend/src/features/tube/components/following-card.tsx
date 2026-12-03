import { ListVideo, Lock, Plus } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Link } from '@/components/ui/link'
import { QueryState } from '@/components/ui/query-state'

import { NotFollowableLinkError, useFollow, useFollowing, useFollowLink, useFollowPlaylist, useOwnPlaylists } from '../api/use-library'
import { channelPath, playlistPath, playlistTitle } from '../lib/format'
import { useTubeT } from '../lib/strings'
import type { ChannelCard, FollowedPlaylist, GoogleStatus } from '../types'
import { Avatar } from './avatar'
import { FollowError } from './follow-error'
import { ConnectGoogleLink, GoogleLine, NeedsGoogleLine } from './google-line'
import { OwnPlaylists } from './own-playlists'
import { RemoveAfterPlay } from './remove-after-play'

/** Settings: what the profile follows. With Google connected (`google`, Settings passes
 * it), first the account's own playlists, followed or not, each listed only there. Then a
 * field for a link, and everything else followed, each with Unfollow. Not connected: one
 * line on what connecting offers. */
export function FollowingCard({ google }: { google?: GoogleStatus }) {
  const { t } = useTubeT()
  const following = useFollowing()
  const connected = Boolean(google?.available && google.connected)
  const readable = connected && !google?.needs_reconnect
  const query = useOwnPlaylists(readable)
  const own = readable ? query.data : undefined
  // Until the own ones are in, theirs aren't listed below: they'd jump up.
  const listedAbove = (p: FollowedPlaylist) => (own ? own.some((o) => o.playlist_id === p.id) : readable && query.isPending && p.owned)
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('followingTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {google?.available && !connected && <ConnectGoogleLink />}
        {connected && (
          <section aria-labelledby="own-playlists" className="flex flex-col gap-2 border-b border-border pb-4">
            <h3 id="own-playlists" className="text-sm font-medium">
              {t('ownPlaylists')}
            </h3>
            {!readable ? (
              <GoogleLine>{t('ownReconnect')}</GoogleLine>
            ) : own ? (
              <OwnPlaylists playlists={own} />
            ) : query.error ? (
              <FollowError error={query.error}>{t('ownFailed', { message: query.error.message })}</FollowError>
            ) : (
              <QueryState query={query}>{() => null}</QueryState>
            )}
          </section>
        )}
        <AddByLinkForm google={Boolean(google?.available)} />
        <QueryState query={following}>
          {({ channels, playlists }) =>
            channels.length + playlists.length === 0 ? (
              <p className="text-muted-foreground">{t('followingEmpty')}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {channels.map((c) => <ChannelRow key={c.id} channel={c} />)}
                {playlists.filter((p) => !listedAbove(p)).map((p) => <PlaylistRow key={p.id} playlist={p} google={readable} ownKnown={Boolean(own)} />)}
              </ul>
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

/** `google`: connected, so an own playlist has its switch. `ownKnown`: the own ones are
 * loaded; only then is a playlist that isn't `owned` surely someone else's. */
function PlaylistRow({ playlist, google, ownKnown }: { playlist: FollowedPlaylist; google: boolean; ownKnown: boolean }) {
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
            <span className="block truncate text-base">{playlistTitle(t, playlist)}</span>
            {playlist.channel_name && <span className="block truncate text-sm text-muted-foreground">{playlist.channel_name}</span>}
          </span>
        </Link>
        <Button variant="secondary" size="car" disabled={follow.isPending} onClick={() => follow.mutate(false)}>
          {t('unfollowAction')}
        </Button>
      </div>
      {playlist.needs_google ? (
        <div className="sm:ml-15">
          <NeedsGoogleLine needs={playlist.needs_google} />
        </div>
      ) : google && playlist.owned ? (
        <RemoveAfterPlay playlistId={playlist.id} enabled={playlist.remove_after_play} />
      ) : (
        ownKnown && (
          <p className="ml-15 flex min-h-10 items-center gap-2 text-sm text-muted-foreground">
            <Lock aria-hidden className="size-4 shrink-0" /> {t('notYourPlaylist')}
          </p>
        )
      )}
    </li>
  )
}

/** Paste a playlist link (the phone → car path) or a channel link, and follow it. */
function AddByLinkForm({ google }: { google: boolean }) {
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
          {add.data.kind === 'playlist' ? t('addedPlaylist', { title: playlistTitle(t, add.data) }) : t('addedChannel', { title: add.data.title })}
        </p>
      )}
      {error && (
        <FollowError error={error}>
          {error instanceof NotFollowableLinkError
            ? t('notFollowLink')
            : `${t('onlyPublicPlaylists')} ${google ? `${t('privatePlaylist')} ` : ''}(${error.message})`}
        </FollowError>
      )}
    </form>
  )
}
