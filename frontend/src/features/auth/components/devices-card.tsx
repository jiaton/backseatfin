import { Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { QueryState } from '@/components/ui/query-state'
import { useT } from '@/lib/i18n'

import { useDevices, useRevokeDevice } from '../api/use-devices'
import { useSession } from '../api/use-session'
import { ApprovePairingForm } from './approve-pairing-form'

/** Signed-in devices, each with sign out. `profileId`: only that profile's (the server
 * gives a friend only their own anyway; the owner gets every profile's). `approve`: the
 * form that approves a car's pairing code (it joins the approver's profile). */
export function DevicesCard({ profileId, title, approve = true, footer }: {
  profileId?: number
  title?: string
  approve?: boolean
  footer?: ReactNode
}) {
  const { t } = useT()
  const devices = useDevices()
  const session = useSession()
  const revoke = useRevokeDevice()
  const currentId = session.data?.device_id

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{title ?? t('devices')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {approve && <ApprovePairingForm />}
        <QueryState query={devices}>
          {(list) => {
            const shown = list.filter((d) => !d.revoked_at && (profileId == null || d.profile_id === profileId))
            if (!shown.length) return <p className="text-sm text-muted-foreground">{t('noDevices')}</p>
            return (
              <ul className="divide-y">
                {shown.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        {d.name || t('defaultBrowserName')}
                        {d.id === currentId && <span className="ml-2 text-xs text-muted-foreground">{t('thisDevice')}</span>}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {t('lastUsed', {
                          time: new Date(d.last_seen_at).toLocaleString(),
                          agent: d.user_agent || t('unknownBrowser'),
                        })}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-car"
                      aria-label={t('revokeDevice', { name: d.name || t('defaultBrowserName') })}
                      onClick={() => {
                        if (confirm(t('revokeConfirm', { name: d.name || t('defaultBrowserName') }))) revoke.mutate(d.id)
                      }}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )
          }}
        </QueryState>
        {footer}
      </CardContent>
    </Card>
  )
}
