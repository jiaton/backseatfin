import { EncodedPacketSink, Input, MP4, QTFF, UrlSource, type EncodedPacket } from 'mediabunny'
import { sleep } from './hls-engine'
import { splitStart } from './hls'
import type { AacConfig } from './mpegts'
import { normalizeRotation } from './rotation'
import type { EngineCallbacks, StreamEngine } from './types'
import { createPipeline, type Pipeline } from './webcodecs-pipeline'

const AHEAD_SECONDS = 12
const CACHE_BYTES = 12 * 1024 * 1024

class FileResponseError extends Error {
  constructor(status: number) {
    super(`Immich video request returned HTTP ${status}`)
  }
}

/** Reports the body's bytes as they're read. The response stays the same object: the
 * reader also looks at its url, type and headers. */
function countBytes(response: Response, onBytes: (bytes: number) => void) {
  const body = response.body?.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      onBytes(chunk.length)
      controller.enqueue(chunk)
    },
  }))
  if (body) Object.defineProperty(response, 'body', { value: body })
  return response
}

function openFile(url: string, onBytes?: (bytes: number) => void) {
  return new Input({
    formats: [MP4, QTFF],
    source: new UrlSource(url, {
      maxCacheSize: CACHE_BYTES,
      requestInit: { credentials: 'same-origin', mode: 'same-origin', redirect: 'error' },
      getRetryDelay: () => null,
      fetchFn: async (input, init) => {
        const result = await fetch(input, init)
        if (!result.ok) throw new FileResponseError(result.status)
        return onBytes ? countBytes(result, onBytes) : result
      },
    }),
  })
}

export async function inspectFile(url: string): Promise<{ duration: number; width: number; height: number; kbps: number }> {
  const input = openFile(url)
  try {
    const video = await input.getPrimaryVideoTrack()
    if (!video || !(await video.canDecode())) throw new Error('This browser cannot decode the Immich video')
    const [end, first, width, height, stats] = await Promise.all([
      video.getDurationFromMetadata(),
      video.getFirstTimestamp(),
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      video.computePacketStats(24),
    ])
    const duration = end ?? (await video.computeDuration())
    return { duration: Math.max(0, duration - first), width, height, kbps: Math.round(stats.averageBitrate / 1000) }
  } finally {
    input.dispose()
  }
}

function aacConfig(config: AudioDecoderConfig | null): AacConfig {
  const description = config?.description
  if (!description || config.codec !== 'mp4a.40.2') throw new Error('Immich video audio must be AAC-LC')
  const asc = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description)
  return { sampleRate: config.sampleRate, channels: config.numberOfChannels, asc: new Uint8Array(asc) }
}

export function createFileEngine(canvas: HTMLCanvasElement, url: string, cb: EngineCallbacks): StreamEngine {
  const { url: file, start } = splitStart(url)
  const pipeline = createPipeline(canvas, cb, { reorder: true, startPosition: start })
  const input = openFile(file, pipeline.received)
  const abort = new AbortController()
  pipeline.onDestroy = () => {
    abort.abort()
    input.dispose()
  }
  void readFile(input, start, pipeline, abort.signal).catch((error: unknown) => {
    if (abort.signal.aborted) return
    const kind = error instanceof FileResponseError ? 'connection' : error instanceof TypeError ? 'network' : 'decode'
    pipeline.fail(error instanceof Error ? error.message : String(error), kind)
  }).finally(() => input.dispose())
  return pipeline
}

async function feed(
  sink: EncodedPacketSink,
  startPacket: EncodedPacket | null,
  position: () => number,
  push: (packet: EncodedPacket) => void,
  signal: AbortSignal,
) {
  if (!startPacket) return
  for await (const packet of sink.packets(startPacket)) {
    if (signal.aborted) return
    while (packet.timestamp > position() + AHEAD_SECONDS) await sleep(150, signal)
    if (signal.aborted) return
    push(packet)
  }
}

async function readFile(input: Input, start: number, pipeline: Pipeline, signal: AbortSignal) {
  const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()])
  if (!video) throw new Error('Immich file has no video track')
  const [videoConfig, audioConfig, origin, rotation] = await Promise.all([
    video.getDecoderConfig(),
    audio?.getDecoderConfig(),
    video.getFirstTimestamp(),
    video.getRotation(),
  ])
  if (!videoConfig) throw new Error('Immich video codec is unsupported')
  // Phones film sideways and only note how to turn the picture (clockwise, as mediabunny
  // reports it); the decoder's frames come out as filmed.
  pipeline.setRotation(normalizeRotation(rotation))
  const audioParams = audio ? aacConfig(audioConfig ?? null) : null
  const picture = new EncodedPacketSink(video)
  const sound = audio && new EncodedPacketSink(audio)
  const target = origin + start
  const [key, firstAudio] = await Promise.all([picture.getKeyPacket(target), sound?.getPacket(target)])
  const firstVideo = key ?? (await picture.getFirstKeyPacket())
  const position = () => target + pipeline.elapsed()
  const from = (firstVideo?.timestamp ?? origin) - origin
  let decodeTime = from
  let fed = 0 // bytes of picture and sound handed on
  await Promise.all([
    feed(picture, firstVideo, position, (packet) => {
      pipeline.pushVideo({ pts: packet.timestamp - origin, dts: decodeTime, key: packet.type === 'key', data: packet.data }, videoConfig)
      decodeTime += packet.duration
      fed += packet.byteLength
      if (decodeTime - from >= 0.4) pipeline.inputStats.streamKbps = Math.round((fed * 8) / (decodeTime - from) / 1000)
    }, signal),
    sound && audioParams
      ? feed(sound, firstAudio ?? (await sound.getFirstPacket()), position, (packet) => {
        pipeline.pushAudio({ pts: packet.timestamp - origin, data: packet.data, config: audioParams })
        fed += packet.byteLength
      }, signal)
      : undefined,
  ])
}
