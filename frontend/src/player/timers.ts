type Stop = () => void

/** page.ts's, the captions' and Up next's timers. Left (pagehide), none of them may run on: the page can be gone
 * under them. `hold` stops them all, and `go` starts them again when the browser brings the
 * page back as it was (pageshow, persisted). */
export function createTimers() {
  const all = new Set<{ start: Stop; stop: Stop }>()
  let held = false
  const add = (start: Stop, stop: Stop): Stop => {
    const timer = { start, stop }
    all.add(timer)
    if (!held) start()
    return () => {
      stop()
      all.delete(timer)
    }
  }
  return {
    /** Every `ms`, until the function it returns is called. */
    every(ms: number, run: () => void): Stop {
      let id = 0
      return add(() => (id = window.setInterval(run, ms)), () => window.clearInterval(id))
    },
    /** Once after `ms`, unless the function it returns is called before (after being held:
     * the whole time again). */
    after(ms: number, run: () => void): Stop {
      let id = 0
      const cancel = add(
        () => (id = window.setTimeout(() => {
          cancel()
          run()
        }, ms)),
        () => window.clearTimeout(id),
      )
      return cancel
    },
    hold() {
      if (!held) all.forEach((t) => t.stop())
      held = true
    },
    go() {
      if (held) all.forEach((t) => t.start())
      held = false
    },
  }
}

export type Timers = ReturnType<typeof createTimers>
