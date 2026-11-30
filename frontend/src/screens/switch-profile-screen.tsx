import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { useSession } from '@/features/auth/api/use-session'
import { PairingPanel } from '@/features/auth/components/pairing-panel'
import { useT } from '@/lib/i18n'
import { SESSION_KEY } from '@/lib/query-client'
import { navigate } from '@/lib/router'

import { SettingsHeader } from './admin-screen'

/** Switch profile = pair again: approved from another profile's phone, this browser
 * becomes a device of that profile (the server signs the old device out). */
export function SwitchProfileScreen() {
  const { t } = useT()
  const qc = useQueryClient()
  const session = useSession().data
  const before = useRef(session?.device_id)
  useEffect(() => {
    if (session?.device_id == null || session.device_id === before.current) return
    // Signed in as the new device: what's cached was the old profile's.
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] || q.queryKey[1] !== SESSION_KEY[1] })
    navigate('/', { replace: true })
  }, [qc, session?.device_id])
  return (
    <main className="mx-auto flex min-h-svh max-w-4xl flex-col gap-6 p-4">
      <SettingsHeader title={t('switchProfile')} back="/settings" backLabel={t('settings')} />
      <PairingPanel />
      <p className="text-center text-muted-foreground">{t('switchStays', { name: session?.profile_name ?? '' })}</p>
    </main>
  )
}
