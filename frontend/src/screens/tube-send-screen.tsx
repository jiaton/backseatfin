import { LoaderCircle, Send } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { useVideo } from '@/features/tube/api/use-browse'
import { sendErrorKey, useInbox, useLinkTarget, useSendToCar } from '@/features/tube/api/use-inbox'
import { InstallHint, LinkField, RecentSends, SendPreview, SentCard } from '@/features/tube/components/send-parts'
import { firstLink } from '@/features/tube/lib/share'
import { useTubeT } from '@/features/tube/lib/strings'
import { isYoutubeBlocked } from '@/lib/api/client'
import { navigate } from '@/lib/router'

/** The phone's "Send to car" page. YouTube's Share opens it (installed as an app: the
 * manifest's share_target) with the link in `text`; or a link is pasted. The video shows
 * first, then one big button. Signed out, the auth gate signs in first and this page
 * comes back with the same address, so the shared link is still there. */
export function TubeSendScreen({ shared }: { shared: string }) {
  const { t } = useTubeT()
  const [text, setText] = useState(shared)
  const link = firstLink(text)
  const target = useLinkTarget(link)
  const videoId = target.data?.kind === 'video' ? target.data.id : undefined
  const video = useVideo(videoId)
  const send = useSendToCar()
  const inbox = useInbox()

  const change = (v: string) => {
    send.reset()
    setText(v)
  }
  const another = () => {
    change('')
    navigate('/send', { replace: true })
  }

  // Why it can't be sent, as far as we can tell before trying (the server has the
  // last word: its 422 is worded the same way).
  const refusal =
    (send.error && (sendErrorKey(send.error) ?? null)) ||
    (text.trim() && !link ? 'sendNoLink' : null) ||
    (target.data && target.data.kind !== 'video' ? 'sendOnlyVideo' : null) ||
    (target.isError ? 'sendNoLink' : null)
  const blocked = isYoutubeBlocked(send.error ?? video.error)
  const failed = blocked
    ? t('youtubeBlocked')
    : send.error && !sendErrorKey(send.error)
      ? t('sendFailed', { message: send.error.message })
      : null

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-xl flex-col gap-5 px-4 pb-10">
      <header className="flex h-14 items-center">
        <Link href="/" className="text-xl font-bold">
          Backseat<span className="text-brand">Fin</span>
        </Link>
      </header>
      <InstallHint />
      {send.data ? (
        <SentCard item={send.data} onAnother={another} />
      ) : (
        <section className="flex flex-col gap-4">
          <h1 className="sr-only">{t('sendTitle')}</h1>
          {video.data ? (
            <SendPreview video={video.data.video} shared={!!shared && text === shared} />
          ) : link && !refusal && !blocked ? (
            <p role="status" className="flex items-center gap-2 text-base text-muted-foreground">
              <LoaderCircle aria-hidden className="size-5 animate-spin" />
              {t('lookingUp')}
            </p>
          ) : (
            !refusal && !blocked && <p className="text-base text-muted-foreground">{t('sendEmpty')}</p>
          )}
          {refusal && (
            <p role="alert" className="text-base text-destructive">
              {t(refusal)}
            </p>
          )}
          {failed && (
            <p role="alert" className="text-base text-destructive">
              {failed}
            </p>
          )}
          <Button size="car" variant="brand" className="h-16 w-full text-xl" disabled={!link || !!refusal || send.isPending} onClick={() => send.mutate(text)}>
            <Send aria-hidden />
            {send.isPending ? t('sending') : t('sendToCar')}
          </Button>
          <LinkField value={text} onChange={change} />
        </section>
      )}
      <RecentSends items={inbox.data?.items ?? []} />
    </main>
  )
}
