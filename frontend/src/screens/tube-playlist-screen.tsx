import { Play } from 'lucide-react'

import { RemoveSeveralButtons, RemoveSeveralPanel, SelectRow, useRemoveSeveral } from '@/components/removal'
import { Button } from '@/components/ui/button'
import { usePlaylist } from '@/features/tube/api/use-browse'
import { usePlaylistBatch } from '@/features/tube/api/use-playlist-batch'
import { FollowPlaylistButton } from '@/features/tube/components/follow-playlist-button'
import { Thumbnail } from '@/features/tube/components/thumbnail'
import { TubePage } from '@/features/tube/components/tube-page'
import { TubeQueryState } from '@/features/tube/components/tube-query-state'
import { VideoMeta } from '@/features/tube/components/video-meta'
import { VideoRow } from '@/features/tube/components/video-row'
import { playerHref, playlistPath, playlistTitle } from '@/features/tube/lib/format'
import { googleReasons } from '@/features/tube/lib/google-errors'
import { useTubeT } from '@/features/tube/lib/strings'
import type { PlaylistPage } from '@/features/tube/types'
import { cn } from '@/lib/utils'

export function TubePlaylistScreen({ id }: { id: string }) {
  const page = usePlaylist(id)
  return (
    <TubePage>
      <TubeQueryState query={page}>{(p) => <Playlist page={p} />}</TubeQueryState>
    </TubePage>
  )
}

/** A playlist: its videos to play, or, on one of the profile's own, to choose from and
 * remove. */
function Playlist({ page }: { page: PlaylistPage }) {
  const { t } = useTubeT()
  const { playlist, videos, following, owned } = page
  const several = useRemoveSeveral(usePlaylistBatch(page))
  const name = playlistTitle(t, playlist)
  const list = `playlist:${playlist.id}`
  return (
    // Room at the bottom so the last videos can scroll up from under the panel.
    <div className={cn('flex max-w-5xl flex-col gap-5', owned && 'pb-40')}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className={cn('min-w-0 flex-1', owned && 'basis-full')}>
          <h1 className="text-2xl font-semibold">{name}</h1>
          <p className="text-sm text-muted-foreground">
            {[playlist.channel_name, playlist.video_count != null && t('videoCount', { n: playlist.video_count })].filter(Boolean).join(' · ')}
          </p>
        </div>
        {!several.selecting && (
          <div className="flex flex-wrap items-center gap-3">
            {videos[0] && (
              <Button asChild size="car" variant="secondary">
                <a href={playerHref(videos[0].id, videos[0].position_seconds ?? 0, playlistPath(playlist.id), list)}>
                  <Play aria-hidden />
                  {t('playAll')}
                </a>
              </Button>
            )}
            <FollowPlaylistButton playlistId={playlist.id} following={following} />
            {owned && videos.length > 0 && <RemoveSeveralButtons several={several} />}
          </div>
        )}
      </div>
      {!several.selecting && <p className="text-muted-foreground">{t('playlistHint')}</p>}
      {several.selecting ? (
        <div className="flex flex-col gap-1">
          {videos.map((v) => (
            <SelectRow
              key={v.id}
              title={v.title}
              picture={<Thumbnail video={v} />}
              meta={<VideoMeta video={v} />}
              checked={several.chosen.includes(v.id)}
              watched={several.watched.includes(v.id)}
              disabled={several.running !== null}
              onToggle={() => several.toggle(v.id)}
            />
          ))}
        </div>
      ) : (
        videos.map((v) => <VideoRow key={v.id} video={v} list={list} />)
      )}
      {(owned || several.outcome) && <RemoveSeveralPanel several={several} playlist={name} note={t('batchConfirmBody')} reasons={googleReasons(t)} />}
    </div>
  )
}
