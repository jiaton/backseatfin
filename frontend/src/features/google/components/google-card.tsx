import { useQuery } from '@tanstack/react-query'
import { Check, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { QrCode } from '@/components/ui/qr-code'
import { Sheet } from '@/components/ui/sheet'
import { useT } from '@/lib/i18n'
import { navigate, useLocation } from '@/lib/router'
import { sessionQuery } from '@/lib/session'
import { cn } from '@/lib/utils'

import { useConnectGoogle, useDisconnectGoogle, useGoogleStatus } from '../api/use-google'
import { GOOGLE_ANCHOR, shortDate } from '../lib/format'

/** Google's "G" in the foreground colour (no brand colours, no logo copy). */
export function GMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('font-bold', className)}>
      G
    </span>
  )
}

/** Settings, under the profile: connect this profile's Google account (to remove
 * watched videos from its own playlists), see it, reconnect or disconnect it. Hidden
 * when the server has no Google settings. Connecting is best done on a phone: on a wide
 * screen (by viewport, never by User-Agent) a QR opens this page there. */
export function GoogleCard() {
  const { t, lang } = useT()
  const status = useGoogleStatus().data
  const session = useQuery(sessionQuery).data
  const connect = useConnectGoogle()
  const [disconnecting, setDisconnecting] = useState(false)
  const shown = Boolean(status?.available)
  // Opened from the QR (…/settings#google): the card appears only once its status is
  // in, after the browser's own jump to the anchor, so jump again.
  useEffect(() => {
    if (shown && window.location.hash === `#${GOOGLE_ANCHOR}`) document.getElementById(GOOGLE_ANCHOR)?.scrollIntoView?.()
  }, [shown])
  if (!status?.available) return null
  // No name: the server couldn't re-read it for 30 days and dropped it.
  const named = Boolean(status.channel_title)
  const channel = status.channel_title || 'Google'
  const connectButton = (
    <Button size="car" variant="brand" className="self-start" disabled={connect.isPending} onClick={() => connect.mutate()}>
      <GMark className="text-xl" />
      {status.connected ? t('googleReconnect') : t('googleConnect')}
    </Button>
  )
  const disconnectButton = (ghost: boolean) => (
    <Button size="car" variant={ghost ? 'ghost' : 'secondary'} className={cn(ghost && 'text-muted-foreground')} onClick={() => setDisconnecting(true)}>
      {t('googleDisconnect')}
    </Button>
  )
  // The way to connect from a phone (on a wide screen only: the car, a computer).
  const qr = (
    <div className="hidden shrink-0 flex-col items-center gap-2 md:flex">
      <QrCode value={`${window.location.origin}/settings#${GOOGLE_ANCHOR}`} label={t('googleQrLabel')} className="size-32 rounded-lg" />
    </div>
  )
  const scanHint = session?.profile_name && (
    <p className="hidden text-sm text-muted-foreground md:block">{t('googleScan', { name: session.profile_name })}</p>
  )
  return (
    <Card id={GOOGLE_ANCHOR} className="scroll-mt-4">
      <CardHeader>
        <CardTitle className="text-lg">{t('googleTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!status.connected && (
          <div className="flex items-center gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <p className="text-base text-muted-foreground">{t('googleWhat')}</p>
              {connectButton}
              {scanHint}
            </div>
            {qr}
          </div>
        )}
        {status.connected && status.needs_reconnect && (
          <>
            <div className="flex items-start gap-3 rounded-xl bg-status-warning/15 p-3 ring-1 ring-status-warning/40">
              <TriangleAlert aria-hidden className="mt-0.5 size-6 shrink-0 text-status-warning" />
              <div className="min-w-0">
                <p className="text-base font-medium">{named ? t('googleReconnectTitle', { channel }) : t('googleReconnectTitleUnnamed')}</p>
                <p className="text-sm text-muted-foreground">{t('googleReconnectBody')}</p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div className="flex flex-wrap gap-2">
                  {connectButton}
                  {disconnectButton(true)}
                </div>
                {scanHint}
              </div>
              {qr}
            </div>
          </>
        )}
        {status.connected && !status.needs_reconnect && (
          <div className="flex flex-wrap items-center gap-3">
            <span aria-hidden className="inline-grid size-12 shrink-0 place-items-center rounded-full bg-avatar-2 text-lg font-semibold text-avatar-foreground">
              {channel.slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-base font-medium">{named ? t('googleConnectedAs', { channel }) : t('googleConnectedUnnamed')}</p>
              <p className="text-sm text-muted-foreground">{t('googleSince', { date: shortDate(status.connected_at, lang) })}</p>
            </div>
            {disconnectButton(false)}
          </div>
        )}
        {connect.error && (
          <p role="alert" className="text-sm text-destructive">
            {t('error', { message: connect.error.message })}
          </p>
        )}
      </CardContent>
      {disconnecting && <DisconnectSheet channel={status.channel_title} onClose={() => setDisconnecting(false)} />}
    </Card>
  )
}

function DisconnectSheet({ channel, onClose }: { channel?: string | null; onClose: () => void }) {
  const { t } = useT()
  const disconnect = useDisconnectGoogle()
  return (
    <Sheet title={t('googleDisconnectTitle')} onClose={onClose}>
      <p className="text-base text-muted-foreground">{channel ? t('googleDisconnectBody', { channel }) : t('googleDisconnectBodyUnnamed')}</p>
      {disconnect.error && (
        <p role="alert" className="text-sm text-destructive">
          {t('error', { message: disconnect.error.message })}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button size="car" variant="secondary" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button size="car" variant="destructive" disabled={disconnect.isPending} onClick={() => disconnect.mutate(undefined, { onSuccess: onClose })}>
          {t('googleDisconnect')}
        </Button>
      </div>
    </Sheet>
  )
}

type Outcome = 'connected' | 'failed' | 'denied'
const OUTCOMES: Outcome[] = ['connected', 'failed', 'denied']

/** Back from Google (/settings?google=connected|failed|denied): say how it went, and
 * take the query off the address (a reload or a shared link mustn't say it again). */
export function GoogleReturnBanner() {
  const { t } = useT()
  const { path, params } = useLocation()
  const [outcome, setOutcome] = useState<Outcome | null>(() => OUTCOMES.find((o) => o === params.get('google')) ?? null)
  const status = useGoogleStatus().data
  useEffect(() => {
    if (!params.has('google')) return
    const rest = new URLSearchParams(params)
    rest.delete('google')
    navigate(`${path}${rest.size ? `?${rest}` : ''}${window.location.hash}`, { replace: true })
  }, [path, params])
  if (!outcome) return null
  const good = outcome === 'connected'
  const text = good
    ? t('googleConnected', { channel: status?.channel_title ?? '' })
    : t(outcome === 'denied' ? 'googleDenied' : 'googleFailed')
  return (
    <div
      role="status"
      className={cn(
        'flex items-center gap-3 rounded-xl p-3 pl-4 text-base ring-1',
        good ? 'bg-status-good/15 ring-status-good/40' : 'bg-status-warning/15 ring-status-warning/40',
      )}
    >
      {good ? <Check aria-hidden className="size-5 shrink-0 text-status-good" /> : <TriangleAlert aria-hidden className="size-5 shrink-0 text-status-warning" />}
      <span className="min-w-0 flex-1">{text}</span>
      <Button size="icon-car" variant="ghost" aria-label={t('close')} onClick={() => setOutcome(null)}>
        <X aria-hidden />
      </Button>
    </div>
  )
}
