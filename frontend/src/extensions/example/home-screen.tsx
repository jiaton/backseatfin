import { type Section, SectionChips } from '@/components/section-chips'
import { SettingsButton } from '@/components/settings-button'
import { SourceSwitch } from '@/components/source-switch'
import { Button } from '@/components/ui/button'

import { useExampleStrings } from './strings'

export default function ExampleHomeScreen() {
  const s = useExampleStrings()
  const sections: Section[] = [
    { id: 'example-new', label: s.newest },
    { id: 'example-popular', label: s.popular },
  ]
  return (
    <div className="flex min-h-svh flex-col gap-4 px-4 pb-10">
      {/* One row in the car; on a phone the chips and Settings go below the switch. */}
      <header className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-x-3 gap-y-2 bg-background/95 px-4 py-2 backdrop-blur">
        <SourceSwitch />
        <div className="flex min-w-0 flex-1 basis-80 items-center gap-3">
          <SectionChips sections={sections} />
          <SettingsButton />
        </div>
      </header>
      <h1 className="text-2xl font-semibold">{s.hello}</h1>
      {sections.map(({ id, label }) => (
        <section key={id} id={id} aria-labelledby={`${id}-title`} className="flex min-h-[70svh] flex-col gap-3">
          <h2 id={`${id}-title`} className="text-xl font-semibold">{label}</h2>
          <Button asChild className="h-12 self-start px-5 text-base">
            {/* The player is its own page: a plain link, not the app's router. */}
            <a href="/play?example=first&back=/example">{s.play}</a>
          </Button>
        </section>
      ))}
    </div>
  )
}
