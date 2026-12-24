import { useEffect, useRef, useState } from 'react'

/** Which of the sections (by element id, top to bottom) is in view: the last one whose
 * top has passed `offset()` px from the top of the window (just under the sticky bar). */
export function useSectionSpy(ids: string[], offset: () => number): string | undefined {
  const [active, setActive] = useState<string | undefined>(ids[0])
  const key = ids.join('|')
  const latest = useRef(offset)
  useEffect(() => {
    latest.current = offset
  })
  useEffect(() => {
    const list = key ? key.split('|') : []
    const update = () => {
      const line = latest.current()
      let current = list[0]
      for (const id of list) {
        const el = document.getElementById(id)
        if (el && el.getBoundingClientRect().top <= line) current = id
      }
      // At the very bottom the last shelves can't reach the top: the last one wins.
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = list.at(-1)
      setActive(current)
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [key])
  return active
}
