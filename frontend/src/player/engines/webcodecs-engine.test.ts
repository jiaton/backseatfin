import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { EngineCallbacks } from './types'
import { createWebCodecsEngine } from './webcodecs-engine'

const pipeline = vi.hoisted(() => ({ onFirstFrame: () => {}, fail: vi.fn() }))
vi.mock('./webcodecs-pipeline', () => ({
  MEASURE_MIN_BYTES: 1, MEASURE_MIN_MS: 1, PROBE_EXTRA_S: 10, measured: () => {},
  createPipeline: (_canvas: unknown, cb: EngineCallbacks) => {
    pipeline.onFirstFrame = cb.onFirstFrame
    return { paused: false, bufferedAhead: () => 8, splice: () => 8, push: () => {}, pause: () => {}, stats: () => ({}), fail: pipeline.fail }
  },
}))

class FakeSocket {
  static OPEN = 1
  static all: FakeSocket[] = []
  readyState = 1
  onmessage?: (e: { data: ArrayBuffer }) => void
  onclose?: (e: Partial<CloseEvent>) => void
  constructor() {
    FakeSocket.all.push(this)
  }
  send() {}
  close() {}
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  FakeSocket.all = []
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A stream that played, then dropped; every new one closes with `reason`. */
async function reconnectsWithin(ms: number, reason: string) {
  createWebCodecsEngine(document.createElement('canvas'), 'ws://x/?t=0', { onFirstFrame() {} } as unknown as EngineCallbacks)
  FakeSocket.all[0].onmessage!({ data: new ArrayBuffer(8) })
  pipeline.onFirstFrame()
  FakeSocket.all[0].onclose!({ code: 1006, reason: '' })
  let closed = 1
  for (let t = 0; t < ms; t += 500) {
    await vi.advanceTimersByTimeAsync(500)
    for (; closed < FakeSocket.all.length; closed++) FakeSocket.all[closed].onclose!({ code: 1013, reason })
  }
  return FakeSocket.all.length - 1
}

it.each(['youtube_blocked', 'example_blocked'])('while the source blocks the server (%s), a dropped stream is asked for once a minute, not every 2 s', async (reason) => {
  expect(await reconnectsWithin(20_000, reason)).toBe(1)
})

it('any other failure is retried every 2 s', async () => {
  expect(await reconnectsWithin(20_000, 'the server is busy, try again in a minute')).toBeGreaterThan(5)
})
