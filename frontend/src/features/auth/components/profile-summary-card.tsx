import { ArrowLeftRight } from 'lucide-react'

import { ProfileAvatar } from '@/components/profile-avatar'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Link } from '@/components/ui/link'
import { useT } from '@/lib/i18n'

import { useSession } from '../api/use-session'

/** Top of Settings: whose profile this browser is in, and Switch profile (the pairing
 * screen: approving it from another profile's phone moves this browser there). */
export function ProfileSummaryCard() {
  const { t } = useT()
  const { data } = useSession()
  if (!data?.authenticated || data.profile_id == null) return null
  const name = data.profile_name ?? ''
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-4">
        <ProfileAvatar id={data.profile_id} name={name} className="size-14 text-2xl" />
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-lg font-semibold">{t('profileOf', { name })}</p>
          <p className="text-sm text-muted-foreground">{data.is_owner ? t('profileOwnerHint') : t('profileFriendHint')}</p>
        </div>
        {data.via === 'device' && (
          <Button asChild size="car" variant="secondary">
            <Link href="/switch">
              <ArrowLeftRight aria-hidden />
              {t('switchProfile')}
            </Link>
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
