import { expect, it } from 'vitest'

import { detectLang, LANGS, type StringKey, TABLE_KEYS, translator } from './i18n'

const store = (v: string | null) => ({ getItem: () => v })

it('prefers the saved choice, then the browser languages, then English', () => {
  expect(detectLang(store('zh'), ['en-US'])).toBe('zh')
  expect(detectLang(store(null), ['zh-CN', 'en'])).toBe('zh')
  expect(detectLang(store(null), ['zh-TW'])).toBe('zh')
  expect(detectLang(store(null), ['fr-FR', 'en-GB'])).toBe('en')
  expect(detectLang(store(null), ['fr-FR'])).toBe('en')
  expect(detectLang(store('klingon'), [])).toBe('en')
})

it('survives storage that throws', () => {
  const broken = { getItem: () => { throw new Error('denied') } }
  expect(detectLang(broken, ['zh-CN'])).toBe('zh')
})

it('fills in variables', () => {
  expect(translator('en')('loading', { time: '1:02' })).toBe('Loading… 1:02')
  expect(translator('zh')('backTo', { server: 'Emby' })).toBe('返回 Emby')
})

it('knows Spanish, Japanese and Korean too', () => {
  expect(detectLang(store(null), ['es-MX'])).toBe('es')
  expect(detectLang(store(null), ['ja-JP'])).toBe('ja')
  expect(detectLang(store(null), ['ko'])).toBe('ko')
  expect(detectLang(store(null), ['de-AT'])).toBe('de')
})

it('has every string, with the same {variables}, in every language', () => {
  const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
  const en = translator('en')
  for (const lang of LANGS) {
    const t = translator(lang)
    for (const key of Object.keys(TABLE_KEYS) as StringKey[]) {
      // translator() leaves {vars} in place, so the raw strings can be compared
      expect(t(key), `${lang}.${key}`).toBeTruthy()
      expect(vars(t(key)), `${lang}.${key}`).toEqual(vars(en(key)))
    }
  }
})

it('the microphone choice says, in every language, that it is for older car software, and that nothing is recorded', () => {
  const mic: Record<string, RegExp> = { en: /microphone/, zh: /麦克风/, es: /micrófono/, ja: /マイク/, ko: /마이크/, de: /Mikrofon/ }
  const older: Record<string, RegExp> = { en: /older car software/, zh: /兼容旧版车机系统/, es: /antiguo/, ja: /古い車載/, ko: /이전 차량/, de: /ältere/ }
  const never: Record<string, RegExp> = { en: /ever recorded/, zh: /绝不录音/, es: /nunca se graba/, ja: /録音.*一切しません/, ko: /녹음.*절대 하지 않습니다/, de: /Nichts wird je aufgenommen/ }
  expect(Object.keys(mic).sort()).toEqual([...LANGS].sort())
  for (const lang of LANGS) {
    const t = translator(lang)
    expect(t('carButtons'), lang).not.toMatch(mic[lang]) // the switch alone doesn't use it
    expect(t('carMic'), lang).toMatch(mic[lang])
    expect(t('carMic'), lang).toMatch(older[lang])
    expect(t('carButtonsMic'), lang).toMatch(mic[lang])
    expect(t('carButtonsMic'), lang).toMatch(never[lang])
  }
  expect(translator('zh')('carMic')).toBe('使用麦克风（兼容旧版车机系统）')
  expect(translator('en')('carButtonsMic')).toMatch(/Only needed if the car's media card doesn't appear without it/)
})
