import { type ReactNode, useLayoutEffect, useRef } from 'react'

/** The frame of the app's screens: a sticky bar over the content, at the car screen's width.
 * One frame, so that what is in the bar has the same place on every screen. `--app-bar` is
 * the bar's height, for what is shown just under it (the banner from the phone). */
export function AppPage({ bar, children }: { bar: ReactNode; children: ReactNode }) {
  const header = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!header.current || typeof ResizeObserver === 'undefined') return // jsdom
    const el = header.current
    const root = document.documentElement.style
    const sizes = new ResizeObserver(() => root.setProperty('--app-bar', `${el.offsetHeight}px`))
    sizes.observe(el)
    return () => {
      sizes.disconnect()
      root.removeProperty('--app-bar')
    }
  }, [])
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[1800px] flex-col gap-4 px-4 pb-10 sm:px-6">
      <header ref={header} className="sticky top-0 z-10 -mx-4 flex flex-col gap-1 bg-background/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6">
        {bar}
      </header>
      {children}
    </div>
  )
}
