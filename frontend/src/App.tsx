import { lazy, Suspense } from 'react'

import { I18nProvider } from '@/components/i18n'
import { Toaster } from '@/components/ui/sonner'
import { AuthGate } from '@/features/auth/components/auth-gate'
import type { SearchKind } from '@/features/tube/types'
import { extensionScreen } from '@/extensions/slots'
import { useLocation } from '@/lib/router'
import { TubeChannelScreen } from '@/screens/tube-channel-screen'
import { CarInbox } from '@/features/tube/components/car-inbox'
import { sharedText } from '@/features/tube/lib/share'
import { TubeHomeScreen } from '@/screens/tube-home-screen'
import { TubePlaylistScreen } from '@/screens/tube-playlist-screen'
import { TubeSearchScreen } from '@/screens/tube-search-screen'
import { TubeSendScreen } from '@/screens/tube-send-screen'
import { TubeVideoScreen } from '@/screens/tube-video-screen'

// Rarely opened in the car: loaded on demand, so the home screen loads less.
const AdminScreen = lazy(() => import('@/screens/admin-screen').then((m) => ({ default: m.AdminScreen })))
const PairScreen = lazy(() => import('@/screens/pair-screen').then((m) => ({ default: m.PairScreen })))
const MemberScreen = lazy(() => import('@/screens/member-screen').then((m) => ({ default: m.MemberScreen })))
const SwitchProfileScreen = lazy(() => import('@/screens/switch-profile-screen').then((m) => ({ default: m.SwitchProfileScreen })))
const JoinScreen = lazy(() => import('@/screens/join-screen').then((m) => ({ default: m.JoinScreen })))

const KINDS: SearchKind[] = ['videos', 'channels', 'playlists']

/** Path → screen. The car player is its own page (play.html), not a route here. */
function Screen() {
  const { path, params } = useLocation()
  const [, first, second, third] = path.split('/').map(decodeURIComponent)
  if (first === 'pair') return <PairScreen />
  if (first === 'switch') return <SwitchProfileScreen />
  if (first === 'settings' && second === 'members' && /^\d+$/.test(third ?? '')) return <MemberScreen key={third} id={Number(third)} />
  if (first === 'settings') return <AdminScreen />
  if (first === 'send') return <TubeSendScreen key={sharedText(params)} shared={sharedText(params)} />
  if (first === 'search') {
    const kind = KINDS.find((k) => k === params.get('kind')) ?? 'videos'
    return <TubeSearchScreen q={params.get('q') ?? ''} kind={kind} />
  }
  if (first === 'v' && second) return <TubeVideoScreen key={second} id={second} list={params.get('list') ?? undefined} />
  if (first === 'c' && second) return <TubeChannelScreen key={second} id={second} />
  if (first === 'p' && second) return <TubePlaylistScreen key={second} id={second} />
  // After the app's own paths; home is always YouTube's.
  const Extension = path === '/' ? undefined : extensionScreen(path)
  if (Extension) return <Extension key={path} path={path} params={params} />
  return <TubeHomeScreen />
}

/** Screens that aren't the car's YouTube app: no "from your phone" banner there. */
const NOT_CAR = new Set(['pair', 'settings', 'send', 'switch'])

/** The banner for videos sent from the phone, over the car's YouTube screens. Kept
 * mounted across them, so its long poll goes on while the viewer moves around. */
function CarInboxOnCarScreens() {
  const { path } = useLocation()
  return NOT_CAR.has(path.split('/')[1] ?? '') ? null : <CarInbox />
}

export default function App() {
  const { path } = useLocation()
  return (
    <I18nProvider>
      {/* /join is how a friend's phone signs in: open without a session. */}
      {path === '/join' ? (
        <Suspense>
          <JoinScreen />
        </Suspense>
      ) : (
        <AuthGate>
          <Suspense>
            <Screen />
          </Suspense>
          {/* Outside: it doesn't wait for a screen that's still loading. */}
          <CarInboxOnCarScreens />
        </AuthGate>
      )}
      <Toaster />
    </I18nProvider>
  )
}
