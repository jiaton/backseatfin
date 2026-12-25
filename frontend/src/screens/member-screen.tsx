import { Link2, Pencil, Trash2, X } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { ProfileAvatar } from '@/components/profile-avatar'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { QueryState } from '@/components/ui/query-state'
import { Sheet } from '@/components/ui/sheet'
import { useCancelInvite, useCreateInvite, useProfiles, useRemoveProfile, useRenameProfile } from '@/features/auth/api/use-profiles'
import { DevicesCard } from '@/features/auth/components/devices-card'
import { GoogleMemberCard } from '@/features/google/components/google-member'
import { TelegramMemberCard } from '@/features/telegram/components/telegram-member'
import { type Invite, InviteSheet } from '@/features/auth/components/invite-sheet'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/router'

import { SettingsHeader } from './admin-screen'

type Profile = { id: number; name: string; is_owner: boolean; invite_expires_at?: string | null }

/** Owner: one profile — its Google account and Telegram chat, its devices, inviting a device into it,
 * rename, remove. */
export function MemberScreen({ id }: { id: number }) {
  const { t } = useT()
  const profiles = useProfiles()
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <SettingsHeader title={t('members')} back="/settings" backLabel={t('settings')} />
      <QueryState query={profiles}>
        {(list) => {
          const p = list.find((x) => x.id === id)
          return p ? <Member profile={p} /> : <p className="text-muted-foreground">{t('profileGone')}</p>
        }}
      </QueryState>
    </main>
  )
}

function Member({ profile: p }: { profile: Profile }) {
  const { t, lang } = useT()
  const [renaming, setRenaming] = useState(false)
  const [invite, setInvite] = useState<Invite | null>(null)
  const [removing, setRemoving] = useState(false)
  const create = useCreateInvite()
  const cancel = useCancelInvite()
  const remove = useRemoveProfile()
  const openUntil = p.invite_expires_at && new Date(p.invite_expires_at).toLocaleDateString(lang, { month: 'short', day: 'numeric' })

  const withdraw = () => cancel.mutate(p.id, { onSuccess: () => setInvite(null) })
  return (
    <>
      <div className="flex flex-col items-center gap-2">
        <ProfileAvatar id={p.id} name={p.name} className="size-20 text-4xl" />
        {renaming ? (
          <RenameForm profile={p} onDone={() => setRenaming(false)} />
        ) : (
          <>
            <h2 className="text-2xl font-semibold">
              {p.name}
              {p.is_owner && <span className="ml-2 align-middle text-sm text-muted-foreground">{t('ownerLabel')}</span>}
            </h2>
            <Button variant="ghost" size="car" className="text-muted-foreground" onClick={() => setRenaming(true)}>
              <Pencil aria-hidden />
              {t('rename')}
            </Button>
          </>
        )}
      </div>
      <GoogleMemberCard profileId={p.id} name={p.name} />
      <TelegramMemberCard profileId={p.id} name={p.name} />
      <DevicesCard profileId={p.id} approve={false} />
      <Card>
        <CardContent className="flex flex-col gap-3">
          {openUntil && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="flex-1 text-sm text-muted-foreground">{t('inviteOpenUntil', { date: openUntil })}</p>
              <Button variant="ghost" size="car" className="text-muted-foreground" onClick={withdraw}>
                <X aria-hidden />
                {t('withdrawInvite')}
              </Button>
            </div>
          )}
          <Button size="car" variant="brand" disabled={create.isPending} onClick={() => create.mutate(p.id, { onSuccess: setInvite })}>
            <Link2 aria-hidden />
            {openUntil ? t('newInvite') : t('inviteDevice', { name: p.name })}
          </Button>
          {create.error && <p role="alert" className="text-sm text-destructive">{create.error.message}</p>}
        </CardContent>
      </Card>
      {!p.is_owner && (
        <Button size="car" variant="ghost" className="text-destructive" onClick={() => setRemoving(true)}>
          <Trash2 aria-hidden />
          {t('removeProfile', { name: p.name })}
        </Button>
      )}
      {invite && <InviteSheet name={p.name} invite={invite} onWithdraw={withdraw} onClose={() => setInvite(null)} />}
      {removing && (
        <Sheet title={t('removeProfileTitle', { name: p.name })} onClose={() => setRemoving(false)}>
          <p className="text-muted-foreground">{t('removeProfileBody', { name: p.name })}</p>
          {remove.error && <p role="alert" className="text-sm text-destructive">{remove.error.message}</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button size="car" variant="secondary" onClick={() => setRemoving(false)}>
              {t('cancel')}
            </Button>
            <Button
              size="car"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate(p.id, { onSuccess: () => navigate('/settings', { replace: true }) })}
            >
              {t('remove')}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  )
}

function RenameForm({ profile, onDone }: { profile: Profile; onDone: () => void }) {
  const { t } = useT()
  const [name, setName] = useState(profile.name)
  const rename = useRenameProfile()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    rename.mutate({ id: profile.id, name: name.trim() }, { onSuccess: onDone })
  }
  return (
    <form onSubmit={submit} className="flex w-full max-w-sm gap-2">
      <Input autoFocus aria-label={t('profileName')} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} className="h-14 text-lg" />
      <Button type="submit" size="car" variant="brand" disabled={!name.trim() || rename.isPending}>
        {t('save')}
      </Button>
    </form>
  )
}
