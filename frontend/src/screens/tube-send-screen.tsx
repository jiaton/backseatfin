import { LoaderCircle, Send } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'
import { sendRefusal, useInbox, useSendPreview, useSendToCar } from '@/features/tube/api/use-inbox'
import { InstallHint, LinkField, RecentSends, SendPreview, SentCard } from '@/features/tube/components/send-parts'
import { firstLink } from '@/features/tube/lib/share'
import { useTubeT } from '@/features/tube/lib/strings'
import { errorReason, isYoutubeBlocked } from '@/lib/api/client'
import { navigate } from '@/lib/router'

/** `text` once it hasn't changed for a moment: a link being typed isn't looked up at every
 * letter. The first one (shared) counts at once. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 400)
    return () => clearTimeout(timer)
  }, [text])
  return settled
}

/** The phone's "Send to car" page. Another app's Share opens it (installed as an app: the
 * manifest's share_target) with a link; or one is pasted. The video shows
 * first, then one big button. Signed out, the auth gate signs in first and this page
 * comes back with the same address, so the shared link is still there. */
export function TubeSendScreen({ shared }: { shared: string }) {
  const { t, lang } = useTubeT()
  const [text, setText] = useState(shared)
  const link = firstLink(text)
  const settled = useSettled(text)
  const preview = useSendPreview(link && settled === text ? text : undefined)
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

  // Before sending the preview's error says why not, after it the send's own.
  const error = send.error ?? preview.error
  const refusal = sendRefusal(error, t, lang) ?? (text.trim() && !link ? t('sendNoLink') : null)
  // The lookup failed, for the preview or at sending: worded here, not in the server's English.
  const lookup = !send.error || errorReason(send.error) === 'failed'
  const failed =
    !error || refusal ? null
    : isYoutubeBlocked(error) ? t('youtubeBlocked')
    : lookup ? t('lookUpFailed')
    : t('sendFailed', { message: error.message })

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
          {preview.data ? (
            <SendPreview video={preview.data} shared={!!shared && text === shared} />
          ) : link && !refusal && !failed ? (
            <p role="status" className="flex items-center gap-2 text-base text-muted-foreground">
              <LoaderCircle aria-hidden className="size-5 animate-spin" />
              {t('lookingUp')}
            </p>
          ) : (
            !refusal && !failed && <p className="text-base text-muted-foreground">{t('sendEmpty')}</p>
          )}
          {refusal && (
            <p role="alert" className="text-base text-destructive">
              {refusal}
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
