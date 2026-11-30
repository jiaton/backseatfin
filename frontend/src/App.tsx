import { lazy, Suspense } from 'react'

import { I18nProvider } from '@/components/i18n'
import { Toaster } from '@/components/ui/sonner'
import { AuthGate } from '@/features/auth/components/auth-gate'
import type { SearchKind } from '@/features/tube/types'
import { useLocation } from '@/lib/router'
import { TubeChannelScreen } from '@/screens/tube-channel-screen'
import { TubeHomeScreen } from '@/screens/tube-home-screen'
import { TubePlaylistScreen } from '@/screens/tube-playlist-screen'
import { TubeSearchScreen } from '@/screens/tube-search-screen'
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
  if (first === 'search') {
    const kind = KINDS.find((k) => k === params.get('kind')) ?? 'videos'
    return <TubeSearchScreen q={params.get('q') ?? ''} kind={kind} />
  }
  if (first === 'v' && second) return <TubeVideoScreen key={second} id={second} list={params.get('list') ?? undefined} />
  if (first === 'c' && second) return <TubeChannelScreen key={second} id={second} />
  if (first === 'p' && second) return <TubePlaylistScreen key={second} id={second} />
  return <TubeHomeScreen />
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
        </AuthGate>
      )}
      <Toaster />
    </I18nProvider>
  )
}
