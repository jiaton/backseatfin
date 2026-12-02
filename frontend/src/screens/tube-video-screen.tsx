import { Play } from 'lucide-react'

import { Link } from '@/components/ui/link'
import { QueryState } from '@/components/ui/query-state'
import { useChannel, useSeededCard, useVideo } from '@/features/tube/api/use-browse'
import { Avatar } from '@/features/tube/components/avatar'
import { FollowButton } from '@/features/tube/components/follow-button'
import { LaterButton } from '@/features/tube/components/later-button'
import { PlayButtons } from '@/features/tube/components/play-buttons'
import { RemoveFromPlaylist } from '@/features/tube/components/remove-from-playlist'
import { Thumbnail } from '@/features/tube/components/thumbnail'
import { TubePage } from '@/features/tube/components/tube-page'
import { VideoMeta } from '@/features/tube/components/video-meta'
import { VideoTabs } from '@/features/tube/components/video-tabs'
import { channelPath, listPlaylistId, playerHref, videoPath } from '@/features/tube/lib/format'
import { useTubeT } from '@/features/tube/lib/strings'

/** A video before playing it, made to fit the car's first screen: a short strip (small
 * picture, title, channel and Follow), the buttons in one row (opened from one of the
 * profile's own playlists: also "Remove from <playlist>"), then tabs (chapters,
 * description, more from the channel). The card the list showed draws at once; the
 * details (and YouTube's streams, so Play starts fast) arrive a few seconds later. */
export function TubeVideoScreen({ id, list }: { id: string; list?: string }) {
  const { t } = useTubeT()
  const page = useVideo(id, list)
  const ownPlaylist = page.data?.list_owned ? listPlaylistId(list) : undefined
  const seeded = useSeededCard(id)
  const video = page.data?.video ?? seeded
  const channel = useChannel(video?.channel_id)
  const more = (channel.data?.videos ?? []).filter((v) => v.id !== id).slice(0, 12)
  // A live stream always starts at the live edge: nothing to resume.
  const resumeAt = video?.is_live ? null : video?.position_seconds

  return (
    <TubePage compact>
      {video && (
        <>
          <section className="flex flex-col gap-4 sm:flex-row sm:gap-5">
            <a
              href={playerHref(id, resumeAt ?? 0, videoPath(id, list), list)}
              aria-label={t('play')}
              className="group relative block shrink-0 self-start rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:w-full sm:w-[clamp(13rem,26vw,24rem)]"
            >
              <Thumbnail video={video} />
              <span className="absolute inset-0 grid place-items-center">
                <span className="grid size-16 place-items-center rounded-full bg-scrim group-active:scale-95">
                  <Play aria-hidden className="size-7 fill-current" />
                </span>
              </span>
            </a>
            <div className="flex min-w-0 flex-col gap-2">
              <h1 className="line-clamp-3 text-xl leading-snug font-semibold text-balance lg:text-2xl">{video.title}</h1>
              <VideoMeta video={video} showChannel={false} />
              {video.channel_id && (
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                  <Link href={channelPath(video.channel_id)} className="flex min-h-12 min-w-0 items-center gap-3 rounded-xl pr-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                    <Avatar url={channel.data?.channel.avatar_url} name={video.channel_name ?? '?'} className="size-10 text-base" />
                    <span className="truncate text-lg font-medium">{video.channel_name}</span>
                  </Link>
                  {page.data && <FollowButton channelId={video.channel_id} following={page.data.following} />}
                </div>
              )}
            </div>
          </section>
          <div className="flex flex-wrap gap-3">
            <PlayButtons videoId={id} resumeAt={resumeAt} list={list} />
            {page.data && !video.is_live && <LaterButton videoId={id} inLater={page.data.later} />}
            {ownPlaylist && <RemoveFromPlaylist videoId={id} videoTitle={video.title} playlistId={ownPlaylist} />}
          </div>
        </>
      )}
      <QueryState query={page}>
        {(p) => <VideoTabs videoId={id} chapters={p.chapters} description={p.description} more={more} position={resumeAt} list={list} />}
      </QueryState>
    </TubePage>
  )
}
