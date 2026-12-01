# Player assets

## `car-clip.mp3` (experiment: the car media card's "Real clip")

A 3 s rising chime (C5, E5, G5, C6, each a decaying sine), made here from nothing but
ffmpeg's `aevalsrc` and encoded with libmp3lame, so it is ours to ship under the repo's
licence. No recording or downloaded clip went into it.

- 22 050 Hz mono, 48 kb/s CBR MP3, 18 520 bytes, 3.06 s
- peak −21.1 dBFS, mean −32.7 dBFS (`volumedetect`)
- sha256 `e16a0d9d0129de4f4ff2d64a24855ac21b4433bac445c33bc4dc4b6cd6ab73a0`

Made with ffmpeg 7.1.5 (Debian trixie, the server image) from this folder:

```sh
docker run --rm -v "$PWD:/out" --user "$(id -u):$(id -g)" --entrypoint ffmpeg \
  ghcr.io/<owner>/backseatfin-server:1.2.4 -hide_banner -loglevel error -y \
  -f lavfi -i "aevalsrc='0.07*(gte(t,0.0)*min(1,(t-0.0)/0.01)*exp(-3*(t-0.0))*sin(2*PI*523.25*(t-0.0))+gte(t,0.4)*min(1,(t-0.4)/0.01)*exp(-3*(t-0.4))*sin(2*PI*659.25*(t-0.4))+gte(t,0.8)*min(1,(t-0.8)/0.01)*exp(-3*(t-0.8))*sin(2*PI*783.99*(t-0.8))+gte(t,1.2)*min(1,(t-1.2)/0.01)*exp(-2*(t-1.2))*sin(2*PI*1046.5*(t-1.2)))':s=22050:d=3" \
  -af "afade=t=out:st=2.6:d=0.4" -ac 1 -c:a libmp3lame -b:a 48k \
  -map_metadata -1 -id3v2_version 0 -write_xing 1 /out/car-clip.mp3
```

Any ffmpeg with libmp3lame works (`ffmpeg` on PATH instead of the docker line).
