import type { Overlay, OverlayRun } from '@/player/overlay'

/** Made up: words that drift across, from the right to the left. Where each one is follows from
 * the video's time alone, so they stand while it's paused and jump with a seek. */
const WORDS = { en: ['Hello!', 'What a view', 'I know this road', 'So green here', 'Nice one'], zh: ['你好！', '风景真美', '这条路我认识', '这里好绿', '不错'] }
const EVERY_S = 1.5
const SIZES: Record<string, number> = { small: 20, medium: 26, large: 34 }
/** How long one takes to cross. */
const CROSS_S: Record<string, number> = { slow: 14, normal: 10, fast: 6 }

export const overlay: Overlay = {
  key: 'example:words',
  label: { en: 'Drifting words', zh: '飘动的文字', es: 'Palabras flotantes', de: 'Schwebende Wörter' },
  note: { en: 'Made-up words go by over the picture.', zh: '画面上飘过一些虚构的文字。', es: 'Unas palabras inventadas pasan sobre la imagen.', de: 'Erfundene Wörter ziehen über das Bild.' },
  options: [
    {
      id: 'size', initial: 'medium', label: { en: 'Size', zh: '大小', es: 'Tamaño', de: 'Schriftgröße' },
      choices: [
        { value: 'small', label: { en: 'Small', zh: '小', es: 'Pequeño', de: 'Klein' } },
        { value: 'medium', label: { en: 'Medium', zh: '中', es: 'Mediano', de: 'Mittel' } },
        { value: 'large', label: { en: 'Large', zh: '大', es: 'Grande', de: 'Groß' } },
      ],
    },
    {
      id: 'speed', initial: 'normal', label: { en: 'Speed', zh: '速度', es: 'Velocidad', de: 'Geschwindigkeit' },
      choices: [
        { value: 'slow', label: { en: 'Slow', zh: '慢', es: 'Lenta', de: 'Langsam' } },
        { value: 'normal', label: { en: 'Normal', zh: '正常' } },
        { value: 'fast', label: { en: 'Fast', zh: '快', es: 'Rápida', de: 'Schnell' } },
      ],
    },
  ],
  start(stage): OverlayRun {
    const words = stage.lang === 'zh' ? WORDS.zh : WORDS.en
    const shown = new Map<number, { el: HTMLElement; width: number }>()
    const clear = () => {
      stage.el.replaceChildren()
      shown.clear()
    }
    const draw = (time: number) => {
      const { width, height } = stage.band()
      const { size, speed } = stage.values()
      const cross = CROSS_S[speed]
      const row = SIZES[size] * 1.4
      const rows = Math.max(1, Math.floor(height / row))
      const first = Math.max(0, Math.ceil((time - cross) / EVERY_S))
      const last = Math.floor(time / EVERY_S)
      for (const [n, { el }] of shown) {
        if (n >= first && n <= last) continue
        el.remove()
        shown.delete(n)
      }
      for (let n = first; n <= last; n++) {
        let word = shown.get(n)
        if (!word) {
          const el = document.createElement('span')
          el.textContent = words[n % words.length]
          el.style.cssText = `position:absolute;left:0;top:${((n * 2) % rows) * row}px;font-size:${SIZES[size]}px;line-height:1.4;white-space:nowrap;text-shadow:0 0 4px black;will-change:transform`
          stage.el.append(el)
          word = { el, width: el.offsetWidth } // measured once
          shown.set(n, word)
        }
        const done = (time - n * EVERY_S) / cross
        word.el.style.transform = `translateX(${width - done * (width + word.width)}px)`
      }
    }
    const again = () => {
      clear()
      draw(stage.time())
    }
    draw(stage.time())
    return { tick: draw, seek: draw, resize: again, changed: again, stop: clear }
  },
}
