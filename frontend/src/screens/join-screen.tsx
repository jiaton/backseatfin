import { AlertTriangle, Car, Check, Clock, QrCode, Smartphone } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'

import { LanguageSwitcher } from '@/components/i18n'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Link } from '@/components/ui/link'
import { useRedeemInvite } from '@/features/auth/api/use-join'
import { useSession } from '@/features/auth/api/use-session'
import { ApprovePairingForm } from '@/features/auth/components/approve-pairing-form'
import { CodeBoxes } from '@/features/auth/components/code-boxes'
import { CODE_LENGTH, inviteFromLink } from '@/features/auth/lib/invite-code'
import { ApiError } from '@/lib/api/client'
import { useT } from '@/lib/i18n'

/** /join: a friend's phone joins the profile an invite is for. The code comes from the
 * link's #fragment (taken out of the address bar at start, see invite-code.ts) or is
 * typed. Open to anyone: no sign-in needed (it's how one signs in). */
export function JoinScreen() {
  const { t } = useT()
  const fromLink = inviteFromLink()
  const [code, setCode] = useState(fromLink)
  const [typed, setTyped] = useState(!fromLink)
  const input = useRef<HTMLInputElement>(null)
  const session = useSession().data
  const redeem = useRedeemInvite()
  const status = redeem.error instanceof ApiError ? redeem.error.status : null

  if (redeem.data) return <Joined name={redeem.data.profile_name ?? ''} />
  if (status === 429) {
    return (
      <Problem icon={<Clock />} title={t('joinTooManyTitle')} body={t('joinTooManyBody')}>
        <Button size="car" variant="secondary" onClick={() => redeem.reset()}>
          {t('tryAgain')}
        </Button>
      </Problem>
    )
  }

  const typeIt = () => {
    setTyped(true)
    setCode('')
    redeem.reset()
    input.current?.focus()
  }
  const join = () => redeem.mutate({ code, name: t('defaultPhoneName') })
  const notFound = status === 404
  return (
    <Page>
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{notFound ? t('joinNotFoundTitle') : t('joinTitle')}</h1>
        <p className="text-muted-foreground">{notFound ? t('joinNotFoundBody') : typed ? t('joinTypeHint') : t('joinHint')}</p>
      </div>
      {session?.authenticated && session.profile_name && !notFound && (
        <p role="note" className="flex items-start gap-2 rounded-xl bg-status-warning/15 p-3 text-sm">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-status-warning" />
          {t('joinSwitchWarning', { name: session.profile_name })}
        </p>
      )}
      <CodeBoxes ref={input} value={code} onChange={(c) => { setCode(c); redeem.reset() }} label={t('inviteCode')} invalid={notFound} />
      {redeem.error && !notFound && <p role="alert" className="text-sm text-destructive">{t('error', { message: redeem.error.message })}</p>}
      <Button size="car" variant="brand" disabled={code.length !== CODE_LENGTH || redeem.isPending} onClick={join}>
        {notFound ? t('tryAgain') : t('join')}
      </Button>
      {!typed && (
        <p className="text-center text-sm text-muted-foreground">
          {t('joinFromLink')}{' '}
          <button type="button" className="underline" onClick={typeIt}>
            {t('typeIt')}
          </button>
        </p>
      )}
    </Page>
  )
}

function Page({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-svh max-w-md flex-col gap-6 p-5">
      <div className="flex items-center justify-between pt-2">
        <span className="text-xl font-bold">
          Backseat<span className="text-brand">Fin</span>
        </span>
        <LanguageSwitcher className="h-11 px-3 text-base" />
      </div>
      {children}
    </main>
  )
}

function Problem({ icon, title, body, children }: { icon: ReactNode; title: string; body: string; children: ReactNode }) {
  return (
    <Page>
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="grid size-16 place-items-center rounded-full bg-muted text-muted-foreground [&_svg]:size-8">{icon}</span>
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="text-muted-foreground">{body}</p>
      </div>
      {children}
    </Page>
  )
}

/** Joined: what next — the car. This phone can approve the car's pairing code right here. */
function Joined({ name }: { name: string }) {
  const { t } = useT()
  return (
    <Page>
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="grid size-16 place-items-center rounded-full bg-status-good/20 text-status-good">
          <Check aria-hidden className="size-8" />
        </span>
        <h1 className="text-2xl font-semibold">{t('joinedTitle', { name })}</h1>
      </div>
      <Card>
        <CardContent className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">{t('joinedNext')}</h2>
          <ol className="flex flex-col gap-3">
            <Step icon={<Car />}>{t('joinedStepOpen', { host: window.location.host })}</Step>
            <Step icon={<QrCode />}>{t('joinedStepScan')}</Step>
          </ol>
          <ApprovePairingForm />
        </CardContent>
      </Card>
      <Button asChild size="car" variant="secondary">
        <Link href="/">
          <Smartphone aria-hidden />
          {t('browseHere')}
        </Link>
      </Button>
    </Page>
  )
}

function Step({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-muted [&_svg]:size-5">{icon}</span>
      <span className="pt-1.5">{children}</span>
    </li>
  )
}
