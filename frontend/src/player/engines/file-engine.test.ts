import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CarVideoElement } from '../car-video'
import { createFileEngine } from './file-engine'

// 0.5 s of 64×36 H.264 + AAC, tagged to be shown turned clockwise by the angle in the name
// (`ffmpeg -display_rotation` counts the other way: turn-90 is `-display_rotation 270`).
const fixture = (degrees: number) => new Uint8Array(readFileSync(join(__dirname, `__fixtures__/turn-${degrees}.mp4`)))

/** Hands back a frame as filmed (coded size) for every chunk, like a real decoder. */
class FakeVideoDecoder {
  state = 'unconfigured'
  decodeQueueSize = 0
  private init: { output: (f: unknown) => void }
  constructor(init: { output: (f: unknown) => void }) {
    this.init = init
  }
  configure() {
    this.state = 'configured'
  }
  reset() {
    this.state = 'unconfigured'
  }
  close() {
    this.state = 'closed'
  }
  addEventListener() {}
  decode(chunk: { timestamp: number }) {
    this.init.output({ timestamp: chunk.timestamp, displayWidth: 64, displayHeight: 36, close() {} })
  }
}
class FakeAudioDecoder {
  state = 'unconfigured'
  configure() {
    this.state = 'configured'
  }
  reset() {}
  close() {}
  decode() {}
  flush = () => Promise.resolve()
}
class FakeChunk {
  constructor(init: object) {
    Object.assign(this, init)
  }
}
class FakeAudioContext {
  state = 'suspended'
  currentTime = 0
  destination = {}
  createGain = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } })
  addEventListener() {}
  removeEventListener() {}
}

let file: Uint8Array<ArrayBuffer>
let served: number
let render: () => void
const setTransform = vi.fn()

beforeEach(() => {
  served = 0
  setTransform.mockClear()
  let late = 0 // each refresh comes 2 s later: no waiting for the start lead
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + late)
  let next: () => void = () => {}
  render = () => {
    late += 2000
    next()
  }
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    next = f
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('VideoDecoder', FakeVideoDecoder)
  vi.stubGlobal('AudioDecoder', FakeAudioDecoder)
  vi.stubGlobal('EncodedVideoChunk', FakeChunk)
  vi.stubGlobal('EncodedAudioChunk', FakeChunk)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
    const range = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get('range') ?? '')
    const start = Number(range?.[1] ?? 0)
    const end = Math.min(range?.[2] ? Number(range[2]) + 1 : file.length, file.length)
    served += end - start
    // A stream hands on these very bytes: Response would copy them into Node's Uint8Array,
    // which isn't jsdom's, and mediabunny checks.
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(file.slice(start, end))
        controller.close()
      },
    })
    return new Response(body, {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end - 1}/${file.length}`, 'Content-Length': String(end - start) },
    })
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ setTransform, drawImage() {} } as never)
})
afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function play(degrees: number) {
  file = fixture(degrees)
  const video = new CarVideoElement()
  document.body.append(video)
  video.engine = 'file'
  video.source = {
    url: () => `${location.origin}/clip.mp4#t=0`,
    duration: 0.5,
    start: 0,
    engineFactory: (_kind, canvas, url, cb) => Promise.resolve(createFileEngine(canvas, url, cb)),
  }
  void video.play()
  await vi.waitFor(() => {
    render()
    expect(video.error).toBeNull()
    expect(video.videoWidth).toBeGreaterThan(0)
  })
  return video
}
if (!customElements.get('car-video')) customElements.define('car-video', CarVideoElement)

// Regression (1.7.0): the rotation was ignored, every phone clip played on its side.
it.each([
  [90, 36, 64, [0, 1, -1, 0, 36, 0]],
  [180, 64, 36, [-1, 0, 0, -1, 64, 36]],
  [270, 36, 64, [0, -1, 1, 0, 0, 64]],
])('a file tagged %i° clockwise is drawn upright and reports its displayed size', async (degrees, width, height, transform) => {
  const video = await play(degrees)
  expect([video.videoWidth, video.videoHeight]).toEqual([width, height])
  expect(setTransform).toHaveBeenLastCalledWith(...transform)
})

it('counts the bytes its range requests bring', async () => {
  const video = await play(90)
  expect(video.stats().bytesReceived).toBeGreaterThan(1000)
  expect(video.stats().bytesReceived).toBeLessThanOrEqual(served)
  expect(video.stats().receiveKbps).toBeGreaterThan(0)
  expect(video.stats().streamKbps).toBeLessThanOrEqual((file.length * 8) / 0.4 / 1000) // the clip's own rate
  expect(video.stats().streamKbps).toBeGreaterThan(0)
})
