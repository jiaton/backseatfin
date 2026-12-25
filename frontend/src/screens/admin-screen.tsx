import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'

import { LanguageSwitcher } from '@/components/i18n'
import { LegalLinks } from '@/components/legal-links'
import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { useSession } from '@/features/auth/api/use-session'
import { DevicesCard } from '@/features/auth/components/devices-card'
import { LogoutButton } from '@/features/auth/components/logout-button'
import { MembersCard } from '@/features/auth/components/members-card'
import { ProfileSummaryCard } from '@/features/auth/components/profile-summary-card'
import { ExtensionCards } from '@/extensions/slots'
import { useGoogleStatus } from '@/features/google/api/use-google'
import { GoogleCard, GoogleReturnBanner } from '@/features/google/components/google-card'
import { GoogleMemberLine } from '@/features/google/components/google-member'
import { TelegramCard } from '@/features/telegram/components/telegram-card'
import { TelegramMemberLine } from '@/features/telegram/components/telegram-member'
import { FollowingCard } from '@/features/tube/components/following-card'
import { useT } from '@/lib/i18n'

/** Settings: whose profile this is (Switch profile), its Google account (when the server
 * has Google set up), its Telegram chat (when the server has a bot), the members (owner) or this profile's devices (a friend), what
 * you follow, language, sign out. */
export function AdminScreen() {
  const { t } = useT()
  const session = useSession().data
  const owner = Boolean(session?.is_owner)
  const google = useGoogleStatus().data
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <SettingsHeader title={t('settings')} back="/" backLabel={t('home')}>
        <nav className="flex items-center gap-4 text-sm text-muted-foreground">
          <LanguageSwitcher />
          <LogoutButton />
        </nav>
      </SettingsHeader>
      <GoogleReturnBanner />
      <ProfileSummaryCard />
      <GoogleCard />
      <TelegramCard />
      {owner && <MembersCard extra={(id) => <><GoogleMemberLine profileId={id} /><TelegramMemberLine profileId={id} /></>} />}
      <DevicesCard
        profileId={session?.profile_id ?? undefined}
        title={t('yourDevices')}
        footer={!owner && <p className="text-sm text-muted-foreground">{t('addCarHint', { host: window.location.host })}</p>}
      />
      <FollowingCard google={google} />
      <ExtensionCards />
      <LegalLinks />
    </main>
  )
}

export function SettingsHeader({ title, back, backLabel, children }: {
  title: string
  back: string
  backLabel: string
  children?: ReactNode
}) {
  return (
    <header className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <Button asChild size="icon-car" variant="ghost">
          <Link href={back} aria-label={backLabel}>
            <ArrowLeft aria-hidden />
          </Link>
        </Button>
        <h1 className="truncate text-2xl font-semibold">{title}</h1>
      </div>
      {children}
    </header>
  )
}
