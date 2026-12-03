import { ChevronRight, UserPlus } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'

import { ProfileAvatar } from '@/components/profile-avatar'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Link } from '@/components/ui/link'
import { QueryState } from '@/components/ui/query-state'
import { Sheet } from '@/components/ui/sheet'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/router'

import { useDevices } from '../api/use-devices'
import { useCreateProfile, useProfiles } from '../api/use-profiles'

export const memberPath = (id: number) => `/settings/members/${id}`

/** Owner's Settings: one line per profile (its devices, an open invite), each leading to
 * its page; "Add" makes a profile. `extra`: a further line per profile, from another
 * feature (its Google account). */
export function MembersCard({ extra }: { extra?: (profileId: number) => ReactNode }) {
  const { t } = useT()
  const profiles = useProfiles()
  const devices = useDevices()
  const [adding, setAdding] = useState(false)
  return (
    <Card>
      <CardHeader className="flex items-center justify-between">
        <CardTitle className="text-lg">{t('members')}</CardTitle>
        <Button size="car" variant="secondary" onClick={() => setAdding(true)}>
          <UserPlus aria-hidden />
          {t('addProfile')}
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <QueryState query={profiles}>
          {(list) => (
            <ul className="divide-y">
              {list.map((p) => {
                const names = (devices.data ?? []).filter((d) => d.profile_id === p.id && !d.revoked_at).map((d) => d.name || t('defaultBrowserName'))
                const detail = [names.length ? names.join(', ') : t('noDevices'), p.invite_expires_at && t('inviteOpen')]
                return (
                  <li key={p.id}>
                    <Link href={memberPath(p.id)} className="flex min-h-16 items-center gap-3 py-2">
                      <ProfileAvatar id={p.id} name={p.name} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-base font-medium">
                          {p.name}
                          {p.is_owner && <span className="ml-2 text-xs text-muted-foreground">{t('ownerLabel')}</span>}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">{detail.filter(Boolean).join(' · ')}</span>
                        {extra?.(p.id)}
                      </span>
                      <ChevronRight aria-hidden className="size-5 text-muted-foreground" />
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </QueryState>
        <p className="text-sm text-muted-foreground">{t('membersHint')}</p>
      </CardContent>
      {adding && <AddProfileSheet onClose={() => setAdding(false)} />}
    </Card>
  )
}

function AddProfileSheet({ onClose }: { onClose: () => void }) {
  const { t } = useT()
  const [name, setName] = useState('')
  const create = useCreateProfile()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    create.mutate(name.trim(), { onSuccess: (p) => navigate(memberPath(p.id)) })
  }
  return (
    <Sheet title={t('addProfile')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Input
          autoFocus
          aria-label={t('profileName')}
          placeholder={t('profileName')}
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-14 text-lg"
        />
        {create.error && <p role="alert" className="text-sm text-destructive">{create.error.message}</p>}
        <Button type="submit" size="car" variant="brand" disabled={!name.trim() || create.isPending}>
          {t('create')}
        </Button>
      </form>
    </Sheet>
  )
}
