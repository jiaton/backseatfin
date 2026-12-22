# Immich car player prototype

BackseatFin can take over from Immich's video viewer and draw the video on a canvas.
Immich starts a video as soon as it's opened; our player opens instead, before Immich's
loads or plays anything (with autoplay off in Immich, on the first tap on Play).

The player reads Immich's existing MP4 or MOV playback file using HTTP range requests
and the browser's own Immich session. Caddy keeps Immich's API on the same origin, so
Immich checks access on every request. The prototype has no Immich API keys, account
enrollment, or separate media server.

This path supports browser-decodable video and AAC-LC audio, as well as silent videos.
A phone's rotation metadata is honoured, so portrait clips play upright.
It does not transcode or expose a quality picker. When Immich uses its HLS viewer, Play
still hands off to the separate playback-file endpoint. Assets that Immich can only
serve through real-time transcode, public share links, and panorama video are outside
the prototype.

Only the asset viewer's own video is taken over. A motion photo's clip, memories, the
previews in the timeline, panorama video and share links stay Immich's.
Re-check on each Immich upgrade the markers `src/immich/inject.ts` relies on: the viewer's
video is `slot="media"` inside a `media-controller` with a `media-play-button`, and a motion
photo's clip is told apart by its poster's asset id differing from the video's (if Immich
drops the poster, motion clips open our player: a safe failure).

## Local or staging setup

1. Build the BackseatFin web image. Mount
   [immich-host.conf.template](../frontend/immich-host.conf.template) at
   `/etc/nginx/templates/immich-host.conf.template` in the web container (the image
   doesn't include it). Set its `IMMICH_URL` to the internal HTTP origin of Immich, with
   no trailing slash. Without Emby, also set `EMBY_URL=http://emby.invalid:8096`: the
   image's Emby host needs some value or nginx doesn't start.
2. Put Caddy and the web container on a common network. In Caddy's Immich site block,
   route the player and document requests to the web container on port 8081. Keep
   the site's existing logging and security configuration.

   ```caddyfile
   @immichPage {
       method GET
       header Accept *text/html*
       not path /api /api/* /share /share/* /_app /_app/* /socket.io /socket.io/*
   }
   route {
       reverse_proxy /_backseatfin/* backseatfin-web:8081
       reverse_proxy @immichPage backseatfin-web:8081
       reverse_proxy immich-server:2283
   }
   ```

3. On the test browser, open the Immich site with `?backseatfin=on`, sign in as
   usual, and open a video. To turn it off, open `?backseatfin=off` in the
   same browser. Use HTTPS outside localhost so WebCodecs is available.

The car setting is held in local storage in each browser. The same URL on a phone
or computer uses Immich's viewer until enabled there.

For a hostname used only in the car, let Caddy decide instead: add
`header_up X-BackseatFin-Immich-Car on` to the `@immichPage` proxy. `on` or `off` there
wins over each browser's own setting.
