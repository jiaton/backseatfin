import { HomePage } from '@/components/home-page'
import { type Section, SectionChips } from '@/components/section-chips'
import { QueryState } from '@/components/ui/query-state'
import { canOpen, inboxOpenPath, YOUTUBE } from '@/extensions/inbox'
import { useInbox } from '@/features/tube/api/use-inbox'
import { useHideContinue, useHome } from '@/features/tube/api/use-library'
import { NeedsGoogleLine } from '@/features/tube/components/google-line'
import { PrivacyBadge } from '@/features/tube/components/privacy-badge'
import { SearchPill } from '@/features/tube/components/search-pill'
import { Shelf } from '@/features/tube/components/shelf'
import { SourceBadge } from '@/features/tube/components/source-badge'
import { VideoCard } from '@/features/tube/components/video-card'
import { playlistPath, playlistTitle } from '@/features/tube/lib/format'
import { type TubeTranslate, useTubeT } from '@/features/tube/lib/strings'
import type { Home, InboxItem } from '@/features/tube/types'

/** Continue-watching cards are narrower than the others: it's a reminder, not the menu. */
const CONTINUE_W = 'w-56'
const CARD_W = 'w-72'

/** The car's home screen: what to pick up again, the followed playlists (filled from the
 * phone), the videos sent from the phone, new uploads of followed channels, recommendations.
 * Every shelf is one swipeable row; the chips in the top bar jump to them. */
export function TubeHomeScreen() {
  const { t } = useTubeT()
  const home = useHome()
  const sent = (useInbox().data?.items ?? []).filter((i) => canOpen(i.video))
  const sections = home.data ? homeSections(home.data, sent, t) : []
  return (
    <HomePage chips={sections.length > 0 && <SectionChips sections={sections} />} actions={<SearchPill />}>
      <QueryState query={home}>{(h) => <HomeShelves home={h} sent={sent} />}</QueryState>
    </HomePage>
  )
}

/** An empty playlist has no shelf, unless it says why (Google has to be connected). */
const shownPlaylists = (h: Home) => h.playlists.filter((p) => p.videos.length || p.needs_google)

/** The chips: one per shelf shown, in the order of the shelves. None for an empty home. */
function homeSections(h: Home, sent: InboxItem[], t: TubeTranslate): Section[] {
  const playlists = shownPlaylists(h)
  if (!h.continue_watching.length && !playlists.length && !sent.length && !h.feed.length && !h.recommended.length) return []
  return [
    ...(h.continue_watching.length ? [{ id: 'shelf-continue', label: t('chipContinue') }] : []),
    ...playlists.map((p) => ({ id: `shelf-pl-${p.playlist.id}`, label: playlistTitle(t, p.playlist) })),
    ...(sent.length ? [{ id: 'shelf-phone', label: t('fromPhone') }] : []),
    ...(h.feed.length ? [{ id: 'shelf-feed', label: t('chipFollowingNew') }] : []),
    ...(h.recommended.length ? [{ id: 'shelf-foryou', label: t('forYou') }] : []),
  ]
}

function HomeShelves({ home: h, sent }: { home: Home; sent: InboxItem[] }) {
  const { t } = useTubeT()
  const hide = useHideContinue()
  const playlists = shownPlaylists(h)
  if (!homeSections(h, sent, t).length) return <p className="max-w-2xl text-lg text-muted-foreground">{t('emptyHome')}</p>
  return (
    // Room at the bottom so the last shelves can still scroll up under the bar.
    <div className="flex flex-col gap-8 pb-[40vh]">
      {h.continue_watching.length > 0 && (
        <Shelf id="shelf-continue" title={t('continueWatching')} hint={t('continueHint')}>
          {h.continue_watching.map((v) => (
            <VideoCard key={v.id} video={v} className={CONTINUE_W} onHide={() => hide.mutate(v.id)} />
          ))}
        </Shelf>
      )}
      {playlists.map((p) => (
        <Shelf
          key={p.playlist.id}
          id={`shelf-pl-${p.playlist.id}`}
          title={playlistTitle(t, p.playlist)}
          badge={p.is_private && p.playlist.title && <PrivacyBadge privacy="private" />}
          hint={t('shelfPlaylistHint')}
          notice={p.needs_google && <NeedsGoogleLine needs={p.needs_google} />}
          empty={t('shelfEmpty')}
          href={playlistPath(p.playlist.id)}
        >
          {p.videos.map((v) => <VideoCard key={v.id} video={v} className={CARD_W} list={`shelf:${p.playlist.id}`} />)}
        </Shelf>
      ))}
      {sent.length > 0 && (
        // Keyed by the newest video: one arriving at the front starts the row from the
        // left again (a scroll-snapped row would otherwise stay on its old first card).
        <Shelf key={sent[0].video.id} id="shelf-phone" title={t('fromPhone')} hint={t('fromPhoneHint')}>
          {sent.map(({ video: v }) => (
            <VideoCard
              key={v.id}
              video={v}
              href={v.source === YOUTUBE ? undefined : inboxOpenPath(v)}
              badge={<SourceBadge video={v} />}
              className={CARD_W}
            />
          ))}
        </Shelf>
      )}
      {h.feed.length > 0 && (
        <Shelf id="shelf-feed" title={t('followingNew')}>
          {h.feed.map((v) => <VideoCard key={v.id} video={v} className={CARD_W} />)}
        </Shelf>
      )}
      {h.recommended.length > 0 && (
        <Shelf id="shelf-foryou" title={t('forYou')} hint={t('forYouHint')}>
          {h.recommended.map((v) => <VideoCard key={v.id} video={v} className={CARD_W} />)}
        </Shelf>
      )}
    </div>
  )
}
