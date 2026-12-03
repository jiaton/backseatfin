import { beforeEach, expect, it, vi } from 'vitest'

import privacy from '../../privacy.html?raw'
import terms from '../../terms.html?raw'

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
})

const shown = () => Array.from(document.querySelectorAll('article')).filter((a) => !a.hidden).map((a) => a.lang)

it.each([['privacy', privacy, '隐私政策'], ['terms', terms, '服务条款']])('%s: one language at a time, switched by the buttons', async (_name, html, title) => {
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
  await import('./main')
  expect(shown()).toEqual(['en'])
  document.querySelector<HTMLElement>('button[data-lang="zh-CN"]')!.click()
  expect(shown()).toEqual(['zh-CN'])
  expect(document.title).toBe(`${title} · BackseatFin`)
  expect(document.documentElement.lang).toBe('zh-CN')
})

it('opens in Chinese when the app is', async () => {
  localStorage.setItem('backseatfin:lang', 'zh')
  document.body.innerHTML = new DOMParser().parseFromString(privacy, 'text/html').body.innerHTML
  await import('./main')
  expect(shown()).toEqual(['zh-CN'])
})

it.each([['privacy', privacy], ['terms', terms]])('%s: both languages have the same sections and links', (_name, html) => {
  const [en, zh] = Array.from(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('article'))
  const shape = (el: Element) => Array.from(el.querySelectorAll('h2, p, li, a')).map((e) => e.tagName + (e.getAttribute('href') ?? ''))
  expect(shape(zh).sort()).toEqual(shape(en).sort())
})
