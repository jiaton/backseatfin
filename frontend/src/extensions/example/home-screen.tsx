import { SettingsButton } from '@/components/settings-button'
import { SourceSwitch } from '@/components/source-switch'
import { Button } from '@/components/ui/button'

import { useExampleStrings } from './strings'

export default function ExampleHomeScreen() {
  const s = useExampleStrings()
  return (
    <main className="flex min-h-svh flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <SourceSwitch />
        <SettingsButton />
      </header>
      <h1 className="text-2xl font-semibold">{s.hello}</h1>
      <Button asChild className="h-12 self-start px-5 text-base">
        {/* The player is its own page: a plain link, not the app's router. */}
        <a href="/play?example=first&back=/example">{s.play}</a>
      </Button>
    </main>
  )
}
