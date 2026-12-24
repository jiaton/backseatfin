// The car player (play.html): a YouTube video from our own app (?yt=…), or Emby on the
// car host (/car/play?item=…), where Emby transcodes and the optional BackseatFin server
// can do it instead. Or a video of an extension's source (docs/extensions.md).
import { extensionSource, startExtension } from './extension'
import { startPlayer, startTube } from './start'

const params = new URLSearchParams(window.location.search)
const extension = extensionSource(params)
if (params.has('immich') && window.location.pathname.startsWith('/_backseatfin/')) {
  void import('./sources/immich').then(({ startImmich }) => startImmich(params))
}
else if (params.has('yt')) void startTube()
else if (extension) void startExtension(extension)
else void startPlayer('Emby', { backend: true })
