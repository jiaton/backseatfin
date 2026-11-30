import { useQuery } from '@tanstack/react-query'
import { Settings } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { useT } from '@/lib/i18n'
import { sessionQuery } from '@/lib/session'

import { ProfileAvatar } from './profile-avatar'

/** The header's way to Settings. On a friend's profile it's the profile's initial with a
 * small gear (whose car this is, at a glance); the owner's keeps the plain gear. */
export function SettingsButton() {
  const { t } = useT()
  const { data } = useQuery(sessionQuery)
  const friend = data?.authenticated && data.profile_id != null && !data.is_owner ? data : null
  return (
    <Button asChild size="icon-car" variant="ghost">
      <Link href="/settings" aria-label={friend ? t('settingsOfProfile', { name: friend.profile_name ?? '' }) : t('settings')}>
        {friend ? (
          <span className="relative grid size-11 place-items-center">
            <ProfileAvatar id={friend.profile_id!} name={friend.profile_name ?? ''} className="size-11 text-xl" />
            <span className="absolute -right-1 -bottom-1 grid size-6 place-items-center rounded-full bg-background">
              <Settings aria-hidden className="size-4" />
            </span>
          </span>
        ) : (
          <Settings aria-hidden />
        )}
      </Link>
    </Button>
  )
}
