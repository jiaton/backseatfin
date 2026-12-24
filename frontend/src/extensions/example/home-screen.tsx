import { HomePage } from '@/components/home-page'
import { type Section, SectionChips } from '@/components/section-chips'
import { Button } from '@/components/ui/button'
import { Link } from '@/components/ui/link'

import { useExampleStrings } from './strings'

export default function ExampleHomeScreen() {
  const s = useExampleStrings()
  const sections: Section[] = [
    { id: 'example-new', label: s.newest },
    { id: 'example-popular', label: s.popular },
  ]
  return (
    <HomePage chips={<SectionChips sections={sections} />}>
      <h1 className="text-2xl font-semibold">{s.hello}</h1>
      <Button asChild variant="secondary" className="h-12 self-start px-5 text-base">
        <Link href="/example/list">{s.list}</Link>
      </Button>
      {sections.map(({ id, label }) => (
        <section key={id} id={id} aria-labelledby={`${id}-title`} className="flex min-h-[70svh] flex-col gap-3">
          <h2 id={`${id}-title`} className="text-xl font-semibold">{label}</h2>
          <Button asChild className="h-12 self-start px-5 text-base">
            {/* The player is its own page: a plain link, not the app's router. */}
            <a href="/play?example=first&back=/example">{s.play}</a>
          </Button>
        </section>
      ))}
    </HomePage>
  )
}
