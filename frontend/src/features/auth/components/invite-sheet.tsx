import { Copy, Share2, X } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/sheet'
import { useT } from '@/lib/i18n'

import { copyText, shareOrCopy } from '../lib/share'

export type Invite = { code: string; url: string; expires_at: string }

/** A new invite, shown once: the link and the code, Share / Copy, until when it works,
 * and Withdraw. */
export function InviteSheet({ name, invite, onWithdraw, onClose }: {
  name: string
  invite: Invite
  onWithdraw: () => void
  onClose: () => void
}) {
  const { t, lang } = useT()
  const host = new URL(invite.url).host
  const until = new Date(invite.expires_at).toLocaleDateString(lang, { month: 'short', day: 'numeric' })
  const tell = t('inviteTell', { host, code: invite.code })
  const said = (what: 'shared' | 'copied' | 'failed') => {
    if (what === 'copied') toast.success(t('linkCopied'))
    if (what === 'failed') toast.error(t('copyFailed'))
  }
  return (
    <Sheet title={t('inviteFor', { name })} onClose={onClose}>
      <p className="text-sm text-muted-foreground">{t('inviteHint', { name, date: until })}</p>
      <p className="font-mono text-sm break-all select-all">{invite.url}</p>
      <p className="text-center font-mono text-4xl font-semibold tracking-widest" aria-label={t('inviteCodeLabel', { code: invite.code.split('').join(' ') })}>
        {invite.code}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <Button size="car" variant="brand" onClick={async () => said(await shareOrCopy({ title: 'BackseatFin', text: tell, url: invite.url }))}>
          <Share2 aria-hidden />
          {t('shareLink')}
        </Button>
        <Button size="car" variant="secondary" onClick={async () => said((await copyText(invite.url)) ? 'copied' : 'failed')}>
          <Copy aria-hidden />
          {t('copy')}
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{tell}</p>
      <Button variant="ghost" size="car" className="self-start text-muted-foreground" onClick={onWithdraw}>
        <X aria-hidden />
        {t('withdrawInvite')}
      </Button>
    </Sheet>
  )
}
